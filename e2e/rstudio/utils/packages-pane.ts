// Helpers for the Packages pane's package list.

import type { Locator, Page, Response } from 'playwright';

import { expect } from '@playwright/test';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { rStringLiteral } from '@utils/r';
import { trackRpcs, waitForRpcResponse } from '@utils/rpc';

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

const GET_EVENTS = /\/events\/get_events(?:\?|$)/;
const VULNERABILITIES_READY = '"package_vulnerabilities_ready"';
// The session gives a Package Manager 30s to answer (kRequestTimeout in
// SessionPPM.cpp), and a refresh can wait out one check and then its own.
const VULNERABILITY_EVENT_TIMEOUT = 75000;

// Runs an action that changes the package list, refreshes the list, and
// waits until no rebuild of it is still on its way. The pane rebuilds the list
// for each package-state answer and again for the vulnerability event the
// session sends after each one, which follows a network request when the
// repository is a Package Manager. So a row can show while a rebuild is still
// pending, and one that lands while a dialog opened from the list is up takes
// the list's focus.
async function refreshAfter(
  page: Page,
  consoleActions: ConsolePaneActions,
  action: () => Promise<void>,
): Promise<void> {
  // A busy session answers an RPC with only an asyncHandle and sends the list
  // later, which the RPC helpers wait for too.
  const tracker = trackRpcs(page);
  let vulnerabilityEvents = 0;
  const onResponse = async (response: Response): Promise<void> => {
    if (!GET_EVENTS.test(response.url()))
      return;
    // Long-polls are routinely cut off, so an unreadable body is not an error.
    const body = await response.text().catch(() => '');
    if (body.includes(VULNERABILITIES_READY))
      vulnerabilityEvents++;
  };
  page.on('response', onResponse);
  try {
    await action();
    await tracker.idle(TIMEOUTS.consoleReady);
    // Events reach the page in the order the session queued them, so once
    // this command's prompt is back, so is any vulnerability event an earlier
    // request queued. One still waiting on a Package Manager isn't queued
    // yet; the session folds the refresh's check into that one's.
    await consoleActions.executeInConsole('invisible(NULL)', { wait: true });

    // Only the Refresh command asks with manual = true; a request the pane
    // makes on its own, for a library change, asks with false.
    const refreshed = waitForRpcResponse(page, 'get_package_state', {
      request: (request) => /"params":\s*\[\s*true\s*\]/.test(request.postData() ?? ''),
    });
    const before = vulnerabilityEvents;
    await Promise.all([refreshed, executeCommand(page, 'refreshPackages')]);
    // The session checks vulnerabilities once more for the refresh, after
    // any check already running, and sends one event when that is done.
    await expect.poll(() => vulnerabilityEvents, {
      message: 'vulnerability events since the refresh',
      timeout: VULNERABILITY_EVENT_TIMEOUT,
    }).toBeGreaterThan(before);
    await tracker.idle(TIMEOUTS.consoleReady);
    // The page handles an answer in a task of its own; this evaluation
    // queues behind it.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  } finally {
    page.off('response', onResponse);
    tracker.stop();
  }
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
  await refreshAfter(page, consoleActions, async () => {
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
  });
  await expect(packageRow(page, packageName)).toHaveCount(1, { timeout: TIMEOUTS.consoleReady });
}

export async function restoreLibPaths(page: Page, consoleActions: ConsolePaneActions): Promise<void> {
  await refreshAfter(page, consoleActions, async () => {
    await consoleActions.executeInConsole(
      'if (!is.null(getOption("pw.savedLibPaths"))) ' +
        '{ .libPaths(getOption("pw.savedLibPaths")); options(pw.savedLibPaths = NULL) }',
      { wait: true },
    );
  });
}
