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

  // On macOS, Ctrl+B moves the cursor back a character, whatever is selected.
  test('Ctrl+B on macOS is left to the editor', async ({ rstudioPage: page }) => {
    test.skip(process.platform !== 'darwin', 'Ctrl+B is the bold shortcut off macOS');

    await select(page, editor, 'trailing words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    await page.keyboard.press('Control+b');
    await expect.poll(() => editor.getSelectedText()).toBe('');
    expect(await editor.getLine(3)).toBe('x <- 1 # trailing words here');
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

  // Find All adds every other match to the selection, which is then not one
  // piece of comment text. Reindent Lines has its shortcut back.
  test('the commands are disabled once every match of the selection is selected', async ({ rstudioPage: page }) => {
    const initial = 'x <- 1 # same words\ny <- 2 # same words';
    await editor.setValue(initial);
    await expect.poll(() => editor.getValue()).toBe(initial);

    await select(page, editor, 'same words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    await executeCommand(page, 'findAll');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
  });

  // The editor has a Find All of its own, which doesn't go through RStudio's
  // command. Its shortcut is Ctrl+Alt+K on Windows and Linux; on macOS, the
  // one it would have is Source a File's, so it is run by name here.
  test('the commands are disabled by the editor\'s own Find All', async ({ rstudioPage: page }) => {
    const initial = 'x <- 1 # same words\ny <- 2 # same words\nz <- 3 # same words';
    await editor.setValue(initial);
    await expect.poll(() => editor.getValue()).toBe(initial);

    await select(page, editor, 'same words');
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(true);

    // The matches are selected one after another. Whatever follows the
    // selection is told of the change once they all are.
    const selected = await page.evaluate(async () => {
      const ace = (window as any).rstudio.documents.activeEditor();
      const counts: number[] = [];
      const record = () => counts.push(ace.selection.rangeCount);

      ace.on('changeSelection', record);
      ace.execCommand('findAll');
      await new Promise((resolve) => setTimeout(resolve, 0));
      ace.off('changeSelection', record);

      return counts;
    });

    expect(selected.length).toBeGreaterThan(0);
    expect(selected[selected.length - 1]).toBe(3);

    await expect.poll(() => isCommandEnabled(page, 'toggleCommentBold')).toBe(false);
    await expect.poll(() => isCommandEnabled(page, 'toggleCommentItalic')).toBe(false);
  });

  // A snippet's repeated tab stop is selected in each place at once.
  test('the commands are disabled over a snippet\'s repeated tab stop', async ({ rstudioPage: page }) => {
    await editor.setValue('');
    await editor.focus();
    await expect.poll(() => editor.isFocused()).toBe(true);

    await page.evaluate(() => {
      const ace = (window as any).ace;
      const snippets = ace.require('ace/snippets').snippetManager;
      snippets.insertSnippet((window as any).rstudio.documents.activeEditor(), '# ${1:name} one\n# ${1:name} two');
    });

    await expect.poll(() => editor.getValue()).toBe('# name one\n# name two');
    await expect.poll(() => editor.getSelectedText()).toContain('name');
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

// Monokai is dark, draws comments faintly, and draws the console's input (with
// syntax highlighting off) in a colour darker than the lightness comments are
// lifted to. Katzenmilch is light, and its comments are faint by being partly
// transparent, not by their lightness. Dawn's comments aren't faint.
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

  test('a dark theme\'s comment text is lifted, and only comment text', async ({ rstudioPage: page }) => {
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

    // The console draws its input in one colour, comments included.
    await setConsoleInput(page, 'x <- 1 # note');
    const consoleText = page.locator('.ace_editor.nocolor .ace_comment:not(.ace_md_hash)', { hasText: 'note' });

    await expect(async () => {
      const consoleColors = await pieceColors(consoleText);
      expect(consoleColors.fill).toEqual(consoleColors.color);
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
