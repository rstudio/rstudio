// Packages pane: the package list's checkboxes, names, and Website, Browse,
// and Remove buttons meet WCAG 2.5.8 Target Size (Minimum) (#19859).
//
// Rows were 20.5px, so neighboring rows' 13x13 checkboxes and 11px-wide icon
// buttons were closer than 24px, and the icon columns were 20px wide. axe
// reports tabindex=-1 targets as Needs Review rather than violations, so the
// scan fails on either result.

import AxeBuilder from '@axe-core/playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { expectNoFindings } from '@utils/a11y';
import { TIMEOUTS } from '@utils/constants';
import { PACKAGES_PANEL, selectPackagesTab } from '@utils/packages-pane';

const FILES_TAB = '#rstudio_workbench_tab_files';
const PACKAGE_LIST = `${PACKAGES_PANEL} [role="table"]`;

// The sizes and spacings are exactly 24px by design, and at a fractional
// display scale their measured differences can fall a hair short.
const TOLERANCE = 0.01;

interface Point {
  x: number;
  y: number;
}

interface Row {
  // Centers of the row's checkbox and buttons, left to right.
  controls: Point[];
  // Sizes of the Website, Browse, and Remove buttons the row has.
  actions: { width: number; height: number }[];
}

test.describe('Packages pane package list target size (#19859)', () => {
  // Leave the Files tab showing, as later specs expect.
  test.afterAll(async ({ rstudioPage: page }) => {
    await page.locator(FILES_TAB).click().catch((err) => {
      console.warn(`[packages_list_target_size] Files tab click failed: ${(err as Error).message}`);
    });
  });

  // axe opens a page of its own to merge its results, which Desktop's CDP
  // connection to Electron refuses (Target.createTarget: Not supported).
  test('checkboxes, names, and row buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await selectPackagesTab(page);
    const list = page.locator(PACKAGE_LIST);
    await expect(list.locator('input[type="checkbox"]').nth(2))
      .toBeVisible({ timeout: TIMEOUTS.consoleReady });

    const results = await new AxeBuilder({ page })
      .include(PACKAGE_LIST)
      .withRules(['target-size'])
      .analyze();

    // The scan has to have measured the targets this test is about.
    const scanned = [...results.passes, ...results.violations, ...results.incomplete]
      .flatMap((rule) => rule.nodes)
      .map((node) => node.html);
    expect(scanned.filter((html) => html.includes('type="checkbox"')).length,
      'row checkboxes scanned').toBeGreaterThanOrEqual(3);
    expect(scanned.filter((html) => html.startsWith('<button')).length,
      'row buttons scanned').toBeGreaterThanOrEqual(3);

    expectNoFindings(results);

    // Measure the spacing too, so the test doesn't rest on what axe treats
    // as a target. Centers must be at least 24px apart between the controls
    // of each row that has all three buttons, and between neighboring rows'
    // checkboxes; a row's other controls share its checkbox's row height.
    const rows: Row[] = await list.locator('tr').evaluateAll((trs) =>
      trs
        .filter((tr) => tr.querySelector('input[type="checkbox"]'))
        .map((tr) => {
          const center = (el: Element) => {
            const rect = el.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          };
          // The Website, Browse, and Remove columns are the row's last three
          // cells; a cell is empty when the package lacks that action.
          const actionCells = Array.from((tr as HTMLTableRowElement).cells).slice(-3);
          return {
            controls: Array.from(tr.querySelectorAll('input[type="checkbox"], button')).map(center),
            actions: actionCells.flatMap((cell) => {
              const rect = cell.querySelector('button')?.getBoundingClientRect();
              return rect ? [{ width: rect.width, height: rect.height }] : [];
            }),
          };
        }));

    // Any package with all three actions will do, so the test doesn't depend
    // on which packages the session has installed.
    const fullRows = rows.filter((row) => row.actions.length === 3);
    expect(fullRows.length, 'rows with Website, Browse, and Remove buttons')
      .toBeGreaterThanOrEqual(1);
    for (const row of fullRows) {
      const gaps = row.controls.slice(1).map((point, i) => point.x - row.controls[i].x);
      expect(Math.min(...gaps), 'closest controls in a row (px)')
        .toBeGreaterThanOrEqual(24 - TOLERANCE);

      // The buttons fill their cells above the 1px row border, rather than
      // only being spaced 24px apart.
      for (const action of row.actions) {
        expect(action.width, 'row button width (px)').toBeGreaterThanOrEqual(24 - TOLERANCE);
        expect(action.height, 'row button height (px)').toBeGreaterThanOrEqual(23 - TOLERANCE);
      }
    }

    const rowGaps = rows.slice(1).map((row, i) => row.controls[0].y - rows[i].controls[0].y);
    expect(Math.min(...rowGaps), 'closest rows (px)').toBeGreaterThanOrEqual(24 - TOLERANCE);
  });
});
