import type { FrameLocator } from '@playwright/test';
import { test, expect } from '@fixtures/a11y.fixture';
import { scanA11y, violationSummary } from '@utils/a11y';
import { withFilesTabsetTab } from '@utils/a11y-tabs';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

const HELP_TAB = '#rstudio_workbench_tab_help';
const HELP_FRAME = '#rstudio_help_frame';
const HOME_PATH = '/help/doc/home/';

const LINK_GROUPS = {
  'R Resources': [
    'Learning R Online',
    'CRAN Task Views',
    'R on StackOverflow',
    'Getting Help with R',
  ],
  'RStudio': [
    'Posit Support',
    'Posit Community Forum for the RStudio IDE',
    'Posit Cheat Sheets',
    'RStudio Packages',
    'Posit Products',
  ],
  'Manuals': [
    'An Introduction to R',
    'The R Language Definition',
    'Writing R Extensions',
    'R Installation and Administration',
    'R Data Import/Export',
    'R Internals',
  ],
  'Reference': [
    'Packages',
    'Search Engine & Keywords',
  ],
  'Miscellaneous Material': [
    'About R',
    'Authors',
    'Resources',
    'License',
    'FAQ',
    'Thanks',
    'NEWS',
    'User Manuals',
    'Technical papers',
  ],
};

/** axe doesn't report links that look like a list but aren't marked up as one. */
async function expectLinkGroupsAreLists(home: FrameLocator): Promise<void> {
  await expect(home.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(home.getByRole('heading', { level: 2 })).toHaveText(Object.keys(LINK_GROUPS));
  await expect(home.getByRole('list')).toHaveCount(Object.keys(LINK_GROUPS).length);
  for (const [heading, links] of Object.entries(LINK_GROUPS)) {
    const list = home.getByRole('heading', { name: heading, exact: true })
      .locator('xpath=following-sibling::*[1]');
    // An explicit role, because Safari ignores the implicit one on a list
    // without bullets.
    await expect(list, `list after "${heading}"`).toHaveAttribute('role', 'list');
    await expect(list.getByRole('listitem')).toHaveCount(links.length);
    await expect(list.getByRole('listitem').getByRole('link')).toHaveText(links);
  }
}

/**
 * The initial state with the Help pane shown in place of Files, on its home
 * page (Help > R Help, the pane's house button). Showing home adds it to the
 * persisted help history; no other state shows Help, so that needs no restore.
 */
test('help home page has no accessibility violations', { tag: ['@a11y', '@server_only'] },
  async ({ a11yPage: page }, testInfo) => {
    const results = await withFilesTabsetTab(page, HELP_TAB,
      () => executeCommand(page, 'activateHelp'),
      async () => {
        // Help is built on first use and then shows a page from its history.
        // Let that load first, so the navigation waited on below is helpHome's
        // and the scan isn't run on a page about to be replaced.
        await page.waitForFunction((selector) => {
          const doc = document.querySelector<HTMLIFrameElement>(selector)?.contentDocument;
          return doc?.location.href.includes('/help/') === true && doc.readyState === 'complete';
        }, HELP_FRAME, { timeout: TIMEOUTS.fileOpen });
        // helpHome navigates even when the pane is already on home (it reloads).
        const homeNavigated = page.waitForEvent('framenavigated', {
          predicate: (frame) => frame.parentFrame() === page.mainFrame() && frame.url().includes(HOME_PATH),
          timeout: TIMEOUTS.fileOpen,
        });
        // Awaited below; this keeps a helpHome failure from also surfacing as
        // an unhandled rejection.
        homeNavigated.catch(() => {});
        await executeCommand(page, 'helpHome');
        const frame = await homeNavigated;
        await frame.waitForLoadState('load', { timeout: TIMEOUTS.fileOpen });
        const home = page.frameLocator(HELP_FRAME);
        await expect(home.getByRole('heading', { name: 'Manuals' }))
          .toBeVisible({ timeout: TIMEOUTS.fileOpen });
        const scan = await scanA11y(page, testInfo);
        await expectLinkGroupsAreLists(home);
        return scan;
      });
    expect(violationSummary(results)).toEqual([]);
  });
