import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { EnvironmentPane, clearWorkspace } from '@pages/environment_pane.page';
import { CONFIRM_BTN } from '@pages/modals.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

let envPane: EnvironmentPane;
let consoleActions: ConsolePaneActions;

test.describe('Environment pane', () => {
  test.beforeAll(async ({ rstudioPage: page }) => {
    envPane = new EnvironmentPane(page);
    consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();
  });

  test.beforeEach(async ({ rstudioPage: page }) => {
    // Every test operates on the Environment tab; make it active first.
    // Using the bridge command avoids actionability-check timeouts that occur
    // when another element overlaps the tab's click target in the full suite.
    await executeCommand(page, 'activateEnvironment');
  });

  test('toolbar elements are displayed', async () => {
    await expect(envPane.panel).toBeVisible();
    await expect(envPane.searchBar).toBeVisible();
    await expect(envPane.refreshWorkspaceBtn).toBeVisible();
    await expect(envPane.memoryPieBtn).toBeVisible();
    await expect(envPane.clearWorkspaceBtn).toBeVisible();
    await expect(envPane.loadWorkspaceBtn).toBeVisible();
    await expect(envPane.saveWorkspaceBtn).toBeVisible();
  });

  test('import dataset dropdown lists every source', async ({ rstudioPage: page }) => {
    await envPane.importDatasetMenu.click();

    await expect(envPane.datasetTextBase).toBeVisible();
    await expect(envPane.datasetTextReadr).toBeVisible();
    await expect(envPane.datasetExcel).toBeVisible();
    await expect(envPane.datasetSpss).toBeVisible();
    await expect(envPane.datasetSas).toBeVisible();
    await expect(envPane.datasetStata).toBeVisible();

    await page.keyboard.press('Escape');
  });

  test('object-view dropdown shows list and grid views', async ({ rstudioPage: page }) => {
    await envPane.viewMenu.click();

    await expect(envPane.listViewOption).toBeVisible();
    await expect(envPane.gridViewOption).toBeVisible();

    await page.keyboard.press('Escape');
  });

  test('environment-list dropdown shows the global environment and packages', async ({
    rstudioPage: page,
  }) => {
    await envPane.envListMenu.click();

    await expect(envPane.globalEnvOption).toBeVisible();
    await expect(envPane.packageStats).toBeVisible();
    await expect(envPane.packageGraphics).toBeVisible();
    await expect(envPane.packageGrDevices).toBeVisible();
    await expect(envPane.packageUtils).toBeVisible();
    await expect(envPane.packageMethods).toBeVisible();
    await expect(envPane.packageBase).toBeVisible();

    await page.keyboard.press('Escape');
  });

  test('memory pie grows with allocation and the usage report opens', async ({
    rstudioPage: page,
  }) => {
    // Start from a clean workspace so the only Values row is the one we add.
    await clearWorkspace(page);
    await consoleActions.clearConsole();

    // Wait for the pie to report a concrete positive figure (it reads "Memory"
    // until the first usage sample arrives), then capture the baseline in MiB.
    await expect.poll(() => envPane.getMemoryMiB(), { timeout: TIMEOUTS.memoryUsageUpdate })
      .toBeGreaterThan(0);
    const before = (await envPane.getMemoryMiB())!;

    // Allocate ~76 MiB (1e7 doubles) -- well above the pie's 1 MiB resolution.
    await consoleActions.executeInConsole('bigval <- runif(1e7)');
    await expect(envPane.panel).toContainText('bigval');

    // The pie samples on an interval, so poll for the increase rather than
    // reading once. Unit-normalized comparison (MiB) avoids the GiB/MiB trap.
    await expect
      .poll(
        async () => {
          const after = await envPane.getMemoryMiB();
          return after !== null && after > before;
        },
        { timeout: TIMEOUTS.memoryUsageUpdate, message: 'memory pie did not grow after allocation' },
      )
      .toBe(true);

    // The memory-usage report opens as a modal titled "Memory Usage Report".
    await executeCommand(page, 'showMemoryUsageReport');
    const dialog = page.locator('.gwt-DialogBox').filter({ hasText: 'Memory Usage' });
    await expect(dialog).toBeVisible();
    await page.locator(CONFIRM_BTN).click();
    await expect(dialog).toBeHidden();

    // Free the big vector so the shared session doesn't carry ~76 MiB onward.
    await consoleActions.executeInConsole('rm(bigval)');
  });

  // The grid view builds its own header markup (#19170). An empty environment
  // also covers the header redraw, since sorting no rows pushes none.
  test('grid view headers report the sort direction', async () => {
    const header = (name: string) =>
      envPane.panel.getByRole('columnheader', { name, exact: true });
    const sortButton = (name: string) =>
      header(name).getByRole('button', { name, exact: true });
    const sortedHeader = envPane.panel.locator('th[aria-sort]');

    await consoleActions.executeInConsole('rm(list = ls())', { wait: true });
    await envPane.viewMenu.click();
    await envPane.gridViewOption.click();

    // The list and grid views share the sort, and later specs in this worker
    // inherit it, so note it here and put it back at the end.
    let initial: { column: string; direction: string } | undefined;
    try {
      await expect(envPane.panel).toContainText('Environment is empty');
      for (const name of ['Name', 'Type', 'Length', 'Size', 'Value'])
        await expect(header(name)).toBeVisible();
      await expect(sortedHeader).toHaveCount(1);
      initial = {
        column: (await sortedHeader.textContent())!.trim(),
        direction: (await sortedHeader.getAttribute('aria-sort'))!,
      };

      // Clicking an unsorted column sorts by it, keeping the current direction.
      // Clicking the sorted column reverses the direction.
      await sortButton('Type').click();
      await expect(header('Type')).toHaveAttribute('aria-sort', /^(ascending|descending)$/);
      await sortButton('Name').click();
      await expect(header('Name')).toHaveAttribute('aria-sort', /^(ascending|descending)$/);
      await expect(header('Type')).not.toHaveAttribute('aria-sort');

      const before = await header('Name').getAttribute('aria-sort');
      await sortButton('Name').click();
      await expect(header('Name')).toHaveAttribute('aria-sort',
        before === 'ascending' ? 'descending' : 'ascending');
      await expect(sortedHeader).toHaveCount(1);
    } finally {
      if (initial) {
        const { column, direction } = initial;
        if (await header(column).getAttribute('aria-sort') === null)
          await sortButton(column).click();
        await expect(header(column)).toHaveAttribute('aria-sort', /^(ascending|descending)$/);
        if (await header(column).getAttribute('aria-sort') !== direction)
          await sortButton(column).click();
        await expect(header(column)).toHaveAttribute('aria-sort', direction);
      }
      await envPane.viewMenu.click();
      await envPane.listViewOption.click();
    }
  });

  // The list view draws a row of empty cells first, only to fix column widths.
  // It is marked presentational, so the first row the table exposes is the
  // category header, not a blank row (#19173).
  test('list view exposes no blank layout row', async () => {
    await consoleActions.executeInConsole('rm(list = ls()); x <- 1:3', { wait: true });
    await envPane.viewMenu.click();
    await envPane.listViewOption.click();

    try {
      // Only the list view has category header rows, so this also confirms the
      // view switch finished before the check.
      const table = envPane.panel.getByRole('table');
      await expect(table).toHaveCount(1);
      await expect(table.getByRole('row').first()).toHaveText('Values');
    } finally {
      await consoleActions.executeInConsole('rm(x)', { wait: true });
    }
  });

  // The grid view's header and body are separate <table>s; they are exposed
  // as one ARIA table so body cells have column headers (#19173).
  test('grid view is one table whose cells have column headers', async () => {
    await consoleActions.executeInConsole('rm(list = ls()); x <- 1:3', { wait: true });
    await envPane.viewMenu.click();
    await envPane.gridViewOption.click();

    try {
      const table = envPane.panel.getByRole('table');
      await expect(table.getByRole('cell', { name: 'integer', exact: true })).toBeVisible();
      await expect(table).toHaveCount(1);
      await expect(table).toMatchAriaSnapshot(`
        - table:
          - rowgroup:
            - row:
              - columnheader "Name"
              - columnheader "Type"
              - columnheader "Length"
              - columnheader "Size"
              - columnheader "Value"
          - rowgroup:
            - row:
              - cell "x"
              - cell "integer"
      `);
    } finally {
      await consoleActions.executeInConsole('rm(x)', { wait: true });
      await envPane.viewMenu.click();
      await envPane.listViewOption.click();
    }
  });

  // The empty-environment message replaces the grid's body table; it reads as
  // a row of the grid, not as a table nested in it or as text outside any row.
  test('empty grid view shows its message as a row of the table', async () => {
    await consoleActions.executeInConsole('rm(list = ls())', { wait: true });
    await envPane.viewMenu.click();
    await envPane.gridViewOption.click();

    try {
      await expect(envPane.panel).toContainText('Environment is empty');
      const table = envPane.panel.getByRole('table');
      await expect(table).toHaveCount(1);
      await expect(table.getByRole('columnheader', { name: 'Name', exact: true })).toBeVisible();
      await expect(table.getByRole('row')).toHaveCount(2);
      await expect(table.getByRole('row').nth(1).getByRole('cell', { name: 'Environment is empty' }))
        .toBeVisible();
    } finally {
      await envPane.viewMenu.click();
      await envPane.listViewOption.click();
    }
  });

  test('loading spinner is centered in the area below the toolbars', async ({ rstudioPage: page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    // hold the refresh open, so the spinner stays up while it is measured
    await page.route('**/rpc/get_environment_state*', async (route) => {
      await held;
      await route.continue();
    });

    const spinner = envPane.panel.getByRole('img', { name: 'Busy' });
    try {
      await executeCommand(page, 'refreshEnvironment');
      await expect(spinner).toBeVisible();

      const offset = await spinner.evaluate((el) => {
        // the pane's layout positions the area below the toolbars absolutely
        let area = el.parentElement!;
        while (getComputedStyle(area).position !== 'absolute')
          area = area.parentElement!;

        const inner = el.getBoundingClientRect();
        const outer = area.getBoundingClientRect();
        return {
          x: (inner.left + inner.right - outer.left - outer.right) / 2,
          y: (inner.top + inner.bottom - outer.top - outer.bottom) / 2,
        };
      });

      expect(Math.abs(offset.x)).toBeLessThanOrEqual(3);
      expect(Math.abs(offset.y)).toBeLessThanOrEqual(3);
    } finally {
      release();
      // unroute only once the held request is through: removing the route
      // first makes its continue() throw
      await expect(spinner).toBeHidden();
      await page.unroute('**/rpc/get_environment_state*');
    }
  });
});
