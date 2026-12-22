import { test, expect } from '@fixtures/a11y.fixture';
import type { Page } from '@playwright/test';
import { clearConsole, executeInConsoleChecked } from '@pages/console_pane.page';
import { EnvironmentPane } from '@pages/environment_pane.page';
import { declareStates, scanA11y, violationSummary } from '@utils/a11y';
import { withPlotsInsteadOfFiles } from '@utils/a11y-tabs';
import { executeCommand, isCommandChecked } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

type View = 'List' | 'Grid';
/** The set_client_state parameters: temporary, persistent and project-persistent values, by group. */
type ClientState = Record<string, Record<string, unknown> | undefined>[];

// EnvironmentObjects.OBJECT_LIST_VIEW and OBJECT_GRID_VIEW.
const DISPLAY_TYPE: Record<View, number> = { List: 0, Grid: 1 };
const EMPTY_MESSAGE = '#rstudio_env_empty';
const ZOOM_COMMAND = 'layoutZoomEnvironment';
// UI state changes only schedule a passive save, 5 s out (ClientStateUpdater).
const STATE_SAVE_TIMEOUT = 15_000;
// Four scans, four waited-for saves, and filling and clearing the environment.
const STATES_BUDGET = 180_000;

/**
 * Name and R expression of each object in the populated states: a sample of
 * what the pane draws differently, and of names and values that are awkward to
 * show. None is random, so every run scans the same text. The zoomed pane has
 * room for about 30 rows, three of them the list view's headings; see
 * expectPopulated before adding more.
 */
const OBJECTS: ReadonlyArray<readonly [name: string, expression: string]> = [
  // Listed under Data
  ['df_iris', 'iris'],
  ['df_empty', 'data.frame()'],
  ['mat_num', 'matrix(1:20 / 4, nrow = 4, dimnames = list(letters[1:4], LETTERS[1:5]))'],
  ['mat_big', 'matrix(1:1e5 / 4, nrow = 1000)'],
  ['nested_list', 'list(level1 = list(level2 = list(value = "deep")), top = mean)'],
  ['custom_env', 'new.env()'],
  ['s3_obj', 'structure(list(name = "Ada", age = 36), class = "person_s3")'],
  ['s4_obj', '{ setClass("PersonS4", representation(name = "character")); new("PersonS4", name = "Grace") }'],
  ['lm_model', 'lm(mpg ~ wt + hp, data = mtcars)'],
  // Listed under Values
  ['chr_scalar', '"Hello, world"'],
  ['int_vec', '1:100'],
  ['null_value', 'NULL'],
  ['empty_chr', 'character(0)'],
  ['long_string', 'strrep("The quick brown fox jumps over the lazy dog. ", 20)'],
  ['unicode_str', '"caf\\u00e9 \\u2603 \\u65e5\\u672c\\u8a9e \\U0001F600"'],
  ['ord_fct', 'factor(c("S", "M", "L"), levels = c("S", "M", "L"), ordered = TRUE)'],
  ['date_vec', 'as.Date("2026-01-01") + 0:11'],
  ['posix_time', 'as.POSIXct("2026-01-01 10:00:00", tz = "UTC")'],
  ['formula_obj', 'mpg ~ wt + factor(cyl)'],
  ['quoted_call', 'quote(mean(x, na.rm = TRUE))'],
  ['r5_obj', 'setRefClass("Account", fields = list(balance = "numeric"))$new(balance = 100)'],
  ['a_really_long_object_name_that_might_be_truncated_in_the_environment_pane', '1'],
  ['name with spaces', '"backticked"'],
  // Listed under Functions
  ['simple_fn', 'function(x, y = 2) x + y'],
  ['builtin_fn', 'sum'],
];

/** Run `change` and wait for the save of the client state it changes, which outlives the session. */
async function changeSavedState(
  page: Page,
  label: string,
  isSaved: (state: ClientState) => boolean,
  change: () => Promise<void>,
): Promise<void> {
  const [save] = await Promise.all([
    page.waitForRequest((r) => r.url().includes('set_client_state')
      && isSaved(r.postDataJSON()?.params ?? []), { timeout: STATE_SAVE_TIMEOUT }),
    change(),
  ]);
  const response = await save.response();
  // A rejected RPC still answers HTTP 200, with an error member.
  expect(await response?.text(), `saving ${label}`).not.toContain('"error"');
}

/** Wait for the pane to have drawn `view`, which it does after the View button is relabeled. */
async function expectView(env: EnvironmentPane, view: View): Promise<void> {
  await expect(env.viewMenu).toHaveAccessibleName(`View: ${view}`, { timeout: TIMEOUTS.consoleReady });
  // Only the grid view has column headers.
  await expect(env.panel.getByRole('columnheader', { name: 'Name', exact: true }))
    .toHaveCount(view === 'Grid' ? 1 : 0, { timeout: TIMEOUTS.consoleReady });
}

/** Switch to the other view, `view`. */
async function switchView(page: Page, env: EnvironmentPane, view: View): Promise<void> {
  await changeSavedState(page, `the ${view} view`,
    (state) => state[1]?.['environment-grid']?.objectDisplayType === DISPLAY_TYPE[view],
    async () => {
      await env.viewMenu.click({ timeout: TIMEOUTS.action });
      await page.getByRole('menuitemradio', { name: view, exact: true }).click({ timeout: TIMEOUTS.action });
      await expectView(env, view);
    });
}

/** Zoom the Environment pane to fill the window, or show all panes again. */
async function setZoomed(page: Page, zoomed: boolean): Promise<void> {
  const maximizedTab = zoomed ? 'Environment' : undefined;
  await changeSavedState(page, zoomed ? 'the zoomed pane' : 'the unzoomed pane',
    (state) => {
      const zoom = state[2]?.['workbench-pane']?.TabZoom as { MaximizedTab?: string } | undefined;
      return zoom !== undefined && zoom.MaximizedTab === maximizedTab;
    },
    async () => {
      await executeCommand(page, zoomed ? ZOOM_COMMAND : 'layoutEndZoom');
      await expect.poll(() => isCommandChecked(page, ZOOM_COMMAND), { timeout: TIMEOUTS.action }).toBe(zoomed);
    });
}

async function expectEmpty(env: EnvironmentPane): Promise<void> {
  await expect(env.panel.locator(EMPTY_MESSAGE)).toBeVisible({ timeout: TIMEOUTS.consoleReady });
}

/**
 * Wait for the pane to list every object, all of them in view: axe skips rows
 * that are scrolled out of view in rules like color-contrast and target-size.
 */
async function expectPopulated(env: EnvironmentPane): Promise<void> {
  await expect.poll(async () => {
    const cells = new Set((await env.panel.locator('td').allInnerTexts()).map((text) => text.trim()));
    return OBJECTS.map(([name]) => name).filter((name) => !cells.has(name));
  }, { message: 'objects missing from the pane', timeout: TIMEOUTS.consoleReady }).toEqual([]);
  for (const row of [env.objectGridRows.first(), env.objectGridRows.last()])
    await expect(row, 'OBJECTS must fit in the zoomed pane').toBeInViewport({ ratio: 1 });
}

/** Create OBJECTS, and clear the console of the commands that did. */
async function populateEnvironment(page: Page): Promise<void> {
  await executeInConsoleChecked(page,
    OBJECTS.map(([name, expression]) => `\`${name}\` <- ${expression}`).join('; '));
  await clearConsole(page);
}

/**
 * Show all panes, remove every object, hidden class definitions included, and
 * go back to the default List view. Each is attempted even if another fails.
 */
async function restoreEnvironmentPane(page: Page, env: EnvironmentPane): Promise<void> {
  const errors: Error[] = [];
  const attempt = (step: Promise<void>) => step.catch((err: Error) => { errors.push(err); });
  await attempt((async () => {
    if (await isCommandChecked(page, ZOOM_COMMAND))
      await setZoomed(page, false);
  })());
  await attempt((async () => {
    await executeInConsoleChecked(page, 'rm(list = ls(all.names = TRUE))');
    await expectEmpty(env);
  })());
  await attempt((async () => {
    if (await env.viewMenu.getAttribute('aria-label', { timeout: TIMEOUTS.action }) !== 'View: List')
      await switchView(page, env, 'List');
  })());
  if (errors.length > 0)
    throw new AggregateError(errors, errors.map((err) => err.message).join('\n'));
}

/**
 * The initial state's Environment pane in each of its views: empty, with Plots
 * shown in place of Files, and then listing OBJECTS, zoomed so that they all
 * fit. The pane is restored before the assertions.
 */
test('environment pane has no accessibility violations', { tag: ['@a11y', '@server_only'] },
  async ({ a11yPage: page }, testInfo) => {
    test.setTimeout(testInfo.timeout + STATES_BUDGET);
    declareStates(testInfo, ['grid-empty', 'list-empty', 'grid-populated', 'list-populated']);
    const env = new EnvironmentPane(page);
    const violations = new Map<string, string[]>();
    const scan = async (state: string) => {
      violations.set(state, violationSummary(await scanA11y(page, testInfo, state)));
    };

    await withPlotsInsteadOfFiles(page, async () => {
      // Outside the try, so that objects this test didn't create fail it
      // rather than being removed.
      await expectView(env, 'List');
      await expectEmpty(env);
      try {
        await scan('list-empty');
        await switchView(page, env, 'Grid');
        await expectEmpty(env);
        await scan('grid-empty');

        await populateEnvironment(page);
        await setZoomed(page, true);
        await expectPopulated(env);
        await scan('grid-populated');
        await switchView(page, env, 'List');
        await expectPopulated(env);
        await scan('list-populated');
      } catch (err) {
        // Logged only, so a restore problem can't hide the original error.
        await restoreEnvironmentPane(page, env)
          .catch((restoreErr: Error) => console.warn(`Environment pane not restored: ${restoreErr.message}`));
        throw err;
      }
      await restoreEnvironmentPane(page, env);
    });

    for (const [state, summary] of violations)
      expect.soft(summary, state).toEqual([]);
  });
