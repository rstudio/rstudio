// Files pane file list keyboard use (#19858).
//
// Tab into the file list focused the first row's checkbox cell, which is empty
// in the ".." row. The list now starts on the first row's name, and returns
// there for each folder shown.

import type { Locator, Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeCommand } from '@utils/commands';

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
});
