// Files pane file list keyboard use (#19858).
//
// Tab into the file list focused the first row's checkbox cell, which is empty
// in the ".." row, and Enter on a focused name did nothing, so a keyboard user
// could reach a file or folder but not open it. The list now starts on the
// first row's name, returns there for each folder shown, and Enter opens the
// focused name as a click does.

import type { Locator, Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { documentCloseAllNoSave, executeCommand } from '@utils/commands';

const FILES_PANEL = '#rstudio_workbench_panel_files';
const NAME_COLUMN = 2;
const DIR = 'file.path(tempdir(), "files-keyboard")';

interface FocusedCell {
  row: number;
  column: number;
  name: string;
}

// The file list cell that has keyboard focus, or null if focus is elsewhere.
async function focusedCell(page: Page): Promise<FocusedCell | null> {
  return page.evaluate(([panel, nameColumn]) => {
    const cell = document.activeElement?.closest(`${panel} [role="table"] td`);
    if (!cell?.parentElement)
      return null;
    const row = cell.parentElement;
    return {
      row: Number(row.getAttribute('__gwt_row')),
      column: Array.from(row.children).indexOf(cell),
      name: row.children[nameColumn as number].textContent ?? '',
    };
  }, [FILES_PANEL, NAME_COLUMN] as const);
}

// A folder holding a subfolder and a file, shown in the Files pane.
async function showTestFolder(page: Page, consoleActions: ConsolePaneActions): Promise<Locator> {
  await consoleActions.executeInConsole(
    `local({ d <- ${DIR}; dir.create(file.path(d, "sub"), recursive = TRUE, showWarnings = FALSE); ` +
    'writeLines("inner", file.path(d, "sub", "inner.txt")); ' +
    'writeLines("notes", file.path(d, "notes.txt")); .rs.api.filesPaneNavigate(d) })',
    { wait: true },
  );
  await executeCommand(page, 'activateFiles');
  const filesPanel = page.locator(FILES_PANEL);
  await expect(filesPanel.locator('div[title="notes.txt"]')).toBeVisible();
  return filesPanel;
}

// Tabs into the file list from the breadcrumb for the folder shown, the tab
// stop just before it.
async function tabIntoList(page: Page, filesPanel: Locator): Promise<void> {
  await filesPanel.getByRole('navigation', { name: 'Selected path breadcrumb' })
    .locator('[aria-current="location"]').focus();
  await page.keyboard.press('Tab');
}

// Presses a key and waits for focus to reach the expected cell. The grid moves
// focus a tick after the key, and a key pressed before then is lost.
async function pressAndExpectFocus(
  page: Page,
  key: string,
  expected: Partial<FocusedCell>,
): Promise<void> {
  await page.keyboard.press(key);
  await expect.poll(() => focusedCell(page)).toEqual(expect.objectContaining(expected));
}

// Moves keyboard focus down the Name column to the named row.
async function arrowDownTo(page: Page, name: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const cell = await focusedCell(page);
    if (!cell)
      throw new Error('focus is not in the file list');
    if (cell.name === name)
      return;
    await pressAndExpectFocus(page, 'ArrowDown', { row: cell.row + 1, column: NAME_COLUMN });
  }
  throw new Error(`no row named "${name}" within 5 rows of the first`);
}

test.describe('Files pane file list keyboard use (#19858)', () => {
  test('Tab enters the file list on the first row\'s name, in each folder shown', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      await tabIntoList(page, filesPanel);
      await expect.poll(() => focusedCell(page))
        .toEqual(expect.objectContaining({ row: 0, column: NAME_COLUMN }));

      // Leave focus on another row and column, then show another folder.
      await pressAndExpectFocus(page, 'ArrowDown', { row: 1, column: NAME_COLUMN });
      await pressAndExpectFocus(page, 'ArrowLeft', { row: 1, column: 0 });
      await consoleActions.executeInConsole(
        `.rs.api.filesPaneNavigate(file.path(${DIR}, "sub"))`, { wait: true });
      await expect(filesPanel.locator('div[title="inner.txt"]')).toBeVisible();

      await tabIntoList(page, filesPanel);
      await expect.poll(() => focusedCell(page))
        .toEqual(expect.objectContaining({ row: 0, column: NAME_COLUMN }));
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  test('Enter opens the focused folder, parent folder, or file', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      await tabIntoList(page, filesPanel);
      await arrowDownTo(page, 'sub');

      // A folder opens in the list, which keeps focus on the new first row.
      await page.keyboard.press('Enter');
      await expect(filesPanel.locator('div[title="inner.txt"]')).toBeVisible();
      await expect.poll(() => focusedCell(page))
        .toEqual({ row: 0, column: NAME_COLUMN, name: '..' });

      await page.keyboard.press('Enter');
      await expect(filesPanel.locator('div[title="notes.txt"]')).toBeVisible();

      await tabIntoList(page, filesPanel);
      await arrowDownTo(page, 'notes.txt');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() =>
        window.rstudio?.documents.active()?.path?.replace(/\\/g, '/') ?? null))
        .toMatch(/\/files-keyboard\/notes\.txt$/);
    } finally {
      await documentCloseAllNoSave(page);
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });
});
