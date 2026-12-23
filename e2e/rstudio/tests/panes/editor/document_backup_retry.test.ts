// RStudio backs up edits to a document a moment after they are made. Edits
// whose backup fails are still only in the editor: closing the page has to
// warn about them, and the backup has to be tried again (#20105).

import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { CONSOLE_OUTPUT, goToLine, waitForConsoleIdle } from '@pages/console_pane.page';
import { NO_BTN } from '@pages/modals.page';
import {
  clearPref,
  dismissAllModals,
  executeCommand,
  numModalsShowing,
  resetSourcePaneState,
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

/** Whether `request` saves to the session only, and not to the file. */
function isBackup(request: Request): boolean {
  const [, path] = (request.postDataJSON() as { params: unknown[] }).params;
  return path === null;
}

/** Keep the next save from the session; the test answers it. */
async function holdNextSave(page: Page): Promise<{ sent: Promise<Route> }> {
  let onSave!: (route: Route) => void;
  const sent = new Promise<Route>((resolve) => {
    onSave = resolve;
  });
  await page.route(SAVE, (route) => onSave(route), { times: 1 });
  return { sent };
}

async function refuse(page: Page, save: Route): Promise<void> {
  await Promise.all([page.waitForResponse(SAVE), save.fulfill({ json: REFUSED })]);
}

/**
 * Wait for a backup with `edit` in it that the session applied. It answers a
 * diff against another version than its own without an error, but with no hash.
 */
async function waitForBackup(page: Page, edit: string, timeout?: number): Promise<void> {
  const body = await waitForRpcResponse(page, 'save_document_diff', {
    timeout,
    request: (request) => isBackup(request) && (request.postData() ?? '').includes(edit),
  });
  expect(body.result, 'the session took the edit').toEqual(expect.any(String));
}

async function dismissError(page: Page, caption: string): Promise<void> {
  await expect(page.getByText(caption, { exact: true }).first()).toBeVisible();
  await dismissAllModals(page);
  await expect.poll(() => numModalsShowing(page)).toBe(0);
}

/** Whether closing the page now would have the browser ask first. */
async function asksBeforeClosing(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const event = document.createEvent('BeforeUnloadEvent');
    event.initEvent('beforeunload', false, true);
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

/** Restart R, and fail `save` as the session exits. */
async function restartDuring(page: Page, save: Route): Promise<void> {
  await page.evaluate(() => {
    if (window.rstudio)
      window.rstudio.ready = false;
  });
  await Promise.all([page.waitForRequest(/\/rpc\/suspend_for_restart/), executeCommand(page, 'restartR')]);
  await refuse(page, save);
}

async function waitForRestart(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: TIMEOUTS.sessionRestart })
    .toBe(true);
  await waitForConsoleIdle(page);
}

test.describe('Backup of a document after a failed save', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();
  let source: SourcePaneActions;

  // Text files: the linter sends R and R Markdown files to the session as
  // well, and would stand in for a backup that is never tried again.
  async function openDocument(page: Page, name: string, contents = 'contents\n'): Promise<void> {
    await openFile(page, await seedSandboxFile(page, sandbox.dir, name, contents));
  }

  test.beforeEach(({ rstudioPage: page }) => {
    source = new SourcePaneActions(page, new ConsolePaneActions(page));
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await dismissAllModals(page);
    await resetSourcePaneState(page);
  });

  test('closing the page asks while edits are not backed up', { tag: ['@server_only'] }, async ({
    rstudioPage: page,
  }) => {
    await openDocument(page, 'backup_close_page.txt');
    expect(await asksBeforeClosing(page), 'nothing was edited').toBe(false);

    const refused = await holdNextSave(page);
    await source.sendText('first');
    await refuse(page, await refused.sent);
    await dismissError(page, 'Error Autosaving File');
    expect(await asksBeforeClosing(page), 'the backup failed').toBe(true);

    // edit again while the next backup is in flight, and hold the one after
    const second = await holdNextSave(page);
    await source.sendText('second');
    const secondSave = await second.sent;
    const third = await holdNextSave(page);
    await source.sendText('third');
    const secondBackup = waitForBackup(page, 'second');
    await secondSave.continue();
    await secondBackup;
    expect(await asksBeforeClosing(page), 'the backup came before the last edit').toBe(true);

    const thirdSave = await third.sent;
    const thirdBackup = waitForBackup(page, 'third');
    await thirdSave.continue();
    await thirdBackup;
    await expect.poll(() => asksBeforeClosing(page), 'everything is backed up').toBe(false);

    // the file is behind now, but the session has the edits
    const save = await holdNextSave(page);
    await executeCommand(page, 'saveSourceDoc');
    await refuse(page, await save.sent);
    await dismissError(page, 'Error Saving File');
    expect(await asksBeforeClosing(page), 'nothing is left to back up').toBe(false);
  });

  test.describe('when saving to the file', () => {
    const BACKUP_DELAY_MS = 3000;

    // leave time to save the file before the edit is backed up
    test.beforeEach(async ({ rstudioPage: page }) => {
      await setPref(page, 'auto_save_idle_ms', BACKUP_DELAY_MS);
    });

    test.afterEach(async ({ rstudioPage: page }) => {
      await clearPref(page, 'auto_save_idle_ms');
    });

    async function editAndHoldSave(page: Page): Promise<Route> {
      const save = await holdNextSave(page);
      await source.sendText('edit');
      await executeCommand(page, 'saveSourceDoc');
      const held = await save.sent;
      expect(isBackup(held.request()), 'the save came before the backup').toBe(false);
      return held;
    }

    test('edits are backed up when the save fails', async ({ rstudioPage: page }) => {
      await openDocument(page, 'backup_save_fails.txt');
      const save = await editAndHoldSave(page);

      await refuse(page, save);
      await waitForBackup(page, 'edit');
      await dismissError(page, 'Error Saving File');
    });

    test('a document closed before the save fails is not backed up', async ({ rstudioPage: page }) => {
      await openDocument(page, 'backup_closed.txt');
      const save = await editAndHoldSave(page);

      const closed = waitForRpcResponse(page, 'close_document');
      await executeCommand(page, 'closeSourceDoc');
      await page.locator(NO_BTN).click();
      await closed;

      let sent = 0;
      const onRequest = (request: Request): void => {
        if (SAVE.test(request.url()))
          sent++;
      };
      page.on('request', onRequest);
      try {
        await refuse(page, save);
        await expectHoldsFor(BACKUP_DELAY_MS + 1000, async () => {
          expect(sent).toBe(0);
        });
      } finally {
        page.off('request', onRequest);
      }
    });
  });

  test('a backup that a restart of R cut off is made after the restart', async ({ rstudioPage: page }) => {
    await openDocument(page, 'backup_restart.txt');
    const backup = await holdNextSave(page);
    await source.sendText('edit');

    await restartDuring(page, await backup.sent);
    await waitForBackup(page, 'edit', TIMEOUTS.sessionRestart);
    expect(await numModalsShowing(page), 'a failure due to a restart is not reported').toBe(0);
    await waitForRestart(page);
  });

  test('a chunk that waited on a backup is not run after a restart', async ({ rstudioPage: page }) => {
    const fence = '```';
    const contents = heredoc`
      ---
      title: Chunk
      editor_options:
        chunk_output_type: console
      ---

      ${fence}{r}
      cat("chunk", "was", "run")
      ${fence}
    `;
    await openDocument(page, 'backup_queued_chunk.Rmd', contents);
    await goToLine(page, 8);

    const backup = await holdNextSave(page);
    await page.keyboard.type('# edit ');
    const cutOff = await backup.sent;
    await executeCommand(page, 'executeCurrentChunk');

    await restartDuring(page, cutOff);
    await waitForBackup(page, 'edit', TIMEOUTS.sessionRestart);
    await waitForRestart(page);
    await expectHoldsFor(1000, async () => {
      await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText('"chunk", "was", "run"');
    });
  });
});
