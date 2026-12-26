// Duration-aware sharding for the CI e2e runs.
//
// Playwright's own --shard splits spec files into runs of equal test count, in
// path order, so the heavy files cluster: one shard's test step ran 48 minutes
// while a sibling's ran 23. This module assigns files to shards by how long
// they took in a previous run instead (shard-timings.json; see
// .github/e2e/README.md for how to refresh it), so every shard carries about
// the same amount of work.
//
// run-with-heartbeat.mjs calls resolveShardRun() before it starts Playwright.
// The plan is made from `playwright test --list` with the run's own arguments,
// so it covers exactly the tests this run selects -- a tag filter or a test
// selector is balanced as well as the whole suite is. Every shard of a run
// computes the same plan from the same checkout and takes its own slice; the
// other slices reach playwright.config.ts as PW_SHARD_EXCLUDE.
//
// Plain JavaScript on purpose: CI runs this with node before anything that
// could compile TypeScript is involved.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TIMINGS_FILE = path.join(HERE, '..', 'shard-timings.json');

// Projects that only prepare or clean up for the tests; every shard runs them.
const SUPPORT_PROJECTS = new Set(['setup', 'auth-teardown']);

// Windows caps one environment variable at 32,767 characters. The list of
// the other shards' files is about 10,000 for 250 spec files.
const MAX_ENV_VALUE_LENGTH = 32000;

// What a spec file costs beyond its tests: its beforeAll and afterAll hooks,
// which Playwright leaves out of every test's duration. With the lighter
// CI traces these average 1.5 to 2.1 seconds per file across platforms.
export const PER_FILE_OVERHEAD_SECONDS = 2;

// How long `playwright test --list` may take before the shard gives up.
const LIST_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Seconds and test count recorded for a file under a project label, or null.
 * A label with no timings of its own (a platform added since the timings were
 * taken) borrows the mean of the labels for the same mode -- "desktop-macos27"
 * reads the other "desktop-*" entries -- and failing that, of every label.
 *
 * @param {Record<string, [number, number]> | undefined} entry
 * @param {string} label
 * @returns {{ seconds: number, tests: number } | null}
 */
export function recordedTiming(entry, label) {
  if (!entry)
    return null;

  const own = entry[label];
  if (own)
    return { seconds: own[0], tests: own[1] };

  const mode = label.split('-')[0];
  const sameMode = Object.entries(entry).filter(([name]) => name.split('-')[0] === mode);
  const pool = (sameMode.length > 0 ? sameMode : Object.entries(entry)).map(([, value]) => value);
  if (pool.length === 0)
    return null;

  return {
    seconds: pool.reduce((sum, value) => sum + value[0], 0) / pool.length,
    tests: Math.max(1, Math.round(pool.reduce((sum, value) => sum + value[1], 0) / pool.length)),
  };
}

/**
 * Assign files to shards so that the shards' estimated durations are as even
 * as a greedy pass gets them: heaviest file first, each to the lightest shard.
 * Ties break on the file path and then the lower shard, so every shard of a
 * run arrives at the same plan.
 *
 * @param {{ file: string, tests: number }[]} selected files this run selects, with how many of their tests it selects
 * @param {Record<string, Record<string, [number, number]>>} timings
 * @param {string} label the run's Playwright project label
 * @param {number} total number of shards
 * @returns {{ files: string[], seconds: number }[]} one entry per shard
 */
export function planShards(selected, timings, label, total) {
  // A file without a timing (new since the timings were taken) costs what the
  // run's known tests cost on average.
  let knownSeconds = 0;
  let knownTests = 0;
  for (const { file, tests } of selected) {
    const recorded = recordedTiming(timings[file], label);
    if (recorded && recorded.tests > 0) {
      knownSeconds += recorded.seconds * Math.min(1, tests / recorded.tests);
      knownTests += Math.min(tests, recorded.tests);
    }
  }
  const secondsPerTest = knownTests > 0 ? knownSeconds / knownTests : 5;

  const weighted = selected.map(({ file, tests }) => {
    const recorded = recordedTiming(timings[file], label);
    // A run that selects part of a file (a tag filter) pays for that part.
    const seconds = recorded && recorded.tests > 0
      ? recorded.seconds * Math.min(1, tests / recorded.tests)
      : tests * secondsPerTest;
    return { file, seconds: seconds + PER_FILE_OVERHEAD_SECONDS };
  });
  weighted.sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const shards = Array.from({ length: total }, () => ({ files: [], seconds: 0 }));
  for (const { file, seconds } of weighted) {
    let lightest = shards[0];
    for (const shard of shards) {
      if (shard.seconds < lightest.seconds)
        lightest = shard;
    }
    lightest.files.push(file);
    lightest.seconds += seconds;
  }

  for (const shard of shards)
    shard.files.sort();
  return shards;
}

/**
 * The files a `playwright test --list --reporter=json` report selects, with
 * the number of tests selected in each. Support projects are left out: their
 * files run in every shard.
 *
 * @param {{ suites?: unknown[] }} report
 * @returns {{ file: string, tests: number }[]}
 */
export function selectedFiles(report) {
  const counts = new Map();

  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const tests = (spec.tests ?? []).filter((test) => !SUPPORT_PROJECTS.has(test.projectName));
      if (tests.length === 0)
        continue;
      const file = spec.file.replace(/\\/g, '/');
      counts.set(file, (counts.get(file) ?? 0) + tests.length);
    }
    for (const child of suite.suites ?? [])
      walk(child);
  };
  for (const suite of report.suites ?? [])
    walk(suite);

  return [...counts.entries()]
    .map(([file, tests]) => ({ file, tests }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}

// Without timings every file is weighed by its test count alone, which is
// still one plan that all shards agree on.
function readTimings() {
  try {
    return JSON.parse(fs.readFileSync(TIMINGS_FILE, 'utf8')).files ?? {};
  } catch (err) {
    console.log(`::warning::Could not read ${path.basename(TIMINGS_FILE)} (${err}); sharding by test count.`);
    return {};
  }
}

// List the tests this run would execute, without running anything. The report
// goes to a file because stdout also carries whatever loading the config
// prints.
function listSelectedTests(cli, cliArgs, env, workDir) {
  const reportFile = path.join(workDir, 'list.json');
  const listEnv = { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile };
  // Without PW_SHARD the config keeps its ordinary reporters, which
  // --reporter replaces; with it, a blob report of the listing would be
  // written beside the real one.
  delete listEnv.PW_SHARD;
  delete listEnv.PW_SHARD_EXCLUDE;
  // globalSetup creates the sandbox and names it in PW_SANDBOX, and a listing
  // runs no globalSetup -- but some specs build paths from it as they load.
  // Nothing is written under it here.
  if (!listEnv.PW_SANDBOX)
    listEnv.PW_SANDBOX = workDir;

  // --pass-with-no-tests: a run that selects nothing (a tag no test on this
  // platform carries) is an empty plan, and for the merge job's test-count
  // floor to judge, as it was under --shard.
  const result = spawnSync(
    process.execPath,
    [cli, ...cliArgs, '--list', '--reporter=json', '--pass-with-no-tests'],
    { env: listEnv, encoding: 'utf8', timeout: LIST_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.error)
    throw result.error;
  if (result.status !== 0)
    throw new Error(`playwright test --list exited with ${result.status}: ${(result.stderr || result.stdout || '').trim().slice(-2000)}`);

  return JSON.parse(fs.readFileSync(reportFile, 'utf8'));
}

function listWithRetry(cli, cliArgs, env, workDir) {
  try {
    return listSelectedTests(cli, cliArgs, env, workDir);
  } catch (err) {
    console.log(`[shard-plan] listing the tests failed (${err}); trying once more`);
    return listSelectedTests(cli, cliArgs, env, workDir);
  }
}

function positiveInteger(value) {
  return /^[1-9][0-9]*$/.test(value ?? '') ? Number(value) : null;
}

/**
 * Decide what this shard runs. Returns the environment and arguments to add
 * to the Playwright invocation: PW_SHARD_EXCLUDE naming the files that belong
 * to the other shards.
 *
 * Throws when the tests cannot be listed. Falling back to Playwright's own
 * --shard here would be worse than failing: the other shards would still run
 * their planned slices, so this shard's planned files would run nowhere and
 * the run would report green without them.
 *
 * A run that is not sharded (no PW_SHARD_TOTAL, or a single shard) is left
 * alone.
 *
 * @param {string} cli path to the Playwright CLI
 * @param {string[]} cliArgs the arguments the run passes to it, starting with "test"
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ env: Record<string, string>, args: string[] }}
 */
export function resolveShardRun(cli, cliArgs, env) {
  const shard = positiveInteger(env.PW_SHARD);
  const total = positiveInteger(env.PW_SHARD_TOTAL);
  if (shard === null || total === null || total === 1)
    return { env: {}, args: [] };
  if (shard > total)
    throw new Error(`PW_SHARD=${shard} is greater than PW_SHARD_TOTAL=${total}`);

  // Not RUNNER_TEMP: container engines run this as a non-root user, who cannot
  // write there.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-shard-'));
  let report;
  try {
    report = listWithRetry(cli, cliArgs, env, workDir);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  const selected = selectedFiles(report);
  const label = env.PW_PROJECT_LABEL || env.PW_RSTUDIO_MODE || 'desktop';
  const plan = planShards(selected, readTimings(), label, total);

  const mine = plan[shard - 1];
  const others = plan.flatMap((entry, index) => (index === shard - 1 ? [] : entry.files));
  const exclude = JSON.stringify(others);
  if (exclude.length > MAX_ENV_VALUE_LENGTH)
    throw new Error(`the ${others.length} files of the other shards no longer fit in PW_SHARD_EXCLUDE (${exclude.length} characters)`);

  const minutes = plan.map((entry) => (entry.seconds / 60).toFixed(0)).join(', ');
  console.log(`[shard-plan] ${selected.length} files as ${total} shards for ${label}; estimated minutes per shard: ${minutes}`);
  console.log(`[shard-plan] shard ${shard} runs ${mine.files.length} file${mine.files.length === 1 ? '' : 's'}:`);
  for (const file of mine.files)
    console.log(`[shard-plan]   ${file}`);

  return {
    env: { PW_SHARD_EXCLUDE: exclude },
    // A selection smaller than the shard count leaves some shards with
    // nothing to do, which Playwright reports as an error unless told.
    args: mine.files.length > 0 ? [] : ['--pass-with-no-tests'],
  };
}
