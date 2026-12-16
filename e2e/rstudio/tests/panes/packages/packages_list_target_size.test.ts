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
import { PACKAGES_PANEL, packageRow, selectPackagesTab } from '@utils/packages-pane';

const FILES_TAB = '#rstudio_workbench_tab_files';
const PACKAGE_LIST = `${PACKAGES_PANEL} [role="table"]`;

interface Point {
  x: number;
  y: number;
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
    // as a target: each row's controls, and each control and the one below
    // it, must have centers at least 24px apart.
    const rows: Point[][] = await list.locator('tr').evaluateAll((trs) =>
      trs
        .filter((tr) => tr.querySelector('input[type="checkbox"]'))
        .map((tr) =>
          Array.from(tr.querySelectorAll('input[type="checkbox"], button')).map((el) => {
            const rect = el.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          })));

    const fullRows = rows.filter((row) => row.length >= 4);
    expect(fullRows.length, 'rows with Website, Browse, and Remove buttons')
      .toBeGreaterThanOrEqual(1);
    for (const row of fullRows) {
      const gaps = row.slice(1).map((point, i) => point.x - row[i].x);
      expect(Math.min(...gaps), 'closest controls in a row (px)').toBeGreaterThanOrEqual(24);
    }

    // Website, Browse, and Remove fill their cells above the 1px row border,
    // rather than only being spaced 24px apart.
    // DBI can be installed in more than one library, each with its own row.
    const dbiRow = packageRow(page, 'DBI').first();
    for (const name of ['Open DBI website', 'Browse DBI', 'Remove DBI']) {
      const box = await dbiRow.getByRole('button', { name, exact: true }).boundingBox();
      expect(box?.width, `${name} width (px)`).toBeGreaterThanOrEqual(24);
      expect(box?.height, `${name} height (px)`).toBeGreaterThanOrEqual(23);
    }

    const rowGaps = rows.slice(1).map((row, i) => row[0].y - rows[i][0].y);
    expect(Math.min(...rowGaps), 'closest rows (px)').toBeGreaterThanOrEqual(24);
  });
});
