// While a pane animates, the IDE has to stay in front of the page's own
// background. When it doesn't, the body's light grey covers the whole window
// for the length of the animation, which reads as a white flash.

import { test, expect } from '@fixtures/rstudio.fixture';
import { documentCloseAllNoSave, executeCommand, getPref, setPref } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import type { Page } from 'playwright';

const SOURCE_PANE = '#rstudio_Source_pane';
const CONSOLE_PANE = '#rstudio_Console_pane';

/**
 * Run `trigger`, which must animate a pane, and return the tag of the topmost
 * element at the middle of each quarter of the window on every animation frame.
 *
 * Hit testing follows paint order, so BODY or HTML means the page's background
 * is in front of the IDE. That holds whether or not the page has the background
 * color (index.htm) that makes the ordering visible, which only later loads do.
 */
async function topmostTagsWhileAnimating(page: Page, trigger: () => Promise<void>): Promise<string[]> {
  const sampled = page.evaluate((timeout) => new Promise<string[]>((resolve, reject) => {
    const tags: string[] = [];
    const deadline = performance.now() + timeout;

    const sample = () => {
      if (document.body.classList.contains('rstudio-animating')) {
        for (const x of [0.25, 0.75])
          for (const y of [0.25, 0.75])
            tags.push(document.elementFromPoint(innerWidth * x, innerHeight * y)?.tagName ?? 'none');
      } else if (tags.length > 0) {
        resolve(tags);
        return;
      }

      if (performance.now() > deadline)
        reject(new Error(`no complete pane animation within ${timeout}ms (${tags.length} samples)`));
      else
        requestAnimationFrame(sample);
    };

    requestAnimationFrame(sample);
  }), TIMEOUTS.fileOpen);

  const [tags] = await Promise.all([sampled, trigger()]);
  return tags;
}

function expectIdeInFront(tags: string[]): void {
  // one entry per distinct tag, so a failure doesn't list every frame
  expect([...new Set(tags)].filter(tag => ['BODY', 'HTML', 'none'].includes(tag))).toEqual([]);
}

test.describe('Pane animation stacking', () => {
  let fixtureReducedMotion: boolean;

  test.beforeEach(async ({ rstudioPage: page }) => {
    fixtureReducedMotion = await getPref(page, 'reduced_motion') as boolean;
    await setPref(page, 'reduced_motion', false);
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    await setPref(page, 'reduced_motion', fixtureReducedMotion);
  });

  test('the IDE stays in front of the page background while a hidden Source pane opens', async ({ rstudioPage: page }) => {
    await documentCloseAllNoSave(page);
    await expect(page.locator(SOURCE_PANE)).toBeHidden({ timeout: TIMEOUTS.fileOpen });
    await expect(page.locator('body')).not.toHaveClass(/rstudio-animating/);

    const tags = await topmostTagsWhileAnimating(page, () => executeCommand(page, 'newSourceDoc'));

    expectIdeInFront(tags);
    await expect(page.locator(SOURCE_PANE)).toBeVisible();
  });

  test('the IDE stays in front of the page background while a pane is minimized and restored', async ({ rstudioPage: page }) => {
    await expect(page.locator(CONSOLE_PANE)).toBeVisible();

    const minimizing = await topmostTagsWhileAnimating(page, () => executeCommand(page, 'minimizeConsole'));
    await expect(page.locator(CONSOLE_PANE)).toBeHidden();

    const restoring = await topmostTagsWhileAnimating(page, () => executeCommand(page, 'minimizeConsole'));
    await expect(page.locator(CONSOLE_PANE)).toBeVisible();

    expectIdeInFront(minimizing);
    expectIdeInFront(restoring);
  });
});
