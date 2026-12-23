// Refresh shard-timings.json from a merged Playwright JSON report.
//
// shard-plan.mjs balances the CI shards by how long each spec file took in a
// previous run; this writes those timings. Feed it the test-results.json of a
// full run (the PR run's merged report carries every platform, so one report
// refreshes them all):
//
//   node scripts/update-shard-timings.mjs < path/to/test-results.json
//
// The report is read from standard input, so no path given on the command
// line is ever opened.
//
// See .github/e2e/README.md for where to get one and when to refresh.
//
// For each file and Playwright project label it records the seconds its tests
// took and how many tests there were, so a run that selects part of a file can
// be charged for that part. Only the final attempt of a retried test counts: a
// retry is the exception, and the plan is for the ordinary run.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TIMINGS_FILE = path.join(HERE, '..', 'shard-timings.json');
const SUPPORT_PROJECTS = new Set(['setup', 'auth-teardown']);

if (process.stdin.isTTY || process.argv.length > 2) {
  console.error('usage: node scripts/update-shard-timings.mjs < test-results.json');
  process.exit(2);
}

const report = JSON.parse(fs.readFileSync(0, 'utf8'));

/** @type {Map<string, Map<string, { ms: number, tests: number }>>} */
const files = new Map();

function walk(suite) {
  for (const spec of suite.specs ?? []) {
    const file = spec.file.replace(/\\/g, '/');
    for (const test of spec.tests ?? []) {
      if (SUPPORT_PROJECTS.has(test.projectName))
        continue;

      const labels = files.get(file) ?? new Map();
      files.set(file, labels);
      const entry = labels.get(test.projectName) ?? { ms: 0, tests: 0 };
      labels.set(test.projectName, entry);

      const results = test.results ?? [];
      entry.ms += results.length > 0 ? results[results.length - 1].duration : 0;
      entry.tests += 1;
    }
  }
  for (const child of suite.suites ?? [])
    walk(child);
}
for (const suite of report.suites ?? [])
  walk(suite);

if (files.size === 0) {
  console.error(`${reportFile} holds no test results; leaving ${path.basename(TIMINGS_FILE)} alone.`);
  process.exit(1);
}

// One line per file, keys sorted, so a refresh diffs as the lines that moved.
const lines = [...files.keys()].sort().map((file) => {
  const labels = files.get(file);
  const fields = [...labels.keys()].sort().map((label) => {
    const { ms, tests } = labels.get(label);
    return `${JSON.stringify(label)}: [${Math.round(ms / 100) / 10}, ${tests}]`;
  });
  return `    ${JSON.stringify(file)}: { ${fields.join(', ')} }`;
});

fs.writeFileSync(TIMINGS_FILE, `{\n  "files": {\n${lines.join(',\n')}\n  }\n}\n`);

const labels = new Set([...files.values()].flatMap((entry) => [...entry.keys()]));
console.log(`Wrote ${files.size} files for ${[...labels].sort().join(', ')} to ${path.relative(process.cwd(), TIMINGS_FILE)}`);
