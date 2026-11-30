// Git pane: the changelist's sort headers meet WCAG 2.5.8 Target Size
// (Minimum) (#19786).
//
// The header row was 16px, with 13px-tall sort buttons (Staged 41x13, Status
// 51x13). axe-core's target-size rule reports these as Needs Review rather than
// violations, since the buttons have tabindex=-1, so the scan fails on either.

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
  test('sort headers are 24px targets', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    test.setTimeout(180_000);

    const projectDir = `${sandbox.dir}/${PROJECT_NAME}`.replace(/\\/g, '/');
    const rprojPath = `${projectDir}/${PROJECT_NAME}.Rproj`;

    // Untracked files give the changelist rows under the headers, so the scan
    // measures the headers against their real neighbors. Only the header row
    // is scanned: the rows' own targets are outside this test.
    await executeInConsole(
      page,
      heredoc`
        {
          stopifnot(dir.create(${rPathLiteral(projectDir)}, recursive = TRUE))
          writeLines("Version: 1.0", ${rPathLiteral(rprojPath)})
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

    const results = await new AxeBuilder({ page })
      .include(`${GIT_PANEL} table[aria-label="Changed files"] thead`)
      .withRules(['target-size'])
      .analyze();

    // The scan has to have measured the Staged, Status, and Path headers.
    const scanned = [...results.passes, ...results.violations, ...results.incomplete]
      .flatMap((rule) => rule.nodes)
      .map((node) => node.html);
    expect(scanned.filter((html) => html.includes('role="button"')), 'sort headers scanned')
      .toHaveLength(3);

    const failing = [...results.violations, ...results.incomplete]
      .flatMap((rule) => rule.nodes)
      .map(describeNode);
    expect(failing, 'targets axe reports as violations or Needs Review').toEqual([]);
  });
});
