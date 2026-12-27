// Keyboard use of the editor tab strip (#20139): arrow keys only move focus, in
// the order the tabs are displayed, and Enter or Space opens the focused document.

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { documentOpen, resetSourcePaneState } from '@utils/commands';
import { sleep } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { removeSandboxFile, seedSandboxFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';
import { dragMiddleSplitter, holdKey, swapTabs } from '@utils/tab-strip';

const SOURCE_TABS = '.rstudio_source_panel [role="tab"]';
const EDITOR_INPUT = '.rstudio_source_panel .ace_text-input';

// Outlasts the deferred commands that move focus into an editor.
const SETTLE_MS = 500;

// Long enough for the strip to scroll, animated or not.
const SCROLL_MS = 5000;

test.describe('Editor tab strip keyboard use (#20139)', () => {
  const sandbox = useSuiteSandbox();
  let files: string[] = [];

  test.afterEach(async ({ rstudioPage: page }) => {
    await resetSourcePaneState(page);
    for (const file of files)
      await removeSandboxFile(page, file);
    files = [];
  });

  function editorTab(page: Page, name: string): Locator {
    return page.locator(SOURCE_TABS).filter({ hasText: name });
  }

  /** Open a saved file for each name, in order, leaving the last one selected. */
  async function openFiles(page: Page, names: string[]): Promise<Locator[]> {
    for (const name of names) {
      const file = await seedSandboxFile(page, sandbox.dir, name, `# ${name}\n`);
      files.push(file);
      await documentOpen(page, file);
    }
    return names.map((name) => editorTab(page, name));
  }

  async function select(tab: Locator): Promise<void> {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }

  async function activeText(page: Page): Promise<string> {
    return page.evaluate(() => window.rstudio!.documents.activeEditor()!.getValue());
  }

  test('Enter opens the focused document in its editor', async ({ rstudioPage: page }) => {
    const [first, second] = await openFiles(page, ['enter_a.R', 'enter_b.R']);
    await second.focus();
    await page.keyboard.press('ArrowLeft');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expect(first).toBeFocused();
      await expect(second).toHaveAttribute('aria-selected', 'true');
    });

    await page.keyboard.press('Enter');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`${EDITOR_INPUT}:focus`)).toHaveCount(1);
    expect(await activeText(page)).toContain('enter_a.R');
  });

  for (const key of ['Enter', 'Space']) {
    test(`holding ${key} does not change the document`, async ({ rstudioPage: page }) => {
      const [first, second] = await openFiles(page, ['hold_a.R', 'hold_b.R']);
      await second.focus();
      await page.keyboard.press('ArrowLeft');
      await holdKey(page, key);
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(`${EDITOR_INPUT}:focus`)).toHaveCount(1);
      await expectHoldsFor(SETTLE_MS, async () => {
        expect(await activeText(page)).toBe('# hold_a.R\n');
      });
    });
  }

  test('arrows follow the displayed order after a drag', async ({ rstudioPage: page }) => {
    const [a, b, c] = await openFiles(page, ['drag_a.R', 'drag_b.R', 'drag_c.R']);
    await swapTabs(page, a, b);

    await select(b);
    await b.focus();
    await page.keyboard.press('ArrowRight');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expect(a).toBeFocused();
      await expect(b).toHaveAttribute('aria-selected', 'true');
    });
    await page.keyboard.press('ArrowRight');
    await expect(c).toBeFocused();
  });

  test.describe('with more tabs than fit', () => {
    const NAMES = [1, 2, 3, 4, 5].map((i) => `overflowing_with_a_long_name_${i}.R`);
    const minimizeLeft = async (page: Page) =>
      (await page.locator('#rstudio_Source_pane [class*="rstudio_panel_min_btn"]').first().boundingBox())!.x;

    // Pressing the mouse focuses an editor tab. If that scrolled the tab into
    // view, the release would land on something else and the click would be lost.
    test('a partly hidden tab can still be clicked', async ({ rstudioPage: page }) => {
      const tabs = await openFiles(page, NAMES);
      // Not the last one: with no tab after it, it can't scroll out from under the mouse.
      const target = tabs[3];
      await select(tabs[0]);
      // Leave only the start of the tab showing, clear of the button that lists
      // hidden tabs, which overlaps the strip's end.
      const point = await target.evaluate((tab, right) => {
        const strip = tab.parentElement!.parentElement!;
        const shown = 80;
        strip.scrollLeft = 0;
        strip.scrollLeft = tab.getBoundingClientRect().left + shown - right;
        const box = tab.getBoundingClientRect();
        return { x: box.left + 25, y: box.top + box.height / 2, cutOff: box.right - right };
      }, await minimizeLeft(page));
      expect(point.cutOff, 'the tab has to be cut off').toBeGreaterThan(50);

      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await sleep(90);
      await page.mouse.up();
      await expect(target).toHaveAttribute('aria-selected', 'true');
    });

    test('resizing the pane keeps the focused tab in view', async ({ rstudioPage: page }) => {
      const tabs = await openFiles(page, NAMES);
      const last = tabs[tabs.length - 1];
      const expectLastInView = async () => {
        const box = (await last.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(await minimizeLeft(page));
      };
      await select(tabs[0]);
      await tabs[0].focus();
      await page.keyboard.press('End');
      await expect(expectLastInView).toPass({ timeout: SCROLL_MS });

      await dragMiddleSplitter(page, -30);
      try {
        await expect(last).toBeFocused();
        await expect(expectLastInView).toPass({ timeout: SCROLL_MS });
        await expectHoldsFor(SETTLE_MS, expectLastInView);
      } finally {
        await dragMiddleSplitter(page, 30);
      }
    });
  });
});
