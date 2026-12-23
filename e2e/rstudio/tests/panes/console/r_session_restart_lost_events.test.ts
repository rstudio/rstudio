import type { Page, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { holdRpc } from '@utils/rpc';

// A session that restarts exits without waiting for the client to collect the
// events it has queued (in desktop mode it does not wait at all), so the last
// of them arrive only if an events poll happens to come in time. The client
// must finish the restart without them (#20097).

const GET_EVENTS = /\/events\/get_events(?:\?|$)/;

// The client's own value: Application.onSessionSerialization shows the
// "Backing up" progress this long after a suspend starts.
const BACKING_UP_SHOW_DELAY_MS = 2000;

// kSerializationActionSuspendSession
const SUSPEND_SESSION = 3;

/**
 * Keep the page's event polls from the session until the returned function is
 * called, so that whatever the session queues in between is lost.
 *
 * The block only stops new polls: the one in flight still delivers what the
 * session sends next. Have the session send something, then wait for `blocked`.
 */
async function blockEventPolls(
  page: Page,
): Promise<{ blocked: Promise<void>; release(): Promise<void> }> {
  let met!: () => void;
  const blocked = new Promise<void>((resolve) => {
    met = resolve;
  });

  const handler = async (route: Route): Promise<void> => {
    await route.abort();
    met();
  };
  await page.route(GET_EVENTS, handler);

  return { blocked, release: () => page.unroute(GET_EVENTS, handler) };
}

/**
 * Answer the page's next events poll with `events`, in the session's place.
 * Resolves to a promise that settles once the page has taken them, which its
 * following poll shows. The poll in flight has to return first, which it does
 * when the session next sends an event.
 */
async function answerNextEventPoll(page: Page, events: object[]): Promise<Promise<void>> {
  let taken!: () => void;
  const tookEvents = new Promise<void>((resolve) => {
    taken = resolve;
  });

  let answered = false;
  const handler = async (route: Route): Promise<void> => {
    if (answered) {
      taken();
      return route.fallback();
    }
    answered = true;

    // number the events on from the last one the page has seen, as the
    // session would
    const lastSeen = Number(route.request().postDataJSON()?.params?.[0] ?? -1);
    await route.fulfill({
      json: { result: events.map((event, i) => ({ id: lastSeen + 1 + i, ...event })) },
    });
  };
  await page.route(GET_EVENTS, handler);

  return tookEvents.then(() => page.unroute(GET_EVENTS, handler));
}

const isReady = (page: Page): Promise<boolean> =>
  page.evaluate(() => window.rstudio?.ready === true);

async function waitForNewSession(page: Page): Promise<void> {
  await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
  await waitForConsoleIdle(page);
}

test.describe.serial('R session restart without the old session\'s last events', { tag: ['@serial'] }, () => {
  test('a restart requested while R is busy finishes', async ({ rstudioPage: page }) => {
    // R can't serve a request while it waits on a child process. A session
    // answers a request that has waited on a busy main thread with a handle,
    // and sends the result later as an event -- which must not happen to the
    // request to restart, as that event would be among the ones lost here.
    const busy =
      'invisible(system2(file.path(R.home("bin"), "Rscript"), c("--vanilla", "-e", shQuote("Sys.sleep(3)"))))';
    const restarting = page.getByText('Restarting R...', { exact: true });

    const polls = await blockEventPolls(page);
    try {
      await executeInConsole(page, busy, { wait: false });
      await polls.blocked;

      await executeCommand(page, 'restartR');
      await expect(restarting).toBeVisible({ timeout: TIMEOUTS.consoleReady });
      await expect(restarting, 'the restart finishes once the new session answers')
        .toBeHidden({ timeout: TIMEOUTS.sessionRestart });
    } finally {
      await polls.release();
    }

    await waitForNewSession(page);
  });

  test('a restart ends the "backing up" progress its suspend started', async ({
    rstudioPage: page,
  }) => {
    const restarting = page.getByText('Restarting R...', { exact: true });
    const backingUp = page.getByText('Backing up R session...', { exact: true });

    // The restart finishes when the new session answers a ping. Holding the
    // pings keeps it unfinished while the page is told that a suspend has
    // started and never that it completed, which is what it has seen when the
    // old session's last event is lost and the new one has nothing to restore.
    await page.evaluate(() => {
      if (window.rstudio)
        window.rstudio.ready = false;
    });
    const pings = await holdRpc(page, 'ping');
    try {
      await executeCommand(page, 'restartR');

      // a session starts on its first request, which a ping would have been
      await expect(async () => {
        await executeCommand(page, 'refreshFiles');
        expect(await isReady(page)).toBe(true);
      }).toPass({ timeout: 60000 });
      await waitForConsoleIdle(page);

      const suspendStarted = await answerNextEventPoll(page, [
        { type: 'session_serialization', data: { type: SUSPEND_SESSION } },
      ]);

      // the console can't be used under the restart's progress, but a session
      // reports its memory use after any request
      await executeCommand(page, 'refreshFiles');
      await suspendStarted;
    } finally {
      await pings.release();
    }

    await expect(restarting).toBeHidden({ timeout: TIMEOUTS.sessionRestart });
    await expectHoldsFor(BACKING_UP_SHOW_DELAY_MS + 1000, async () => {
      expect(await backingUp.isVisible(),
        'no suspend is in progress once the session has restarted').toBe(false);
    });
  });
});
