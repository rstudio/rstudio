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
import { TIMEOUTS } from '@utils/constants';
import { holdListFiles } from '@utils/file-dialogs';
import { sortFilesByNameAscending } from '@utils/files-pane';

const FILES_PANEL = '#rstudio_workbench_panel_files';
const NAME_COLUMN = 2;
const SIZE_COLUMN = 3;
const DIR = 'file.path(tempdir(), "files-keyboard")';
const LONG_DIR = 'file.path(tempdir(), "files-keyboard-long")';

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

// A folder holding a subfolder and text, HTML, and CSV files, shown in the
// Files pane.
async function showTestFolder(page: Page, consoleActions: ConsolePaneActions): Promise<Locator> {
  await consoleActions.executeInConsole(
    `local({ d <- ${DIR}; dir.create(file.path(d, "sub"), recursive = TRUE, showWarnings = FALSE); ` +
    'writeLines("inner", file.path(d, "sub", "inner.txt")); ' +
    'writeLines("<p>page</p>", file.path(d, "page.html")); ' +
    'writeLines(c("a,b", "1,2"), file.path(d, "data.csv")); ' +
    'writeLines("notes", file.path(d, "notes.txt")); .rs.api.filesPaneNavigate(d) })',
    { wait: true },
  );
  await executeCommand(page, 'activateFiles');
  const filesPanel = page.locator(FILES_PANEL);
  await expect(filesPanel.locator('div[title="notes.txt"]')).toBeVisible();
  return filesPanel;
}

// Shows a folder of 500 files and zzz.html in the Files pane, sorted by name,
// and gives keyboard focus to zzz.html's name: a row past the ones the grid
// can look up by index.
async function focusLastNameInLongFolder(page: Page, consoleActions: ConsolePaneActions): Promise<Locator> {
  await consoleActions.executeInConsole(
    `local({ d <- ${LONG_DIR}; dir.create(d, showWarnings = FALSE); ` +
    'invisible(file.create(file.path(d, sprintf("file-%03d.txt", 1:500)))); ' +
    'writeLines("<p>page</p>", file.path(d, "zzz.html")); .rs.api.filesPaneNavigate(d) })',
    { wait: true },
  );
  await executeCommand(page, 'activateFiles');
  const filesPanel = page.locator(FILES_PANEL);
  // The listing may be sorted either way, so wait on the breadcrumb, which
  // shows the folder as its listing does, rather than on a file.
  await expect(filesPanel.getByRole('navigation', { name: 'Selected path breadcrumb' })
    .locator('[aria-current="location"]')).toHaveText('files-keyboard-long');
  await sortFilesByNameAscending(filesPanel);
  await expect(filesPanel.locator('div[title="file-001.txt"]')).toBeAttached();

  // zzz.html sorts last; scroll the list to its end.
  await filesPanel.locator('[role="table"] tbody').first().evaluate((tbody) => {
    let el: HTMLElement | null = tbody as HTMLElement;
    while (el && el.scrollHeight <= el.clientHeight)
      el = el.parentElement;
    el!.scrollTop = el!.scrollHeight;
  });
  const row = filesPanel.locator('tbody tr').filter({ has: page.locator('div[title="zzz.html"]') });

  // A click on the name would open it, so focus the row through its Size
  // cell and move to the name.
  await row.locator('td').nth(SIZE_COLUMN).click();
  await pressAndExpectFocus(page, 'ArrowLeft', { name: 'zzz.html', column: NAME_COLUMN });
  expect((await focusedCell(page))!.row, 'a row past the ones the grid can look up')
    .toBeGreaterThan(450);

  return filesPanel;
}

// Tabs into the file list from the breadcrumb for the folder shown. The
// settings button in the Modified header is the one tab stop between them,
// unless the pane is too narrow to show it.
async function tabIntoList(page: Page, filesPanel: Locator): Promise<void> {
  await filesPanel.getByRole('navigation', { name: 'Selected path breadcrumb' })
    .locator('[aria-current="location"]').focus();
  await page.keyboard.press('Tab');

  const settingsButton = filesPanel.getByRole('button', { name: 'File display settings' });
  if (await settingsButton.isVisible()) {
    await expect(settingsButton).toBeFocused();
    await page.keyboard.press('Tab');
  }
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

  // Only a plain first press opens a name: a held Enter's repeats would go on
  // to open whatever has focus next, and a modifier makes it a shortcut.
  test('Enter held down or with a modifier does not open the focused name', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    // A listing would show well within this time.
    const waitForListing = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      await tabIntoList(page, filesPanel);
      await arrowDownTo(page, 'sub');

      await page.keyboard.press('Shift+Enter');
      await waitForListing();
      await expect(filesPanel.locator('div[title="notes.txt"]')).toBeVisible();
      expect(await focusedCell(page)).toEqual(expect.objectContaining({ name: 'sub', column: NAME_COLUMN }));

      // Hold Enter: the first keydown opens the folder, which puts focus on
      // "..". Playwright sends a second keydown on a key it holds as a repeat,
      // which must not go back up. Playwright would also send the page's next
      // Enter as a repeat if this one weren't released.
      await page.keyboard.down('Enter');
      try {
        await expect(filesPanel.locator('div[title="inner.txt"]')).toBeVisible();
        await expect.poll(() => focusedCell(page))
          .toEqual({ row: 0, column: NAME_COLUMN, name: '..' });
        await page.keyboard.down('Enter');
      } finally {
        await page.keyboard.up('Enter');
      }
      await waitForListing();
      await expect(filesPanel.locator('div[title="inner.txt"]')).toBeVisible();
      expect(await focusedCell(page)).toEqual({ row: 0, column: NAME_COLUMN, name: '..' });
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  test('a folder that loads slowly leaves focus where the user moved it', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    let listing: Awaited<ReturnType<typeof holdListFiles>> | undefined;

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      await tabIntoList(page, filesPanel);
      await arrowDownTo(page, 'sub');

      listing = await holdListFiles(page, (path) => path.endsWith('/sub'));
      await page.keyboard.press('Enter');
      await expect.poll(() => listing!.held()).toBe(1);
      await executeCommand(page, 'activateConsole');
      const consoleInput = page.locator('#rstudio_console_input .ace_text-input');
      await expect(consoleInput).toBeFocused();

      listing.release();
      await expect(filesPanel.locator('div[title="inner.txt"]')).toBeVisible();
      // The list takes focus a tick after its listing shows, so give it time
      // to, before checking that it didn't.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
      await expect(consoleInput).toBeFocused();
    } finally {
      await listing?.cleanup();
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  // HTML and data files offer a menu of ways to open them. Opened from the
  // keyboard, it shows below the focused name, with focus in it.
  test('Enter on an HTML file opens its menu for the keyboard', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      const menu = page.locator('.popupContent:visible').filter({
        has: page.getByRole('menuitem', { name: 'Open in Editor' }),
      });

      // A click still shows the menu at the pointer. The menu's content sits
      // a few pixels inside its popup's frame.
      const link = filesPanel.locator('div[title="page.html"]');
      const linkBox = (await link.boundingBox())!;
      await link.click({ position: { x: 5, y: 5 } });
      await expect(menu).toBeVisible();
      const clickedBox = (await menu.boundingBox())!;
      expect(Math.abs(clickedBox.x - (linkBox.x + 5)), 'menu left from click, px')
        .toBeLessThanOrEqual(8);
      expect(Math.abs(clickedBox.y - (linkBox.y + 5)), 'menu top from click, px')
        .toBeLessThanOrEqual(8);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      await tabIntoList(page, filesPanel);
      await arrowDownTo(page, 'page.html');
      const nameBox = await page.evaluate(() =>
        document.activeElement!.getBoundingClientRect().toJSON() as DOMRect);
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      const menuBox = (await menu.boundingBox())!;
      expect(Math.abs(menuBox.y - nameBox.bottom), 'menu top from name bottom, px')
        .toBeLessThanOrEqual(8);
      expect(Math.abs(menuBox.x - nameBox.left), 'menu left from name left, px')
        .toBeLessThanOrEqual(8);
      await expect.poll(() => menu.evaluate((el) => el.contains(document.activeElement)),
        'focus is in the menu').toBe(true);

      // Escape returns focus to the name the menu was opened from.
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect.poll(() => focusedCell(page))
        .toEqual(expect.objectContaining({ name: 'page.html', column: NAME_COLUMN }));

      // The first item is highlighted, so Enter chooses Open in Editor.
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() =>
        window.rstudio?.documents.active()?.path?.replace(/\\/g, '/') ?? null))
        .toMatch(/\/files-keyboard\/page\.html$/);
    } finally {
      await documentCloseAllNoSave(page);
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  // A long folder's grid draws only the rows near where it is scrolled, and
  // can't look up a row far down the list by its index, so the menu has to
  // give focus back to the name it was opened from.
  test('the menu returns focus to a name far down a long folder', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      await focusLastNameInLongFolder(page, consoleActions);

      const menu = page.locator('.popupContent:visible').filter({
        has: page.getByRole('menuitem', { name: 'Open in Editor' }),
      });
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect.poll(() => focusedCell(page))
        .toEqual(expect.objectContaining({ name: 'zzz.html', column: NAME_COLUMN }));
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${LONG_DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  // The settings button in the Modified header hides when the header gets too
  // narrow for it, and hands its focus to the list, which has to find the
  // name without the grid's lookup by index.
  test('a hiding settings button returns focus to a name far down a long folder', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      const filesPanel = await focusLastNameInLongFolder(page, consoleActions);
      const settingsButton = filesPanel.getByRole('button', { name: 'File display settings' });
      await page.keyboard.press('Shift+Tab');
      await expect(settingsButton).toBeFocused();

      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      try {
        // The Files pane gets narrower with the window.
        for (const width of [900, 800, 700, 600]) {
          await page.setViewportSize({ width, height: size.height });
          // let the panes take their new sizes before looking
          await page.evaluate(() => new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }));
          if (await settingsButton.isHidden())
            break;
        }
        await expect(settingsButton, 'the window has to get narrow enough to hide the button').toBeHidden();

        await expect.poll(() => focusedCell(page))
          .toEqual(expect.objectContaining({ name: 'zzz.html', column: NAME_COLUMN }));
        await pressAndExpectFocus(page, 'ArrowUp', { name: 'file-500.txt', column: NAME_COLUMN });
      } finally {
        await page.setViewportSize(size);
      }
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${LONG_DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });

  // A dialog opened from a keyboard-opened menu gives focus back to the name
  // when it closes. Its dependencies checked once, Import Dataset opens its
  // dialog at once, so focus has to be back on the name before then.
  test('a dialog opened from the menu returns focus to the name', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);

    try {
      const filesPanel = await showTestFolder(page, consoleActions);
      const dialog = page.locator('.gwt-DialogBox[aria-label="Import Text Data"]');
      for (const pass of ['first', 'with dependencies checked']) {
        await tabIntoList(page, filesPanel);
        await arrowDownTo(page, 'data.csv');
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Import Dataset...' })).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(dialog, pass).toBeVisible({ timeout: TIMEOUTS.fileOpen });
        // Let the preview finish: one still loading when the cleanup deletes
        // the file reports it missing in an Error dialog, which then holds
        // focus in later tests.
        await expect(dialog.frameLocator('iframe[title="Data Preview"]')
          .locator('th[data-col-idx="1"]'), pass).toBeVisible({ timeout: 45000 });

        await page.keyboard.press('Escape');
        await expect(dialog, pass).toHaveCount(0);
        await expect.poll(() => focusedCell(page), pass)
          .toEqual(expect.objectContaining({ name: 'data.csv', column: NAME_COLUMN }));
      }
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${DIR}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });
});
