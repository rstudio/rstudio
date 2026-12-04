// Helpers for the Files pane's file list.

import { Locator, expect } from '@playwright/test';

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
