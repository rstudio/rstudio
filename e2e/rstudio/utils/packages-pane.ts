// Helpers for the Packages pane's package list.

import type { Locator, Page } from 'playwright';

import { expect } from '@playwright/test';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { rStringLiteral } from '@utils/r';

export const PACKAGES_TAB = '#rstudio_workbench_tab_packages';
export const PACKAGES_PANEL = '#rstudio_workbench_panel_packages';

export async function selectPackagesTab(page: Page): Promise<void> {
  await page.locator(PACKAGES_TAB).click();
  await expect(page.locator(PACKAGES_PANEL)).toBeVisible({ timeout: TIMEOUTS.consoleReady });
}

export function packageRow(page: Page, packageName: string): Locator {
  return page
    .locator(`${PACKAGES_PANEL} tr`)
    .filter({ has: page.locator(`input[type='checkbox'][aria-label='${packageName}']`) });
}

// Installs a minimal package from a local source directory into a temporary
// library placed first on .libPaths(), then shows it in the pane. Undo with
// restoreLibPaths.
export async function installLocalPackage(
  page: Page,
  consoleActions: ConsolePaneActions,
  packageName: string,
): Promise<void> {
  const pkg = rStringLiteral(packageName);
  await consoleActions.executeInConsole(
    [
      'local({',
      `src <- file.path(tempfile("pwsrc"), ${pkg}); dir.create(src, recursive = TRUE);`,
      `writeLines(c(paste("Package:", ${pkg}), "Version: 0.0.1", "Title: Local Test Package",`,
      '"Description: Installed from a local path.", "License: GPL-2"),',
      'file.path(src, "DESCRIPTION"));',
      'file.create(file.path(src, "NAMESPACE"));',
      'lib <- tempfile("pwlib"); dir.create(lib);',
      'install.packages(src, repos = NULL, type = "source", lib = lib, quiet = TRUE);',
      'options(pw.savedLibPaths = .libPaths()); .libPaths(c(lib, .libPaths()))',
      '})',
    ].join(' '),
    { wait: true },
  );

  const ok = await consoleActions.evalRLogical(
    `${pkg} %in% rownames(installed.packages(.libPaths()[1]))`,
  );
  expect(ok, `setup failed to install ${packageName} into a temporary library`).toBe(true);

  await selectPackagesTab(page);
  await executeCommand(page, 'refreshPackages');
  await expect(packageRow(page, packageName)).toHaveCount(1, { timeout: TIMEOUTS.consoleReady });
}

export async function restoreLibPaths(page: Page, consoleActions: ConsolePaneActions): Promise<void> {
  await consoleActions.executeInConsole(
    'if (!is.null(getOption("pw.savedLibPaths"))) ' +
      '{ .libPaths(getOption("pw.savedLibPaths")); options(pw.savedLibPaths = NULL) }',
    { wait: true },
  );
  await executeCommand(page, 'refreshPackages');
}
