import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeInConsoleChecked } from '@pages/console_pane.page';
import { dismissAllModals } from '@utils/commands';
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
    await dismissAllModals(page);
    await executeInConsoleChecked(page, heredoc`
      local({
        .rs.replaceBindingImpl(as.environment("tools:rstudio"), ".rs.installPackagesRequiresRestart",
          getOption("pw.savedCheck"))
        unloadNamespace("${PKG}")
        .libPaths(getOption("pw.savedLibPaths"))
        options(pw.savedLibPaths = NULL, pw.savedCheck = NULL)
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
