import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { ensureConsoleIdle, executeInConsoleChecked } from '@pages/console_pane.page';
import { NO_BTN } from '@pages/modals.page';
import { heredoc } from '@utils/heredoc';

// Neither name is on CRAN, so installing the package cannot repair it.
const PKG = 'pwBrokenPackage';
const MISSING_DEP = 'pwMissingDependency';

/**
 * Harness self-test for ConsolePaneActions.ensurePackage() when an install
 * leaves the package unusable. On Windows, installing over a loaded package
 * raises a prompt to restart R, which used to hold the console until the
 * caller timed out, and nothing said why the install had failed.
 */
test.describe('ensurePackage', () => {
  let consoleActions: ConsolePaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    // Older builds count a package that loads as available.
    test.skip(
      (await consoleActions.evalRLogical('exists(".rs.findUnsatisfiedRuntimeDependencies")')) !== true,
      'this build does not check for unsatisfied dependencies',
    );

    // R refuses to install a package whose dependency is missing, so declare
    // the dependency afterward.
    await executeInConsoleChecked(page, heredoc`
      local({
        src <- file.path(tempfile("pwsrc"), "${PKG}"); dir.create(src, recursive = TRUE)
        writeLines(c("Package: ${PKG}", "Version: 0.0.1", "Title: Broken Test Package",
          "Description: Lacks a dependency.", "License: GPL-2"), file.path(src, "DESCRIPTION"))
        file.create(file.path(src, "NAMESPACE"))
        lib <- tempfile("pwlib"); dir.create(lib)
        install.packages(src, repos = NULL, type = "source", lib = lib, quiet = TRUE)
        meta <- file.path(lib, "${PKG}", "Meta", "package.rds")
        info <- readRDS(meta)
        info$DESCRIPTION[["Imports"]] <- "${MISSING_DEP} (>= 1.2.3)"
        saveRDS(info, meta)
        options(pw.savedLibPaths = .libPaths(), pw.savedCheck = .rs.installPackagesRequiresRestart)
        .libPaths(c(lib, .libPaths()))
        loadNamespace("${PKG}")
        # Only Windows checks for loaded packages; make every platform do so.
        .rs.replaceBindingImpl(as.environment("tools:rstudio"), ".rs.installPackagesRequiresRestart",
          function(pkgs) .rs.loadedPackageUpdates(pkgs))
      })
    `, { timeout: 60_000 });
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    // R waits for an answer to the prompt, so hiding it isn't enough. Then
    // stop an install the test gave up on, or R can't run the cleanup.
    const prompt = page.locator('.gwt-DialogBox, [role="alertdialog"]')
      .filter({ hasText: 'Updating Loaded Packages' });
    if (await prompt.isVisible())
      await prompt.locator(NO_BTN).click();
    await ensureConsoleIdle(page);

    await executeInConsoleChecked(page, heredoc`
      if (!is.null(getOption("pw.savedCheck"))) local({
        .rs.replaceBindingImpl(as.environment("tools:rstudio"), ".rs.installPackagesRequiresRestart",
          getOption("pw.savedCheck"))
        .libPaths(getOption("pw.savedLibPaths"))
        options(pw.savedLibPaths = NULL, pw.savedCheck = NULL)
        if (isNamespaceLoaded("${PKG}")) unloadNamespace("${PKG}")
      })
    `);
  });

  test('reports why a loaded package could not be repaired', async () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
    let installed: boolean;
    try {
      installed = await consoleActions.ensurePackage(PKG, 45_000);
    } finally {
      console.warn = warn;
    }

    expect(installed).toBe(false);
    const report = warnings.join('\n');
    expect(report).toContain(`Failed to install package ${PKG}`);
    expect(report).toContain(`${MISSING_DEP} (needs 1.2.3, found none)`);
    // What install.packages() itself said.
    expect(report).toMatch(/is not available/);
    expect(await consoleActions.evalRLogical('is.null(getOption("rstudio.tests.running"))')).toBe(true);
  });
});
