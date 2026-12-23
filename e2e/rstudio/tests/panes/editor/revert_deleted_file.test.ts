import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { NO_BTN, CONFIRM_BTN } from '@pages/modals.page';
import { documentCloseAllNoSave, executeCommand, numModalsShowing } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { removeSandboxFile, writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';
import * as path from 'path';

// A document can be kept open after its file is deleted. Reverting it then
// ignores the session's "file not found" error, but must still report any other
// error, and in both cases go on to what was waiting for the revert (#20107).

const REVERT_DOCUMENT = /\/rpc\/revert_document(?:\?|$)/;

function dialog(page: Page, text: string | RegExp): Locator {
  return page.locator('.gwt-DialogBox, [role="alertdialog"]').filter({ hasText: text });
}

function sourceTab(page: Page, fileName: string): Locator {
  return page.locator("[class*='rstudio_source_panel'] [role='tab']").filter({ hasText: fileName });
}

test.describe('Reverting a document whose file was deleted', () => {
  const sandbox = useSuiteSandbox();

  /** Open a file, delete it on disk, and answer No when asked to close it. */
  async function keepDeletedFileOpen(page: Page, fileName: string): Promise<void> {
    await writeAndOpenFile(page, sandbox.dir, fileName, 'x <- 1\n');
    await removeSandboxFile(page, path.join(sandbox.dir, fileName));

    // The editor looks for changes on disk when it gains focus, at most once a
    // second.
    const fileDeleted = dialog(page, 'has been deleted or moved');
    await expect(async () => {
      await executeCommand(page, 'activateConsole');
      await executeCommand(page, 'activateSource');
      await expect(fileDeleted).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: TIMEOUTS.fileOpen });

    await fileDeleted.locator(NO_BTN).click();
    await expect(fileDeleted).toBeHidden();
  }

  test('a connection error is shown, and the document still closes', async ({ rstudioPage: page }) => {
    const fileName = `revert_dropped_${Date.now()}.R`;
    await keepDeletedFileOpen(page, fileName);

    await page.route(REVERT_DOCUMENT, (route) => route.abort());
    try {
      await documentCloseAllNoSave(page);

      const error = dialog(page, 'Unable to establish connection with');
      await expect(error).toBeVisible();
      await error.locator(CONFIRM_BTN).click();
      await expect(sourceTab(page, fileName)).toHaveCount(0);
    } finally {
      await page.unroute(REVERT_DOCUMENT);
    }
  });

  test('a "file not found" error is not shown, and the document closes', async ({ rstudioPage: page }) => {
    const fileName = `revert_not_found_${Date.now()}.R`;
    await keepDeletedFileOpen(page, fileName);

    await Promise.all([
      page.waitForRequest(REVERT_DOCUMENT),
      documentCloseAllNoSave(page),
    ]);

    // An error is shown before the document closes, so it would be up by now.
    await expect(sourceTab(page, fileName)).toHaveCount(0);
    expect(await numModalsShowing(page)).toBe(0);
  });
});
