// Commands that need the session to have what the editor shows, such as running
// an R Markdown chunk, wait for a backup of the document. When the backup fails
// they have to be told, or they are lost, or run after some later save (#20112).

import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { CONSOLE_OUTPUT, waitForConsoleIdle } from '@pages/console_pane.page';
import {
  clearPref,
  dismissAllModals,
  executeCommand,
  numModalsShowing,
  resetSourcePaneState,
  saveDocument,
  setPref,
} from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { openFile, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { waitForRpcResponse } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';
import { SOURCE_WINDOW_URL, closeSourceWindows } from '@utils/source-windows';

const SAVE = /\/rpc\/save_document_diff(?:\?|$)/;
const FORMAT = /\/rpc\/format_document(?:\?|$)/;
const REFUSED = { error: { code: 100, message: 'refused by the test' } };

// What a save gets when a restart of R cuts it off.
const CUT_OFF = { error: { code: 200, message: 'Error occurred during transmission' } };

const CHUNK_OUTPUT = 'the chunk ran';
const RMD = heredoc`
  ---
  title: "Chunk"
  output: html_document
  editor_options:
    chunk_output_type: console
  ---

  ${'```'}{r waiting}
  cat("the", "chunk", "ran")
  ${'```'}

`;

/** The file a save writes to: null for a backup, which only the session gets. */
function savedPath(request: Request): string | null {
  return (request.postDataJSON() as { params: [string, string | null] }).params[1];
}

/** Keep the next backup from the session; the test answers it. */
async function holdNextBackup(page: Page): Promise<{ sent: Promise<Route> }> {
  let onBackup!: (route: Route) => void;
  const sent = new Promise<Route>((resolve) => {
    onBackup = resolve;
  });
  let held = false;
  await page.route(SAVE, async (route) => {
    if (held || savedPath(route.request()) !== null)
      return route.fallback();
    held = true;
    onBackup(route);
  });
  return { sent };
}

/**
 * Fail every backup until the returned function is called. The linter makes
 * backups too, and one that went through would leave a command none to make.
 */
async function refuseBackups(page: Page): Promise<() => Promise<void>> {
  const refuse = (route: Route): Promise<void> =>
    savedPath(route.request()) === null ? route.fulfill({ json: REFUSED }) : route.fallback();
  await page.route(SAVE, refuse);
  return () => page.unroute(SAVE, refuse);
}

async function answer(page: Page, save: Route, json: object): Promise<void> {
  await Promise.all([page.waitForResponse(SAVE), save.fulfill({ json })]);
}

/** Edit the end of the document, away from the chunk. */
async function edit(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { session } = window.rstudio!.documents.activeEditor()!;
    session.insert({ row: session.getLength(), column: 0 }, 'edit\n');
  });
}

async function expectError(page: Page, caption: string): Promise<void> {
  await expect(page.getByText(caption, { exact: true }).first()).toBeVisible();
}

/** Restart R, returning once the session has been told to. */
async function beginRestart(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (window.rstudio)
      window.rstudio.ready = false;
  });
  await Promise.all([page.waitForRequest(/\/rpc\/suspend_for_restart/), executeCommand(page, 'restartR')]);
}

async function waitForRestart(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: TIMEOUTS.sessionRestart })
    .toBe(true);
  await waitForConsoleIdle(page);
}

async function dismissErrors(page: Page): Promise<void> {
  await dismissAllModals(page);
  await expect.poll(() => numModalsShowing(page)).toBe(0);
}

test.describe('Commands waiting for a backup that fails', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();
  let consoleActions: ConsolePaneActions;
  let source: SourcePaneActions;

  test.beforeEach(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    source = new SourcePaneActions(page, consoleActions);
    await executeCommand(page, 'consoleClear');

    // the linter backs documents up as well
    await setPref(page, 'background_diagnostics', false);
    await setPref(page, 'diagnostics_on_save', false);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    for (const pref of [
      'auto_save_on_idle',
      'background_diagnostics',
      'diagnostics_on_save',
      'code_formatter',
      'code_formatter_external_command',
      'reformat_on_save',
    ])
      await clearPref(page, pref);
    await page.unroute(SAVE);
    await closeSourceWindows(page);
    await dismissAllModals(page);
    await resetSourcePaneState(page);
  });

  /** Open an R Markdown document, with the cursor in its chunk. */
  async function openRmd(page: Page, name: string): Promise<void> {
    await openFile(page, await seedSandboxFile(page, sandbox.dir, name, RMD));
    await source.navigateToChunkByLabel('waiting');
  }

  /** Edit the document, back the edit up, and check that no chunk runs then. */
  async function expectNextBackupToRunNothing(page: Page): Promise<void> {
    const backedUp = waitForRpcResponse(page, 'save_document_diff');
    await edit(page);
    await backedUp;

    await expectHoldsFor(2000, async () => {
      await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText(CHUNK_OUTPUT);
    });
  }

  test('a chunk waiting for a backup in flight is not run by a later one', async ({ rstudioPage: page }) => {
    await openRmd(page, 'waiting_queued.Rmd');

    // the autosave reports only the first of its failures
    for (const caption of ['Error Autosaving File', 'Error Saving File']) {
      const backup = await holdNextBackup(page);
      await edit(page);
      const held = await backup.sent;
      await executeCommand(page, 'executeCurrentChunk');
      await executeCommand(page, 'executeCurrentChunk');

      await answer(page, held, REFUSED);
      await expectError(page, caption);
      expect(await numModalsShowing(page), 'a failure is reported once').toBe(1);
      await dismissErrors(page);
    }

    await expectNextBackupToRunNothing(page);
  });

  test('a chunk whose own backup fails says so, and can be run again', async ({ rstudioPage: page }) => {
    await setPref(page, 'auto_save_on_idle', 'none');
    await openRmd(page, 'waiting_own.Rmd');

    const allowBackups = await refuseBackups(page);
    await edit(page);
    await executeCommand(page, 'executeCurrentChunk');
    await expectError(page, 'Error Saving File');
    await expect(page.getByText(/Error saving .*waiting_own\.Rmd: /)).toBeVisible();
    await dismissErrors(page);
    await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText(CHUNK_OUTPUT);

    // it can be run again
    await allowBackups();
    await executeCommand(page, 'executeCurrentChunk');
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText(CHUNK_OUTPUT);
  });

  test('a chunk waiting when R restarts is not run in the new session', async ({ rstudioPage: page }) => {
    await openRmd(page, 'waiting_restart.Rmd');

    const backup = await holdNextBackup(page);
    await edit(page);
    const held = await backup.sent;
    await executeCommand(page, 'executeCurrentChunk');

    await beginRestart(page);
    await answer(page, held, CUT_OFF);
    await waitForRestart(page);
    expect(await numModalsShowing(page), 'a failure due to a restart is not reported').toBe(0);

    await expectNextBackupToRunNothing(page);
  });

  test('a restart of R is not reported as a failure in a popped-out window', async ({ rstudioPage: page }) => {
    await setPref(page, 'auto_save_on_idle', 'none');
    await openRmd(page, 'waiting_popped_out.Rmd');

    const opened = page.context().waitForEvent('page');
    await executeCommand(page, 'popoutDoc');
    const popout = await opened;
    await popout.waitForURL(SOURCE_WINDOW_URL);
    await expect(popout.locator('.ace_editor').filter({ hasText: 'waiting' })).toBeVisible({
      timeout: TIMEOUTS.fileOpen,
    });

    // the window sends its requests through the main one
    const backup = await holdNextBackup(page);
    const editor = new AceEditor(popout, '{r waiting}');
    await editor.gotoLine(RMD.split('\n').indexOf('```{r waiting}') + 2);
    await editor.insert('# edit\n');
    await editor.focus();
    await popout.keyboard.press('ControlOrMeta+Shift+Enter');
    const held = await backup.sent;

    await beginRestart(page);
    await answer(page, held, CUT_OFF);
    await expectHoldsFor(1000, async () => {
      await expect(popout.getByText('Error Saving File', { exact: true })).toHaveCount(0);
    });
    await waitForRestart(page);
  });

  test('Save As goes on without formatting when the backup for it fails', async ({ rstudioPage: page }) => {
    await setPref(page, 'auto_save_on_idle', 'none');
    await setPref(page, 'code_formatter', 'external');
    await setPref(page, 'code_formatter_external_command', 'true');
    await setPref(page, 'reformat_on_save', true);
    await openFile(page, await seedSandboxFile(page, sandbox.dir, 'save_as_from.R', 'x <- 1\n'));

    await refuseBackups(page);
    await source.sendText('# edit\n');
    await executeCommand(page, 'saveSourceDocAs');
    const fileName = page.locator('#file_dialog_name_prompt');
    await expect(fileName).toBeVisible({ timeout: TIMEOUTS.fileOpen });
    await fileName.fill(`${sandbox.dir}/save_as_to.R`);

    // the session's copy lacks the edit, so formatting that would lose it
    const formatted: string[] = [];
    const onRequest = (request: Request): void => {
      if (FORMAT.test(request.url()))
        formatted.push(request.url());
    };
    page.on('request', onRequest);
    const saved = page.waitForRequest((request) => SAVE.test(request.url()) && savedPath(request) !== null);
    await page.locator('#rstudio_file_accept_save').click();
    expect(savedPath(await saved)).toContain('save_as_to.R');
    await expect
      .poll(() => page.evaluate(() => window.rstudio?.documents.active()?.dirty))
      .toBe(false);
    page.off('request', onRequest);
    expect(formatted).toEqual([]);

    await consoleActions.executeInConsole(`writeLines(readLines("${sandbox.dir}/save_as_to.R"))`);
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText('# edit');

    // later saves still work, and format again
    await page.unroute(SAVE);
    await source.sendText('# another edit\n');
    await Promise.all([page.waitForRequest(FORMAT), saveDocument(page)]);
  });
});
