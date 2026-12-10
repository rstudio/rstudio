// A project's display name (Project Options > General) replaces its folder
// name on the project toolbar button. Clearing the name puts the folder name
// back at once, whether the name was given during this session or was already
// set when the project was opened.
import { test, expect } from '@fixtures/rstudio.fixture';
import type { Page } from '@playwright/test';
import { executeCommand, openProject } from '@utils/commands';
import { createAndOpenProject, closeProjectIfOpen } from '@utils/project';
import { useSuiteSandbox } from '@utils/sandbox';

// -- Selectors ----------------------------------------------------------------

// The project menu button at the top right, whose label is the project name.
const PROJECT_MENU = '#rstudio_project_menubutton_toolbar';

// PreferencesDialogBase.setText(caption) sets this aria-label on the gwt-DialogBox.
const PROJECT_OPTIONS_DIALOG = '.gwt-DialogBox[aria-label="Project Options"]';

// ElementIds.PROJ_DISPLAY_NAME, on the General pane (the one shown first).
const DISPLAY_NAME_INPUT = '#rstudio_proj_display_name';

// ElementIds.PREFERENCES_CONFIRM; the id gains a numeric suffix when another
// preferences dialog was shown before, so match by prefix within the dialog.
const PROJECT_OPTIONS_OK = '[id^="rstudio_preferences_confirm"]';

// Close Project, an item the project menu always has
const CLOSE_PROJECT_ITEM = '#rstudio_label_close_project_command';

// Unique to the run: a project with the same folder name left in Recent
// Projects by another run would add a parent-folder qualifier to the label.
const PROJECT_NAME = `DisplayName_${Date.now().toString(36)}`;
const DISPLAY_NAME = 'Renamed Demo';

/** Set (or, with an empty string, clear) the display name in Project Options. */
async function setDisplayName(page: Page, name: string): Promise<void> {
  await executeCommand(page, 'projectOptions');
  const dialog = page.locator(PROJECT_OPTIONS_DIALOG);
  await expect(dialog).toBeVisible({ timeout: 15000 });

  await dialog.locator(DISPLAY_NAME_INPUT).fill(name);
  await dialog.locator(PROJECT_OPTIONS_OK).click();
  await expect(dialog).toBeHidden({ timeout: 15000 });
}

/**
 * Wait for the open project's Recent Projects entry to carry the display name.
 * The client learns of the change from a list_changed event that trails the
 * session's write, and menu items only refresh when the menu is shown, so the
 * menu is reopened on each attempt.
 */
async function waitForRecentProjectName(page: Page, name: string): Promise<void> {
  const projectFile = await page.evaluate(() => window.rstudio?.project?.path?.() ?? null);
  expect(projectFile).not.toBeNull();

  await expect(async () => {
    await page.locator(PROJECT_MENU).click();
    try {
      // with project sharing, the menu only opens once an RPC has returned
      await expect(page.locator(CLOSE_PROJECT_ITEM)).toBeVisible();

      // an item's title is its list entry: the project file, a tab, the name
      const titles = await page
        .getByRole('menu')
        .getByRole('menuitem')
        .evaluateAll((items) => items.map((item) => item.getAttribute('title') ?? ''));
      expect(titles).toContain(`${projectFile}\t${name}`);
    } finally {
      await page.keyboard.press('Escape');
    }
  }).toPass({ timeout: 30000, intervals: [1000] });
}

test.describe.serial('Project display name', () => {
  const sandbox = useSuiteSandbox();
  let rprojPath = '';

  test.beforeAll(async ({ rstudioPage: page }) => {
    const projectDir = await createAndOpenProject(page, sandbox.dir, PROJECT_NAME);
    rprojPath = `${projectDir}/${PROJECT_NAME}.Rproj`;

    await expect(page.locator(PROJECT_MENU)).toHaveText(PROJECT_NAME, { timeout: 30000 });
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page);
  });

  test('clearing a name given this session restores the folder name', async ({ rstudioPage: page }) => {
    const button = page.locator(PROJECT_MENU);

    await setDisplayName(page, DISPLAY_NAME);
    await expect(button).toHaveText(DISPLAY_NAME);

    // Recent Projects now holds the project under its name; the label of the
    // unnamed project must not be qualified against that entry
    await waitForRecentProjectName(page, DISPLAY_NAME);

    await setDisplayName(page, '');
    await expect(button).toHaveText(PROJECT_NAME);
  });

  test('clearing a name set when the project was opened restores the folder name', async ({ rstudioPage: page }) => {
    test.setTimeout(120_000);
    const button = page.locator(PROJECT_MENU);

    // reopen the project with the name in place, so that the session starts
    // out with it
    await setDisplayName(page, DISPLAY_NAME);
    await expect(button).toHaveText(DISPLAY_NAME);
    await openProject(page, rprojPath);
    await expect(button).toHaveText(DISPLAY_NAME, { timeout: 30000 });

    await setDisplayName(page, '');
    await expect(button).toHaveText(PROJECT_NAME);
  });
});
