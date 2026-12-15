// Packages pane package list keyboard use (#19859).
//
// The list's only tab stop was the first row's checkbox. A package's name and
// its Website, Browse, and Remove icons were a <div> and images, which the
// keyboard couldn't reach and screen readers didn't announce as controls. The
// name is now a link and the icons are buttons, the list has one tab stop,
// and the arrow keys move between the controls.

import type { Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { NO_BTN } from '@pages/modals.page';
import { TIMEOUTS } from '@utils/constants';

const PACKAGES_TAB = '#rstudio_workbench_tab_packages';
const PACKAGES_PANEL = '#rstudio_workbench_panel_packages';
const FILES_TAB = '#rstudio_workbench_tab_files';
const HELP_TAB = '#rstudio_workbench_tab_help';
const PKG = 'DBI';

interface FocusedControl {
  kind: 'checkbox' | 'link' | 'button' | 'other';
  name: string;
}

// The package list control that has keyboard focus, or null if focus is
// elsewhere.
async function focusedControl(page: Page): Promise<FocusedControl | null> {
  return page.evaluate((panel) => {
    const el = document.activeElement;
    if (!el?.closest(`${panel} [role="table"]`))
      return null;
    const name = el.getAttribute('aria-label') ?? el.querySelector('img')?.alt ?? el.textContent ?? '';
    if (el instanceof HTMLInputElement)
      return { kind: 'checkbox' as const, name };
    if (el.getAttribute('role') === 'link')
      return { kind: 'link' as const, name };
    if (el instanceof HTMLButtonElement)
      return { kind: 'button' as const, name };
    return { kind: 'other' as const, name };
  }, PACKAGES_PANEL);
}

async function tabStopCount(page: Page): Promise<number> {
  return page.locator(`${PACKAGES_PANEL} [role="table"] [tabindex="0"]`).count();
}

// Presses a key and waits for focus to reach the expected control. The grid
// moves focus a tick after the key, and a key pressed before then is lost.
async function pressAndExpectFocus(page: Page, key: string, expected: FocusedControl): Promise<void> {
  await page.keyboard.press(key);
  await expect.poll(() => focusedControl(page)).toEqual(expected);
  expect(await tabStopCount(page)).toBe(1);
}

// Puts keyboard focus on the test package's name.
async function focusName(page: Page): Promise<void> {
  const name = page.locator(PACKAGES_PANEL).getByRole('link', { name: PKG, exact: true });
  await name.scrollIntoViewIfNeeded();
  await name.focus();
  await expect.poll(() => focusedControl(page)).toEqual({ kind: 'link', name: PKG });
}

// Moves right along the test package's row to its Remove button, the row's
// last control. A row has at most three buttons after its name.
async function arrowRightToRemove(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const before = await focusedControl(page);
    if (before?.name === `Remove ${PKG}`)
      return;
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusedControl(page)).not.toEqual(before);
  }
  expect(await focusedControl(page)).toEqual({ kind: 'button', name: `Remove ${PKG}` });
}

test.describe('Packages pane package list keyboard use (#19859)', () => {
  let consoleActions: ConsolePaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    await consoleActions.resetSourcePane();
  });

  test.beforeEach(async ({ rstudioPage: page }) => {
    const installed = await consoleActions.ensurePackage(PKG);
    test.skip(!installed, `${PKG} is not installed`);
    await consoleActions.executeInConsole(
      `if ("package:${PKG}" %in% search()) detach("package:${PKG}", character.only = TRUE)`,
      { wait: true },
    );
    await page.locator(PACKAGES_TAB).click();
    await expect(page.locator(PACKAGES_PANEL).getByRole('link', { name: PKG, exact: true }))
      .toBeVisible({ timeout: TIMEOUTS.consoleReady });
  });

  // Leave the Files tab active so a later spec doesn't inherit another tab.
  test.afterAll(async ({ rstudioPage: page }) => {
    await page.locator(FILES_TAB).click().catch(() => {});
  });

  test('the list is one tab stop and its row controls have roles', async ({ rstudioPage: page }) => {
    const panel = page.locator(PACKAGES_PANEL);
    expect(await tabStopCount(page)).toBe(1);

    await expect(panel.getByRole('checkbox', { name: PKG, exact: true })).toHaveCount(1);
    await expect(panel.getByRole('link', { name: PKG, exact: true })).toHaveCount(1);
    await expect(panel.getByRole('button', { name: `Remove ${PKG}`, exact: true })).toHaveCount(1);
    await expect(panel.getByRole('button', { name: `Browse ${PKG}`, exact: true })).toHaveCount(1);
  });

  test('the arrow keys move between a row\'s controls and between rows', async ({ rstudioPage: page }) => {
    await focusName(page);
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'checkbox', name: PKG });
    await pressAndExpectFocus(page, 'ArrowRight', { kind: 'link', name: PKG });

    // Past the row's last control is the next row's first, and back again.
    await arrowRightToRemove(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await focusedControl(page))?.kind).toBe('checkbox');
    expect((await focusedControl(page))?.name).not.toBe(PKG);
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'button', name: `Remove ${PKG}` });

    // Up and Down change rows and stay on the same kind of control.
    await focusName(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await focusedControl(page))?.name).not.toBe(PKG);
    expect((await focusedControl(page))?.kind).toBe('link');
    await pressAndExpectFocus(page, 'ArrowUp', { kind: 'link', name: PKG });
  });

  test('Space loads and unloads the package and focus stays on its checkbox', async ({ rstudioPage: page }) => {
    const checkbox = page.locator(PACKAGES_PANEL).getByRole('checkbox', { name: PKG, exact: true });
    await focusName(page);
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'checkbox', name: PKG });

    // Loading redraws the row, which replaces the checkbox that had focus.
    await page.keyboard.press('Space');
    await expect(checkbox).toBeChecked({ timeout: TIMEOUTS.consoleReady });
    await expect.poll(() => focusedControl(page)).toEqual({ kind: 'checkbox', name: PKG });

    await page.keyboard.press('Space');
    await expect(checkbox).not.toBeChecked({ timeout: TIMEOUTS.consoleReady });
    await expect.poll(() => focusedControl(page)).toEqual({ kind: 'checkbox', name: PKG });
    expect(await tabStopCount(page)).toBe(1);
  });

  test('Enter on Remove asks once, and declining returns focus to the button', async ({ rstudioPage: page }) => {
    await focusName(page);
    await arrowRightToRemove(page);

    await page.keyboard.press('Enter');
    const no = page.locator(NO_BTN);
    await expect(no).toBeVisible();
    await expect(no).toHaveCount(1);

    await no.click();
    await expect(no).toHaveCount(0);
    await expect.poll(() => focusedControl(page)).toEqual({ kind: 'button', name: `Remove ${PKG}` });
    // A second dialog, from the key and the click it causes, would be showing.
    await expect(page.locator('.gwt-DialogBox')).toHaveCount(0);
  });

  test('Enter on a package name opens its help and moves focus there', async ({ rstudioPage: page }) => {
    await focusName(page);
    await page.keyboard.press('Enter');

    await expect(page.locator(HELP_TAB)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => page.evaluate(() => document.activeElement?.id))
      .toBe('rstudio_help_frame');
  });
});
