// Toolbars: buttons meet WCAG 2.5.8 Target Size (Minimum) (#19786).
//
// Toolbar buttons were 21px tall and as narrow as 14px (split buttons'
// arrows 5x21), and the Files breadcrumb's buttons 20px wide. axe reports
// most as Needs Review rather than violations, since they have
// tabindex=-1, so the scans fail on either result.

import AxeBuilder from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { expectNoFindings } from '@utils/a11y';
import { executeCommand } from '@utils/commands';
import { closeAndDeleteSandboxFiles, writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';

const ENVIRONMENT_PANEL = '#rstudio_workbench_panel_environment';
const FILES_PANEL = '#rstudio_workbench_panel_files';
const CONSOLE_PANEL = '#rstudio_workbench_panel_console';
const MAIN_TOOLBAR = '[role="toolbar"][aria-label="Main"]';

// Buttons the scan has to have measured, as they appear in axe's selector
// or HTML for the node. Refresh options is the menu half of Environment's
// split refresh button.
const EXPECTED_TARGETS = [
  '#rstudio_tb_loadworkspace',
  '#rstudio_mb_import_dataset',
  '#rstudio_mb_refresh_opts',
  '#rstudio_tb_newfolder',
  'Go to directory',
  '#rstudio_tb_consoleclear',
];

// Open and its recent-files menu, a split button
const EXPECTED_MAIN_TARGETS = ['#rstudio_tb_opensourcedoc', '#rstudio_open_mru_menubutton'];

// Search boxes in the main toolbar and in a pane toolbar. Typing shows a
// clear button, whose 11px icon sits in a 24px target that reaches past the
// 18px box. While that button was 11x11, axe failed it and the input under it.
// A rebuilt Environment pane's search box has an id that only starts with this.
const SEARCH_WIDGETS = [
  '#rstudio_code_search_widget',
  `${ENVIRONMENT_PANEL} [id^="rstudio_sw_environment"]`,
];
// Help's Find in Topic, a FindTextBox, which lays out its input differently.
// It shows once the Help pane has a topic.
const FIND_IN_TOPIC = '[id^="rstudio_sw_help_find_in_topic"]';
// Text no file, function or object matches, so no suggestion list opens
const NO_MATCH_TEXT = 'zqxjzqxj';

function expectScanned(results: AxeResults, targets: string[]): void {
  const scanned = [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => `${node.target.join(' ')} ${node.html}`);
  for (const target of targets) {
    expect(scanned.filter((node) => node.includes(target)), `${target} scanned`).toHaveLength(1);
  }
}

function scannedHtml(results: AxeResults): string[] {
  return [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => node.html);
}

// Checks search boxes on Windows, where only Desktop runs, so axe runs in legacy
// mode, in the page itself. axe only measures against buttons that happen to be
// above an input, so the input's center is also checked against its toolbar's top
// edge: 12px from there keeps a 24px circle clear of any button in the row above.
async function expectWindowsSearchSpacing(page: Page, widgets: string[]): Promise<void> {
  for (const widget of widgets) {
    // A first focus stretches the input across its box by padding it.
    const input = page.locator(`${widget} input`);
    await input.focus();
    const inputBox = await input.boundingBox();
    const searchBox = await page.locator(`${widget} .search`).boundingBox();
    expect(inputBox, `${widget} input`).not.toBeNull();
    expect(searchBox, `${widget} box`).not.toBeNull();
    expect(inputBox!.width, `${widget} focused input spans its box`)
      .toBeGreaterThanOrEqual(searchBox!.width - 1);

    const clearance = await input.evaluate((el) => {
      const toolbar = el.closest('[role="toolbar"]');
      const r = el.getBoundingClientRect();
      return toolbar ? r.top + r.height / 2 - toolbar.getBoundingClientRect().top : null;
    });
    expect(clearance, `${widget} toolbar`).not.toBeNull();
    expect(clearance!, `${widget} input center below the toolbar's top edge`)
      .toBeGreaterThanOrEqual(12);
  }

  const axe = new AxeBuilder({ page }).setLegacyMode().withRules(['target-size']);
  for (const widget of widgets)
    axe.include(`${widget} input`);
  const results = await axe.analyze();
  expect(scannedHtml(results).filter((html) => html.startsWith('<input')), 'inputs scanned')
    .toHaveLength(widgets.length);
  expectNoFindings(results);
}

// Corners of a search box's clear button that a click doesn't reach, as when
// a toolbar clips the button. axe goes by the button's box, so it misses this.
async function unclickableCorners(page: Page, widget: string): Promise<string[]> {
  return page.locator(`${widget} button`).evaluate((button) => {
    const r = button.getBoundingClientRect();
    const corners: [string, number, number][] = [
      ['top left', r.left + 0.5, r.top + 0.5],
      ['top right', r.right - 0.5, r.top + 0.5],
      ['bottom left', r.left + 0.5, r.bottom - 0.5],
      ['bottom right', r.right - 0.5, r.bottom - 0.5],
    ];
    return corners
      .filter(([, x, y]) => !button.contains(document.elementFromPoint(x, y)))
      .map(([name]) => name);
  });
}

test.describe('Toolbar target size (#19786)', () => {
  // axe opens a page of its own to merge its results, which Desktop's CDP
  // connection to Electron refuses (Target.createTarget: Not supported).
  test('Environment, Files and Console toolbar buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await executeCommand(page, 'activateEnvironment');
    await executeCommand(page, 'activateFiles');
    // After an earlier test rebuilds a pane, its buttons no longer have
    // exactly these ids, only ids that start with them.
    await expect(page.locator(`${ENVIRONMENT_PANEL} [id^="rstudio_tb_loadworkspace"]`)).toBeVisible();
    await expect(page.locator(`${FILES_PANEL} [id^="rstudio_tb_newfolder"]`)).toBeVisible();

    // The file list has its own scan (files_list_target_size.test.ts).
    const results = await new AxeBuilder({ page })
      .include(ENVIRONMENT_PANEL)
      .include(FILES_PANEL)
      .include(CONSOLE_PANEL)
      .exclude(`${FILES_PANEL} [role="table"]`)
      .exclude(`${ENVIRONMENT_PANEL} [role="table"]`)
      .withRules(['target-size'])
      .analyze();

    expectScanned(results, EXPECTED_TARGETS);
    expectNoFindings(results);
  });

  test('Main toolbar buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await expect(page.locator('#rstudio_open_mru_menubutton')).toBeVisible();

    const results = await new AxeBuilder({ page })
      .include(MAIN_TOOLBAR)
      .withRules(['target-size'])
      .analyze();

    expectScanned(results, EXPECTED_MAIN_TARGETS);
    expectNoFindings(results);
  });

  test('Search boxes\' clear buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await executeCommand(page, 'activateEnvironment');
    try {
      for (const widget of SEARCH_WIDGETS) {
        await page.locator(`${widget} input`).pressSequentially(NO_MATCH_TEXT);
        await expect(page.locator(`${widget} button`)).toBeVisible();
      }

      const results = await new AxeBuilder({ page })
        .include(SEARCH_WIDGETS[0])
        .include(SEARCH_WIDGETS[1])
        .withRules(['target-size'])
        .analyze();
      const scanned = scannedHtml(results);
      expect(scanned.filter((html) => html.startsWith('<input')), 'inputs scanned')
        .toHaveLength(SEARCH_WIDGETS.length);
      expect(
        scanned.filter((html) => html.includes('rstudio-ImageButton')),
        'clear buttons scanned',
      ).toHaveLength(SEARCH_WIDGETS.length);
      expectNoFindings(results);
      for (const widget of SEARCH_WIDGETS)
        expect(await unclickableCorners(page, widget), `${widget} corners`).toEqual([]);

      // Windows lifts search boxes 1px. The clear buttons are moved back down so
      // the 24px main toolbar doesn't clip them, and the inputs reach 2px lower so
      // they keep their spacing from the toolbar row above.
      await page.evaluate(() => document.body.classList.add('windows'));
      const windowsResults = await new AxeBuilder({ page })
        .include(SEARCH_WIDGETS[0])
        .include(SEARCH_WIDGETS[1])
        .withRules(['target-size'])
        .analyze();
      const windowsScanned = scannedHtml(windowsResults);
      expect(
        windowsScanned.filter((html) => html.startsWith('<input')),
        'inputs scanned with the windows class',
      ).toHaveLength(SEARCH_WIDGETS.length);
      expect(
        windowsScanned.filter((html) => html.includes('rstudio-ImageButton')),
        'clear buttons scanned with the windows class',
      ).toHaveLength(SEARCH_WIDGETS.length);
      expectNoFindings(windowsResults);
      for (const widget of SEARCH_WIDGETS) {
        expect(await unclickableCorners(page, widget), `${widget} corners, windows class`)
          .toEqual([]);
      }
      await page.evaluate(() => document.body.classList.remove('windows'));

      // The target's top row is above the visible box, and a click there clears it
      for (const widget of SEARCH_WIDGETS) {
        const box = await page.locator(`${widget} .search`).boundingBox();
        const target = await page.locator(`${widget} button`).boundingBox();
        expect(box, `${widget} box`).not.toBeNull();
        expect(target, `${widget} clear button`).not.toBeNull();
        const y = target!.y + 1;
        expect(y, `${widget} click point is above the box`).toBeLessThan(box!.y);
        await page.mouse.click(target!.x + target!.width / 2, y);
        await expect(page.locator(`${widget} input`), `${widget} cleared`).toHaveValue('');
      }
    } finally {
      // Logged only, so a cleanup problem can't hide the original error
      const warn = (what: string) => (err: Error) => console.warn(`${what}: ${err.message}`);
      await page.evaluate(() => document.body.classList.remove('windows'))
        .catch(warn('windows class not removed'));
      for (const widget of SEARCH_WIDGETS) {
        await page.locator(`${widget} input`).fill('')
          .catch(warn(`${widget} search box not emptied`));
      }
      await page.keyboard.press('Escape').catch(warn('Escape not pressed'));
    }
  });

  // Environment's search box sits under the List/Grid view menu, and the
  // Windows-only 1px lift left it 23px of clear space from that menu instead of
  // 24px. Find in Topic fails the same way when a button is above it. Help is
  // activated last, as it may share a tabset with Environment.
  test('Search boxes keep 24px spacing on Windows', { tag: '@windows_only' }, async ({
    rstudioPage: page,
  }) => {
    await expect(page.locator('body.windows'), 'body has the windows class').toHaveCount(1);
    try {
      await executeCommand(page, 'activateEnvironment');
      await expectWindowsSearchSpacing(page, SEARCH_WIDGETS);

      await new ConsolePaneActions(page).executeInConsole('help("mean")', { wait: true });
      await executeCommand(page, 'activateHelp');
      await expect(page.locator(`${FIND_IN_TOPIC} input`)).toBeVisible();
      await expectWindowsSearchSpacing(page, [FIND_IN_TOPIC]);
    } finally {
      // Logged only, so a cleanup problem can't hide the original error
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        .catch((err: Error) => console.warn(`search box not blurred: ${err.message}`));
    }
  });

  // Only this test needs a sandbox, whose setup changes R's working directory
  test.describe('Windows search suggestions', () => {
    const sandbox = useSuiteSandbox();

    // The inputs' 2px bottom padding moved SuggestBox's anchor, the input's bottom
    // edge, 2px lower; on Windows the search widgets' suggestion popups take it back.
    test('Search suggestions open 1px below the box on Windows', { tag: '@windows_only' }, async ({
      rstudioPage: page,
    }) => {
      const file = 'search_popup_offset.R';
      const fn = 'searchPopupOffsetFn';
      const widget = SEARCH_WIDGETS[0];
      const input = page.locator(`${widget} input`);
      const popup = page.locator('.gwt-SuggestBoxPopup');
      try {
        await writeAndOpenFile(page, sandbox.dir, file, `${fn} <- function() 1`);
        await input.pressSequentially(fn);
        await expect(popup).toBeVisible();

        const box = await page.locator(`${widget} .search`).boundingBox();
        const list = await popup.boundingBox();
        expect(box, 'search box').not.toBeNull();
        expect(list, 'suggestion popup').not.toBeNull();
        // 1px, give or take rounding at fractional scales; it was 3px before the fix
        const gap = list!.y - (box!.y + box!.height);
        expect(gap, 'gap below the search box').toBeGreaterThan(0);
        expect(gap, 'gap below the search box').toBeLessThan(2);
      } finally {
        // Logged only, so a cleanup problem can't hide the original error
        const warn = (what: string) => (err: Error) => console.warn(`${what}: ${err.message}`);
        await input.fill('').catch(warn('search box not emptied'));
        await page.keyboard.press('Escape').catch(warn('Escape not pressed'));
        await closeAndDeleteSandboxFiles(page, sandbox.dir, [file])
          .catch(warn(`${file} not closed and deleted`));
      }
    });
  });
});
