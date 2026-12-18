/*
 * gwt-callback.ts
 *
 * Copyright (C) 2022 by Posit Software, PBC
 *
 * Unless you have received this program directly from Posit Software pursuant
 * to the terms of a commercial license agreement with Posit Software, then
 * this program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */

import { exec, execFileSync, execSync } from 'child_process';
import {
  app,
  nativeTheme,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  ipcMain,
  Rectangle,
  screen,
  shell,
  webFrameMain,
  dialog,
  FileFilter,
} from 'electron';
import {
  IpcMainEvent,
  IpcMainInvokeEvent,
  MessageBoxOptions,
  OpenDialogOptions,
  SaveDialogOptions,
} from 'electron/main';
import EventEmitter from 'events';
import { existsSync, statSync, writeFileSync } from 'fs';
import { platform } from 'os';
import i18next from 'i18next';
import path from 'path';
import { fileURLToPath } from 'url';
import { FilePath, tempFilename } from '../core/file-path';
import { normalizeSeparatorsNative } from '../ui/utils';
import { logger } from '../core/logger';
import { isCentOS } from '../core/system';
import { resolveTemplateVar } from '../core/template-filter';
import desktop from '../native/desktop.node';
import { setDefaultApplicationForRFiles } from './default-file-handler';
import { appState } from './app-state';
import { clipboardWritesSettled, queueClipboardWrite, readClipboardText, readClipboardType } from './clipboard-queue';
import {
  defaultR,
  detectREnvironmentAsync,
  kRQueryTimeoutMs,
  rExecutableProblem,
  rSharedLibraryProblem,
  storeChosenR,
} from './detect-r';
import { rChoiceApplies, savedRChoice } from './r-choice';
import { GwtWindow } from './gwt-window';
import { MainWindow } from './main-window';
import { AuthorizationCancelledError, frameworkVersion, makeOrthogonal } from './r-framework';
import { openMinimalWindow } from './minimal-window';
import { hexColorFromRgb } from './theme-background';
import { electronUpdaterHost, Updater } from './updater';
import { kProjectNone } from '../core/r-user-data';
import {
  defaultFonts,
  ElectronDesktopOptions,
  fixWindowsRExecutablePath,
} from './preferences/electron-desktop-options';
import {
  parseFilter,
  isAutomated,
  isOnScreen,
  openExternalPath,
  openExternalUrl,
  openFileUrlWithWindowsShell,
  showWindowForAutomation,
  resolveAliasedPath,
  raiseAndActivateWindow,
} from './utils';
import { activateWindow, focusedWebContents } from './window-utils';
import { getenv } from '../core/environment';
import { safeError } from '../core/err';
import { userHomePathString } from '../core/user';
import { buildInfo } from './build-info';
import { harvestRendererTiming, startupCheckpoint } from './startup-timing';

/**
 * The executable a session is launched from for the R the client names:
 * sessions launched from bin\R.exe fail to load on Windows, so the
 * architecture-specific executable is used, as the Choose R dialog does.
 * Applied wherever the client's path is taken, so that the R prepared by
 * setPendingRVersion() is the one setPendingQuit() then finds.
 */
export function preparedRExecutablePath(rExecutablePath: string): string {
  return process.platform === 'win32' ? fixWindowsRExecutablePath(rExecutablePath) : rExecutablePath;
}

/** The R a pending restart switches to, and whether it was chosen as the default R. */
export interface PendingRVersion {
  path: string;
  useDefault: boolean;
}

export enum PendingQuit {
  PendingQuitNone,
  PendingQuitAndExit,
  PendingQuitAndRestart,
  PendingQuitRestartAndReload,
}

/** How long setPendingRVersion() lets the chosen R take to describe itself. */
const kPendingRVersionTimeoutMs = 30000;

/**
 * Why the R executable at this path can't host a session, as a message for
 * the user, or '' when it can: it is missing, would run the default R instead
 * of itself, or does not answer (within kPendingRVersionTimeoutMs) when run.
 */
async function checkRExecutable(rPath: string): Promise<string> {
  // the client escapes the message for display itself
  const interpolation = { escapeValue: false };

  try {
    const problem = rExecutableProblem(rPath);
    if (problem) {
      return problem;
    }

    const [environment, error] = await detectREnvironmentAsync(rPath, kPendingRVersionTimeoutMs);
    if (error) {
      logger().logError(error);
      return (
        i18next.t('gwtCallbackTs.rExecutableFailed', { path: rPath, error: error.message, interpolation }) || rPath
      );
    }

    const libraryProblem = rSharedLibraryProblem(rPath, environment);
    if (libraryProblem) {
      return libraryProblem;
    }
  } catch (error: unknown) {
    logger().logError(error);
    return safeError(error).message || rPath;
  }

  return '';
}

/** An R executable, and the version of R it runs ('' when unknown). */
export interface RDescription {
  path: string;
  version: string;
}

/**
 * The given R executable with its version (from querying it, normally
 * remembered from before, and bounded in case it hangs); both are '' for an
 * empty path.
 */
async function describeR(rPath: string): Promise<RDescription> {
  if (!rPath) {
    return { path: '', version: '' };
  }

  const [environment, error] = await detectREnvironmentAsync(rPath, kRQueryTimeoutMs);
  return { path: rPath, version: error ? '' : environment.version };
}

/** The files a GTK file manager (Nautilus, Nemo, Caja, Thunar) copied or cut. */
const kGnomeCopiedFilesFormat = 'electron application/osclipboard;format="x-special/gnome-copied-files"';

/**
 * This is the main-process side of the GwtCallbacks; dispatched from renderer processes
 * via the ContextBridge.
 */
export class GwtCallback extends EventEmitter {
  static WORKBENCH_INITIALIZED = 'gwt-callback-workbench_initialized';
  static SESSION_QUIT = 'gwt-callback-session_quit';

  initialized = false;
  pendingQuit: number = PendingQuit.PendingQuitNone;

  // the R to launch the next session with (set alongside a pending restart
  // when the user switches R versions)
  pendingRVersion: PendingRVersion | null = null;
  /**
   * the R executables setPendingRVersion() found usable, which a quit may
   * then name, each with whether it was chosen as the default R
   */
  preparedRVersions = new Map<string, boolean>();

  // counts setDefaultRVersion() requests, so that one checked after a later
  // request was made doesn't overwrite the later choice
  private defaultRVersionRequests = 0;

  private hasFontConfig = false;
  private owners = new Set<GwtWindow>();

  // Info used by the "session failed to load" error page (error.html)
  errorPageData = new Map<string, string>();

  monospaceFonts: string[] = [];
  proportionalFonts: string[] = [];
  // in-app updates; GWT drives it through the desktop_*_update ipc below
  updater: Updater;

  /**
   * Opens a file in the main window and activates it.
   * This should be called from the main process (e.g., application.ts, args-manager.ts).
   * Fixes issue #16740 by ensuring files always open in the main window, not satellite windows.
   */
  async openFileInMainWindow(filePath: string): Promise<void> {
    if (!filePath) {
      return;
    }

    try {
      const webContent = this.mainWindow.window.webContents;
      await webContent.executeJavaScript(`window.desktopHooks.openFile(${JSON.stringify(filePath)})`);
      raiseAndActivateWindow(this.mainWindow.window);
    } catch (error: unknown) {
      logger().logError(safeError(error));
    }
  }

  getFontsLinux(monospace: boolean): string[] {
    const command = monospace
      ? 'fc-list :spacing=mono family | sort'
      : 'fc-list :lang=en family | grep -i sans | grep -iv mono | sort';

    const result = execSync(command, { encoding: 'utf-8' });
    return result.trim().split('\n');
  }

  constructor(public mainWindow: MainWindow) {
    super();
    this.owners.add(mainWindow);
    this.updater = new Updater(electronUpdaterHost(mainWindow));

    if (process.platform === 'linux') {
      try {
        const _result = execSync('/usr/bin/which fc-list');
        this.hasFontConfig = true;
      } catch (error) {
        logger().logError(error);
      }
    }

    try {
      const queryFonts = getenv('RSTUDIO_QUERY_FONTS');
      if (queryFonts !== '0' && queryFonts.toLowerCase() !== 'false') {
        if (this.hasFontConfig) {
          // Linux with fontconfig
          this.monospaceFonts = this.getFontsLinux(true);
          this.proportionalFonts = this.getFontsLinux(false);
        } else if (platform() === 'win32') {
          this.monospaceFonts = desktop.win32ListMonospaceFonts();
          // Windows doesn't have a proportional font list API
          this.proportionalFonts = [];
        } else if (platform() === 'darwin') {
          // macOS: single-pass enumeration for both font types
          const fonts = desktop.macOSListFonts();
          this.monospaceFonts = fonts.monospace.sort((a, b) => a.localeCompare(b));
          this.proportionalFonts = fonts.proportional.sort((a, b) => a.localeCompare(b));
        }
      }
    } catch (err: unknown) {
      logger().logError(safeError(err));
    }

    ipcMain.on('desktop_write_stdout', (event, output) => {
      console.log(output);
    });

    ipcMain.on('desktop_write_stderr', (event, output) => {
      console.log(output);
    });

    ipcMain.handle('desktop_check_for_updates', async (_event, manual: boolean) => {
      return JSON.stringify(await this.updater.checkForUpdates(manual));
    });

    ipcMain.on('desktop_download_update', (_event, version: string) => {
      void this.updater.downloadUpdate(version);
    });

    ipcMain.handle('desktop_can_install_update', async (_event, version: string) => {
      return this.updater.canInstallUpdate(version);
    });

    ipcMain.handle(
      'desktop_install_update',
      async (_event, version: string, projectFilePath: string, requestId: string) => {
        // the session reports the project with the home directory aliased (~/...)
        const project = projectFilePath === kProjectNone ? kProjectNone : resolveAliasedPath(projectFilePath);
        return this.updater.installUpdate(version, project, requestId);
      },
    );

    ipcMain.on('desktop_cancel_update_install', (_event, requestId: string) => {
      this.updater.cancelPendingInstall(requestId);
    });

    ipcMain.on('desktop_browse_url', (event, url: string) => {
      if (process.platform === 'win32' && url.startsWith('file:///')) {
        openFileUrlWithWindowsShell(url);
      } else {
        void openExternalUrl(url);
      }
    });

    ipcMain.on('desktop_open_file', async (_event, filePath: string) => {
      // Delegate to the shared method that handles opening files in the main window
      await this.openFileInMainWindow(filePath);
    });

    ipcMain.handle(
      'desktop_get_open_file_name',
      async (
        event,
        caption: string,
        label: string,
        dir: string,
        filter: string,
        canChooseDirectories: boolean,
        focusOwner: boolean,
      ) => {
        console.log('desktop_get_open_file_name');
        const openDialogOptions: OpenDialogOptions = {
          title: caption,
          defaultPath: normalizeSeparatorsNative(resolveAliasedPath(dir)),
          buttonLabel: label,
        };
        openDialogOptions.properties = ['openFile'];

        // FileOpen dialog can't be both a file opener and a directory opener on Windows
        // and Linux; so prefer the file opener (selecting a directory will just navigate into it
        // without selecting it.
        if (canChooseDirectories && process.platform === 'darwin') {
          openDialogOptions.properties.push('openDirectory');
        }

        if (filter) {
          openDialogOptions.filters = parseFilter(filter);
        }

        const focusedWindow = this.dialogParentForRequest('desktop_get_open_file_name', event, focusOwner);
        if (focusedWindow) {
          return appState().modalTracker.trackElectronModalAsync(async () =>
            dialog.showOpenDialog(focusedWindow, openDialogOptions),
          );
        } else {
          return appState().modalTracker.trackElectronModalAsync(async () => dialog.showOpenDialog(openDialogOptions));
        }
      },
    );

    ipcMain.handle(
      'desktop_get_save_file_name',
      async (
        event,
        caption: string,
        label: string,
        dir: string,
        defaultExtension: string,
        forceDefaultExtension: boolean,
        focusOwner: boolean,
      ) => {
        let defaultPath = normalizeSeparatorsNative(resolveAliasedPath(dir));

        // On macOS with Electron 36+, when defaultPath is just a directory and we have a defaultExtension,
        // provide a complete filename to avoid extension truncation issues (e.g., ".cpp" becoming ".cp")
        // https://github.com/rstudio/rstudio/issues/16444, https://github.com/electron/electron/issues/48332
        if (defaultExtension && process.platform === 'darwin') {
          const endsWithSeparator = defaultPath.endsWith('/');
          const parsedPath = path.parse(defaultPath);
          const hasNoFilename = !parsedPath.base || parsedPath.base === '.' || parsedPath.base === '..';
          const isExistingDir = existsSync(defaultPath) && statSync(defaultPath).isDirectory();

          if (endsWithSeparator || hasNoFilename || isExistingDir) {
            // Append a default filename with the extension
            defaultPath = path.join(defaultPath, `Untitled${defaultExtension}`);
          }
        }

        const saveDialogOptions: SaveDialogOptions = {
          title: caption,
          defaultPath: defaultPath,
          buttonLabel: label,
        };
        logger().logDebug(`Using path: ${saveDialogOptions.defaultPath}`);

        const filters: FileFilter[] = [{ name: i18next.t('common.allFiles'), extensions: ['*'] }];
        if (defaultExtension) {
          const extension = defaultExtension.replace('.', '');
          filters.unshift({ name: extension, extensions: [extension] });
        }
        saveDialogOptions['filters'] = filters;
        const focusedWindow = this.dialogParentForRequest('desktop_get_save_file_name', event, focusOwner);
        if (focusedWindow) {
          return appState().modalTracker.trackElectronModalAsync(async () =>
            dialog.showSaveDialog(focusedWindow, saveDialogOptions),
          );
        } else {
          return appState().modalTracker.trackElectronModalAsync(async () => dialog.showSaveDialog(saveDialogOptions));
        }
      },
    );

    ipcMain.handle(
      'desktop_get_existing_directory',
      async (event, caption: string, label: string, dir: string, focusOwner: boolean) => {
        const openDialogOptions: OpenDialogOptions = {
          title: caption,
          defaultPath: normalizeSeparatorsNative(resolveAliasedPath(dir)),
          buttonLabel: label,
          properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
        };

        const focusedWindow = this.dialogParentForRequest('desktop_get_existing_directory', event, focusOwner);

        if (focusedWindow) {
          return appState().modalTracker.trackElectronModalAsync(async () =>
            dialog.showOpenDialog(focusedWindow, openDialogOptions),
          );
        } else {
          return appState().modalTracker.trackElectronModalAsync(async () => dialog.showOpenDialog(openDialogOptions));
        }
      },
    );

    ipcMain.handle('desktop_get_user_home_path', () => {
      return userHomePathString();
    });

    ipcMain.on('desktop_on_clipboard_selection_changed', () => {
      // This was previously used for Ace-specific workarounds on Qt
      // Desktop. Those workarounds no longer appear necessary.
    });

    ipcMain.on('desktop_undo', () => {
      // unless the active element is the ACE editor, the web page will handle it
      focusedWebContents()?.undo();
    });

    ipcMain.on('desktop_redo', () => {
      // unless the active element is the ACE editor, the web page will handle it
      focusedWebContents()?.redo();
    });

    ipcMain.on('desktop_clipboard_cut', () => {
      focusedWebContents()?.cut();
    });

    ipcMain.on('desktop_clipboard_copy', () => {
      focusedWebContents()?.copy();
    });

    ipcMain.on('desktop_clipboard_paste', () => {
      // capture the target now; focus may move while a write is pending
      const target = focusedWebContents();
      clipboardWritesSettled()
        .then(() => {
          if (target && !target.isDestroyed()) {
            target.paste();
          }
        })
        .catch((error: unknown) => logger().logError(error));
    });

    ipcMain.on('desktop_set_clipboard_text', (event, text: string) => {
      queueClipboardWrite(async () => clipboard.writeText(text));
    });

    ipcMain.handle('desktop_get_clipboard_text', async () => {
      return readClipboardText();
    });

    ipcMain.handle('desktop_get_clipboard_uris', async () => {
      // On Linux, Chromium 148+ reads the URI list through the XDG file
      // transfer portal when the file manager offers it, and the list comes
      // back empty when the portal lookup fails. GTK file managers also publish
      // their own list ("copy" or "cut", then one URI per line), so use that.
      // Entries in a URI list are CRLF-separated per RFC 2483.
      const lines = await readClipboardType(['text/uri-list', kGnomeCopiedFilesFormat], async (blob, mimeType) => {
        const entries = (await blob.text()).split(/\r?\n/);
        return mimeType === kGnomeCopiedFilesFormat ? entries.slice(1) : entries;
      });

      // if we don't have a URI list, nothing to do
      if (lines === undefined) {
        return [];
      }

      const parts = lines.filter((x) => x.length > 0);

      // Electron only puts percent-encoded file:// URIs here; decode them to
      // filesystem paths, with the forward slashes the visual editor expects
      // on Windows, and drop anything that isn't a valid file URI
      const paths: string[] = [];
      for (const part of parts) {
        try {
          const filePath = fileURLToPath(part);
          paths.push(process.platform === 'win32' ? filePath.replace(/\\/g, '/') : filePath);
        } catch (error: unknown) {
          logger().logError(error);
        }
      }

      return paths;
    });

    // Check for an image on the clipboard; if one exists,
    // write it to file in the temporary directory and
    // return the path to that file.
    ipcMain.handle('desktop_get_clipboard_image', async () => {
      // if we don't have any image, bail
      const pngData = await readClipboardType(['image/png'], async (blob) => Buffer.from(await blob.arrayBuffer()));
      if (!pngData) {
        return '';
      }

      const scratchDir = appState().scratchTempDir(new FilePath('/tmp'));
      const tempPathName = path.join(scratchDir.getAbsolutePath(), 'rstudio-clipboard');

      const tempPath = new FilePath(tempPathName);
      tempPath.ensureDirectorySync();

      const pngPath = path.join(tempPathName, tempFilename('png', 'image').getFilename());

      // write image to file
      writeFileSync(pngPath, pngData);

      // return file path
      return pngPath;
    });

    // The selection clipboard exists only on Linux; clipboard.selection is
    // undefined elsewhere.
    ipcMain.on('desktop_set_global_mouse_selection', (event, selection: string) => {
      if (process.platform === 'linux') {
        queueClipboardWrite(async () => clipboard.selection.writeText(selection));
      }
    });

    ipcMain.handle('desktop_get_global_mouse_selection', async () => {
      return process.platform === 'linux' ? readClipboardText(clipboard.selection) : '';
    });

    ipcMain.handle('desktop_get_cursor_position', () => {
      const cursorPos = screen.getCursorScreenPoint();
      return { x: cursorPos.x, y: cursorPos.y };
    });

    ipcMain.handle('desktop_does_window_exist_at_cursor_position', () => {
      const cursorPos = screen.getCursorScreenPoint();
      const windows = BrowserWindow.getAllWindows();
      for (const window of windows) {
        if (window.isVisible()) {
          const windowPos = window.getBounds();
          if (
            cursorPos.x >= windowPos.x &&
            cursorPos.x <= windowPos.x + windowPos.width &&
            cursorPos.y >= windowPos.y &&
            cursorPos.y <= windowPos.y + windowPos.height
          ) {
            return true;
          }
        }
      }
      return false;
    });

    ipcMain.on('desktop_on_workbench_initialized', (event, scratchPath: string) => {
      startupCheckpoint('workbench-initialized');
      harvestRendererTiming(event.sender);
      this.initialized = true;
      this.emit(GwtCallback.WORKBENCH_INITIALIZED);
      appState().setScratchTempDir(new FilePath(scratchPath));
    });

    ipcMain.on('desktop_show_folder', (event, path: string) => {
      openExternalPath(resolveAliasedPath(normalizeSeparatorsNative(path))).catch((value) => {
        console.log('error:', value);
        logger().logErrorMessage(value);
      });
    });

    function showFileInSystemViewer(file: string) {
      openExternalPath(resolveAliasedPath(normalizeSeparatorsNative(file))).catch((value) => {
        console.log('error:', value);
        logger().logErrorMessage(value);
      });
    }

    ipcMain.on('desktop_show_file', (event, file: string) => {
      showFileInSystemViewer(file);
    });

    ipcMain.on('desktop_beep', () => {
      shell.beep();
    });

    ipcMain.on('desktop_show_word_doc', (event, wordDoc: string) => {
      showFileInSystemViewer(wordDoc);
    });

    ipcMain.on('desktop_show_ppt_presentation', (event, pptDoc: string) => {
      showFileInSystemViewer(pptDoc);
    });

    ipcMain.on('desktop_show_pdf', (_event, path: string, _pdfPage: string) => {
      // TODO: when desktop_external_synctex_view is implemented, use synctex viewer as appropriate
      // pdfPage is only relevant for synctex
      showFileInSystemViewer(path);
    });

    ipcMain.on('desktop_prepare_show_word_doc', () => {
      // if possible, close most recently rendered docx item
      return '';
    });

    ipcMain.on('desktop_prepare_show_ppt_presentation', () => {
      // if possible, close most recently rendered pptx item
      return '';
    });

    ipcMain.handle('desktop_get_r_choice', async () => this.getRChoice());

    ipcMain.handle('desktop_set_default_r_version', async (event, rExecutablePath: string, useDefault: boolean) => {
      return this.setDefaultRVersion(rExecutablePath, useDefault === true);
    });

    ipcMain.handle('desktop_restart_with_previous_r', async () => {
      return (await this.mainWindow.sessionLauncher?.restartWithPreviousR()) ?? '';
    });

    ipcMain.on(
      'desktop_open_minimal_window',
      async (event: IpcMainEvent, name: string, url: string, width: number, height: number) => {
        // handle some internal chrome urls specially
        if (url === 'chrome://gpu' || url === 'chrome://accessibility') {
          const window = new BrowserWindow({
            autoHideMenuBar: true,
            webPreferences: { sandbox: true },
            acceptFirstMouse: true,
          });
          window.removeMenu(); // this isn't permanent but sufficient for these internal pages

          // ensure window can be closed with Ctrl+W (Cmd+W on macOS)
          window.webContents.on('before-input-event', (event, input) => {
            const ctrlOrMeta = process.platform === 'darwin' ? input.meta : input.control;
            if (ctrlOrMeta && input.key.toLowerCase() === 'w') {
              event.preventDefault();
              window.close();
            }
          });

          return window.loadURL(url);
        }

        // regular path for other windows
        const sender = this.getSender('desktop_open_minimal_window', event.processId, event.frameId);
        const minimalWindow = openMinimalWindow(sender, name, url, width, height);
        minimalWindow.window.once('ready-to-show', () => {
          if (isAutomated()) {
            showWindowForAutomation(minimalWindow.window);
          } else {
            minimalWindow.window.show();
          }
        });
      },
    );

    ipcMain.on('desktop_activate_minimal_window', (event, name: string) => {
      // we can only activate named windows
      if (name && name !== '_blank') {
        activateWindow(name);
      }
    });

    ipcMain.on('desktop_activate_satellite_window', (event, name: string) => {
      activateWindow(name);
    });

    ipcMain.handle(
      'desktop_prepare_for_satellite_window',
      (event, name: string, x: number, y: number, width: number, height: number) => {
        appState().prepareForWindow({
          type: 'satellite',
          name: name,
          mainWindow: this.mainWindow,
          screenX: x,
          screenY: y,
          width: width,
          height: height,
          allowExternalNavigate: false,
        });
      },
    );

    ipcMain.handle(
      'desktop_prepare_for_named_window',
      (event, name: string, allowExternalNavigate: boolean, showToolbar: boolean) => {
        appState().prepareForWindow({
          type: 'secondary',
          name: name,
          allowExternalNavigate: allowExternalNavigate,
          showToolbar: showToolbar,
          mainWindow: this.mainWindow,
        });
      },
    );

    ipcMain.on('desktop_set_gwt_num_modals_showing', (_event, gwtModalsShowing: number) => {
      appState().modalTracker.setNumGwtModalsShowing(gwtModalsShowing);
    });

    ipcMain.handle(
      'desktop_copy_page_region_to_clipboard',
      async (_event, x: number, y: number, width: number, height: number) => {
        // capture now, so the image is what was on screen when Copy was
        // requested, but queue the write now too, so a copy made while the
        // capture is pending lands after this image rather than under it;
        // capturePage() can also throw synchronously (destroyed window), and
        // the handler must still resolve or the copy dialog never closes
        const rect: Rectangle = { x, y, width, height };
        const capture = Promise.resolve()
          .then(async () => this.mainWindow.window.capturePage(rect))
          .then((image) => new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }))
          .catch((error: unknown) => {
            logger().logError(error);
            return undefined;
          });
        queueClipboardWrite(async () => {
          const png = await capture;
          if (png) {
            await clipboard.write([new ClipboardItem({ 'image/png': png })]);
          }
        });
        await clipboardWritesSettled();
      },
    );

    ipcMain.handle('desktop_copy_image_at_xy_to_clipboard', (_event, x: number, y: number) => {
      const focusedWindow = BrowserWindow.getFocusedWindow();
      if (focusedWindow?.webContents) {
        focusedWindow.webContents.copyImageAt(x, y);
      } else {
        logger().logError(`Failed to copy image at x: ${x}, y: ${y} to clipboard`);
      }
    });

    ipcMain.handle(
      'desktop_export_page_region_to_file',
      async (event, targetPath, format, left, top, width, height) => {
        try {
          const rect: Rectangle = { x: left, y: top, width, height };
          targetPath = resolveAliasedPath(targetPath);
          const image = await this.mainWindow.window.capturePage(rect);
          const buffer = format == 'jpeg' ? image.toJPEG(100) : image.toPNG();
          writeFileSync(targetPath, buffer);
        } catch (e: unknown) {
          logger().logError(e);
        }
      },
    );

    ipcMain.handle('desktop_supports_clipboard_metafile', () => {
      return process.platform === 'win32';
    });

    ipcMain.handle(
      'desktop_show_message_box',
      async (event, type, caption, message, buttons, _defaultButton, _cancelButton) => {
        let openDialogOptions: MessageBoxOptions;
        if (process.platform === 'darwin') {
          openDialogOptions = {
            type: this.convertMessageBoxType(type),
            message: caption,
            detail: message,
            cancelId: _cancelButton,
            defaultId: _defaultButton,
            buttons: this.convertButtons(buttons),
          };
        } else {
          openDialogOptions = {
            type: this.convertMessageBoxType(type),
            title: caption,
            cancelId: _cancelButton,
            defaultId: _defaultButton,
            message: message,
            buttons: this.convertButtons(buttons),
          };
        }

        const focusedWindow = this.dialogParentForRequest('desktop_show_message_box', event);
        if (focusedWindow) {
          return appState().modalTracker.trackElectronModalAsync(async () =>
            dialog.showMessageBox(focusedWindow, openDialogOptions),
          );
        } else {
          return appState().modalTracker.trackElectronModalAsync(async () => dialog.showMessageBox(openDialogOptions));
        }
      },
    );

    ipcMain.on('desktop_bring_main_frame_to_front', () => {
      // GWT requests this on flows like opening a document from a satellite
      // window. In automation mode, leave OS focus and the window stacking
      // alone for whatever the user is doing while the tests run.
      if (isAutomated()) {
        showWindowForAutomation(this.mainWindow.window);
      } else {
        this.mainWindow.window.focus();
      }
    });

    ipcMain.on('desktop_bring_main_frame_behind_active', () => {
      const mainWindow = this.mainWindow.window;
      const activeWindow = BrowserWindow.getFocusedWindow();

      if (!activeWindow || mainWindow === activeWindow) {
        return;
      }

      // A minimized window can't be restacked, and ordering a window front does not
      // de-miniaturize it, so bring it back to the screen first (#11646).
      let activated = false;
      if (mainWindow.isMinimized()) {
        // showInactive() is SW_SHOWNOACTIVATE on Windows, which de-miniaturizes
        // without activating, so try it first. It is pure ordering on macOS
        // (orderFrontRegardless) and a no-op for an already-mapped window on X11,
        // and on those platforms restore() is the only way back onto the screen.
        mainWindow.showInactive();
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
          activated = true;
        }
      } else if (!mainWindow.isVisible()) {
        mainWindow.showInactive();
      }

      // This is a "make the main window as visible as possible, but leave focus
      // alone" request: raise the main window, then put the active window back above
      // it, so the main window ends up directly beneath the one the user is working
      // in. Both calls are non-activating restacks, matching the
      // SetWindowPos(..., SWP_NOACTIVATE) the Qt implementation used. The Electron
      // port instead re-presented the main window and handed focus back, and window
      // managers with focus-stealing prevention refuse the second half of that
      // bounce, stranding focus on the main window.
      // https://github.com/rstudio/rstudio/issues/18635
      mainWindow.moveTop();
      activeWindow.moveTop();

      // restore() de-miniaturizes by activating -- SC_RESTORE on Windows,
      // deminiaturize: on macOS -- and there is no non-activating alternative
      // there, so hand focus back the way the pre-Electron implementation did.
      // Only the minimized path can get here; the case #18635 is about does not.
      if (activated) {
        activeWindow.focus();
      }
    });

    ipcMain.handle('desktop_rendering_engine', () => {
      return ElectronDesktopOptions().renderingEngine();
    });

    ipcMain.on('desktop_set_desktop_rendering_engine', (event, engine) => {
      ElectronDesktopOptions().setRenderingEngine(engine);
    });

    ipcMain.handle('desktop_set_default_application_for_r_files', async () => setDefaultApplicationForRFiles());

    // cleanClipboard rewrites the pasteboard, so it takes its turn with the
    // other clipboard writes instead of interleaving with a pending one
    ipcMain.on('desktop_clean_clipboard', (event, stripHtml) => {
      queueClipboardWrite(() => desktop.cleanClipboard(stripHtml));
    });

    ipcMain.handle('desktop_set_pending_quit', (event, pendingQuit: number, rExecutablePath: string) => {
      return this.setPendingQuit(pendingQuit, rExecutablePath);
    });

    ipcMain.handle('desktop_set_pending_r_version', async (event, rExecutablePath: string, useDefault: boolean) => {
      return this.setPendingRVersion(rExecutablePath, useDefault === true);
    });

    ipcMain.handle('desktop_make_r_orthogonal', async (event, rHome: string) => {
      return this.makeROrthogonal(rHome);
    });

    ipcMain.on('desktop_open_project_in_new_window', (event, projectFilePath) => {
      this.mainWindow.launchRStudio({
        projectFilePath: resolveAliasedPath(projectFilePath),
      });
    });

    ipcMain.on('desktop_open_session_in_new_window', (event, workingDirectoryPath) => {
      this.mainWindow.launchRStudio({
        workingDirectory: resolveAliasedPath(workingDirectoryPath),
      });
    });

    ipcMain.on('desktop_get_fixed_width_font_list', (event) => {
      event.returnValue = this.monospaceFonts.join('\n');
    });

    ipcMain.on('desktop_get_fixed_width_font', (event) => {
      let fixedWidthFont = ElectronDesktopOptions().fixedWidthFont();

      if (!fixedWidthFont) {
        fixedWidthFont = defaultFonts[0];

        for (const font of defaultFonts) {
          if (this.monospaceFonts.includes(font)) {
            fixedWidthFont = font;
            break;
          }
        }
      }

      event.returnValue = `"${fixedWidthFont}"`;
    });

    ipcMain.on('desktop_get_proportional_font', (event) => {
      let defaultFonts: string[];
      if (process.platform === 'darwin') {
        defaultFonts = ['Lucida Grande', 'Lucida Sans', 'DejaVu Sans', 'Segoe UI', 'Verdana', 'Helvetica'];
      } else if (process.platform === 'win32') {
        defaultFonts = ['Segoe UI', 'Verdana', 'Lucida Sans', 'DejaVu Sans', 'Lucida Grande', 'Helvetica'];
      } else {
        defaultFonts = ['Lucida Sans', 'DejaVu Sans', 'Noto Sans', 'Lucida Grande', 'Segoe UI', 'Verdana', 'Helvetica'];
      }

      let proportionalFont = defaultFonts[0];
      for (const font of defaultFonts) {
        if (this.proportionalFonts.includes(font)) {
          proportionalFont = font;
          break;
        }
      }
      event.returnValue = `"${proportionalFont}"`;
    });

    ipcMain.on('desktop_set_fixed_width_font', (_event, font) => {
      if (font !== undefined) {
        ElectronDesktopOptions().setFixedWidthFont(font);
      }
    });

    ipcMain.on('desktop_get_zoom_level', (event) => {
      event.returnValue = ElectronDesktopOptions().zoomLevel();
    });

    ipcMain.on('desktop_set_zoom_level', (event, zoomLevel) => {
      this.getSender('desktop_zoom_actual_size', event.processId, event.frameId).setZoomLevel(zoomLevel);
    });

    ipcMain.on('desktop_zoom_in', (event) => {
      this.getSender('desktop_zoom_in', event.processId, event.frameId).zoomIn();
    });

    ipcMain.on('desktop_zoom_out', (event) => {
      this.getSender('desktop_zoom_out', event.processId, event.frameId).zoomOut();
    });

    ipcMain.on('desktop_zoom_actual_size', (event) => {
      this.getSender('desktop_zoom_actual_size', event.processId, event.frameId).zoomActualSize();
    });

    ipcMain.on('desktop_set_background_color', (event, rgbColor: unknown) => {
      const color = hexColorFromRgb(rgbColor);
      if (!color) {
        logger().logDebug(`Ignoring invalid background color: ${JSON.stringify(rgbColor)}`);
        return;
      }

      ElectronDesktopOptions().setBackgroundColor(color);
      BrowserWindow.fromWebContents(event.sender)?.setBackgroundColor(color);
    });

    ipcMain.on('desktop_get_background_color', (event) => {
      event.returnValue = ElectronDesktopOptions().backgroundColor();
    });

    ipcMain.on('desktop_change_title_bar_color', (_event, _red, _green, _blue) => {
      /**/
    });

    ipcMain.on('desktop_sync_to_editor_theme', (_event, isDark: boolean) => {
      nativeTheme.themeSource = isDark ? 'dark' : 'light';
    });

    ipcMain.on('desktop_set_mousewheel_zoom_enabled', (_event, enabled: boolean) => {
      // Broadcast to all windows
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('desktop_set_mousewheel_zoom_enabled', enabled);
      }
    });

    ipcMain.on('desktop_set_mousewheel_zoom_debounce', (_event, zoomDebounceMs: number) => {
      // Broadcast to all windows
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('desktop_set_mousewheel_zoom_debounce', zoomDebounceMs);
      }
    });

    ipcMain.on('desktop_set_enable_accessibility', (_event, enable) => {
      ElectronDesktopOptions().setAccessibility(enable);
    });

    ipcMain.on('desktop_set_autohide_menubar', (_event, autohide: boolean) => {
      this.mainWindow.window.setAutoHideMenuBar(autohide);
      this.mainWindow.window.setMenuBarVisibility(!autohide);
    });

    ipcMain.on('desktop_set_disable_renderer_accessibility', (_event, disable) => {
      ElectronDesktopOptions().setDisableRendererAccessibility(disable);
    });

    ipcMain.handle('desktop_get_ignore_gpu_exclusion_list', (_event, _ignore) => {
      return !ElectronDesktopOptions().useGpuExclusionList();
    });

    ipcMain.on('desktop_set_ignore_gpu_exclusion_list', (event, ignore: boolean) => {
      ElectronDesktopOptions().setUseGpuExclusionList(!ignore);
    });

    ipcMain.handle('desktop_get_disable_gpu_driver_bug_workarounds', () => {
      return !ElectronDesktopOptions().useGpuDriverBugWorkarounds();
    });

    ipcMain.on('desktop_set_disable_gpu_driver_bug_workarounds', (event, disable: boolean) => {
      ElectronDesktopOptions().setUseGpuDriverBugWorkarounds(!disable);
    });

    ipcMain.handle('desktop_get_init_messages', () => {
      return '';
    });

    ipcMain.handle('desktop_get_desktop_synctex_viewer', () => {
      this.unimpl('desktop_get_desktop_synctex_viewer');
      return '';
    });

    ipcMain.on('desktop_external_synctex_preview', (_event, _pdfPath, _page) => {
      this.unimpl('desktop_external_synctex_preview');
    });

    ipcMain.on('desktop_external_synctex_view', (_event, _pdfFile, _srcFile, _line, _column) => {
      this.unimpl('desktop_external_synctex_view');
    });

    ipcMain.handle('desktop_supports_fullscreen_mode', () => {
      return process.platform === 'darwin';
    });

    ipcMain.on('desktop_toggle_fullscreen_mode', () => {
      this.mainWindow.window.fullScreen = !this.mainWindow.window.fullScreen;
    });

    ipcMain.on('desktop_launch_session', (_event, reload) => {
      this.mainWindow.launchSession(reload);
    });

    ipcMain.on('desktop_reload_zoom_window', () => {
      const browser = appState().windowTracker.getWindow('_rstudio_zoom');
      if (browser) {
        browser.window.webContents.reload();
      }
    });

    ipcMain.on('desktop_set_tutorial_url', (event, url) => {
      this.getSender('desktop_set_tutorial_url', event.processId, event.frameId).setTutorialUrl(url);
    });

    ipcMain.handle('desktop_set_viewer_url', (event, url) => {
      this.getSender('desktop_set_viewer_url', event.processId, event.frameId).setViewerUrl(url);
    });

    ipcMain.on('desktop_set_presentation_url', (event, url) => {
      this.getSender('desktop_set_presentation_url', event.processId, event.frameId).setPresentationUrl(url);
    });

    ipcMain.on('desktop_reload_viewer_zoom_window', (_event, url) => {
      const browser = appState().windowTracker.getWindow('_rstudio_viewer_zoom');
      if (browser) {
        void browser.window.webContents.loadURL(url);
      }
    });

    ipcMain.on('desktop_set_shiny_dialog_url', (event, url) => {
      this.getSender('desktop_set_shiny_dialog_url', event.processId, event.frameId).setShinyDialogUrl(url);
    });

    ipcMain.on('desktop_inject_shiny_dialog_css', (event, css) => {
      this.getSender('desktop_inject_shiny_dialog_css', event.processId, event.frameId).injectShinyDialogCss(css);
    });

    ipcMain.handle('desktop_allow_navigation', (event, url) => {
      return this.getSender('desktop_allow_navigation', event.processId, event.frameId).allowNavigation(url);
    });

    ipcMain.handle('desktop_is_macos', () => {
      return process.platform === 'darwin';
    });

    ipcMain.handle('desktop_is_centos', () => {
      return isCentOS();
    });

    ipcMain.on('desktop_set_busy', (_event, _busy) => {
      /**/
    });

    ipcMain.on('desktop_set_window_title', (event, title: string) => {
      this.mainWindow.window.setTitle(`${title} - ${appState().activation().editionName()}`);
    });

    ipcMain.on('desktop_install_rtools', (_event, version, installerPath) => {
      let command = `${installerPath} /SP- /SILENT`;
      const systemDrive = process.env.SYSTEMDRIVE;

      if (systemDrive?.length && existsSync(systemDrive)) {
        command = `${command} /DIR=${systemDrive}\\RBuildTools\\${version}`;
      }

      exec(command, (error, _stdout, stderr) => {
        if (error) {
          logger().logError(stderr);
        }
      });
    });

    ipcMain.handle('desktop_get_display_dpi', () => {
      const primaryDisplay = screen.getPrimaryDisplay();
      // scaling factor of 1 = 96 dpi
      const dpi = primaryDisplay.scaleFactor * 96;
      return dpi.toString();
    });

    ipcMain.on('desktop_on_session_quit', () => {
      this.emit(GwtCallback.SESSION_QUIT);
    });

    ipcMain.on('desktop_stop_main_thread', () => {
      process.crash();
    });

    // Define an interface for owners that have notifyAltMouseDown
    interface AltMouseDownNotifiable {
      notifyAltMouseDown: () => void;
      window: BrowserWindow;
    }

    // Handle Alt+mouse down notification for Windows multi-cursor fix
    ipcMain.on('desktop_alt_mouse_down', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window) {
        // Find the GwtWindow that owns this BrowserWindow
        for (const owner of this.owners) {
          if (owner.window === window && 'notifyAltMouseDown' in owner) {
            (owner as AltMouseDownNotifiable).notifyAltMouseDown();
            break;
          }
        }
      }
    });

    ipcMain.handle('desktop_get_session_server', () => {
      this.unimpl('desktop_get_session_server');
      return {};
    });

    ipcMain.handle('desktop_get_session_servers', () => {
      return [];
    });

    ipcMain.on('desktop_reconnect_to_session_server', (_event, _sessionServerJson) => {
      this.unimpl('desktop_reconnect_to_session_server');
    });

    ipcMain.handle('desktop_set_launcher_server', (_event, _sessionServerJson) => {
      this.unimpl('desktop_set_launcher_server');
      return false;
    });

    ipcMain.on('desktop_connect_to_launcher_server', () => {
      this.unimpl('desktop_connect_to_launcher_server');
    });

    ipcMain.handle('desktop_get_launcher_server', () => {
      this.unimpl('desktop_get_launcher_server');
      return {};
    });

    ipcMain.on('desktop_start_launcher_job_status_stream', (_event, _jobId) => {
      this.unimpl('desktop_start_launcher_job_status_stream');
    });

    ipcMain.on('desktop_stop_launcher_job_status_stream', (_event, _jobId) => {
      this.unimpl('desktop_stop_launcher_job_status_stream');
    });

    ipcMain.on('desktop_start_launcher_job_output_stream', (_event, _jobId) => {
      this.unimpl('desktop_start_launcher_job_output_stream');
    });

    ipcMain.on('desktop_stop_launcher_job_output_stream', (_event, _jobId) => {
      this.unimpl('desktop_stop_launcher_job_output_stream');
    });

    ipcMain.on('desktop_control_launcher_job', (_event, _jobId, _operation) => {
      this.unimpl('desktop_control_launcher_job');
    });

    ipcMain.on('desktop_submit_launcher_job', (_event, _job) => {
      this.unimpl('desktop_submit_launcher_job');
    });

    ipcMain.on('desktop_get_job_container_user', () => {
      this.unimpl('desktop_get_job_container_user');
    });

    ipcMain.on('desktop_validate_jobs_config', () => {
      this.unimpl('desktop_validate_jobs_config');
    });

    ipcMain.handle('desktop_get_proxy_port_number', () => {
      this.unimpl('desktop_get_proxy_port_number');
      return -1;
    });

    ipcMain.handle('desktop_startup_error_info', async (event, varName: string) => {
      if (varName === 'launch_failed') {
        this.addRVersionTooNewError();
      }
      return resolveTemplateVar(varName, this.errorPageData);
    });
  }

  addRVersionTooNewError(): void {
    try {
      const rHome = getenv('R_HOME');
      if (!rHome) {
        return;
      }

      // Try to query the R version from the R installation
      const rBinPath = process.platform === 'win32' ? path.join(rHome, 'bin', 'R.exe') : path.join(rHome, 'bin', 'R');

      let rVersionStr: string;
      try {
        rVersionStr = execFileSync(rBinPath, ['--vanilla', '-s', '-e', 'cat(format(getRversion()))'], {
          timeout: 5000,
        })
          .toString()
          .trim();
      } catch (e) {
        logger().logDebug(`Failed to query R version from ${rBinPath}: ${e}`);
        return;
      }

      // Parse version components
      const parts = rVersionStr.split('.');
      if (parts.length < 2) {
        return;
      }

      const rMajor = parseInt(parts[0]);
      const rMinor = parseInt(parts[1]);
      const rPatch = parts.length >= 3 ? parseInt(parts[2]) : 0;

      if (isNaN(rMajor) || isNaN(rMinor) || isNaN(rPatch)) {
        return;
      }

      // Compare against maximum supported version
      const info = buildInfo();
      const maxMajor = info.RSTUDIO_R_MAJOR_VERSION_MAXIMUM;
      const maxMinor = info.RSTUDIO_R_MINOR_VERSION_MAXIMUM;
      const maxPatch = info.RSTUDIO_R_PATCH_VERSION_MAXIMUM;

      const rVersionExceedsMax =
        rMajor > maxMajor ||
        (rMajor === maxMajor && rMinor > maxMinor) ||
        (rMajor === maxMajor && rMinor === maxMinor && rPatch > maxPatch);

      if (rVersionExceedsMax) {
        const maxVersionStr = `${maxMajor}.${maxMinor}.${maxPatch}`;
        const versionWarning =
          `The version of R you are using (R ${rVersionStr}) is newer than the maximum ` +
          `version of R supported by this version of RStudio (R ${maxVersionStr}). ` +
          `A newer version of RStudio may be required to use R ${rVersionStr}.`;

        const existing = this.errorPageData.get('launch_failed') ?? '';
        if (existing && !existing.includes('No error available')) {
          this.errorPageData.set('launch_failed', versionWarning + '\n\n' + existing);
        } else {
          this.errorPageData.set('launch_failed', versionWarning);
        }
      }
    } catch (error: unknown) {
      logger().logError(error);
    }
  }

  unimpl(ipcName: string): void {
    if (app.isPackaged) {
      return;
    }

    const focusedWindow = this.dialogParentWindow();

    const dialogOptions = {
      title: i18next.t('gwtCallbackTs.unimplemented'),
      message: i18next.t('gwtCallbackTs.callbackNyiLowercase', { ipcName }),
    };

    if (focusedWindow) {
      void appState().modalTracker.trackElectronModalAsync(async () =>
        dialog.showMessageBox(focusedWindow, dialogOptions),
      );
    } else {
      void appState().modalTracker.trackElectronModalAsync(async () => dialog.showMessageBox(dialogOptions));
    }
  }

  /**
   * Record what the coming session exit is for, and the R it should restart
   * with (one setPendingRVersion() prepared), if any. The R is published
   * only here, with the quit it was prepared for: a quit prepared but never
   * recorded (its claim superseded, its save prompts cancelled) then leaves
   * nothing for a later, unrelated quit to pick up. Answers '' once
   * recorded, or why not.
   */
  setPendingQuit(pendingQuit: number, rExecutablePath = ''): string {
    // the client names the R as it was given to setPendingRVersion()
    const rPath = rExecutablePath ? preparedRExecutablePath(rExecutablePath) : '';
    if (rPath && !this.preparedRVersions.has(rPath)) {
      const interpolation = { escapeValue: false };
      return (
        i18next.t('gwtCallbackTs.rExecutableNotPrepared', { path: rExecutablePath, interpolation }) || rExecutablePath
      );
    }

    this.pendingQuit = pendingQuit;
    this.pendingRVersion = rPath ? { path: rPath, useDefault: this.preparedRVersions.get(rPath) === true } : null;

    // a quit that was abandoned (e.g. the session refused it) leaves no R
    // switch or update install behind for some later, unrelated quit
    if (pendingQuit === PendingQuit.PendingQuitNone) {
      this.updater.cancelPendingInstall();
    }
    return '';
  }

  /**
   * Prepare an R executable for the restart a quit is about to ask for, by
   * checking that it runs as itself. Resolves to an error message when it
   * doesn't, and '' otherwise; '' tells the client the R is ready, so a
   * failure always says something. The R is used only by a quit that names
   * it (see setPendingQuit). `useDefault` says it was chosen as the default
   * R, which RStudio then follows (see storeChosenR).
   */
  async setPendingRVersion(rExecutablePath: string, useDefault = false): Promise<string> {
    const rPath = preparedRExecutablePath(rExecutablePath);

    // queried in the background: R can take seconds to start. Bounded,
    // because the client holds the quit for this answer (see
    // ApplicationQuit.claimQuit) and an R that hangs must not hold it
    // forever; a late answer prepares an R that no quit will name
    const problem = await checkRExecutable(rPath);
    if (problem) {
      return problem;
    }

    this.preparedRVersions.set(rPath, useDefault);
    return '';
  }

  /**
   * Make the given R the one RStudio uses from its next launch on, after
   * checking that it runs as itself: the default R, followed from then on,
   * when `useDefault` is set, and otherwise that installation (see
   * storeChosenR). Resolves to an error message when the R can't be used,
   * and '' otherwise.
   */
  async setDefaultRVersion(rExecutablePath: string, useDefault = false): Promise<string> {
    const rPath = preparedRExecutablePath(rExecutablePath);
    const request = ++this.defaultRVersionRequests;

    // checking takes a while; a later request decides what is kept, and its
    // client ignores the answers to earlier ones
    const problem = await checkRExecutable(rPath);
    if (request !== this.defaultRVersionRequests) {
      return '';
    }
    if (problem) {
      return problem;
    }

    // kept before looking for the default R (see storeRChoice), which a
    // later request then can't be overwritten by
    await storeChosenR(rPath, useDefault);
    return '';
  }

  /**
   * The R in use, the R chosen in RStudio (when it decides which R RStudio
   * uses), and the default R, each as its executable and R version; an
   * entry is empty when there is no such R.
   */
  async getRChoice(): Promise<Record<string, RDescription>> {
    const choice = savedRChoice();
    const chosen = choice !== null && rChoiceApplies(choice) ? choice.path : '';

    const [current, chosenR, defaultRPath] = await Promise.all([
      describeR(this.mainWindow.sessionLauncher?.rPath ?? ''),
      describeR(chosen),
      defaultR(),
    ]);
    return { current, chosen: chosenR, default: await describeR(defaultRPath) };
  }

  /**
   * Make the macOS framework version of R with the given home orthogonal, so
   * that it runs as itself rather than as the framework's default version.
   * Resolves to an error message on failure, and '' otherwise.
   */
  async makeROrthogonal(rHome: string): Promise<string> {
    const interpolation = { escapeValue: false };

    const version = frameworkVersion(rHome);
    if (version === null) {
      return (
        i18next.t('gwtCallbackTs.rUpdateFailed', { path: rHome, error: 'not a framework version', interpolation }) ||
        rHome
      );
    }

    try {
      const prompt = i18next.t('gwtCallbackTs.rUpdatePrompt', { version: version.name, interpolation });
      await makeOrthogonal(version, prompt);
      return '';
    } catch (error: unknown) {
      if (error instanceof AuthorizationCancelledError) {
        return i18next.t('gwtCallbackTs.rUpdateCancelled') || error.message;
      }

      logger().logError(error);
      const message = safeError(error).message;
      return i18next.t('gwtCallbackTs.rUpdateFailed', { path: rHome, error: message, interpolation }) || message;
    }
  }

  collectPendingRVersion(): PendingRVersion | null {
    const pending = this.pendingRVersion;
    this.pendingRVersion = null;
    return pending;
  }

  /**
   * What the session's exit is for, asked once when it exits. An accepted
   * update is installed only by the quit-and-exit it was recorded for: an
   * exit that restarts the session instead (Terminate R, a project switch
   * accepted during a slow shutdown) or that nothing asked for (a crash)
   * forgets it, or a later, unrelated quit would run the installer.
   */
  collectPendingQuitRequest(): PendingQuit {
    const pendingQuit = this.pendingQuit;
    this.pendingQuit = PendingQuit.PendingQuitNone;
    if (pendingQuit !== PendingQuit.PendingQuitAndExit) {
      this.updater.cancelPendingInstall();
    }
    return pendingQuit;
  }

  convertMessageBoxType(type: number): 'info' | 'warning' | 'error' | 'question' {
    // map QMessageBox types to Electron values
    switch (type) {
      case 1:
        return 'info';
      case 2:
        return 'warning';
      case 3:
        return 'error';
      default:
      case 4:
        return 'question';
    }
  }

  convertButtons(buttons: string): string[] {
    return buttons.split('|');
  }

  /**
   * Register a GwtWindow as a possible GwtCallback recipient
   *
   * @param owner GwtWindow to register for GwtCallbacks
   */
  registerOwner(owner: GwtWindow): void {
    this.owners.add(owner);
  }

  /**
   * Unregister a GwtWindow from receiving GwtCallbacks
   *
   * @param owner A GwtWindow that previously registered for GwtCallbacks
   */
  unregisterOwner(owner: GwtWindow): void {
    this.owners.delete(owner);
  }

  /**
   * Parent window for a native dialog that an IPC request asked for: the
   * sender's own window when `focusOwner` is set, else as for
   * dialogParentWindow(), with the sender's window as the requester.
   */
  dialogParentForRequest(channel: string, event: IpcMainInvokeEvent, focusOwner = false): BrowserWindow | undefined {
    const preferred = focusOwner ? this.getSender(channel, event.processId, event.frameId).window : null;
    return this.dialogParentWindow(preferred, BrowserWindow.fromWebContents(event.sender));
  }

  /**
   * Parent window for a native dialog: `preferred`, else the focused window,
   * else `requester` (the window that asked for the dialog) or the main
   * window, whichever is on screen. macOS runs a parentless dialog app-modal
   * without activating the app, so it can open unseen behind the active app
   * or on another display while every RStudio window beeps at a click
   * (#19728). A sheet blocks only its own window (and the app menu, which
   * the modal tracker disables while any native dialog is open).
   */
  dialogParentWindow(preferred?: BrowserWindow | null, requester?: BrowserWindow | null): BrowserWindow | undefined {
    const window = preferred ?? BrowserWindow.getFocusedWindow();
    if (window) {
      return window;
    }

    const candidates = [requester, this.mainWindow.window].filter(
      (candidate): candidate is BrowserWindow => !!candidate && !candidate.isDestroyed(),
    );
    const onScreen = candidates.find((candidate) => isOnScreen(candidate));
    if (onScreen) {
      return onScreen;
    }

    // With every window off screen, only macOS needs a parent, since its
    // parentless dialog blocks every window; AppKit holds the sheet until the
    // user brings its window back. An automation run would hang on a dialog
    // it can never reach, so it stays parentless there. Elsewhere a parentless
    // dialog blocks no window, while an owned one may stay hidden with its
    // minimized owner (Windows).
    return process.platform === 'darwin' && !isAutomated() ? candidates[0] : undefined;
  }

  /**
   * @param event
   * @returns Registered GwtWindow that sent the event (throws if not found)
   */
  getSender(message: string, processId: number, frameId: number): GwtWindow {
    const frame = webFrameMain.fromId(processId, frameId);
    if (frame) {
      for (const win of this.owners) {
        try {
          // Some owners in this.owners may not have been unregistered, but have
          // since been closed/destroyed. If that's the case for an owner, its
          // WebContents (win.window.webContents) will have been destoyed.
          // As a result, when we iterate through owners and hit one that has
          // been destroyed, we get: "TypeError: Object has been destroyed".
          // Then, we error out and cause a satellite window to have blank contents.
          // See https://github.com/rstudio/rstudio/issues/12468 and
          //     https://github.com/rstudio/rstudio/issues/12569
          // To avoid failing, we catch the error and move on to check the next owner.
          if (win.window.webContents.mainFrame === frame) {
            return win;
          }
        } catch (_error: unknown) {
          logger().logDebug('Window WebContents has been destroyed. Skipping this window.');
        }
      }
    }
    const err = new Error(`Received callback ${message} from unknown window`);
    logger().logError(err);
    throw err;
  }

  setErrorPageInfo(info: Map<string, string>): void {
    this.errorPageData = info;
  }
}
