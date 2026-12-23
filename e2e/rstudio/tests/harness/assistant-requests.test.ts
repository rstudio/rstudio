import { test, expect, type Page } from '@playwright/test';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import {
  AssistantRequestWatcher,
  SLOW_ASSISTANT_ANSWER_MS,
  slowAssistantReason,
  type AssistantRequestOutcome,
} from '@utils/assistant-requests';

/**
 * Harness self-test for utils/assistant-requests.ts. slowAssistantReason()
 * decides whether a suggestion wait that came up empty is skipped as a slow
 * service instead of failing, so it must not excuse a session that dropped
 * requests on its own; the watcher feeds it from the page's RPC and event
 * traffic, replayed here against routed fakes.
 */

const answered = (elapsedMs: number): AssistantRequestOutcome => ({ cancelled: false, elapsedMs });
const cancelled = (elapsedMs: number): AssistantRequestOutcome => ({ cancelled: true, elapsedMs });

test.describe('slowAssistantReason', () => {
  test('has no reason without both a cancelled and an answered request', () => {
    expect(slowAssistantReason([])).toBeNull();
    // A session that stopped relaying requests cancels every one of them.
    expect(slowAssistantReason([cancelled(10500), cancelled(10800)])).toBeNull();
    expect(slowAssistantReason([answered(9000), answered(9500)])).toBeNull();
  });

  test('has no reason when any answer came back fast', () => {
    expect(slowAssistantReason([answered(1200), answered(10300), cancelled(10500)])).toBeNull();
    expect(slowAssistantReason([answered(SLOW_ASSISTANT_ANSWER_MS - 1), cancelled(10500)])).toBeNull();
  });

  test('names the slow service when every answer was slow and a request was cancelled', () => {
    // Run 40398345386: two next-edit answers after 10.6s and 10.3s, and the
    // re-request cancelled at the session's cutoff.
    const reason = slowAssistantReason([answered(10600), answered(10300), cancelled(10500)]);
    expect(reason).toContain('answered 2 request(s), the fastest after 10.3s');
    expect(reason).toContain('left 1 unanswered');

    expect(slowAssistantReason([answered(SLOW_ASSISTANT_ANSWER_MS), cancelled(10500)])).not.toBeNull();
  });
});

test.describe('AssistantRequestWatcher', () => {
  const ORIGIN = 'http://rstudio.test';

  // Each RPC answers with a handle named after it, as an async RPC does.
  // Each get_events poll answers with the next batch of events queued here.
  let eventBatches: unknown[][];

  test.beforeEach(async ({ page }) => {
    eventBatches = [];
    await page.route(`${ORIGIN}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<div></div>' }));
    await page.route(`${ORIGIN}/rpc/*`, (route) => {
      const method = new URL(route.request().url()).pathname.split('/').pop();
      return route.fulfill({ json: { asyncHandle: `handle-${method}`, ep: 'false' } });
    });
    await page.route(`${ORIGIN}/events/get_events`, (route) =>
      route.fulfill({ json: { result: eventBatches.shift() ?? [] } }),
    );
    await page.goto(`${ORIGIN}/`);
  });

  const completion = (handle: string, result: unknown) => ({
    type: 'async_completion',
    data: { handle, response: { result, ep: 'false' } },
  });

  const post = (page: Page, path: string) =>
    page.evaluate(async (url) => {
      await fetch(url, { method: 'POST' });
    }, path);

  test('settles each assistant RPC with its async completion', async ({ page }) => {
    const watcher = new AssistantRequestWatcher(page);
    await post(page, '/rpc/assistant_next_edit_suggestions');
    await post(page, '/rpc/assistant_generate_completions');
    eventBatches.push([
      completion('handle-assistant_next_edit_suggestions', { cancelled: false }),
      completion('handle-assistant_generate_completions', { cancelled: true }),
    ]);
    await post(page, '/events/get_events');

    await expect.poll(() => watcher.outcomes().length).toBe(2);
    const outcomes = watcher.outcomes();
    expect(outcomes.map((o) => o.cancelled).sort()).toEqual([false, true]);
    for (const outcome of outcomes) {
      expect(outcome.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    watcher.stop();
  });

  test('ignores other RPCs, other events, and completions without a cancelled flag', async ({ page }) => {
    const watcher = new AssistantRequestWatcher(page);
    await post(page, '/rpc/chat_doc_focused');
    await post(page, '/rpc/assistant_status');
    await post(page, '/rpc/assistant_did_show_completion');
    await post(page, '/rpc/assistant_next_edit_suggestions');
    eventBatches.push([
      completion('handle-chat_doc_focused', { cancelled: true }),
      completion('handle-assistant_status', null),
      { type: 'console_output', data: { handle: 'handle-assistant_did_show_completion' } },
      completion('handle-assistant_next_edit_suggestions', { cancelled: false }),
    ]);
    await post(page, '/events/get_events');

    // The one relayed request settling proves the batch has been read.
    await expect.poll(() => watcher.outcomes().length).toBe(1);
    expect(watcher.outcomes()[0].cancelled).toBe(false);
    watcher.stop();
  });

  test('an earlier answer cannot trigger a retry for a later edit', async ({ page }) => {
    const watcher = new AssistantRequestWatcher(page);
    await post(page, '/rpc/assistant_generate_completions');
    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: false })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.hasQuietAnswer()).toBe(true);
    watcher.markTrigger();
    expect(watcher.hasQuietAnswer()).toBe(false);
    watcher.stop();
  });

  test('an acknowledgement after the next edit still belongs to the earlier request', async ({ page }) => {
    let now = 0;
    const watcher = new AssistantRequestWatcher(page, () => now);
    const method = 'assistant_generate_completions';
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/rpc/${method}`, async route => {
      await held;
      await route.fallback();
    });

    const sending = post(page, `/rpc/${method}`);
    try {
      await expect.poll(() => watcher.requestCount).toBe(1);
      watcher.markTrigger();
    } finally {
      release();
      await sending;
    }
    eventBatches.push([completion(`handle-${method}`, { cancelled: false })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(1);
    now += 1000;
    expect(watcher.hasQuietAnswer()).toBe(false);
    watcher.stop();
  });

  test('an early answer only settles when its acknowledgement arrives', async ({ page }) => {
    let now = 0;
    const watcher = new AssistantRequestWatcher(page, () => now);
    await post(page, '/rpc/assistant_next_edit_suggestions');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/rpc/assistant_generate_completions', async route => {
      await held;
      await route.fallback();
    });
    const sending = post(page, '/rpc/assistant_generate_completions');
    try {
      await expect.poll(() => watcher.requestCount).toBe(2);
      // A second answer proves the whole batch has been processed before
      // advancing the clock and releasing the held acknowledgement.
      eventBatches.push([
        completion('handle-assistant_generate_completions', { cancelled: false }),
        completion('handle-assistant_next_edit_suggestions', { cancelled: true }),
      ]);
      await post(page, '/events/get_events');
      await expect.poll(() => watcher.outcomes()).toEqual([cancelled(0)]);
      now = 16000;
      expect(watcher.hasQuietAnswer()).toBe(false);
    } finally {
      release();
      await sending;
    }
    await expect.poll(() => watcher.outcomes()).toEqual([cancelled(0), answered(16000)]);
    expect(watcher.hasQuietAnswer()).toBe(false);
    now += 500;
    expect(watcher.hasQuietAnswer()).toBe(true);
    watcher.stop();
  });

  test('quiet starts after both requests settle, even in reverse order', async ({ page }) => {
    let now = 0;
    const watcher = new AssistantRequestWatcher(page, () => now);
    await post(page, '/rpc/assistant_generate_completions');
    await post(page, '/rpc/assistant_next_edit_suggestions');
    eventBatches.push([completion('handle-assistant_next_edit_suggestions', { cancelled: false })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(1);
    now += 1000;
    expect(watcher.hasQuietAnswer()).toBe(false);

    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: true })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(2);
    expect(watcher.hasQuietAnswer()).toBe(false);
    now += 500;
    expect(watcher.hasQuietAnswer()).toBe(true);
    watcher.stop();
  });

  test('next-edit retries wait for both the deadline and a quiet fallback', async ({ page }) => {
    let now = 0;
    const watcher = new AssistantRequestWatcher(page, () => now);
    const deadline = 10000;
    await post(page, '/rpc/assistant_generate_completions');
    now = deadline;
    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: false })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(1);
    expect(watcher.canRetry(deadline, false)).toBe(false);

    // Copilot schedules its automatic fallback 20ms after the empty answer.
    now += 20;
    await post(page, '/rpc/assistant_next_edit_suggestions');
    now += 1000;
    expect(watcher.canRetry(deadline, false)).toBe(false);
    eventBatches.push([completion('handle-assistant_next_edit_suggestions', { cancelled: false })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(2);
    expect(watcher.canRetry(deadline, false)).toBe(false);
    now += 500;
    expect(watcher.canRetry(deadline, false)).toBe(true);
    expect(watcher.canRetry(now + 10000, false)).toBe(false);
    expect(watcher.canRetry(now + 10000, true)).toBe(true);

    // If the command produces no RPC the regular cadence still applies.
    watcher.markTrigger();
    const next = now + 10000;
    expect(watcher.canRetry(next, true)).toBe(false);
    now = next;
    expect(watcher.canRetry(next, false)).toBe(true);
    watcher.stop();
  });

  test('a cancelled manual completion can retry only at the normal deadline', async ({ page }) => {
    let now = Date.now();
    const watcher = new AssistantRequestWatcher(page, () => now);
    const source = new SourcePaneActions(page, new ConsolePaneActions(page), watcher);
    await page.setContent(`
      <span>No completions available</span>
      <script>
        const retry = () => document.body.insertAdjacentHTML('beforeend', '<b>suggestion</b>');
        retry.isEnabled = () => true;
        window.rstudio = { commands: { assistantRequestCompletions: retry } };
      </script>
    `);
    source.sourcePane.statusBarNoCompletions = page.locator('span');
    await post(page, '/rpc/assistant_generate_completions');
    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: true })]);
    await post(page, '/events/get_events');
    await expect.poll(() => watcher.outcomes().length).toBe(1);
    now += 1000;
    expect(watcher.hasQuietAnswer()).toBe(false);
    expect(watcher.canRetry(now + 9000, true)).toBe(false);
    now += 30000;
    await source.waitForSuggestion(page.locator('b'), 30000, 'assistantRequestCompletions');
    await expect(page.locator('b')).toHaveCount(1);
    watcher.stop();
  });

  test('a retry request sent before its command returns can trigger the next retry', async ({ page }) => {
    test.setTimeout(8000);
    const watcher = new AssistantRequestWatcher(page);
    const source = new SourcePaneActions(page, new ConsolePaneActions(page), watcher);
    await page.setContent(`
      <span>No completions available</span>
      <script>
        let calls = 0;
        const retry = () => {
          if (++calls === 1) {
            // Synchronous only in this fake, to force request-before-return.
            const rpc = new XMLHttpRequest();
            rpc.open('POST', '/rpc/assistant_next_edit_suggestions', false);
            rpc.send();
            fetch('/events/get_events');
          } else {
            document.body.insertAdjacentHTML('beforeend', '<b>suggestion</b>');
          }
        };
        retry.isEnabled = () => true;
        window.rstudio = { commands: { assistantRequestCompletions: retry } };
      </script>
    `);
    source.sourcePane.statusBarNoCompletions = page.locator('span');
    await post(page, '/rpc/assistant_generate_completions');
    eventBatches.push(
      [completion('handle-assistant_generate_completions', { cancelled: false })],
      [completion('handle-assistant_next_edit_suggestions', { cancelled: false })],
    );
    await post(page, '/events/get_events');
    await source.waitForSuggestion(page.locator('b'), 30000, 'assistantRequestCompletions');
    expect(watcher.requestCount).toBe(2);
    expect(watcher.hasQuietAnswer()).toBe(false);
    watcher.stop();
  });

  test('an empty answer retries once as soon as it settles', async ({ page }) => {
    test.setTimeout(8000);
    const watcher = new AssistantRequestWatcher(page);
    const source = new SourcePaneActions(page, new ConsolePaneActions(page), watcher);
    await page.setContent(`
      <div class="rstudio_source_panel">
        <div role="tabpanel">
          <div class="rstudio-themes-background">
            <span class="gwt-Label">No completions available</span>
          </div>
        </div>
      </div>
      <script>
        const retry = () => {
          document.body.insertAdjacentHTML('beforeend', '<i>retried</i>');
          setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<b>suggestion</b>'), 250);
        };
        retry.isEnabled = () => true;
        window.rstudio = { commands: { assistantRequestCompletions: retry } };
      </script>
    `);
    await post(page, '/rpc/assistant_generate_completions');
    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: false })]);
    await post(page, '/events/get_events');

    await source.waitForSuggestion(page.locator('b'), 30000, 'assistantRequestCompletions');
    await expect(page.locator('i')).toHaveCount(1);
    expect(watcher.hasQuietAnswer()).toBe(false);
    watcher.stop();
  });

  test('records nothing once stopped', async ({ page }) => {
    const stopped = new AssistantRequestWatcher(page);
    const running = new AssistantRequestWatcher(page);
    await post(page, '/rpc/assistant_generate_completions');
    expect(stopped.requestCount).toBe(1);
    stopped.stop();
    eventBatches.push([completion('handle-assistant_generate_completions', { cancelled: false })]);
    await post(page, '/events/get_events');

    await expect.poll(() => running.outcomes().length).toBe(1);
    await post(page, '/rpc/assistant_next_edit_suggestions');
    expect(stopped.requestCount).toBe(1);
    expect(stopped.outcomes()).toEqual([]);
    running.stop();
  });
});
