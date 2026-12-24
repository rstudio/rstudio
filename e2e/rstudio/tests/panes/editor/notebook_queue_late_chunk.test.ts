// While a notebook chunk runs, what the user runs next is added to the queue it
// is in. The client learns that the chunk has finished only some time after the
// console prompt is back, so the request to add to that queue can reach a session
// that is done with it. It used to be dropped there, leaving the chunk marked as
// queued for good (reported in https://github.com/rstudio/rstudio/issues/6260).
import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import {
  CONSOLE_OUTPUT,
  INTERRUPT_R_BTN,
  executeInConsole,
  getConsolePromptText,
  typeInConsole,
} from '@pages/console_pane.page';
import { YES_BTN } from '@pages/modals.page';
import { executeCommand } from '@utils/commands';
import { withDeadline } from '@utils/deadline';
import { openFile, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { holdRpc, waitForRpcResponse, type HeldRpc } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';

const UPDATE_QUEUE = 'update_notebook_exec_queue';
const GET_EVENTS = /\/events\/get_events(?:\?|$)/;
const PROMPT = 'finish? ';
const FENCE = '```';

test.describe('Notebook chunks run as the last one finishes', { tag: ['@parallel_safe'] }, () => {
  const sandbox = useSuiteSandbox();
  let source: SourcePaneActions;
  let update: HeldRpc;
  let executions: number;

  const countExecutions = (request: Request): void => {
    if (request.url().includes('/rpc/execute_notebook_chunks'))
      executions++;
  };

  test.beforeEach(async ({ rstudioPage: page }) => {
    const console_ = new ConsolePaneActions(page);
    source = new SourcePaneActions(page, console_);
    await console_.clearConsole();

    executions = 0;
    page.on('request', countExecutions);
    update = await holdRpc(page, UPDATE_QUEUE);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await update.release();
    page.off('request', countExecutions);
  });

  /**
   * Run `code` as a chunk's first line, and once it is `running`, what follows it:
   * the next chunk, or the chunk's next line. The request to queue that is held.
   */
  async function runAndQueueNext(
    page: Page,
    next: 'chunk' | 'line',
    code: string,
    running: () => Promise<void>,
  ): Promise<void> {
    const doc = heredoc`
      ---
      title: Late chunk
      output: html_notebook
      ---

      ${FENCE}{r first}
      ${code}
      ${FENCE}

      ${FENCE}{r second}
      cat("second", "ran")
      ${FENCE}
    `;
    const content = next === 'chunk' ? doc : doc.replace(`${FENCE}\n\n${FENCE}{r second}\n`, '');
    const name = `late_${next}_${Date.now()}.Rmd`;
    await openFile(page, await seedSandboxFile(page, sandbox.dir, name, content));

    const command = next === 'chunk' ? 'executeCurrentChunk' : 'executeCode';
    await source.navigateToChunkByLabel('first');
    await page.keyboard.press('ArrowDown');
    await executeCommand(page, command);
    await running();

    const held = page.waitForRequest((request) => request.url().includes(`/rpc/${UPDATE_QUEUE}`));
    if (next === 'chunk')
      await source.navigateToChunkByLabel('second');
    await executeCommand(page, command);
    await held;
  }

  const atPrompt = (page: Page) => (): Promise<void> =>
    expect.poll(() => getConsolePromptText(page), { timeout: 20000 }).toContain(PROMPT.trim());

  async function answerPrompt(page: Page): Promise<void> {
    await typeInConsole(page, 'yes');
    const taken = waitForRpcResponse(page, 'console_input');
    await page.keyboard.press('Enter');
    await taken;
  }

  /**
   * Withhold the session's events from the client until the returned function is
   * called. It is the polls for them that are held, not the answers: reading an
   * answer takes route.fetch(), which bypasses Electron's session-authentication
   * header, so a desktop session refuses it.
   */
  async function holdEvents(page: Page): Promise<() => Promise<void>> {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    let held!: () => void;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });

    const polls: Promise<void>[] = [];
    const poll = async (route: Route): Promise<void> => {
      // the client gives up on a poll that takes too long, and sends another
      const sent = opened.then(() => route.continue()).catch(() => {});
      polls.push(sent);
      held();
      await sent;
    };
    await page.route(GET_EVENTS, poll);

    const deliver = async (): Promise<void> => {
      open();
      await Promise.all(polls);
      await page.unroute(GET_EVENTS, poll);
    };

    // The poll in flight isn't routed, and would still deliver what comes next.
    // Have the session return it: it reports its memory use after any request.
    try {
      await executeCommand(page, 'consoleClear');
      await withDeadline(holding, 20000, 'next poll for events');
    } catch (err) {
      await deliver();
      throw err;
    }

    return deliver;
  }

  /** What was queued is not run, nor asked to be, once the session has the request. */
  async function expectNotRun(page: Page): Promise<void> {
    await executeInConsole(page, 'cat("all", "done")');
    await expect(page.locator(CONSOLE_OUTPUT)).toContainText('all done');
    expect(executions).toBe(1);
    await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText('second ran');
  }

  for (const next of ['chunk', 'line'] as const) {
    test(`the next ${next} runs`, async ({ rstudioPage: page }) => {
      await runAndQueueNext(page, next, `invisible(readline("${PROMPT}"))`, atPrompt(page));
      await answerPrompt(page);
      await expect.poll(() => getConsolePromptText(page), { timeout: 20000 }).toBe('> ');
      await expect(page.locator(CONSOLE_OUTPUT)).not.toContainText('second ran');

      await update.release();
      await expect(page.locator(CONSOLE_OUTPUT)).toContainText('second ran', { timeout: 20000 });
    });

    test(`an interrupt cancels the next ${next}`, async ({ rstudioPage: page }) => {
      const interrupt = page.locator(INTERRUPT_R_BTN);
      await runAndQueueNext(page, next, 'repeat Sys.sleep(0.05)', () => expect(interrupt).toBeVisible({ timeout: 20000 }));
      await executeCommand(page, 'interruptR');
      await expect(interrupt).not.toBeVisible({ timeout: 20000 });

      const answered = waitForRpcResponse(page, UPDATE_QUEUE);
      await update.release();
      await answered;
      await expectNotRun(page);
    });

    test(`an error cancels the next ${next}`, async ({ rstudioPage: page }) => {
      await runAndQueueNext(page, next, `{ readline("${PROMPT}"); stop("first failed") }`, atPrompt(page));

      // the client must hear of the error only after the session's answer
      const deliverEvents = await holdEvents(page);
      try {
        await answerPrompt(page);
        const answered = page.waitForResponse((response) => response.url().includes(`/rpc/${UPDATE_QUEUE}`));
        await update.release();
        await answered;
      } finally {
        await deliverEvents();
      }

      await expect(page.locator(CONSOLE_OUTPUT)).toContainText('first failed', { timeout: 20000 });
      await expectNotRun(page);
    });

    test(`clearing the output cancels the next ${next}`, async ({ rstudioPage: page }) => {
      await runAndQueueNext(page, next, `invisible(readline("${PROMPT}"))`, atPrompt(page));

      // the client asks whether to stop the chunks only if it thinks they still run
      const deliverEvents = await holdEvents(page);
      try {
        await answerPrompt(page);
        await executeCommand(page, 'notebookClearAllOutput');
        await page.locator(YES_BTN).click();
        await expect(page.locator(YES_BTN)).not.toBeVisible();
      } finally {
        await deliverEvents();
      }

      const answered = waitForRpcResponse(page, UPDATE_QUEUE);
      await update.release();
      await answered;
      await expectNotRun(page);
    });
  }
});
