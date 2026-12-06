// Ctrl+2 (Move Focus to Console) pressed in a shell script's editor focuses
// the Terminal, where that script's code runs. Other documents, and the
// command when it isn't run from its shortcut, still get the R console.

import type { Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { TIMEOUTS } from '@utils/constants';
import { CONSOLE_INPUT, CONSOLE_TAB } from '@pages/console_pane.page';
import { documentCloseAllNoSave, executeCommand } from '@utils/commands';
import { writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';
import { TERMINAL_TAB, XTERM_SELECTOR, killAllTerminals, openTerminal } from '@utils/terminal';

const SOURCE_PANE = '#rstudio_Source_pane';

async function focusIsIn(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    sel =>
      [...document.querySelectorAll(sel)].some(el => el.contains(document.activeElement)),
    selector,
  );
}

/** Open a document with the Console tab showing and focus in its editor. */
async function openWithEditorFocused(
  page: Page,
  sandboxDir: string,
  fileName: string,
  content: string,
): Promise<void> {
  await writeAndOpenFile(page, sandboxDir, fileName, content);

  // Start from the Console tab, so reaching the Terminal means switching tabs
  await page.locator(CONSOLE_TAB).click();
  await expect(page.locator(CONSOLE_TAB)).toHaveAttribute('aria-selected', 'true');

  await executeCommand(page, 'activateSource');
  await expect.poll(() => focusIsIn(page, SOURCE_PANE)).toBe(true);
}

const sandbox = useSuiteSandbox();

test.describe.serial('Terminal: Ctrl+2 from a shell script', () => {
  test.beforeEach(async ({ rstudioPage: page }) => {
    await documentCloseAllNoSave(page);
    // openTerminal expects the only xterm widget to be its own
    await killAllTerminals(page);
    await openTerminal(page);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await killAllTerminals(page).catch(() => {});
    await documentCloseAllNoSave(page).catch(() => {});
    await executeCommand(page, 'activateConsole').catch(() => {});
  });

  test('focuses the Terminal from a shell script', async ({ rstudioPage: page }) => {
    await openWithEditorFocused(page, sandbox.dir, 'focus_terminal.sh', 'echo hello\n');

    await page.keyboard.press('Control+2');

    await expect(page.locator(TERMINAL_TAB)).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() => focusIsIn(page, XTERM_SELECTOR), { timeout: TIMEOUTS.consoleReady })
      .toBe(true);
  });

  test('focuses the Console from an R script', async ({ rstudioPage: page }) => {
    await openWithEditorFocused(page, sandbox.dir, 'focus_console.R', 'x <- 1\n');

    await page.keyboard.press('Control+2');

    await expect.poll(() => focusIsIn(page, CONSOLE_INPUT)).toBe(true);
    await expect(page.locator(CONSOLE_TAB)).toHaveAttribute('aria-selected', 'true');
  });

  test('the command itself focuses the Console from a shell script', async ({
    rstudioPage: page,
  }) => {
    await openWithEditorFocused(page, sandbox.dir, 'focus_command.sh', 'echo hello\n');

    // Run from the shortcut first: the command remembers how it was last run
    await page.keyboard.press('Control+2');
    await expect
      .poll(() => focusIsIn(page, XTERM_SELECTOR), { timeout: TIMEOUTS.consoleReady })
      .toBe(true);

    await executeCommand(page, 'activateSource');
    await expect.poll(() => focusIsIn(page, SOURCE_PANE)).toBe(true);

    await executeCommand(page, 'activateConsole');

    await expect.poll(() => focusIsIn(page, CONSOLE_INPUT)).toBe(true);
    await expect(page.locator(CONSOLE_TAB)).toHaveAttribute('aria-selected', 'true');
  });
});
