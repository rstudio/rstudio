// R can take a while to act on an interrupt, or never do so. Until it is back at
// its prompt, the client has to let the user interrupt it again, send that to the
// session, and offer to terminate R (https://github.com/rstudio/rstudio/issues/20156).
// For a notebook chunk, it took R to have stopped as soon as the interrupt was
// requested: the button was disabled, and "Terminate R" was never offered.
import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import {
  CONSOLE_SCROLLBACK,
  INTERRUPT_R_BTN,
  ensureConsoleIdle,
  executeInConsole,
} from '@pages/console_pane.page';
import { NO_BTN } from '@pages/modals.page';
import { documentCloseAllNoSave, executeCommand, isCommandEnabled } from '@utils/commands';
import { canWriteDir, openFile, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { rPathLiteral } from '@utils/r';
import { waitForRpcResponse } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';

const FENCE = '```';

// The client offers to terminate R ten seconds after the first interrupt.
const TERMINATE_TIMEOUT = 20000;

test.describe('Interrupts R has not acted on', { tag: ['@parallel_safe'] }, () => {
  const sandbox = useSuiteSandbox();
  let flag: string;
  let secondFlag: string;

  test.beforeEach(async ({ rstudioPage: page }) => {
    // the test tells R when to stop, with a file
    test.skip(!canWriteDir(sandbox.dir), 'the runner cannot write where the session reads (remote server)');
    flag = path.join(sandbox.dir, `stop-${Date.now()}.flag`);
    secondFlag = path.join(sandbox.dir, `stop-second-${Date.now()}.flag`);
    await new ConsolePaneActions(page).clearConsole();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    for (const file of [flag, secondFlag].filter(Boolean))
      fs.writeFileSync(file, '');
    await ensureConsoleIdle(page);
  });

  /** R code that goes on, whatever interrupts it gets, until the flag is there. */
  const ignoreInterrupts = (): string =>
    `suspendInterrupts({ cat("now", "running\\n"); while (!file.exists(${rPathLiteral(flag)})) ` +
    'tryCatch(allowInterrupts(Sys.sleep(0.05)), interrupt = identity) })';

  async function expectRunning(page: Page): Promise<void> {
    await expect(page.locator(CONSOLE_SCROLLBACK)).toContainText('now running', { timeout: 20000 });
    await expect(page.locator(INTERRUPT_R_BTN)).toBeVisible({ timeout: 20000 });
  }

  async function runInConsole(page: Page): Promise<void> {
    await executeInConsole(page, ignoreInterrupts(), { wait: false });
    await expectRunning(page);
  }

  async function runInChunk(page: Page): Promise<void> {
    const file = await seedSandboxFile(page, sandbox.dir, `interrupt_${Date.now()}.Rmd`, heredoc`
      ---
      title: Interrupt
      output: html_notebook
      ---

      ${FENCE}{r slow}
      ${ignoreInterrupts()}
      ${FENCE}

      ${FENCE}{r second}
      cat("second", "running\n"); while (!file.exists(${rPathLiteral(secondFlag)})) Sys.sleep(0.05)
      ${FENCE}
    `);
    await openFile(page, file);
    await executeChunk(page, 'slow');
    await expectRunning(page);
  }

  async function executeChunk(page: Page, label: string): Promise<void> {
    const source = new SourcePaneActions(page, new ConsolePaneActions(page));
    await source.navigateToChunkByLabel(label);
    await page.keyboard.press('ArrowDown');
    await executeCommand(page, 'executeCurrentChunk');
  }

  /** Click the Interrupt R button. The session answers whether R was busy. */
  async function interrupt(page: Page): Promise<void> {
    const answer = waitForRpcResponse(page, 'interrupt', { timeout: 5000 });
    await page.locator(INTERRUPT_R_BTN).click({ timeout: 5000 });
    expect((await answer).result).toBe(true);
  }

  async function expectStopped(page: Page, file = flag): Promise<void> {
    fs.writeFileSync(file, '');
    await expect(page.locator(INTERRUPT_R_BTN)).not.toBeVisible({ timeout: 20000 });
    await expect.poll(() => isCommandEnabled(page, 'interruptR')).toBe(false);
  }

  const terminateDialog = (page: Page) =>
    page.getByRole('alertdialog', { name: 'Terminate R', exact: true });

  for (const [where, run] of [['a console command', runInConsole], ['a notebook chunk', runInChunk]] as const) {
    test(`${where} can be interrupted again, and R terminated`, async ({ rstudioPage: page }) => {
      const terminate = terminateDialog(page);
      await run(page);

      await interrupt(page);
      await interrupt(page);
      await expect(terminate).toBeVisible({ timeout: TERMINATE_TIMEOUT });
      await terminate.locator(NO_BTN).click();
      await expect(terminate).not.toBeVisible();
      await expect(page.locator(INTERRUPT_R_BTN)).toBeEnabled();

      await expectStopped(page);
      await executeInConsole(page, 'cat("next", "ran\\n")');
      await expect(page.locator(CONSOLE_SCROLLBACK)).toContainText('next ran');
    });
  }

  test('terminating R is not offered for a chunk run before the last one stopped', async ({ rstudioPage: page }) => {
    await runInChunk(page);
    await interrupt(page);
    const interrupted = Date.now();

    // R goes from one chunk to the next, so it doesn't stop being busy
    await executeChunk(page, 'second');
    fs.writeFileSync(flag, '');
    await expect(page.locator(CONSOLE_SCROLLBACK)).toContainText('second running', { timeout: 9000 });

    // well past the time it would be offered at
    while (Date.now() - interrupted < 13000) {
      await expect(terminateDialog(page)).toHaveCount(0);
      await page.waitForTimeout(250);
    }
    await expect(page.locator(INTERRUPT_R_BTN)).toBeEnabled();
    await expectStopped(page, secondFlag);
  });

  test('R is not left busy when the notebook is closed as its chunk runs', async ({ rstudioPage: page }) => {
    await runInChunk(page);
    await documentCloseAllNoSave(page);
    await expect(page.locator(INTERRUPT_R_BTN)).toBeEnabled();
    await expectStopped(page);
  });
});
