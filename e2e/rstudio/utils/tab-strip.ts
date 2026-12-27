import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { sleep } from '@utils/constants';

/** The mouse-only "x" on pane tabs and editor tabs. */
export const TAB_CLOSE_BUTTON = '.rstudio_tab_close_button';

/**
 * Hold a key down as a person does: one press, repeats while it is held, then
 * the release. Playwright marks a second down of the same key as a repeat.
 */
export async function holdKey(page: Page, key: string): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await page.keyboard.down(key);
    // Longer than the deferred commands that move focus into a pane.
    await sleep(100);
  }
  await page.keyboard.up(key);
}

/**
 * Drag an editor tab onto the one to its right, which swaps them.
 *
 * The strip ignores a drag until the editor has supplied the document's
 * details, which it is asked for when the drag starts. A mouse that jumps
 * straight to the target gets there first, and the drag does nothing.
 */
export async function swapTabs(page: Page, tab: Locator, next: Locator): Promise<void> {
  const from = (await tab.boundingBox())!;
  const to = (await next.boundingBox())!;
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + from.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, y, { steps: 2 });
  await sleep(250);
  await page.mouse.move(to.x + to.width / 2 + 8, y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await next.boundingBox())!.x < (await tab.boundingBox())!.x)
    .toBe(true);
}

/** Drag the splitter between the source column and the right-hand column. */
export async function dragMiddleSplitter(page: Page, deltaX: number): Promise<void> {
  const box = (await page.locator('#rstudio_middle_column_splitter').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

/**
 * The keys that open a context menu. macOS browsers don't turn Shift+F10 into a
 * contextmenu event as others do, so the IDE handles it there.
 */
export const MENU_KEYS = ['Shift+F10', 'ContextMenu'] as const;

/** Check that a tab's menu opened from the keyboard: below the tab, with focus. */
export async function expectMenuBelowTab(page: Page, menu: Locator, tab: Locator): Promise<void> {
  await expect(menu).toBeVisible();
  const tabBox = (await tab.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y).toBeGreaterThanOrEqual(Math.floor(tabBox.y + tabBox.height));
  await expect.poll(() => menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
}
