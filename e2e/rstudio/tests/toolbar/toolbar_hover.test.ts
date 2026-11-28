// Toolbar buttons highlight on hover (#19786), so a mouse user can tell the
// two halves of a split button apart: hovering Open must not light up its
// recent-files menu, nor the other way round. A disabled button, which takes
// no clicks, shows no highlight.
//
// The highlight can show a frame or more after the pointer moves, so each
// check first waits for a change that the same move causes.

import { test, expect } from '@fixtures/rstudio.fixture';
import type { Locator, Page } from '@playwright/test';

const OPEN_BUTTON = '#rstudio_tb_opensourcedoc';
const RECENT_FILES_BUTTON = '#rstudio_open_mru_menubutton';
const PRINT_BUTTON = '#rstudio_tb_printsourcedoc';
// Away from every toolbar, so no button starts out hovered
const CONSOLE_PANEL = '#rstudio_workbench_panel_console';

async function moveAway(page: Page): Promise<void> {
  await page.locator(CONSOLE_PANEL).hover();
}

async function looks(button: Locator): Promise<Buffer> {
  return button.screenshot();
}

async function expectLooks(button: Locator, expected: Buffer, message: string): Promise<void> {
  await expect.poll(async () => (await looks(button)).equals(expected), { message }).toBe(true);
}

async function expectChangesFrom(button: Locator, before: Buffer, message: string): Promise<void> {
  await expect.poll(async () => (await looks(button)).equals(before), { message }).toBe(false);
}

test.describe('Toolbar button hover (#19786)', () => {
  test('each half of a split button highlights on its own', async ({ rstudioPage: page }) => {
    const open = page.locator(OPEN_BUTTON);
    const recent = page.locator(RECENT_FILES_BUTTON);
    await expect(open).toBeEnabled();
    await expect(recent).toBeEnabled();

    await moveAway(page);
    const openAtRest = await looks(open);
    const recentAtRest = await looks(recent);

    await open.hover();
    await expectChangesFrom(open, openAtRest, 'Open highlights when hovered');
    expect(await looks(recent), 'recent files stays as it was').toEqual(recentAtRest);

    await recent.hover();
    await expectChangesFrom(recent, recentAtRest, 'recent files highlights when hovered');
    await expectLooks(open, openAtRest, 'Open goes back to how it was');

    await moveAway(page);
  });

  // No toolbar button is reliably disabled in the fixture's starting state
  // (Save is enabled for its Untitled document), so this disables Print the
  // way GWT's setEnabled does, and enables it again afterwards.
  test('a disabled button shows no highlight', async ({ rstudioPage: page }) => {
    const open = page.locator(OPEN_BUTTON);
    const print = page.locator(PRINT_BUTTON);
    await expect(print).toBeEnabled();
    await print.evaluate((el: HTMLButtonElement) => { el.disabled = true; });
    try {
      await moveAway(page);
      const openAtRest = await looks(open);
      const printAtRest = await looks(print);

      // Once Open's highlight is gone, the move onto Print has been painted.
      await open.hover();
      await expectChangesFrom(open, openAtRest, 'Open highlights when hovered');
      await print.hover();
      await expectLooks(open, openAtRest, 'Open goes back to how it was');
      expect(await looks(print), 'disabled Print stays as it was').toEqual(printAtRest);
    } finally {
      await print.evaluate((el: HTMLButtonElement) => { el.disabled = false; });
      await moveAway(page);
    }
  });
});
