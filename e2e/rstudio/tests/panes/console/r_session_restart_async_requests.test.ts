import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { ENV_PANEL } from '@pages/environment_pane.page';
import { executeCommand, numModalsShowing } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { withDeadline } from '@utils/deadline';
import { expectHoldsFor } from '@utils/expect-holds';

// A session answers a request that has waited on a busy main thread with a
// handle, and sends the result later, as an event. A session that restarts
// takes the results it had not sent with it: the page must fail the requests
// still waiting for them, or neither of their callbacks ever runs (#20103).

const PING = /\/rpc\/ping(?:\?|$)/;
const GET_ENVIRONMENT_STATE = /\/rpc\/get_environment_state(?:\?|$)/;

/** The id of the session process, as the session gives it in a ping's reply. */
async function sessionProcess(page: Page): Promise<string> {
  const [reply] = await Promise.all([
    page.waitForResponse(PING, { timeout: TIMEOUTS.consoleReady }),
    withDeadline(
      page.evaluate(() => {
        const session = window.rstudio?.session;
        if (!session)
          throw new Error('window.rstudio.session is not defined; launch RStudio with --automation-agent');
        return session.ping();
      }),
      TIMEOUTS.consoleReady,
      'ping RPC',
    ),
  ]);
  const body = (await reply.json()) as { sessionProcess?: unknown };

  expect(typeof body.sessionProcess, 'a ping\'s reply names the session process').toBe('string');
  return body.sessionProcess as string;
}

interface UnansweredRefresh {
  /**
   * Answer the refresh as a session whose main thread is busy does: with a
   * handle, and the name of the process that is to send the result. Nothing
   * ever sends one for `handle`.
   */
  answer(process: string, handle: string): Promise<void>;

  /** How many refreshes the pane has sent since this one. */
  sentSince(): number;
}

/** Have the Environment pane send a refresh, and keep it from the session. */
async function sendEnvironmentRefresh(page: Page): Promise<UnansweredRefresh> {
  let held: Route | undefined;
  const sent: Request[] = [];
  page.on('request', (request: Request) => {
    if (GET_ENVIRONMENT_STATE.test(request.url()))
      sent.push(request);
  });

  await page.route(
    GET_ENVIRONMENT_STATE,
    (route) => {
      held = route;
    },
    { times: 1 },
  );

  // the pane sends no refresh while it waits for the result of one, so ask
  // until the request goes out
  await expect(async () => {
    await executeCommand(page, 'refreshEnvironment');
    expect(held).toBeDefined();
  }).toPass({ timeout: TIMEOUTS.consoleReady });
  const route = held as Route;

  return {
    answer: (process, handle) =>
      route.fulfill({ json: { asyncHandle: handle, sessionProcess: process, ep: 'false' } }),
    sentSince: () => sent.filter((request) => request !== route.request()).length,
  };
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

/** The pane shows an object once it has refreshed after `name` was assigned. */
async function expectEnvironmentToShowNew(page: Page, name: string): Promise<void> {
  await executeInConsole(page, `${name} <- 1`);
  await expect(page.locator(ENV_PANEL)).toContainText(name);

  // a refresh that fails as one cut off by a restart does is not reported
  expect(await numModalsShowing(page)).toBe(0);
}

test.describe.serial('R session restart with async requests outstanding', { tag: ['@serial'] }, () => {
  test('the Environment pane refreshes after a restart took the result of its last refresh', async ({
    rstudioPage: page,
  }) => {
    const oldProcess = await sessionProcess(page);
    const refresh = await sendEnvironmentRefresh(page);
    await refresh.answer(oldProcess, 'e2e-result-never-sent');

    // the pane took the handle, and is waiting for the result: were the
    // answer above seen as a failed request, this refresh would go out
    await executeCommand(page, 'refreshEnvironment');
    await expectHoldsFor(1000, async () => {
      expect(refresh.sentSince(), 'the pane sends no refresh while it waits on one').toBe(0);
    });

    await restartR(page);
    await expectEnvironmentToShowNew(page, 'e2e_result_never_sent_20103');

    // only now: a ping of our own before this would have the page give up on
    // the old process, where the restart's has to
    expect(await sessionProcess(page), 'a restarted session is a new process').not.toBe(oldProcess);
  });

  test('a handle of the old session that arrives after the restart is not waited on', async ({
    rstudioPage: page,
  }) => {
    const oldProcess = await sessionProcess(page);
    const refresh = await sendEnvironmentRefresh(page);
    await restartR(page);

    // an answer can be overtaken on its way to the page by those of the
    // session that replaced its sender. This one is to a request sent before
    // any the new session has answered, so it does not make the old process
    // the running one again
    await refresh.answer(oldProcess, 'e2e-handle-arrived-late');
    await expectEnvironmentToShowNew(page, 'e2e_handle_arrived_late_20103');
  });
});
