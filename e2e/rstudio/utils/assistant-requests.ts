import type { Page, Request, Response } from 'playwright';
import { asyncCompletions } from '@utils/rpc';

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

interface Answer {
  finished: number;
  cancelled?: boolean;
}

interface SuggestionRequest {
  sent: number;
  ack?: { handle: string; received: number };
  answer?: Answer;
}

/**
 * Keep suggestion RPCs in send order. The acknowledgement (and its async
 * handle) can arrive after another edit, even after that edit's answer.
 * Listen for the test's lifetime, since agent initialization alone can
 * outlast the normal RPC timeout.
 */
export class AssistantRequestWatcher {
  private readonly requests: SuggestionRequest[] = [];
  private readonly completions = new Map<string, Answer>();
  private triggerStart = 0;
  private stopped = false;

  private answer(body: unknown): Answer {
    const cancelled = (body as { result?: { cancelled?: unknown } } | null)?.result?.cancelled;
    return { finished: this.now(), cancelled: typeof cancelled === 'boolean' ? cancelled : undefined };
  }

  private readonly onRequest = async (request: Request): Promise<void> => {
    if (request.method() !== 'POST' ||
        !/\/rpc\/(assistant_generate_completions|assistant_next_edit_suggestions)(?:\?|$)/.test(request.url()))
      return;

    const entry: SuggestionRequest = { sent: this.now() };
    this.requests.push(entry);
    const body = await request.response().then(response => response?.json()).catch(() => null);
    if (this.stopped) return;
    if (typeof body?.asyncHandle === 'string')
      entry.ack = { handle: body.asyncHandle, received: this.now() };
    else
      entry.answer = this.answer(body);
  };

  // A long-poll body can be read before the acknowledgement it completes.
  private readonly onResponse = async (response: Response): Promise<void> => {
    const completions = await asyncCompletions(response);
    if (this.stopped) return;
    for (const { handle, response: body } of completions)
      this.completions.set(handle, this.answer(body));
  };

  constructor(private readonly page: Page, private readonly now = Date.now) {
    page.on('request', this.onRequest);
    page.on('response', this.onResponse);
  }

  stop(): void {
    this.stopped = true;
    this.page.off('request', this.onRequest);
    this.page.off('response', this.onResponse);
  }

  private result(request: SuggestionRequest): Answer | undefined {
    // RemoteServerEventListener buffers early answers until it knows their
    // handle. Only then can the editor act on the result or start a fallback.
    if (!request.ack) return request.answer;
    const answer = this.completions.get(request.ack.handle);
    return answer && { ...answer, finished: Math.max(answer.finished, request.ack.received) };
  }

  outcomes(): AssistantRequestOutcome[] {
    return this.requests.flatMap(request => {
      const answer = this.result(request);
      return answer?.cancelled === undefined ? [] :
        [{ cancelled: answer.cancelled, elapsedMs: answer.finished - request.sent }];
    });
  }

  get requestCount(): number {
    return this.requests.length;
  }

  markTrigger(start = this.requestCount): void {
    this.triggerStart = start;
  }

  // Even after the normal retry deadline, an automatic next-edit fallback
  // may be about to follow an empty completion. Wait until all RPCs settle.
  private isQuiet(): boolean {
    const now = this.now();
    return this.requests.every(request => {
      const answer = this.result(request);
      return answer !== undefined && now - answer.finished >= ANSWER_QUIET_MS;
    });
  }

  /** Only a fresh answer can shorten the usual wait. */
  hasQuietAnswer(allowCancelled = false): boolean {
    if (this.requestCount <= this.triggerStart) return false;
    const latest = this.result(this.requests[this.requestCount - 1]);
    return latest?.cancelled !== undefined && (!latest.cancelled || allowCancelled) && this.isQuiet();
  }

  canRetry(deadline: number, allowEarly: boolean): boolean {
    return this.now() >= deadline ? this.isQuiet() : allowEarly && this.hasQuietAnswer();
  }

  /** An edit need not trigger a request. Leave the verdict to the caller. */
  async waitForAnswer(timeout: number): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && !this.hasQuietAnswer(true))
      await new Promise(resolve => setTimeout(resolve, 50));
  }
}
