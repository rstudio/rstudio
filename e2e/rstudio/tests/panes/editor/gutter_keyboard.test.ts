// Keyboard access to the source editor's gutter while screen reader support
// is on (#13787): Escape leaves the text input, Shift+Tab reaches the gutter,
// and Enter moves focus to the fold widget nearest the cursor, where the arrow
// keys move between widgets and Enter or Space toggles the fold.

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

interface GutterKeyWindow {
  gutterKeyHandled?: Promise<void>;
}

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

/**
 * Press a key while a gutter control holds focus, and wait until the gutter
 * has finished acting on it. After some keys the gutter moves focus on a
 * timer, which would undo a key pressed before that timer ran.
 */
async function pressOnGutterControl(page: Page, key: string): Promise<void> {
  await page.evaluate(() => {
    const editor = window.rstudio?.documents.activeEditor();
    if (!editor)
      throw new Error('no active editor');
    (window as GutterKeyWindow).gutterKeyHandled = new Promise<void>((resolve) => {
      editor.once('gutterkeydown', () => resolve());
    });
  });

  await page.keyboard.press(key);
  await page.evaluate(() => (window as GutterKeyWindow).gutterKeyHandled);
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
    await clearPref(page, 'fold_style');
    await consoleActions.resetSourcePane();
  });

  test('fold widgets are reachable from the focused gutter', async ({ rstudioPage: page }) => {
    await setPref(page, 'enable_screen_reader', true);

    // (the test also folds from the widgets on closing braces)
    await setPref(page, 'fold_style', 'begin-and-end');

    const fileName = `gutter_keyboard_${Date.now()}.R`;
    await sourceActions.createAndOpenFile(fileName, FILE_CONTENT);
    // Focused through Ace and not with a click: after a mousedown Ace gives
    // its text input the focus again from a timer, and that can run after
    // the keys below have moved focus to the gutter.
    await page.evaluate(() => {
      const editor = window.rstudio?.documents.activeEditor();
      editor?.focus();
      editor?.gotoLine(6, 0);
    });
    await expect.poll(() => focusedItem(page)).toBe('text input');

    await page.keyboard.press('Escape');
    await expect.poll(() => focusedItem(page)).toBe('editor content');

    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => focusedItem(page)).toBe('gutter');

    // The cursor's line has no widget; the nearest are the fold widgets on
    // the lines that open and close its function, and the earlier one wins.
    await page.keyboard.press('Enter');
    await expect.poll(() => focusedItem(page)).toBe('fold widget 5');

    await pressOnGutterControl(page, 'Enter');
    expect(await foldedLines(page)).toEqual([5]);

    await pressOnGutterControl(page, 'Enter');
    expect(await foldedLines(page)).toEqual([]);

    await pressOnGutterControl(page, 'ArrowUp');
    expect(await focusedItem(page)).toBe('fold widget 3');

    await pressOnGutterControl(page, 'ArrowDown');
    await pressOnGutterControl(page, 'ArrowDown');
    expect(await focusedItem(page)).toBe('fold widget 7');

    // Folding from the widget on a closing brace hides its line, so focus
    // moves to the widget on the line that opens the fold.
    await pressOnGutterControl(page, 'Space');
    expect(await foldedLines(page)).toEqual([5]);
    expect(await focusedItem(page)).toBe('fold widget 5');

    await pressOnGutterControl(page, 'Space');
    expect(await foldedLines(page)).toEqual([]);

    await pressOnGutterControl(page, 'Escape');
    expect(await focusedItem(page)).toBe('gutter');
  });
});
