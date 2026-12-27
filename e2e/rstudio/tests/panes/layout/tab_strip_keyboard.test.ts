// Keyboard use of the pane tab strips (#20139): arrow keys only move focus, and
// Enter or Space activates the focused tab, as a click does.

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { CONSOLE_INPUT, getConsolePromptCount } from '@pages/console_pane.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { TAB_CLOSE_BUTTON, holdKey } from '@utils/tab-strip';
import { XTERM_SELECTOR, killAllTerminals } from '@utils/terminal';

const CONSOLE_TAB = '#rstudio_workbench_tab_console';
const TERMINAL_TAB = '#rstudio_workbench_tab_terminal';
const JOBS_TAB = '#rstudio_workbench_tab_background_jobs';
const TERMINAL_XTERM = `#rstudio_workbench_panel_terminal ${XTERM_SELECTOR}`;
const TABSET2_PANE = '#rstudio_TabSet2_pane';
const MIDDLE_COLUMN_SPLITTER = '#rstudio_middle_column_splitter';

// Outlasts the deferred commands that move focus or start a shell.
const SETTLE_MS = 500;

async function expectSelected(page: Page, tab: string): Promise<void> {
  await expect(page.locator(tab)).toHaveAttribute('aria-selected', 'true');
}

/** Focus a tab without going through a key or a click, which could select it. */
async function focusTab(page: Page, tab: string): Promise<void> {
  await page.locator(tab).focus();
  await expect(page.locator(tab)).toBeFocused();
}

async function dragSplitter(page: Page, deltaX: number): Promise<void> {
  const box = (await page.locator(MIDDLE_COLUMN_SPLITTER).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

async function rightEdge(locator: Locator): Promise<number> {
  const box = (await locator.boundingBox())!;
  return box.x + box.width;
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

  test('Enter activates and enters the pane', async ({ rstudioPage: page }) => {
    // Background Jobs takes no focus of its own, so it stays on the tab.
    await focusTab(page, CONSOLE_TAB);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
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

  test('a tab scrolled out of view is brought into view', async ({ rstudioPage: page }) => {
    const pane = page.locator(TABSET2_PANE);
    const tabs = pane.getByRole('tab');
    const startWidth = (await pane.boundingBox())!.width;
    const narrowing = startWidth - 300;
    await dragSplitter(page, narrowing);
    try {
      await expect.poll(async () => (await pane.boundingBox())!.width).toBeLessThan(320);
      const minimize = pane.locator('[class*="rstudio_panel_min_btn"]').first();
      const minimizeLeft = (await minimize.boundingBox())!.x;
      expect(await rightEdge(tabs.last())).toBeGreaterThan(minimizeLeft);

      await tabs.first().focus();
      await page.keyboard.press('End');
      await expect(tabs.last()).toBeFocused();
      await expect.poll(() => rightEdge(tabs.last())).toBeLessThanOrEqual(minimizeLeft);

      const paneLeft = (await pane.boundingBox())!.x;
      await page.keyboard.press('Home');
      await expect(tabs.first()).toBeFocused();
      await expect.poll(async () => (await tabs.first().boundingBox())!.x)
        .toBeGreaterThanOrEqual(paneLeft);
    } finally {
      await dragSplitter(page, -narrowing);
    }
    await expect.poll(async () => Math.abs((await pane.boundingBox())!.width - startWidth))
      .toBeLessThanOrEqual(2);
  });
});
