// File dialogs: the path breadcrumb's links and its "Go to project
// directory" and "Go to directory" buttons meet WCAG 2.5.8 Target Size
// (Minimum) (#19786). The Files pane's breadcrumb had been made 24px tall,
// but the dialogs' was 20px, with 22px links.
//
// A path too long for the breadcrumb is scrolled to its end. That scroll ran
// before the project button had taken its space, so the current folder's
// last 24px were hidden behind the buttons, where axe also counted it as
// covering the project button.

import AxeBuilder from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import type { Locator, Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsoleChecked } from '@pages/console_pane.page';
import { expectNoFindings } from '@utils/a11y';
import { executeCommand, openProject } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { OPEN_FILE_DIALOG } from '@utils/file-dialogs';
import { heredoc } from '@utils/heredoc';
import { closeProjectIfOpen } from '@utils/project';
import { rPathLiteral } from '@utils/r';
import { useSuiteSandbox } from '@utils/sandbox';

const PROJECT_NAME = 'FileDialogBreadcrumbTargetSize';
// Folders above the project, so the path overflows the dialog's 452px of
// breadcrumb whatever the sandbox path is (it can be as short as /tmp on an
// external server). With the project folder they take about 670px.
const OVERFLOW_PARENTS = [
  'breadcrumb-overflow-parent-folder-one',
  'breadcrumb-overflow-parent-folder-two',
].join('/');

async function closeDialog(page: Page, dialog: Locator): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: TIMEOUTS.fileOpen });
}

function scannedNodes(results: AxeResults): string[] {
  return [...results.passes, ...results.violations, ...results.incomplete]
    .flatMap((rule) => rule.nodes)
    .map((node) => node.html);
}

test.describe('File dialog breadcrumb target size (#19786)', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page).catch((err) => {
      console.warn(
        `[file_dialog_breadcrumb_target_size] project close failed: ${(err as Error).message}`,
      );
    });
  });

  // axe opens a page of its own to merge its results, which Desktop's CDP
  // connection to Electron refuses (Target.createTarget: Not supported).
  test(
    'Open File dialog breadcrumb links and buttons are 24px targets',
    { tag: '@server_only' },
    async ({ rstudioPage: page }) => {
      test.setTimeout(180_000);

      // The "Go to project directory" button shows only while a project is open.
      const projectDir = `${sandbox.dir}/${OVERFLOW_PARENTS}/${PROJECT_NAME}`.replace(/\\/g, '/');
      const rprojPath = `${projectDir}/${PROJECT_NAME}.Rproj`;
      await executeInConsoleChecked(
        page,
        heredoc`
          {
            stopifnot(dir.create(${rPathLiteral(projectDir)}, recursive = TRUE))
            writeLines("Version: 1.0", ${rPathLiteral(rprojPath)})
          }
        `,
        { timeout: 60000 },
      );
      await openProject(page, rprojPath);

      const dialog = page.locator(OPEN_FILE_DIALOG);
      let results: AxeResults;
      let crumbs: { overflow: number; hiddenPx: number };
      try {
        await executeCommand(page, 'openSourceDoc');
        await expect(dialog.locator('[aria-current="location"]'))
          .toBeVisible({ timeout: TIMEOUTS.fileOpen });
        crumbs = await dialog.getByRole('navigation').evaluate((nav) => {
          const current = nav.querySelector('[aria-current="location"]')!;
          return {
            overflow: nav.scrollWidth - nav.clientWidth,
            hiddenPx: current.getBoundingClientRect().right - nav.getBoundingClientRect().right,
          };
        });
        results = await new AxeBuilder({ page })
          .include(OPEN_FILE_DIALOG)
          .withRules(['target-size'])
          .analyze();
      } catch (err) {
        // Logged only, so a close problem can't hide the original error.
        await closeDialog(page, dialog).catch((closeErr: Error) =>
          console.warn(`Open File dialog not closed: ${closeErr.message}`));
        throw err;
      }
      await closeDialog(page, dialog);

      // The breadcrumb scrolls, so the end of the path has to be scrolled into view.
      expect(crumbs.overflow, 'breadcrumb overflows').toBeGreaterThan(0);
      // Not even by a fraction of a pixel: the bar scrolls by whole pixels, and
      // axe counts any overlap as covering the project button (#19875).
      expect(crumbs.hiddenPx, 'current folder hidden behind the buttons (px)')
        .toBeLessThanOrEqual(0);

      const scanned = scannedNodes(results);
      expect(scanned.filter((html) => html.includes('title="Go to project directory"')),
        'Go to project directory scanned').toHaveLength(1);
      expect(scanned.filter((html) => html.includes('title="Go to directory"')),
        'Go to directory scanned').toHaveLength(1);
      expect(scanned.filter((html) => html.includes('role="link"')).length,
        'breadcrumb links scanned').toBeGreaterThanOrEqual(2);
      expectNoFindings(results);
    },
  );
});
