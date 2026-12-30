import type { Page } from 'playwright';
import { expect } from '@playwright/test';
import * as fs from 'fs';
import {
  clearConsole,
  CONSOLE_SCROLLBACK,
  ConsolePane,
  executeInConsole,
  focusConsole,
  waitForConsoleBusy,
  waitForConsoleIdle,
  type EnvironmentVersions,
  type ExecuteInConsoleOptions,
} from '../pages/console_pane.page';
import { CRAN_REPOS, sleep, TIMEOUTS, typingTimeout } from '../utils/constants';
import { documentCloseAllNoSave, executeCommand, getPref, getVersion, resetSourcePaneState } from '../utils/commands';
import { heredoc } from '../utils/heredoc';

// How much of a failed install's output to log.
const INSTALL_OUTPUT_LINES = 60;

let cachedInstallRepos: string | null = null;

// Returns the repo URL to use for install.packages(). On Linux, prefer Posit
// Public Package Manager's per-distro repo so installs don't compile from
// source (which can take minutes for packages with heavy C/C++ deps like
// duckdb); PPM serves precompiled tarballs that R fetches via type="source".
//
// The install *type* is chosen at R runtime via .Platform$pkgType -- see the
// install.packages() call below -- so source-only R builds (Homebrew macOS,
// any Linux) don't fall over on a forced type = "binary". This mirrors the
// pattern used by the global lib pre-population in fixtures/r-libs-setup.ts.
function getInstallRepos(): string {
  if (cachedInstallRepos) return cachedInstallRepos;

  if (process.platform === 'win32' || process.platform === 'darwin') {
    cachedInstallRepos = CRAN_REPOS;
    return cachedInstallRepos;
  }

  const distro = detectLinuxDistro();
  cachedInstallRepos = distro
    ? `https://packagemanager.posit.co/cran/__linux__/${distro}/latest`
    : CRAN_REPOS;
  return cachedInstallRepos;
}

// Returns the PPM distro slug for the current Linux host, or '' if unknown.
// Ubuntu/Debian use VERSION_CODENAME (e.g. "noble", "jammy", "bookworm").
// RHEL family (rhel/rocky/almalinux/centos) has no codename; PPM serves
// them as "rhel<major>" derived from VERSION_ID.
function detectLinuxDistro(): string {
  const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
  const get = (key: string): string =>
    osRelease.match(new RegExp(`^${key}=("?)([^"\\n]+)\\1`, 'm'))?.[2] ?? '';

  const codename = get('VERSION_CODENAME');
  if (codename) return codename;

  const id = get('ID');
  const idLike = get('ID_LIKE').split(/\s+/);
  const rhelFamily = new Set(['rhel', 'rocky', 'almalinux', 'centos']);
  if (rhelFamily.has(id) || idLike.includes('rhel')) {
    const major = get('VERSION_ID').split('.')[0];
    if (major) return `rhel${major}`;
  }
  return '';
}

export class ConsolePaneActions {
  readonly page: Page;
  readonly consolePane: ConsolePane;

  constructor(page: Page) {
    this.page = page;
    this.consolePane = new ConsolePane(page);
  }

  /**
   * Submit an R expression to the console. This is the page-level
   * executeInConsole, and must stay it: that one checks that Enter was taken
   * and presses it again if not. A command typed as another tab comes in
   * front of the console (a render job's, Find in Files' results) otherwise
   * stays in the input, and the wait for its prompt times out.
   */
  async executeInConsole(command: string, opts: ExecuteInConsoleOptions = {}): Promise<void> {
    await executeInConsole(this.page, command, opts);
  }

  /**
   * Simulate user typing one keystroke at a time into the console input. Does
   * NOT press Enter -- the caller controls submission. Use only when a test
   * needs to exercise live-edit behavior that `executeInConsole`'s programmatic
   * write doesn't trigger (e.g. autocomplete popups).
   *
   * `delayMs` is the per-keystroke delay; default 50ms is close to typical
   * human typing speed and gives the editor time to dispatch input events and
   * fire completers between chars.
   */
  async typeInConsole(text: string, delayMs: number = 50): Promise<void> {
    await focusConsole(this.page);
    await this.consolePane.consoleInput
      .pressSequentially(text, { delay: delayMs, timeout: typingTimeout(text, delayMs) });
  }

  async clearConsole(): Promise<void> {
    await clearConsole(this.page);
  }

  async closeAllBuffersWithoutSaving(): Promise<void> {
    // Use the window.rstudio bridge instead of typing `.rs.api.close...`
    // into the console: the R session isn't busy while the close fires, so
    // RStudio's "session is busy" confirmation dialog can't intervene.
    await documentCloseAllNoSave(this.page);
    await sleep(500);
  }

  /**
   * Reset the source pane to a single untitled tab. Prefer this over
   * closeAllBuffersWithoutSaving in test setup where a following file.edit
   * or newDoc is imminent: closing every tab triggers a HIDE animation on
   * the source pane that races the next open (#17738), while resetToUntitled
   * keeps the pane in its NORMAL state throughout.
   */
  async resetSourcePane(): Promise<void> {
    // resetSourcePaneState returns once the reset has landed.
    await resetSourcePaneState(this.page);
  }

  async getEnvironmentVersions(): Promise<EnvironmentVersions> {
    return getVersion(this.page);
  }

  async goToLine(line: number): Promise<void> {
    await executeCommand(this.page, 'goToLine');
    await sleep(500);
    await this.page.keyboard.type(String(line));
    await this.page.keyboard.press('Enter');
    await sleep(500);
  }

  /**
   * Evaluate an R expression that yields a single logical and return its value
   * (or null if it couldn't be read). Wraps the expression in parens so R
   * auto-prints the result, then reads the printed `[1] TRUE`/`[1] FALSE` out
   * of the console. Clears the console first and relies on executeInConsole
   * waiting for R to go idle, so the only `[1] ...` line in the output is this
   * result -- no unique marker needed (the echoed input line has no `[1]`
   * prefix, so it can't false-match).
   *
   * Intended for state probes (e.g. "is this package/binary available?") where
   * the test wants the R value, not the console rendering. The expression must
   * evaluate to a single (length-1) logical.
   */
  async evalRLogical(expr: string, opts: { timeout?: number } = {}): Promise<boolean | null> {
    await this.clearConsole();
    await this.executeInConsole(`(${expr})`, { timeout: opts.timeout });
    const output = await this.consolePane.consoleOutput.innerText();
    const match = output.match(/\[1\]\s+(TRUE|FALSE)/);
    return match ? match[1] === 'TRUE' : null;
  }

  /**
   * Whether reticulate can start Python (null if the answer couldn't be
   * read). The first call in a session may download and set up an
   * interpreter, which takes longer than a console command is otherwise
   * given, so every spec that needs Python asks through here.
   */
  async pythonAvailable(): Promise<boolean | null> {
    return this.evalRLogical('reticulate::py_available(initialize = TRUE)', { timeout: 90000 });
  }

  /**
   * Evaluate an R expression that yields a single string and return it (or
   * null if it couldn't be read). Same mechanism as evalRLogical: the
   * auto-printed `[1] "..."` is read back out of a cleared console. R escapes
   * a double quote or a newline inside the value, so keep to values without
   * them (names, identifiers, forward-slash paths).
   */
  async evalRString(expr: string): Promise<string | null> {
    await this.clearConsole();
    await this.executeInConsole(`(${expr})`);
    const output = await this.consolePane.consoleOutput.innerText();
    const match = output.match(/\[1\]\s+"(.*)"/);
    return match ? match[1] : null;
  }

  /**
   * Raw text currently in the console output pane. For turning a failed
   * evalRLogical or evalRString probe into a real error message -- a `null`/mismatched
   * result means the console holds something other than TRUE/FALSE (an R
   * error, most often), and this is how a caller recovers what it actually
   * said. Callers that only need the TRUE/FALSE answer should use
   * evalRLogical alone.
   */
  async lastOutputText(): Promise<string> {
    return this.consolePane.consoleOutput.innerText();
  }

  /**
   * Why RStudio can't see errors as they're raised, or '' if it can. It does
   * so through a global calling handler, which R provides from 4.0.0 on, and
   * which RStudio installs only when the console highlights errors. Errors
   * that print their own message (rlang's) need it to get an error box.
   */
  async globalErrorHandlerSkipReason(): Promise<string> {
    const isR4 = await this.evalRLogical('getRversion() >= "4.0.0"');
    if (isR4 === null)
      throw new Error(`could not read the R version: ${await this.lastOutputText()}`);

    if (!isR4)
      return 'R before 4.0.0 has no global calling handlers';
    if ((await getPref(this.page, 'console_highlight_conditions')) === 'none')
      return 'console_highlight_conditions is none';
    return '';
  }

  /**
   * Ensure an R package is available, installing it if necessary.
   * Returns true if the package is available after the check, false if installation failed.
   *
   * "Available" means more than loadable: the package's declared dependencies
   * must be installed too, as the IDE sees them. A package can load while one
   * of its Imports is missing -- plumber lists sodium in Imports without ever
   * importing it in its NAMESPACE -- and the IDE's dependency manager, which
   * walks DESCRIPTION files, then prompts to install the missing package
   * mid-test (#18882). Reinstalling the package pulls in whatever it lacks.
   */
  async ensurePackage(pkg: string, timeoutMs = 60000): Promise<boolean> {
    // The dependency walk is absent from builds that predate it; they don't
    // prompt for recursive dependencies either, so loadable is enough there.
    const availableExpr = heredoc`
      requireNamespace("${pkg}", quietly = TRUE) && (
        !exists(".rs.findUnsatisfiedRuntimeDependencies") ||
        length(.rs.findUnsatisfiedRuntimeDependencies("${pkg}")) == 0
      )
    `;

    if ((await this.evalRLogical(availableExpr)) === true) {
      return true;
    }

    // Package not installed -- try to install it. Say so: an install prints
    // nothing to the runner, and CI kills a run that stays silent too long.
    console.log(`Installing R package ${pkg}...`);
    await this.clearConsole();
    const repos = getInstallRepos();
    // Pick the install type at R runtime so source-only R builds (Homebrew
    // macOS, all Linux) don't error with "type 'binary' is not supported".
    //
    // Retry from source in the same submission when the binary install leaves
    // the package missing: type = "binary" never falls back on its own, and
    // neither CRAN nor PPM publishes a full binary set for older R.
    //
    // On Windows, RStudio asks whether to restart R before installing over a
    // loaded package, and holds the console until it's answered. This option
    // declines without asking.
    const installExpr = heredoc`
      (function() {
        op <- options(rstudio.tests.running = TRUE)
        on.exit(options(op))
        type <- if (identical(.Platform$pkgType, "source")) "source" else "binary"
        install.packages("${pkg}", repos = "${repos}", type = type)
        if (!requireNamespace("${pkg}", quietly = TRUE) && !identical(type, "source"))
          install.packages("${pkg}", repos = "${repos}", type = "source")
      })()
    `;
    // install.packages can run for a while, so submit it fire-and-forget and
    // then wait for R to go idle (with a generous timeout) rather than polling
    // output for a done-marker. Confirm R actually picked up the install
    // (busy) first: waitForConsoleIdle keys off the *absence* of the busy
    // class, so without this it could return on the gap between submitting and
    // R starting. A package install reliably stays busy for seconds, but if it
    // somehow finished before we observed busy, idle is already true -- so a
    // missed busy window is harmless.
    await this.executeInConsole(installExpr, { wait: false });
    await waitForConsoleBusy(this.page).catch(() => {});
    await waitForConsoleIdle(this.page, timeoutMs);

    // Idle only tells us R is free again, not whether the install succeeded --
    // verify by reading the package's availability back out of the console.
    // That clears the console, so take what the install printed first.
    const installOutput = await this.page.locator(CONSOLE_SCROLLBACK).innerText();
    const installed = (await this.evalRLogical(availableExpr)) === true;
    if (!installed) {
      const reason = await this.whyUnavailable(pkg);
      const tail = installOutput.trimEnd().split('\n').slice(-INSTALL_OUTPUT_LINES).join('\n');
      console.warn(`WARNING: Failed to install package ${pkg}. ${reason}\nInstall output:\n${tail}`);
    }
    return installed;
  }

  /** Why ensurePackage() counts an R package as unavailable, for its log. */
  private async whyUnavailable(pkg: string): Promise<string> {
    const reason = await this.evalRString(heredoc`
      local({
        found <- function(name) tryCatch(as.character(packageVersion(name)), error = function(e) "none")
        load <- tryCatch({ loadNamespace("${pkg}"); "It loads." }, error = conditionMessage)
        deps <- if (exists(".rs.findUnsatisfiedRuntimeDependencies"))
          .rs.findUnsatisfiedRuntimeDependencies("${pkg}")
        paste(c(load, vapply(deps, function(dep) sprintf("Unsatisfied: %s (needs %s, found %s).",
          dep$name, if (nzchar(dep$version)) dep$version else "any", found(dep$name)), "")), collapse = " ")
      })
    `);
    return reason ?? `Could not read why: ${await this.lastOutputText()}`;
  }

  /**
   * Ensure multiple R packages are available, installing any that are missing.
   * Returns an array of package names that could not be installed.
   */
  async ensurePackages(packages: string[], timeoutMs = 60000): Promise<string[]> {
    const failed: string[] = [];
    for (const pkg of packages) {
      const ok = await this.ensurePackage(pkg, timeoutMs);
      if (!ok) failed.push(pkg);
    }
    return failed;
  }

  /**
   * Restart the R session and wait for the new session to be ready.
   * Passes a timestamped marker expression as the post-restart command so
   * the readiness signal is unambiguous -- the marker only appears after
   * the restart finishes and the new R session executes it.
   *
   * @param options.clean - true: clear workspace and unload packages;
   *                        false: preserve workspace and loaded packages.
   *                        Omit to use .rs.api.restartSession() defaults.
   */
  async restartSession(options?: { clean?: boolean }): Promise<void> {
    await this.clearConsole();
    const token = `RESTART_${Date.now()}`;
    const marker = `__${token}__DONE`;
    const rExpr = `cat(paste0("__", "${token}", "__DONE"))`;
    const args: string[] = [`'${rExpr}'`];
    if (options?.clean !== undefined) {
      args.push(`clean = ${options.clean ? 'TRUE' : 'FALSE'}`);
    }
    await this.executeInConsole(`.rs.api.restartSession(${args.join(', ')})`, { wait: false });
    await expect(this.consolePane.consoleOutput).toContainText(marker, {
      timeout: TIMEOUTS.sessionRestart,
    });
  }

  /**
   * Uninstall an R package if currently installed. Unloads the namespace first
   * so downstream `requireNamespace()` checks correctly see it as missing.
   * Returns true if the package is absent (on disk and unloaded) after the call.
   *
   * Avoids `requireNamespace()` for gating -- it has a load side-effect that
   * would leave the namespace cached after remove.packages() wipes the files,
   * masking the uninstall from later checks.
   *
   * `pkg` must be a valid R package name (letters, digits, dots only, must
   * start with a letter) -- R itself enforces this, so interpolation into the
   * double-quoted R strings below is safe.
   */
  async uninstallPackage(pkg: string, timeoutMs = 30000): Promise<boolean> {
    await this.clearConsole();

    // Each executeInConsole waits for R to go idle before returning, so by the
    // time the remove() call resolves the package files are gone -- no
    // done-marker poll needed. Give the remove() call the caller's timeout
    // since uninstall can touch many files.
    await this.executeInConsole(
      `if ("${pkg}" %in% loadedNamespaces()) { try(detach(paste0("package:", "${pkg}"), character.only = TRUE, unload = TRUE), silent = TRUE); try(unloadNamespace("${pkg}"), silent = TRUE) }`,
    );
    await this.executeInConsole(
      `if ("${pkg}" %in% rownames(installed.packages())) remove.packages("${pkg}")`,
      { timeout: timeoutMs },
    );

    // Verify the package is actually gone: true (absent) when it is no longer
    // present in the installed-packages list.
    const present = await this.evalRLogical(
      `"${pkg}" %in% rownames(installed.packages())`,
    );
    return present === false;
  }
}
