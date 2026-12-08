import type { Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { TIMEOUTS } from '@utils/constants';
import { executeCommand, isCommandEnabled } from '@utils/commands';
import { closeAndDeleteSandboxFiles, writeAndOpenFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { rPathLiteral } from '@utils/r';
import { useSuiteSandbox } from '@utils/sandbox';
import { captureResult, killAllTerminals, retryTerminalInput } from '@utils/terminal';

// Editing and running CMake code. The editor's CMake mode
// (acesupport/acemode/cmake*.js) highlights it, indents and outdents blocks
// as they are typed, and comments lines; a script (*.cmake) is run with
// 'cmake -P' in the Terminal by the Source button, while the listfile of a
// project (CMakeLists.txt) can only be edited. The mode's
// highlighting, indentation and folding rules are covered one by one in
// src/gwt/test/cmake_mode_test.html.

const FILES = ['editing.cmake', 'running.cmake', 'running.out', 'CMakeLists.txt'];

// CMake's variable references, which a template would take for its own
const N = '${n}';
const DIR = '${CMAKE_CURRENT_LIST_DIR}';

// the id of the editor mode of the active document
async function activeModeId(page: Page): Promise<string> {
  return page.evaluate(() => window.rstudio!.documents.activeEditor()!.session.$mode?.$id ?? '');
}

test.describe.serial('CMake editor', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await killAllTerminals(page).catch(() => {});
    await executeCommand(page, 'activateConsole').catch(() => {});
    await closeAndDeleteSandboxFiles(page, sandbox.dir, FILES);
  });

  test('typing and commenting CMake code', async ({ rstudioPage: page }) => {
    const script = heredoc`
      # counts the elements of a list
      set(xs a b c)
      list(LENGTH xs n)
      message(STATUS "n = ${N}")
    `;
    await writeAndOpenFile(page, sandbox.dir, 'editing.cmake', script + '\n');

    const editor = new AceEditor(page, '');
    expect(await activeModeId(page)).toBe('mode/cmake');
    expect(await editor.getTokenAt(0, 1)).toMatchObject({ type: 'comment' });
    expect(await editor.getTokenAt(1, 1)).toMatchObject({ type: 'support.function', value: 'set' });

    // type a block at the end of the file, relying on auto-indent and
    // outdent, and on the brackets and quotes paired as they are typed
    await page.evaluate(() => {
      const editor = window.rstudio!.documents.activeEditor()!;
      editor.navigateFileEnd();
      editor.focus();
    });
    const lines = ['if(n GREATER 2)', 'message(STATUS "many")', 'else()', 'message(STATUS "few")', 'endif()'];
    for (const line of lines) {
      await page.keyboard.type(line);
      await page.keyboard.press('Enter');
    }
    const typed = (await editor.getValue()).split('\n').slice(-6).join('\n');
    expect(typed).toBe('if(n GREATER 2)\n  message(STATUS "many")\nelse()\n  message(STATUS "few")\nendif()\n');
    expect(await editor.getTokenAt(4, 1)).toMatchObject({ type: 'keyword', value: 'if' });

    // comment / uncomment
    await editor.gotoLine(2);
    await editor.focus();
    await executeCommand(page, 'commentUncomment');
    expect(await editor.getLine(1)).toMatch(/^#\s*set\(xs a b c\)/);
  });

  test('running a CMake script', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    const hasCMake = await consoleActions.evalRLogical('nzchar(Sys.which("cmake"))');
    test.skip(hasCMake !== true, 'the session finds no cmake');

    // The Terminal can't be read reliably, so the script leaves a file
    // behind, with a result that only running it gives.
    const script = heredoc`
      set(xs a b c)
      list(LENGTH xs n)
      file(WRITE "${DIR}/running.out" "n = ${N}")
      message(STATUS "n = ${N}")
    `;
    await writeAndOpenFile(page, sandbox.dir, 'running.cmake', script + '\n');
    await consoleActions.clearConsole();

    // a script is run as a whole: its lines can't be run one by one
    expect(await isCommandEnabled(page, 'sourceActiveDocument')).toBe(true);
    expect(await isCommandEnabled(page, 'executeCode')).toBe(false);

    // (running it twice, should the Terminal lose input as it starts, is
    // harmless)
    const out = rPathLiteral(`${sandbox.dir}/running.out`);
    await retryTerminalInput(
      page,
      () => executeCommand(page, 'sourceActiveDocument'),
      () =>
        expect
          .poll(
            () => captureResult(page, `if (file.exists(${out})) readLines(${out}, warn = FALSE) else "pending"`),
            { timeout: TIMEOUTS.consoleReady },
          )
          .toBe('n = 3'),
    );

    // in a terminal, not by system() in the R console
    expect(await captureResult(page, 'length(rstudioapi::terminalList())')).toBe('1');
    await expect(consoleActions.consolePane.consoleOutput).not.toContainText('system(');
  });

  test('a listfile is CMake code that cannot be run', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, 'CMakeLists.txt', 'project(demo)\n');

    const editor = new AceEditor(page, '');
    expect(await activeModeId(page)).toBe('mode/cmake');
    expect(await editor.getTokenAt(0, 1)).toMatchObject({ type: 'support.function', value: 'project' });
    expect(await isCommandEnabled(page, 'sourceActiveDocument')).toBe(false);
  });
});
