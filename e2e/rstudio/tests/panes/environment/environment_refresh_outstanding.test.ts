import type { Page, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { ENV_PANEL } from '@pages/environment_pane.page';
import { executeCommand, numModalsShowing } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

// The Environment pane has one refresh outstanding at a time. One it is asked
// for meanwhile has to follow when that one is done, or the pane keeps what the
// outstanding one left it with: an old listing, or no new one at all (#20106).

const GET_ENVIRONMENT_STATE = /\/rpc\/get_environment_state(?:\?|$)/;

/** Have the Environment pane send a refresh, and keep it from the session. */
async function holdEnvironmentRefresh(page: Page): Promise<Route> {
  let held: Route | undefined;
  await page.route(
    GET_ENVIRONMENT_STATE,
    (route) => {
      held = route;
    },
    { times: 1 },
  );

  // nothing goes out while an earlier refresh is outstanding, so keep asking
  await expect(async () => {
    await executeCommand(page, 'refreshEnvironment');
    expect(held).toBeDefined();
  }).toPass({ timeout: TIMEOUTS.consoleReady });

  return held as Route;
}

/** The session's answer to a refresh, once it lists `name`. */
async function environmentStateListing(page: Page, name: string): Promise<string> {
  let body = '';
  await expect(async () => {
    const [response] = await Promise.all([
      page.waitForResponse(GET_ENVIRONMENT_STATE, { timeout: 5000 }),
      executeCommand(page, 'refreshEnvironment'),
    ]);
    body = await response.text();
    expect(body).toContain(name);
  }).toPass({ timeout: TIMEOUTS.consoleReady });

  return body;
}

async function restartWithCleanWorkspace(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (window.rstudio)
      window.rstudio.ready = false;
  });
  await executeInConsole(page, '.rs.api.restartSession(clean = TRUE)', { wait: false });

  await expect
    .poll(() => page.evaluate(() => window.rstudio?.ready === true), { timeout: 60000 })
    .toBe(true);
  await expect(page.getByText('Restarting R...', { exact: true })).toBeHidden({ timeout: TIMEOUTS.sessionRestart });
  await waitForConsoleIdle(page);
}

// The pane shows a spinner in place of its listing while a refresh is
// outstanding, so what it lists says nothing until the held one is let go. What
// the session has sent it by then is known from the console: the events of one
// command reach the page before the prompt of the next does.
test.describe.serial('Environment pane with a refresh outstanding', { tag: ['@serial'] }, () => {
  test.beforeEach(async ({ rstudioPage: page }) => {
    await executeCommand(page, 'activateEnvironment');
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await executeInConsole(page, 'rm(list = ls(pattern = "^e2e_20106_"))');
  });

  test('a refresh from before a restart that fails after it does not leave the old listing', async ({
    rstudioPage: page,
  }) => {
    const panel = page.locator(ENV_PANEL);
    await executeInConsole(page, 'e2e_20106_old <- 1');
    await expect(panel).toContainText('e2e_20106_old');

    const refresh = await holdEnvironmentRefresh(page);
    await restartWithCleanWorkspace(page);

    // the session does not send the first object of an empty workspace by
    // itself: it asks for a refresh, as it did once it had initialized
    await executeInConsole(page, 'e2e_20106_new <- 1');
    await executeInConsole(page, 'invisible()');
    await refresh.abort();

    await expect(panel).toContainText('e2e_20106_new');
    await expect(panel).not.toContainText('e2e_20106_old');
    expect(await numModalsShowing(page)).toBe(0);
  });

  test('a refresh answered with an old listing is followed by the one asked for meanwhile', async ({
    rstudioPage: page,
  }) => {
    const panel = page.locator(ENV_PANEL);
    await executeInConsole(page, 'e2e_20106_kept <- 1');
    await executeInConsole(page, 'e2e_20106_removed <- 2');
    const oldListing = await environmentStateListing(page, 'e2e_20106_removed');

    const refresh = await holdEnvironmentRefresh(page);
    await executeInConsole(page, 'rm(e2e_20106_removed)');
    await executeInConsole(page, 'invisible()');
    await executeCommand(page, 'refreshEnvironment');

    // Dev-mode Electron can turn a fulfilled response into a failed one, after
    // which the pane would be right even without another refresh: check for it.
    const followUp = page.waitForRequest(GET_ENVIRONMENT_STATE, { timeout: TIMEOUTS.consoleReady });
    await refresh.fulfill({ contentType: 'application/json', body: oldListing });
    await followUp;

    await expect(panel).toContainText('e2e_20106_kept');
    await expect(panel).not.toContainText('e2e_20106_removed');
  });
});
