import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { PlotsPane, PLOT_IMAGE_FRAME } from '@pages/plots_pane.page';
import { TIMEOUTS } from '@utils/constants';
import type { Page } from 'playwright';

// Issue 19337: the Plots pane image has alt text giving its place in the plot
// history, followed by the author's alt text, and the same text is announced
// through the polite status live region when a different plot is shown.

// Long enough to outlast the debounced announcement (typing_status_delay_ms).
const NO_ANNOUNCEMENT_WINDOW_MS = 3000;

let consoleActions: ConsolePaneActions;
let plotsPane: PlotsPane;
let missingPackages: string[] = [];

function plotImage(page: Page) {
  return page.frameLocator(PLOT_IMAGE_FRAME).locator('#img');
}

async function expectPlotAlt(page: Page, alt: string): Promise<void> {
  await expect(plotImage(page)).toHaveAttribute('alt', alt, { timeout: TIMEOUTS.fileOpen });
}

// Records every text the app's status live region (AriaLiveStatusWidget) is
// given, from now on. The region keeps its last text, so reading it can't
// tell a new announcement from an old one.
async function recordAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __plotAnnouncements: string[] };
    w.__plotAnnouncements = [];
    // other widgets, such as info bars and the application warnings, have
    // status regions of their own
    const regions = document.querySelectorAll('#rstudio_app_aria_live_status > [role=status]');
    if (regions.length !== 1)
      throw new Error(`Expected one app status live region, found ${regions.length}`);
    const region = regions[0];
    new MutationObserver(() => {
      const text = (region.textContent ?? '').trim();
      if (text)
        w.__plotAnnouncements.push(text);
    }).observe(region, { childList: true, subtree: true, characterData: true });
  });
}

async function announcements(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as unknown as { __plotAnnouncements: string[] }).__plotAnnouncements);
}

async function clearAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __plotAnnouncements: string[] }).__plotAnnouncements = [];
  });
}

async function expectAnnounced(page: Page, text: string): Promise<void> {
  await expect.poll(() => announcements(page), { timeout: TIMEOUTS.fileOpen })
    .toContain(text);
}

// The empty starting state also passes, so watch for the whole window rather
// than returning on the first passing sample.
async function expectNoPlotAnnouncement(page: Page): Promise<void> {
  const deadline = Date.now() + NO_ANNOUNCEMENT_WINDOW_MS;
  while (Date.now() < deadline) {
    const plotAnnouncements = (await announcements(page)).filter((a) => a.startsWith('Plot '));
    expect(plotAnnouncements).toEqual([]);
    await page.waitForTimeout(250);
  }
}

test.describe.serial('Plot alt text', { tag: ['@serial'] }, () => {
  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    plotsPane = new PlotsPane(page);
    missingPackages = await consoleActions.ensurePackages(['ggplot2']);
    await consoleActions.executeInConsole('try(while (dev.cur() > 1) dev.off(), silent = TRUE)');

    // Three seconds after it starts, a session announces that screen reader
    // mode is off. The live region holds one pending announcement, so in a
    // session started for this spec that one would replace a plot's while it
    // waits out its debounce. Turned off, it is never made.
    await consoleActions.executeInConsole(
      '.rs.writeUiPref("disabled_aria_live_announcements", list("screen_reader_not_enabled"))');
    await expect.poll(() => page.evaluate(() =>
      window.rstudio?.prefs.disabledAriaLiveAnnouncements?.get() as unknown as string[]))
      .toContain('screen_reader_not_enabled');

    await recordAnnouncements(page);
  });

  test.beforeEach(async ({ rstudioPage: page }) => {
    // every test builds on the plot history the ggplot2 test starts
    test.skip(missingPackages.length > 0, `Missing: ${missingPackages.join(', ')}`);
    await clearAnnouncements(page);
  });

  test.afterAll(async () => {
    await consoleActions.executeInConsole('.rs.removePref("disabled_aria_live_announcements")');
    await consoleActions.executeInConsole('try(while (dev.cur() > 1) dev.off(), silent = TRUE)');
  });

  test('a ggplot2 plot uses its author alt text', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      'print(ggplot2::ggplot(mtcars, ggplot2::aes(mpg, wt)) + ggplot2::geom_point() + ' +
      'ggplot2::labs(alt = "Weight falls as fuel economy rises"))');

    const expected = 'Plot 1 of 1: Weight falls as fuel economy rises';
    await expectPlotAlt(page, expected);
    await expectAnnounced(page, expected);
  });

  test('a later base plot does not inherit the earlier alt text', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole('plot(1:10)');

    await expectPlotAlt(page, 'Plot 2 of 2');
    await expectAnnounced(page, 'Plot 2 of 2');
  });

  test('moving through the history announces the plot shown', async ({ rstudioPage: page }) => {
    await plotsPane.tab.click();
    await plotsPane.previousPlotBtn.click();

    const expected = 'Plot 1 of 2: Weight falls as fuel economy rises';
    await expectPlotAlt(page, expected);
    await expectAnnounced(page, expected);
  });

  test('redrawing the same plot is not announced', async ({ rstudioPage: page }) => {
    const img = plotImage(page);
    const src = await img.getAttribute('src');

    await plotsPane.tab.click();
    await plotsPane.refreshPlotBtn.click();

    // the refresh draws a new image, so this proves a new plots state arrived
    await expect(img).not.toHaveAttribute('src', src ?? '', { timeout: TIMEOUTS.fileOpen });
    await expect(img).toHaveAttribute('alt', 'Plot 1 of 2: Weight falls as fuel economy rises');
    await expectNoPlotAnnouncement(page);
  });

  // e.g. a ggplot2 plot whose build is slow enough for the blank page to be
  // shown first
  test('alt text drawn after the plot is shown is announced', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole('plot(1:3)');
    await expectPlotAlt(page, 'Plot 3 of 3');
    await expectAnnounced(page, 'Plot 3 of 3');

    await consoleActions.executeInConsole(
      'grid::grid.draw(structure(grid::rectGrob(width = 0.1, height = 0.1), ' +
      '`alt-label` = "Three points"))');

    const expected = 'Plot 3 of 3: Three points';
    await expectPlotAlt(page, expected);
    await expectAnnounced(page, expected);
  });

  test('the announcement can be turned off', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '.rs.writeUiPref("disabled_aria_live_announcements", list("plot_changed"))');
    await consoleActions.executeInConsole('plot(1:5)');

    await expectPlotAlt(page, 'Plot 4 of 4');
    await expectNoPlotAnnouncement(page);
  });
});
