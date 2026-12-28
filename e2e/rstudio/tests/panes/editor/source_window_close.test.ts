// Closing a popped-out source window releases its documents (#18987).
//
// A document shown in its own window records that window's id, and the main
// window reopens every recorded window when it loads. The record is dropped
// (and the document closed) once the satellite tells the main window that it
// is going away. When that notification was lost, a window closed with its own
// close button came back on every reload, and closed windows piled up.

import { test, expect } from '@fixtures/rstudio.fixture';
import type { Page } from 'playwright';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { useSuiteSandbox } from '@utils/sandbox';
import { TIMEOUTS } from '@utils/constants';
import { openFile, seedSandboxFile } from '@utils/files';
import { waitForRpcResponse } from '@utils/rpc';
import { drainClientExceptions, executeCommand, resetSourcePaneState } from '@utils/commands';
import { SOURCE_WINDOW_URL, closeSourceWindows, expectNoSourceWindowAfterReload, sourceWindows } from '@utils/source-windows';

const SELECTED_DOC_TAB = "[class*='rstudio_source_panel'] [class*='PanelTab-selected']";

async function popOutActiveDoc(page: Page, caption: string): Promise<Page> {
  await expect(page.locator(SELECTED_DOC_TAB)).toContainText(caption, {
    timeout: TIMEOUTS.fileOpen,
  });

  const detached = page.context().waitForEvent('page');
  await executeCommand(page, 'popoutDoc');
  const satellite = await detached;
  await satellite.waitForURL(SOURCE_WINDOW_URL);

  await expect(satellite.locator(SELECTED_DOC_TAB)).toContainText(caption, {
    timeout: TIMEOUTS.fileOpen,
  });
  return satellite;
}

// Close the window from inside the page, as its close button does, so the
// page runs its own teardown. Playwright's page.close() skips that by default.
async function closeLikeUser(satellite: Page): Promise<void> {
  const closed = satellite.waitForEvent('close');
  await satellite.evaluate(() => {
    setTimeout(() => window.close(), 0);
  });
  await closed;
}

// The main window closes the window's documents once it hears the window is
// gone; on a build that loses the notification this RPC is never sent.
async function closeAndExpectDocumentReleased(page: Page, satellite: Page): Promise<void> {
  const released = waitForRpcResponse(page, 'close_document');
  await closeLikeUser(satellite);
  await released;
}

// Try to close the page, and choose to stay when the browser asks.
async function stayOnPage(page: Page): Promise<void> {
  // An evaluate counts as the user gesture the browser needs to show the prompt.
  await page.evaluate(() => {
    window.addEventListener('beforeunload', (event) => event.preventDefault(), { once: true });
  });
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
}

test.describe('Closing a popped-out source window (#18987)', () => {
  const sandbox = useSuiteSandbox();

  test.afterEach(async ({ rstudioPage: page }) => {
    // A failing run leaves (or reopens) the window; don't hand it to the next test.
    await closeSourceWindows(page);
    await resetSourcePaneState(page);
  });

  test('a closed Data Viewer window does not come back on reload', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.executeInConsole(
      'source_window_close_df <- data.frame(a = 1); View(source_window_close_df)',
    );

    try {
      const satellite = await popOutActiveDoc(page, 'source_window_close_df');
      await closeAndExpectDocumentReleased(page, satellite);
      await expectNoSourceWindowAfterReload(page);
    } finally {
      await consoleActions.executeInConsole('rm(source_window_close_df)');
    }
  });

  test('a closed editor window does not come back on reload', async ({ rstudioPage: page }) => {
    const fileName = 'source_window_close.R';
    await openFile(page, await seedSandboxFile(page, sandbox.dir, fileName, '# closed\n'));

    const satellite = await popOutActiveDoc(page, fileName);
    await closeAndExpectDocumentReleased(page, satellite);
    await expectNoSourceWindowAfterReload(page);
  });

  // Leaving the page closes every window RStudio opened, and the main window
  // ignores those closures so that they reopen with it. If the user stays after
  // all, it has to heed the closing of windows popped out from then on.
  test('a window closed after staying on the page does not come back on reload', {
    tag: ['@server_only'],
  }, async ({ rstudioPage: page }) => {
    await stayOnPage(page);

    const fileName = 'source_window_close_after_stay.R';
    await openFile(page, await seedSandboxFile(page, sandbox.dir, fileName, '# closed\n'));

    const satellite = await popOutActiveDoc(page, fileName);
    await closeAndExpectDocumentReleased(page, satellite);
    await expectNoSourceWindowAfterReload(page);
  });

  test('a window closed just before staying on the page does not come back on reload', {
    tag: ['@server_only'],
  }, async ({ rstudioPage: page }) => {
    const fileName = 'source_window_close_before_stay.R';
    await openFile(page, await seedSandboxFile(page, sandbox.dir, fileName, '# closed\n'));
    const satellite = await popOutActiveDoc(page, fileName);

    // The main window waits 250ms to see whether the window closed or reloaded.
    // Too short to go through the browser's prompt, so send only its event.
    await page.evaluate(() => {
      const main = window as unknown as { notifyRStudioSatelliteClosed(name: string): void };
      const notify = main.notifyRStudioSatelliteClosed;
      main.notifyRStudioSatelliteClosed = (name) => {
        notify(name);
        setTimeout(() => window.dispatchEvent(new Event('beforeunload')), 50);
      };
    });

    await closeAndExpectDocumentReleased(page, satellite);
    await expectNoSourceWindowAfterReload(page);
  });

  // As when its login expired and it was sent to a sign-in page elsewhere. The
  // browser doesn't let the main window examine it then.
  test('a window showing another site does not keep others from closing with the page', {
    tag: ['@server_only'],
  }, async ({ rstudioPage: page }) => {
    const away = 'source_window_away.R';
    const other = 'source_window_beside_away.R';
    await openFile(page, await seedSandboxFile(page, sandbox.dir, away, '# away\n'));
    const awayWindow = await popOutActiveDoc(page, away);
    await openFile(page, await seedSandboxFile(page, sandbox.dir, other, '# other\n'));
    const otherWindow = await popOutActiveDoc(page, other);

    // Checking whether the window closed or reloaded raises an error of its own,
    // which isn't under test.
    await awayWindow.goto('data:text/html,elsewhere');
    await expect
      .poll(async () => (await drainClientExceptions(page)).map((e) => e.message), {
        timeout: TIMEOUTS.fileOpen,
      })
      .toEqual([expect.stringContaining('SecurityError')]);

    const closed = otherWindow.waitForEvent('close');
    await stayOnPage(page);
    await closed;
    expect(await drainClientExceptions(page)).toEqual([]);

    // The main window can't close this one.
    await awayWindow.close();

    // Both reopen with the page; wait for them, so that they can be cleaned up.
    await page.reload();
    for (const name of [away, other]) {
      await expect
        .poll(async () => {
          const tabs = await Promise.all(
            sourceWindows(page).map((window) => window.locator(SELECTED_DOC_TAB).allTextContents()));
          return tabs.flat().join('|');
        }, { timeout: TIMEOUTS.sessionRestart })
        .toContain(name);
    }
  });

  // A window can refuse to close with the page: it asks while its edits are
  // being backed up. It no longer asks once it was told to close, so the main
  // window must go on ignoring its closure, or it would discard its edits. For a
  // few seconds after a window reloads, the main window is also still checking
  // whether it closed.
  for (const reloaded of [false, true]) {
    test(`a ${reloaded ? 'just reloaded ' : ''}window that stayed open with the page keeps its edits when closed`, {
      tag: ['@server_only'],
    }, async ({ rstudioPage: page }) => {
      const edited = 'source_window_edited.R';
      const other = 'source_window_other.R';
      await openFile(page, await seedSandboxFile(page, sandbox.dir, edited, '# saved\n'));
      const survivor = await popOutActiveDoc(page, edited);
      if (reloaded) {
        await survivor.reload();
        await expect(survivor.locator(SELECTED_DOC_TAB)).toContainText(edited, {
          timeout: TIMEOUTS.fileOpen,
        });
      }

      // Hold the backup of an edit made in the window.
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      const isBackup = /\/rpc\/save_document_diff/;
      await page.context().route(isBackup, async (route) => {
        await held;
        await route.continue();
      });
      try {
        const backingUp = page.context().waitForEvent('request', (r) => isBackup.test(r.url()));
        await survivor.locator('.ace_text-input').first().focus();
        await survivor.keyboard.type('# edited');
        await backingUp;

        // The window asks first, and the page only once that is answered.
        const windowAsked = survivor.waitForEvent('dialog').then((dialog) => dialog.dismiss());
        await Promise.all([windowAsked, stayOnPage(page)]);
        expect(survivor.isClosed()).toBe(false);

        const backedUp = page.context().waitForEvent('response', (r) => isBackup.test(r.url()));
        release();
        await backedUp;
      } finally {
        release();
        await page.context().unroute(isBackup);
      }

      await openFile(page, await seedSandboxFile(page, sandbox.dir, other, '# other\n'));
      await popOutActiveDoc(page, other);

      // The main window looks for a closed window every 250ms.
      await closeLikeUser(survivor);
      await page.waitForTimeout(1000);

      // Both windows reopen with the page, and the document still has its edit.
      await page.reload();
      await expect
        .poll(async () => {
          const editors = await Promise.all(
            sourceWindows(page).map((window) => window.locator('.ace_content').allTextContents()));
          return editors.flat();
        }, { timeout: TIMEOUTS.sessionRestart })
        .toContainEqual(expect.stringContaining('# edited'));
    });
  }
});
