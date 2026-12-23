import { test, expect } from '@fixtures/rstudio.fixture';
import { hasAiCredentials, requireAiCredentials } from '@utils/ai-credentials';
import { sleep } from '@utils/constants';
import { ChatPaneActions } from '@actions/chat_pane.actions';
import { restartSessionWithSentinel } from '@utils/project';
import { executeCommand } from '@utils/commands';
import { setupPositAssistantChat } from './_chat-setup';

const CHAT_IFRAME = "iframe[title='Posit Assistant']";
const PREFS_OK_BTN = '#rstudio_preferences_confirm';

// In-page state for the resume-window frame counts (see the restart test).
// maxTitled is the invariant under test; maxFrames says whether the resume
// double-buffered at all, so a passing run can't quietly claim coverage it
// didn't get.
type ChatFrameWatch = {
  before: Document;
  counts: { maxTitled: number; maxFrames: number };
  observer: MutationObserver;
};
type WatchWindow = Window & { _chatFrameWatch?: ChatFrameWatch };

test.describe.serial('Chat pane persistence', { tag: ['@ai', '@chat'] }, () => {
  requireAiCredentials(test, 'positai');

  let chatActions: ChatPaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    if (!(await hasAiCredentials('positai'))) return;
    // A cached backend URL is what triggers the double-buffered resume.
    // An iframe displaying the Install page cannot exercise that path.
    ({ chatActions } = await setupPositAssistantChat(page));
  });

  // The restart test's observer lives on a page shared with every
  // later test in this worker, so disconnect it even when that test throws before
  // its own read. Cleanup must not mask the failure that got us here.
  test.afterEach(async ({ rstudioPage: page }) => {
    await page
      .evaluate(() => {
        const w = window as WatchWindow;
        w._chatFrameWatch?.observer.disconnect();
        delete w._chatFrameWatch;
      })
      .catch(() => undefined);
  });

  // Regression test for rstudio/rstudio#17223: dismissing Global Options
  // without changes was triggering a chat iframe reload.
  test('chat iframe does not reload when Global Options dismissed without changes', async ({
    rstudioPage: page,
  }) => {
    await expect(page.locator(CHAT_IFRAME)).toBeVisible();

    // Attach a load-event counter to the iframe element. Any reload --
    // setUrl() or doc.open()/write()/close() -- fires this listener.
    await page.evaluate((selector) => {
      const f = document.querySelector(selector) as
        | (HTMLIFrameElement & { _reloadCount?: number })
        | null;
      if (!f) throw new Error('chat iframe not found');
      f._reloadCount = 0;
      f.addEventListener('load', () => {
        f._reloadCount = (f._reloadCount ?? 0) + 1;
      });
    }, CHAT_IFRAME);

    // Open Global Options. expect-visible auto-waits for the dialog to render,
    // so the subsequent click() doesn't need an extra settling delay.
    await executeCommand(page, 'showOptions');
    const okBtn = page.locator(PREFS_OK_BTN);
    await expect(okBtn).toBeVisible({ timeout: 15000 });

    // Click OK without making any changes
    await okBtn.click();
    await expect(okBtn).toBeHidden({ timeout: 15000 });

    // Deliberate observation window: this is a test for the *absence* of a
    // reload event. If a spurious load was going to fire, it would have
    // started within this window. Don't shrink without a stronger signal.
    await sleep(1000);

    const reloadCount = await page.evaluate((selector) => {
      const f = document.querySelector(selector) as
        | (HTMLIFrameElement & { _reloadCount?: number })
        | null;
      return f?._reloadCount ?? -1;
    }, CHAT_IFRAME);

    expect(reloadCount, 'chat iframe reload count after Options OK').toBe(0);
  });

  // Regression test for rstudio/rstudio#17240: chat pane must remain
  // populated after an R session restart.
  test('chat pane content survives R session restart', async ({ rstudioPage: page, mode }, testInfo) => {
    await chatActions.waitForChatReady();

    // During a double-buffered resume the pending frame must stay untitled
    // until the swap (#18585). Observe both frames in the LayoutPanel, which
    // wraps each widget separately. The synchronous swap itself is a single
    // mutation batch, so only a genuine title overlap is visible here.
    await page.evaluate((selector) => {
      const frame = document.querySelector<HTMLIFrameElement>(selector);
      const before = frame?.contentDocument;
      const pane = frame?.parentElement?.closest('.ace_editor_theme');
      if (!before || !pane) throw new Error('Chat document or LayoutPanel not found');

      const titled = () => document.querySelectorAll(selector).length;
      const frames = () => pane.querySelectorAll('iframe').length;
      const counts = { maxTitled: titled(), maxFrames: frames() };
      const observer = new MutationObserver(() => {
        counts.maxTitled = Math.max(counts.maxTitled, titled());
        counts.maxFrames = Math.max(counts.maxFrames, frames());
      });
      (window as WatchWindow)._chatFrameWatch = { before, counts, observer };
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['title'],
      });
    }, CHAT_IFRAME);

    await restartSessionWithSentinel(page);
    await chatActions.openChatPane();

    // Polling for the backend can take 30s, followed by up to 15s loading
    // the pending frame. Desktop may miss SUSPEND_SESSION and reload in
    // place. Either way the old document must never satisfy the check.
    await page.waitForFunction((selector) => {
      const doc = document.querySelector<HTMLIFrameElement>(selector)?.contentDocument;
      const watch = (window as WatchWindow)._chatFrameWatch;
      return watch && doc && doc !== watch.before && doc.readyState === 'complete' &&
        doc.location.href !== 'about:blank';
    }, CHAT_IFRAME, { timeout: 60000, polling: 250 });
    await chatActions.waitForChatReady();

    const counts = await page.evaluate(() => (window as WatchWindow)._chatFrameWatch!.counts);
    expect(counts.maxTitled, 'iframes titled "Posit Assistant" attached at once during resume').toBe(1);
    if (mode === 'desktop' && counts.maxFrames === 1) {
      testInfo.annotations.push({ type: 'coverage-gap', description: 'Desktop reloaded chat in place' });
    } else {
      expect(counts.maxFrames, 'resume attached a pending frame').toBeGreaterThanOrEqual(2);
    }
  });
});
