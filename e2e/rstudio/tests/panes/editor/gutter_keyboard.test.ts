// Keyboard access to the source editor's gutter while screen reader support
// is on (#13787): Escape leaves the text input, Shift+Tab reaches the gutter,
// and Enter moves focus to the fold widget nearest the cursor, where the arrow
// keys move between widgets and Enter toggles the fold.

import type { Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { setPref, clearPref } from '@utils/commands';
import { useSuiteSandbox } from '@utils/sandbox';

const FILE_CONTENT = `first <- function() {
  1
}

second <- function() {
  2
}

last <- 3
`;

/**
 * What holds keyboard focus: 'text input', 'editor content', 'gutter',
 * 'fold widget <line number>', or the focused element's class name when it is
 * none of those.
 */
async function focusedItem(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const active = document.activeElement;
    if (!active)
      return 'nothing';
    if (active.classList.contains('ace_text-input'))
      return 'text input';
    if (active.classList.contains('ace_scroller'))
      return 'editor content';
    if (active.classList.contains('ace_gutter'))
      return 'gutter';
    if (!active.classList.contains('ace_fold-widget'))
      return active.className || active.tagName;
    const cell = active.closest('.ace_gutter-cell');
    return `fold widget ${(cell?.textContent ?? '').trim()}`;
  });
}

/** The 1-based lines the active editor's folds start on. */
async function foldedLines(page: Page): Promise<number[]> {
  return await page.evaluate(() => {
    const editor = window.rstudio?.documents.activeEditor();
    return (editor?.session.getAllFolds() ?? []).map((fold) => fold.start.row + 1);
  });
}

test.describe('Editor gutter keyboard access', () => {
  useSuiteSandbox();
  let consoleActions: ConsolePaneActions;
  let sourceActions: SourcePaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    sourceActions = new SourcePaneActions(page, consoleActions);
    await consoleActions.resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await clearPref(page, 'enable_screen_reader');
    await consoleActions.resetSourcePane();
  });

  test('fold widgets are reachable from the focused gutter', async ({ rstudioPage: page }) => {
    await setPref(page, 'enable_screen_reader', true);

    const fileName = `gutter_keyboard_${Date.now()}.R`;
    await sourceActions.createAndOpenFile(fileName, FILE_CONTENT);
    await sourceActions.sourcePane.aceTextInput.click({ force: true });
    await page.evaluate(() => window.rstudio?.documents.activeEditor()?.gotoLine(6, 0));
    await expect.poll(() => focusedItem(page)).toBe('text input');

    await page.keyboard.press('Escape');
    await expect.poll(() => focusedItem(page)).toBe('editor content');

    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => focusedItem(page)).toBe('gutter');

    // The cursor's line has no widget; the nearest are the fold widgets on
    // the lines that open and close its function, and the earlier one wins.
    await page.keyboard.press('Enter');
    await expect.poll(() => focusedItem(page)).toBe('fold widget 5');

    await page.keyboard.press('Enter');
    await expect.poll(() => foldedLines(page)).toEqual([5]);

    await page.keyboard.press('Enter');
    await expect.poll(() => foldedLines(page)).toEqual([]);

    await page.keyboard.press('ArrowUp');
    await expect.poll(() => focusedItem(page)).toBe('fold widget 3');

    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => focusedItem(page)).toBe('fold widget 7');

    // Folding from the widget on a closing brace hides its line, so focus
    // moves to the widget on the line that opens the fold.
    await page.keyboard.press('Space');
    await expect.poll(() => foldedLines(page)).toEqual([5]);
    await expect.poll(() => focusedItem(page)).toBe('fold widget 5');

    await page.keyboard.press('Space');
    await expect.poll(() => foldedLines(page)).toEqual([]);

    await page.keyboard.press('Escape');
    await expect.poll(() => focusedItem(page)).toBe('gutter');
  });
});
