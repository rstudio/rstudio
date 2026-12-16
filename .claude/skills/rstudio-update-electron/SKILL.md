---
name: rstudio-update-electron
description: Use when updating the Electron version in the RStudio repository, e.g. bumping to a new release
---

# Update Electron

Updates the pinned Electron version across the RStudio codebase and verifies the result.

## Arguments

The user provides the **target Electron version** (e.g. `39.8.4`).

## Steps

### 1. Verify starting branch

Before doing anything else, confirm the current branch is `main`. This skill creates a new feature branch off the current branch, so starting off anything other than `main` would base the work on the wrong commit.

```bash
git branch --show-current
```

If the output is not `main`, **stop immediately** and warn the user that they must switch to `main` (and pull the latest) before re-running this skill. Do not proceed with any further steps.

### 2. Create a branch

```bash
git checkout -b feature/electron-<NEW_VERSION>
```

Run this as its own command. A project hook rejects any command containing `git commit` while the
checkout is on `main`, even one that switches branches before committing.

### 3. Update `NEWS.md`

Find the `### Dependencies` section and set the Electron version line. The section lists only dependencies changed this release cycle, so if no such line is present, add one, keeping the list alphabetical:

```
- Electron <NEW_VERSION>
```

### 4. Check Electron for an install script and update its `allowScripts` key

Do this before installing anything. Electron no longer publishes an install script — its published `package.json` has no `scripts` field — and the rest of this skill assumes it still doesn't. Confirm that for the new version:

```bash
npm view electron@<NEW_VERSION> scripts
```

It prints nothing when the field is absent. If it prints a script, stop and tell the user.

`src/node/desktop/package.json` has an `allowScripts` object whose keys are exact `package@version` strings. The Electron entry pins the old version and is **not** touched by `npm install`, so change the `electron@<OLD_VERSION>` key to `electron@<NEW_VERSION>` by hand:

```json
"allowScripts": {
  "electron@<NEW_VERSION>": true,
  ...
}
```

The key gates nothing while Electron has no install script. Keep it in sync anyway: it costs nothing and matters if Electron reintroduces one.

### 5. Install

Run from `src/node/desktop`:

```bash
cd src/node/desktop && npm install --save-dev --save-exact --strict-allow-scripts electron@<NEW_VERSION>
```

The `--save-exact` flag is **required** — Electron must be pinned to an exact version (e.g. `"electron": "39.8.5"`, not `"^39.8.5"`). This prevents uncontrolled upgrades across major/minor versions.

The `--strict-allow-scripts` flag is also required. By default npm runs an install script that no `allowScripts` key covers and only warns afterward (`npm warn install-scripts`), so the warning arrives after the script has run. With the flag, npm fails with `ESTRICTALLOWSCRIPTS` before running anything and lists each uncovered `package@version`. For each one:

- If `allowScripts` has a key for the same package at another version, the key is stale (msgpackr-extract's named 3.0.3 while the lockfile had 3.0.7). Change it to the listed version, to be committed on its own in step 8.
- If the package has no key, it is new. Ask the user before allowing its script.

Then re-run the install. Once it exits 0, it has updated both `package.json` and `package-lock.json`. If it fails for any other reason, report the error and stop.

`npm install <pkg>` does not run the project's own `postinstall`, which rebuilds native modules against the Electron headers and generates the gitignored `src/types/user-state-schema.d.ts` that the typecheck in step 7 imports. Run it with a bare install:

```bash
npm install --strict-allow-scripts
```

After the installs, verify that:
1. `package.json` has the exact version with **no `^` or `~` prefix**.
2. `package-lock.json` contains the new Electron version.

The lockfile must be included in the commit — if it drifts from the manifest, `npm ci` in CI will fail. The Electron binary is fetched separately — see step 6.

### 6. Verify the Electron binary

Because Electron has no install script, `npm install` does **not** download the binary; it is fetched lazily the first time something runs Electron. A successful `npm install` therefore says nothing about which binary is on disk. Check it directly, from `src/node/desktop`:

```bash
cat node_modules/electron/dist/version
```

If that file is missing or reports the old version, fetch the binary explicitly:

```bash
npx --no-install install-electron
```

Confirm `node_modules/electron/dist/version` reports `<NEW_VERSION>` before continuing. Skipping this check risks running the next step's tests against a stale Electron.

### 7. Run tests, lint, and typecheck

Run from `src/node/desktop`:

```bash
cd src/node/desktop && npm test && npm run lint && npm run typecheck
```

All three must exit successfully. The typecheck matters for this bump in particular: Electron ships its own TypeScript definitions, so a new version can break `tsc` while the unit tests still pass. If any fail, report the failures and stop. Lint warnings in files this skill did not touch are pre-existing; mention them, don't fix them.

### 8. Commit and open a PR

Commit `NEWS.md`, `src/node/desktop/package.json`, and `src/node/desktop/package-lock.json`. Any stale `allowScripts` keys fixed in step 5 go in a separate commit.

- **Branch**: `feature/electron-<NEW_VERSION>` (from step 2)
- **Commit message and PR title**: `Update Electron to <NEW_VERSION>`
- **Milestone**: per the repo CLAUDE.md, the release name in `version/RELEASE`, if that milestone exists.
- **PR body**: the first paragraph below, a paragraph per extra commit giving before and after versions, then the test results with counts and the platform they ran on:

  ```markdown
  Updates Electron from <OLD_VERSION> to <NEW_VERSION>: the pinned version in `src/node/desktop/package.json`, its `allowScripts` key, `package-lock.json`, and the `NEWS.md` Dependencies entry.

  `npm test` (<N> passing, <M> pending) passes locally against the <NEW_VERSION> binary on <OS> <ARCH>, and `npm run lint` and `npm run typecheck` pass.
  ```

This is a dependency bump with no associated GitHub issue, so no issue reference is needed. Push and open the PR only if the user asked for it; otherwise stop after committing and offer to.

### 9. Done

Report that the Electron version has been updated, that the binary on disk reports the new version, that `npm install`, `npm test`, `npm run lint`, and `npm run typecheck` passed, and the branch and commits created.
