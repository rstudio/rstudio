import type { Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { ENV_PANEL } from '@pages/environment_pane.page';
import { executeCommand, numModalsShowing } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

// A session answers a request that has waited on a busy main thread with a
// handle, and sends the result later, as an event. A session that restarts
// takes the results it had not sent with it: the page must fail the requests
// still waiting for them, or neither of their callbacks ever runs (#20103).

const PING = /\/rpc\/ping(?:\?|$)/;
const GET_ENVIRONMENT_STATE = /\/rpc\/get_environment_state(?:\?|$)/;

/** The id of the session process, as the session gives it in a ping's reply. */
async function sessionProcess(page: Page): Promise<string> {
  const reply = page.waitForResponse(PING, { timeout: TIMEOUTS.consoleReady });
  await page.evaluate(() => window.rstudio?.session.ping());
  const body = (await (await reply).json()) as { sessionProcess?: unknown };

  expect(typeof body.sessionProcess, 'a ping\'s reply names the session process').toBe('string');
  return body.sessionProcess as string;
}

/**
 * Answer the page's next get_environment_state request as a session whose
 * main thread is busy does: with a handle, and the name of the process that
 * is to send the result. Nothing ever sends one for `handle`. The returned
 * function tells whether the request has been answered.
 */
async function orphanNextEnvironmentRefresh(
  page: Page,
  process: string,
  handle: string,
): Promise<() => boolean> {
  let answered = false;
  await page.route(
    GET_ENVIRONMENT_STATE,
    async (route) => {
      await route.fulfill({ json: { asyncHandle: handle, sessionProcess: process, ep: 'false' } });
      answered = true;
    },
    { times: 1 },
  );
  return () => answered;
}

async function restartR(page: Page): Promise<void> {
  const restarting = page.getByText('Restarting R...', { exact: true });

  await page.evaluate(() => {
    if (window.rstudio)
      window.rstudio.ready = false;
  });
  await executeCommand(page, 'restartR');

  await expect
    .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: 60000 })
    .toBe(true);
  await expect(restarting).toBeHidden({ timeout: TIMEOUTS.sessionRestart });
  await waitForConsoleIdle(page);
}

test.describe.serial('R session restart with async requests outstanding', { tag: ['@serial'] }, () => {
  test('the Environment pane refreshes after a restart took the result of its last refresh', async ({
    rstudioPage: page,
  }) => {
    const oldProcess = await sessionProcess(page);

    // the pane sends no refresh while it waits for the result of one, so
    // ask until the request goes out
    const answered = await orphanNextEnvironmentRefresh(page, oldProcess, 'e2e-result-never-sent');
    await expect(async () => {
      await executeCommand(page, 'refreshEnvironment');
      expect(answered()).toBe(true);
    }).toPass({ timeout: TIMEOUTS.consoleReady });

    await restartR(page);
    expect(await sessionProcess(page), 'a restarted session is a new process').not.toBe(oldProcess);

    await executeInConsole(page, 'e2e_async_requests_20103 <- 1');
    await expect(page.locator(ENV_PANEL)).toContainText('e2e_async_requests_20103');

    // the refresh failed as one cut off by the restart does, which the pane
    // does not report
    expect(await numModalsShowing(page)).toBe(0);
  });
});
