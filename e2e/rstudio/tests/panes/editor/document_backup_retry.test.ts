// RStudio backs up edits to a document a moment after they are made. Edits
// whose backup fails are still only in the editor: closing the page has to
// warn about them, and the backup has to be tried again (#20105).

import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { waitForConsoleIdle } from '@pages/console_pane.page';
import {
  clearPref,
  dismissAllModals,
  documentCloseAllNoSave,
  executeCommand,
  numModalsShowing,
  resetSourcePaneState,
  setPref,
} from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { openFile, seedSandboxFile } from '@utils/files';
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

test.describe('Backup of a document after a failed save', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();
  let source: SourcePaneActions;

  test.beforeEach(async ({ rstudioPage: page }, testInfo) => {
    source = new SourcePaneActions(page, new ConsolePaneActions(page));
    // not an R file: the linter sends those to the session as well, and would
    // stand in for a backup that is never tried again
    const fileName = `document_backup_retry_${testInfo.testId}_${testInfo.retry}.txt`;
    await openFile(page, await seedSandboxFile(page, sandbox.dir, fileName, 'contents\n'));
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await dismissAllModals(page);
    await resetSourcePaneState(page);
  });

  test('closing the page asks while edits are not backed up', { tag: ['@server_only'] }, async ({
    rstudioPage: page,
  }) => {
    expect(await asksBeforeClosing(page), 'nothing was edited').toBe(false);

    const backup = await holdNextSave(page);
    await source.sendText('first');
    await refuse(page, await backup.sent);
    await dismissError(page, 'Error Autosaving File');
    expect(await asksBeforeClosing(page), 'the backup failed').toBe(true);

    const backedUp = waitForBackup(page, 'second');
    await source.sendText('second');
    await backedUp;
    await expect.poll(() => asksBeforeClosing(page), 'the next backup went through').toBe(false);

    // the file is behind now, but the session has the edits
    const save = await holdNextSave(page);
    await executeCommand(page, 'saveSourceDoc');
    await refuse(page, await save.sent);
    await dismissError(page, 'Error Saving File');
    expect(await asksBeforeClosing(page), 'nothing is left to back up').toBe(false);
  });

  test('edits are backed up when saving them to the file fails', async ({ rstudioPage: page }) => {
    // leave time to save the file before the edit is backed up
    await setPref(page, 'auto_save_idle_ms', 3000);
    try {
      const save = await holdNextSave(page);
      await source.sendText('edit');
      await executeCommand(page, 'saveSourceDoc');
      const refused = await save.sent;
      expect(isBackup(refused.request()), 'the save came before the backup').toBe(false);

      await refuse(page, refused);
      await waitForBackup(page, 'edit');
      await dismissError(page, 'Error Saving File');
    } finally {
      await clearPref(page, 'auto_save_idle_ms');
    }
  });

  test('a document closed while its save fails is not backed up', async ({ rstudioPage: page }) => {
    const save = await holdNextSave(page);
    await source.sendText('edit');
    await executeCommand(page, 'saveSourceDoc');
    const outstanding = await save.sent;
    await documentCloseAllNoSave(page);
    await expect.poll(() => page.evaluate(() => window.rstudio?.documents.active()?.path ?? null)).toBeNull();

    let sent = 0;
    const onRequest = (request: Request): void => {
      if (SAVE.test(request.url()))
        sent++;
    };
    page.on('request', onRequest);
    try {
      await refuse(page, outstanding);
      // longer than the delay before a backup
      await expectHoldsFor(2000, async () => {
        expect(sent).toBe(0);
      });
    } finally {
      page.off('request', onRequest);
    }
  });

  test('a backup that a restart of R cut off is made after the restart', async ({ rstudioPage: page }) => {
    const backup = await holdNextSave(page);
    await source.sendText('edit');
    const cutOff = await backup.sent;

    await page.evaluate(() => {
      if (window.rstudio)
        window.rstudio.ready = false;
    });
    await Promise.all([page.waitForRequest(/\/rpc\/suspend_for_restart/), executeCommand(page, 'restartR')]);
    await refuse(page, cutOff);

    await waitForBackup(page, 'edit', TIMEOUTS.sessionRestart);
    expect(await numModalsShowing(page), 'a failure due to a restart is not reported').toBe(0);

    await expect
      .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: TIMEOUTS.sessionRestart })
      .toBe(true);
    await waitForConsoleIdle(page);
  });
});
