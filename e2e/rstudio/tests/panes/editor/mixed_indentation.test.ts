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
  const prefs = [
    'use_spaces_for_tab',
    'num_spaces_for_tab',
    'tab_character_width',
    'auto_detect_indentation',
    'reindent_on_paste',
    'continue_comments_on_newline',
  ];
  const files = [
    'mixed_indent.R',
    'mixed_reindent.R',
    'mixed_paste.R',
    'mixed_paste_reindent.R',
    'mixed_heredoc.Rmd',
    'mixed_snippet.R',
    'mixed_shift_return.R',
    'mixed_languages.Rmd',
    'mixed_text.txt',
    'mixed_mindmap.mmd',
    'mixed_call.lua',
    'mixed_braces.R',
    'mixed_braces_string.R',
    'mixed_fence.Rmd',
    'mixed_fence_unindented.Rmd',
    '.gitignore',
    'Makefile',
    'GNUmakefile',
  ];

  test.beforeAll(async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();

    await setPref(page, 'use_spaces_for_tab', false);
    await setPref(page, 'num_spaces_for_tab', 4);
    await setPref(page, 'tab_character_width', 8);

    // detection would replace these settings in a file indented with spaces
    await setPref(page, 'auto_detect_indentation', false);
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

  test('a paste into indentation is reindented where it lands', async ({ rstudioPage: page }) => {
    // a line of eight spaces, a level too deep for the body of the function
    const content = `f <- function() {
        ${''}
}
`;

    await setPref(page, 'reindent_on_paste', true);
    await writeAndOpenFile(page, sandbox.dir, 'mixed_paste_reindent.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('function');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // the eight spaces become a tab under the pasted text, which must not
    // hide from the reindent that the paste began in indentation
    await editor.gotoLine(2, 8);
    await editor.focus();
    await editor.paste('x');
    await expect.poll(() => editor.getLine(1)).toBe('    x');
  });

  test('Reindent Lines leaves the text of a here-document alone', async ({ rstudioPage: page }) => {
    const content = `\`\`\`{sh}
        echo a
        cat <<EOF
        one

two
EOF
echo b
\`\`\`
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_heredoc.Rmd', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('cat <<EOF');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // from the command (line 3) through the one after its text: the command
    // is indented like the one above it, written as a tab, and the text and
    // the line that ends it stay what the shell is to read
    await editor.gotoLine(3, 0);
    await editor.focus();
    for (let i = 0; i < 5; i++)
      await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+End');
    await executeCommand(page, 'reindent');

    await expect.poll(() => editor.getValue()).toBe(content.replace('        cat', '\tcat'));

    // Tab on the command through the line that ends its text: the command
    // moves a level in, and the here-document stays where it is
    await editor.gotoLine(3, 0);
    for (let i = 0; i < 4; i++)
      await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Tab');

    await expect.poll(() => editor.getValue()).toBe(content.replace('        cat', '\t    cat'));
  });

  test('Tab in a here-document inserts a tab character', async ({ rstudioPage: page }) => {
    const content = `\`\`\`{sh}
cat <<-EOF
one
EOF
echo b
\`\`\`
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_heredoc.Rmd', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('cat <<-EOF');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // the shell strips tabs, and only tabs, from the text after '<<-' and
    // from the line that ends it; the command after it is indented as usual
    await editor.focus();
    for (const line of [3, 4, 5]) {
      await editor.gotoLine(line, 0);
      await page.keyboard.press('Tab');
    }

    await expect.poll(() => editor.getValue()).toBe(`\`\`\`{sh}
cat <<-EOF
\tone
\tEOF
    echo b
\`\`\`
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

  test('Shift+Return indents with tabs then spaces, except inside a string', async ({ rstudioPage: page }) => {
    const content = `f <- function() {
    if (x) {
\ty <- "a
        b
        c"
    }
}
`;

    // Shift+Return only has an indentation of its own to work out with this on
    await setPref(page, 'continue_comments_on_newline', true);
    await writeAndOpenFile(page, sandbox.dir, 'mixed_shift_return.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('if (x)');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // after '    if (x) {' (line 2): two levels, a tab
    await editor.gotoLine(2, 12);
    await editor.focus();
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => editor.getLine(2)).toBe('\t');

    // the new line and its indentation are one step to undo
    await editor.execCommand('undo');
    await expect.poll(() => editor.getValue()).toBe(content);

    // after '        b' (line 4), inside the string: the new line takes the
    // same eight spaces, and they are the string's content
    await editor.gotoLine(4, 9);
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => editor.getValue()).toBe(`f <- function() {
    if (x) {
\ty <- "a
        b
        ${''}
        c"
    }
}
`);
  });

  test('YAML, Python and fenced examples keep the spaces they are indented with', async ({ rstudioPage: page }) => {
    const content = `---
output:
    html_document:
        toc: true
---

\`\`\`{python}
def f(x):
    if x:
        y = 1
\`\`\`

\`\`\`{r}
f <- function() {
    if (x) {
        y
    }
}
\`\`\`

\`\`\`
        example
\`\`\`
`;

    await setPref(page, 'reindent_on_paste', false);
    await writeAndOpenFile(page, sandbox.dir, 'mixed_languages.Rmd', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('html_document');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // a fenced block, after '        example' (line 22): it is quoted text
    await editor.gotoLine(22, 15);
    await editor.focus();
    await editor.paste('\n        more');
    await expect.poll(() => editor.getLine(22)).toBe('        more');

    // R, after '    if (x) {' (line 15): two levels are a tab, as elsewhere
    await editor.gotoLine(15, 12);
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.getLine(15)).toBe('\t');

    // Python, after '        y = 1' (line 10): a tab under spaces is a TabError
    await editor.gotoLine(10, 13);
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.getLine(10)).toBe('        ');
    await page.keyboard.press('Tab');
    await expect.poll(() => editor.getLine(10)).toBe('            ');
    await page.keyboard.press('Backspace');
    await expect.poll(() => editor.getLine(10)).toBe('        ');

    // YAML, after '        toc: true' (line 4): a tab is not valid indentation,
    // on the line that opens a block scalar either
    await editor.gotoLine(4, 17);
    await editor.paste('\n        description: |\n            text');
    await expect.poll(() => editor.getLine(4)).toBe('        description: |');
    expect(await editor.getLine(5)).toBe('            text');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect.poll(() => editor.getLine(6)).toMatch(/^ +$/);
  });

  // in a fixed-width record columns are counted in characters, and leading
  // spaces are part of a pattern in a .gitignore
  for (const textFile of ['mixed_text.txt', '.gitignore']) {
    test(`${textFile} keeps the spaces it is given`, async ({ rstudioPage: page }) => {
      const content = `record

`;

      await setPref(page, 'reindent_on_paste', false);
      await writeAndOpenFile(page, sandbox.dir, textFile, content);

      const editor = new AceEditor(page, '');
      await expect.poll(() => editor.getValue()).toContain('record');
      await expect.poll(() => editor.getTabString()).toBe('    ');

      await editor.gotoLine(2, 0);
      await editor.focus();
      await editor.paste('        fixed  width');
      await expect.poll(() => editor.getLine(1)).toBe('        fixed  width');

      await editor.gotoLine(3, 0);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect.poll(() => editor.getLine(2)).toBe('        ');
    });
  }

  test('a Mermaid mindmap keeps the spaces its levels are counted in', async ({ rstudioPage: page }) => {
    const content = `mindmap
    root
        child
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_mindmap.mmd', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('child');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // a tab is one character, so a node behind one would read as shallower
    // than its parent
    await editor.gotoLine(2, 8);
    await editor.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('sibling');
    await expect.poll(() => editor.getLine(2)).toBe('        sibling');

    await editor.gotoLine(4, 13);
    await page.keyboard.press('Enter');
    await page.keyboard.type('other');
    await expect.poll(() => editor.getLine(4)).toBe('        other');
  });

  test('Lua is indented with spaces, so that a closed call takes a level off', async ({ rstudioPage: page }) => {
    const content = `function f()
    print(
end
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_call.lua', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('print(');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    // two levels would be one tab, which the mode can't take a level off
    await editor.gotoLine(2, 10);
    await editor.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('x)');
    await expect.poll(() => editor.getLine(2)).toBe('        x)');

    await page.keyboard.press('Enter');
    await page.keyboard.type('y');
    await expect.poll(() => editor.getLine(3)).toBe('    y');
  });

  test('Enter between braces writes both new lines as tabs then spaces', async ({ rstudioPage: page }) => {
    // the line with the braces is itself indented with eight spaces
    const content = `f <- function() {
        if (x) {}
}
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_braces.R', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('if (x)');
    await expect.poll(() => editor.getTabString()).toBe('    ');

    await editor.gotoLine(2, 16);
    await editor.focus();
    await page.keyboard.press('Enter');

    await expect.poll(() => editor.getValue()).toBe(`f <- function() {
        if (x) {
\t    ${''}
\t}
}
`);

    // braces in a string are text, and so are the spaces in front of them
    const text = `x <- "a
        b {}"
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_braces_string.R', text);

    const stringEditor = new AceEditor(page, '');
    await expect.poll(() => stringEditor.getValue()).toContain('b {}');

    await stringEditor.gotoLine(2, 11);
    await stringEditor.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => stringEditor.getLine(3)).toBe('        }"');
  });

  test('Reindent Lines keeps the spaces in front of a chunk fence', async ({ rstudioPage: page }) => {
    // a chunk in a list item: its fences are found after four spaces, and
    // not after the tab that four columns are written as here
    const content = `- item

    \`\`\`{sh}
    echo a
    echo b
    \`\`\`

prose
`;

    await setPref(page, 'num_spaces_for_tab', 2);
    await setPref(page, 'tab_character_width', 4);

    try {
      await writeAndOpenFile(page, sandbox.dir, 'mixed_fence.Rmd', content);

      const editor = new AceEditor(page, '');
      await expect.poll(() => editor.getValue()).toContain('echo b');
      await expect.poll(() => editor.getTabString()).toBe('  ');

      // the second command (line 5) and the fence under it
      await editor.gotoLine(5, 0);
      await editor.focus();
      await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Shift+End');
      await executeCommand(page, 'reindent');

      await expect.poll(() => editor.getValue()).toBe(content.replace('    echo b', '\techo b'));

      // A fence at the margin is indented like the command above it, as it
      // is without mixed indentation. In spaces it still ends the chunk.
      const unindented = `\`\`\`{sh}
    echo a
    echo b
\`\`\`

prose
`;

      await writeAndOpenFile(page, sandbox.dir, 'mixed_fence_unindented.Rmd', unindented);

      const other = new AceEditor(page, '');
      await expect.poll(() => other.getValue()).toContain('prose');

      await other.gotoLine(3, 0);
      await other.focus();
      await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Shift+End');
      await executeCommand(page, 'reindent');

      await expect.poll(() => other.getLine(2)).toBe('\techo b');
      await expect.poll(() => other.getLine(3)).toBe('    \`\`\`');
    } finally {
      await setPref(page, 'num_spaces_for_tab', 4);
      await setPref(page, 'tab_character_width', 8);
    }
  });

  // 'Makefile' is one of the names RStudio forces tabs for; 'GNUmakefile' only
  // has the editor mode to say that its recipe lines start with a tab
  for (const makefile of ['Makefile', 'GNUmakefile']) {
    test(`a ${makefile} still indents with one tab per level`, async ({ rstudioPage: page }) => {
      const content = `all:
\techo hello

`;

      await writeAndOpenFile(page, sandbox.dir, makefile, content);

      const editor = new AceEditor(page, '');
      await expect.poll(() => editor.getValue()).toContain('echo hello');
      await expect.poll(() => editor.getTabString()).toBe('\t');

      await editor.gotoLine(3, 0);
      await editor.focus();
      await page.keyboard.press('Tab');
      await expect.poll(() => editor.getLine(2)).toBe('\t');
    });
  }
});

test.describe('Mixed indentation detection', () => {
  const sandbox = useSuiteSandbox();
  const file = 'mixed_detect.R';

  test.beforeAll(async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();

    // what detection is to override, or to leave in effect
    await setPref(page, 'use_spaces_for_tab', true);
    await setPref(page, 'num_spaces_for_tab', 2);
    await setPref(page, 'tab_character_width', 0);
    await setPref(page, 'auto_detect_indentation', true);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    for (const pref of ['use_spaces_for_tab', 'num_spaces_for_tab', 'tab_character_width', 'auto_detect_indentation'])
      await clearPref(page, pref);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [file, 'mixed_detect.py']);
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

  test('tabs among spaces in a Python file are not taken for indentation', async ({ rstudioPage: page }) => {
    // lines at four spaces with a tab under them, as an R file would have
    const content = `def f(x):
    y = [
\t1,
    ]
    z = [
\t2,
    ]
    return y
def g(x):
\treturn [
\t\t1,
\t]
\tpass
`;

    await writeAndOpenFile(page, sandbox.dir, 'mixed_detect.py', content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('def g(x)');

    // an edit, so that what opening the file does to its settings is done
    await editor.gotoLine(14, 0);
    await editor.focus();
    await page.keyboard.type('#');
    await expect.poll(() => editor.getValue()).toBe(`${content}#`);

    // the preferences, two spaces, are still in effect
    expect(await editor.getTabString()).toBe('  ');
    expect(await editor.getTabSize()).toBe(2);
  });
});
