// Environment pane toolbar (#20047): the View and environment menus mark the
// current choice as a checked menuitemradio, and the buttons that open them
// say what they select. The Language menu uses the same items but only shows
// once Python is initialized, so it isn't covered here.

import type { Locator } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';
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
