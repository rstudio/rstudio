// Commands that need the session to have what the editor shows, such as running
// an R Markdown chunk, wait for a backup of the document. When the backup fails
// they have to be told, or they are lost, or run after some later save (#20112).

import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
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

const SAVE = /\/rpc\/save_document_diff(?:\?|$)/;
const REFUSED = { error: { code: 100, message: 'refused by the test' } };

// What a save gets when a restart of R cuts it off.
const CUT_OFF = { error: { code: 200, message: 'Error occurred during transmission' } };

// Long enough for a command to be the first to send an edit to the session.
const LONG_BACKUP_DELAY_MS = 5000;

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

interface Save {
  /** The file it writes to: null for a backup, which only the session gets. */
  path: string | null;
  /** Whether it was made for a command, and not by the autosave or the linter. */
  forCommand: boolean;
}

function saveOf(request: Request): Save {
  const { params } = request.postDataJSON() as { params: unknown[] };
  return { path: params[1] as string | null, forCommand: params[11] as boolean };
}

/** Keep the next save that `matches` from the session; the test answers it. */
async function holdNextSave(page: Page, matches: (save: Save) => boolean): Promise<{ sent: Promise<Route> }> {
  let onSave!: (route: Route) => void;
  const sent = new Promise<Route>((resolve) => {
    onSave = resolve;
  });
  let held = false;
  await page.route(SAVE, async (route) => {
    if (held || !matches(saveOf(route.request())))
      return route.fallback();
    held = true;
    onSave(route);
  });
  return { sent };
}

const anyBackup = (save: Save): boolean => save.path === null;
const backupForCommand = (save: Save): boolean => save.path === null && save.forCommand;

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

async function dismissErrors(page: Page): Promise<void> {
  await dismissAllModals(page);
  await expect.poll(() => numModalsShowing(page)).toBe(0);
}

test.describe('Commands waiting for a backup that fails', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();
  let source: SourcePaneActions;

  test.beforeEach(async ({ rstudioPage: page }) => {
    source = new SourcePaneActions(page, new ConsolePaneActions(page));
    await executeCommand(page, 'consoleClear');

    // the linter backs documents up as well
    await setPref(page, 'background_diagnostics', false);
    await setPref(page, 'diagnostics_on_save', false);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    for (const pref of [
      'auto_save_idle_ms',
      'background_diagnostics',
      'diagnostics_on_save',
      'code_formatter',
      'code_formatter_external_command',
      'reformat_on_save',
    ])
      await clearPref(page, pref);
    await page.unroute(SAVE);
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

    const backup = await holdNextSave(page, anyBackup);
    await edit(page);
    const held = await backup.sent;
    await executeCommand(page, 'executeCurrentChunk');

    await answer(page, held, REFUSED);
    await expectError(page, 'Error Saving File');
    await dismissErrors(page);

    await expectNextBackupToRunNothing(page);
  });

  test('a chunk whose own backup fails says so, and can be run again', async ({ rstudioPage: page }) => {
    await setPref(page, 'auto_save_idle_ms', LONG_BACKUP_DELAY_MS);
    await openRmd(page, 'waiting_own.Rmd');

    const backup = await holdNextSave(page, backupForCommand);
    await edit(page);
    await executeCommand(page, 'executeCurrentChunk');

    await answer(page, await backup.sent, REFUSED);
    await expectError(page, 'Error Saving File');
    await expect(page.getByText(/Error saving .*waiting_own\.Rmd: /)).toBeVisible();
    await dismissErrors(page);
    await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText(CHUNK_OUTPUT);

    // it can be run again
    await executeCommand(page, 'executeCurrentChunk');
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText(CHUNK_OUTPUT);
  });

  test('a chunk waiting when R restarts is not run in the new session', async ({ rstudioPage: page }) => {
    await openRmd(page, 'waiting_restart.Rmd');

    const backup = await holdNextSave(page, anyBackup);
    await edit(page);
    const held = await backup.sent;
    await executeCommand(page, 'executeCurrentChunk');

    await page.evaluate(() => {
      if (window.rstudio)
        window.rstudio.ready = false;
    });
    await Promise.all([page.waitForRequest(/\/rpc\/suspend_for_restart/), executeCommand(page, 'restartR')]);
    await answer(page, held, CUT_OFF);

    await expect
      .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: 60000 })
      .toBe(true);
    await waitForConsoleIdle(page);
    expect(await numModalsShowing(page), 'a failure due to a restart is not reported').toBe(0);

    await expectNextBackupToRunNothing(page);
  });

  test('Save As goes on without formatting when the backup for it fails', async ({ rstudioPage: page }) => {
    await setPref(page, 'auto_save_idle_ms', LONG_BACKUP_DELAY_MS);
    await setPref(page, 'code_formatter', 'external');
    await setPref(page, 'code_formatter_external_command', 'true');
    await setPref(page, 'reformat_on_save', true);
    await openFile(page, await seedSandboxFile(page, sandbox.dir, 'save_as_from.R', 'x <- 1\n'));

    const backup = await holdNextSave(page, backupForCommand);
    await source.sendText('# edit\n');
    await executeCommand(page, 'saveSourceDocAs');
    const fileName = page.locator('#file_dialog_name_prompt');
    await expect(fileName).toBeVisible({ timeout: TIMEOUTS.fileOpen });
    await fileName.fill(`${sandbox.dir}/save_as_to.R`);
    await page.locator('#rstudio_file_accept_save').click();
    const held = await backup.sent;

    const saved = page.waitForRequest((request) => SAVE.test(request.url()) && saveOf(request).path !== null);
    await answer(page, held, REFUSED);
    expect(saveOf(await saved).path).toContain('save_as_to.R');
    await expect
      .poll(() => page.evaluate(() => window.rstudio?.documents.active()?.dirty))
      .toBe(false);

    // later saves still work
    await source.sendText('# another edit\n');
    await saveDocument(page);
  });
});
