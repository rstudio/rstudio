// With an external formatter and "Reformat documents on save" on, a save waits
// for the formatter. If the tab is moved to another window or source column in
// the meantime, the save has to be finished then: left for later, it would undo
// what has been saved from the new editor since (#20123).

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { AceEditor } from '@pages/ace_editor.page';
import { executeInConsole } from '@pages/console_pane.page';
import {
  clearPref,
  documentOpen,
  executeCommand,
  newSourceDocument,
  resetSourcePaneState,
  setPref,
} from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { canWriteDir, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { rPathLiteral } from '@utils/r';
import { holdRpc, waitForRpcResponse } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';
import { SOURCE_WINDOW_URL, closeSourceWindows } from '@utils/source-windows';

const MAIN_COLUMN = '#rstudio_Source_pane';
const EXTRA_COLUMN = '[id^="rstudio_Source"][id$="_pane"]:not(#rstudio_Source_pane)';
const SELECTED_TAB = "[class*='PanelTab-selected']";

// The document as it is opened, and with the first edit but not yet formatted.
const ORIGINAL = 'x <- 1+1\n';
const FIRST_EDIT = `${ORIGINAL}# first edit\n`;

interface PendingSave {
  file: string;
  /** Let the formatter go, and wait until the editor that asked for it has its answer. */
  finishFormatting: () => Promise<void>;
}

const SAVE_REQUESTS = '**/rpc/save_document_diff';

/** Whether a SAVE_REQUESTS request saves to the file, rather than only backing the document up. */
function isFileSave(request: Request): boolean {
  return (request.postDataJSON() as { params: unknown[] }).params[1] !== null;
}

/** A route for SAVE_REQUESTS that fails backups. */
async function failBackup(route: Route): Promise<void> {
  if (isFileSave(route.request())) {
    await route.fallback();
  } else {
    await route.fulfill({ json: { error: { code: 5, message: 'simulated failure' } } });
  }
}

// Leaves an edit to be backed up by the save that follows it. Otherwise autosave
// can do that first, or the checks made soon after a document is opened, which
// run if either diagnostics or spell checking is on.
const NO_IDLE_BACKUPS: Record<string, string | boolean> = {
  auto_save_on_idle: 'none',
  show_diagnostics_r: false,
  real_time_spellchecking: false,
};

async function stopIdleBackups(page: Page): Promise<void> {
  for (const [pref, value] of Object.entries(NO_IDLE_BACKUPS)) {
    await setPref(page, pref, value);
  }
}

/** Type at the end of the document shown in `pane`. */
async function append(page: Page, pane: Locator, text: string): Promise<void> {
  await pane.locator('.ace_content:visible').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type(text);
}

/** The selected tab's unsaved marker, which is in the page even when it is not shown. */
function unsavedMarker(pane: Locator): Locator {
  return pane.locator(SELECTED_TAB).getByText('*', { exact: true });
}

test.describe('Moving a tab while its save waits for the formatter (#20123)', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();

  test.beforeEach(() => {
    test.skip(!canWriteDir(sandbox.dir), 'the runner cannot write where the session reads (remote server)');
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    const formatting = ['reformat_on_save', 'code_formatter', 'code_formatter_external_command'];
    for (const pref of [...formatting, ...Object.keys(NO_IDLE_BACKUPS)]) {
      await clearPref(page, pref);
    }
    await closeSourceWindows(page);
    await resetSourcePaneState(page);
  });

  const read = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

  const startedMarker = (name: string): string => `${sandbox.dir}/${name}.started`;
  const finishMarker = (name: string): string => `${sandbox.dir}/${name}.finish`;

  /**
   * Format on save with a formatter that, for `name`, runs until it is let go.
   * Only its first run waits, so that later saves go straight through.
   */
  async function useSlowFormatter(page: Page, name: string): Promise<void> {
    const started = startedMarker(name);
    const script = heredoc`
      path <- commandArgs(TRUE)[[1]]
      if (!file.exists(${rPathLiteral(started)})) {
        file.create(${rPathLiteral(started)})
        deadline <- Sys.time() + 60
        while (!file.exists(${rPathLiteral(finishMarker(name))}) && Sys.time() < deadline)
          Sys.sleep(0.05)
      }
      writeLines(gsub("1+1", "1 + 1", readLines(path), fixed = TRUE), path)
    `;
    const formatter = await seedSandboxFile(page, sandbox.dir, `${name}.formatter.R`, script);

    await setPref(page, 'reformat_on_save', true);
    await setPref(page, 'code_formatter', 'external');
    await executeInConsole(
      page,
      '.rs.api.writeRStudioPreference("code_formatter_external_command", ' +
        `sprintf('"%s" --vanilla "%s"', file.path(R.home("bin"), "Rscript"), ${rPathLiteral(formatter)}))`,
    );
  }

  /** Open `name` and edit it. */
  async function edit(page: Page, name: string): Promise<string> {
    const file = await seedSandboxFile(page, sandbox.dir, name, ORIGINAL);
    await documentOpen(page, file);
    await append(page, page.locator(MAIN_COLUMN), '# first edit\n');
    return file;
  }

  /** Do `save`, which saves to `file`, and wait until the formatter is running. */
  async function untilFormatting(page: Page, file: string, save: () => Promise<void>): Promise<PendingSave> {
    const name = path.basename(file);
    const formatted = waitForRpcResponse(page, 'format_document', { timeout: 60_000 });
    formatted.catch(() => {}); // a test that fails first never gets to await it
    await save();
    await expect.poll(() => fs.existsSync(startedMarker(name)), { timeout: TIMEOUTS.fileOpen }).toBe(true);

    return {
      file,
      finishFormatting: async () => {
        fs.writeFileSync(finishMarker(name), '');
        await formatted;
      },
    };
  }

  /** Open `name`, edit it, and save it, with a formatter that is still running. */
  async function saveWithSlowFormatter(page: Page, name: string): Promise<PendingSave> {
    await useSlowFormatter(page, name);
    const file = await edit(page, name);
    return untilFormatting(page, file, () => executeCommand(page, 'saveSourceDoc'));
  }

  /** Pop the active document out, returning its new window. */
  async function popOut(page: Page, name: string): Promise<Page> {
    const detached = page.context().waitForEvent('page');
    await executeCommand(page, 'popoutDoc');
    const satellite = await detached;
    await satellite.waitForURL(SOURCE_WINDOW_URL);
    await expect(satellite.locator(SELECTED_TAB)).toContainText(name, { timeout: TIMEOUTS.fileOpen });
    return satellite;
  }

  /**
   * Save another edit from `pane`, in the window `target`, where the document
   * is now. Then let the formatter finish, and check that this changes nothing.
   */
  async function expectNewerSaveKept(page: Page, target: Page, pane: Locator, save: PendingSave): Promise<void> {
    const newer = 'x <- 1 + 1\n# first edit\n# second edit\n';
    await append(target, pane, '# second edit\n');
    await target.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => read(save.file), { timeout: TIMEOUTS.fileOpen }).toBe(newer);
    await expect(unsavedMarker(pane)).toBeHidden();

    await save.finishFormatting();
    await expectHoldsFor(TIMEOUTS.settleDelay, async () => {
      expect(read(save.file)).toBe(newer);
    });
    await expect(unsavedMarker(pane)).toBeHidden();
  }

  test('keeps a newer save made in a popped-out window', async ({ rstudioPage: page }) => {
    const name = 'move_popout.R';
    const save = await saveWithSlowFormatter(page, name);
    const satellite = await popOut(page, name);

    await expectNewerSaveKept(page, satellite, satellite.locator('body'), save);
  });

  // On Desktop, the end of a drag also looks at where the real mouse cursor is.
  test('keeps a newer save made in another source column', { tag: ['@server_only'] }, async ({ rstudioPage: page }) => {
    const extraColumn = page.locator(EXTRA_COLUMN);
    await executeCommand(page, 'newSourceColumn');
    await expect(extraColumn.locator('.ace_editor')).toHaveCount(1);
    await page.locator(`${MAIN_COLUMN} .ace_content`).click();

    const name = 'move_column.R';
    const save = await saveWithSlowFormatter(page, name);
    await page.locator(`${MAIN_COLUMN} ${SELECTED_TAB}`).dragTo(extraColumn.locator(SELECTED_TAB));
    await expect(extraColumn.locator(SELECTED_TAB)).toContainText(name, { timeout: TIMEOUTS.fileOpen });

    await expectNewerSaveKept(page, page, extraColumn, save);
  });

  test('finishes the save as the tab is moved, whatever is typed afterwards', async ({ rstudioPage: page }) => {
    const name = 'move_only.R';
    const save = await saveWithSlowFormatter(page, name);
    const satellite = await popOut(page, name);
    const pane = satellite.locator('body');
    await expect.poll(() => read(save.file)).toBe(FIRST_EDIT);
    await expect(unsavedMarker(pane)).toBeHidden();

    // An edit that is backed up, but not saved, makes the session's copy newer
    // than the old editor's as well.
    const backedUp = waitForRpcResponse(page, 'save_document_diff');
    await append(satellite, pane, '# second edit\n');
    await backedUp;

    await save.finishFormatting();
    await expectHoldsFor(TIMEOUTS.settleDelay, async () => {
      expect(read(save.file)).toBe(FIRST_EDIT);
    });
    await expect(unsavedMarker(pane)).toBeVisible();
    expect(await new AceEditor(satellite, '# second edit').getValue()).toBe(`${FIRST_EDIT}# second edit\n`);
  });

  test('leaves no save waiting when the backup before formatting fails', async ({ rstudioPage: page }) => {
    await stopIdleBackups(page);
    const name = 'backup_fails.R';
    await useSlowFormatter(page, name);
    const file = await edit(page, name);

    await page.route(SAVE_REQUESTS, failBackup);
    try {
      await executeCommand(page, 'saveSourceDoc');
      await expect.poll(() => read(file), { timeout: TIMEOUTS.fileOpen }).toBe(FIRST_EDIT);
    } finally {
      await page.unroute(SAVE_REQUESTS, failBackup);
    }

    await append(page, page.locator(MAIN_COLUMN), '# second edit\n');
    await popOut(page, name);
    await expectHoldsFor(TIMEOUTS.settleDelay, async () => {
      expect(read(file)).toBe(FIRST_EDIT);
    });
  });

  test('pops a tab out once the save that follows a failed backup is done', async ({ rstudioPage: page }) => {
    await stopIdleBackups(page);
    const name = 'backup_fails_popout.R';
    await useSlowFormatter(page, name);
    const file = await edit(page, name);

    const fileSaves = await holdRpc(page, 'save_document_diff');
    await page.route(SAVE_REQUESTS, failBackup);
    try {
      const saving = page.waitForRequest((request) => /save_document_diff/.test(request.url()) && isFileSave(request));
      await executeCommand(page, 'saveSourceDoc');
      await saving;

      // Popping out needs the session to have the document, so it has to wait
      // for the save, rather than try a backup of its own.
      const detached = page.context().waitForEvent('page');
      await executeCommand(page, 'popoutDoc');
      await fileSaves.release();
      await detached;
    } finally {
      await fileSaves.release();
      await page.unroute(SAVE_REQUESTS, failBackup);
    }
    expect(read(file)).toBe(FIRST_EDIT);
  });

  test('asks where to save an untitled document before formatting it', async ({ rstudioPage: page }) => {
    const name = 'untitled.R';
    await useSlowFormatter(page, name);
    await newSourceDocument(page);
    await append(page, page.locator(MAIN_COLUMN), FIRST_EDIT);

    await executeCommand(page, 'saveSourceDoc');
    const filename = page.locator('#file_dialog_name_prompt');
    const dialog = page.getByRole('dialog').filter({ has: filename });
    await expect(dialog.locator('[aria-current="location"]')).toBeVisible({ timeout: TIMEOUTS.fileOpen });
    expect(fs.existsSync(startedMarker(name))).toBe(false);

    const file = `${sandbox.dir}/${name}`;
    const save = await untilFormatting(page, file, async () => {
      await filename.fill(file);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    });
    const satellite = await popOut(page, name);

    await expectNewerSaveKept(page, satellite, satellite.locator('body'), save);
  });
});
