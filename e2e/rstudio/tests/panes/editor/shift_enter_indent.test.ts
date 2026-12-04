import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { clearPref, setPref } from '@utils/commands';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';

// With "Continue comments on new lines" enabled, Shift+Return inserts a new
// line without continuing a comment, and RStudio works out its indentation
// itself. It used to ask for the indentation that follows some other line: the
// one whose number is the tab width.
test.describe('Shift+Return with comment continuation enabled', () => {
  const sandbox = useSuiteSandbox();
  const file = 'shift_enter_indent.R';

  test.beforeAll(async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();

    await setPref(page, 'continue_comments_on_newline', true);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await clearPref(page, 'continue_comments_on_newline');
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [file]);
  });

  test('the new line is indented for the line the cursor is on', async ({ rstudioPage: page }) => {
    // with a tab width of 2 that other line is the third, two levels deep,
    // while the cursor is on a comment that isn't indented at all
    const content = `f <- function() {
  if (x) {
    y <- 1
  }
}
# a comment
`;

    await writeAndOpenFile(page, sandbox.dir, file, content);

    const editor = new AceEditor(page, '');
    await expect.poll(() => editor.getValue()).toContain('# a comment');
    await expect.poll(() => editor.getTabString()).toBe('  ');

    await editor.gotoLine(6, 11);
    await editor.focus();
    await page.keyboard.press('Shift+Enter');

    await expect.poll(() => editor.getCursorPosition()).toMatchObject({ row: 6 });
    expect(await editor.getLine(5)).toBe('# a comment');
    expect(await editor.getLine(6)).toBe('');
  });
});
