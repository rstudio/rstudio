// Git pane: the changelist's sort headers, staging checkboxes, and
// go-to-change buttons meet WCAG 2.5.8 Target Size (Minimum) (#19786). axe
// reports tabindex=-1 targets as Needs Review, so the scan fails on that too,
// and it skips the role=checkbox images, so their spacing is measured here.

import AxeBuilder from '@axe-core/playwright';
import type { NodeResult } from 'axe-core';

import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole } from '@pages/console_pane.page';
import { executeCommand, openProject } from '@utils/commands';
import { heredoc } from '@utils/heredoc';
import { closeProjectIfOpen } from '@utils/project';
import { rPathLiteral } from '@utils/r';
import { useSuiteSandbox } from '@utils/sandbox';

const GIT_PANEL = '#rstudio_workbench_panel_git';
const PROJECT_NAME = 'GitChangelistTargetSize';

function describeNode(node: NodeResult): string {
  const messages = [...node.any, ...node.all, ...node.none].map((check) => check.message);
  return `${node.html.replace(/\s+/g, ' ').slice(0, 120)}: ${messages.join(' | ')}`;
}

test.describe('Git changelist target size (#19786)', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page).catch((err) => {
      console.warn(`[changelist_target_size] project close failed: ${(err as Error).message}`);
    });
  });

  // axe opens a page of its own to merge its results, which Desktop's CDP
  // connection to Electron refuses (Target.createTarget: Not supported).
  test('sort headers, checkboxes, and go-to-change buttons are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    test.setTimeout(180_000);

    const projectDir = `${sandbox.dir}/${PROJECT_NAME}`.replace(/\\/g, '/');
    const rprojPath = `${projectDir}/${PROJECT_NAME}.Rproj`;

    // Untracked files give the changelist several adjacent rows. A .gitignore
    // that already ignores .Rproj.user leaves RStudio nothing to add to it on
    // project open, so the first status lists every file.
    await executeInConsole(
      page,
      heredoc`
        {
          stopifnot(dir.create(${rPathLiteral(projectDir)}, recursive = TRUE))
          writeLines("Version: 1.0", ${rPathLiteral(rprojPath)})
          writeLines(".Rproj.user", file.path(${rPathLiteral(projectDir)}, ".gitignore"))
          for (f in c("a.R", "b.R", "c.R"))
            writeLines("x <- 1", file.path(${rPathLiteral(projectDir)}, f))
          s <- system2("git", c("-C", shQuote(${rPathLiteral(projectDir)}), "init", "--quiet"))
          if (s != 0)
            stop("git init failed (exit status: ", s, ")")
        }
      `,
      { wait: true, timeout: 60000 },
    );

    await openProject(page, rprojPath);
    await executeCommand(page, 'activateVcs');
    const table = page.locator(GIT_PANEL).getByRole('table', { name: 'Changed files', exact: true });
    await expect(table.getByRole('checkbox', { name: 'Stage c.R', exact: true }))
      .toBeVisible({ timeout: 30000 });

    // A selected row also matches the base sheet's .cellTableSelectedRow
    // { height: auto }, so measure with one selected. CI builds obfuscate
    // class names, so the selection shows in the row's background instead.
    const rowBackground = (file: string) =>
      table.getByRole('row').filter({ hasText: file })
        .evaluate((row) => getComputedStyle(row).backgroundColor);
    const unselected = await rowBackground('a.R');
    await table.getByRole('row').filter({ hasText: 'b.R' }).getByRole('cell').nth(2).click();
    await expect.poll(() => rowBackground('b.R'), 'b.R row selected').not.toBe(unselected);

    const results = await new AxeBuilder({ page })
      .include(`${GIT_PANEL} table[aria-label="Changed files"]`)
      .withRules(['target-size'])
      .analyze();

    // The scan has to have measured the Staged, Status, and Path headers, and
    // at least the three .R files' go-to-change buttons.
    const scanned = [...results.passes, ...results.violations, ...results.incomplete]
      .flatMap((rule) => rule.nodes)
      .map((node) => node.html);
    expect(scanned.filter((html) => html.includes('role="button"')), 'sort headers scanned')
      .toHaveLength(3);
    expect(scanned.filter((html) => html.includes('rstudio-vcs-go-to-change')).length,
      'go-to-change buttons scanned').toBeGreaterThanOrEqual(3);

    const failing = [...results.violations, ...results.incomplete]
      .flatMap((rule) => rule.nodes)
      .map(describeNode);
    expect(failing, 'targets axe reports as violations or Needs Review').toEqual([]);

    // Neighboring checkboxes' centers must be at least 24px apart, so their
    // 24px circles don't overlap.
    const centers = await table.getByRole('checkbox').evaluateAll((boxes) =>
      boxes.map((box) => {
        const rect = box.getBoundingClientRect();
        return rect.top + rect.height / 2;
      }).sort((a, b) => a - b));
    expect(centers.length, 'staging checkboxes').toBeGreaterThanOrEqual(3);
    const gaps = centers.slice(1).map((center, i) => center - centers[i]);
    expect(Math.min(...gaps), 'closest checkbox centers (px)').toBeGreaterThanOrEqual(24);
  });
});
