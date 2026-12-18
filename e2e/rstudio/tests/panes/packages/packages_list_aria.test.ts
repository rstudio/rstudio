// Packages pane: the package list's table owns only rows and row groups.
//
// The list's scrollbars were given tabindex=-1 to take them out of the tab
// order, which made each one a focusable element inside the list's
// role="table", where axe reports it under aria-required-children. A
// scrollbar is hidden until the list overflows, so the test shrinks the
// window to show one. It is hidden for good where scrollbars overlay the
// content (macOS by default), so there is nothing to scan there.

import AxeBuilder from '@axe-core/playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { expectNoFindings } from '@utils/a11y';
import { TIMEOUTS } from '@utils/constants';
import { PACKAGES_PANEL, selectPackagesTab } from '@utils/packages-pane';

const FILES_TAB = '#rstudio_workbench_tab_files';
const PACKAGE_LIST = `${PACKAGES_PANEL} [role="table"]`;
// Short enough that the package list overflows its pane.
const WINDOW_HEIGHT = 400;

test.describe('Packages pane package list ARIA structure', () => {
  // Leave the Files tab showing, as later specs expect.
  test.afterAll(async ({ rstudioPage: page }) => {
    await page.locator(FILES_TAB).click().catch((err) => {
      console.warn(`[packages_list_aria] Files tab click failed: ${(err as Error).message}`);
    });
  });

  // axe opens a page of its own to merge its results, which Desktop's CDP
  // connection to Electron refuses (Target.createTarget: Not supported).
  test('the table has only allowed children', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    const scrollbarWidth = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;width:100px;height:100px;overflow:scroll';
      document.body.appendChild(probe);
      const width = probe.offsetWidth - probe.clientWidth;
      probe.remove();
      return width;
    });
    test.skip(scrollbarWidth === 0,
      'Scrollbars overlay the content here, so the list never shows its own scrollbars');

    await selectPackagesTab(page);
    const list = page.locator(PACKAGE_LIST);
    await expect(list.locator('input[type="checkbox"]').first())
      .toBeVisible({ timeout: TIMEOUTS.consoleReady });

    const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page.setViewportSize({ width: originalSize.width, height: WINDOW_HEIGHT });
    try {
      // The scrollbars are the elements that broke the rule, so one has to
      // be showing for the scan to cover them.
      await expect.poll(() => list.evaluate((table) =>
        Array.from(table.querySelectorAll('div[tabindex]'))
          .filter((el) => !el.closest('td') && el.checkVisibility()).length),
      { message: 'visible scrollbars in the list' }).toBeGreaterThanOrEqual(1);

      const results = await new AxeBuilder({ page })
        .include(PACKAGE_LIST)
        .withRules(['aria-required-children', 'aria-hidden-focus'])
        .analyze();

      const scanned = [...results.passes, ...results.violations, ...results.incomplete]
        .filter((rule) => rule.id === 'aria-required-children')
        .flatMap((rule) => rule.nodes)
        .filter((node) => node.html.includes('role="table"'));
      expect(scanned.length, 'list table checked by aria-required-children').toBe(1);

      expectNoFindings(results);
    } finally {
      await page.setViewportSize(originalSize);
    }
  });
});
