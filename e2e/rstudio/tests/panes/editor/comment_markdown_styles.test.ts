// Comments in R scripts show a small subset of Markdown: **bold** and
// *italic*. Two commands toggle those styles on the selected comment text.
// They are enabled only while there is such a selection, and have no
// shortcuts unless the user gives them some.

import type { Locator, Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { executeInConsole } from '@pages/console_pane.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';
import { clearPref, executeCommand, getPref, isCommandEnabled, setPref } from '@utils/commands';
import { setConsoleInput } from '@utils/console';
import { heredoc } from '@utils/heredoc';
import { THEME_POLL, expectThemeStylesheet } from '@utils/theme';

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
// whatever colour syntax it computes to, by painting it on a canvas over the
// background, which a partly transparent colour lets through.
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
    const style = getComputedStyle(el);
    const background = getComputedStyle(el.closest('.ace_editor')!).backgroundColor;

    const rgb = (css: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = background;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };

    return {
      fill: rgb(style.getPropertyValue('-webkit-text-fill-color')),
      color: rgb(style.color),
      background: rgb(background),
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

  test('the parts of a comment are drawn in their own colours', async ({ rstudioPage: page }) => {
    const line = page.locator('.ace_editor .ace_line', { hasText: 'a plain comment with' });
    const hash = line.locator('.ace_comment.ace_md_hash');
    const text = line.locator('.ace_comment', { hasText: 'a plain comment with' });
    const bold = line.locator('.ace_comment.ace_md_bold');

    // WCAG AA asks for 4.5:1.
    const drawn = await pieceColors(text);
    expect(contrast(drawn.fill, drawn.background)).toBeGreaterThanOrEqual(4.5);

    // The '#' keeps the theme's colour, and bold text the editor's text colour.
    const hashColors = await pieceColors(hash);
    expect(hashColors.fill).toEqual(hashColors.color);
    const boldColors = await pieceColors(bold);
    expect(boldColors.fill).toEqual(boldColors.color);
  });

  test('the bold command toggles bold on the selected comment text', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await executeCommand(page, 'toggleCommentBold');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # **trailing words** here');
    await expect.poll(() => editor.getSelectedText()).toBe('trailing words');

    await executeCommand(page, 'toggleCommentBold');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # trailing words here');
    await expect.poll(() => editor.getSelectedText()).toBe('trailing words');
  });

  test('the italic command toggles italic on the selected comment text', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await executeCommand(page, 'toggleCommentItalic');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # *trailing words* here');

    await executeCommand(page, 'toggleCommentItalic');
    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # trailing words here');
  });

  // The Command Palette is where the commands are found. It takes the focus
  // from the editor, whose selection the command still goes to.
  test('the bold command runs from the Command Palette', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');

    const palette = page.locator('#rstudio_command_palette_search');
    await executeCommand(page, 'showCommandPalette');
    await expect(palette).toBeVisible({ timeout: 15000 });
    await palette.pressSequentially('Toggle Bold in Comment');

    // Click the entry rather than pressing Enter, which runs whichever entry
    // is highlighted first and need not be this one.
    const entry = page
      .locator('#rstudio_command_palette_list')
      .getByText('Toggle Bold in Comment', { exact: true });
    await expect(entry).toBeVisible({ timeout: 15000 });
    await entry.click();
    await expect(palette).toBeHidden();

    await expect.poll(() => editor.getLine(3)).toBe('x <- 1 # **trailing words** here');
    await expect.poll(() => editor.getSelectedText()).toBe('trailing words');
  });

  // Cmd/Ctrl+I is Reindent Lines, whatever is selected.
  test('the keys for bold and italic elsewhere are not the commands\' keys', async ({ rstudioPage: page }) => {
    await select(page, editor, 'trailing words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.press('ControlOrMeta+i');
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

  // The same selection is comment text to style in an R script, and not in a
  // Python one.
  test('the commands follow a change of the document\'s language', async ({ rstudioPage: page }) => {
    const footer = new SourcePaneActions(page, new ConsolePaneActions(page)).sourcePane.footerTable;

    await select(page, editor, 'trailing words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    await footer.getByText('R Script', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Python', exact: true }).click();
    await expect(footer.getByText('Python', { exact: true })).toBeVisible();
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);

    await footer.getByText('Python', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'R Script', exact: true }).click();
    await expect(footer.getByText('R Script', { exact: true })).toBeVisible();
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(true);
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

    await select(page, editor, 'roxygen comment');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
  });
});

// Monokai is dark, draws comments faintly, and draws the console's input (with
// syntax highlighting off) in a colour darker than the lightness comments are
// lifted to. Katzenmilch is light, and its comments are faint by being partly
// transparent, not by their lightness. Clouds is light too, and its comments
// are faint by being light. Dawn's comments aren't faint.
test.describe('Comment contrast in other themes', () => {
  const sandbox = useSuiteSandbox();
  let originalTheme: string;

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
    originalTheme = await getPref(page, 'editor_theme') as string;
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await setConsoleInput(page, '');
    await clearPref(page, 'show_invisibles');
    await clearPref(page, 'syntax_color_console');
    await executeInConsole(page, `.rs.api.applyTheme(${JSON.stringify(originalTheme)})`, { wait: true });
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [FILE]);
  });

  test('a dark theme\'s comment text is lifted, and only comment text, unless that is turned off', async ({ rstudioPage: page }) => {
    await executeInConsole(page, '.rs.api.applyTheme("Monokai")', { wait: true });
    await expectThemeStylesheet(page, 'monokai');
    await setPref(page, 'show_invisibles', true);
    await setPref(page, 'syntax_color_console', false);
    await writeAndOpenFile(page, sandbox.dir, FILE, CONTENT);

    // With whitespace shown, each space in the comment is a marker: a span
    // of its own inside the span of the comment's text.
    const line = page.locator('.ace_editor .ace_line', { hasText: 'plain' });
    const text = line.locator('.ace_comment:not(.ace_md_hash)', { hasText: 'plain' });
    const marker = text.locator('.ace_invisible').first();

    // Retried whole: the theme's stylesheet arrives after its link does, and
    // the editor draws its lines again (replacing these spans) as it settles.
    await expect(async () => {
      const drawn = await pieceColors(text);
      expect(contrast(drawn.color, drawn.background)).toBeLessThan(4.5);
      expect(contrast(drawn.fill, drawn.background)).toBeGreaterThanOrEqual(4.5);

      const markerColors = await pieceColors(marker);
      expect(markerColors.fill).toEqual(markerColors.color);
      expect(markerColors.fill).not.toEqual(drawn.fill);
    }).toPass(THEME_POLL);

    try {
      await setPref(page, 'increase_comment_contrast', false);
      await expect(async () => {
        const drawn = await pieceColors(text);
        expect(drawn.fill).toEqual(drawn.color);
      }).toPass(THEME_POLL);
    } finally {
      await setPref(page, 'increase_comment_contrast', true);
    }

    // The console draws its input in one colour, comments and their
    // delimiters included.
    await setConsoleInput(page, 'x <- 1 # a **bold** note');
    const consoleText = page.locator('.ace_editor.nocolor .ace_comment:not(.ace_md_hash)', { hasText: 'note' });
    await expect(page.locator('.ace_editor.nocolor .ace_md_marker').first()).toHaveCSS('opacity', '1');

    await expect(async () => {
      const consoleColors = await pieceColors(consoleText);
      expect(consoleColors.fill).toEqual(consoleColors.color);
    }).toPass(THEME_POLL);
  });

  test('a light theme\'s faint comment text is darkened', async ({ rstudioPage: page }) => {
    await executeInConsole(page, '.rs.api.applyTheme("Clouds")', { wait: true });
    await expectThemeStylesheet(page, 'clouds');
    await writeAndOpenFile(page, sandbox.dir, FILE, CONTENT);

    const line = page.locator('.ace_editor .ace_line', { hasText: 'plain' });
    const text = line.locator('.ace_comment:not(.ace_md_hash)', { hasText: 'plain' });

    await expect(async () => {
      const drawn = await pieceColors(text);
      expect(contrast(drawn.color, drawn.background)).toBeLessThan(4.5);
      expect(contrast(drawn.fill, drawn.background)).toBeGreaterThanOrEqual(4.5);
    }).toPass(THEME_POLL);
  });

  // Dawn's comments are easy enough to read as they are.
  test('a comment colour with enough contrast is left as the theme has it', async ({ rstudioPage: page }) => {
    await executeInConsole(page, '.rs.api.applyTheme("Dawn")', { wait: true });
    await expectThemeStylesheet(page, 'dawn');
    await writeAndOpenFile(page, sandbox.dir, FILE, CONTENT);

    const line = page.locator('.ace_editor .ace_line', { hasText: 'plain' });
    const text = line.locator('.ace_comment:not(.ace_md_hash)', { hasText: 'plain' });

    await expect(async () => {
      const drawn = await pieceColors(text);
      expect(contrast(drawn.color, drawn.background)).toBeGreaterThanOrEqual(4.5);
      expect(drawn.fill).toEqual(drawn.color);
    }).toPass(THEME_POLL);
  });

  test('a partly transparent comment colour is drawn opaque', async ({ rstudioPage: page }) => {
    await executeInConsole(page, '.rs.api.applyTheme("Katzenmilch")', { wait: true });
    await expectThemeStylesheet(page, 'katzenmilch');
    await writeAndOpenFile(page, sandbox.dir, FILE, CONTENT);

    const line = page.locator('.ace_editor .ace_line', { hasText: 'plain' });
    const text = line.locator('.ace_comment:not(.ace_md_hash)', { hasText: 'plain' });

    await expect(async () => {
      const drawn = await pieceColors(text);
      expect(contrast(drawn.color, drawn.background)).toBeLessThan(4.5);
      expect(contrast(drawn.fill, drawn.background)).toBeGreaterThanOrEqual(4.5);
    }).toPass(THEME_POLL);
  });
});

test.describe('Markdown style commands outside R code', () => {
  const sandbox = useSuiteSandbox();
  const PYTHON_FILE = 'comment_markdown_styles.py';

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [PYTHON_FILE]);
  });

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
  });
});
