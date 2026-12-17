// The Toggle Minimize commands put a quadrant away and bring it back, the way
// its header's Minimize button does, so the gesture can have a keyboard
// shortcut (#6073).
//
// The per-test reset ends any zoom or maximize and leaves one Untitled
// document, so every test starts with all four quadrants open.

import { test, expect } from '@fixtures/rstudio.fixture';
import { documentCloseAllNoSave, executeCommand, getPref, isCommandChecked, setPref } from '@utils/commands';
import { expectHoldsFor } from '@utils/expect-holds';
import { focusConsole } from '@pages/console_pane.page';
import type { Locator, Page } from 'playwright';

const SOURCE_PANE = '#rstudio_Source_pane';
const CONSOLE_PANE = '#rstudio_Console_pane';
const TABSET1_PANE = '#rstudio_TabSet1_pane';
const TABSET2_PANE = '#rstudio_TabSet2_pane';

// Outlasts the 250ms quadrant animation, for checks that nothing moved.
const NO_CHANGE_WINDOW_MS = 1000;

interface Quadrant {
  command: string;
  name: string;
  pane: string;
  // The other quadrant in the same column, which fills it while this one is
  // minimized.
  sibling: string;
}

const SOURCE: Quadrant = { command: 'minimizeSource', name: 'Source', pane: SOURCE_PANE, sibling: CONSOLE_PANE };
const CONSOLE: Quadrant = { command: 'minimizeConsole', name: 'Console', pane: CONSOLE_PANE, sibling: SOURCE_PANE };
const TABSET1: Quadrant = { command: 'minimizeTabSet1', name: 'TabSet1', pane: TABSET1_PANE, sibling: TABSET2_PANE };
const TABSET2: Quadrant = { command: 'minimizeTabSet2', name: 'TabSet2', pane: TABSET2_PANE, sibling: TABSET1_PANE };

function minimizedRegion(page: Page, quadrant: Quadrant): Locator {
  return page.getByRole('region', { name: `${quadrant.name} minimized`, exact: true });
}

async function expectMinimized(page: Page, quadrant: Quadrant): Promise<void> {
  await expect(minimizedRegion(page, quadrant)).toBeVisible();
  await expect(page.locator(quadrant.pane)).toBeHidden();
  await expect(page.locator(quadrant.sibling)).toBeVisible();
}

async function hasFocusWithin(page: Page, pane: string): Promise<boolean> {
  return page.locator(pane).evaluate(el => el.contains(document.activeElement));
}

async function expectOpen(page: Page, quadrant: Quadrant): Promise<void> {
  await expect(minimizedRegion(page, quadrant)).toBeHidden();
  await expect(page.locator(quadrant.pane)).toBeVisible();
  await expect(page.locator(quadrant.sibling)).toBeVisible();
}

test.describe('Toggle Minimize pane commands (#6073)', () => {
  for (const quadrant of [SOURCE, CONSOLE, TABSET1, TABSET2]) {
    test(`${quadrant.command} minimizes ${quadrant.name}, and again restores it`, async ({ rstudioPage: page }) => {
      await expectOpen(page, quadrant);

      await executeCommand(page, quadrant.command);
      await expectMinimized(page, quadrant);

      await executeCommand(page, quadrant.command);
      await expectOpen(page, quadrant);
    });
  }

  // A zoom hides the frames' Minimize buttons. A state change fired at a
  // zoomed pane, or at the sibling the zoom hid, would leave PaneManager's
  // zoom bookkeeping behind, and a stale zoom re-zooms the next pane that
  // raises itself (#18444). The Zoom Console checkmark reads that bookkeeping.
  // Ending the zoom animates the columns unless motion is reduced, and the
  // minimize waits for that, so both are covered.
  for (const reducedMotion of [false, true]) {
    test.describe(`reduced motion ${reducedMotion ? 'on' : 'off'}`, () => {
      let fixtureReducedMotion: boolean;

      test.beforeEach(async ({ rstudioPage: page }) => {
        fixtureReducedMotion = await getPref(page, 'reduced_motion') as boolean;
        await setPref(page, 'reduced_motion', reducedMotion);
      });

      test.afterEach(async ({ rstudioPage: page }) => {
        await setPref(page, 'reduced_motion', fixtureReducedMotion);
      });

      // The zoomed pane, the sibling the zoom hid, and a pane in the column
      // the zoom collapsed.
      for (const quadrant of [CONSOLE, SOURCE, TABSET2]) {
        test(`${quadrant.command} ends a Console zoom, then minimizes ${quadrant.name}`, async ({ rstudioPage: page }) => {
          await executeCommand(page, 'layoutZoomConsole');
          await expect(page.locator(TABSET1_PANE)).toBeHidden();
          expect(await isCommandChecked(page, 'layoutZoomConsole'), 'precondition: Console zoomed').toBe(true);

          await executeCommand(page, quadrant.command);
          await expectMinimized(page, quadrant);
          await expect.poll(
            () => isCommandChecked(page, 'layoutZoomConsole'),
            { message: 'the zoom bookkeeping should be cleared' },
          ).toBe(false);
          for (const pane of [SOURCE_PANE, CONSOLE_PANE, TABSET1_PANE, TABSET2_PANE].filter(p => p !== quadrant.pane))
            await expect(page.locator(pane), `${pane} after the zoom ends`).toBeVisible();
        });
      }

      // A column zoom leaves the quadrants' states alone; only the zoom
      // bookkeeping says the other column is collapsed.
      test('minimizeTabSet2 ends a left column zoom, then minimizes TabSet2', async ({ rstudioPage: page }) => {
        await executeCommand(page, 'layoutZoomLeftColumn');
        await expect(page.locator(TABSET1_PANE)).toBeHidden();

        await executeCommand(page, TABSET2.command);
        await expectMinimized(page, TABSET2);
        for (const pane of [SOURCE_PANE, CONSOLE_PANE, TABSET1_PANE])
          await expect(page.locator(pane), `${pane} after the zoom ends`).toBeVisible();
      });

      // Minimizing hides the focused element with its pane, so focus moves to
      // the sibling that expands rather than dropping to the page body.
      for (const quadrant of [TABSET1, CONSOLE]) {
        test(`minimizing a focused ${quadrant.name} moves focus to its sibling`, async ({ rstudioPage: page }) => {
          if (quadrant === CONSOLE)
            await focusConsole(page);
          else
            await page.locator(`${quadrant.pane} [role="tab"][aria-selected="true"]`).first().focus();
          expect(await hasFocusWithin(page, quadrant.pane), 'precondition: focus in the pane').toBe(true);

          await executeCommand(page, quadrant.command);
          await expectMinimized(page, quadrant);
          await expect.poll(
            () => hasFocusWithin(page, quadrant.sibling),
            { message: `focus should move to ${quadrant.sibling}` },
          ).toBe(true);
        });
      }

      // A toggle leaves focus that is elsewhere alone, including once the
      // restore animation ends, when the layout would focus the Console.
      test('restoring Console leaves focus in Source', async ({ rstudioPage: page }) => {
        await executeCommand(page, CONSOLE.command);
        await expectMinimized(page, CONSOLE);
        await executeCommand(page, 'activateSource');
        await expect.poll(() => hasFocusWithin(page, SOURCE_PANE)).toBe(true);

        await executeCommand(page, CONSOLE.command);
        await expectOpen(page, CONSOLE);
        await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
          expect(await hasFocusWithin(page, SOURCE_PANE), 'focus in Source').toBe(true);
        });
      });

      // Restoring hides the minimized strip, and with it a focused tab there,
      // so focus has to move into the pane rather than drop to the page body.
      test('restoring from a focused minimized strip moves focus into the pane', async ({ rstudioPage: page }) => {
        await executeCommand(page, TABSET1.command);
        const region = minimizedRegion(page, TABSET1);
        const selectedTab = region.getByRole('tab', { selected: true });
        await selectedTab.focus();
        await expect(selectedTab).toBeFocused();

        await executeCommand(page, TABSET1.command);
        await expectOpen(page, TABSET1);
        await expect.poll(
          () => hasFocusWithin(page, TABSET1_PANE),
          { message: 'focus should be in the restored TabSet1' },
        ).toBe(true);
      });
    });
  }

  // With no documents open, the Source quadrant is hidden and the Console
  // fills the column; neither frame offers Minimize. Minimizing the Console
  // would bring up an empty Source pane in its place.
  test('with no documents open, minimizing Source or Console changes nothing', async ({ rstudioPage: page }) => {
    await documentCloseAllNoSave(page);
    await expect(page.locator(SOURCE_PANE)).toBeHidden();
    await expect(page.locator(CONSOLE_PANE)).toBeVisible();

    for (const quadrant of [CONSOLE, SOURCE]) {
      await executeCommand(page, quadrant.command);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await page.locator(CONSOLE_PANE).isVisible(), `Console after ${quadrant.command}`).toBe(true);
        expect(await page.locator(SOURCE_PANE).isVisible(), `Source after ${quadrant.command}`).toBe(false);
        expect(await minimizedRegion(page, CONSOLE).isVisible(), `Console minimized after ${quadrant.command}`).toBe(false);
        expect(await minimizedRegion(page, SOURCE).isVisible(), `Source minimized after ${quadrant.command}`).toBe(false);
      });
    }
  });
});
