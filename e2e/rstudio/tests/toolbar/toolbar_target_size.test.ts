// Toolbars: buttons meet WCAG 2.5.8 Target Size (Minimum) (#19786).
//
// Toolbar buttons were 21px tall and as narrow as 14px, in a 22px row, the
// Files breadcrumb's project and "..." buttons were 20px wide, and split
// buttons' dropdown arrows were 5x21. axe-core's target-size rule reports
// most of these as Needs Review rather than violations, since the targets
// have tabindex=-1, so the scans fail on either result.

import AxeBuilder from '@axe-core/playwright';
import type { AxeResults, NodeResult } from 'axe-core';

import { test, expect } from '@fixtures/rstudio.fixture';

import { executeCommand } from '@utils/commands';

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

function describeNode(node: NodeResult): string {
  const messages = [...node.any, ...node.all, ...node.none].map((check) => check.message);
  return `${node.html.replace(/\s+/g, ' ').slice(0, 120)}: ${messages.join(' | ')}`;
}

function expectScanned(results: AxeResults, targets: string[]): void {
  const scanned = [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => `${node.target.join(' ')} ${node.html}`);
  for (const target of targets) {
    expect(scanned.filter((node) => node.includes(target)), `${target} scanned`).toHaveLength(1);
  }
}

function expectNoFindings(results: AxeResults): void {
  const failing = [...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map(describeNode);
  expect(failing, 'targets axe reports as violations or Needs Review').toEqual([]);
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
});
