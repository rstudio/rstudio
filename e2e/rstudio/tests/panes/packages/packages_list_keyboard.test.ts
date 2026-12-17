// Packages pane package list keyboard use (#19859).
//
// The list's only tab stop was the first row's checkbox. A package's name and
// its Website, Browse, and Remove icons were a <div> and images, which the
// keyboard couldn't reach and screen readers didn't announce as controls. The
// name is now a link and the icons are buttons, the list has one tab stop,
// and the arrow keys move between the controls.

import type { Locator, Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { NO_BTN, YES_BTN } from '@pages/modals.page';
import { executeCommand, getPref, setPref } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import {
  PACKAGES_PANEL,
  PACKAGES_TAB,
  installLocalPackage,
  packageRow as rowOfPackage,
  restoreLibPaths,
} from '@utils/packages-pane';

const FILES_TAB = '#rstudio_workbench_tab_files';
const HELP_TAB = '#rstudio_workbench_tab_help';
const PKG = 'DBI';
// A package the tests install into a temporary library, and so can remove.
const LOCAL_PKG = 'pwkeyboardpkg';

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

// The index of the package row that has keyboard focus, or NaN if none has.
async function focusedRow(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number(document.activeElement?.closest('tr')?.getAttribute('__gwt_row') ?? NaN));
}

// How many of the list's elements Tab stops on. A button or checkbox is a tab
// stop with no tabindex at all, so the attribute alone isn't enough to count.
async function tabStopCount(page: Page): Promise<number> {
  return page.evaluate((panel) => {
    const candidates = document.querySelectorAll<HTMLElement>(
      `${panel} [role="table"] :is(button, input, a, [tabindex])`);
    return Array.from(candidates).filter((el) => el.tabIndex >= 0).length;
  }, PACKAGES_PANEL);
}

// Diagnostics for a Fedora-only failure of the removal test, where something
// other than the list holds focus after the rebuilds. Records each change of
// document.activeElement, with its time, until stopFocusLog reads it back.
async function startFocusLog(page: Page): Promise<void> {
  await page.evaluate(() => {
    const describe = (el: Element | null): string => {
      if (!el)
        return 'null';
      const attr = (name: string) => el.hasAttribute(name) ? ` ${name}="${el.getAttribute(name)}"` : '';
      const owner = el.parentElement?.closest('[id]');
      return `<${el.tagName.toLowerCase()}${attr('id')}${attr('role')}${attr('aria-label')}` +
        `${attr('tabindex')} class="${el.className.toString().slice(0, 80)}">` +
        ` in #${owner?.id ?? '(none)'}, row ${el.closest('tr')?.getAttribute('__gwt_row') ?? '-'}` +
        `, window focused: ${document.hasFocus()}`;
    };
    const start = Date.now();
    const entries: Array<[number, string]> = [];
    // Compared by element as well as description: a rebuilt list's button
    // reads the same as the one it replaced, and the window can lose focus
    // while the element keeps it.
    let last: Element | null | undefined;
    let lastDescription = '';
    const record = (source: string) => {
      const active = document.activeElement;
      const description = describe(active);
      if (source === 'poll' && active === last && description === lastDescription)
        return;
      last = active;
      lastDescription = description;
      entries.push([Date.now(), `[${source}] ${description}`]);
    };
    const onFocusIn = () => record('focusin');
    document.addEventListener('focusin', onFocusIn, true);
    // Removing the focused element moves focus to <body> with no event.
    const timer = window.setInterval(() => record('poll'), 20);
    record('start');
    (window as any).__pwFocusLog = {
      stop: () => {
        window.clearInterval(timer);
        document.removeEventListener('focusin', onFocusIn, true);
        record('stop');
        return entries;
      },
    };
  });
}

// Merges in the product's temporary [pkgfocus] console diagnostics, which
// carry their own time. GWT logs from its own frame, so they are read here.
async function stopFocusLog(page: Page, productLog: string[]): Promise<string[]> {
  const entries = await page.evaluate(() => {
    const log = (window as any).__pwFocusLog;
    delete (window as any).__pwFocusLog;
    return log ? log.stop() as Array<[number, string]> : [];
  });
  for (const line of productLog) {
    const time = /^\[pkgfocus\] t=(\d+) /.exec(line);
    if (time)
      entries.push([Number(time[1]), line.replace(/ t=\d+/, '')]);
  }
  entries.sort((a, b) => a[0] - b[0]);
  const start = entries[0]?.[0] ?? 0;
  return entries.map(([time, text]) => `+${time - start}ms ${text}`);
}

// The test package's row. A package installed in two libraries has two rows,
// so this takes the first.
function packageRow(page: Page): Locator {
  return page.locator(`${PACKAGES_PANEL} tr`)
    .filter({ has: page.getByRole('link', { name: PKG, exact: true }) })
    .first();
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
  const name = packageRow(page).getByRole('link', { name: PKG, exact: true });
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
    await expect(packageRow(page)).toBeVisible({ timeout: TIMEOUTS.consoleReady });
  });

  // Leave the Files tab active so a later spec doesn't inherit another tab.
  test.afterAll(async ({ rstudioPage: page }) => {
    await page.locator(FILES_TAB).click().catch(() => {});
  });

  test('the list is a named table with one tab stop, and its row controls have roles', async ({ rstudioPage: page }) => {
    const row = packageRow(page);
    expect(await tabStopCount(page)).toBe(1);
    await expect(page.locator(PACKAGES_PANEL).getByRole('table', { name: 'Packages', exact: true }))
      .toBeVisible();

    await expect(row.getByRole('checkbox', { name: PKG, exact: true })).toHaveCount(1);
    await expect(row.getByRole('link', { name: PKG, exact: true })).toHaveCount(1);
    await expect(row.getByRole('button', { name: `Remove ${PKG}`, exact: true })).toHaveCount(1);
    await expect(row.getByRole('button', { name: `Browse ${PKG}`, exact: true })).toHaveCount(1);
  });

  test('Tab enters the list on the selected control and leaves it again', async ({ rstudioPage: page }) => {
    await focusName(page);
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'checkbox', name: PKG });

    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => focusedControl(page)).toBeNull();
    await page.keyboard.press('Tab');
    await expect.poll(() => focusedControl(page)).toEqual({ kind: 'checkbox', name: PKG });

    // The list's other controls are skipped: one more Tab is out of the list.
    await page.keyboard.press('Tab');
    await expect.poll(() => focusedControl(page)).toBeNull();
  });

  test('Home and End reach the first and last package', async ({ rstudioPage: page }) => {
    const lastRow = await page.evaluate((panel) => {
      const rows = document.querySelectorAll(`${panel} [role="table"] tr[__gwt_row]`);
      return Number(rows[rows.length - 1].getAttribute('__gwt_row'));
    }, PACKAGES_PANEL);

    await focusName(page);

    await page.keyboard.press('End');
    await expect.poll(() => focusedRow(page)).toBe(lastRow);
    expect((await focusedControl(page))?.kind).toBe('link');
    expect(await tabStopCount(page)).toBe(1);

    await page.keyboard.press('Home');
    await expect.poll(() => focusedRow(page)).toBe(0);
    expect((await focusedControl(page))?.kind).toBe('link');
    expect(await tabStopCount(page)).toBe(1);
  });

  test('the arrow keys move between a row\'s controls and between rows', async ({ rstudioPage: page }) => {
    await focusName(page);
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'checkbox', name: PKG });
    await pressAndExpectFocus(page, 'ArrowRight', { kind: 'link', name: PKG });

    // Rows are told apart by index: a package installed twice has two rows
    // whose controls have the same names.
    const row = await focusedRow(page);

    // Past the row's last control is the next row's first, and back again.
    await arrowRightToRemove(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusedRow(page)).toBe(row + 1);
    expect((await focusedControl(page))?.kind).toBe('checkbox');
    await pressAndExpectFocus(page, 'ArrowLeft', { kind: 'button', name: `Remove ${PKG}` });
    expect(await focusedRow(page)).toBe(row);

    // Up and Down change rows and stay on the same kind of control.
    await focusName(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => focusedRow(page)).toBe(row + 1);
    expect((await focusedControl(page))?.kind).toBe('link');
    await pressAndExpectFocus(page, 'ArrowUp', { kind: 'link', name: PKG });
    expect(await focusedRow(page)).toBe(row);
  });

  // A base package has no Remove button. Down onto one from a Remove button
  // falls back to a control it has, and Up returns to Remove.
  test('Up and Down keep their column across a row that lacks it', async ({ rstudioPage: page }) => {
    // The first row with a Remove button whose next row has none. A library's
    // heading row carries its first package's index, and isn't a package.
    const row = await page.evaluate((panel) => {
      const rows = Array.from(document.querySelectorAll(
        `${panel} [role="table"] tr[__gwt_row]:not([data-library-header])`));
      const hasRemove = (tr: Element) => tr.querySelector('button img[alt^="Remove "]') !== null;
      const index = rows.findIndex((tr, i) => i + 1 < rows.length && hasRemove(tr) && !hasRemove(rows[i + 1]));
      return index < 0 ? -1 : Number(rows[index].getAttribute('__gwt_row'));
    }, PACKAGES_PANEL);
    test.skip(row < 0, 'no removable package is followed by one that cannot be removed');

    const remove = page.locator(`${PACKAGES_PANEL} [role="table"] tr[__gwt_row="${row}"]`)
      .getByRole('button', { name: /^Remove / });
    await remove.scrollIntoViewIfNeeded();
    await remove.focus();
    await expect.poll(() => focusedRow(page)).toBe(row);

    await page.keyboard.press('ArrowDown');
    await expect.poll(() => focusedRow(page)).toBe(row + 1);
    const fallback = await focusedControl(page);
    expect(fallback?.kind).not.toBe('other');
    expect(fallback?.name).not.toMatch(/^Remove /);

    await page.keyboard.press('ArrowUp');
    await expect.poll(() => focusedRow(page)).toBe(row);
    expect(await focusedControl(page))
      .toEqual({ kind: 'button', name: expect.stringMatching(/^Remove /) });
    expect(await tabStopCount(page)).toBe(1);
  });

  // The column Up and Down stay in is remembered as a cell index, which a
  // column shown or hidden to its left shifts.
  test('Up and Down keep their column when the Source column is hidden or shown', async ({ rstudioPage: page }) => {
    const WEBSITE = 'button img[alt$=" website"]';
    const BROWSE = 'button img[alt^="Browse "]';
    // The first row with a Website button whose next row has one too. The
    // next row needs a Browse button as well: it is where a stale index
    // lands, and a row without one would fall back to Website regardless.
    const row = await page.evaluate(([panel, website, browse]) => {
      const rows = Array.from(document.querySelectorAll(
        `${panel} [role="table"] tr[__gwt_row]:not([data-library-header])`));
      const index = rows.findIndex((tr, i) =>
        i + 1 < rows.length && tr.querySelector(website) &&
        rows[i + 1].querySelector(website) && rows[i + 1].querySelector(browse));
      return index < 0 ? -1 : Number(rows[index].getAttribute('__gwt_row'));
    }, [PACKAGES_PANEL, WEBSITE, BROWSE] as const);
    test.skip(row < 0, 'no package with a Website button is followed by one with Website and Browse');

    const isWebsite = { kind: 'button', name: expect.stringMatching(/ website$/) };
    const websiteIn = (index: number) => page
      .locator(`${PACKAGES_PANEL} [role="table"] tr[__gwt_row="${index}"]:not([data-library-header])`)
      .getByRole('button', { name: / website$/ });
    const sourceShown = await getPref(page, 'packages_source_column_enabled');

    try {
      for (const shown of [!sourceShown, sourceShown]) {
        // Selecting a control with the pointer sets the column, as a key does.
        await websiteIn(row).scrollIntoViewIfNeeded();
        await websiteIn(row).focus();
        await expect.poll(() => focusedRow(page)).toBe(row);

        await setPref(page, 'packages_source_column_enabled', shown as boolean);
        await expect(page.locator(PACKAGES_PANEL).getByRole('columnheader', { name: 'Source', exact: true }))
          .toHaveCount(shown ? 1 : 0);

        // Changing the columns redraws the list; start again from the button.
        await websiteIn(row).focus();
        await expect.poll(() => focusedRow(page)).toBe(row);
        await page.keyboard.press('ArrowDown');
        await expect.poll(() => focusedRow(page)).toBe(row + 1);
        expect(await focusedControl(page)).toEqual(isWebsite);
      }
    } finally {
      await setPref(page, 'packages_source_column_enabled', sourceShown as boolean);
    }
  });

  // Few packages have a vulnerability button, which sits before the name in
  // the same cell. The session has no vulnerability data to show one, so a
  // button put in its place stands in for it.
  test('Up and Down return to a vulnerability button across rows without one', async ({ rstudioPage: page }) => {
    const name = packageRow(page).getByRole('link', { name: PKG, exact: true });
    await name.evaluate((link) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.setAttribute('aria-label', 'Stand-in warning');
      link.before(button);
    });
    const warning: FocusedControl = { kind: 'button', name: 'Stand-in warning' };

    try {
      await focusName(page);
      const row = await focusedRow(page);
      await pressAndExpectFocus(page, 'ArrowLeft', warning);

      await page.keyboard.press('ArrowDown');
      await expect.poll(() => focusedRow(page)).toBe(row + 1);
      expect((await focusedControl(page))?.kind).toBe('link');
      await pressAndExpectFocus(page, 'ArrowUp', warning);

      // Choosing the name makes it the control to return to instead.
      await pressAndExpectFocus(page, 'ArrowRight', { kind: 'link', name: PKG });
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => focusedRow(page)).toBe(row + 1);
      await pressAndExpectFocus(page, 'ArrowUp', { kind: 'link', name: PKG });
    } finally {
      // The row isn't redrawn between tests, so the stand-in would stay.
      await page.getByRole('button', { name: 'Stand-in warning' }).evaluateAll(
        (buttons) => buttons.forEach((button) => button.remove()));
    }
  });

  test('Space loads and unloads the package and focus stays on its checkbox', async ({ rstudioPage: page }) => {
    const checkbox = packageRow(page).getByRole('checkbox', { name: PKG, exact: true });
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

  // The browser clicks a focused button on each keydown of a held Enter. The
  // first would open the Uninstall dialog, whose default button is Yes, and
  // the next would press it.
  test('Enter held on Remove asks only once the key is released', async ({ rstudioPage: page }) => {
    try {
      await installLocalPackage(page, consoleActions, LOCAL_PKG);
      const remove = rowOfPackage(page, LOCAL_PKG)
        .getByRole('button', { name: `Remove ${LOCAL_PKG}`, exact: true });
      await remove.scrollIntoViewIfNeeded();
      await remove.focus();
      await expect.poll(() => focusedControl(page))
        .toEqual({ kind: 'button', name: `Remove ${LOCAL_PKG}` });

      // Playwright sends a second keydown on a key it holds as a repeat, and
      // would send the page's next Enter as one if this weren't released.
      await page.keyboard.down('Enter');
      try {
        await page.keyboard.down('Enter');
        await expectHoldsFor(500, async () => {
          expect(await page.locator(YES_BTN).count()).toBe(0);
        });
      } finally {
        await page.keyboard.up('Enter');
      }

      await expect(page.locator(NO_BTN)).toBeVisible();
      await page.locator(NO_BTN).click();
      await expect(page.locator(NO_BTN)).toHaveCount(0);
      await expect(rowOfPackage(page, LOCAL_PKG)).toHaveCount(1);
    } finally {
      await restoreLibPaths(page, consoleActions);
    }
  });

  // Removing a package rebuilds the list, which destroys the Remove button
  // that had focus. Focus stays in the list, on the row that took its place.
  test('removing a package leaves focus in the list', async ({ rstudioPage: page }) => {
    try {
      await installLocalPackage(page, consoleActions, LOCAL_PKG);
      const remove = rowOfPackage(page, LOCAL_PKG)
        .getByRole('button', { name: `Remove ${LOCAL_PKG}`, exact: true });
      await remove.scrollIntoViewIfNeeded();
      await remove.focus();
      await expect.poll(() => focusedControl(page))
        .toEqual({ kind: 'button', name: `Remove ${LOCAL_PKG}` });
      const row = await focusedRow(page);

      const productLog: string[] = [];
      const onConsole = (message: { text(): string }) => {
        if (message.text().startsWith('[pkgfocus]'))
          productLog.push(message.text());
      };
      page.on('console', onConsole);
      await startFocusLog(page);
      try {
        await page.keyboard.press('Enter');
        await page.locator(YES_BTN).click();
        await expect(rowOfPackage(page, LOCAL_PKG)).toHaveCount(0, { timeout: TIMEOUTS.consoleReady });

        // The package in the removed one's row, or the last one if it was last.
        const rows = await page.locator(
          `${PACKAGES_PANEL} [role="table"] tr[__gwt_row]:not([data-library-header])`).count();
        await expect.poll(() => focusedRow(page), { timeout: TIMEOUTS.consoleReady })
          .toBe(Math.min(row, rows - 1));
      } finally {
        page.off('console', onConsole);
        const focusLog = (await stopFocusLog(page, productLog)).join('\n');
        console.log(`[focus-log] focus changes from Enter on Remove:\n${focusLog}`);
        await test.info().attach('focus-log', { body: focusLog, contentType: 'text/plain' });
      }
      expect((await focusedControl(page))?.kind).not.toBe('other');
      expect(await tabStopCount(page)).toBe(1);

      // Once focus has been restored, a later rebuild leaves it alone: with
      // focus on nothing, the list must not take it.
      const table = await page.locator(`${PACKAGES_PANEL} [role="table"]`).elementHandle();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(await focusedControl(page)).toBeNull();
      await executeCommand(page, 'refreshPackages');
      // Refresh shows a progress panel in the list's place first, so the old
      // table being gone isn't the new one having arrived.
      await expect.poll(() => page.evaluate(
        ([old, panel]) => {
          const current = document.querySelector(`${panel} [role="table"]`);
          return current !== null && current !== old;
        },
        [table, PACKAGES_PANEL] as const), { timeout: TIMEOUTS.consoleReady }).toBe(true);
      await expectHoldsFor(1000, async () => {
        expect(await focusedControl(page)).toBeNull();
      });
    } finally {
      await restoreLibPaths(page, consoleActions);
    }
  });

  test('Page Down and Page Up move several rows on the same control', async ({ rstudioPage: page }) => {
    await focusName(page);
    const row = await focusedRow(page);

    await page.keyboard.press('PageDown');
    await expect.poll(() => focusedRow(page)).toBeGreaterThan(row + 1);
    const pageDownRow = await focusedRow(page);
    expect((await focusedControl(page))?.kind).toBe('link');

    // A page is what the pane shows, well short of the end of the list, which
    // holds every base package besides.
    const lastRow = await page.evaluate((panel) => {
      const rows = document.querySelectorAll(`${panel} [role="table"] tr[__gwt_row]`);
      return Number(rows[rows.length - 1].getAttribute('__gwt_row'));
    }, PACKAGES_PANEL);
    expect(pageDownRow).toBeLessThan(lastRow);

    await page.keyboard.press('PageUp');
    await expect.poll(() => focusedRow(page)).toBeLessThan(pageDownRow - 1);
    expect((await focusedControl(page))?.kind).toBe('link');
    expect(await tabStopCount(page)).toBe(1);
  });

  test('Enter on a package name opens its help and moves focus there', async ({ rstudioPage: page }) => {
    await focusName(page);
    await page.keyboard.press('Enter');

    await expect(page.locator(HELP_TAB)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => page.evaluate(() => document.activeElement?.id))
      .toBe('rstudio_help_frame');
  });
});
