// The Console's language switcher (#19846): the button in the Console's header
// opens a menu from the keyboard, and the button, that menu and the Session
// menu's Console Language submenu agree on the current language.

import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeCommand, isCommandChecked } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { restartSessionWithSentinel, waitForSessionRestart } from '@utils/project';

// Only one of the two headers shows at a time: the toolbar's when the Console
// has other tabs beside it, the window frame's when it doesn't.
const LABEL_TABBED = '#rstudio_console_interpreter_version_tabbed';
const LABEL_UNTABBED = '#rstudio_console_interpreter_version';

const languageButton = (page: Page) =>
  page.getByRole('button', { name: /^Console language: / });
const radio = (page: Page, name: string) =>
  page.getByRole('menuitemradio', { name, exact: true });

async function expectLanguage(page: Page, language: 'R' | 'Python', label: RegExp): Promise<void> {
  const timeout = TIMEOUTS.consoleReady;
  await expect(page.locator(LABEL_TABBED)).toHaveText(label, { timeout });
  await expect(page.locator(LABEL_UNTABBED)).toHaveText(label, { timeout });
  await expect(languageButton(page)).toHaveAccessibleName(
    `Console language: ${await page.locator(LABEL_TABBED).textContent()}`,
  );
  await expect.poll(() => isCommandChecked(page, 'consoleActivateR')).toBe(language === 'R');
  await expect
    .poll(() => isCommandChecked(page, 'consoleActivatePython'))
    .toBe(language === 'Python');
}

// The button counts its menu as showing until a deferred command after the
// close, and ignores Down Arrow (or takes Enter as a close) before then. GWT
// runs that from a 1ms timer, so a page timer set now runs after it.
async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(radio(page, 'R')).toBeHidden();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

// Also waits for the Files pane's first listing: a restart or suspend that cuts
// it off shows an error dialog, which hides the rest of the page.
async function reloadAndWait(page: Page): Promise<void> {
  const [listing] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('/rpc/list_files'), {
      timeout: TIMEOUTS.sessionRestart,
    }),
    page.reload(),
  ]);
  await listing.finished();
  await page.waitForFunction(() => window.rstudio?.ready === true, null, {
    timeout: TIMEOUTS.sessionRestart,
    polling: 50,
  });
}

async function skipWithoutPython(page: Page): Promise<void> {
  const consoleActions = new ConsolePaneActions(page);
  const missing = await consoleActions.ensurePackages(['reticulate']);
  test.skip(missing.length > 0, `Missing: ${missing.join(', ')}`);
  const pyAvailable = await consoleActions.pythonAvailable();
  test.skip(pyAvailable !== true, 'No Python interpreter available');
}

test.describe('Console language menu (#19846)', () => {
  for (const key of ['Enter', 'Space', 'ArrowDown']) {
    test(`${key} opens the menu on the current language`, async ({ rstudioPage: page }) => {
      const button = languageButton(page);
      await button.focus();
      await page.keyboard.press(key);
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect(radio(page, 'R')).toHaveAttribute('aria-checked', 'true');
      await expect(radio(page, 'R')).toHaveClass(/gwt-MenuItem-selected/);

      await closeMenu(page);
      await expect(button).toBeFocused();
    });
  }

  // Assistive technology may activate a button with nothing but a click.
  test('a click without a mouse opens the menu', async ({ rstudioPage: page }) => {
    const button = languageButton(page);
    await button.evaluate((el: HTMLElement) => el.click());
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(radio(page, 'R')).toBeVisible();
    await closeMenu(page);

    await button.click();
    await expect(radio(page, 'R')).toBeVisible();
    await closeMenu(page);
  });

  // Desktop's main menu is native, out of Playwright's reach.
  test('the Session menu lists the console languages', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await page.getByRole('menuitem', { name: 'Session', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Console Language' }).hover();
    await expect(radio(page, 'R')).toHaveAttribute('aria-checked', 'true');
    await expect(radio(page, 'Python')).toHaveAttribute('aria-checked', 'false');
    await expect(radio(page, 'Julia')).toHaveAttribute('aria-checked', 'false');

    // Choosing the current language leaves it checked and goes to the Console.
    await radio(page, 'R').click();
    await expect(page.locator('#rstudio_console_input .ace_text-input')).toBeFocused();
    expect(await isCommandChecked(page, 'consoleActivateR')).toBe(true);
  });

  test('the header and menus follow the language', async ({ rstudioPage: page }) => {
    await skipWithoutPython(page);

    try {
      await languageButton(page).focus();
      await page.keyboard.press('ArrowDown');
      // The menu takes focus from a timer; a key sooner goes to the button.
      await expect(page.getByRole('menu').filter({ has: radio(page, 'R') })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(radio(page, 'Python')).toHaveClass(/gwt-MenuItem-selected/);
      await page.keyboard.press('Enter');
      await expectLanguage(page, 'Python', /^Python \d/);
      await expect(page.locator('#rstudio_console_input .ace_text-input')).toBeFocused();

      await languageButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(radio(page, 'Python')).toHaveAttribute('aria-checked', 'true');
      await expect(radio(page, 'Python')).toHaveClass(/gwt-MenuItem-selected/);
      await closeMenu(page);

      // The REPL outlives a reload, which used to put "R" back in the header.
      await reloadAndWait(page);
      await expectLanguage(page, 'Python', /^Python/);

      // A restart ends it, which the header used without tabs used to miss.
      await restartSessionWithSentinel(page);
      await expectLanguage(page, 'R', /^R \d/);
    } finally {
      if (!(await isCommandChecked(page, 'consoleActivateR')))
        await executeCommand(page, 'consoleActivateR');
    }
  });

  // The resumed session is in R, and nothing but its prompt says so. Desktop
  // has no suspend.
  test('the language is R after a suspend in Python', { tag: '@server_only' }, async ({
    rstudioPage: page,
  }) => {
    await skipWithoutPython(page);
    await executeCommand(page, 'consoleActivatePython');
    await expectLanguage(page, 'Python', /^Python \d/);

    try {
      await executeCommand(page, 'suspendSession');
      await waitForSessionRestart(page);
      await expectLanguage(page, 'R', /^R \d/);
    } finally {
      // The Environment pane still shows Python's environment, which later
      // specs in this worker would inherit.
      await reloadAndWait(page);
    }
  });
});
