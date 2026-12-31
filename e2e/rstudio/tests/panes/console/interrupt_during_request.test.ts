// The session answers requests from inside R's event polling while R code runs.
// When a request's handler was running R code of its own, it used up an
// interrupt meant for the running code, which carried on: the console stayed
// busy, and "Terminate R" was offered ten seconds later
// (https://github.com/rstudio/rstudio/issues/20156).
import { test, expect } from '@fixtures/rstudio.fixture';
import {
  CONSOLE_OUTPUT,
  clearConsole,
  ensureConsoleIdle,
  executeInConsole,
  getConsolePromptCount,
  typeInConsole,
  waitForConsoleBusy,
  waitForConsoleCommandComplete,
} from '@pages/console_pane.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { heredoc } from '@utils/heredoc';

test.describe('Interrupting R while it answers a request', { tag: ['@parallel_safe'] }, () => {
  test.beforeEach(async ({ rstudioPage: page }) => {
    await clearConsole(page);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await ensureConsoleIdle(page);
    await executeInConsole(page, 'rm(list = intersect(c(".DollarNames.slow_names", "slow"), ls(all.names = TRUE)))');
  });

  test('the console command stops, and the next one runs', async ({ rstudioPage: page }) => {
    // Completing `slow$` has the session run this method, far longer than the
    // test waits. The session interrupts R twice for one request, with a flag and
    // a signal, and the signal can come late: go on for a moment to get both.
    await executeInConsole(page, heredoc`
      .DollarNames.slow_names <- function(x, pattern = "") {
        cat("listing", "names\n")
        for (seconds in c(120, 1))
          tryCatch(Sys.sleep(seconds), interrupt = identity)
        "a"
      }
      slow <- structure(list(), class = "slow_names")
    `);

    const prompts = await getConsolePromptCount(page);
    await executeInConsole(page, 'repeat Sys.sleep(0.05)', { wait: false });
    await waitForConsoleBusy(page, TIMEOUTS.consoleReady);

    await typeInConsole(page, 'slow$');
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText('listing names', { timeout: 20000 });

    await executeCommand(page, 'interruptR');
    await waitForConsoleCommandComplete(page, prompts, 9000);

    // one interrupt stops one command: none is left over for the next
    await executeInConsole(page, 'for (i in 1:20) Sys.sleep(0.02); cat("next", "ran\\n")');
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText('next ran');
  });
});
