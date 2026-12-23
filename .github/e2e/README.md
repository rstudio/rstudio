# E2E shard counts

`shards.json` declares, per platform, how many Playwright shards the e2e
suite splits into. The `os-e2e-shards` composite action reads it and
republishes the value as job outputs, so each workflow declares its shard
count exactly once -- here -- and derives everything else from it: the
`strategy.matrix` (via `fromJSON`), the `PW_SHARD_TOTAL` the test step
plans its slice from (via `strategy.job-total`), and the shard count
printed in the PR comment.

    .github/e2e/shards.json                           # { "<platform>": <count>, ... }
    .github/actions/os-e2e-shards                     # reads it; outputs count + matrix
    .github/workflows/os-test-e2e-rstudio-shards.yml  # reusable job around the action

A workflow's `strategy.matrix` cannot read a file or an `env` value, which
is why the count has to pass through a small job's outputs. Most engines
get that job by calling the reusable workflow (a `shards` job with
`uses: ./.github/workflows/os-test-e2e-rstudio-shards.yml`), so the
checkout pin, sparse paths and timeout live in one place. Linux Desktop
already has a `setup` job that reads engine config, so it runs the action
directly.

| key             | workflows                                        | read by                                |
|-----------------|--------------------------------------------------|----------------------------------------|
| `macos`         | `os-test-e2e-rstudio-desktop-os-macos-*.yml`     | a `shards` job (the reusable workflow) |
| `windows`       | `os-test-e2e-rstudio-desktop-os-windows-*.yml`   | a `shards` job (the reusable workflow) |
| `linux-desktop` | `os-test-e2e-rstudio-desktop-linux.yml`          | the existing `setup` job (the action)  |
| `linux-server`  | `os-test-e2e-rstudio-server-os-ubuntu-24.yml`    | a `shards` job (the reusable workflow) |

The Linux Server accessibility run (`a11y: true`) ignores the count and
runs its handful of state scans in one shard.

## How files are assigned to shards

Playwright's own `--shard` splits the spec files into runs of equal test
count, in path order. Tests differ in length by two orders of magnitude and
the long ones sit together, so that left one shard's test step at 48
minutes beside a sibling's 23.

The engines do not pass `--shard`. Each shard job sets `PW_SHARD` and
`PW_SHARD_TOTAL`, and `e2e/rstudio/scripts/run-with-heartbeat.mjs` asks
`scripts/shard-plan.mjs` for its slice before it starts Playwright:

1. `playwright test --list`, with the run's own arguments, names the
   tests this run selects -- so a tag filter or a test selector is
   balanced as well as the whole suite is.
2. Each selected file is weighed by how long it took in an earlier run
   (`e2e/rstudio/shard-timings.json`, per platform), plus a fixed cost per
   file for its `beforeAll` and `afterAll` hooks. With the current CI trace
   settings those hooks average about two seconds per file. Recheck
   `PER_FILE_OVERHEAD_SECONDS` when changing trace settings.
3. The files are dealt to the shards heaviest first, each to the lightest
   shard so far. Every shard computes the same plan from the same
   checkout and keeps its own slice; the rest reach `playwright.config.ts`
   as `PW_SHARD_EXCLUDE`.

The plan and the slice's files are printed at the top of the test step. A
spec file with no timing yet is weighed by its test count, so a new file
needs nothing done for it. A shard that cannot list the tests fails:
running Playwright's own slice instead would leave this shard's planned
files running nowhere.

### Refreshing the timings

The plan only needs the timings to be roughly right, so refresh them when
the suite has shifted -- shard times in a run drifting apart by more than
ten minutes or so -- rather than on a schedule. Take the merged
`test-results.json` of a full run (it sits beside `index.html` in the
report a PR run publishes, and carries every platform) and run, from
`e2e/rstudio`:

    node scripts/update-shard-timings.mjs < path/to/test-results.json

A platform with no timings of its own borrows the mean of the others in
its mode (`desktop-*` or `server-*`).

## Choosing a count

All four platforms use six shards. The checked-in file timings, including
two seconds of estimated hook time per file, give the following planning
estimates. They exclude setup, retries and any changes since the timing
sample.

| Platform      | Total runner-minutes | Minutes per shard at 6 |
|---------------|---------------------:|-----------------------:|
| macOS         |                   78 |                     13 |
| Windows       |                   67 |                     11 |
| Linux Desktop |                   62 |                     10 |
| Linux Server  |                   60 |                     10 |

When evaluating a different count, compare the slowest job in recent
runs, including its build and setup time. For example, four Linux Server
shards would each carry about 15 minutes of tests, plus setup. Adding
shards saves less time as setup becomes a larger share of each job.

Earlier runs took much longer. With two macOS shards the test steps once
ran for 79 and 101 minutes against a 120 minute job timeout. With four
shards, Windows and Linux Server each held up PR runs. Keep at least four
shards per platform to leave room for slow runners.
