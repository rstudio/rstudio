// Comments in R scripts show a small subset of Markdown: **bold** and
// *italic*. Two commands toggle those styles on the selected comment text.
// They are enabled only while there is such a selection, so their shortcuts
// are otherwise left to whatever else has them; for the italic one, that is
// Reindent Lines.

import type { Locator, Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';
import { executeCommand, isCommandEnabled, setPref } from '@utils/commands';
import { heredoc } from '@utils/heredoc';

const FILE = 'comment_markdown_styles.R';

const CONTENT = heredoc`
  # a plain comment with **bold** and *italic* text
  #' a roxygen comment with **bold** text
  f <- function() {
  x <- 1 # trailing words here
  }
`;

// The colours a piece of a line is drawn in, as sRGB bytes: its text fill, its
// own colour, and the editor's background. The browser converts each from
// whatever colour syntax it computes to, through a canvas.
interface PieceColors {
  fill: number[];
  color: number[];
  background: number[];
}

async function pieceColors(piece: Locator): Promise<PieceColors> {
  return piece.evaluate((el) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const rgb = (css: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };

    const style = getComputedStyle(el);
    const editor = el.closest('.ace_editor')!;
    return {
      fill: rgb(style.getPropertyValue('-webkit-text-fill-color')),
      color: rgb(style.color),
      background: rgb(getComputedStyle(editor).backgroundColor),
    };
  });
}

// The WCAG contrast ratio of two sRGB colours.
function contrast(a: number[], b: number[]): number {
  const luminance = (c: number[]) => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };

  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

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
    const bold = page.locator('.ace_editor .ace_comment.ace_md_bold', { hasText: 'bold' });
    await expect(bold).toHaveCount(1);
    await expect(bold).toHaveCSS('font-weight', '700');

    // Bold text is drawn in the editor's text colour, not the comment's.
    const colorOf = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).color);
    const textColor = await colorOf(page.locator('.ace_editor:has(.ace_md_bold)'));
    const commentColor = await colorOf(page.locator('.ace_editor .ace_comment', { hasText: 'a plain comment' }));
    expect(commentColor).not.toBe(textColor);
    await expect.poll(() => colorOf(bold)).toBe(textColor);

    const italic = page.locator('.ace_editor .ace_comment.ace_md_italic', { hasText: 'italic' });
    await expect(italic).toHaveCount(1);
    await expect(italic).toHaveCSS('font-style', 'italic');

    // The styling is drawn only. To anything that reads the document's
    // tokens, the comment's text is in one piece.
    const tokens = await editor.getTokens(0);
    expect(tokens.map((token) => `${token.type}:${token.value}`)).toEqual([
      'comment:# a plain comment with **bold** and *italic* text',
    ]);
  });

  test('comment text is drawn with more contrast unless that is turned off', async ({ rstudioPage: page }) => {
    const line = page.locator('.ace_editor .ace_line', { hasText: 'a plain comment with' });
    const hash = line.locator('.ace_comment.ace_md_hash');
    const text = line.locator('.ace_comment', { hasText: 'a plain comment with' });
    const bold = line.locator('.ace_comment.ace_md_bold');

    // The default theme's comment colour is fainter than WCAG AA asks for
    // (4.5:1); the comment's text is drawn darker, to at least that.
    const drawn = await pieceColors(text);
    expect(contrast(drawn.color, drawn.background)).toBeLessThan(4.5);
    expect(contrast(drawn.fill, drawn.background)).toBeGreaterThanOrEqual(4.5);

    // The '#' keeps the theme's colour, and bold text the editor's text colour.
    const hashColors = await pieceColors(hash);
    expect(hashColors.fill).toEqual(hashColors.color);
    const boldColors = await pieceColors(bold);
    expect(boldColors.fill).toEqual(boldColors.color);

    try {
      await setPref(page, 'increase_comment_contrast', false);
      await expect.poll(async () => {
        const colors = await pieceColors(text);
        return colors.fill.join(',') === colors.color.join(',');
      }).toBe(true);
    } finally {
      await setPref(page, 'increase_comment_contrast', true);
    }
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

  test('the reindent command reindents whatever is selected', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await executeCommand(page, 'reindent');
    await expect.poll(() => editor.getLine(3)).toBe('  x <- 1 # trailing words here');
  });

  test('the commands are enabled only while comment text is selected', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(true);

    await select(page, editor, 'x <- 1');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
  });

  // The ')' after the bold text is comment text, not the ')' that closes the
  // call.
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
    // the one in the plain comment, and none for '**bold**' in the roxygen one
    await expect(page.locator('.ace_editor .ace_comment.ace_md_bold')).toHaveCount(1);

    // The selection is not plain comment text, so the shortcut has nothing to
    // toggle. Run a second edit after it: were the first key press to change
    // its line late, the later edit's result would show it.
    await select(page, editor, 'roxygen comment');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await page.keyboard.press('ControlOrMeta+b');

    await select(page, editor, 'trailing words');
    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # **trailing words** here');
    expect(await editor.getLine(1)).toBe("#' a roxygen comment with **bold** text");
  });
});

// The two commands take Cmd+B and Cmd+I. Where there is no R comment to
// style, those keys belong to whatever else is there.
test.describe('Markdown style shortcuts outside R code', () => {
  const sandbox = useSuiteSandbox();
  const PYTHON_FILE = 'comment_markdown_styles.py';
  const QUARTO_FILE = 'comment_markdown_styles.qmd';

  const FENCE = '`'.repeat(3);

  const QUARTO_CONTENT = heredoc`
    some plain words

    ${FENCE}{r}
    x <- 1 # chunk comment words
    ${FENCE}
  `;

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [PYTHON_FILE, QUARTO_FILE]);
  });

  // An enabled command consumes its shortcut, and Vim's Ctrl+I with it.
  test('the commands stay disabled for a comment in a Python script', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, PYTHON_FILE, '# some comment words\n');

    const editor = new AceEditor(page, '');
    await select(page, editor, 'comment words');

    // Disabled is also what the commands start as. Sample for a while, so
    // that a late change to enabled is seen.
    for (let i = 0; i < 10; i++) {
      expect(await isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
      expect(await isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
      await page.waitForTimeout(100);
    }

    await page.keyboard.press('ControlOrMeta+b');
    await editor.insert('!');
    await expect.poll(() => editor.getLine(0)).toBe('# some !');
  });

  // The source editor is left holding a selection that the commands would
  // act on. In the visual editor's prose, the keys are the visual editor's.
  test('the visual editor keeps its bold and italic shortcuts', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, QUARTO_FILE, QUARTO_CONTENT);

    const editor = new AceEditor(page, '');
    await select(page, editor, 'comment words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    const sourceActions = new SourcePaneActions(page, new ConsolePaneActions(page));
    await sourceActions.ensureVisualMode();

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

    await sourceActions.ensureSourceMode();
    await expect.poll(() => editor.getValue()).toContain('x <- 1 # chunk comment words');
  });
});
