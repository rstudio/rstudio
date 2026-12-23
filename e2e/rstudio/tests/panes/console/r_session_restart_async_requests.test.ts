import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { ENV_PANEL } from '@pages/environment_pane.page';
import { executeCommand, numModalsShowing } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { withDeadline } from '@utils/deadline';
import { expectHoldsFor } from '@utils/expect-holds';
import { waitForRpcResponse } from '@utils/rpc';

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

/**
 * Answers a refresh as a session whose main thread is busy does: with a
 * handle, and the name of the process that is to send the result. Nothing
 * ever sends one for `handle`.
 */
type AnswerRefresh = (process: string, handle: string) => Promise<void>;

/** Have the Environment pane send a refresh, and keep it from the session. */
async function sendEnvironmentRefresh(page: Page): Promise<AnswerRefresh> {
  let held: Route | undefined;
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

  return (process, handle) =>
    route.fulfill({ json: { asyncHandle: handle, sessionProcess: process, ep: 'false' } });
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
    const answer = await sendEnvironmentRefresh(page);
    await answer(oldProcess, 'e2e-result-never-sent');

    // the pane took the handle, and is waiting for the result: were the
    // answer above seen as a failed request, this refresh would go out
    let sent = 0;
    const onRequest = (request: Request): void => {
      if (GET_ENVIRONMENT_STATE.test(request.url()))
        sent++;
    };
    page.on('request', onRequest);
    try {
      await executeCommand(page, 'refreshEnvironment');
      await expectHoldsFor(1000, async () => {
        expect(sent, 'the pane sends no refresh while it waits on one').toBe(0);
      });
    } finally {
      page.off('request', onRequest);
    }

    // the restart itself frees the pane to refresh. Wait for the result, or
    // it could replace that of the refresh below
    await Promise.all([
      waitForRpcResponse(page, 'get_environment_state', { timeout: 60000 }),
      restartR(page),
    ]);
    await expectEnvironmentToShowNew(page, 'e2e_result_never_sent_20103');

    // only now: a ping of our own before this would have the page give up on
    // the old process, where the restart's has to
    expect(await sessionProcess(page), 'a restarted session is a new process').not.toBe(oldProcess);
  });

  test('a handle of the old session that arrives after the restart is not waited on', async ({
    rstudioPage: page,
  }) => {
    const oldProcess = await sessionProcess(page);
    const answer = await sendEnvironmentRefresh(page);
    await restartR(page);

    // an answer can be overtaken on its way to the page by those of the
    // session that replaced its sender. The request it answers was sent
    // before the restart, so it does not show which process is running: the
    // page has to ask
    await Promise.all([
      page.waitForResponse(PING, { timeout: TIMEOUTS.consoleReady }),
      answer(oldProcess, 'e2e-handle-arrived-late'),
    ]);

    // the pane is no longer waiting on the old session: it can refresh.
    // Wait for the result, or it could replace that of the refresh below
    await expect(async () => {
      await Promise.all([
        waitForRpcResponse(page, 'get_environment_state', { timeout: 2000 }),
        executeCommand(page, 'refreshEnvironment'),
      ]);
    }).toPass({ timeout: TIMEOUTS.consoleReady });
    await expectEnvironmentToShowNew(page, 'e2e_handle_arrived_late_20103');
  });
});
