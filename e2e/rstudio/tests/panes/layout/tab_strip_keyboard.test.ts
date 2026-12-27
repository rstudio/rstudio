// Keyboard use of the pane tab strips (#20139): arrow keys only move focus, and
// Enter or Space activates the focused tab, as a click does.

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { CONSOLE_INPUT, getConsolePromptCount } from '@pages/console_pane.page';
import { executeCommand, getPref, setPref } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { TAB_CLOSE_BUTTON, dragMiddleSplitter, holdKey } from '@utils/tab-strip';
import { XTERM_SELECTOR, killAllTerminals } from '@utils/terminal';

const CONSOLE_TAB = '#rstudio_workbench_tab_console';
const TERMINAL_TAB = '#rstudio_workbench_tab_terminal';
const JOBS_TAB = '#rstudio_workbench_tab_background_jobs';
const TERMINAL_XTERM = `#rstudio_workbench_panel_terminal ${XTERM_SELECTOR}`;
const TABSET2_PANE = '#rstudio_TabSet2_pane';

// Outlasts the deferred commands that move focus or start a shell.
const SETTLE_MS = 500;

// Long enough for the strip to scroll, animated or not.
const SCROLL_MS = 5000;

async function expectSelected(page: Page, tab: string): Promise<void> {
  await expect(page.locator(tab)).toHaveAttribute('aria-selected', 'true');
}

/** Focus a tab without going through a key or a click, which could select it. */
async function focusTab(page: Page, tab: string): Promise<void> {
  await page.locator(tab).focus();
  await expect(page.locator(tab)).toBeFocused();
}

async function rightEdge(locator: Locator): Promise<number> {
  const box = (await locator.boundingBox())!;
  return box.x + box.width;
}

/**
 * Close tabs such as Render or Find in Files that an earlier spec left open,
 * so the only tabs next to Console are Terminal and Background Jobs.
 */
async function closeOutputTabs(page: Page): Promise<void> {
  const output = page.locator('#rstudio_Console_pane [role="tab"]')
    .and(page.locator(`:not(${CONSOLE_TAB}):not(${TERMINAL_TAB}):not(${JOBS_TAB})`));
  while (await output.count() > 0) {
    const count = await output.count();
    await output.first().locator(TAB_CLOSE_BUTTON).click();
    await expect(output).toHaveCount(count - 1);
  }
}

/**
 * Bring back the tabs next to Console that a test closed. Showing Terminal
 * starts a shell; let it finish starting before ending it.
 */
async function restoreConsoleTabs(page: Page): Promise<void> {
  if (!(await page.locator(JOBS_TAB).isVisible()))
    await executeCommand(page, 'activateBackgroundJobs');
  if (!(await page.locator(TERMINAL_TAB).isVisible())) {
    await executeCommand(page, 'activateTerminal');
    await expect(page.locator(TERMINAL_XTERM)).toBeVisible({ timeout: TIMEOUTS.consoleReady });
  }
  await killAllTerminals(page);
  await executeCommand(page, 'activateConsole');
  for (const tab of [CONSOLE_TAB, TERMINAL_TAB, JOBS_TAB])
    await expect(page.locator(tab)).toBeVisible();
}

test.describe('Pane tab strip keyboard use (#20139)', () => {
  test.beforeEach(async ({ rstudioPage: page }) => {
    // Selecting Terminal with no terminal open starts one, so a terminal left
    // by an earlier spec would hide that.
    await killAllTerminals(page);
    await closeOutputTabs(page);
    await executeCommand(page, 'activateConsole');
    await expectSelected(page, CONSOLE_TAB);
    await expect(page.locator(TERMINAL_XTERM)).toHaveCount(0);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await restoreConsoleTabs(page);
  });

  test('arrows move focus without activating', async ({ rstudioPage: page }) => {
    await focusTab(page, CONSOLE_TAB);
    await page.keyboard.press('ArrowRight');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expect(page.locator(TERMINAL_TAB)).toBeFocused();
      await expectSelected(page, CONSOLE_TAB);
      await expect(page.locator(TERMINAL_XTERM)).toHaveCount(0);
    });
  });

  test('Enter and Space activate and enter the pane', async ({ rstudioPage: page }) => {
    // Background Jobs takes no focus of its own, so it stays on the tab.
    await focusTab(page, JOBS_TAB);
    await page.keyboard.press('Space');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expectSelected(page, JOBS_TAB);
      await expect(page.locator(JOBS_TAB)).toBeFocused();
    });

    await page.keyboard.press('Home');
    await expect(page.locator(CONSOLE_TAB)).toBeFocused();
    await page.keyboard.press('Enter');
    await expectSelected(page, CONSOLE_TAB);
    await expect(page.locator(CONSOLE_INPUT)).toBeFocused();

    // The same on a tab that is already selected.
    await focusTab(page, CONSOLE_TAB);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator(CONSOLE_TAB)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
  });

  test('holding Enter does not submit in the console', async ({ rstudioPage: page }) => {
    await focusTab(page, CONSOLE_TAB);
    const prompts = await getConsolePromptCount(page);
    await holdKey(page, 'Enter');
    await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
    await expectHoldsFor(SETTLE_MS, async () => {
      expect(await getConsolePromptCount(page)).toBe(prompts);
    });
  });

  test('closing an unselected tab with the mouse keeps the selection', async ({ rstudioPage: page }) => {
    await page.locator(JOBS_TAB).click();
    await expectSelected(page, JOBS_TAB);
    await page.locator(`${TERMINAL_TAB} ${TAB_CLOSE_BUTTON}`).click();
    await expect(page.locator(TERMINAL_TAB)).toBeHidden();
    await expectHoldsFor(SETTLE_MS, async () => {
      await expectSelected(page, JOBS_TAB);
    });
  });

  test('closing the selected tab with the mouse selects Console', async ({ rstudioPage: page }) => {
    await page.locator(JOBS_TAB).click();
    await expectSelected(page, JOBS_TAB);
    await page.locator(`${JOBS_TAB} ${TAB_CLOSE_BUTTON}`).click();
    await expect(page.locator(JOBS_TAB)).toBeHidden();
    await expectSelected(page, CONSOLE_TAB);
    await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
  });

  test.describe('in a pane too narrow for its tabs', () => {
    let startWidth: number;
    let fixtureReducedMotion: boolean;

    test.beforeEach(async ({ rstudioPage: page }) => {
      fixtureReducedMotion = await getPref(page, 'reduced_motion') as boolean;
      startWidth = await paneWidth(page);
      await dragMiddleSplitter(page, startWidth - 300);
      await expect.poll(() => paneWidth(page)).toBeLessThan(320);
      expect(await rightEdge(lastTab(page))).toBeGreaterThan(await minimizeLeft(page));
    });

    test.afterEach(async ({ rstudioPage: page }) => {
      await setPref(page, 'reduced_motion', fixtureReducedMotion);
      await dragMiddleSplitter(page, (await paneWidth(page)) - startWidth);
      await expect.poll(async () => Math.abs((await paneWidth(page)) - startWidth))
        .toBeLessThanOrEqual(2);
    });

    const paneWidth = async (page: Page) => (await page.locator(TABSET2_PANE).boundingBox())!.width;
    const tabs = (page: Page) => page.locator(TABSET2_PANE).getByRole('tab');
    const firstTab = (page: Page) => tabs(page).first();
    const lastTab = (page: Page) => tabs(page).last();
    const minimizeLeft = async (page: Page) =>
      (await page.locator(`${TABSET2_PANE} [class*="rstudio_panel_min_btn"]`).first().boundingBox())!.x;

    async function expectFirstTabInView(page: Page): Promise<void> {
      const paneLeft = (await page.locator(TABSET2_PANE).boundingBox())!.x;
      expect((await firstTab(page).boundingBox())!.x).toBeGreaterThanOrEqual(paneLeft);
    }

    async function expectLastTabInView(page: Page): Promise<void> {
      expect(await rightEdge(lastTab(page))).toBeLessThanOrEqual(await minimizeLeft(page));
    }

    test('a tab focused by key is scrolled clear of the pane buttons', async ({ rstudioPage: page }) => {
      await firstTab(page).focus();
      await page.keyboard.press('End');
      await expect(lastTab(page)).toBeFocused();
      await expect(() => expectLastTabInView(page)).toPass({ timeout: SCROLL_MS });

      await page.keyboard.press('Home');
      await expect(firstTab(page)).toBeFocused();
      await expect(() => expectFirstTabInView(page)).toPass({ timeout: SCROLL_MS });
    });

    test('a key pressed during a scroll wins over it', async ({ rstudioPage: page }) => {
      await setPref(page, 'reduced_motion', false);
      await firstTab(page).focus();
      // In one task, so the scroll that End starts can't have moved yet.
      await page.evaluate(() => {
        for (const keyCode of [35 /* End */, 36 /* Home */])
          document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { keyCode, bubbles: true }));
      });
      await expect(firstTab(page)).toBeFocused();
      await expect(() => expectFirstTabInView(page)).toPass({ timeout: SCROLL_MS });
      await expectHoldsFor(SETTLE_MS, () => expectFirstTabInView(page));
    });

    test('resizing the pane keeps the focused tab in view', async ({ rstudioPage: page }) => {
      await firstTab(page).focus();
      await page.keyboard.press('End');
      await expect(() => expectLastTabInView(page)).toPass({ timeout: SCROLL_MS });
      await dragMiddleSplitter(page, 20);
      await expect(lastTab(page)).toBeFocused();
      await expect(() => expectLastTabInView(page)).toPass({ timeout: SCROLL_MS });
      await expectHoldsFor(SETTLE_MS, () => expectLastTabInView(page));
    });
  });
});
