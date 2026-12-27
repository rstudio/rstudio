// Workbench tab visibility, selection, and layoutZoomEnvironment.
// Sidebar-width-when-adding-tabs scenarios are exercised by panes.test.ts.

import { test, expect } from '@fixtures/rstudio.fixture';
import {
  executeCommand, getPref, isCommandChecked, resetLayoutZoom, resetSourcePaneState, setPref,
} from '@utils/commands';
import { CONSOLE_INPUT } from '@pages/console_pane.page';
import type { Page } from 'playwright';

const WORKBENCH_TABS = [
  '#rstudio_workbench_tab_console',
  '#rstudio_workbench_tab_terminal',
  '#rstudio_workbench_tab_background_jobs',
  '#rstudio_workbench_tab_environment',
  '#rstudio_workbench_tab_history',
  '#rstudio_workbench_tab_files',
  '#rstudio_workbench_tab_plots',
  '#rstudio_workbench_tab_connections',
  '#rstudio_workbench_tab_packages',
  '#rstudio_workbench_tab_help',
  '#rstudio_workbench_tab_tutorial',
  '#rstudio_workbench_tab_viewer',
] as const;

const TAB_ENVIRONMENT = '#rstudio_workbench_tab_environment';
const TAB_HISTORY = '#rstudio_workbench_tab_history';
const TAB_FILES = '#rstudio_workbench_tab_files';
const TAB_PLOTS = '#rstudio_workbench_tab_plots';

const ENV_PANEL = '#rstudio_workbench_panel_environment';
const HISTORY_PANEL = '#rstudio_workbench_panel_history';
const HISTORY_SEARCH = '#rstudio_sw_history input';
const CONSOLE_PANE = '#rstudio_Console_pane';
const SOURCE_PANE = '#rstudio_Source_pane';
const TABSET1_PANE = '#rstudio_TabSet1_pane';
const TABSET2_PANE = '#rstudio_TabSet2_pane';

async function getOffsetWidth(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((el) => (el as HTMLElement).offsetWidth);
}

async function getOffsetHeight(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((el) => (el as HTMLElement).offsetHeight);
}

async function getAriaSelected(page: Page, selector: string): Promise<boolean> {
  return (await page.locator(selector).getAttribute('aria-selected')) === 'true';
}

async function restoreMinimizedPaneByKeyboard(page: Page): Promise<void> {
  await executeCommand(page, 'activateHistory');
  await executeCommand(page, 'maximizeTabSet2');
  const tablist = page.getByRole('region', { name: 'TabSet1 minimized', exact: true })
    .getByRole('tablist');
  const historyTab = tablist.getByRole('tab', { name: 'History', exact: true });
  const envTab = tablist.getByRole('tab', { name: 'Environment', exact: true });

  // The pane's selected tab is the strip's one tab stop.
  await expect(historyTab).toHaveAttribute('aria-selected', 'true');
  await expect(historyTab).toHaveAttribute('tabindex', '0');
  await expect(envTab).toHaveAttribute('aria-selected', 'false');
  await expect(envTab).toHaveAttribute('tabindex', '-1');

  // Arrows move focus without restoring the pane. Leaving the strip and
  // coming back lands on the selected tab, not the one last focused.
  await historyTab.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(envTab).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(envTab).not.toBeFocused();
  await expect(historyTab).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(historyTab).toBeFocused();

  // Enter restores the pane on the focused tab, and focus follows it there.
  await page.keyboard.press('ArrowLeft');
  await expect(envTab).toBeFocused();
  await expect(tablist).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(page.locator(ENV_PANEL)).toBeVisible();
  await expect(page.locator(TAB_ENVIRONMENT)).toHaveAttribute('aria-selected', 'true');
  await expect(tablist).toBeHidden();
  await expectFocusIn(page, TABSET1_PANE);
}

async function expectFocusIn(page: Page, selector: string): Promise<void> {
  await expect.poll(() => page.evaluate(
    (sel) => document.activeElement?.closest(sel) !== null, selector)).toBe(true);
}

// Lets focus moves a pane defers on being selected run, so a check that focus
// stayed put can't pass only because it ran first.
async function settleFocus(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(
    (resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test.describe('Workbench tabs', () => {
  // layoutZoomEnvironment mutates global, worker-scoped layout state. If the
  // zoom test fails before toggling the zoom back off, the maximized pane
  // squeezes every other pane to near-zero and poisons the next spec in this
  // worker (workers=1) -- the Packages pane collapses and its checkbox clicks
  // time out as "not visible". Guarantee the layout is restored after every
  // test here regardless of where it failed. resetLayoutZoom is a no-op when
  // nothing is zoomed, and the per-test reset re-runs it before the next spec.
  test.afterEach(async ({ rstudioPage: page }) => {
    await resetLayoutZoom(page);
  });

  test('all core tabs are present and visible', async ({ rstudioPage: page }) => {
    for (const selector of WORKBENCH_TABS) {
      const tab = page.locator(selector);
      await expect(tab, `${selector} should be attached`).toHaveCount(1);
      expect(await getOffsetWidth(page, selector), `${selector} should have non-zero width`).toBeGreaterThan(0);
      expect(await getOffsetHeight(page, selector), `${selector} should have non-zero height`).toBeGreaterThan(0);
    }
  });

  test('clicking a tab updates aria-selected on the destination and the previously selected tab', async ({ rstudioPage: page }) => {
    // Default state: Environment selected in TabSet1, Files selected in TabSet2.
    expect(await getAriaSelected(page, TAB_ENVIRONMENT)).toBe(true);
    expect(await getAriaSelected(page, TAB_HISTORY)).toBe(false);

    await page.locator(TAB_HISTORY).click();
    await expect.poll(() => getAriaSelected(page, TAB_HISTORY)).toBe(true);
    expect(await getAriaSelected(page, TAB_ENVIRONMENT)).toBe(false);

    await page.locator(TAB_ENVIRONMENT).click();
    await expect.poll(() => getAriaSelected(page, TAB_ENVIRONMENT)).toBe(true);

    await page.locator(TAB_PLOTS).click();
    await expect.poll(() => getAriaSelected(page, TAB_PLOTS)).toBe(true);
    expect(await getAriaSelected(page, TAB_FILES)).toBe(false);

    // Restore the Files tab so later tests inherit the default layout.
    await page.locator(TAB_FILES).click();
    await expect.poll(() => getAriaSelected(page, TAB_FILES)).toBe(true);
  });

  test('selecting the History tab leaves focus on the tab', async ({ rstudioPage: page }) => {
    const envTab = page.locator(TAB_ENVIRONMENT);
    const historyTab = page.locator(TAB_HISTORY);
    const focusInHistory = () => page.evaluate(
      (sel) => document.activeElement?.closest(sel) != null, HISTORY_PANEL);
    // History loads on first selection, and only then could it take focus.
    const historyList = page.locator(HISTORY_PANEL)
      .getByRole('listbox', { name: 'Console History', exact: true, includeHidden: true });
    await envTab.focus();

    try {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await expect(historyTab).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(HISTORY_PANEL)).toBeVisible();
      await expect(historyList).toBeAttached();
      await settleFocus(page);
      await expect(historyTab).toBeFocused();

      // A click selects the tab too, and the pane must not take focus then either.
      await executeCommand(page, 'activateEnvironment');
      await expect(envTab).toHaveAttribute('aria-selected', 'true');
      await historyTab.click();
      await expect(page.locator(HISTORY_PANEL)).toBeVisible();
      await settleFocus(page);
      expect(await focusInHistory()).toBe(false);
    } finally {
      await executeCommand(page, 'activateEnvironment');
    }
  });

  test('Show History moves focus to the history search box', async ({ rstudioPage: page }) => {
    await page.locator(CONSOLE_INPUT).focus();
    try {
      await executeCommand(page, 'activateHistory');
      await expect(page.locator(HISTORY_SEARCH)).toBeFocused();

      // The command also focuses the box when History is already showing.
      await page.locator(CONSOLE_INPUT).focus();
      await executeCommand(page, 'activateHistory');
      await expect(page.locator(HISTORY_SEARCH)).toBeFocused();
    } finally {
      await executeCommand(page, 'activateEnvironment');
    }
  });

  // layoutZoomEnvironment is a separate command from layoutZoomLeftColumn /
  // layoutZoomRightColumn (covered by panes.test.ts) -- it expands just the
  // environment panel rather than a whole column.
  //
  // Asserts the zoom *invariants* -- the deterministic command-checked state,
  // the other panes collapsing, and a tolerance-based restore -- rather than a
  // growth ratio. An earlier version polled `envWidth > initialEnvWidth * 1.5`,
  // which couples the assertion to the default column proportions: on a CI
  // display where the Source/Console column starts narrow (the snap-threshold
  // case the 1400x900 window-bounds pin in desktop.fixture.ts guards against),
  // the Environment column is already wide, so zooming it grows < 1.5x and the
  // poll never satisfies. The collapse of the Console / TabSet2 panes is what
  // "Environment is zoomed" actually means and holds regardless of the starting
  // proportions (matching how panes.test.ts verifies its column-zoom tests).
  test('layoutZoomEnvironment zooms the environment pane and toggles back', async ({ rstudioPage: page }) => {
    const initialEnvWidth = await getOffsetWidth(page, ENV_PANEL);
    const initialEnvHeight = await getOffsetHeight(page, ENV_PANEL);
    const initialConsoleWidth = await getOffsetWidth(page, CONSOLE_PANE);
    const initialTabSet2Width = await getOffsetWidth(page, TABSET2_PANE);
    const initialTabSet2Height = await getOffsetHeight(page, TABSET2_PANE);

    // Precondition: a real (non-collapsed) default layout. Toggle-off restores
    // the *pre-zoom* widths, so a Console that starts collapsed would make the
    // restore checks below fail in a confusing way -- assert it loudly here
    // instead. The per-test reset un-zooms any leaked zoom before we get here.
    expect(initialEnvWidth, 'Environment panel should have a real width').toBeGreaterThan(50);
    expect(initialEnvHeight, 'Environment panel should have a real height').toBeGreaterThan(50);
    expect(initialConsoleWidth, 'Console should start as a non-collapsed column').toBeGreaterThan(50);
    expect(initialTabSet2Width, 'TabSet2 should have a real width').toBeGreaterThan(50);

    await executeCommand(page, 'layoutZoomEnvironment');

    // Zoomed: command is checked and the Console column (different column from
    // Environment) has collapsed. Poll the command state -- the deterministic
    // signal -- alongside the collapse so we wait on the relayout settling.
    await expect.poll(
      async () => (await isCommandChecked(page, 'layoutZoomEnvironment'))
        && (await getOffsetWidth(page, CONSOLE_PANE)) < 50,
      { timeout: 5000 },
    ).toBe(true);

    // The Environment panel took the freed space: strictly larger than before
    // (no ratio -- the magnitude depends on the starting proportions).
    expect(await getOffsetWidth(page, ENV_PANEL)).toBeGreaterThan(initialEnvWidth);
    expect(await getOffsetHeight(page, ENV_PANEL)).toBeGreaterThan(initialEnvHeight);

    // TabSet2 (same column as Environment, stacked below it) collapsed.
    const zoomedTabSet2Width = await getOffsetWidth(page, TABSET2_PANE);
    const zoomedTabSet2Height = await getOffsetHeight(page, TABSET2_PANE);
    expect(zoomedTabSet2Width < 50 || zoomedTabSet2Height < 50).toBe(true);

    await executeCommand(page, 'layoutZoomEnvironment');

    // Restored: command unchecked and the Console column is back.
    await expect.poll(
      async () => !(await isCommandChecked(page, 'layoutZoomEnvironment'))
        && (await getOffsetWidth(page, CONSOLE_PANE)) > 50,
      { timeout: 5000 },
    ).toBe(true);

    const tol = (actual: number, expected: number) => Math.abs(actual - expected) / expected < 0.1;
    expect(tol(await getOffsetWidth(page, ENV_PANEL), initialEnvWidth)).toBe(true);
    expect(tol(await getOffsetHeight(page, ENV_PANEL), initialEnvHeight)).toBe(true);
    expect(tol(await getOffsetWidth(page, CONSOLE_PANE), initialConsoleWidth)).toBe(true);
    expect(tol(await getOffsetWidth(page, TABSET2_PANE), initialTabSet2Width)).toBe(true);
    expect(tol(await getOffsetHeight(page, TABSET2_PANE), initialTabSet2Height)).toBe(true);

    // layoutZoomEnvironment creates an untitled source doc as a side-effect.
    // resetSourcePaneState (not closeAllSourceDocs) so the pane keeps a
    // single Untitled placeholder rather than draining to zero tabs and
    // triggering the HIDE-animation race (#17738) that breaks the next test.
    await resetSourcePaneState(page);
  });

  // A pane can also be maximized at the WindowFrame level -- the pane header
  // min/max buttons, or EnsureHeightEvent.MAXIMIZED fired when e.g. an R
  // Notebook preview opens in the Viewer. That state is invisible to
  // PaneManager's zoom tracking and persists across sessions via client state
  // (windowlayoutstate), so a leak here once poisoned every later launch in a
  // CI run: TabSet1 came up minimized with its real tab elements hidden, and
  // every environment-pane test failed clicking a "not visible" tab.
  // layout.reset (and with it the per-test reset) must clear it.
  test('layout.reset clears a WindowFrame-level pane maximize', async ({ rstudioPage: page }) => {
    const envTab = page.locator(TAB_ENVIRONMENT);

    // Maximize TabSet2 (Files/Plots/Viewer/...); its sibling TabSet1 minimizes
    // to a facsimile header strip, hiding the real Environment tab element.
    await executeCommand(page, 'maximizeTabSet2');
    await expect(envTab).toBeHidden();

    await resetLayoutZoom(page);

    // The real tab strip is back and clickable.
    await expect(envTab).toBeVisible();
    await envTab.click();
    await expect(page.locator(ENV_PANEL)).toBeVisible();
  });

  test('a minimized pane names its tab strip after the pane', async ({ rstudioPage: page }) => {
    // The minimized strip's tablist once read "accessibleName_ minimized".
    // The region around it carries "minimized"; the tablist is named after
    // the pane alone, as the expanded one is, so the name isn't read twice.
    await executeCommand(page, 'maximizeTabSet2');
    const region = page.getByRole('region', { name: 'TabSet1 minimized', exact: true });
    await expect(region).toBeVisible();
    await expect(region.getByRole('tablist', { name: 'TabSet1', exact: true })).toBeVisible();
  });

  test('a minimized tab strip keeps its tab stop when the window loses focus', async ({ rstudioPage: page }) => {
    await executeCommand(page, 'maximizeTabSet2');
    const tablist = page.getByRole('region', { name: 'TabSet1 minimized', exact: true })
      .getByRole('tablist');
    const envTab = tablist.getByRole('tab', { name: 'Environment', exact: true });
    const historyTab = tablist.getByRole('tab', { name: 'History', exact: true });
    await expect(envTab).toHaveAttribute('aria-selected', 'true');
    await envTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(historyTab).toBeFocused();

    // Headless pages can't lose window focus, so send the events switching
    // apps does: a blur with no relatedTarget, then a focus on return.
    await historyTab.evaluate((el) => {
      el.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
      el.dispatchEvent(new FocusEvent('focus'));
    });
    await expect(historyTab).toHaveAttribute('tabindex', '0');
    await expect(envTab).toHaveAttribute('tabindex', '-1');
  });

  test('minimized tab strip keys: Home, End, wrapping arrows, Space', async ({ rstudioPage: page }) => {
    await executeCommand(page, 'maximizeTabSet2');
    const tablist = page.getByRole('region', { name: 'TabSet1 minimized', exact: true })
      .getByRole('tablist');
    const tabs = tablist.getByRole('tab');
    const first = tabs.first();
    const last = tabs.last();
    await expect(first).toHaveAttribute('aria-selected', 'true');

    await first.focus();
    await page.keyboard.press('End');
    await expect(last).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(first).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(last).toBeFocused();
    await page.keyboard.press('Home');
    await expect(first).toBeFocused();

    // Modified keys are left to the browser and other handlers.
    await page.keyboard.press('Shift+ArrowRight');
    await expect(first).toBeFocused();
    await expect(tablist).toBeVisible();

    // Space activates like Enter.
    await page.keyboard.press('ArrowRight');
    const secondName = (await tabs.nth(1).textContent())!;
    await page.keyboard.press('Space');
    await expect(tablist).toBeHidden();
    await expect(page.locator(TABSET1_PANE).getByRole('tab', { name: secondName, exact: true }))
      .toHaveAttribute('aria-selected', 'true');
    await expectFocusIn(page, TABSET1_PANE);
  });

  // Leaving the minimized strip hides whatever in it had focus, so focus has
  // to move into the pane. The layout changes differently with and without
  // animation, so both are covered.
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

      test('a minimized pane restores from its tab strip by keyboard', async ({ rstudioPage: page }) => {
        await restoreMinimizedPaneByKeyboard(page);
      });

      test('clicking a minimized tab leaves focus that is elsewhere alone', async ({ rstudioPage: page }) => {
        await executeCommand(page, 'maximizeTabSet2');
        const region = page.getByRole('region', { name: 'TabSet1 minimized', exact: true });
        await page.locator(CONSOLE_INPUT).focus();
        // Environment, the selected tab, takes no focus of its own on selection.
        await region.getByRole('tab', { name: 'Environment', exact: true }).click();

        await expect(region).toBeHidden();
        await expect(page.locator(ENV_PANEL)).toBeVisible();
        await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
      });

      for (const [name, pane] of [['Source', SOURCE_PANE], ['Console', CONSOLE_PANE]]) {
        test(`Restore ${name} on a minimized pane moves focus into the pane`, async ({ rstudioPage: page }) => {
          // Source and Console show Minimize buttons only with a document
          // open; the per-test reset leaves one Untitled document.
          await page.getByRole('button', { name: `Minimize ${name}`, exact: true }).click();
          const region = page.getByRole('region', { name: `${name} minimized`, exact: true });
          await region.getByRole('button', { name: `Restore ${name}`, exact: true }).focus();
          await page.keyboard.press('Enter');

          await expect(region).toBeHidden();
          await expectFocusIn(page, pane);
        });
      }

      for (const button of ['Restore TabSet1', 'Maximize TabSet1']) {
        test(`${button} on a minimized pane moves focus into the pane`, async ({ rstudioPage: page }) => {
          await executeCommand(page, 'maximizeTabSet2');
          const region = page.getByRole('region', { name: 'TabSet1 minimized', exact: true });
          await region.getByRole('button', { name: button, exact: true }).focus();
          await page.keyboard.press('Enter');

          await expect(region).toBeHidden();
          await expect(page.locator(ENV_PANEL)).toBeVisible();
          await expectFocusIn(page, TABSET1_PANE);
        });
      }
    });
  }
});
