// Helpers for the Files pane's file list.

import { Locator, Page, expect } from '@playwright/test';

// Sorts the file list by name, ascending. Each click toggles the direction, so
// after each one this waits for the header to change before checking it again.
export async function sortFilesByNameAscending(filesPanel: Locator): Promise<void> {
  const header = filesPanel.getByRole('columnheader', { name: 'Name', exact: true });
  for (let i = 0; i < 2; i++) {
    const before = await header.getAttribute('aria-sort');
    if (before === 'ascending')
      return;
    await header.getByRole('button', { name: 'Name', exact: true }).click();
    await expect.poll(() => header.getAttribute('aria-sort')).not.toBe(before);
  }
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
}

// The narrowest window narrowWindowUntilHidden tries.
const NARROWEST_WINDOW = 300;

// Narrows the window, and the Files pane with it, until an element of the
// pane's is hidden -- as the Modified header's settings button is, once its
// header has no room for it. How narrow that is depends on the pane's share
// of the window, so this looks rather than assume a width. The caller
// restores the window's size.
export async function narrowWindowUntilHidden(page: Page, locator: Locator): Promise<void> {
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  for (let width = size.width - 100; width >= NARROWEST_WINDOW && await locator.isVisible(); width -= 100) {
    await page.setViewportSize({ width, height: size.height });
    // let the panes take their new sizes before looking
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
  }
  await expect(locator, 'the window has to get narrow enough to hide this').toBeHidden();
}
