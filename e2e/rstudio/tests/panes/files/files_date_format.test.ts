// Files pane date/time display format settings (#5908).
//
// By default the Files pane Modified column formats dates according to the
// system region (via the browser's Intl API) in the local time zone. The
// settings (gear) menu in the Modified column's header offers two overrides,
// each backed by a global pref consulted by StringUtil.formatDate:
//   - "Use ISO-8601 date-time formatting" (date_time_use_iso8601)
//   - "Use UTC time zone"                 (date_time_use_utc)
//
// Assertions check the *shape* of the formatted value (via regex) rather than
// an absolute timestamp, so they are insensitive to the runner's timezone and
// locale.

import { test, expect } from '@fixtures/rstudio.fixture';
import type { Locator, Page, Route } from 'playwright';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { GLOBAL_OPTIONS_DIALOG } from '@pages/global_options.page';
import { CANCEL_BTN, CONFIRM_BTN } from '@pages/modals.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { executeCommand, getPref, setPref, clearPref } from '@utils/commands';
import { expectHoldsFor } from '@utils/expect-holds';
import { LIST_FILES_RPC, holdListFiles } from '@utils/file-dialogs';
import { removeSandboxFile, seedSandboxFile } from '@utils/files';
import { narrowWindowUntilHidden, sortFilesByNameAscending } from '@utils/files-pane';

const FILE_NAME = 'modified-format.txt';
const SETTINGS_BUTTON = '#rstudio_mb_files_settings';

// Outlasts the deferred focus work after the file list redraws several times over.
const REFOCUS_WINDOW_MS = 500;

// Less room than the two-item menu needs below its button, with the margin a
// popup keeps from the window's bottom edge.
const MENU_ROOM = 60;

// ThemedPopupPanel keeps a popup this far above the window's bottom edge. The
// 24px button starts inside that margin when less than this is left below it.
const POPUP_BOTTOM_MARGIN = 30;
const BUTTON_IN_MARGIN_ROOM = POPUP_BOTTOM_MARGIN - 24;

// no shorter than this, when a test shortens the window
const SHORTEST_WINDOW = 150;

// The Modified column is the 5th DataGrid column (selection, icon, name, size,
// modified). The name cell renders as <div title="<name>">, so we find the row
// containing it and read its Modified cell.
function modifiedCell(filesPanel: Locator, page: Page): Locator {
  const row = filesPanel.locator('tr', { has: page.locator(`div[title="${FILE_NAME}"]`) });
  return row.locator('td').nth(4);
}

type WatchWindow = Window & { __pwStopCellFocusWatch?: () => void };
type HideWindow = Window & { __pwStopHidingRebuiltButton?: () => void };

// Marks the Files panel when one of its file cells takes focus, however
// briefly, until stopWatchingForCellFocus.
const CELL_FOCUSED = 'data-pw-cell-focused';

async function watchForCellFocus(filesPanel: Locator): Promise<void> {
  await filesPanel.evaluate((panel, attribute) => {
    panel.removeAttribute(attribute);
    const onFocusIn = (event: FocusEvent) => {
      if ((event.target as Element).closest('td'))
        panel.setAttribute(attribute, 'true');
    };
    panel.addEventListener('focusin', onFocusIn);
    (window as WatchWindow).__pwStopCellFocusWatch = () => panel.removeEventListener('focusin', onFocusIn);
  }, CELL_FOCUSED);
}

async function stopWatchingForCellFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as WatchWindow;
    win.__pwStopCellFocusWatch?.();
    delete win.__pwStopCellFocusWatch;
  });
}

// The height of the window left below an element.
function roomBelow(locator: Locator): Promise<number> {
  return locator.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);
}

// Shortens the window a step at a time, and the Files pane with it, until
// less than the given room is left below an element.
async function shortenWindowUntilRoomBelow(
  page: Page,
  locator: Locator,
  room: number,
  step: number,
): Promise<void> {
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  for (let height = size.height; height >= SHORTEST_WINDOW && await roomBelow(locator) >= room; height -= step) {
    await page.setViewportSize({ width: size.width, height });
    // let the panes take their new sizes before measuring
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
  }
  await expect.poll(() => roomBelow(locator), 'the window has to get short enough')
    .toBeLessThan(room);
}

// Marks the settings button now in the header, to tell it from one built to
// replace it.
const ORIGINAL_BUTTON = 'data-pw-original';

// Set on the body once the page has started a listing of its own, and the
// pane's deferred work for the listing before it has had its turn.
const RELISTED = 'data-pw-relisted';

// Sorts by size as a click on the Size header does, but without the focus a
// real click moves there. A sort rebuilds the header row, whichever way the
// column was sorted before, so this waits for a new settings button.
async function sortBySizeKeepingFocus(filesPanel: Locator): Promise<void> {
  const button = filesPanel.locator(SETTINGS_BUTTON);
  await button.evaluate((el, attribute) => el.setAttribute(attribute, 'true'), ORIGINAL_BUTTON);
  await filesPanel.getByRole('columnheader', { name: 'Size', exact: true })
    .getByRole('button', { name: 'Size', exact: true })
    .evaluate((el) => (el as HTMLElement).click());
  await expect(button, 'the sort has to replace the header row').not.toHaveAttribute(ORIGINAL_BUTTON, 'true');
}

// The settings button's label must not become part of the column's name.
function modifiedHeader(filesPanel: Locator): Locator {
  return filesPanel.getByRole('columnheader', { name: 'Modified', exact: true });
}

// Open the Modified column header's settings (gear) menu and click the item
// with the given label.
async function chooseSetting(page: Page, label: string): Promise<void> {
  await page.locator(SETTINGS_BUTTON).click();
  await page.getByText(label, { exact: true }).click();
}

test.describe.serial('Files pane date/time format settings (#5908)', () => {
  const sandbox = useSuiteSandbox();
  let consoleActions: ConsolePaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);

    // Start from the defaults regardless of prior runs.
    await clearPref(page, 'date_time_use_iso8601');
    await clearPref(page, 'date_time_use_utc');

    // Create a file on the session's filesystem and point the Files pane at it.
    await consoleActions.executeInConsole(
      `{ invisible(file.create(file.path(${JSON.stringify(sandbox.dir)}, ${JSON.stringify(FILE_NAME)}))); .rs.api.filesPaneNavigate(${JSON.stringify(sandbox.dir)}) }`,
      { wait: true },
    );

    await executeCommand(page, 'activateFiles');
    await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await clearPref(page, 'date_time_use_iso8601');
    await clearPref(page, 'date_time_use_utc');
    await consoleActions.executeInConsole(
      `{ unlink(file.path(${JSON.stringify(sandbox.dir)}, ${JSON.stringify(FILE_NAME)})); .rs.api.filesPaneNavigate(path.expand("~")) }`,
      { wait: true },
    );
  });

  test('defaults to a region-formatted (non-ISO, local) value', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    // The locale default (e.g. "Mar 9, 2026, 2:30 PM") must not look like the
    // ISO override (which begins with a yyyy-MM-dd date), and the local time
    // zone carries no " UTC" marker.
    await expect(modifiedCell(filesPanel, page)).not.toHaveText(/^\d{4}-\d{2}-\d{2}/, { timeout: 15000 });
    await expect(modifiedCell(filesPanel, page)).not.toHaveText(/ UTC$/);
  });

  test('the settings button sits in the Modified header, beside its sort button', async ({ rstudioPage: page }) => {
    const header = modifiedHeader(page.locator('#rstudio_workbench_panel_files'));

    await expect(header.locator(SETTINGS_BUTTON)).toBeVisible();
    // Assistive technology does not expose a control nested in the sort
    // button, which has role="button".
    await expect(header.locator(`[role="button"] ${SETTINGS_BUTTON}`)).toHaveCount(0);
  });

  test('the settings button draws its focus ring inside the header', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);

    // Tab, so the button shows a keyboard focus ring. The header cell clips
    // what the 2px ring draws outside the button, which fills its height.
    await filesPanel.getByRole('navigation', { name: 'Selected path breadcrumb' })
      .locator('[aria-current="location"]').focus();
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await expect(button).toHaveCSS('outline-width', '2px');
    await expect(button).toHaveCSS('outline-offset', '-2px');
  });

  test('opening the settings menu does not sort by Modified', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const header = modifiedHeader(filesPanel);
    const button = page.locator(SETTINGS_BUTTON);
    const menuItem = page.getByText('Use UTC time zone', { exact: true });

    // A click or Enter that reached the header's sort handling would set
    // aria-sort in the same event that opens the menu. With the list sorted
    // by another column, any sort by Modified shows there.
    await sortFilesByNameAscending(filesPanel);
    const sortBefore = await header.getAttribute('aria-sort');

    await button.click();
    await expect(menuItem).toBeVisible();
    expect(await header.getAttribute('aria-sort')).toBe(sortBefore);
    await page.keyboard.press('Escape');
    await expect(menuItem).toBeHidden();
    await expect(button).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(menuItem).toBeVisible();
    expect(await header.getAttribute('aria-sort')).toBe(sortBefore);
    await page.keyboard.press('Escape');
    await expect(menuItem).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('a press on the settings button while its menu shows closes the menu', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const menuItem = page.getByText('Use UTC time zone', { exact: true });

    await button.click();
    await expect(menuItem).toBeVisible();

    // The pane's glass takes a real press while a menu shows, but the glass
    // stops answering once the Files tab has been moved to another pane. A
    // dispatched event reaches the button as a press would then.
    await button.evaluate((el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    });
    await expect(menuItem).toBeHidden();
    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(menuItem, 'the press must not reopen the menu').toBeHidden();
    });
  });

  test('the settings menu opens above its button when it does not fit below', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const isoItem = page.getByText('Use ISO-8601 date-time formatting', { exact: true });
    const utcItem = page.getByText('Use UTC time zone', { exact: true });

    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    try {
      await shortenWindowUntilRoomBelow(page, button, MENU_ROOM, 50);

      await button.click();
      await expect(isoItem).toBeInViewport({ ratio: 1 });
      await expect(utcItem).toBeInViewport({ ratio: 1 });
      const buttonTop = (await button.boundingBox())?.y ?? 0;
      const menuBottom = await utcItem.evaluate((el) => el.getBoundingClientRect().bottom);
      expect(menuBottom, 'the menu is above the button').toBeLessThanOrEqual(buttonTop);

      await page.keyboard.press('Escape');
      await expect(utcItem).toBeHidden();
    } finally {
      await page.setViewportSize(size);
    }
    await expect(button).toBeVisible();
  });

  test('the settings menu shows whole above a button at the bottom edge of the window', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const isoItem = page.getByText('Use ISO-8601 date-time formatting', { exact: true });
    const utcItem = page.getByText('Use UTC time zone', { exact: true });

    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    try {
      // A popup ending at the button's top would now end inside the margin
      // popups keep from the window's bottom edge, and be clipped to scroll.
      await shortenWindowUntilRoomBelow(page, button, MENU_ROOM, 50);
      await shortenWindowUntilRoomBelow(page, button, BUTTON_IN_MARGIN_ROOM, 3);
      expect(await roomBelow(button), 'the button is still in the window').toBeGreaterThanOrEqual(0);

      // From the keyboard, with nothing scrolled first to bring the button
      // into view, as a click may do.
      await button.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
      const topFromBottom = await button.evaluate((el) => window.innerHeight - el.getBoundingClientRect().top);
      expect(topFromBottom, 'the button starts inside the bottom margin').toBeLessThan(POPUP_BOTTOM_MARGIN);
      await page.keyboard.press('Enter');
      await expect(isoItem).toBeInViewport({ ratio: 1 });
      await expect(utcItem).toBeInViewport({ ratio: 1 });

      // ThemedPopupPanel clips a popup by shortening its table, which scrolls.
      const popupTable = page.locator('.themedPopupPanel table').filter({ has: utcItem }).first();
      expect(await popupTable.evaluate((table) => table.scrollHeight - table.clientHeight), 'the popup is not clipped')
        .toBe(0);

      await page.keyboard.press('Escape');
      await expect(utcItem).toBeHidden();
    } finally {
      await page.setViewportSize(size);
    }
    await expect(button).toBeVisible();
  });

  test('a focused settings button hands focus to the file list when it hides', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);

    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    try {
      // The Files pane gets narrower with the window, until the Modified
      // header has no room for the button.
      await button.focus();
      await narrowWindowUntilHidden(page, button);

      await expect(filesPanel.locator('[role="table"] td:focus-within'), 'a file cell has focus').toHaveCount(1);
    } finally {
      await page.setViewportSize(size);
    }
    await expect(button).toBeVisible();
  });

  test('the settings button keeps focus when the file list redraws', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);

    // A redraw of the rows leaves the header row, and the button in it, in
    // place, where anything holding the button can still find it. The grid
    // must not move focus to a cell either. The pref is set through the
    // bridge so nothing else takes focus.
    await button.focus();
    await button.evaluate((el, attribute) => el.setAttribute(attribute, 'true'), ORIGINAL_BUTTON);
    await watchForCellFocus(filesPanel);
    try {
      await setPref(page, 'date_time_use_utc', true);
      await expect(modifiedCell(filesPanel, page)).toHaveText(/ UTC$/, { timeout: 15000 });
      await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
        await expect(button, 'the button must have focus').toBeFocused();
      });
      await expect(filesPanel, 'no file cell may take focus on the way').not.toHaveAttribute(CELL_FOCUSED, 'true');
      await expect(button, 'the redraw must not replace the button').toHaveAttribute(ORIGINAL_BUTTON, 'true');
    } finally {
      await stopWatchingForCellFocus(page);
      await button.evaluate((el, attribute) => el.removeAttribute(attribute), ORIGINAL_BUTTON);
    }

    await clearPref(page, 'date_time_use_utc');
    await expect(modifiedCell(filesPanel, page)).not.toHaveText(/ UTC$/, { timeout: 15000 });
  });

  test('the settings button keeps focus when a sort rebuilds the header', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);

    await button.focus();
    try {
      await sortBySizeKeepingFocus(filesPanel);
      await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
        await expect(button, 'the rebuilt button must have focus').toBeFocused();
      });
    } finally {
      await sortFilesByNameAscending(filesPanel);
    }
  });

  test('a sort hands focus to the file list when the rebuilt settings button is already hidden', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);

    // A header that narrows while it is rebuilt can have its new button
    // hidden before the deferred work that refocuses the button runs. Stand
    // in for the narrowing: take the rebuilt header cell's room away, and
    // hide its button, as soon as they are in the document.
    await button.focus();
    await filesPanel.evaluate((panel, selector) => {
      const original = panel.querySelector(selector);
      const observer = new MutationObserver(() => {
        const rebuilt = panel.querySelector<HTMLElement>(selector);
        if (!rebuilt || rebuilt === original)
          return;

        rebuilt.hidden = true;
        rebuilt.parentElement!.style.display = 'none';
        observer.disconnect();
      });
      observer.observe(panel, { childList: true, subtree: true });
      (window as HideWindow).__pwStopHidingRebuiltButton = () => observer.disconnect();
    }, SETTINGS_BUTTON);

    try {
      await sortBySizeKeepingFocus(filesPanel);
      await expect(button, 'the stand-in has to hide the rebuilt button').toBeHidden();
      await expect(filesPanel.locator('[role="table"] td:focus-within'), 'a file cell has focus').toHaveCount(1);
    } finally {
      await page.evaluate(() => {
        const win = window as HideWindow;
        win.__pwStopHidingRebuiltButton?.();
        delete win.__pwStopHidingRebuiltButton;
      });
      // the next sort builds the header afresh
      await sortFilesByNameAscending(filesPanel);
    }
    await expect(button).toBeVisible();
  });

  test('the settings button keeps focus when the folder is listed again',async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);

    // Listing a folder detaches the file list while it shows progress, so
    // focus is restored by the pane, not by the header's own redraw.
    await button.focus();
    const listed = page.waitForResponse((response) => response.url().includes('/rpc/list_files'));
    await executeCommand(page, 'refreshFiles');
    await listed;
    await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });

    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus after the listing').toBeFocused();
    });
  });

  test('the settings button keeps focus when a second listing starts as the first one shows', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);

    // The pane restores focus once a listing has rendered, from a deferred
    // command. A listing started before then takes the list out of the
    // document again, and has to restore focus itself. Start one as soon as
    // the button is back, and hold its response until that command has run.
    let listings = 0;
    let releaseSecond = () => {};
    const secondReleased = new Promise<void>((resolve) => (releaseSecond = resolve));
    const answered: Promise<void>[] = [];
    const holdSecondListing = async (route: Route): Promise<void> => {
      listings += 1;
      if (listings === 1)
        return route.fallback();

      const answer = secondReleased.then(() => route.continue());
      answered.push(answer);
      await answer;
    };

    await button.focus();
    await page.evaluate(([selector, relisted]) => {
      let detached = false;
      const observer = new MutationObserver(() => {
        const present = document.querySelector(selector) !== null;
        if (!present)
          detached = true;
        if (!present || !detached)
          return;

        observer.disconnect();
        window.rstudio!.commands.refreshFiles();

        // GWT runs deferred commands from a timer, and the first listing
        // set its timer before this one.
        setTimeout(() => document.body.setAttribute(relisted, 'true'), 50);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, [SETTINGS_BUTTON, RELISTED]);

    await page.route(LIST_FILES_RPC, holdSecondListing);
    try {
      await executeCommand(page, 'refreshFiles');
      await expect(page.locator('body')).toHaveAttribute(RELISTED, 'true', { timeout: 15000 });
      await expect(button, 'the second listing in progress detaches the button').toHaveCount(0);

      releaseSecond();
      await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
      await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
        await expect(button, 'the button must have focus after both listings').toBeFocused();
      });
    } finally {
      // let a held request through before removing the route, so the unroute
      // doesn't continue it a second time
      releaseSecond();
      await Promise.allSettled(answered);
      await page.unroute(LIST_FILES_RPC, holdSecondListing);
      await page.evaluate((relisted) => document.body.removeAttribute(relisted), RELISTED);
    }
  });

  test('a file added to the folder leaves the settings button in place', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);
    const added = 'added-to-folder.txt';
    let addedPath = '';

    // The list sorts and redraws its rows for the new file. Its header row
    // has nothing to change for that.
    await sortFilesByNameAscending(filesPanel);
    await button.evaluate((el, attribute) => el.setAttribute(attribute, 'true'), ORIGINAL_BUTTON);
    try {
      addedPath = await seedSandboxFile(page, sandbox.dir, added, '');

      // The new row goes in at the end of the list, and is sorted into its
      // place a moment later.
      const names = filesPanel.locator(`div[title="${added}"], div[title="${FILE_NAME}"]`);
      await expect.poll(() => names.evaluateAll((cells) => cells.map((cell) => cell.getAttribute('title'))), {
        timeout: 15000,
      }).toEqual([added, FILE_NAME]);
      await expect(button, 'the new row must not replace the button').toHaveAttribute(ORIGINAL_BUTTON, 'true');
    } finally {
      await button.evaluate((el, attribute) => el.removeAttribute(attribute), ORIGINAL_BUTTON);
      if (addedPath)
        await removeSandboxFile(page, addedPath);
      await expect(filesPanel.locator(`div[title="${added}"]`)).toHaveCount(0, { timeout: 15000 });
    }
  });

  test('a dialog returns focus to the settings button after the list redraws behind it', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);
    const dialog = page.locator(GLOBAL_OPTIONS_DIALOG);

    // A dialog returns focus to the element that had it when it opened. The
    // pref is set through the bridge, which a dialog does not block.
    await button.focus();
    await executeCommand(page, 'showOptions');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    try {
      await setPref(page, 'date_time_use_utc', true);
      await expect(modifiedCell(filesPanel, page)).toHaveText(/ UTC$/, { timeout: 15000 });
    } finally {
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }

    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus after the dialog').toBeFocused();
    });

    await clearPref(page, 'date_time_use_utc');
    await expect(modifiedCell(filesPanel, page)).not.toHaveText(/ UTC$/, { timeout: 15000 });
  });

  test('a dialog returns focus to the settings button after a file upload was offered', { tag: '@server_only' }, async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const uploadDialog = page.getByRole('dialog', { name: 'Upload Files', exact: true });
    const optionsDialog = page.locator(GLOBAL_OPTIONS_DIALOG);

    // The upload dialog comes with a Files pane of its own, which is never
    // shown, and must leave the button of the pane that is to that pane.
    await executeCommand(page, 'uploadFile');
    await expect(uploadDialog).toBeVisible({ timeout: 15000 });
    await uploadDialog.locator(CANCEL_BTN).click();
    await expect(uploadDialog).toHaveCount(0);

    await button.focus();
    await executeCommand(page, 'showOptions');
    await expect(optionsDialog).toBeVisible({ timeout: 15000 });
    await page.keyboard.press('Escape');
    await expect(optionsDialog).toHaveCount(0);

    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus after the dialog').toBeFocused();
    });
  });

  test('a dialog returns focus to the file list when the settings button hid behind it', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);
    const dialog = page.locator(GLOBAL_OPTIONS_DIALOG);

    await button.focus();
    await executeCommand(page, 'showOptions');
    await expect(dialog).toBeVisible({ timeout: 15000 });

    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    try {
      // The Files pane gets narrower with the window, until the Modified
      // header has no room for the button the dialog would return focus to.
      await narrowWindowUntilHidden(page, button);

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(filesPanel.locator('[role="table"] td:focus-within'), 'a file cell has focus').toHaveCount(1);
    } finally {
      if (await dialog.count() > 0)
        await page.keyboard.press('Escape');
      await page.setViewportSize(size);
    }
    await expect(button).toBeVisible();
  });

  test('a dialog dismissed during a listing leaves its focus to the settings button', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const dialog = page.locator(GLOBAL_OPTIONS_DIALOG);

    await button.focus();
    await executeCommand(page, 'showOptions');
    await expect(dialog).toBeVisible({ timeout: 15000 });

    // A listing in progress takes the file list, and the button in its
    // header, out of the document, where the dialog can't return focus to
    // it. The button gets it once the folder shows.
    const listing = await holdListFiles(page);
    try {
      await executeCommand(page, 'refreshFiles');
      await expect.poll(() => listing.held()).toBeGreaterThan(0);
      await expect(button, 'the listing in progress detaches the button').toHaveCount(0);

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    } finally {
      await listing.cleanup();
      if (await dialog.count() > 0)
        await page.keyboard.press('Escape');
    }

    await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus once the folder shows').toBeFocused();
    });
  });

  test('a settings menu closed during a listing leaves its button collapsed and focused', async ({ rstudioPage: page }) => {
    const button = page.locator(SETTINGS_BUTTON);
    const menuItem = page.getByText('Use UTC time zone', { exact: true });

    // A listing in progress takes the file list, and the button in its
    // header, out of the document. The menu still has to tell that button it
    // has closed, and the button gets the menu's focus once the folder shows.
    const listing = await holdListFiles(page);
    try {
      await button.click();
      await expect(menuItem).toBeVisible();
      await executeCommand(page, 'refreshFiles');
      await expect.poll(() => listing.held()).toBeGreaterThan(0);
      await expect(button, 'the listing in progress detaches the button').toHaveCount(0);

      await page.keyboard.press('Escape');
      await expect(menuItem).toBeHidden();
    } finally {
      await listing.cleanup();
    }

    await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus once the folder shows').toBeFocused();
    });
  });

  test('a settings menu dismissed by a press elsewhere during a listing leaves focus there', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);
    const menuItem = page.getByText('Use UTC time zone', { exact: true });

    const listing = await holdListFiles(page);
    try {
      await button.click();
      await expect(menuItem).toBeVisible();
      await executeCommand(page, 'refreshFiles');
      await expect.poll(() => listing.held()).toBeGreaterThan(0);
      await expect(button, 'the listing in progress detaches the button').toHaveCount(0);

      // On the pane's progress indicator, which takes no focus. The menu
      // closes for a press outside it, and has no focus to give back.
      const box = await filesPanel.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await expect(menuItem).toBeHidden();
    } finally {
      await listing.cleanup();
    }

    await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the listing must not move focus to the button').not.toBeFocused();
    });
  });

  // The pane reports a failed listing in a dialog and lists the home folder
  // meanwhile. The dialog may be dismissed before or after that listing shows.
  for (const dismissal of ['after', 'before'] as const) {
    test(`a failed listing returns focus to the settings button, its error dismissed ${dismissal} the home folder shows`, async ({ rstudioPage: page }) => {
      const button = page.locator(SETTINGS_BUTTON);
      const errorDialog = page.locator('.gwt-DialogBox').filter({ hasText: 'File Listing Error' });
      const listedPath = (route: Route): string | null =>
        JSON.parse(route.request().postData() ?? '{}').params?.[0] ?? null;

      // The list is back in the document, under a breadcrumb that ends at the
      // home folder.
      const homeFolderShows = (): Promise<boolean> => page.evaluate((buttonSelector) => {
        const current = document.querySelector('#rstudio_workbench_panel_files [aria-current="location"]');
        return document.querySelector(buttonSelector) !== null && current?.getAttribute('title') === '~';
      }, SETTINGS_BUTTON);

      // Fail the listing of the folder shown. The listing of the home folder
      // goes through: at once, or once released.
      let homeHeld = false;
      let releaseHome = () => {};
      const homeReleased = new Promise<void>((resolve) => (releaseHome = resolve));
      const failListing = async (route: Route): Promise<void> => {
        if (listedPath(route) !== '~') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ result: null, error: { code: 100, message: 'listing failed' } }),
          });
          return;
        }

        if (dismissal === 'before') {
          homeHeld = true;
          await homeReleased;
        }
        await route.fallback();
      };

      await button.focus();
      await page.route(LIST_FILES_RPC, failListing);
      try {
        await executeCommand(page, 'refreshFiles');
        await expect(errorDialog).toBeVisible({ timeout: 15000 });
        if (dismissal === 'before')
          await expect.poll(() => homeHeld, 'the home folder is being listed').toBe(true);
        else
          await expect.poll(homeFolderShows, { timeout: 15000 }).toBe(true);

        await page.locator(CONFIRM_BTN).click();
        await expect(errorDialog).toHaveCount(0);
        releaseHome();
        await expect.poll(homeFolderShows, { timeout: 15000 }).toBe(true);

        await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
          await expect(button, 'the button must have focus after the error').toBeFocused();
        });
      } finally {
        releaseHome();
        await page.unroute(LIST_FILES_RPC, failListing);

        // Left up by a failure above, the error dialog would keep the
        // console from taking the command below, and that would be the
        // failure reported.
        if (await errorDialog.count() > 0)
          await page.locator(CONFIRM_BTN).click();
        await consoleActions.executeInConsole(
          `.rs.api.filesPaneNavigate(${JSON.stringify(sandbox.dir)})`,
          { wait: true },
        );
        await expect(page.locator(`div[title="${FILE_NAME}"]`)).toBeVisible({ timeout: 15000 });
      }
    });
  }

  test('the UTC toggle renders in the UTC time zone', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');

    await chooseSetting(page, 'Use UTC time zone');

    await expect.poll(async () => getPref(page, 'date_time_use_utc'), { timeout: 5000 }).toBe(true);
    // Still the region format (ISO not yet enabled), now marked as UTC.
    await expect(modifiedCell(filesPanel, page)).toHaveText(/ UTC$/, { timeout: 15000 });
    await expect(modifiedCell(filesPanel, page)).not.toHaveText(/^\d{4}-\d{2}-\d{2}/);
  });

  test('the ISO-8601 toggle reformats to yyyy-MM-dd, chosen from the keyboard', async ({ rstudioPage: page }) => {
    const filesPanel = page.locator('#rstudio_workbench_panel_files');
    const button = page.locator(SETTINGS_BUTTON);
    const menuItem = page.getByText('Use ISO-8601 date-time formatting', { exact: true });

    // The menu opens with its first item, the ISO-8601 one, selected.
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(menuItem).toBeVisible();
    await page.keyboard.press('Enter');

    await expect.poll(async () => getPref(page, 'date_time_use_iso8601'), { timeout: 5000 }).toBe(true);
    // ISO-8601 with UTC (enabled in the previous test) ends with a "Z".
    await expect(modifiedCell(filesPanel, page)).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z$/, { timeout: 15000 });

    // The menu closes, and the button has focus once the list has redrawn.
    await expect(menuItem).toBeHidden();
    await expectHoldsFor(REFOCUS_WINDOW_MS, async () => {
      await expect(button, 'the button must have focus after the choice').toBeFocused();
    });
  });
});
