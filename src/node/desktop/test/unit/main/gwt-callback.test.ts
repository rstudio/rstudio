/*
 * gwt-callback.test.ts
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

import { describe } from 'mocha';
import { assert } from 'chai';
import sinon from 'sinon';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  IpcMainInvokeEvent,
  nativeImage,
  webContents,
} from 'electron';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { createSinonStubInstance, StubbedClass } from '../unit-utils';
import i18next from 'i18next';
import { initI18n } from '../../../src/main/i18n-manager';

import { FilePath } from '../../../src/core/file-path';
import { clearApplicationSingleton, setApplication } from '../../../src/main/app-state';
import { Application } from '../../../src/main/application';

import { GwtCallback, PendingQuit } from '../../../src/main/gwt-callback';
import * as DetectR from '../../../src/main/detect-r';
import * as RChoice from '../../../src/main/r-choice';
import { MainWindow } from '../../../src/main/main-window';
import { ElectronDesktopOptions } from '../../../src/main/preferences/electron-desktop-options';
import desktop from '../../../src/native/desktop.node';

// the stand-in R files below, removed once the suite is done
const kFixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'gwt-callback-test-'));

// A stand-in R executable that exists on disk (querying it is stubbed). On
// Windows the path must name bin\<arch>\Rterm.exe, or it is rewritten to one
// (see fixWindowsRExecutablePath) that doesn't exist.
function standInRExecutable(): string {
  if (process.platform !== 'win32') {
    return process.execPath;
  }

  const dir = mkdtempSync(path.join(kFixtureRoot, 'stand-in-r-'));
  const executable = path.join(dir, 'bin', 'x64', 'Rterm.exe');
  mkdirSync(path.dirname(executable), { recursive: true });
  writeFileSync(executable, '');
  return executable;
}

// What querying a stand-in R reports (the query itself is stubbed): an R
// home holding the shared library a session loads on macOS and Linux.
function runningREnvironment(): never {
  const home = mkdtempSync(path.join(kFixtureRoot, 'stand-in-r-home-'));
  mkdirSync(path.join(home, 'lib'));
  writeFileSync(path.join(home, 'lib', 'libR.dylib'), '');
  writeFileSync(path.join(home, 'lib', 'libR.so'), '');
  return { version: '4.4.1', envVars: { R_HOME: home } } as never;
}

const kRunningR = runningREnvironment();

function fakeBrowserWindow(state?: { visible?: boolean; minimized?: boolean; destroyed?: boolean }) {
  return {
    isDestroyed: sinon.stub().returns(state?.destroyed ?? false),
    isVisible: sinon.stub().returns(state?.visible ?? true),
    isMinimized: sinon.stub().returns(state?.minimized ?? false),
    show: sinon.stub(),
    showInactive: sinon.stub(),
    restore: sinon.stub(),
    moveTop: sinon.stub(),
    focus: sinon.stub(),
  };
}

describe('DesktopCallback', () => {
  // GwtCallback registers its ipcMain handlers in the constructor, and a channel
  // can only be handled once per process, so the instance is shared by the suite
  let mainWindow: StubbedClass<MainWindow>;
  let callback: GwtCallback;
  type InvokeHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  const invokeHandlers = new Map<string, InvokeHandler>();

  before(async () => {
    // some messages asserted on come from the translations
    initI18n();
    await new Promise<void>((resolve) => {
      if (i18next.isInitialized) {
        resolve();
      } else {
        i18next.on('initialized', () => resolve());
      }
    });

    mainWindow = createSinonStubInstance(MainWindow);
    const handle = sinon.spy(ipcMain, 'handle');
    callback = new GwtCallback(mainWindow);
    for (const call of handle.getCalls()) {
      invokeHandlers.set(call.args[0], call.args[1] as InvokeHandler);
    }
    handle.restore();
  });

  async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = invokeHandlers.get(channel);
    assert.isDefined(handler, `no handler registered for '${channel}'`);
    return handler!({} as IpcMainInvokeEvent, ...args);
  }

  afterEach(() => {
    sinon.restore();
  });

  after(() => {
    rmSync(kFixtureRoot, { recursive: true, force: true });
  });

  it('can be constructed', () => {
    assert.isNotEmpty(callback);
  });

  describe('setPendingRVersion', () => {
    // a stand-in R that exists on disk; querying it is stubbed
    const rPath = standInRExecutable();

    afterEach(() => {
      callback.collectPendingRVersion();
      callback.setPendingQuit(PendingQuit.PendingQuitNone);
    });

    it('hands over an R that runs, once the quit names it, and only once', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);

      assert.equal(await callback.setPendingRVersion(rPath), '');
      // prepared is not pending: a quit that does not name it leaves it alone
      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload), '');
      assert.isNull(callback.collectPendingRVersion());

      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, rPath), '');
      assert.deepEqual(callback.collectPendingRVersion(), { path: rPath, useDefault: false });
      assert.isNull(callback.collectPendingRVersion());
    });

    it('hands over whether the R was chosen as the default R', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);

      assert.equal(await invoke('desktop_set_pending_r_version', rPath, true), '');
      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, rPath), '');
      assert.deepEqual(callback.collectPendingRVersion(), { path: rPath, useDefault: true });

      // as the latest preparation of that R says
      assert.equal(await invoke('desktop_set_pending_r_version', rPath, false), '');
      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, rPath), '');
      assert.deepEqual(callback.collectPendingRVersion(), { path: rPath, useDefault: false });
    });

    it('refuses a quit naming an R that was not prepared', () => {
      assert.isNotEmpty(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, '/no/such/R'));
      assert.equal(callback.collectPendingQuitRequest(), PendingQuit.PendingQuitNone);
      assert.isNull(callback.collectPendingRVersion());
    });

    it('has nothing pending by default', () => {
      assert.isNull(callback.collectPendingRVersion());
    });

    it('refuses an R that is missing or fails to run', async () => {
      const detect = sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([null as never, new Error('boom')]);

      assert.isNotEmpty(await callback.setPendingRVersion(rPath));
      assert.isNotEmpty(await callback.setPendingRVersion('/no/such/R'));
      assert.isTrue(detect.calledOnce);
      assert.isNull(callback.collectPendingRVersion());
    });

    it('answers with an error rather than failing', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').rejects(new Error('boom'));

      assert.include(await callback.setPendingRVersion(rPath), 'boom');
      assert.isNull(callback.collectPendingRVersion());
    });

    it('refuses an R without the shared library a session needs on macOS and Linux', async function () {
      if (process.platform === 'win32') {
        this.skip();
      }

      const home = mkdtempSync(path.join(os.tmpdir(), 'stand-in-r-home-'));
      const environment = { version: '4.4.1', envVars: { R_HOME: home } };
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([environment as never, null]);

      const library = process.platform === 'darwin' ? 'libR.dylib' : 'libR.so';
      assert.include(await callback.setPendingRVersion(rPath), library);
      rmSync(home, { recursive: true, force: true });
    });

    it('forgets the R when the quit it was meant for is abandoned', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);

      assert.equal(await callback.setPendingRVersion(rPath), '');
      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, rPath), '');

      callback.setPendingQuit(PendingQuit.PendingQuitNone);
      assert.isNull(callback.collectPendingRVersion());
    });

    it('finds the R a quit names by the path it was prepared with, on x64 windows', async function () {
      // the desktop app is built for x64 only, and runs emulated on ARM64 Windows
      if (process.platform !== 'win32' || process.arch !== 'x64') {
        this.skip();
      }
      const detect = sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);

      // the client names bin\R.exe; the R prepared and launched is bin\x64\Rterm.exe
      const binDir = path.join(mkdtempSync(path.join(kFixtureRoot, 'stand-in-r-')), 'bin');
      const x64Dir = path.join(binDir, 'x64');
      mkdirSync(x64Dir, { recursive: true });
      const chosen = path.join(binDir, 'R.exe');
      const rterm = path.join(x64Dir, 'Rterm.exe');
      writeFileSync(chosen, '');
      writeFileSync(rterm, '');

      assert.equal(await callback.setPendingRVersion(chosen), '');
      assert.isTrue(detect.calledOnceWith(rterm));
      assert.equal(callback.setPendingQuit(PendingQuit.PendingQuitRestartAndReload, chosen), '');
      assert.deepEqual(callback.collectPendingRVersion(), { path: rterm, useDefault: false });
    });
  });

  describe('setDefaultRVersion', () => {
    // a stand-in R that exists on disk; querying it is stubbed
    const rPath = standInRExecutable();

    it('stores an R that runs as the one RStudio uses', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);
      const store = sinon.stub(DetectR, 'storeChosenR').resolves();

      assert.equal(await callback.setDefaultRVersion(rPath), '');
      assert.isTrue(store.calledOnceWithExactly(rPath, false));
    });

    it('stores the default R, chosen as such, to be followed', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);
      const store = sinon.stub(DetectR, 'storeChosenR').resolves();

      assert.equal(await invoke('desktop_set_default_r_version', rPath, true), '');
      assert.isTrue(store.calledOnceWithExactly(rPath, true));
    });

    it('stores nothing for an R that is missing or fails to run', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([null as never, new Error('boom')]);
      const store = sinon.stub(DetectR, 'storeChosenR').resolves();

      assert.include(await callback.setDefaultRVersion(rPath), 'boom');
      assert.isNotEmpty(await callback.setDefaultRVersion('/no/such/R'));
      assert.isFalse(store.called);
    });

    it('lets a later request decide what is stored', async () => {
      // the first R takes longer to check than the second
      let answerFirst: ((value: unknown) => void) | undefined;
      const detect = sinon.stub(DetectR, 'detectREnvironmentAsync');
      detect.onFirstCall().returns(new Promise((resolve) => (answerFirst = resolve)) as never);
      detect.onSecondCall().resolves([kRunningR, null]);
      const store = sinon.stub(DetectR, 'storeChosenR').resolves();

      const first = callback.setDefaultRVersion(rPath);
      const second = callback.setDefaultRVersion(rPath);
      assert.equal(await second, '');
      answerFirst!([kRunningR, null]);
      assert.equal(await first, '');

      assert.isTrue(store.calledOnce);
    });

    it('is registered for the client', async () => {
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([kRunningR, null]);
      sinon.stub(DetectR, 'storeChosenR').resolves();

      assert.equal(await invoke('desktop_set_default_r_version', rPath, false), '');
    });
  });

  describe('getRChoice', () => {
    it('describes the chosen R only while it decides which R RStudio uses', async () => {
      sinon.stub(DetectR, 'defaultR').resolves('');
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([{ version: '4.4.1' } as never, null]);
      const saved = sinon.stub(RChoice, 'savedRChoice').returns({ path: '/opt/R/4.4.1/bin/R', rstudioWhichR: '' });
      const applies = sinon.stub(RChoice, 'rChoiceApplies').returns(true);

      const choice = (await invoke('desktop_get_r_choice')) as Record<string, { path: string; version: string }>;
      assert.deepEqual(choice.chosen, { path: '/opt/R/4.4.1/bin/R', version: '4.4.1' });
      assert.deepEqual(choice.default, { path: '', version: '' });

      applies.returns(false);
      assert.deepEqual((await callback.getRChoice()).chosen, { path: '', version: '' });

      saved.returns(null);
      assert.deepEqual((await callback.getRChoice()).chosen, { path: '', version: '' });
    });
  });

  describe('collectPendingQuitRequest', () => {
    afterEach(() => {
      callback.setPendingQuit(PendingQuit.PendingQuitNone);
    });

    it('hands the pending quit over once', () => {
      callback.setPendingQuit(PendingQuit.PendingQuitAndExit);
      assert.equal(callback.collectPendingQuitRequest(), PendingQuit.PendingQuitAndExit);
      assert.equal(callback.collectPendingQuitRequest(), PendingQuit.PendingQuitNone);
    });

    it('keeps an accepted update only for the quit-and-exit it was recorded for', () => {
      const cancel = sinon.stub(callback.updater, 'cancelPendingInstall');

      callback.setPendingQuit(PendingQuit.PendingQuitAndExit);
      callback.collectPendingQuitRequest();
      assert.isTrue(cancel.notCalled);

      // the session exits to restart (Terminate R, a project switch), or crashed
      for (const other of [
        PendingQuit.PendingQuitRestartAndReload,
        PendingQuit.PendingQuitAndRestart,
        PendingQuit.PendingQuitNone,
      ]) {
        cancel.resetHistory();
        callback.setPendingQuit(other);
        callback.collectPendingQuitRequest();
        assert.isTrue(cancel.called, `collected as ${PendingQuit[other]}`);
      }
    });
  });

  describe('makeROrthogonal', () => {
    it('only touches versions in the R framework', async () => {
      assert.isNotEmpty(await callback.makeROrthogonal('/opt/R/4.4.1/lib/R'));
      assert.isNotEmpty(await callback.makeROrthogonal('/Library/Frameworks/R.framework/Versions/Current/Resources'));
    });
  });

  describe('dialogParentWindow', () => {
    // on macOS a parentless native dialog is app-modal: every RStudio window
    // beeps at a click while the alert may sit unseen behind another app
    // (#19728), so a dialog gets a parent even when RStudio is not focused
    it('prefers the requested window, then the focused window', () => {
      const preferred = fakeBrowserWindow() as unknown as BrowserWindow;
      const focused = fakeBrowserWindow() as unknown as BrowserWindow;
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(focused);

      assert.strictEqual(callback.dialogParentWindow(preferred, requester), preferred);
      assert.strictEqual(callback.dialogParentWindow(null, requester), focused);
    });

    it('falls back to the window that asked, then the main window, when nothing is focused', () => {
      const main = fakeBrowserWindow() as unknown as BrowserWindow;
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = main;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);

      assert.strictEqual(callback.dialogParentWindow(null, requester), requester);
      assert.strictEqual(callback.dialogParentWindow(null, null), main);
      assert.strictEqual(
        callback.dialogParentWindow(null, fakeBrowserWindow({ destroyed: true }) as unknown as BrowserWindow),
        main,
      );
    });

    it('prefers a window on screen to an off-screen window that asked', () => {
      const main = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = main;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);

      for (const state of [{ minimized: true }, { visible: false }]) {
        const requester = fakeBrowserWindow(state) as unknown as BrowserWindow;
        assert.strictEqual(callback.dialogParentWindow(null, requester), main, JSON.stringify(state));
      }
    });

    // the sheet shows once the user brings the window back, while a parentless
    // dialog would block every window from wherever it opened
    it('parents on a minimized or hidden window on macOS outside automation mode', () => {
      sinon.stub(process, 'platform').value('darwin');
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);

      for (const state of [{ minimized: true }, { visible: false }]) {
        const main = fakeBrowserWindow(state) as unknown as BrowserWindow;
        mainWindow.window = main;
        assert.strictEqual(callback.dialogParentWindow(), main, JSON.stringify(state));

        // with every window off screen, the one that asked keeps the dialog
        const requester = fakeBrowserWindow(state) as unknown as BrowserWindow;
        assert.strictEqual(callback.dialogParentWindow(null, requester), requester, JSON.stringify(state));
      }

      mainWindow.window = fakeBrowserWindow({ destroyed: true }) as unknown as BrowserWindow;
      assert.isUndefined(callback.dialogParentWindow());
    });

    // a parentless dialog blocks no window there, while Windows may keep an
    // owned dialog hidden with its minimized owner
    it('stays parentless off macOS when every window is off screen', () => {
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      const platform = sinon.stub(process, 'platform');

      for (const name of ['win32', 'linux']) {
        platform.value(name);
        for (const state of [{ minimized: true }, { visible: false }]) {
          mainWindow.window = fakeBrowserWindow(state) as unknown as BrowserWindow;
          const requester = fakeBrowserWindow(state) as unknown as BrowserWindow;
          assert.isUndefined(callback.dialogParentWindow(null, requester), `${name} ${JSON.stringify(state)}`);
        }

        // while a window on screen is still used
        const main = fakeBrowserWindow() as unknown as BrowserWindow;
        mainWindow.window = main;
        assert.strictEqual(callback.dialogParentWindow(), main, name);
      }
    });

    it('falls back to the main window in automation mode', () => {
      const main = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = main;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);

      app.commandLine.appendSwitch('automation-agent');
      try {
        assert.strictEqual(callback.dialogParentWindow(), main);
      } finally {
        app.commandLine.removeSwitch('automation-agent');
      }
    });

    // a sheet on a window that is not on screen is held until the window comes
    // back, so the run would hang on a dialog it can never dismiss
    it('stays parentless in automation mode when the main window is off screen', () => {
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);

      app.commandLine.appendSwitch('automation-agent');
      try {
        for (const state of [{ minimized: true }, { visible: false }, { destroyed: true }]) {
          mainWindow.window = fakeBrowserWindow(state) as unknown as BrowserWindow;
          assert.isUndefined(callback.dialogParentWindow(), JSON.stringify(state));

          // nor does an off-screen window that asked get it
          const requester = fakeBrowserWindow({ minimized: true }) as unknown as BrowserWindow;
          assert.isUndefined(callback.dialogParentWindow(null, requester), JSON.stringify(state));
        }

        // nor is an off-screen window that asked used, while the main window is there
        const main = fakeBrowserWindow() as unknown as BrowserWindow;
        mainWindow.window = main;
        const offScreen = fakeBrowserWindow({ minimized: true }) as unknown as BrowserWindow;
        assert.strictEqual(callback.dialogParentWindow(null, offScreen), main);

        // while a window that asked and is on screen is used with the main window off screen
        mainWindow.window = fakeBrowserWindow({ minimized: true }) as unknown as BrowserWindow;
        const onScreen = fakeBrowserWindow() as unknown as BrowserWindow;
        assert.strictEqual(callback.dialogParentWindow(null, onScreen), onScreen);
      } finally {
        app.commandLine.removeSwitch('automation-agent');
      }
    });
  });

  describe('desktop_show_message_box', () => {
    // The window a message box asked for by `sender` is shown on, or
    // undefined when it is shown parentless.
    async function messageBoxParent(sender: object): Promise<unknown> {
      const showMessageBox = sinon.stub(dialog, 'showMessageBox').resolves({ response: 1, checkboxChecked: false });

      setApplication(new Application());
      try {
        const handler = invokeHandlers.get('desktop_show_message_box');
        assert.isDefined(handler);
        const event = { sender } as unknown as IpcMainInvokeEvent;
        const result = await handler!(
          event,
          1,
          'Update Available',
          'A newer build is available.',
          'Install|Later',
          0,
          1,
        );
        assert.deepEqual(result, { response: 1, checkboxChecked: false });
      } finally {
        clearApplicationSingleton();
      }

      assert.isTrue(showMessageBox.calledOnce);
      const args = showMessageBox.firstCall.args as unknown[];
      return args.length === 2 ? args[0] : undefined;
    }

    // e.g. the Update Available prompt at startup, which finishes while the
    // user is in another app (#19728)
    it('attaches to the window that asked when RStudio is not focused', async () => {
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      sinon.stub(BrowserWindow, 'fromWebContents').callsFake((contents) => (contents === sender ? requester : null));

      assert.strictEqual(await messageBoxParent(sender), requester);
    });

    it('attaches to the focused window over the window that asked', async () => {
      const focused = fakeBrowserWindow() as unknown as BrowserWindow;
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(focused);
      sinon.stub(BrowserWindow, 'fromWebContents').callsFake((contents) => (contents === sender ? requester : null));

      assert.strictEqual(await messageBoxParent(sender), focused);
    });

    it('attaches to the main window when the sender has no window', async () => {
      const main = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = main;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      sinon.stub(BrowserWindow, 'fromWebContents').returns(null);

      assert.strictEqual(await messageBoxParent({}), main);
    });

    it('is parentless off macOS when every window is off screen', async () => {
      sinon.stub(process, 'platform').value('win32');
      mainWindow.window = fakeBrowserWindow({ minimized: true }) as unknown as BrowserWindow;
      const requester = fakeBrowserWindow({ minimized: true }) as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      sinon.stub(BrowserWindow, 'fromWebContents').callsFake((contents) => (contents === sender ? requester : null));

      assert.isUndefined(await messageBoxParent(sender));
    });
  });

  describe('unimplemented callbacks', () => {
    it('show their message on the main window when RStudio is not focused', async () => {
      const main = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = main;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      const showMessageBox = sinon.stub(dialog, 'showMessageBox').resolves({ response: 0, checkboxChecked: false });

      setApplication(new Application());
      try {
        callback.unimpl('desktop_get_proxy_port_number');

        // let the modal tracker settle before the application goes away
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        clearApplicationSingleton();
      }

      assert.isTrue(showMessageBox.calledOnce);
      assert.strictEqual(showMessageBox.firstCall.args[0] as unknown, main);
    });
  });

  describe('file dialogs', () => {
    const dir = os.tmpdir();

    // each handler's arguments up to focusOwner, which it takes last
    const cases: { channel: string; args: unknown[]; show: 'showOpenDialog' | 'showSaveDialog' }[] = [
      { channel: 'desktop_get_open_file_name', args: ['Open', 'Open', dir, '', false], show: 'showOpenDialog' },
      { channel: 'desktop_get_save_file_name', args: ['Save', 'Save', dir, '', false], show: 'showSaveDialog' },
      { channel: 'desktop_get_existing_directory', args: ['Choose', 'Choose', dir], show: 'showOpenDialog' },
    ];

    async function assertFileDialogsShownOn(
      expected: BrowserWindow,
      sender: object,
      focusOwner: boolean,
    ): Promise<void> {
      const shows = {
        showOpenDialog: sinon.stub(dialog, 'showOpenDialog').resolves({ canceled: true, filePaths: [] }),
        showSaveDialog: sinon.stub(dialog, 'showSaveDialog').resolves({ canceled: true, filePath: '' }),
      };

      setApplication(new Application());
      try {
        for (const { channel, args, show } of cases) {
          shows[show].resetHistory();
          const handler = invokeHandlers.get(channel);
          assert.isDefined(handler, channel);
          await handler!({ sender } as unknown as IpcMainInvokeEvent, ...args, focusOwner);

          assert.isTrue(shows[show].calledOnce, channel);
          assert.strictEqual(shows[show].firstCall.args[0] as unknown, expected, channel);
        }
      } finally {
        clearApplicationSingleton();
      }
    }

    it('attach to the window that asked when RStudio is not focused', async () => {
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      mainWindow.window = fakeBrowserWindow() as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(null);
      sinon.stub(BrowserWindow, 'fromWebContents').callsFake((contents) => (contents === sender ? requester : null));

      await assertFileDialogsShownOn(requester, sender, false);
    });

    it('attach to the focused window over the window that asked', async () => {
      const focused = fakeBrowserWindow() as unknown as BrowserWindow;
      const requester = fakeBrowserWindow() as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(focused);
      sinon.stub(BrowserWindow, 'fromWebContents').callsFake((contents) => (contents === sender ? requester : null));

      await assertFileDialogsShownOn(focused, sender, false);
    });

    it('attach to the sending window with focusOwner, over the focused window', async () => {
      const owner = fakeBrowserWindow() as unknown as BrowserWindow;
      const sender = {};
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(fakeBrowserWindow() as unknown as BrowserWindow);
      sinon.stub(BrowserWindow, 'fromWebContents').returns(null);
      const getSender = sinon.stub(callback, 'getSender').returns({ window: owner } as never);

      await assertFileDialogsShownOn(owner, sender, true);
      assert.deepEqual(
        getSender.getCalls().map((call) => call.args[0]),
        cases.map(({ channel }) => channel),
      );
    });
  });

  describe('desktop_bring_main_frame_to_front', () => {
    it('focuses the main window', () => {
      const main = fakeBrowserWindow();
      mainWindow.window = main as unknown as BrowserWindow;
      ipcMain.emit('desktop_bring_main_frame_to_front');

      assert.isTrue(main.focus.calledOnce);
    });

    it('leaves a visible main window alone in automation mode', () => {
      const main = fakeBrowserWindow();
      mainWindow.window = main as unknown as BrowserWindow;

      app.commandLine.appendSwitch('automation-agent');
      try {
        ipcMain.emit('desktop_bring_main_frame_to_front');
      } finally {
        app.commandLine.removeSwitch('automation-agent');
      }

      assert.isFalse(main.focus.called);
      assert.isFalse(main.show.called);
      assert.isFalse(main.showInactive.called);
      assert.isFalse(main.moveTop.called);
    });
  });

  describe('desktop_set_background_color', () => {
    it('remembers the color and paints the sending window with it', () => {
      const setBackgroundColor = sinon.stub(ElectronDesktopOptions(), 'setBackgroundColor');
      const window = { setBackgroundColor: sinon.stub() };
      sinon.stub(BrowserWindow, 'fromWebContents').returns(window as unknown as BrowserWindow);

      ipcMain.emit('desktop_set_background_color', { sender: {} }, [50, 76, 99]);

      assert.isTrue(setBackgroundColor.calledOnceWithExactly('#324c63'));
      assert.isTrue(window.setBackgroundColor.calledOnceWithExactly('#324c63'));
    });

    it('ignores a value that is not a color', () => {
      const setBackgroundColor = sinon.stub(ElectronDesktopOptions(), 'setBackgroundColor');
      const fromWebContents = sinon.stub(BrowserWindow, 'fromWebContents');

      ipcMain.emit('desktop_set_background_color', { sender: {} }, [50, 76]);
      ipcMain.emit('desktop_set_background_color', { sender: {} }, [50, 76, 256]);
      ipcMain.emit('desktop_set_background_color', { sender: {} }, '#324c63');

      assert.isFalse(setBackgroundColor.called);
      assert.isFalse(fromWebContents.called);
    });
  });

  describe('desktop_activate_minimal_window', () => {
    function namedWindow(name: string) {
      return { ...fakeBrowserWindow(), webContents: { mainFrame: { name: name } } };
    }

    it('focuses the named window', () => {
      const viewer = namedWindow('viewer');
      sinon.stub(BrowserWindow, 'getAllWindows').returns([viewer as unknown as BrowserWindow]);
      ipcMain.emit('desktop_activate_minimal_window', {}, 'viewer');

      assert.isTrue(viewer.moveTop.calledOnce);
      assert.isTrue(viewer.focus.calledOnce);
    });

    it('leaves a visible window alone in automation mode', () => {
      const viewer = namedWindow('viewer');
      sinon.stub(BrowserWindow, 'getAllWindows').returns([viewer as unknown as BrowserWindow]);

      app.commandLine.appendSwitch('automation-agent');
      try {
        ipcMain.emit('desktop_activate_minimal_window', {}, 'viewer');
      } finally {
        app.commandLine.removeSwitch('automation-agent');
      }

      assert.isFalse(viewer.focus.called);
      assert.isFalse(viewer.show.called);
      assert.isFalse(viewer.showInactive.called);
      assert.isFalse(viewer.moveTop.called);
    });
  });

  describe('desktop_bring_main_frame_behind_active', () => {
    // this callback means "make the main window as visible as possible, but leave
    // focus alone"; touching focus at all strands it on the main window under
    // window managers with focus-stealing prevention (#18635)
    function emit(main: ReturnType<typeof fakeBrowserWindow>, active: unknown) {
      mainWindow.window = main as unknown as BrowserWindow;
      sinon.stub(BrowserWindow, 'getFocusedWindow').returns(active as BrowserWindow | null);
      ipcMain.emit('desktop_bring_main_frame_behind_active');
    }

    it('restacks an already-visible main window beneath the active one', () => {
      const main = fakeBrowserWindow({ visible: true, minimized: false });
      const active = fakeBrowserWindow();
      emit(main, active);

      assert.isTrue(main.moveTop.calledOnce);
      assert.isTrue(active.moveTop.calledOnce);
      assert.isTrue(main.moveTop.calledBefore(active.moveTop));
      assert.isFalse(main.show.called);
      assert.isFalse(main.showInactive.called);
      assert.isFalse(main.restore.called);
    });

    it('surfaces a hidden main window without activating it', () => {
      const main = fakeBrowserWindow({ visible: false, minimized: false });
      emit(main, fakeBrowserWindow());

      assert.isTrue(main.showInactive.calledOnce);
      assert.isTrue(main.moveTop.calledOnce);
      assert.isFalse(main.show.called);
    });

    it('de-miniaturizes a minimized main window without activating it when it can', () => {
      // Windows: showInactive() is SW_SHOWNOACTIVATE, so the window is back on
      // screen and no longer minimized without focus having moved
      const main = fakeBrowserWindow({ visible: true, minimized: true });
      main.isMinimized = sinon.stub().onFirstCall().returns(true).returns(false);
      const active = fakeBrowserWindow();
      emit(main, active);

      assert.isTrue(main.showInactive.calledOnce);
      assert.isFalse(main.restore.called);
      assert.isFalse(active.focus.called);
      assert.isTrue(main.moveTop.calledOnce);
    });

    it('hands focus back when de-miniaturizing had to activate the main window', () => {
      // macOS and X11: showInactive() leaves the window minimized, and restore()
      // is an activating call there, so focus has to be returned explicitly
      const main = fakeBrowserWindow({ visible: true, minimized: true });
      const active = fakeBrowserWindow();
      emit(main, active);

      assert.isTrue(main.restore.calledOnce);
      assert.isTrue(main.moveTop.calledOnce);
      assert.isFalse(main.show.called);
      assert.isFalse(main.focus.called);
      assert.isTrue(active.focus.calledOnce);
      assert.isTrue(active.moveTop.calledBefore(active.focus));
    });

    it('never focuses either window unless the main window was minimized', () => {
      for (const state of [
        { visible: true, minimized: false },
        { visible: false, minimized: false },
      ]) {
        const main = fakeBrowserWindow(state);
        const active = fakeBrowserWindow();
        emit(main, active);

        assert.isFalse(main.focus.called, `main focused for ${JSON.stringify(state)}`);
        assert.isFalse(active.focus.called, `active focused for ${JSON.stringify(state)}`);
        sinon.restore();
      }
    });

    it('does nothing when the main window is itself the active window', () => {
      const main = fakeBrowserWindow({ visible: false, minimized: true });
      emit(main, main);

      assert.isFalse(main.showInactive.called);
      assert.isFalse(main.restore.called);
      assert.isFalse(main.moveTop.called);
    });

    it('does nothing when no window is focused', () => {
      const main = fakeBrowserWindow({ visible: false, minimized: true });
      emit(main, null);

      assert.isFalse(main.showInactive.called);
      assert.isFalse(main.restore.called);
      assert.isFalse(main.moveTop.called);
    });
  });

  describe('clipboard handlers', () => {
    let tempDir: string;
    let heldWrites: (() => void)[] = [];

    const tick = async () => new Promise((resolve) => setTimeout(resolve, 20));

    // Stub clipboard.writeText so each write stays pending until released,
    // standing in for a slow async write; onWrite runs when it completes.
    function holdTextWrites(onWrite?: (text: string) => void) {
      sinon.stub(clipboard, 'writeText').callsFake(async (text: string) => {
        await new Promise<void>((resolve) => heldWrites.push(resolve));
        onWrite?.(text);
      });
    }

    async function releaseWrites() {
      heldWrites.forEach((release) => release());
      heldWrites = [];
      await tick();
    }

    beforeEach(() => {
      tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gwt-callback-clipboard-')));
    });

    // the clipboard write queue is process-wide, so a write a failed test left
    // pending would stall every later read that waits on it
    afterEach(async () => {
      await releaseWrites();
      clipboard.clear();
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('desktop_get_clipboard_text returns the clipboard text', async () => {
      await clipboard.writeText('clipboard text');
      assert.equal(await invoke('desktop_get_clipboard_text'), 'clipboard text');
    });

    // the renderer fires a write and may read straight back (an Emacs kill
    // followed by a yank), so a read must not overtake a pending async write
    it('desktop_get_clipboard_text waits for a pending write', async () => {
      let contents = 'old';
      holdTextWrites((text) => (contents = text));
      sinon.stub(clipboard, 'readText').callsFake(async () => contents);

      ipcMain.emit('desktop_set_clipboard_text', {}, 'new');
      const result = invoke('desktop_get_clipboard_text');
      await tick();
      await releaseWrites();
      assert.equal(await result, 'new');
    });

    it('desktop_get_clipboard_uris and _image wait for a pending write', async () => {
      holdTextWrites();
      const read = sinon.stub(clipboard, 'read').resolves([]);

      ipcMain.emit('desktop_set_clipboard_text', {}, 'new');
      const results = Promise.all([invoke('desktop_get_clipboard_uris'), invoke('desktop_get_clipboard_image')]);
      await tick();
      assert.isFalse(read.called, 'read before the write finished');

      await releaseWrites();
      assert.deepEqual(await results, [[], '']);
      assert.isTrue(read.calledTwice);
    });

    // a rejected IPC call never reaches the renderer's callback, so a failed
    // read must still answer or a visual-editor paste would hang
    it('desktop_get_clipboard_uris and _image treat a failed read as empty', async () => {
      sinon.stub(clipboard, 'read').rejects(new Error('clipboard unavailable'));
      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), []);
      assert.equal(await invoke('desktop_get_clipboard_image'), '');
    });

    it('desktop_copy_page_region_to_clipboard writes after a pending write', async () => {
      const bitmap = Buffer.alloc(2 * 2 * 4, 0xff);
      const image = nativeImage.createFromBitmap(bitmap, { width: 2, height: 2 });
      mainWindow.window = { capturePage: sinon.stub().resolves(image) } as unknown as BrowserWindow;
      holdTextWrites();
      const write = sinon.spy(clipboard, 'write');

      ipcMain.emit('desktop_set_clipboard_text', {}, 'new');
      const copied = invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
      await tick();
      assert.isFalse(write.called, 'image written before the pending write finished');

      await releaseWrites();
      await copied;
      assert.isTrue(write.calledOnce);
      assert.isTrue(await clipboard.has('image/png'));
    });

    it('desktop_copy_page_region_to_clipboard keeps its place while capturing', async () => {
      const bitmap = Buffer.alloc(2 * 2 * 4, 0xff);
      const image = nativeImage.createFromBitmap(bitmap, { width: 2, height: 2 });
      let finishCapture: (() => void) | undefined;
      const capturePage = sinon.stub().callsFake(async () => {
        await new Promise<void>((resolve) => (finishCapture = resolve));
        return image;
      });
      mainWindow.window = { capturePage } as unknown as BrowserWindow;
      const order: string[] = [];
      sinon.stub(clipboard, 'writeText').callsFake(async () => {
        order.push('text');
      });
      sinon.stub(clipboard, 'write').callsFake(async () => {
        order.push('image');
      });

      const copied = invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
      await tick();
      ipcMain.emit('desktop_set_clipboard_text', {}, 'copied during capture');
      await tick();
      assert.isDefined(finishCapture, 'capture never started');
      finishCapture!();
      await copied;
      await tick();

      assert.deepEqual(order, ['image', 'text']);
    });

    // the screen can change while earlier writes finish, so the capture must
    // not wait for them the way the clipboard write does
    it('desktop_copy_page_region_to_clipboard captures without waiting for a pending write', async () => {
      const bitmap = Buffer.alloc(2 * 2 * 4, 0xff);
      const capturePage = sinon.stub().resolves(nativeImage.createFromBitmap(bitmap, { width: 2, height: 2 }));
      mainWindow.window = { capturePage } as unknown as BrowserWindow;
      holdTextWrites();

      ipcMain.emit('desktop_set_clipboard_text', {}, 'pending');
      const copied = invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
      await tick();
      assert.isTrue(capturePage.calledOnce, 'capture waited for the pending write');

      await releaseWrites();
      await copied;
    });

    it('desktop_copy_page_region_to_clipboard leaves the clipboard alone when capture fails', async () => {
      mainWindow.window = {
        capturePage: sinon.stub().rejects(new Error('capture failed')),
      } as unknown as BrowserWindow;
      const write = sinon.stub(clipboard, 'write').resolves();

      await invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
      assert.isFalse(write.called);
    });

    // the queued write only awaits the capture once earlier writes finish, so
    // a conversion failure before then must already be handled
    it('desktop_copy_page_region_to_clipboard handles a PNG conversion failure', async () => {
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        const image = {
          toPNG: () => {
            throw new Error('encode failed');
          },
        };
        mainWindow.window = { capturePage: sinon.stub().resolves(image) } as unknown as BrowserWindow;
        holdTextWrites();
        const write = sinon.stub(clipboard, 'write').resolves();

        ipcMain.emit('desktop_set_clipboard_text', {}, 'pending');
        const copied = invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
        await tick();
        await releaseWrites();
        await copied;

        assert.isFalse(unhandled.called, 'conversion failure was not handled');
        assert.isFalse(write.called);
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    // a synchronous throw (e.g. a destroyed window) must still resolve the
    // handler, or the copy-plot dialog waiting on it never closes
    it('desktop_copy_page_region_to_clipboard resolves when capture throws synchronously', async () => {
      mainWindow.window = {
        capturePage: () => {
          throw new Error('Object has been destroyed');
        },
      } as unknown as BrowserWindow;
      const write = sinon.stub(clipboard, 'write').resolves();

      await invoke('desktop_copy_page_region_to_clipboard', 0, 0, 2, 2);
      assert.isFalse(write.called);
    });

    it('desktop_clean_clipboard waits for a pending write', async () => {
      holdTextWrites();
      const clean = sinon.stub(desktop, 'cleanClipboard');

      ipcMain.emit('desktop_set_clipboard_text', {}, 'pending');
      ipcMain.emit('desktop_clean_clipboard', {}, false);
      await tick();
      assert.isFalse(clean.called, 'cleaned before the pending write finished');

      await releaseWrites();
      assert.isTrue(clean.calledOnceWith(false));
    });

    it('desktop_clipboard_paste waits for a pending write', async () => {
      let contents = 'old';
      let pasted: string | undefined;
      holdTextWrites((text) => (contents = text));
      const target = {
        isDestroyed: sinon.stub().returns(false),
        paste: sinon.stub().callsFake(() => (pasted = contents)),
      };
      sinon.stub(webContents, 'getFocusedWebContents').returns(target as unknown as Electron.WebContents);

      ipcMain.emit('desktop_set_clipboard_text', {}, 'new');
      ipcMain.emit('desktop_clipboard_paste', {});
      await tick();
      assert.isFalse(target.paste.called, 'pasted before the write finished');

      await releaseWrites();
      assert.equal(pasted, 'new');
    });

    // the window can close while the write is pending; pasting into its
    // destroyed WebContents would throw from a promise nothing awaits
    it('desktop_clipboard_paste skips a target destroyed during a pending write', async () => {
      holdTextWrites();
      const target = { isDestroyed: sinon.stub().returns(false), paste: sinon.stub() };
      sinon.stub(webContents, 'getFocusedWebContents').returns(target as unknown as Electron.WebContents);

      ipcMain.emit('desktop_set_clipboard_text', {}, 'new');
      ipcMain.emit('desktop_clipboard_paste', {});
      await tick();
      assert.lengthOf(heldWrites, 1, 'write never started');
      target.isDestroyed.returns(true);
      await releaseWrites();

      assert.isFalse(target.paste.called);
    });

    // file names that need percent-encoding in a URI must come back as the
    // plain filesystem paths
    it('desktop_get_clipboard_uris returns the paths of copied files', async () => {
      const files = ['plain.txt', 'with space.txt', 'café.txt'].map((name) => path.join(tempDir, name));
      files.forEach((file) => writeFileSync(file, ''));
      const uris = files.map((file) => pathToFileURL(file).href);
      await clipboard.write([new ClipboardItem({ 'text/uri-list': uris.join('\r\n') })]);

      const expected = process.platform === 'win32' ? files.map((file) => file.replace(/\\/g, '/')) : files;
      // macOS hands back file names in decomposed Unicode (NFD); the file
      // system treats both forms as the same file
      const actual = (await invoke('desktop_get_clipboard_uris')) as string[];
      assert.deepEqual(
        actual.map((file) => file.normalize('NFC')),
        expected.map((file) => file.normalize('NFC')),
      );
      actual.forEach((file) => assert.isTrue(existsSync(file), `${file} does not exist`));
    });

    it('desktop_get_clipboard_uris drops entries that are not valid file URIs', async () => {
      // an encoded separator is rejected by fileURLToPath on every platform
      const valid = pathToFileURL(path.join(tempDir, 'kept.txt')).href;
      const entries = ['file:///a%2Fb', 'https://example.com/plot.png', '# comment', valid];
      const item = new ClipboardItem({ 'text/uri-list': entries.join('\r\n') });
      sinon.stub(clipboard, 'read').resolves([item]);

      const expected = path.join(tempDir, 'kept.txt');
      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), [
        process.platform === 'win32' ? expected.replace(/\\/g, '/') : expected,
      ]);
    });

    // On Linux, Chromium 148+ reads the URI list through the XDG file transfer
    // portal when a file manager offers it, and hands back an empty list when
    // the portal lookup fails. The file manager's own list still names the files.
    it('desktop_get_clipboard_uris falls back to the copied-files list', async () => {
      const files = ['plain.txt', 'with space.txt'].map((name) => path.join(tempDir, name));
      const uris = files.map((file) => pathToFileURL(file).href);
      const data: Record<string, string> = {
        'text/uri-list': '',
        'electron application/osclipboard;format="x-special/gnome-copied-files"': ['cut', ...uris].join('\n'),
      };
      const item = {
        types: Object.keys(data),
        getType: sinon.stub().callsFake(async (type: string) => new Blob([data[type]])),
      };
      sinon.stub(clipboard, 'read').resolves([item as unknown as ClipboardItem]);

      const expected = process.platform === 'win32' ? files.map((file) => file.replace(/\\/g, '/')) : files;
      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), expected);
    });

    it('desktop_get_clipboard_uris prefers a non-empty URI list to the copied-files list', async () => {
      const [fromUriList, fromCopiedFiles] = ['uri-list.txt', 'copied-files.txt'].map((name) =>
        path.join(tempDir, name),
      );
      const data: Record<string, string> = {
        'text/uri-list': pathToFileURL(fromUriList).href,
        'electron application/osclipboard;format="x-special/gnome-copied-files"': [
          'copy',
          pathToFileURL(fromCopiedFiles).href,
        ].join('\n'),
      };
      const item = {
        types: Object.keys(data),
        getType: sinon.stub().callsFake(async (type: string) => new Blob([data[type]])),
      };
      sinon.stub(clipboard, 'read').resolves([item as unknown as ClipboardItem]);

      const expected = process.platform === 'win32' ? fromUriList.replace(/\\/g, '/') : fromUriList;
      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), [expected]);
    });

    // the renderer never calls back on a rejected IPC call, so every failed
    // read has to come back as an empty result instead
    it('desktop_get_clipboard_text treats a failed read as empty', async () => {
      sinon.stub(clipboard, 'readText').rejects(new Error('clipboard unavailable'));
      assert.equal(await invoke('desktop_get_clipboard_text'), '');
    });

    it('desktop_get_global_mouse_selection treats a failed read as empty', async function () {
      if (process.platform !== 'linux') {
        this.skip();
      }
      sinon.stub(clipboard.selection, 'readText').rejects(new Error('selection unavailable'));
      assert.equal(await invoke('desktop_get_global_mouse_selection'), '');
    });

    it('desktop_get_clipboard_uris and _image treat a failed payload decode as empty', async () => {
      const failingBlob = {
        size: 1,
        text: sinon.stub().rejects(new Error('decode failed')),
        arrayBuffer: sinon.stub().rejects(new Error('decode failed')),
      };
      const item = { types: ['text/uri-list', 'image/png'], getType: sinon.stub().resolves(failingBlob) };
      sinon.stub(clipboard, 'read').resolves([item as unknown as ClipboardItem]);

      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), []);
      assert.equal(await invoke('desktop_get_clipboard_image'), '');
      assert.isTrue(failingBlob.text.called);
      assert.isTrue(failingBlob.arrayBuffer.called);
    });

    // Electron resolves an empty Blob when it can't convert the clipboard's
    // bitmap to PNG; saving it would hand the visual editor a broken image
    it('desktop_get_clipboard_image treats an empty image as no image', async () => {
      const item = { types: ['image/png'], getType: sinon.stub().resolves(new Blob([])) };
      sinon.stub(clipboard, 'read').resolves([item as unknown as ClipboardItem]);
      assert.equal(await invoke('desktop_get_clipboard_image'), '');
    });

    it('desktop_get_clipboard_uris returns nothing without a URI list', async () => {
      await clipboard.writeText('not a uri list');
      assert.deepEqual(await invoke('desktop_get_clipboard_uris'), []);
    });

    it('desktop_get_clipboard_image saves a clipboard image to a PNG file', async () => {
      const application = new Application();
      application.setScratchTempDir(new FilePath(tempDir));
      setApplication(application);
      try {
        const bitmap = Buffer.alloc(2 * 3 * 4, 0xff);
        const png = nativeImage.createFromBitmap(bitmap, { width: 2, height: 3 }).toPNG();
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)]) })]);

        const pngPath = (await invoke('desktop_get_clipboard_image')) as string;
        assert.isTrue(pngPath.startsWith(tempDir), `${pngPath} is not under ${tempDir}`);
        assert.deepEqual(nativeImage.createFromPath(pngPath).getSize(), { width: 2, height: 3 });
      } finally {
        clearApplicationSingleton();
      }
    });

    it('desktop_get_clipboard_image returns nothing without an image', async () => {
      await clipboard.writeText('not an image');
      assert.equal(await invoke('desktop_get_clipboard_image'), '');
    });
  });
});
