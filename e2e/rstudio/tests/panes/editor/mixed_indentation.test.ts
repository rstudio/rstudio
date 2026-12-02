import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { clearPref, executeCommand, setPref } from '@utils/commands';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';

// Mixed indentation, the style of R's own sources: a tab character is 8
// columns wide but one level of indentation is 4, so indentation is written
// with as many tabs as fit, followed by spaces. It is what the editor does
// when tabs are not replaced by spaces and the tab character width differs
// from the tab width.
test.describe('Mixed indentation', () => {
  const sandbox = useSuiteSandbox();
  const prefs = ['use_spaces_for_tab', 'num_spaces_for_tab', 'tab_character_width', 'reindent_on_paste'];
  const files = ['mixed_indent.R', 'mixed_reindent.R', 'mixed_paste.R', 'mixed_snippet.R', 'Makefile'];

  test.beforeAll(async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();

    await setPref(page, 'use_spaces_for_tab', false);
    await setPref(page, 'num_spaces_for_tab', 4);
    await setPref(page, 'tab_character_width', 8);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    for (const pref of prefs)
      await clearPref(page, pref);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, files);
  });

  test('Enter, Tab and Backspace move by one indent, written as tabs then spaces', async ({ rstudioPage: page }) => {
    const content = `f <- function() {
    if (x) {
\ty
    }
}
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_indent.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('if (x)');

    // one level is four columns, while a tab character is drawn eight wide
    await expect.poll(() => editor.getTabString()).toBe('    ');
    expect(await editor.getTabSize()).toBe(8);

    // Enter after '    if (x) {' (line 2): two levels are eight columns, a tab
    await editor.gotoLine(2, 12);
    await editor.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.getLine(2)).toBe('\t');

    // Tab on that blank line adds a level after the tab, rather than a tab
    await page.keyboard.press('Tab');
    await expect.poll(() => editor.getLine(2)).toBe('\t    ');

    // Backspace takes a level back off, rather than a character
    await page.keyboard.press('Backspace');
    await expect.poll(() => editor.getLine(2)).toBe('\t');
    await page.keyboard.press('Backspace');
    await expect.poll(() => editor.getLine(2)).toBe('    ');

    // Enter after '\ty' (now line 4): the same indentation, kept as a tab
    await editor.gotoLine(4, 2);
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.getLine(4)).toBe('\t');

    // a closing brace typed there lines up with the 'if' it closes
    await page.keyboard.type('}');
    await expect.poll(() => editor.getLine(4)).toBe('    }');
  });

  test('Reindent Lines writes indentation as tabs then spaces', async ({ rstudioPage: page }) => {
    const content = `f <- function() {
if (x) {
while (y) {
z
}
}
}
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_reindent.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('while (y)');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    await editor.focus();
    await editor.execCommand('selectall');
    await executeCommand(page, 'reindent');

    await expect.poll(() => editor.getValue()).toBe(`f <- function() {
    if (x) {
\twhile (y) {
\t    z
\t}
    }
}
`);
  });

  test('pasted text is rewritten as tabs then spaces', async ({ rstudioPage: page }) => {
    // an empty line at one level, to paste onto
    const content = `f <- function() {
    ${''}
}
`;

    // leave the pasted lines where they are, so only their whitespace changes
    await setPref(page, 'reindent_on_paste', false);
    await writeAndOpenFile(page, sandbox.dir, 'mixed_paste.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('function');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    await editor.gotoLine(2, 4);
    await editor.focus();
    await editor.paste(`if (x) {
        y <- "
        z"
    }`);

    // the second line of the string is the string's content, and is kept
    await expect.poll(() => editor.getValue()).toBe(`f <- function() {
    if (x) {
\ty <- "
        z"
    }
}
`);
  });

  test('a snippet is indented with tabs then spaces', async ({ rstudioPage: page }) => {
    const content = `f <- function() {
    fun
}
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_snippet.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('fun\n');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // the body of the snippet is two levels in: eight columns, a tab
    await editor.gotoLine(2, 7);
    await editor.focus();
    await executeCommand(page, 'insertSnippet');
    await expect.poll(() => editor.getValue()).toBe(`f <- function() {
    name <- function(variables) {
\t
    }
}
`);
  });

  test('a Makefile still indents with one tab per level', async ({ rstudioPage: page }) => {
    const content = `all:
\techo hello

`;

    await writeAndOpenFile(page, sandbox.dir, 'Makefile', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('echo hello');

    // a recipe line has to start with a tab, so one level is one tab here
    await expect.poll(() => editor.getTabString()).toBe('\t');

    await editor.gotoLine(3, 0);
    await editor.focus();
    await page.keyboard.press('Tab');
    await expect.poll(() => editor.getLine(2)).toBe('\t');
  });
});

test.describe('Mixed indentation detection', () => {
  const sandbox = useSuiteSandbox();
  const file = 'mixed_detect.R';

  test.beforeAll(async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();

    await setPref(page, 'auto_detect_indentation', true);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await clearPref(page, 'auto_detect_indentation');
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [file]);
  });

  test('a document indented with tabs then spaces is edited that way', async ({ rstudioPage: page }) => {
    const block = `    if (x) {
\twhile (y) {
\t    z
\t}
    }
`;
    const content = `f <- function() {
${block.repeat(5)}}
`;

    await writeAndOpenFile(page, sandbox.dir, file, content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('while (y)');

    // the preferences say two spaces; the document says four columns and tabs
    await expect.poll(() => editor.getTabString()).toBe('    ');
    expect(await editor.getTabSize()).toBe(8);

    // Enter after the first '\twhile (y) {' (line 3): three levels are twelve columns
    await editor.gotoLine(3, 12);
    await editor.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.getLine(3)).toBe('\t    ');
  });
});
