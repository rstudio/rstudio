import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import type { FileTimings } from '../../scripts/shard-plan.mjs';

/**
 * Harness self-test for the duration-aware shard plan the CI runs use
 * (scripts/shard-plan.mjs). Hand-built listings and timings; no browser, no
 * IDE.
 */

// The planner is an ES module so that CI can run it with node alone; these
// tests compile to CommonJS, which reaches it through import().
const planner = import('../../scripts/shard-plan.mjs');

const LABEL = 'desktop-macos';

function timings(seconds: Record<string, number>, tests = 10): FileTimings {
  return Object.fromEntries(
    Object.entries(seconds).map(([file, value]) => [file, { [LABEL]: [value, tests] }]),
  );
}

function selection(files: string[], tests = 10): { file: string; tests: number }[] {
  return files.map((file) => ({ file, tests }));
}

test.describe('shard plan', () => {
  test('gives every selected file to exactly one shard', async () => {
    const { planShards } = await planner;
    const files = Array.from({ length: 37 }, (_, i) => `panes/file_${String(i).padStart(2, '0')}.test.ts`);
    const known = timings(Object.fromEntries(files.map((file, i) => [file, 5 + ((i * 37) % 300)])));

    const plan = planShards(selection(files), known, LABEL, 6);

    expect(plan).toHaveLength(6);
    expect(plan.flatMap((shard) => shard.files).sort()).toEqual(files);
  });

  test('separates the heavy files that path order keeps together', async () => {
    const { planShards } = await planner;
    const known = timings({
      'a/heavy_1.test.ts': 600,
      'a/heavy_2.test.ts': 600,
      'a/heavy_3.test.ts': 600,
      'b/light_1.test.ts': 10,
      'b/light_2.test.ts': 10,
      'b/light_3.test.ts': 10,
    });

    const plan = planShards(selection(Object.keys(known)), known, LABEL, 3);

    for (const shard of plan) {
      expect(shard.files.filter((file) => file.startsWith('a/'))).toHaveLength(1);
      expect(shard.files.filter((file) => file.startsWith('b/'))).toHaveLength(1);
    }
  });

  test('keeps the shards within one file of each other', async () => {
    const { planShards, PER_FILE_OVERHEAD_SECONDS } = await planner;
    const files = Array.from({ length: 120 }, (_, i) => `panes/file_${String(i).padStart(3, '0')}.test.ts`);
    const seconds = Object.fromEntries(files.map((file, i) => [file, 2 + ((i * 53) % 240)]));

    const plan = planShards(selection(files), timings(seconds), LABEL, 6);

    const loads = plan.map((shard) => shard.seconds);
    const heaviestFile = Math.max(...Object.values(seconds)) + PER_FILE_OVERHEAD_SECONDS;
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(heaviestFile);
  });

  test('is the same plan whatever order the files are listed in', async () => {
    const { planShards } = await planner;
    const files = Array.from({ length: 30 }, (_, i) => `panes/file_${String(i).padStart(2, '0')}.test.ts`);
    // equal weights throughout, so only the tie-break decides
    const known = timings(Object.fromEntries(files.map((file) => [file, 60])));

    const forward = planShards(selection(files), known, LABEL, 4);
    const backward = planShards(selection([...files].reverse()), known, LABEL, 4);

    expect(backward).toEqual(forward);
  });

  test('charges a partly selected file for the part selected', async () => {
    const { planShards, PER_FILE_OVERHEAD_SECONDS } = await planner;
    const known = timings({ 'a/tagged.test.ts': 400 }, 20);

    const [shard] = planShards([{ file: 'a/tagged.test.ts', tests: 5 }], known, LABEL, 1);

    expect(shard.seconds).toBeCloseTo(100 + PER_FILE_OVERHEAD_SECONDS);
  });

  test('weighs a file without a timing by its test count', async () => {
    const { planShards, PER_FILE_OVERHEAD_SECONDS } = await planner;
    // 10 tests in 60 seconds: 6 seconds a test
    const known = timings({ 'a/known.test.ts': 60 });

    const plan = planShards(
      [{ file: 'a/known.test.ts', tests: 10 }, { file: 'a/new.test.ts', tests: 30 }],
      known,
      LABEL,
      2,
    );

    const withNew = plan.find((shard) => shard.files.includes('a/new.test.ts'));
    expect(withNew?.seconds).toBeCloseTo(180 + PER_FILE_OVERHEAD_SECONDS);
  });

  test('a platform without timings borrows those of its mode', async () => {
    const { recordedTiming } = await planner;
    const entry: Record<string, [number, number]> = {
      'desktop-macos': [100, 10],
      'desktop-windows': [140, 10],
      'server-linux': [10, 2],
    };

    expect(recordedTiming(entry, 'desktop-macos')).toEqual({ seconds: 100, tests: 10 });
    expect(recordedTiming(entry, 'desktop-macos27')).toEqual({ seconds: 120, tests: 10 });
    expect(recordedTiming(entry, 'server-rhel')).toEqual({ seconds: 10, tests: 2 });
    expect(recordedTiming(undefined, 'desktop-macos')).toBeNull();
  });

  test('reads the selected files out of a listing, without the setup projects', async () => {
    const { selectedFiles } = await planner;
    const report = {
      suites: [
        {
          specs: [{ file: 'auth.setup.ts', tests: [{ projectName: 'setup' }] }],
        },
        {
          specs: [
            { file: 'panes\\files\\files.test.ts', tests: [{ projectName: LABEL }] },
          ],
          suites: [
            {
              specs: [
                { file: 'panes\\files\\files.test.ts', tests: [{ projectName: LABEL }] },
                { file: 'panes/editor/editor.test.ts', tests: [{ projectName: LABEL }] },
              ],
            },
          ],
        },
        {
          specs: [{ file: 'auth.teardown.ts', tests: [{ projectName: 'auth-teardown' }] }],
        },
      ],
    };

    expect(selectedFiles(report)).toEqual([
      { file: 'panes/editor/editor.test.ts', tests: 1 },
      { file: 'panes/files/files.test.ts', tests: 2 },
    ]);
  });

  test('plans a shard without RUNNER_TEMP, and cleans up after itself', async ({}, testInfo) => {
    const { resolveShardRun } = await planner;
    // Stands in for the Playwright CLI: writes the listing `--list` would.
    const cli = testInfo.outputPath('list-stub.cjs');
    const specs = ['a/one.test.ts', 'b/two.test.ts'].map((file) => ({ file, tests: [{ projectName: LABEL }] }));
    const usedPath = testInfo.outputPath('report-path.txt');
    fs.writeFileSync(
      cli,
      `const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(usedPath)}, process.env.PLAYWRIGHT_JSON_OUTPUT_FILE);
      fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, ${JSON.stringify(JSON.stringify({ suites: [{ specs }] }))});`,
    );

    const run = resolveShardRun(cli, ['test'], {
      ...process.env,
      PW_SHARD: '1',
      PW_SHARD_TOTAL: '2',
      PW_PROJECT_LABEL: LABEL,
      RUNNER_TEMP: path.join(testInfo.outputDir, 'missing'),
    });

    expect(JSON.parse(run.env.PW_SHARD_EXCLUDE)).toHaveLength(1);
    expect(run.args).toEqual([]);
    // nothing else cleans the system temp directory
    expect(fs.existsSync(path.dirname(fs.readFileSync(usedPath, 'utf8')))).toBe(false);
  });
});
