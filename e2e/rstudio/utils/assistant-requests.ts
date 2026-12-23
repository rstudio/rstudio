import type { Page, Request } from 'playwright';
import { waitForRpcResponse } from '@utils/rpc';

/**
 * An agent answer slower than this counts as slow. Suggestions normally land
 * within a couple of seconds of the request; the session gives up on a request
 * at ~10s (see AssistantRequestWatcher), so answers between the two are a
 * service struggling, not a product delay.
 */
export const SLOW_ASSISTANT_ANSWER_MS = 5000;

/**
 * How long nothing may be in flight before the watcher calls the agent
 * done. An answer can lead straight to another request: Copilot's empty
 * completion falls back to a next-edit request.
 */
const ANSWER_QUIET_MS = 500;

/** How the session settled one assistant request. */
export interface AssistantRequestOutcome {
  /** True when the session gave up waiting on the agent and cancelled it. */
  cancelled: boolean;
  /** Milliseconds from the request to its outcome. */
  elapsedMs: number;
}

/**
 * Why a suggestion wait that came up empty should count as the assistant
 * service being too slow rather than as a product failure, or null when the
 * failure should stand.
 *
 * A cancelled request alone is not enough: a session that stopped relaying
 * requests to the agent would cancel every one of them too. So this also
 * takes the agent answering something, with every answer slow -- one fast
 * answer means the agent was keeping up and the product lost the rest.
 */
export function slowAssistantReason(outcomes: AssistantRequestOutcome[]): string | null {
  const cancelled = outcomes.filter((o) => o.cancelled);
  const answered = outcomes.filter((o) => !o.cancelled);
  if (cancelled.length === 0 || answered.length === 0) {
    return null;
  }

  const fastestMs = Math.min(...answered.map((o) => o.elapsedMs));
  if (fastestMs < SLOW_ASSISTANT_ANSWER_MS) {
    return null;
  }

  return (
    `too slow: it answered ${answered.length} request(s), the fastest after ${(fastestMs / 1000).toFixed(1)}s, ` +
    `and left ${cancelled.length} unanswered past the session's 10s cutoff`
  );
}

interface SuggestionRequest {
  sent: number;
  finished?: number;
  cancelled?: boolean;
}

/**
 * Keep suggestion RPCs in send order. The acknowledgement (and its async
 * handle) can arrive after another edit, even after that edit's answer.
 * Only results with a cancelled flag represent a request relayed to the agent.
 */
export class AssistantRequestWatcher {
  private readonly requests: SuggestionRequest[] = [];
  private triggerStart = 0;
  private readonly listener = (request: Request): void => {
    const method = /\/rpc\/(assistant_generate_completions|assistant_next_edit_suggestions)(?:\?|$)/
      .exec(request.url())?.[1];
    if (!method || request.method() !== 'POST') return;

    const entry: SuggestionRequest = { sent: this.now() };
    this.requests.push(entry);
    // Install the listener synchronously, before the POST can be acknowledged.
    void waitForRpcResponse(this.page, method, { request: candidate => candidate === request })
      .then(({ result }) => {
        const cancelled = (result as { cancelled?: unknown } | null)?.cancelled;
        if (typeof cancelled === 'boolean') entry.cancelled = cancelled;
      })
      .catch(() => { /* A missing response cannot authorize a retry. */ })
      .finally(() => { entry.finished = this.now(); });
  };

  constructor(private readonly page: Page, private readonly now = Date.now) {
    page.on('request', this.listener);
  }

  stop(): void {
    this.page.off('request', this.listener);
  }

  outcomes(): AssistantRequestOutcome[] {
    return this.requests.flatMap(({ sent, finished, cancelled }) =>
      finished === undefined || cancelled === undefined ? [] : [{ cancelled, elapsedMs: finished - sent }],
    );
  }

  get requestCount(): number {
    return this.requests.length;
  }

  markTrigger(start = this.requestCount): void {
    this.triggerStart = start;
  }

  /**
   * Only the latest request for this edit can authorize a retry. Allow a
   * cancellation at the regular retry deadline, never on the fast path.
   * Measure quiet from the last request to finish, in either response order.
   */
  hasQuietAnswer(allowCancellationAt = Infinity): boolean {
    if (this.requestCount <= this.triggerStart) return false;
    const now = this.now();
    const latest = this.requests[this.requestCount - 1];
    return latest.cancelled !== undefined &&
      (!latest.cancelled || now >= allowCancellationAt) &&
      this.requests.every(r => r.finished !== undefined && now - r.finished >= ANSWER_QUIET_MS);
  }

  /** An edit need not trigger a request. Leave the verdict to the caller. */
  async waitForAnswer(timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && !this.hasQuietAnswer(0))
      await new Promise(resolve => setTimeout(resolve, 50));
  }
}
