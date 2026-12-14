// Small buttons and help (?) buttons meet WCAG 2.5.8 Target Size (Minimum)
// (#20026).
//
// Small buttons (SmallButton) were 18.5px tall, such as Add, Remove, Up and
// Down beside Global Options > Packages' secondary repositories, 2px apart.
// Help buttons were their bare 16px icon, 16x19.5. Both are now 24px, and the
// fixed-height bars that hold small buttons were checked to still fit them.

import AxeBuilder from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import type { Locator, Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import {
  DIALOG_BOX,
  PACKAGES_MANAGEMENT_PANEL,
  PACKAGES_TAB,
  PYTHON_PANEL,
  PYTHON_TAB,
  openGlobalOptions,
} from '@pages/global_options.page';
import { expectNoFindings } from '@utils/a11y';
import { dismissAllModals, executeCommand } from '@utils/commands';

// Help buttons' class is set as is, not obfuscated like a CssResource class
const HELP_BUTTON = 'rstudio-HelpButton';
const PYTHON_HELP = '#rstudio_tbb_help_python_path';
// Small buttons beside the secondary repositories list
const REPO_BUTTONS = ['Add...', 'Remove...', 'Up', 'Down'];
const HELP_PANEL = '#rstudio_workbench_panel_help';
const FIND_IN_TOPIC = '[id^="rstudio_sw_help_find_in_topic"]';
const TOPIC_NAV_NAMES = /^Find (next|previous)/;
const SOURCE_PANEL = "[class*='rstudio_source_panel']";
const SOURCE_FIND_INPUT = `${SOURCE_PANEL} .rstudio-find-replace-find-input`;
const SOURCE_FIND_CLOSE = `${SOURCE_PANEL} button[aria-label='Close find and replace']`;

async function scanTargetSize(page: Page, include: string): Promise<AxeResults> {
  return new AxeBuilder({ page }).include(include).withRules(['target-size']).analyze();
}

function scannedHtml(results: AxeResults): string[] {
  return [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => node.html);
}

// Checks that axe measured one button with each name. axe's HTML for a node is
// cut short, before a small button's label, so each node is looked up by its selector.
async function expectScannedButtons(
  page: Page,
  results: AxeResults,
  names: string[],
): Promise<void> {
  const selectors = [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => node.target[0] as string);
  const scanned = await page.evaluate((sels) => sels.map((sel) => {
    const el = document.querySelector(sel);
    return el?.tagName === 'BUTTON' ? (el as HTMLElement).innerText.trim() : null;
  }), selectors);
  for (const name of names)
    expect(scanned.filter((text) => text === name), `${name} scanned`).toHaveLength(1);
}

function expectHelpButtonScanned(results: AxeResults): void {
  expect(scannedHtml(results).filter((html) => html.includes(HELP_BUTTON)), 'help button scanned')
    .toHaveLength(1);
}

// Points 0.5px inside each edge's midpoint that a click doesn't reach, as when a
// fixed-height bar clips the button. axe goes by the button's box, so it misses
// this. Corners aren't checked: hit-testing follows the buttons' rounded corners.
async function unclickableEdges(button: Locator): Promise<string[]> {
  return button.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const edges: [string, number, number][] = [
      ['top', cx, r.top + 0.5],
      ['bottom', cx, r.bottom - 0.5],
      ['left', r.left + 0.5, cy],
      ['right', r.right - 0.5, cy],
    ];
    return edges
      .filter(([, x, y]) => !el.contains(document.elementFromPoint(x, y)))
      .map(([name]) => name);
  });
}

async function expect24pxTargets(buttons: Locator[]): Promise<void> {
  for (const button of buttons) {
    const label = (await button.getAttribute('aria-label')) ?? (await button.innerText()).trim();
    const box = await button.boundingBox();
    expect(box, `${label} box`).not.toBeNull();
    expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(24);
    expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(24);
    expect(await unclickableEdges(button), `${label} edges`).toEqual([]);
  }
}

// axe opens a page of its own to merge its results, which Desktop's CDP
// connection to Electron refuses (Target.createTarget: Not supported).
test.describe('Small and help button target size (#20026)', () => {
  test.describe('Global Options', () => {
    test.afterEach(async ({ rstudioPage: page }) => {
      if (await page.locator(DIALOG_BOX).count() > 0) {
        await dismissAllModals(page);
        await page.waitForSelector(DIALOG_BOX, { state: 'detached', timeout: 10000 });
      }
    });

    test('Packages buttons are 24px targets', { tag: '@server_only' }, async ({
      rstudioPage: page,
    }) => {
      await openGlobalOptions(page);
      await page.locator(PACKAGES_TAB).click();
      await expect(page.locator(`${PACKAGES_MANAGEMENT_PANEL} .${HELP_BUTTON}`)).toBeVisible();

      const results = await scanTargetSize(page, PACKAGES_MANAGEMENT_PANEL);
      await expectScannedButtons(page, results, REPO_BUTTONS);
      expectHelpButtonScanned(results);
      expectNoFindings(results);
    });

    test('Python\'s help button is a 24px target', { tag: '@server_only' }, async ({
      rstudioPage: page,
    }) => {
      await openGlobalOptions(page);
      await page.locator(PYTHON_TAB).click();
      await expect(page.locator(PYTHON_HELP)).toBeVisible();

      const results = await scanTargetSize(page, PYTHON_PANEL);
      expectHelpButtonScanned(results);
      expectNoFindings(results);
    });
  });

  test('Help\'s Find in Topic buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await new ConsolePaneActions(page).executeInConsole('help("mean")', { wait: true });
    await executeCommand(page, 'activateHelp');
    const input = page.locator(`${FIND_IN_TOPIC} input`);
    try {
      // The < and > buttons show once the topic has a match. Short labels like
      // these are what the small buttons' 24px minimum width is for.
      await input.pressSequentially('mean');
      const buttons = page.locator(HELP_PANEL).getByRole('button', { name: TOPIC_NAV_NAMES });
      await expect(buttons).toHaveCount(2);
      await expect(buttons.first()).toBeVisible();
      await expect24pxTargets([buttons.nth(0), buttons.nth(1)]);
    } finally {
      // Logged only, so a cleanup problem can't hide the original error
      await input.fill('')
        .catch((err: Error) => console.warn(`find box not emptied: ${err.message}`));
    }
  });

  // The find bars' close (x) buttons were 21x17.5 (Console) and 9x15.5 (Source),
  // 2px below their pane toolbar's 24px buttons.
  test('Find in Console fits its 24px buttons', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    const pane = new ConsolePaneActions(page).consolePane;
    if (!await pane.findBar.isVisible())
      await pane.findBtn.click();
    try {
      await expect(pane.findBar).toBeVisible();
      await expect24pxTargets([
        pane.findBar.getByRole('button', { name: 'Next', exact: true }),
        pane.findBar.getByRole('button', { name: 'Prev', exact: true }),
        pane.findClose,
      ]);
    } finally {
      // Logged only, so a cleanup problem can't hide the original error
      await pane.findClose.click()
        .catch((err: Error) => console.warn(`find bar not closed: ${err.message}`));
    }
  });

  test('Source Find and Replace fits its 24px buttons', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    // Waits until the new document is the active one, so Find and Replace opens in it
    await new SourcePaneActions(page, new ConsolePaneActions(page)).newDocument('newSourceDoc');
    await executeCommand(page, 'findReplace');
    await expect(page.locator(SOURCE_FIND_INPUT)).toBeVisible();
    const bar = page.locator(SOURCE_PANEL);
    try {
      await expect24pxTargets([
        ...['Next', 'Prev', 'Replace']
          .map((name) => bar.getByRole('button', { name, exact: true })),
        page.locator(SOURCE_FIND_CLOSE),
      ]);
    } finally {
      // Logged only, so a cleanup problem can't hide the original error
      await page.locator(SOURCE_FIND_CLOSE).click()
        .catch((err: Error) => console.warn(`find bar not closed: ${err.message}`));
    }
  });
});
