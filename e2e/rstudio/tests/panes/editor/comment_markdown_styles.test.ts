// Comments in R scripts show a small subset of Markdown: **bold** and
// *italic*. Two commands toggle those styles on the selected comment text;
// the italic one shares its shortcut with Reindent Lines, which keeps the
// shortcut for everything but a selection of comment text.

import type { Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';
import { executeCommand, isCommandEnabled } from '@utils/commands';
import { heredoc } from '@utils/heredoc';

const FILE = 'comment_markdown_styles.R';

const CONTENT = heredoc`
  # a plain comment with **bold** and *italic* text
  #' a roxygen comment with **bold** text
  f <- function() {
  x <- 1 # trailing words here
  }
`;

// Selects the first occurrence of `needle` and gives the editor keyboard focus.
async function select(page: Page, editor: AceEditor, needle: string): Promise<void> {
  await editor.find(needle);
  await expect.poll(() => editor.getSelectedText()).toBe(needle);

  await editor.focus();
  await expect.poll(() => editor.isFocused()).toBe(true);
}

test.describe('Markdown styles in R comments', () => {
  const sandbox = useSuiteSandbox();
  let editor: AceEditor;

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.beforeEach(async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, FILE, CONTENT);
    editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toBe(CONTENT);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [FILE]);
  });

  test('bold and italic text in a comment is rendered as such', async ({ rstudioPage: page }) => {
    const tokens = await editor.getTokens(0);
    expect(tokens.map((token) => `${token.type}:${token.value}`)).toEqual([
      'comment:# a plain comment with ',
      'comment.md_marker:**',
      'comment.md_bold:bold',
      'comment.md_marker:**',
      'comment: and ',
      'comment.md_marker:*',
      'comment.md_italic:italic',
      'comment.md_marker:*',
      'comment: text',
    ]);

    const bold = page.locator('.ace_editor .ace_comment.ace_md_bold', { hasText: 'bold' });
    await expect(bold).toHaveCount(1);
    await expect(bold).toHaveCSS('font-weight', '700');

    const italic = page.locator('.ace_editor .ace_comment.ace_md_italic', { hasText: 'italic' });
    await expect(italic).toHaveCount(1);
    await expect(italic).toHaveCSS('font-style', 'italic');
  });

  test('the bold shortcut toggles bold on the selected comment text', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # **trailing words** here');
    await expect.poll(() => editor.getSelectedText()).toBe('trailing words');

    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # trailing words here');
    await expect.poll(() => editor.getSelectedText()).toBe('trailing words');
  });

  test('the reindent shortcut toggles italic on the selected comment text', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await page.keyboard.press('ControlOrMeta+i');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # *trailing words* here');

    await page.keyboard.press('ControlOrMeta+i');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # trailing words here');
  });

  test('the reindent shortcut still reindents a selection of code', async ({ rstudioPage: page }) => {
    await select(page, editor, 'x <- 1');
    await page.keyboard.press('ControlOrMeta+i');
    await expect.poll(() => editor.getLine(3)).toBe('  x <- 1 # trailing words here');
  });

  // On desktop, the shortcut of a command in the main menu runs that command
  // directly, so the italic toggle has to be reachable through Reindent Lines.
  test('the reindent command toggles italic on the selected comment text', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await executeCommand(page, 'reindent');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # *trailing words* here');
  });

  // The styling splits a comment into several tokens, one of which is the ')'
  // that follows the bold text here. It is not the ')' that closes the call.
  test('reformatting code reads a bracket in a styled comment as comment text', async ({ rstudioPage: page }) => {
    const initial = 'c(1 # see (**this**)\n)';
    await editor.setValue(initial);
    await expect.poll(() => editor.getValue()).toBe(initial);

    await editor.focus();
    await expect.poll(() => editor.isFocused()).toBe(true);
    await page.keyboard.press('ControlOrMeta+a');
    await expect.poll(() => editor.getSelectedText()).toBe(initial);

    await executeCommand(page, 'reformatCode');
    await expect.poll(() => editor.getValue()).toBe('c(\n  1 # see (**this**)\n)');
  });

  test('roxygen comments are left alone', async ({ rstudioPage: page }) => {
    const tokens = await editor.getTokens(1);
    expect(tokens.some((token) => /\bmd_/.test(token.type))).toBe(false);

    // The selection is not plain comment text, so the command has nothing to
    // toggle. Run a second edit after it: were the command to change the line
    // late, the later edit's result would show it.
    await select(page, editor, 'roxygen comment');
    await executeCommand(page, 'toggleCommentBold');
    await select(page, editor, 'trailing words');
    await executeCommand(page, 'toggleCommentBold');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # **trailing words** here');
    expect(await editor.getLine(1)).toBe("#' a roxygen comment with **bold** text");
  });
});

// The two commands take Cmd+B and Cmd+I. Where there are no R comments to
// style, those keys belong to whatever else is there.
test.describe('Markdown style shortcuts outside R code', () => {
  const sandbox = useSuiteSandbox();
  const PYTHON_FILE = 'comment_markdown_styles.py';
  const QUARTO_FILE = 'comment_markdown_styles.qmd';

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [PYTHON_FILE, QUARTO_FILE]);
  });

  // An enabled command consumes its shortcut, and Vim's Ctrl+I with it.
  test('the commands are not offered in a Python script', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, PYTHON_FILE, '# a comment\n');

    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
  });

  test('the visual editor keeps its bold and italic shortcuts', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, QUARTO_FILE, 'some plain words\n');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    await new SourcePaneActions(page, new ConsolePaneActions(page)).ensureVisualMode();

    const prose = page.locator('.ProseMirror');
    const text = prose.getByText('some plain words');

    await text.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+b');
    await expect(prose.locator('strong')).toHaveText('some plain words');

    // select again: the editor doesn't keep the selection once a style is set
    await text.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+i');
    await expect(prose.locator('em')).toHaveText('some plain words');
  });
});
