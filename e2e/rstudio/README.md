# RStudio Playwright Test Suite

End-to-end tests for [RStudio](https://github.com/rstudio/rstudio) using [Playwright](https://playwright.dev/). Tests are designed to run against **RStudio Desktop** (via Chrome DevTools Protocol) on Windows, macOS, and Linux, and **RStudio Server** (via a private in-tree `rserver-dev`, or against an external server) on Linux. Development and testing have primarily been done on Desktop so far. Server mode is supported but less exercised.

## Setup

From this directory (`e2e/rstudio`):

```bash
npm install
npx playwright install
```

### Ubuntu 26.04 LTS

Playwright 1.61 and later natively support Ubuntu 26.04 (Resolute), so this section is only needed for earlier versions of Playwright.

Before 1.61, Playwright did not ship a browser build or system-deps list for Ubuntu 26.04 (the release renamed SONAME-versioned libraries: `libicu74` -> `libicu78`, `libxml2` -> `libxml2-16`, etc.). On those versions, point the installer at the Ubuntu 24.04 browser build and install the renamed system libraries by hand:

```bash
# Intel/AMD64
PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64 npx playwright install

# ARM64
PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-arm64 npx playwright install

sudo apt-get install libicu78 libxml2-16 libmanette-0.2-0
```

On pre-1.61 Playwright, remove the override after upgrading to 1.61 or later.

### Prerequisites

- **Desktop mode**: RStudio Desktop installed at the default path for your OS
- **Server mode**: By default, an in-tree `rserver-dev` built at `build/src/cpp/server/rserver` (run `cmake --build build` first). To target an external server instead, set `PW_RSTUDIO_SERVER_URL`; credentials are needed only if that server presents a login form.
- **Authentication**: AI credentials are automated by the `setup` project (`tests/auth.setup.ts`), which auto-detects how to provision each provider: if the provider's credentials are set (`POSIT_EMAIL`/`POSIT_PASSWORD` for Posit AI, `COPILOT_USER`/`COPILOT_PASSWORD` for GitHub Copilot) it runs that provider's live sign-in flow, otherwise it copies the local credential store (sign in locally first). See Environment Variables. Tests missing a credential skip cleanly rather than fail.

## Running Tests

### Pick a mode

The suite has four Playwright projects, two of them selectable: `desktop` (default) and `server`. Both depend on `setup`, which runs first to provision AI credentials (Posit AI and GitHub Copilot) in the sandbox (see the AI authentication section below). `setup` in turn declares `auth-teardown` as its teardown, so that project runs last, after every project depending on `setup` has finished, to scrub credentials pushed to an external server. Each selectable project filters tests automatically by edition (via `PW_RSTUDIO_EDITION`, default `os`) and by OS -- `desktop` from the host's `os.platform()`, `server` always against Linux.

### Desktop Mode (Default)

No flag needed--`desktop` is the default project.

```bash
# All tests
npx playwright test

# Specific test file
npx playwright test tests/panes/misc/autocomplete.test.ts

# All tests in a folder (recursive)
npx playwright test tests/panes/posit-assistant-chat/

# Specific test by name
npx playwright test -g "test name here"
npx playwright test -g "base function: cat("

# With extra RStudio CLI args
PW_RSTUDIO_EXTRA_ARGS="--my-flag --other-option" npx playwright test

# Pro edition
PW_RSTUDIO_EDITION=pro npx playwright test
```

The desktop fixture automatically launches RStudio with CDP enabled on a deterministic port (base 9231 + a per-checkout offset + the worker index, so parallel workers and concurrent runs from other checkouts/worktrees never collide), connects Playwright, and shuts down gracefully after tests complete. Override the port with `PW_CDP_PORT=9222`.

#### Against the in-tree dev build

Set `PW_RSTUDIO_DEV=1` to launch the dev build via `npm run start` in `src/node/desktop` instead of the installed RStudio binary. The fixture resolves `src/node/desktop` from this directory using the standard repo layout, so no path needs to be provided.

```bash
PW_RSTUDIO_DEV=1 npx playwright test
PW_RSTUDIO_DEV=1 npx playwright test tests/panes/misc/autocomplete.test.ts
```

Assumes the rest of the product (gwt, the C++ session, etc.) is already built such that `npm run start` in `src/node/desktop` would launch a working IDE. The CDP-wait deadline is extended to 3 minutes on this path to accommodate the first-run webpack compile; subsequent starts are faster. Tests that exercise the doRestart() flow aren't fully supported in dev mode because the Electron relaunch spawns the same dev executable rather than a fresh CDP-enabled session.

**Running from a git worktree:** don't point `RSTUDIO_CPP_BUILD_OUTPUT` at the main checkout's `build/src/cpp` -- its `rdesktop-dev.conf` serves the main checkout's `src/gwt/www`, which after `ant devmode`/`ant draft` is a Super Dev Mode stub redirecting to `localhost:9876`. Without that code server, RStudio dies at startup ("code server not available"). `scripts/bootstrap-worktree.sh` (repo root) builds `<worktree>/build-dev-shim` (linking the main build's `session/`, with `conf` rewritten to the worktree's own `www`) and prints the `npm run test:desktop-dev` command to run -- the wrapper detects the shim automatically when the worktree has no configured `build/`.

### Server Mode

Pass `--project=server`. By default the fixture spawns a private in-tree `rserver-dev` per worker (using `build/src/cpp/server/rserver` and `build/src/cpp/conf/rserver-dev.conf`), launches a headless Chromium, and connects to it -- credentials aren't needed because the spawned server uses `--auth-none`. Build the server first with `cmake --build build`. Override the binary and conf paths with `PW_RSERVER_BIN` / `PW_RSERVER_CONF` if needed.

```bash
# Spawn in-tree rserver-dev (default)
npx playwright test --project=server

# All tests in a folder (recursive)
npx playwright test tests/panes/posit-assistant-chat/ --project=server

# Watch the run in a visible browser window
npx playwright test tests/panes/posit-assistant-chat/ --project=server --headed
```

`--debug` and `PW_DEBUG=1` also open a visible browser. Desktop runs always open real RStudio windows, whatever flags they get.

The spawned server launches its rsessions through a fixture-generated wrapper script (passed as `--rsession-path`), which redirects each rsession's `HOME` into the sandbox, points `R_LIBS_USER` at the prepared package library, and unsets `XDG_CONFIG_HOME` so the copilot-language-server resolves its config dir under that `HOME`. That is what delivers the sandbox-provisioned AI credentials (and dotfile isolation) to server-mode sessions -- `rserver` otherwise builds every rsession's environment from scratch with `HOME` from the passwd db (#18348). The `@server_only` tripwire in `tests/sandbox.test.ts` asserts that `HOME` and `R_LIBS_USER` arrive with the expected values and that `XDG_CONFIG_HOME` is empty, so a break in that delivery chain fails loudly instead of quietly signing the session out.

To skip the spawn and target an external server (e.g. CI, or a remote box), set `PW_RSTUDIO_SERVER_URL`. Credentials are required only when the external server presents a login form; `PW_RSTUDIO_SERVER_PORT` overrides the port in the URL when set. Note this applies wherever the variable is set, `.env.local` included -- leaving it there quietly turns `npm run test:server-dev` into an external-server run against whatever it points at, rather than the in-tree spawn the command name suggests.

An external server's rsessions read the logged-in account's real home directory, which the harness cannot set up directly. Instead, a final auth-setup step provisions the sandbox AI credential stores **through the session** (`utils/remote-provision.ts`): it logs in, uploads each provisioned store over HTTP to the same `/upload` endpoint the Files pane posts to, moves it into place with an R console command carrying nothing but file paths, and ends the session so tests attach to a fresh rsession that reads the new stores. Keeping the bytes out of console commands is the whole design, not an incidental detail: RStudio records every submitted command in the account's history database, so a command carrying a store's contents would leave a recoverable copy of a live token there -- one this run could not clean up if the history file predated it.

A store already on the account is left alone when it holds a real sign-in; unauthenticated stubs, which sessions create on their own, are replaced. When a probe cannot be read at all, the store is left untouched and that provider's tests skip: the harness never overwrites a store it could not first inspect, since "unreadable" and "absent" are not the same thing. After the run, the `auth-teardown` project scrubs exactly the paths provisioning created -- and only those, recorded in a manifest as each one lands.

Two caveats. If the run crashes before the teardown, or the server is unreachable then, the pushed tokens remain in the remote home -- remove them by hand, and a preserved sandbox's `remote-provision-manifest.json` lists which paths. And two runs pointed at the same account will collide: they push to identical paths, so whichever finishes first scrubs the other's credentials out from under it. Run them one at a time, and use a dedicated test account for external-server AI runs (#18348).

**Prerequisite for external servers**: the rsession processes the target server spawns must run with `--automation-agent`, otherwise `window.rstudio` is never installed and the very first step of `launchServer()` (which calls `setPref()` through the bridge) will time out. The in-tree spawn handles this by passing `--automation-agent=1` to `rserver-dev`, which forwards the flag to every rsession it launches. External servers have to be configured explicitly -- either start `rserver` with `--automation-agent=1`, or add `automation-agent=1` to `rserver.conf`. Servers that aren't dedicated test instances will not have this set by default.

**Request body limit**: the buffered-limit tests in `tests/panes/files/request_body_limit.test.ts` skip unless `PW_REQUEST_BODY_LIMIT_MB` is set, since rserver buffers signed-in request bodies without limit by default. The in-tree spawn passes the value to `rserver` as `--www-max-request-size-mb`; for an external server, set `www-max-request-size-mb` in its `rserver.conf` to the same value. The Linux Server CI workflow sets both to 100. The test of the limit for clients that are not signed in always runs: that limit is fixed at 1 MB.

**Recovering a wedged session**: an external server keeps routing the account to its existing rsession, and the harness has no way to replace one itself. If that session's main thread hangs, it never answers `client_init`, so every later sign-in in the run times out identically (one hang cost a CI shard eleven specs plus the teardown). Set `PW_RSTUDIO_SERVER_RECOVER_CMD` to a shell command that records and kills the account's sessions; when the post-login console wait times out, `signInToServer` runs it once and retries the sign-in. The Linux Server CI workflow points it at `scripts/ci/rsession-diagnostics.sh --kill <dir>`, which dumps each rsession's threads and gdb backtraces into `<dir>` before killing it, and uploads that directory as the `rsession-diagnostics-linux-server-<shard>` artifact.

```bash
PW_RSTUDIO_SERVER_URL=http://10.0.0.1 \
  PW_RSTUDIO_SERVER_PORT=80 \
  PW_RSTUDIO_SERVER_USER=myuser \
  PW_RSTUDIO_SERVER_PASSWORD=mypass \
  npx playwright test --project=server

# Pro edition
PW_RSTUDIO_EDITION=pro \
  PW_RSTUDIO_SERVER_URL=http://10.0.0.2 \
  PW_RSTUDIO_SERVER_PORT=80 \
  PW_RSTUDIO_SERVER_USER=myuser \
  PW_RSTUDIO_SERVER_PASSWORD=mypass \
  npx playwright test --project=server
```

`PW_RSTUDIO_MODE=desktop|server` is a fallback when `--project` isn't passed; if both are set, `--project` wins.

### Viewing the Report

After a test run, open the HTML report with:

```bash
npx playwright show-report   # or: npm run test:report
```

Each run (via the `npm run test:*` scripts) writes its HTML report to a
timestamped folder, `playwright-report-<timestamp>/`, so re-running tests never
clobbers an earlier report. `playwright-report` is a symlink kept pointing at
the most recent run, which is what `show-report` opens by default. The runners
print the full path to both on exit. All of these are gitignored; prune old
ones with `rm -rf playwright-report-*` (and `rm -rf test-results/*` for traces
and screenshots).

### Failure diagnostics

When a test fails, the per-test fixture (`fixtures/rstudio.fixture.ts`)
attaches two diagnostics to the report so symptoms that never reach a failed
assertion are still recoverable: `browser-console.log` (buffered
`console.error`/`console.warning` plus uncaught `pageerror`s captured during
the test body) and, on Desktop, the slice of each rsession log file
(`RSTUDIO_DATA_HOME/log/*.log`) written while the test ran. Both are scoped
to the single test -- the console buffer is cleared and the log byte-offsets
are snapshotted at test start. Against an external server
(`PW_RSTUDIO_SERVER_URL`), whose log directory the harness can't read, the
fixture instead attaches the Posit Assistant backend's `positai.log`, fetched
through the session's `/files/` endpoint from the account's default data home
and trimmed to the entries stamped since the test started; the account's
sessions share that log, so other workers' entries can be interleaved. This
is separate from the fixture failing a test on uncaught client exceptions
(see `window.rstudio.errors` in `CLAUDE.md`): the exception itself fails the
test; the attachments add the surrounding browser-console and backend-log
context.

Before each test the fixture also round-trips the session's main thread
(`window.rstudio.session.ping()`, bounded by `probeSessionLiveness()` in
`utils/session-liveness.ts`). A session that has stopped serving requests
while its page stays responsive -- R running code dispatched from the idle
event loop, #19236 -- is invisible to DOM-based checks and would otherwise
hang every RPC-awaiting helper for its whole budget. When the probe times out
the test fails at once with `deaf-session.png` and `rsession-stacks.txt`
attached, and Playwright moves on in a fresh worker. A failing test is probed
again in teardown, so a session that went deaf under the test body gets the
same attachment, and each worker whose tests never recorded a deaf session
probes once more before shutting it down (a hook that wedged it has no test
to attach to), writing the dump next to the rsession logs. The stack dump is
the output of `scripts/ci/rsession-diagnostics.sh` (`sample` on macOS; thread
wait channels plus gdb on Linux, escalated through passwordless `sudo -n`
where that exists, since the default ptrace_scope refuses a non-descendant)
over every rsession on the test machine. Against a remote server (`PW_RSTUDIO_SERVER_URL` on
another host) the sessions run elsewhere, so no dump is taken and the failure
message says so. The CI workflows run the same script privileged over whatever
rsession is still running at the end of a failed shard (uploaded as the
`rsession-diagnostics-*` artifact).

### Profiling a slow test

When a test passes but is slower than expected, find out *which step* is slow
rather than guessing. A full trace records every action (clicks, `waitFor`,
`expect`, `evaluate`) with begin/end timestamps.

Traces are retained automatically on failure (see `use.trace` in
`playwright.config.ts`), so a failing test already has one. For a passing test,
force one with `--trace on`:

```bash
npm run test:desktop-dev -- tests/path/to/test.test.ts -g "test name" --trace on
```

The fastest way to read per-action timing headlessly (no GUI) is to unzip the
trace and pair the `before`/`after` events in `test.trace` by `callId`:

```bash
TRACE=$(find test-results -name trace.zip | tail -1)
mkdir -p /tmp/tx && unzip -o "$TRACE" -d /tmp/tx >/dev/null
node -e '
const fs = require("fs");
const ev = fs.readFileSync("/tmp/tx/test.trace", "utf8")
  .split("\n").filter(Boolean).map(JSON.parse);
const open = {}, dur = [];
for (const e of ev) {
  if (e.type === "before") open[e.callId] = { t: e.startTime, title: e.title || e.method };
  else if (e.type === "after" && open[e.callId])
    dur.push({ ms: (e.endTime - open[e.callId].t) | 0, title: open[e.callId].title });
}
dur.sort((a, b) => b.ms - a.ms);
for (const r of dur.slice(0, 15)) console.log(String(r.ms).padStart(6), r.title);
'
```

`startTime`/`endTime` are milliseconds. The one-time app launch shows up as
multi-second `Before Hooks` / `beforeAll hook` / `Fixture "rstudioPage"`
entries -- ignore those and look at the actions inside the test body. A common
gotcha this surfaces: calling `locator.inputValue()` (or other
value-reading actions) on an element that isn't in the DOM yet blocks on the
action timeout; probe with `locator.count()` (instant) instead, and open the
editor/popup before reading from it.

For an interactive view (DOM snapshots, network, console per step), use the
GUI trace viewer instead:

```bash
npx playwright show-trace "$TRACE"
```

Traces from CI have no DOM snapshots and no network log by default; the
viewer shows the action log, a screenshot filmstrip, the console and sources.
Recording snapshots costs more time than the tests themselves. To get a full
trace of a CI failure, reproduce it locally, where the default records
everything, or set `PW_TRACE` in the workflow's environment (any mode named
there records everything).

### Configuration

The Playwright config (`playwright.config.ts`) runs tests **sequentially** (1 worker, no parallel) with a 2-minute timeout per test (slow tests raise their own with `test.setTimeout()`). Retries default to 0 locally and to 1 under CI (controlled by the standard `CI` environment variable) -- one retry absorbs a transient launch flake on a fresh runner without rerunning the suite by hand. Override on the CLI with `--retries N`.

## Project Structure

```
e2e/rstudio/
├── fixtures/               # Test fixtures (session lifecycle, sandbox setup/teardown)
├── pages/                  # Page objects (locators and low-level helpers)
├── actions/                # Higher-level actions (multi-step operations)
├── utils/                  # Shared utilities (timeouts, constants, helpers)
├── tests/                  # Test specs, organized by feature area
├── prototypes/             # Standalone specs with their own config (e.g. a Copilot sign-in smoke test)
├── scripts/                # Dev wrappers for the in-tree dev build (test:desktop-dev, test:server-dev)
├── docs/                   # Supplementary documentation
├── DESCRIPTION             # R-style package metadata (lets RStudio treat this dir as a project)
├── playwright.config.ts
├── tsconfig.json
└── package.json
```

The `package.json` exposes a few convenience npm scripts on top of `npx playwright test`:

- `npm test` / `npm run test:desktop` -- runs `--project=desktop`
- `npm run test:server` -- runs `--project=server` pointing `PW_RSERVER_BIN` / `PW_RSERVER_CONF` at an installed Server build
- `npm run test:desktop-dev` / `npm run test:server-dev` -- runs an incremental `cmake --build` so the in-tree C++ session is current, then checks that a usable GWT build is available for *this checkout* (a devmode process whose classpath is this checkout's `src/gwt/src`, or a precompiled bootstrap from `ant draft`) and launches against the in-tree dev build. If neither is present -- no bootstrap at all, or a Super Dev Mode bootstrap from `ant devmode` with no matching code server running -- the wrapper exits before launching and tells you to run `ant devmode` or `ant draft`; a devmode running for a different worktree is reported as such, since it cannot serve this tree. It also warns when sources under `src/gwt/src` are newer than the precompiled bootstrap, and when a devmode for this checkout is running but an `ant draft` has since replaced its Super Dev Mode bootstrap: that devmode no longer recompiles, so tests run the draft until devmode is restarted. Bring up GWT yourself before invoking these. In a secondary worktree without a configured `build/`, `test:desktop-dev` skips the cmake build and points the launcher at the worktree's `build-dev-shim` (created by `scripts/bootstrap-worktree.sh`) via `RSTUDIO_CPP_BUILD_OUTPUT`, so the run serves the worktree's GWT with the main checkout's built session; setting `RSTUDIO_CPP_BUILD_OUTPUT` yourself overrides all of this. See `scripts/`.
- `npm run test:report` -- opens the HTML report
- `npm run typecheck` -- `tsc --noEmit`

### Path Aliases

The `tsconfig.json` defines path aliases so imports stay clean:

| Alias | Directory |
|-------|-----------|
| `@fixtures/*` | `fixtures/*` |
| `@pages/*` | `pages/*` |
| `@actions/*` | `actions/*` |
| `@utils/*` | `utils/*` |

## Architecture

### Fixtures

The unified fixture (`rstudio.fixture.ts`) reads the per-project `mode` option (set in `playwright.config.ts`) and delegates to the appropriate launcher. It provides a shared `rstudioPage` (a Playwright `Page`) scoped to the worker, so all tests in a file share one RStudio session.

- **Desktop**: Kills any process still *listening* on this worker's CDP port (a leftover RStudio from a prior interrupted run), spawns RStudio with `--remote-debugging-port` and `--automation-agent`, connects via `chromium.connectOverCDP()`, waits for the console to be ready.
- **Server**: When `PW_RSTUDIO_SERVER_URL` is unset, spawns a private in-tree `rserver-dev` per worker with sandboxed env (`--auth-none`, `--automation-agent`, isolated `HOME` / config / data dirs) and points `--rsession-path` at a generated wrapper script that carries the sandbox `HOME`, `R_LIBS_USER`, and the Copilot plaintext-store flag into each rsession, and unsets `XDG_CONFIG_HOME` there. Otherwise connects to the configured external URL. Either way, launches Chromium (headless unless the run passes `--headed`), navigates to the server, and -- only if a login form is presented -- fills in `PW_RSTUDIO_SERVER_USER` / `_PASSWORD` before waiting for the IDE to load.

Both fixtures dismiss leftover save dialogs from previous runs.

`--automation-agent` is the flag that makes the IDE testable: rsession's `ApplicationAutomation` only installs `window.rstudio` (the command, preference, and document bridge driven from `@utils/commands`) when this is set. The Desktop fixture polls for `window.rstudio.ready === true` rather than a fixed sleep, which transparently rides out the loading page and (in GWT super dev mode) the transient "Compiling RStudio" page.

In CI mode, `globalSetup` does a warmup launch+shutdown of Desktop RStudio before any worker starts, so the first real test doesn't pay the cold-cache GWT-ready cost. This adds one extra launch to a CI run; set `PW_WARMUP_LAUNCH=0` to opt out, or `PW_WARMUP_LAUNCH=1` to force-enable it locally. Skipped for Server mode regardless.

Before any worker spawns, a Playwright `globalSetup` hook (`fixtures/sandbox-setup.ts`) creates a per-invocation **sandbox** directory under `os.tmpdir()` (or under `PW_SANDBOX_ROOT` if set) and exports its absolute path as the internal `PW_SANDBOX` environment variable. Every test-side artifact lives inside it. A matching `globalTeardown` (`fixtures/sandbox-teardown.ts`) removes the entire subtree at end of run -- unless a test failed or `PW_SANDBOX_SKIP_CLEANUP` is set, in which case the path is logged and the contents are left in place for triage. The auto-created `pw_sandbox_<rand>` subtree is the only thing that ever gets removed; if you set `PW_SANDBOX_ROOT` yourself, that parent directory is never touched.

The Desktop fixture launches RStudio against per-spec subdirs under the sandbox, set via environment variables and the Electron `--user-data-dir` switch. With `<sandbox>` = `$PW_SANDBOX` and `<rand>` = a random suffix:

| Setting | Value |
|----------|-------|
| `RSTUDIO_CONFIG_ROOT` | `<sandbox>/config_<rand>` |
| `RSTUDIO_CONFIG_HOME` | `<sandbox>/config_<rand>/config-home` |
| `RSTUDIO_CONFIG_DIR` | `<sandbox>/config_<rand>/config-dir` |
| `--user-data-dir` (Electron) | `<sandbox>/config_<rand>/electron-userdata` |
| `RSTUDIO_DATA_HOME` | `<sandbox>/data-home` (shared across specs in the invocation) |
| `HOME` / `USERPROFILE` | `<sandbox>/user-home` (single worker); `<sandbox>/user-home-<parallelIndex>` (parallel) |
| `R_LIBS_USER` | per-host template library (single worker); a per-worker hardlink clone of it (parallel) |

The `rstudio-prefs.json` (under `RSTUDIO_CONFIG_HOME`) is generated by merging defaults from `fixtures/base-prefs.jsonc` with an optional override from `PW_RSTUDIO_PREFS_OVERRIDE`; override values win per-key. The user's real RStudio profile and home dotfiles are untouched.

On Desktop, the IDE otherwise inherits the runner's environment, minus anything that looks like a credential: names containing `PASSWORD`, `SECRET`, `TOKEN`, `CREDENTIAL`, `API_KEY`, and similar shapes, plus the variables `POSIT_EMAIL`, `COPILOT_USER`, `PW_RSTUDIO_SERVER_USER`, and `E2E_INSIGHTS_API_URL` (`withoutCredentials` in `utils/env.ts`). Matching by name is a heuristic: a secret whose name has none of those shapes (a connection URL with an embedded password, say) has to be added to the list in `utils/env.ts`. The sign-in flows and reporters that use them run in the runner, and anything the IDE can read can surface in a screenshot or trace of a published report. If the IDE ever does need one, add it explicitly to the launch environment in the fixture, after the scrubbed copy. A spawned server starts from the same scrubbed copy, but its rsessions only ever see what the fixture's wrapper script exports (see Server Mode above), so a credential added to those exports bypasses the scrub; an external server's sessions have their own environment, which the runner's never reaches.

Because each Desktop launch has its own `--user-data-dir`, RStudio's single-instance attaching no longer applies between worker launches -- each spawn is a fresh, independent IDE process.

Running in parallel: the suite defaults to `workers: 1` (see `playwright.config.ts`), but you can raise it (`npm run test:desktop-dev -- --workers=4`). `fullyParallel` stays off, so parallelism is at the file level -- each worker owns whole spec files and runs them serially. The per-worker CDP / dev-server / logger ports are already derived to avoid collisions; the two shared writers are partitioned per worker only when `workers > 1` (resolved into `PW_TOTAL_WORKERS` by `globalSetup`):

- `HOME` / `USERPROFILE` get a per-worker copy of the seeded template home (`user-home-<parallelIndex>`), so RStudio user state, command history, and seeded AI credentials don't collide.
- `R_LIBS_USER` becomes a per-worker *hermetic* hardlink clone of the prebuilt template library (not layered with it). Each worker can install or remove packages independently -- including the uninstall/reinstall tests -- without racing on a shared library or leaking changes across workers. Clones persist beside the template (`<template>-w<N>`); delete them to force a refresh after changing `required-packages.txt`.

`RSTUDIO_DATA_HOME` and `RSTUDIO_CONFIG_*` are already per-spec, and the sandbox `data-home/pai` is only ever read (symlinked into each spec), so those need no further partitioning. Each worker is a full Electron IDE + R session, so the practical worker ceiling is roughly half the host's cores before contention erodes the gains.

`PW_SANDBOX` resolves to a runner-side path. When the rsession runs on the same host as the test runner (Desktop, or Server pointed at `localhost`), the R workdir is created inside `PW_SANDBOX`, so `globalTeardown` removes it as part of the umbrella cleanup. When the rsession runs on a remote host (Server pointed at a non-`localhost` URL), `PW_SANDBOX` doesn't exist on the rsession filesystem, so the R workdir is created under R's own `dirname(tempdir())` instead. That keeps Server tests working against remote rsession, with one caveat: remote R-side workdirs aren't covered by `globalTeardown` and will accumulate on the rsession host across runs.

`HOME` / `USERPROFILE` point at a sandboxed `user-home/`. By default nothing is seeded there, so user dotfiles (`~/.Rprofile`, `~/.Renviron`, `~/.R/`, `~/.gitconfig`, `~/.ssh/`, etc.) are absent for tests. AI provider credentials are the exception. Both providers are handled by the `setup` project (`tests/auth.setup.ts`), which auto-detects each provider's credential source independently. **Posit AI**: if `POSIT_EMAIL`/`POSIT_PASSWORD` are set it runs the OAuth device-flow sign-in against `login.posit.cloud` and writes a fresh token store; otherwise, if you're signed in to Posit AI locally and the seed kill-switch is unset, it copies only the local token store (`~/.posit/ai/auth/data.json`) into the sandbox -- no skills, workspaces, or other state; if neither applies it provisions nothing and the Posit AI tests skip. Note that the copy is whole-file: that store can hold credentials besides the Posit AI OAuth token (an `auth:anthropic:apikey` entry, for instance), and those travel with it -- into the sandbox, and on an external-server run onward to the remote account. A plain API key has no hourly expiry to bound the exposure the way the OAuth token does, so prefer the sign-in flow, or a dedicated account, when the store holds one. **GitHub Copilot**: if `COPILOT_USER`/`COPILOT_PASSWORD` are set (use a dedicated test account; `COPILOT_TOTP_SECRET` additionally if it has 2FA), the setup spawns the copilot-language-server against the sandbox user-home, completes GitHub's OAuth device-flow sign-in in a headless browser, and lets the agent write its own credential store (`auth.db`) -- exactly what a real sign-in through the IDE produces; otherwise, if the local Copilot config dir exists (`~/.config/github-copilot`, or `%LOCALAPPDATA%\github-copilot` on Windows) and the seed kill-switch is unset, it copies that into the sandbox; if neither applies the Copilot tests skip. Tests gate on the on-disk stores (not env flags) via `requireAiCredentials()`, with skip reasons drawn from the per-provider status files the setup writes, so a missing credential surfaces as "skipped: no credentials" rather than a test timeout. The same gate probes each provider's services from the runner (`utils/network.ts`; the host list lives next to the provider table in `utils/ai-credentials.ts`), so a runner that cannot reach Posit AI or GitHub skips those suites instead of failing inside them -- and `failUnlessAiServiceGone()` lets a suite re-probe after a completion times out, turning a mid-run outage into a skip while a timeout with the service still answering stays a real failure. The Posit Assistant chat actions (`actions/chat_pane.actions.ts`) re-probe the same way when setup or a reply never arrives, and skip a turn that ends with Posit AI reporting a failure on its side: rate limited, overloaded, or a 5xx outright, and a network-level "Error making request" (no HTTP status) only when the re-probe confirms the outage -- otherwise the test's own checks decide. A deterministic problem with credentials that were deliberately set -- a rejected GitHub login, a Posit AI password that fails, an account with no Copilot access -- fails the whole run outright, independent of strict mode: setting credentials is an intentional signal that the sign-in flow should be exercised, so a failure there is a real problem, not something to skip past. `PW_AI_AUTH_STRICT=1` upgrades those skips to a run failure: the `setup` project fails when a provider ends up without credentials, for runs that expect credentials to be present (e.g. CI once secrets are wired in), so a broken credential source turns the run red instead of green-with-skips. `PW_SANDBOX_NO_SEED_CREDENTIALS=1` is the global seed kill-switch: it blocks both providers' local-store copies (the sign-in flows are unaffected, since they copy nothing from the local machine). The live sign-ins happen only when the respective credentials are set -- the `setup` project runs unconditionally, even when no AI test is selected. Mind the cost of leaving credentials set (e.g. in `.env.local`): every subsequent run then pays the live sign-ins before any test, even a run selecting a single non-AI test. For fast local iteration while already signed in locally, no configuration is needed; set the credentials to exercise the sign-in flows instead (and unset them afterward). Whenever the sandbox is left on disk (a test failure, `PW_SANDBOX_SKIP_CLEANUP`, or a failed delete), teardown scrubs the tokens first (and warns loudly if any could not be removed), so a preserved sandbox should hold no credentials. A cancelled run (SIGTERM to the runner) scrubs them too; a hard kill, a crash, or a failed scrub can still leave tokens behind, in which case delete the sandbox by hand.

Quick reference (the setup auto-detects the source; "signed in locally" means a valid local Posit AI token store exists; setting exactly one of `POSIT_EMAIL`/`POSIT_PASSWORD` is an error that fails the run):

| `POSIT_EMAIL`/`POSIT_PASSWORD` | Signed in locally | `PW_SANDBOX_NO_SEED_CREDENTIALS` | Posit AI Tests | Sandbox token store |
|---|---|---|---|---|
| set | either | either | Run (sign-in) | Fresh token store written after sign-in; nothing copied from the local machine |
| unset | yes | unset | Run (copy) | Local token store copied in; no skills, workspaces, or other state |
| unset | either | set | Skipped (copy suppressed) | Not provisioned |
| unset | no | unset | Skipped (not signed in locally) | Not provisioned |

GitHub Copilot follows the same shape (setting exactly one of `COPILOT_USER`/`COPILOT_PASSWORD` is likewise a run-failing error; "signed in locally" means the local Copilot config dir holds a signed-in `auth.db`):

| `COPILOT_USER`/`COPILOT_PASSWORD` | Signed in locally | `PW_SANDBOX_NO_SEED_CREDENTIALS` | Copilot Tests | Sandbox credential store |
|---|---|---|---|---|
| set | either | either | Run (agent sign-in) | Fresh `auth.db` written by the copilot-language-server; nothing copied from the local machine |
| unset | yes | unset | Run (copy) | Local config dir copied in |
| unset | either | set | Skipped (copy suppressed) | Not provisioned |
| unset | no | unset | Skipped (not signed in locally) | Not provisioned |

Tests default to a fully authenticated RStudio (whatever the run provisioned). To test signed-*out* behavior, declare the state per file (worker-scoped, so it can't go inside a describe block) with the `aiAuth` fixture option:

```ts
test.use({ aiAuth: { positai: 'none' } });        // signed out of Posit AI
test.use({ aiAuth: { copilot: 'none' } });        // signed out of Copilot
test.use({ aiAuth: { positai: 'none', copilot: 'none' } });
```

Omitted providers stay authenticated. The option is worker-scoped: Playwright runs tests with a different `aiAuth` value in their own worker, whose RStudio launches against a lazily created credential-stripped copy of the user home (`user-home-no-<provider>...`) -- the shared home is never mutated, and the running IDE only reads credentials at launch, so the relaunch is what makes the state real. Each launch re-strips the declared providers, so a test that signs in mid-test can't leak that state into the next launch. Group same-state tests in one file to avoid paying a relaunch per switch. The stripped-home variants are covered by the teardown credential scrub like every other `user-home*` directory. The option only works where the harness controls the launch HOME: declaring it while `PW_RSTUDIO_SERVER_URL` points at an external server is an error (the harness can't sign an external server out of anything).

The Posit Assistant tests normally download the official assistant package into the sandbox `data-home`. To run them against a locally built assistant instead, set `PW_SEED_PAI` to the `pai` directory the assistant repo's `npm run deploy:rstudio` publishes to, and `globalSetup` seeds the slot it selects into `data-home/pai` as an installed version slot, from which each per-spec data home is provisioned (see Environment Variables).

On Windows, `globalSetup` pre-creates `user-home/AppData/Roaming/` and `user-home/AppData/Local/` because Electron's `app.getPath('appData')` fails at startup if those subdirs don't exist under the redirected `USERPROFILE` (the "Failed to get 'appData' path" popup). The same kind of scaffolding will likely be needed for macOS Desktop (`~/Library/Application Support`) and Linux Desktop (`~/.config`) when those platforms get tested.

### Page Objects

Page objects define **locators and low-level helpers** — where elements are and how to interact with them at the DOM level. Example: `typeInConsole(page, command)`.

### Actions

Actions define **higher-level operations** that compose multiple page-object calls. Example: `consoleActions.ensurePackages(['dplyr'])` checks for a package, installs it if missing, and verifies success.

## Writing Tests

### Basic Structure

```typescript
import { test, expect } from '@fixtures/rstudio.fixture';

test.describe('Feature name', () => {
  test('does something', async ({ rstudioPage: page }) => {
    // test code
  });
});
```

### Conventions

- **Parallel safety**: Default to `test.describe()`. Use `test.describe.serial()` only when tests share state (e.g., multi-turn chat conversations).
- **Failing tests**: Use `test.fixme()` — never comment tests out.
- **Cleanup**: prefer a `beforeAll` calling `consoleActions.resetSourcePane()` over per-test cleanup. That helper leaves the source pane in a single-Untitled-tab state -- it avoids the no-tabs/has-tabs HIDE animation race (#17738) that `closeAllBuffersWithoutSaving` triggers, and gives every test a known starting state. Use `saveAllSourceDocs` → `closeAllSourceDocs` only when the test must flush in-editor edits to disk.
- **File naming**: Test files use snake_case: `feature_name.test.ts`.
- **Temporary files**: Use timestamps (`test_${Date.now()}.R`) to avoid collisions.

### Selector Hierarchy

Prefer selectors in this order:

1. **Stable RStudio IDs** — e.g., `#rstudio_console_input`
2. **ARIA / role-based** — `getByRole()`, `aria-label`
3. **CSS attribute selectors** — `[class*=...]`, `[id^=...]`
4. **XPath** — only when CSS can't express it
5. **Never** `gwt-uid-XXXX` — these change on every restart

### Ace Editor Interactions

The console and source editor use Ace, which has a hidden textarea behind an overlay:

- **Always** `focus()` on `.ace_text-input`, never `click({ force: true })` — Ace moves the textarea to the top of the window for a moment while focusing it, so a forced click can land on the page header, and the typing that follows is lost
- **To place the cursor**, click the visible text (`.ace_content`) or use the Ace API
- **Use `pressSequentially()`** for typing in the console/editor — ensures character-by-character detection
- **Never** use `ace.edit(element)` — it reinitializes the editor and breaks Copilot/NES

### Cross-Platform

Tests run on Windows, macOS, and Linux. Key rules:

- Use `ControlOrMeta` for shortcuts that are Cmd on macOS and Ctrl elsewhere (e.g., `ControlOrMeta+s` for Save).
- Use plain `Control` for shortcuts that are literally Ctrl on every platform, including macOS (e.g., `Control+Enter` for Run Line, `Control+l` for Clear Console). Using `ControlOrMeta` for these fires Cmd on macOS, which does something else entirely.
- Use `process.platform` guards for platform-branched keys like `Control+End` (Windows/Linux) vs `Meta+ArrowDown` (macOS).

### Sandbox (R-side scratch directory)

Specs that create files or directories on disk must route those writes into a **workdir** -- a unique per-spec subdirectory under the per-invocation sandbox at `$PW_SANDBOX` -- so tests don't pollute `~/`, the repo tree, or wherever R's cwd happens to be.

```typescript
import { useSuiteSandbox } from '@utils/sandbox';

const sandbox = useSuiteSandbox();

test('writes land in sandbox', async ({ rstudioPage: page }) => {
  await typeInConsole(page, `writeLines("hi", "${sandbox.dir}/foo.txt")`);
});
```

`useSuiteSandbox()` registers a `beforeAll` hook that creates the workdir under `$PW_SANDBOX` and `setwd()`s into it. `sandbox.dir` is populated before any test runs; use it when you need an absolute path. If you only need relative paths to land in the workdir, calling `useSuiteSandbox();` and discarding the return value is enough -- cwd is already redirected. There is no `afterAll` cleanup: the `globalTeardown` removes the entire `$PW_SANDBOX` subtree at end of run.

**Wizard-driven tests:** the New Project Wizard's parent-directory field is read-only. `setwd()` doesn't redirect it -- override the `default_project_location` preference via `.rs.api.writeRStudioPreference()` and restore it in `afterAll`. See `create_projects.test.ts` for the pattern.

**Tests that exercise a user-home-relative product path** (e.g. `chat-user-skills.test.ts` exercises `~/.posit/assistant/skills/` for its user-level skill) should resolve `~` against the sandbox's redirected user-home, not against the runner's `os.homedir()`. The rstudio child process and its descendants (Databot, etc.) inherit `HOME` / `USERPROFILE` = `$PW_SANDBOX/user-home`, so the absolute path to use is computed from `process.env.PW_SANDBOX`. Guard against the environment variable being unset so a setup-ordering regression fails loud rather than producing `undefined/user-home`:

```ts
const PW_SANDBOX = process.env.PW_SANDBOX;
if (!PW_SANDBOX) throw new Error('PW_SANDBOX is not set');
const USER_HOME = path.join(PW_SANDBOX, 'user-home');
// ... then path.join(USER_HOME, '.posit', 'assistant', 'skills', ...)
```

Don't compute paths from Node's `os.homedir()` -- that returns the host home, which the rstudio child can't see.

**Low-level helper:** `createSandbox` is also exported from `@utils/sandbox` if you need to create an extra workdir under `$PW_SANDBOX` without going through `useSuiteSandbox()`.

### Overriding RStudio prefs

Suite-wide RStudio prefs come from `fixtures/base-prefs.jsonc`. To override one for a test run without editing that file, point `PW_RSTUDIO_PREFS_OVERRIDE` at a JSON or JSONC file containing the keys to override. The override merges per-key on top of the base, with override values winning.

```bash
PW_RSTUDIO_PREFS_OVERRIDE=/path/to/my-prefs.json npx playwright test ...
```

### Package Dependencies

`globalSetup` pre-installs a baseline manifest of CRAN packages into the shared `R_LIBS_USER` cache (see *R package pre-population* under Environment Variables). For tests using a package that's already in the manifest (`required-packages.txt`), no extra setup is required.

For tests using a package outside the manifest, add it via `ensurePackages` in `beforeAll`. The helper installs into the same cache, so subsequent runs install nothing:

```typescript
test.describe('Tests needing packages', () => {
  let missingPackages: string[] = [];
  test.beforeAll(async ({ rstudioPage: page }) => {
    missingPackages = await consoleActions.ensurePackages(['dplyr']);
  });
  test('my test', async ({ rstudioPage: page }) => {
    test.skip(missingPackages.length > 0, `Missing: ${missingPackages.join(', ')}`);
    // ...
  });
});
```

If you find yourself adding the same package to many tests, promote it into `required-packages.txt` so it gets pre-installed once at setup time.

### Database connections (Connections pane tests)

The specs under `tests/panes/connections/` drive the New Connection wizard
against real databases. `globalSetup` arranges both halves, with zero
configuration by default:

- **Driver registration** is sandbox-local on macOS/Linux: `ODBCSYSINI`
  points the session at a generated `odbcinst.ini` under the run's sandbox,
  registering each target driver found on the machine (see
  `utils/db-targets.ts` for the per-platform library paths). Windows has no
  ODBCSYSINI equivalent, so there drivers are registered machine-wide under
  a sandbox-owned name instead, and unregistered again at teardown (see
  `utils/connections.ts`). Either way the machine's own drivers are never
  overwritten, and a snippet file is placed beside the registered driver so
  the wizard renders labeled parameter fields, the same path the
  professional drivers take.
- **The databases**: PostgreSQL is a throwaway server provisioned into the
  sandbox on a nonstandard port (127.0.0.1:55432, database `pwpostgresql`,
  role `pwtest`) and stopped and deleted at teardown. SQLite needs no server
  at all -- the driver just opens a file
  (`<sandbox>/db/sqlite/pwsqlite.db`). Tests seed their own schemas and
  tables through DBI. If something is already listening on a target's port
  it is reused and left running. MySQL is currently parked (deactivated to
  cut one server install from CI, not removed -- its descriptor and
  provisioning scripts stay in the repo); see `ALL_DB_TARGETS` in
  `utils/db-targets.ts` to re-enable it.

The specs iterate over every engine in `ALL_DB_TARGETS`
(`utils/db-targets.ts`); an engine whose driver or server is absent skips
with a reason rather than failing. Adding a server-backed engine needs a new
descriptor plus a `scripts/db/<engine>/<os>.{sh,ps1}` provisioning script; a
file-backed engine (like SQLite) needs no provisioning script at all.

Prerequisites on macOS: `brew install unixodbc psqlodbc sqliteodbc
postgresql@17` (any `postgresql@N` provides the server binaries). When a
driver or database is unavailable, or provisioning fails, the affected specs
skip with a reason naming the missing piece (recorded in
`<sandbox>/db/status.json`); a timeout still fails. CI installs the same
stack per platform via `scripts/db/install-deps/`.

To point a target at an existing database instead (e.g. one reachable from a
remote Server's rsession), set the single per-target override
(`PW_DB_<ID>`) and no local provisioning happens for that engine:

```bash
PW_DB_POSTGRES="host=db.example.com;port=5432;database=x;user=y;password=z" \
  npm run test:server ...
```

## Accessibility Tests

`tests/a11y/` scans RStudio Server with [axe-core](https://github.com/dequelabs/axe-core) for WCAG problems: by default WCAG 2.2 Level A and AA (see *Rule set* for other levels and versions). Each test scans one UI state, named after its file: `initial-state` (a new session with default preferences, once `window.rstudio.ready` is true and the console input and Files pane toolbar are visible), `packages-pane` (that, with the Packages pane in place of Files), `help-home` (that, with the Help pane on its home page in place of Files), `viewer-empty` (that, with the Viewer pane, before anything has been viewed, in place of Files), `viewer-html` (that, with the Viewer pane showing a static HTML page from the session tempdir), `plots-empty` (that, with the Plots pane, before anything has been plotted, in place of Files), `plots-one` and `plots-two` (that, after `plot(1)`, and after `plot(1)` then `plot(2)`), `presentation-empty` (that, with the Quarto Presentation pane, before any preview, in place of Files), `history-pane`, `connections-pane` and `tutorial-pane` (that, with the History, Connections or Tutorial pane in place of Environment; Tutorial on its home page once it lists tutorials or asks for learnr), `tabset1-minimized` (that, with the Environment pane minimized to its tab strip), `environment-pane-list-empty` and `environment-pane-grid-empty` (that, with the empty Environment pane in its List or Grid view), `environment-pane-list-populated` and `environment-pane-grid-populated` (the same views listing a sample of R objects, with the pane zoomed so that every row is in view: axe skips rows scrolled out of view in rules like `color-contrast` and `target-size`), `untitled-r-script` (that, with a new, empty R script open), `open-file-dialog` (that, with the Open File dialog showing the working directory), and one state per pane of Tools > Global Options, and per tab of a pane with a tab control, named after both (e.g. `global-options-code-display`, `global-options-console`), and per pane of Tools > Project Options in a new, empty project (e.g. `project-options-build-tools`). The panes and tabs are read from the dialogs, so the ones the server hides (e.g. Publishing) are left out and new ones are scanned without a test change. `history-pane`, `tutorial-pane`, `tabset1-minimized`, the empty `environment-pane` states and `untitled-r-script` also show the empty Plots pane in place of Files (`withPlotsInsteadOfFiles` in `utils/a11y-tabs.ts`): once an earlier session in the run has quit and written `~/.Rhistory`, the Files list has a row, and its focusable cell has no role, which `initial-state` reports. Any violation fails the test. axe's `incomplete` ("needs review") results are reported and counted but never fail it. A scan also fails, before running axe, if `<html>` or `<body>` has `overflow: hidden` and doesn't cover the window: axe treats everything outside that box as hidden and skips it, so rules like `color-contrast` would quietly check almost nothing (#19747). `tests/a11y/scan-roots.test.ts` pins that check against a synthetic page.

```bash
PW_A11Y=1 npx playwright test --project=server                          # spawns the in-tree rserver-dev
PW_A11Y=1 PW_A11Y_EXPERIMENTAL=1 npx playwright test --project=server   # plus experimental rules
PW_A11Y=1 PW_A11Y_BEST_PRACTICES=1 npx playwright test --project=server # plus axe best practices
PW_A11Y=1 PW_A11Y_LEVEL=AAA PW_A11Y_WCAG_VERSION=2.1 npx playwright test --project=server   # WCAG 2.1 A/AA/AAA
```

`PW_A11Y=1` runs only `@a11y` tests, in Server mode only (any other mode is an error), without the `setup`/`auth-teardown` projects and with retries off. Without it, `@a11y` tests are excluded from every run, so no automatic workflow runs them. On CI, dispatch *Test: E2E Playwright RStudio Accessibility (Server, Ubuntu 24, Open Source)* (its `level`, `wcag_version`, `include_best_practices` and `include_experimental` inputs set the rule set; from the CLI, `gh workflow run os-test-e2e-rstudio-a11y-server-os-ubuntu-24.yml -f level=AAA -f wcag_version=2.1`), or the Server workflow with `a11y` checked. `PW_A11Y`, `PW_A11Y_BEST_PRACTICES` and `PW_A11Y_EXPERIMENTAL` accept `1`/`true` (on) and `0`/`false`/empty/unset (off), case-insensitively; `PW_A11Y_LEVEL` and `PW_A11Y_WCAG_VERSION` accept only the values listed below, or empty/unset for the default; anything else stops the run (the `PW_A11Y_*` rule-set variables are read only when `PW_A11Y` is on).

**Rule set.** Scans select axe's WCAG tags for every level up to `PW_A11Y_LEVEL` (`A`, `AA` or `AAA`; default `AA`) in every WCAG version up to `PW_A11Y_WCAG_VERSION` (`2.1` or `2.2`; default `2.2`). The default selects `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`; `AAA` adds `wcag2aaa` (axe has no 2.1 or 2.2 AAA rules), and `2.1` drops `wcag22aa`. Selecting by tag is what runs `target-size`, the WCAG 2.2 AA rule axe leaves off by default. `PW_A11Y_BEST_PRACTICES` adds axe's `best-practice` rules, which map to no WCAG success criterion (e.g. `landmark-main-is-top-level`, `region`); their violations are tagged `best-practice` in the results. axe's experimental rules are excluded unless `PW_A11Y_EXPERIMENTAL` is on, which adds the experimental ones within the selected tags (e.g. `p-as-heading`, 1.3.1 Level A) and filters out the rest. The rule set, e.g. `WCAG 2.2 AA` or `WCAG 2.2 AA + best practices`, is recorded in each state's results and on the Summary page. `tests/a11y/scan-config.test.ts` pins this behavior against a synthetic page. axe and `@axe-core/playwright` are pinned exactly, so the rule set only changes when they are bumped; bump both together and run the suite, self-test included.

**Results.** Each scan attaches `a11y-state.png` (the page as scanned), `axe-results.json` (violations and incomplete results) and `axe-violations.txt`, and adds `a11y-rules` and `a11y-incomplete` annotations. In `axe-violations.txt` each node leads with its HTML snippet: CI builds obfuscate GWT CSS class names, so the CSS target is the least readable part. On CI the merge job reads every state's files (`scripts/a11y-report.ts`) and writes one report to the run's Summary page: one collapsible section per rule with its help link, then each distinct problem -- the rule on one element, matched by axe's target selector -- once, with the states it was seen in and its node in the `axe-violations.txt` format. Up to 10 problems are shown per rule; each state's `axe-violations.txt` has the rest. Incomplete results follow in one collapsed *Needs review* section in the same format, with `axe-results.json` holding any past the cap. State names link to `a11y-screenshots.html`, every state's screenshot on one page, uploaded unzipped so it opens in the browser. GitHub drops `#fragment`s from artifact links, so each link opens the page's top, which lists the states.

**Adding a state.** Add a test file under `tests/a11y/`, named for the state, with one test tagged `@a11y @server_only` using the `a11yPage` fixture from `fixtures/a11y.fixture.ts`: drive the UI from the fresh session, wait for it to settle, then `scanA11y(a11yPage, testInfo)` and `expect(violationSummary(results)).toEqual([])`. The fixture marks the test's output dir with the state name before the session starts, so a state whose test fails before its scan is reported as not scanned; two tests in one file would claim the same state, which fails the report. A test can instead scan several states in one session, as `environment-pane` and the options dialogs (`utils/a11y-options-dialog.ts`) do: it calls `declareStates(testInfo, subStates)` with every sub-state before scanning any, which replaces the file's state with `<file state>-<sub-state>` for each, so one the test never reaches is reported as not scanned, then passes each sub-state's name to `scanA11y`. Each test gets a new rsession, which is not the same as default user state. On CI (one installed server, one test user) both prefs and user state persist across tests. Locally, prefs do not persist (each spawned rserver gets a fresh config home) but user state does (every spawn in a run shares the sandbox data home). So a state test that changes prefs or layout must restore them, before its assertion: one that forgets passes locally and leaks into later tests on CI. A pane's selected tab is client state, sent on a 5-second passive timer, so restoring it means waiting for that save; `withFilesTabsetTab` and `withEnvironmentTabsetTab` (`utils/a11y-tabs.ts`) do both for a tab in the Files or Environment tabset. A pane's minimized state is client state on the same timer; `tabset1-minimized` restores the pane and waits for that save. The Environment pane's view and a pane's zoom are saved the same way; `environment-pane` restores both, and removes the objects it created. Open documents need no restore: the fixture closes them all before quitting the session. The options dialogs are cancelled, so no option changes. `project-options` closes its project, which the next session would otherwise reopen, and clears the Recent Projects list it was added to, when that list was empty before the test.

**Limits.** axe checks only the automatable subset of WCAG; a clean scan is not WCAG 2.2 AA conformance. The scanned session also differs from a stock first session in two ways: `--automation-agent` is on (needed for `window.rstudio.ready`), and on CI the test user's home contains `R/` (the provisioned R library).

## Tags

Tests use [Playwright tags](https://playwright.dev/docs/test-annotations#tag-tests) to indicate platform, edition, and product tier constraints. Apply tags via the `tag` option on `test()` or `test.describe()`:

```typescript
test.describe('Feature', { tag: ['@desktop_only'] }, () => { ... });
test('specific test', { tag: ['@macos_only'] }, async ({ rstudioPage: page }) => { ... });
```

### Available Tags

| Tag | Meaning |
|-----|---------|
| `@parallel_safe` | Test can run in parallel without interfering with other tests |
| `@serial` | Test must run sequentially (modifies shared state, restarts sessions, etc.) |
| `@macos_only` | Test only applies on macOS |
| `@windows_only` | Test only applies on Windows |
| `@linux_only` | Test only applies on Linux |
| `@desktop_only` | Test only applies to RStudio Desktop |
| `@server_only` | Test only applies to RStudio Server |
| `@pro_only` | Test requires RStudio Pro |
| `@os_only` | Test only applies to open-source RStudio |
| `@ai` | Test exercises an AI feature (Copilot ghost text / NES, Posit Assistant chat). Useful for skipping AI-dependent suites in offline or no-credential runs. |
| `@chat` | Test covers the Posit Assistant chat pane (everything under `tests/panes/posit-assistant-chat/`). A narrower selector than `@ai`: use it to run the Assistant suite without the Copilot/NES code-suggestion tests. Most `@chat` tests are also `@ai`; the exception is `chat-guardrails-paths.test.ts`, which exercises the guardrails from the R console with no AI provider in the loop. |
| `@smoke` | Long, low-information liveness check. Excluded by default (redundant alongside the full suite); opt in with `PW_RUN_SMOKE=1`. |
| `@a11y` | Accessibility (axe-core) scan or its self-test, under `tests/a11y/`. Runs only with `PW_A11Y=1` (Server); excluded from every other run. See *Accessibility Tests*. |

### Filtering by Tag

The config defines two selectable **projects** -- `desktop` and `server` (plus the `setup` auth project, which does no tag filtering) -- each with a `grepInvert` computed at config load:

- **OS**: `desktop` excludes OS-only tags that don't match the host (`os.platform()`); `server` always excludes `@windows_only|@macos_only` (server targets Linux).
- **Edition**: `PW_RSTUDIO_EDITION=os` (default) excludes `@pro_only`; `PW_RSTUDIO_EDITION=pro` excludes `@os_only`.
- **Mode**: each project also excludes the opposite mode's tag (`@server_only` from `desktop`, `@desktop_only` from `server`).
- **Smoke**: `@smoke` is excluded from both projects by default; set `PW_RUN_SMOKE=1` to include it.

Select a project with `--project`:

```bash
npx playwright test --project=desktop
npx playwright test --project=server
```

`PW_RSTUDIO_MODE=desktop|server` is a fallback for shell aliases when `--project` isn't passed. **`--project` wins** when both are set.

You can also filter manually with `--grep` and `--grep-invert`:

```bash
# Run only tests with a specific tag
npx playwright test --grep @desktop_only

# Exclude a single tag
npx playwright test --grep-invert @pro_only

# Exclude multiple tags
npx playwright test --grep-invert "@pro_only|@server_only"

# Skip AI-dependent tests (Copilot/NES + Posit Assistant chat)
npx playwright test --grep-invert @ai

# Run only the Posit Assistant chat tests (skips Copilot/NES)
npx playwright test --grep @chat
```

You can also exclude tests by file path with `PW_TEST_IGNORE` (whitespace-separated globs):

```bash
# Exclude a single file
PW_TEST_IGNORE="**/code_suggestions.test.ts" npx playwright test

# Exclude an entire directory
PW_TEST_IGNORE="**/posit-assistant-chat/**" npx playwright test

# Combine both
PW_TEST_IGNORE="**/code_suggestions.test.ts **/posit-assistant-chat/**" npx playwright test
```

#### Summary: four ways to filter

|               | Include                                              | Exclude                                                    |
|---------------|------------------------------------------------------|------------------------------------------------------------|
| By file path  | `npx playwright test foo.test.ts` (positional arg)   | `PW_TEST_IGNORE="**/foo.test.ts" npx playwright test`      |
| By test title | `npx playwright test --grep "pattern"`               | `npx playwright test --grep-invert "pattern"`              |

Include sets the candidate pool; exclude trims it. When both apply, exclude wins.

## Environment Variables

| Variable | Mode | Required | Description |
|----------|------|----------|-------------|
| `PW_RSTUDIO_MODE` | Both | No | Fallback for `--project` (`desktop` or `server`); `--project` wins if both set. Default: `desktop`. |
| `PW_RSTUDIO_EDITION` | Both | No | `os` (default) or `pro`. Filters out `@pro_only` or `@os_only` tagged tests. |
| `PW_CDP_PORT` | Desktop | No | Override the CDP port (default: 9231 + per-checkout offset + worker index) |
| `PW_RSTUDIO_DEV` | Desktop | No | Set to `1`/`true` to launch the in-tree dev build via `npm run start` in `src/node/desktop` instead of the installed RStudio binary. Assumes the rest of the product is already built. |
| `PW_RSTUDIO_SERVER_URL` | Server | No | Full URL, e.g., `http://10.0.0.1:8787`. If unset, a private in-tree `rserver-dev` is spawned per worker. |
| `PW_RSTUDIO_SERVER_PORT` | Server | No | Override the port in the URL |
| `PW_RSTUDIO_SERVER_USER` | Server | Conditional | Login username. Required only when the external server presents a login form; ignored for the in-tree spawn (`--auth-none`). |
| `PW_RSTUDIO_SERVER_PASSWORD` | Server | Conditional | Login password. Same conditional rule as `PW_RSTUDIO_SERVER_USER`. |
| `PW_RSTUDIO_SERVER_LOGIN_TIMEOUT` | Server | No | Post-login wait for the IDE console, in ms (default: 60000) |
| `PW_RSTUDIO_SERVER_RECOVER_CMD` | Server | No | Shell command run once when that wait times out, before the sign-in is retried; meant to record and kill a wedged rsession on an external server (see *Recovering a wedged session*). |
| `PW_RSERVER_BIN` | Server | No | Path to the `rserver` binary used by the in-tree spawn (default: `build/src/cpp/server/rserver` in the repo). |
| `PW_RSERVER_CONF` | Server | No | Path to the `rserver-dev.conf` used by the in-tree spawn (default: `build/src/cpp/conf/rserver-dev.conf` in the repo). |
| `RSTUDIO_PROJECT_ROOT` | Server | No | Override the repo-root path passed into the in-tree `rserver-dev`'s environment. Defaults to the resolved repository root. |
| `RS_DB_MIGRATIONS_PATH` | Server | No | Override the server database migrations directory passed to the in-tree `rserver-dev`. Defaults to `src/cpp/server/db` under the repo root. |
| `PW_RSTUDIO_EXTRA_ARGS` | Desktop | No | Space-separated extra CLI args passed to RStudio (e.g., `--my-flag --other-option`) |
| `PW_RSTUDIO_PREFS_OVERRIDE` | Desktop | No | Path to a JSON/JSONC file whose keys override `fixtures/base-prefs.jsonc` per-key. |
| `PW_TEST_IGNORE` | Both | No | Space-separated globs of test paths to exclude (e.g., `**/foo.test.ts **/posit-assistant-chat/**`). Fills the gap that Playwright has no CLI option for path-based exclusion -- file inclusion uses positional CLI arguments, and title filtering uses `--grep`/`--grep-invert`. |
| `PW_SANDBOX_ROOT` | Both | No | Parent directory under which the per-invocation sandbox is created. Defaults to `os.tmpdir()`. |
| `PW_SANDBOX_ROOT_CREATE` | Both | No | Set to `true`/`1` to auto-create `PW_SANDBOX_ROOT` if missing. Default `false` -- fails loud on typos. |
| `PW_SANDBOX_SKIP_CLEANUP` | Both | No | Set to `true`/`1` to preserve the sandbox at end of run regardless of pass/fail. |
| `PW_SEED_PAI` | Both | No | Path to a locally built Posit Assistant install directory (e.g. `~/.local/share/rstudio/pai`, as produced by the assistant repo's `npm run deploy:rstudio`). The build under test is the slot the seed's `selected.json` names. `globalSetup` lays it out in the sandbox `data-home/pai` the way an install does -- `versions/<version>`, named by `selected.json` -- so tests exercise that local build instead of downloading the official package (rstudio/rstudio#18658; see `fixtures/pai-seed.ts`). The seed's other slots and any legacy `bin/` are not copied. A `bin/`-only tree (`npm run deploy:rstudio:legacy`, or an older assistant checkout) is refused, since this RStudio never reads `bin/`. Each per-spec data home then gets its own copy of the layout (slots hardlink-cloned), so an install run by one spec never reaches another. Fails loud if `selected.json` is missing or unreadable, doesn't name exactly one protocol, or names a slot without a well-formed `package.json` and `protocol.json`. RStudio writes `selected.json` too: running a 2026.10+ IDE against the deployed directory and accepting an update moves the selection to the new slot, so check the seeded version `globalSetup` logs. The seeded build's version and protocol must satisfy the IDE under test, or it will be treated as needing an update. |
| `POSIT_EMAIL` | Both | Conditional | Posit account email. Setting `POSIT_EMAIL` **and** `POSIT_PASSWORD` makes the `setup` project run the OAuth device-flow sign-in instead of copying the local token store; setting them is the way to exercise sign-in. If both are unset, the setup copies the local token store when signed in to Posit AI locally, else the Posit AI tests skip. Setting exactly one of the two is a configuration error: the run fails loud rather than silently falling back to the copy. |
| `POSIT_PASSWORD` | Both | Conditional | Posit account password. Paired with `POSIT_EMAIL`; see above. |
| `COPILOT_USER` | Both | Conditional | GitHub login (username, not email) of a dedicated Copilot test account. Setting `COPILOT_USER` **and** `COPILOT_PASSWORD` makes the `setup` project run the agent-driven Copilot device-flow sign-in (via the copilot-language-server, completed in a headless browser) instead of copying the local config dir. The account must have Copilot access (e.g. Copilot Free enabled). If both are unset, the setup copies the local Copilot config dir when present, else the Copilot tests skip. Setting exactly one of the two fails the run loud. |
| `COPILOT_PASSWORD` | Both | Conditional | That account's password. Paired with `COPILOT_USER`; see above. |
| `COPILOT_TOTP_SECRET` | Both | No | Base32 2FA secret for the Copilot test account, only needed if the account has an authenticator app enrolled. The sign-in flow generates the TOTP code from it. |
| `RSTUDIO_COPILOT_JS_FOLDER` | Both | No | Overrides where the Copilot sign-in flow looks for `language-server.js` (the copilot-language-server agent it spawns for the live sign-in). Same variable the IDE itself honors for the same purpose. Defaults to the folder bundled with the installed RStudio; set this if the agent lives elsewhere (e.g. a dev checkout). |
| `PW_SANDBOX_NO_SEED_CREDENTIALS` | Both | No | Global seed kill-switch. Set to `true`/`1` to block copying real credentials from the local machine into the sandbox: it suppresses both the GitHub Copilot config-dir copy and the Posit AI local token-store copy (so an otherwise-unconfigured run skips its AI tests). It does **not** affect the sign-in flows, which copy nothing from the local machine. Default (unset): host-copy allowed. Privacy: copied tokens live inside the sandbox during the run; teardown scrubs them whenever the sandbox is left on disk (and warns loudly if it can't). Set this opt-out to avoid copying them at all on machines that aren't dedicated test accounts. |
| `PW_AI_AUTH_STRICT` | Both | No | Set to `true`/`1` to make the `setup` project fail the run when a provider ends up without credentials (outcome `unavailable` or `login-failed`), instead of letting that provider's tests skip. Applies to both Posit AI and GitHub Copilot, and to the service reachability probe in `requireAiCredentials()`: an unreachable provider then fails the gated tests instead of skipping them. For runs that expect credentials to be present (e.g. CI once secrets are wired in): a broken credential source turns the run red instead of green-with-skips. Default (unset): the affected tests skip with a reason. |
| `PW_RSTUDIO_R_LIBS_USER` | Both | No | Override the R user-library template path (passed to rsession as `R_LIBS_USER`). Defaults to `~/.cache/rstudio-playwright/r-libs/%p/%v` on macOS/Linux and `%LOCALAPPDATA%\rstudio-playwright\r-libs\%p\%v` on Windows. R expands `%p` (platform) and `%v` (R x.y) at startup. The library lives outside the per-run sandbox so packages persist between runs. An empty value is treated as unset (i.e. the default applies), so a workflow can pass this conditionally -- a GitHub Actions `env:` value of `''` is exported as a defined empty string, not as an absent variable. The prep log names the library it resolved and where that came from (`[r-libs] user library: <path> [harness default]`). |
| `PW_RSTUDIO_R_LIBS_SKIP_PREP` | Both | No | Set to `true`/`1` to skip globalSetup's pre-population of the user library. Useful when running against an R install that already has everything, or to reproduce the empty-library popup behavior on purpose. |
| `PW_RSTUDIO_JULIA_BINDIR` | Both | No | The directory of the Julia executable for the Julia console specs (`tests/julia/`) to run, as the rsession host sees it. Defaults to the Julia found on the machine running the tests (`julia -e 'print(Sys.BINDIR)'`), which the session then runs directly: under the sandboxed home, a juliaup launcher would download a whole Julia on every run. The specs that start Julia are skipped where there is none (in CI, only some runner images come with one); see `utils/julia.ts`. |
| `PW_RSTUDIO_JULIA_DEPOT_PATH` | Both | No | `JULIA_DEPOT_PATH` for the session in the Julia console specs. CI sets it to the depot `os-e2e-deps` prepares and caches. Otherwise it defaults to a depot of the tests' own that persists between runs, `~/.cache/rstudio-playwright/julia-depot` on macOS/Linux and `%LOCALAPPDATA%\rstudio-playwright\julia-depot` on Windows, so only the first run installs and precompiles Tables.jl for JuliaConnectoR (a minute or so, and it needs the network); a depot the session can't write to (a server whose sessions belong to another user) is left unused, and Julia's default depot in that user's home is used instead. End a value with the path separator (`:`, or `;` on Windows) to keep Julia's bundled depots on the path. |
| `PW_RSTUDIO_JULIA_UNAVAILABLE` | Both | No | A reason to skip the Julia console specs that start Julia, shown as their skip reason. CI sets it when `os-e2e-deps` couldn't install Tables.jl into the Julia depot (Julia's package server being down shouldn't fail every e2e run). |
| `PW_WARMUP_LAUNCH` | Desktop | No | `1`/`true` to force a warmup launch in globalSetup; `0`/`false` to skip it. Default: on under CI, off locally. Skipped entirely in Server mode. |
| `PW_LAUNCH_ATTEMPTS` | Desktop | No | Number of attempts the in-fixture launch retry will make before giving up (default: `2`, i.e. one retry). |
| `PW_GWT_READY_TIMEOUT_MS` | Desktop | No | Override how long the fixture waits for `window.rstudio.ready === true` after CDP connects. Default: `60000` on CI, `30000` locally. |
| `PW_DEBUG_LAUNCH` | Desktop | No | Set to `1`/`true` to emit `[launch-timing]` traces (post-CDP wait steps) during startup. Diagnostic only; enabled on CI so launch failures show which phase exceeded the deadline. |
| `PW_DEBUG_PAGES` | Desktop | No | Set to `1`/`true` to emit `[debug-launch]` page-lifecycle traces (page created/navigated/load/close, console errors) for every page for the whole run, including popups like plot zoom. Diagnostic only. |
| `PW_DEBUG_AUTH_CAPTURE` | Both | No | Set to `1`/`true` to make the AI sign-in flows (Posit AI, GitHub Copilot, and any future provider login) write a numbered full-page screenshot and the page HTML into `test-results/` on every page load, plus a final capture before the browser closes (the failure-state record when a flow throws). Wired into the shared sign-in browser (`utils/auth-debug.ts`), so it applies to every flow automatically. For debugging provider login-page changes. Off by default: the setup project keeps Playwright artifacts off because credentials are typed into those pages, and the captures can include the username (passwords stay masked/unserialized). The page path (query string stripped) and title are logged under `PW_DEBUG_AUTH_STEPS`, not this flag. |
| `PW_DEBUG_AUTH_STEPS` | Both | No | Set to `1`/`true` to emit the sign-in flows' step-level console output: the browser narration (`[authorize-github]`, `[authorize-posit]`: which page is showing, which field is being filled, button state) and the Copilot agent's raw diagnostics (`[copilot-agent]`: LSP notifications, spawn/exit, `checkStatus` polling), and the final page line. Off by default, so a normal run reports only the `[auth-setup]` outcome milestones (started, complete, skipped, failed); the detail is opt-in for troubleshooting a flow. The output is authored text kept free of account identifiers (no username or device code), which is why it's a separate switch from `PW_DEBUG_AUTH_CAPTURE`. |
| `PW_ENV_FILE` | Both | No | Path (relative to `e2e/rstudio/`) to a dotenv file loaded by `playwright.config.ts` before any env reads. Default: `.env.local`. Setting this to a missing file is a hard error (so typos surface immediately). See *`.env.local` (dotenv)* below. |
| `PW_RUN_SMOKE` | Both | No | Set to `1`/`true` to include `@smoke` tests, which are excluded by default (they idle long enough to be flaky under parallel load). |
| `PW_CITATION_LIVE` | Both | No | Set to `1`/`true` to run the Insert Citation tests (`tests/panes/editor/citations.test.ts`) against the live doi.org, Crossref, DataCite and PubMed services instead of the local mock (`utils/citation-services.ts`), to check that `fixtures/citation-services.json` still matches what they answer. The failure-injection tests skip. The tests' expectations come from the fixtures, so a live search can also fail on ranking drift (a new record pushing the matches down) without any change in the services' contract. |
| `PW_A11Y` | Server | No | `1`/`true` runs the accessibility suite instead of the e2e suite: `@a11y` tests only, no setup projects, no retries. Requires `--project=server`. `0`/`false`/unset is off; any other value is an error. |
| `PW_A11Y_BEST_PRACTICES` | Server | No | `1`/`true` adds axe's best-practice rules (no WCAG success criterion) to accessibility scans. Same accepted values as `PW_A11Y`. |
| `PW_A11Y_EXPERIMENTAL` | Server | No | `1`/`true` adds axe's experimental WCAG rules to accessibility scans. Same accepted values as `PW_A11Y`. |
| `PW_A11Y_LEVEL` | Server | No | Highest WCAG level accessibility scans check: `A`, `AA` or `AAA` (lower levels included). Default: `AA`. Any other value is an error. |
| `PW_A11Y_WCAG_VERSION` | Server | No | WCAG version accessibility scans check: `2.1` or `2.2` (earlier versions included). Default: `2.2`. Any other value is an error. |
| `PW_TRACE` | Both | No | Playwright trace mode (`on`, `off`, `retain-on-failure`, etc.). Default: `retain-on-failure`, which under CI leaves out DOM snapshots and the network log; setting the variable, to any mode, records them. Validated against an allow-list so a typo fails loud instead of silently disabling capture. |
| `PW_SCREENSHOT` | Both | No | Playwright screenshot mode (`on`, `off`, `only-on-failure`). Default: `only-on-failure`. Same allow-list validation as `PW_TRACE`. |
| `PW_DEBUG` | Both | No | Set to `1`/`true` to enable the interactive debug harness: `waitForUserConsoleInput()` pauses the test with DevTools open for profiling instead of running through. |
| `PW_DEBUG_TIMEOUT_MS` | Both | No | Fallback timeout (ms) before a `PW_DEBUG` pause auto-resumes. Default: `3600000` (1 hour). |
| `PW_IGNORE_CLIENT_EXCEPTIONS` | Both | No | Set to `1`/`true` to stop the fixture from failing a test on uncaught client-side (GWT) exceptions. |
| `PW_HEARTBEAT_TIMEOUT_SECONDS` | Both | No | Idle window (no output), in seconds, after which the heartbeat run-wrapper treats the run as hung and kills it. Default: `300`. |
| `PW_STOP_GRACE_MS` | Both | No | Grace period (ms) for a spawned process to exit on stop before it's force-killed. Default: `30000`. |
| `PW_PROJECT_LABEL` | Both | No | Label for this run in report/blob file names (e.g. `desktop-macos`, `server-linux`). Defaults to the resolved mode. |
| `PW_SHARD`, `PW_SHARD_TOTAL` | Both | No | CI only. Which slice of the run this job is (`2` of `6`). `scripts/run-with-heartbeat.mjs` narrows the run to that slice's spec files, dealt by recorded duration (`scripts/shard-plan.mjs`, `shard-timings.json`); see `.github/e2e/README.md`. Don't pass `--shard` as well. `PW_SHARD` also names the shard's blob report. |
| `PW_SHARD_EXCLUDE` | Both | No | Set by `scripts/run-with-heartbeat.mjs`, not by hand: a JSON list of the spec files the other shards run, which `playwright.config.ts` adds to `testIgnore`. |
| `CONNECT_API_KEY` | Both | No | CI only. API key the E2E Test Insights reporter sends with its uploads; the engine workflows set it. A missing or rejected key only logs a warning. |
| `E2E_INSIGHTS_API_URL` | Both | No | CI only. Address the E2E Test Insights reporter sends results to. On sharded CI runs (`PW_SHARD`), the reporter is added only when this is set; it also needs `CONNECT_API_KEY`. |
| `PW_PROJECT` | Both | No | **Deprecated.** No longer used; it logs a warning and is ignored. Use `--project=desktop\|server` or `PW_RSTUDIO_MODE` instead. |

`PW_SANDBOX` itself is internal: it's set by `globalSetup` to the absolute path of the auto-created sandbox subtree and is read by workers, the R workdir helper, and `globalTeardown`. Don't set it manually. Neither AI provider uses an env flag for its credential gate: `requireAiCredentials()` reads the on-disk stores that the `setup` project writes (the Posit AI token store, the Copilot `auth.db`).

### R package pre-population

Because the Desktop and Server fixtures redirect `HOME` / `USERPROFILE` into the per-run sandbox, R computes an empty default user library and won't see the host user's installed packages. `globalSetup` works around this by pointing `R_LIBS_USER` at a stable per-host cache (see `PW_RSTUDIO_R_LIBS_USER` above) and pre-installing a manifest of packages that tests use -- the list lives in `required-packages.txt` (read at load by `fixtures/r-libs-setup.ts`). The check is idempotent (`installed.packages()` then `setdiff`), so a warm cache adds almost no startup time; the first run installs ~23 packages from CRAN (or PPM on Linux) and may take a few minutes.

## Variable Helpers

The examples above use shell-prefix syntax (`KEY=val cmd ...`) which works in bash/zsh but not in `cmd.exe` or PowerShell. Two helpers are wired in for cases where you want a per-run setup without permanently changing your shell or Windows user environment.

### `cross-env` (inline, cross-shell)

`cross-env` parses leading `KEY=VAL` tokens on any shell, so the bash-style examples above work verbatim from PowerShell or `cmd.exe`. Combine it with `--project` to pick the project in the same line:

```powershell
npx cross-env PW_RSTUDIO_EDITION=pro npx playwright test --project=desktop
```

On bash/zsh it passes through unchanged; the native `PW_RSTUDIO_EDITION=pro npx playwright test --project=desktop` already works. Its reason for existing is `cmd.exe`/PowerShell, where the prefix syntax otherwise fails.

### `.env.local` (dotenv)

For a saved per-target setup instead of a long command line, `playwright.config.ts` loads `dotenv` before reading any environment variables. Create `e2e/rstudio/.env.local` (gitignored) with whatever you want available to the run:

```
PW_RSTUDIO_MODE=server
PW_RSTUDIO_EDITION=pro
PW_RSTUDIO_SERVER_URL=http://10.0.0.5
PW_RSTUDIO_SERVER_USER=myuser
PW_RSTUDIO_SERVER_PASSWORD=mypass
```

Then just run:

```bash
npx playwright test
```

Notes:
- The file is loaded only when Playwright reads its config, so vars never leak into your shell.
- Vars already set in the shell (including via `cross-env`) win over values in the file; the file provides defaults, not overrides.
- Point at a different file with `PW_ENV_FILE=.env.staging npx playwright test`. Useful for keeping per-target files (`.env.10-0-0-5`, `.env.pro-staging`).
- A committed `.env.example` template documents the available keys.

## Claude Skills

Claude skills are available for use when working with this test suite:

- `.claude/skills/rstudio-create-playwright-tests/SKILL.md` — guide for writing tests
- `.claude/skills/rstudio-run-playwright-tests/SKILL.md` — test execution protocol

---

[*Fear not till Birnam Wood do come to Dunsinane*](https://www.folger.edu/explore/shakespeares-works/macbeth/read/5/5/#:~:text=Fear%C2%A0not%C2%A0till%C2%A0Birnam%C2%A0Wood%0A%C2%A0Do%C2%A0come%C2%A0to%C2%A0Dunsinane)
