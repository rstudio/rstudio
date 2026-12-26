// Types for shard-plan.mjs, which stays plain JavaScript so CI can run it with
// node alone. Only what tests/harness/shard-plan.test.ts imports.

export type FileTimings = Record<string, Record<string, [seconds: number, tests: number]>>;

export const PER_FILE_OVERHEAD_SECONDS: number;

export function recordedTiming(
  entry: Record<string, [number, number]> | undefined,
  label: string,
): { seconds: number; tests: number } | null;

export function planShards(
  selected: { file: string; tests: number }[],
  timings: FileTimings,
  label: string,
  total: number,
): { files: string[]; seconds: number }[];

export function selectedFiles(report: { suites?: unknown[] }): { file: string; tests: number }[];

export function resolveShardRun(
  cli: string,
  cliArgs: string[],
  env: NodeJS.ProcessEnv,
): { env: Record<string, string>; args: string[] };
