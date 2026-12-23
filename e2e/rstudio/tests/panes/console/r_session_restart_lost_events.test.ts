import type { Locator, Page, Response, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole, waitForConsoleIdle } from '@pages/console_pane.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { holdRpc } from '@utils/rpc';

// A desktop session that restarts exits without waiting for the client to
// collect the events it has queued, and a server session waits only a few
// seconds, so the last of them arrive only if an events poll comes in time. The
// client must finish the restart without them (#20097).

const GET_EVENTS = /\/events\/get_events(?:\?|$)/;
const SUSPEND_FOR_RESTART = /\/rpc\/suspend_for_restart(?:\?|$)/;

// session-async-rpc-timeout-ms: how long a request waits on a busy main
// thread before the session answers it with a handle.
const ASYNC_RPC_WAIT_MS = 200;

// The client's own value: Application.onSessionSerialization shows the
// progress of a suspend or a resume this long after it starts.
const SERIALIZATION_SHOW_DELAY_MS = 2000;

// kSerializationAction*
const SUSPEND_SESSION = 3;
const RESUME_SESSION = 4;
const COMPLETED = 5;

const serialization = (type: number): object => ({ type: 'session_serialization', data: { type } });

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
 * `taken` settles once the page has taken them, which its following poll
 * shows. The poll in flight has to return first, which it does when the
 * session next sends an event.
 */
async function answerNextEventPoll(page: Page, events: object[]): Promise<{ taken: Promise<void> }> {
  let took!: () => void;
  const tookEvents = new Promise<void>((resolve) => {
    took = resolve;
  });

  let answered = false;
  const handler = async (route: Route): Promise<void> => {
    if (answered) {
      took();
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

  return { taken: tookEvents.then(() => page.unroute(GET_EVENTS, handler)) };
}

/**
 * Send the session a request. Console input can't be used for this under a
 * restart's progress. Clearing the console sends a request whose failure the
 * page only logs, where most commands answer one with an error dialog -- and
 * a request sent while the session restarts can fail.
 */
const pokeSession = (page: Page): Promise<void> => executeCommand(page, 'consoleClear');

/**
 * Have the page take `events` as if the session had sent them. A session
 * reports its memory use after any request, which returns the poll in flight.
 */
async function sendEvents(page: Page, events: object[]): Promise<void> {
  const answer = await answerNextEventPoll(page, events);
  await pokeSession(page);
  await answer.taken;
}

const isReady = (page: Page): Promise<boolean> =>
  page.evaluate(() => window.rstudio?.ready === true);

async function waitForNewSession(page: Page): Promise<void> {
  await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
  await waitForConsoleIdle(page);
}

/**
 * Restart R, with `progress` -- which `event` starts -- on screen before the
 * restart finishes: it finishes when the new session answers a ping, so the
 * pings are held until `progress` shows.
 */
async function restartUnderProgress(page: Page, event: object, progress: Locator): Promise<void> {
  const restarting = page.getByText('Restarting R...', { exact: true });

  await page.evaluate(() => {
    if (window.rstudio)
      window.rstudio.ready = false;
  });

  const pings = await holdRpc(page, 'ping');
  try {
    await executeCommand(page, 'restartR');

    // a session starts on its first request, which a ping would have been
    await expect(async () => {
      await pokeSession(page);
      expect(await isReady(page)).toBe(true);
    }).toPass({ timeout: 60000 });
    await waitForConsoleIdle(page);

    await sendEvents(page, [event]);
    await expect(progress).toBeVisible({ timeout: SERIALIZATION_SHOW_DELAY_MS + 5000 });

    // the restart also finishes, unanswered, when its pings have gone a
    // minute without an answer
    await expect(restarting, 'the restart has not finished yet').toBeVisible();
  } finally {
    await pings.release();
  }

  await expect(restarting).toBeHidden({ timeout: TIMEOUTS.sessionRestart });
}

test.describe.serial('R session restart without the old session\'s last events', { tag: ['@serial'] }, () => {
  // @desktop_only: a server session answers this request with a handle too, and
  // waits for the client to collect the result. Event polls blocked for longer
  // than it waits lose that result.
  test('a restart requested while R is busy finishes', { tag: ['@desktop_only'] }, async ({
    rstudioPage: page,
  }) => {
    // A session answers a request that has waited on a busy main thread with a
    // handle, and sends the result later as an event -- which a desktop session
    // must not do to the request to restart, as that event would be among the
    // ones lost here.
    //
    // R serves requests wherever it checks for an interrupt, so interrupts are
    // suspended to keep it from serving this one. Waiting on a child process
    // is not enough: on Windows, R serves requests while it waits.
    const busy = 'suspendInterrupts(local({ end <- Sys.time() + 8; while (Sys.time() < end) {} }))';
    const restarting = page.getByText('Restarting R...', { exact: true });

    let answered = false;
    const onResponse = (response: Response): void => {
      if (SUSPEND_FOR_RESTART.test(response.url()))
        answered = true;
    };
    page.on('response', onResponse);

    const polls = await blockEventPolls(page);
    try {
      await executeInConsole(page, busy, { wait: false });
      await polls.blocked;

      const requested = page.waitForRequest(SUSPEND_FOR_RESTART, { timeout: TIMEOUTS.consoleReady });
      await executeCommand(page, 'restartR');
      await requested;

      await expectHoldsFor(ASYNC_RPC_WAIT_MS * 5, async () => {
        expect(answered, 'the request to restart waits for R, which is still busy').toBe(false);
      });

      await expect(restarting).toBeVisible({ timeout: TIMEOUTS.consoleReady });
      await expect(restarting, 'the restart finishes once the new session answers')
        .toBeHidden({ timeout: TIMEOUTS.sessionRestart });
    } finally {
      page.off('response', onResponse);
      await polls.release();
    }

    await waitForNewSession(page);
  });

  test('a restart ends the "backing up" progress its suspend started', async ({
    rstudioPage: page,
  }) => {
    const backingUp = page.getByText('Backing up R session...', { exact: true });

    // what the page has seen when the old session's last event is lost, and
    // the new one has nothing to restore: a suspend that started, and never
    // completed
    await restartUnderProgress(page, serialization(SUSPEND_SESSION), backingUp);

    await expect(backingUp, 'no suspend is in progress once the session has restarted')
      .toBeHidden();
  });

  test('a restart leaves the progress of the new session\'s restore alone', async ({
    rstudioPage: page,
  }) => {
    const restoring = page.getByText('Restoring R session...', { exact: true });

    // a restart that finishes unanswered can do so while the new session is
    // still restoring
    await restartUnderProgress(page, serialization(RESUME_SESSION), restoring);
    await expectHoldsFor(1000, async () => {
      expect(await restoring.isVisible()).toBe(true);
    });

    await sendEvents(page, [serialization(COMPLETED)]);
    await expect(restoring).toBeHidden();
  });
});
