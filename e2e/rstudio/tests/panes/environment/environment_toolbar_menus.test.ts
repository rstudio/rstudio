// Environment pane toolbar (#20047): the View, language and environment menus
// mark the current choice as a checked menuitemradio, and the buttons that
// open them say what they select.

import type { Locator } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { DebuggerActions } from '@actions/debugger.actions';
import { EnvironmentPane } from '@pages/environment_pane.page';
import { executeCommand } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

test.describe('Environment pane toolbar menus (#20047)', () => {
  let envPane: EnvironmentPane;
  let radio: (name: string) => Locator;

  test.beforeEach(async ({ rstudioPage: page }) => {
    envPane = new EnvironmentPane(page);
    radio = (name) => page.getByRole('menuitemradio', { name, exact: true });
    await executeCommand(page, 'activateEnvironment');
  });

  test('the View menu checks the current view', async ({ rstudioPage: page }) => {
    await envPane.viewMenu.click();
    await radio('List').click();
    await expect(envPane.viewMenu).toHaveAccessibleName('View: List');

    try {
      await envPane.viewMenu.click();
      await expect(radio('List')).toHaveAttribute('aria-checked', 'true');
      await expect(radio('Grid')).toHaveAttribute('aria-checked', 'false');
      // The two options below the separator stay checkboxes.
      await expect(page.getByRole('menuitemcheckbox', { name: 'Show Hidden Objects' }))
        .toBeVisible();
      await expect(page.getByRole('menuitemcheckbox', { name: 'Show .Last.value' }))
        .toBeVisible();

      await radio('Grid').click();
      await expect(envPane.viewMenu).toHaveAccessibleName('View: Grid');
      await expect(envPane.viewMenu).toHaveText('Grid');

      await envPane.viewMenu.click();
      await expect(radio('Grid')).toHaveAttribute('aria-checked', 'true');
      await expect(radio('List')).toHaveAttribute('aria-checked', 'false');
      await expect(radio('Grid').locator('img')).toBeVisible();
      await expect(radio('List').locator('img')).toHaveCount(0);
    } finally {
      // Later specs in this worker inherit the view.
      if (!(await radio('List').isVisible()))
        await envPane.viewMenu.click();
      await radio('List').click();
    }
  });

  test('the environment menu checks the environment being shown', async () => {
    await expect(envPane.envListMenu).toHaveAccessibleName('Environment: Global Environment');

    await envPane.envListMenu.click();
    await expect(radio('Global Environment')).toHaveAttribute('aria-checked', 'true');
    await expect(radio('package:stats')).toHaveAttribute('aria-checked', 'false');

    try {
      await radio('package:stats').click();
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: package:stats');
      await expect(envPane.envListMenu).toHaveText('package:stats');

      await envPane.envListMenu.click();
      await expect(radio('package:stats')).toHaveAttribute('aria-checked', 'true');
      await expect(radio('Global Environment')).toHaveAttribute('aria-checked', 'false');
    } finally {
      if (!(await radio('Global Environment').isVisible()))
        await envPane.envListMenu.click();
      await radio('Global Environment').click();
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: Global Environment');
    }
  });

  // Under a package function the menu lists the function, then its namespace
  // by its bare name ("stats"), and "package:base" twice: the base namespace
  // and the base package.
  test('the environment menu checks one item while debugging a package function', async ({
    rstudioPage: page,
  }) => {
    const consoleActions = new ConsolePaneActions(page);
    const debuggerActions = new DebuggerActions(page, consoleActions);
    const checked = page.getByRole('menuitemradio', { checked: true });

    await consoleActions.executeInConsole('debugonce(lm); lm(mpg ~ wt, data = mtcars)');
    await debuggerActions.waitForDebugMode();
    try {
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: lm()');
      await envPane.envListMenu.click();
      await expect(checked).toHaveCount(1);
      await expect(checked).toHaveAccessibleName('lm()');

      // The session reports the namespace as "namespace:stats" once shown.
      await radio('stats').click();
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: namespace:stats');
      await envPane.envListMenu.click();
      await expect(checked).toHaveCount(1);
      await expect(checked).toHaveAccessibleName('stats');

      await expect(radio('package:base')).toHaveCount(2);
      await radio('package:base').last().click();
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: package:base');
      await envPane.envListMenu.click();
      // The session only ever shows the base package, the last of the two.
      await expect(radio('package:base').last()).toHaveAttribute('aria-checked', 'true');
      await expect(radio('package:base').first()).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');
    } finally {
      await debuggerActions.stopDebug();
      // The session remembers an environment chosen by name, so choose the
      // global one again for later specs in this worker.
      await envPane.envListMenu.click();
      await radio('Global Environment').click();
    }
    await expect(envPane.envListMenu).toHaveAccessibleName('Environment: Global Environment');
  });

  // A function called through a function object has no name of its own; its
  // menu item takes the name the button shows.
  test('the environment menu checks an anonymous function being debugged', async ({
    rstudioPage: page,
  }) => {
    const consoleActions = new ConsolePaneActions(page);
    const debuggerActions = new DebuggerActions(page, consoleActions);

    await consoleActions.executeInConsole(
      'anon_fn <- function() browser(); do.call(anon_fn, list())',
    );
    await debuggerActions.waitForDebugMode();
    try {
      await expect(envPane.envListMenu)
        .toHaveAccessibleName('Environment: [Anonymous function]()');
      await envPane.envListMenu.click();
      await expect(radio('[Anonymous function]()')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
      await page.keyboard.press('Escape');
    } finally {
      await debuggerActions.stopDebug();
      await consoleActions.executeInConsole('rm(anon_fn)');
    }
  });

  // Call frames with one name have different frame numbers, so the chosen
  // one is the checked one.
  test('the environment menu checks the chosen frame of two with one name', async ({
    rstudioPage: page,
  }) => {
    const consoleActions = new ConsolePaneActions(page);
    const debuggerActions = new DebuggerActions(page, consoleActions);
    const frames = radio('nested_fn()');

    await consoleActions.executeInConsole(
      'nested_fn <- function() { nested_fn <- function() browser(); nested_fn() }; nested_fn()',
    );
    await debuggerActions.waitForDebugMode();
    try {
      await envPane.envListMenu.click();
      await expect(frames).toHaveCount(2);
      await expect(frames.first()).toHaveAttribute('aria-checked', 'true');
      await expect(frames.last()).toHaveAttribute('aria-checked', 'false');

      await frames.last().click();
      await envPane.envListMenu.click();
      await expect(frames.last()).toHaveAttribute('aria-checked', 'true');
      await expect(frames.first()).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');

      // Evaluating at the browser prompt returns the session to the frame
      // being debugged.
      await consoleActions.executeInConsole('1 + 1');
      await envPane.envListMenu.click();
      await expect(frames.first()).toHaveAttribute('aria-checked', 'true');
      await expect(frames.last()).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');
    } finally {
      await debuggerActions.stopDebug();
      await consoleActions.executeInConsole('rm(nested_fn)');
    }
  });

  // The language button only shows once Python is initialized. Entering and
  // leaving the Python REPL switches the language without using the menu.
  test('the language menu checks the language being shown', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    const missing = await consoleActions.ensurePackages(['reticulate']);
    test.skip(missing.length > 0, `Missing: ${missing.join(', ')}`);
    const pyAvailable = await consoleActions.evalRLogical(
      'reticulate::py_available(initialize = TRUE)',
    );
    test.skip(pyAvailable === false, 'No Python interpreter available');

    const languageMenu = page.locator('#rstudio_mb_env_language');
    await consoleActions.executeInConsole('reticulate::repl_python()');
    try {
      await expect(languageMenu).toHaveAccessibleName('Language: Python', {
        timeout: TIMEOUTS.consoleReady,
      });
      await expect(envPane.envListMenu).toHaveAccessibleName('Environment: Main Module');
      await languageMenu.click();
      await expect(radio('Python')).toHaveAttribute('aria-checked', 'true');
      await expect(radio('R')).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');
    } finally {
      await consoleActions.executeInConsole('exit');
    }

    await expect(languageMenu).toHaveAccessibleName('Language: R', {
      timeout: TIMEOUTS.consoleReady,
    });
    await languageMenu.click();
    await expect(radio('R')).toHaveAttribute('aria-checked', 'true');
    await expect(radio('Python')).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
  });

  // WCAG 2.5.3: the button shows a figure such as "213 MiB", so that is its
  // name; the exact KiB figure in its tooltip is its description.
  test('the memory usage button is named by the figure it shows', async () => {
    await expect
      .poll(() => envPane.getMemoryMiB(), { timeout: TIMEOUTS.memoryUsageUpdate })
      .toBeGreaterThan(0);

    await expect(envPane.memoryPieBtn).toHaveAccessibleName(/^[\d.,]+ [MG]iB$/);
    await expect(envPane.memoryPieBtn).toHaveAccessibleDescription(/KiB used by R session/);
  });

  test('the second toolbar has a name of its own', async ({ rstudioPage: page }) => {
    const toolbar = page.getByRole('toolbar', { name: 'Environment Tab Secondary', exact: true });
    await expect(toolbar).toBeVisible();
    await expect(toolbar.locator(envPane.envListMenu)).toBeVisible();
  });
});
