// Data Viewer tests ported from
// src/cpp/tests/automation/testthat/test-automation-data-viewer.R.
//
// Covers the temporary-expression iframe (#14657), the search/filter
// toolbar + viewerLink cell-explorer hop, the three-state column sort
// cycle, the pin-icon column reorder, per-object state persistence
// across a refresh, and HTML-special-character escaping in both cell
// values and column names.

import type { Page, Request, Response } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePane } from '@pages/source_pane.page';
import { DataViewerPane } from '@pages/data_viewer.page';
import { resetSourcePaneState, executeCommand, setPref, clearPref } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';

const VIEWER_FRAME = '#rstudio_data_viewer_frame';

// Height of the grid's custom horizontal scrollbar, in sync with
// H_SCROLLBAR_HEIGHT in DataViewer.js and .custom-scrollbar.horizontal in
// DataViewer.css. It is also what the virtualizer reserves as an overscroll
// tail past the last row.
const CUSTOM_H_SCROLLBAR_HEIGHT = 11;

// Minimum clearance required for a native overlay scrollbar. Unlike the custom
// bar, its painted height is not exposed through DOM geometry and it expands on
// hover; current macOS platform metrics reach 17px. This requirement is kept
// separate from the implementation's 11px custom-bar constant so the native
// branch cannot accidentally test itself against the wrong scrollbar.
const NATIVE_OVERLAY_SCROLLBAR_MIN_CLEARANCE = 17;

// Estimated width assigned to unfetched columns, in sync with
// DEFAULT_COL_WIDTH in DataViewer.js. The native-mode test deliberately uses
// more columns than the fetched window so the final layout column has this
// stable width in applyPinnedColumns' right-edge overscroll calculation.
const DEFAULT_COL_WIDTH = 120;

// Grid row height, in sync with ROW_HEIGHT in DataViewer.js. The virtualizer
// assumes a uniform row height, and the info bar's visible-row range is derived
// from it.
const ROW_HEIGHT = 23;

// Waits for the data viewer iframe to render a column header.
// Used as a "viewer is ready" gate before introspection. Returns the
// FrameLocator so callers can chain queries off the same iframe.
// On a wide frame that has scrolled far right, column 1 may not yet be in
// the rendered column window, so we wait for any column header instead of
// requiring column 1 specifically.
async function waitForViewer(dataViewer: DataViewerPane): Promise<void> {
  await expect(dataViewer.frame.locator('th[data-col-idx][title]').first())
    .toBeVisible({ timeout: TIMEOUTS.fileOpen });
}

// Reads the className attribute off the column-1 header inside the iframe.
// Sort and pin state are reflected on the th, so the test asserts on
// substring matches of this string.
async function colHeaderClass(dataViewer: DataViewerPane, colIdx: number): Promise<string> {
  return (await dataViewer.frame.locator(`th[data-col-idx="${colIdx}"]`)
    .getAttribute('class')) ?? '';
}

// Returns the data-col-idx of every column header in left-to-right order.
// Used to assert pin reordering: pinning column 3 should shift it just
// after the rownames column (idx 0). Pinned headers render in the frozen
// pane's thead (#pinned_cols), unpinned ones in the scrollable pane's thead
// (#data_cols); #pinned_cols precedes #data_cols in the DOM, so the comma
// selector yields them in visual left-to-right order.
async function colOrder(dataViewer: DataViewerPane): Promise<string[]> {
  return dataViewer.frame.locator('#pinned_cols th, #data_cols th').evaluateAll((ths) =>
    (ths as HTMLElement[]).map((th) => th.getAttribute('data-col-idx') ?? ''),
  );
}

// Wheels the grid to the bottom -- the way the report does, since a
// programmatic scrollTop lands in one step and would not exercise the repeated
// renders a real gesture drives -- and waits for `lastRow` to be rendered. The
// full-rebuild path stops at the first row missing from the block cache and
// folds the remainder into the bottom spacer, so the last rendered row is only
// the last data row once its block has landed.
async function scrollGridToBottom(
  page: Page,
  dataViewer: DataViewerPane,
  lastRow: number,
): Promise<void> {
  const box = await dataViewer.viewport.boundingBox();
  if (!box) throw new Error('grid viewport has no bounding box');
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 2000);

  await expect.poll(
    () => dataViewer.viewport.evaluate(
      (el: HTMLElement) => el.scrollTop >= el.scrollHeight - el.clientHeight - 1,
    ),
    { timeout: TIMEOUTS.fileOpen },
  ).toBe(true);

  await expect(dataViewer.frame.locator(`#gridBody tr[data-row="${lastRow}"]`))
    .toBeAttached({ timeout: TIMEOUTS.fileOpen });
}

// Waits until the frame is wider than the viewport. Both #18620 tests need it
// as a precondition: with no horizontal overflow there is no bar to clear and
// no tail to reserve, so a host wide enough to fit the fixture would otherwise
// fail on the tail rather than on the unmet premise. The bar's presence is not
// a substitute -- attachCustomScrollbar leaves the element in the DOM and only
// sets display:none when the axis doesn't overflow.
async function expectHorizontalOverflow(dataViewer: DataViewerPane): Promise<void> {
  await expect.poll(
    () => dataViewer.viewport.evaluate(
      (el: HTMLElement) => el.scrollWidth - el.clientWidth,
    ),
    { message: 'frame should overflow the viewport horizontally' },
  ).toBeGreaterThan(1);
}

// Geometry of the last rendered data row, measured against the viewport's
// client box: clientBottom drops the native scrollbar gutter that the border
// box's bottom includes, so the two scrollbar modes are directly comparable.
async function lastRenderedRowRect(dataViewer: DataViewerPane): Promise<{
  row: string | null;
  bottom: number;
  clientBottom: number;
}> {
  return dataViewer.viewport.evaluate((el: HTMLElement) => {
    const rows = el.ownerDocument.querySelectorAll('#gridBody tr:not(.spacer-row)');
    const last = rows[rows.length - 1] as HTMLElement | undefined;
    if (!last) throw new Error('no data rows rendered');
    return {
      row: last.getAttribute('data-row'),
      bottom: last.getBoundingClientRect().bottom,
      clientBottom: el.getBoundingClientRect().bottom
        - (el.offsetHeight - el.clientHeight),
    };
  });
}

// Scroll-range geometry of the frozen (pinned) pane against the viewport's.
// A native horizontal scrollbar takes layout space out of the viewport's
// clientHeight only; `gutter` is that measured height and `inset` the bottom
// padding the grid gives the frozen pane to match it (syncPinnedPaneGutter),
// so the two panes share one scroll range.
async function pinnedPaneRange(dataViewer: DataViewerPane): Promise<{
  gutter: number;
  inset: number;
  viewportTop: number;
  viewportMax: number;
  pinnedTop: number;
  pinnedMax: number;
}> {
  return dataViewer.viewport.evaluate((el: HTMLElement) => {
    const pinned = el.ownerDocument.getElementById('pinnedPane') as HTMLElement;
    return {
      gutter: el.offsetHeight - el.clientHeight,
      inset: parseFloat(pinned.style.paddingBottom) || 0,
      viewportTop: el.scrollTop,
      viewportMax: el.scrollHeight - el.clientHeight,
      pinnedTop: pinned.scrollTop,
      pinnedMax: pinned.scrollHeight - pinned.clientHeight,
    };
  });
}

// The position must SETTLE: further wheeling at the bottom must not move it
// back up. This is the "bounces" half of #18620, and the one assertion that
// has to wait out an absence of movement rather than a condition. The 1px
// tolerance is for fractional scroll offsets under display scaling; a bounce
// moves the view by a row or more, or by the native bar's gutter.
async function expectBottomToSettle(page: Page, dataViewer: DataViewerPane): Promise<void> {
  const readTop = () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop);
  const settled = await readTop();
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(500);
  expect(Math.abs((await readTop()) - settled)).toBeLessThanOrEqual(1);
}

// Makes the browser lay out after every change the virtualizers make to their
// row and sidebar-entry containers, and to the spacers around them. Layout
// normally runs once a render has finished, so the states a render passes
// through on the way are never measured; #18988 is what the grid does when one
// of them is. Wrapping the DOM calls and the style write the virtualizers use,
// and reading scrollHeight after each, reproduces that on demand. The hooks go
// on the frame's own prototypes, so they last as long as the viewer does and
// need no teardown.
async function layoutAfterEveryGridMutation(dataViewer: DataViewerPane): Promise<void> {
  await dataViewer.viewport.evaluate((el: HTMLElement) => {
    const doc = el.ownerDocument;
    const scrollers = [el, doc.getElementById('pinnedPane'), doc.getElementById('sidebarContent')]
      .filter((scroller): scroller is HTMLElement => scroller !== null);

    const forced = { afterMutation: 0, afterResize: 0 };
    (window as unknown as { forcedLayouts: typeof forced }).forcedLayouts = forced;
    const layout = (after: keyof typeof forced) => {
      forced[after]++;
      for (const scroller of scrollers) void scroller.scrollHeight;
    };

    // The grid's two <tbody>s, and the sidebar's entry container (the one
    // child of #sidebarContent that is not a spacer; it has no id of its own).
    const isContainer = (node: Node) =>
      node.nodeName === 'TBODY' || node.parentElement?.id === 'sidebarContent';
    const isRow = (node: Node) => node.nodeName === 'TR';

    const wrap = (proto: object, name: string, affects: (node: Node) => boolean) => {
      const methods = proto as Record<string, (...args: unknown[]) => unknown>;
      const original = methods[name];
      methods[name] = function (this: Node, ...args: unknown[]) {
        const result = original.apply(this, args);
        if (affects(this)) layout('afterMutation');
        return result;
      };
    };
    wrap(Element.prototype, 'remove', isRow);
    wrap(Element.prototype, 'replaceChildren', isContainer);
    wrap(Node.prototype, 'appendChild', isContainer);
    wrap(Node.prototype, 'insertBefore', isContainer);

    const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if (!html || !html.set) throw new Error('Element.prototype.innerHTML has no setter');
    const setHtml = html.set;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      enumerable: html.enumerable,
      get: html.get,
      set(this: Element, value: string) {
        setHtml.call(this, value);
        if (isContainer(this)) layout('afterMutation');
      },
    });

    // The spacers are sized through their inline style. Chromium does not
    // expose CSS properties as accessors that could be wrapped, so a spacer's
    // `style` is handed out behind a proxy that watches for height instead.
    const isSpacer = (node: Element) =>
      node.classList.contains('sidebar-virt-spacer') ||
      (node.nodeName === 'TD' && node.parentElement?.classList.contains('spacer-row') === true);

    const style = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'style');
    if (!style || !style.get) throw new Error('HTMLElement.prototype.style has no getter');
    const getStyle = style.get;
    Object.defineProperty(HTMLElement.prototype, 'style', {
      configurable: true,
      enumerable: style.enumerable,
      set: style.set,
      get(this: HTMLElement) {
        const declaration = getStyle.call(this) as CSSStyleDeclaration;
        if (!isSpacer(this)) return declaration;
        return new Proxy(declaration, {
          get: (target, property) => {
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
          set: (target, property, value) => {
            Reflect.set(target, property, value, target);
            if (property === 'height') layout('afterResize');
            return true;
          },
        });
      },
    });
  });
}

// The hooks of layoutAfterEveryGridMutation have to have fired, after both a
// DOM change and a spacer resize, or a test passes just because the
// virtualizers moved to a call the hooks do not cover.
async function expectLayoutsForced(dataViewer: DataViewerPane): Promise<void> {
  const forced = await dataViewer.viewport.evaluate(
    () => (window as unknown as {
      forcedLayouts?: { afterMutation: number; afterResize: number };
    }).forcedLayouts,
  );
  expect(forced?.afterMutation ?? 0).toBeGreaterThan(0);
  expect(forced?.afterResize ?? 0).toBeGreaterThan(0);
}

// The grid is at maximum scroll, with `row` rendered last and clear of the
// floating horizontal scrollbar.
async function expectLastRowInView(dataViewer: DataViewerPane, row: string): Promise<void> {
  await expect.poll(
    () => dataViewer.viewport.evaluate(
      (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop,
    ),
    { message: 'grid should be at maximum scroll', timeout: TIMEOUTS.fileOpen },
  ).toBeLessThanOrEqual(1);

  const rect = await lastRenderedRowRect(dataViewer);
  const scrollbarTop = await dataViewer.horizontalScrollbar.evaluate(
    (el: HTMLElement) => el.getBoundingClientRect().top,
  );
  expect(rect.row).toBe(row);
  expect(rect.bottom).toBeLessThanOrEqual(scrollbarTop + 0.5);
}

test.describe('Data Viewer', () => {
  let consoleActions: ConsolePaneActions;
  let sourcePane: SourcePane;
  let dataViewer: DataViewerPane;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    sourcePane = new SourcePane(page);
    dataViewer = new DataViewerPane(page);
    await consoleActions.resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    // Tear down every viewer / cell-explorer tab from this test, but go
    // through resetSourcePaneState (not closeAllSourceDocs) so the Source
    // pane never reaches zero tabs. closeAllSourceDocs would fire
    // LastSourceDocClosedEvent and start a 250ms HIDE animation, which
    // races the next test's View(df) and leaves its iframe in a pane that
    // never finishes loading (#17738). resetToUntitled keeps an Untitled
    // tab alive through the close so the pane stays in its NORMAL state.
    await resetSourcePaneState(page);
    // Assert the Untitled tab is what's selected -- doubles as a wait gate
    // for the reset to land and as a canary for #17738 regressions.
    await expect(sourcePane.selectedTab).toContainText('Untitled', { timeout: 5000 });
  });

  // https://github.com/rstudio/rstudio/pull/14657
  test('viewer opens for a temporary R expression', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole('View(subset(mtcars, mpg >= 30))');
    await expect(page.locator(VIEWER_FRAME))
      .toHaveAttribute('src', /gridviewer\.html/, { timeout: TIMEOUTS.fileOpen });
  });

  test('search filter + viewerLink opens an explorer tab for the cell', async ({ rstudioPage: page }) => {
    // data.frame with a list column: the data viewer renders each list
    // entry as a clickable viewerLink that opens the cell explorer.
    await consoleActions.executeInConsole(
      '{ d <- data.frame(x = letters); d$y <- lapply(letters, as.list); row.names(d) <- LETTERS; View(d) }',
    );
    await waitForViewer(dataViewer);

    // The SearchWidget on the data-editing toolbar exposes its <input> via a
    // hidden <label> with text "Search data table". getByLabel reaches the
    // right element regardless of the obfuscated GWT class names.
    const search = page.locator('#data_editing_toolbar').getByLabel('Search data table');
    await search.click();
    await page.keyboard.type('K');

    // The filter is what reduces the list-column to a single viewerLink for
    // row "K"; without it the table still has all 26 rows.
    const viewerLink = dataViewer.frame.locator('.viewerLink');
    await expect(viewerLink).toHaveCount(1, { timeout: TIMEOUTS.fileOpen });
    await viewerLink.click();

    // The cell explorer opens as a new source tab titled `d["K", 2]`.
    await expect(sourcePane.selectedTab).toContainText('d["K", 2]', {
      timeout: TIMEOUTS.fileOpen,
    });

    // The afterEach closes both tabs via documentCloseAllNoSave; no manual
    // cleanup needed here.
  });

  // Column virtualization (#17806) destroys and recreates a column's header
  // when it scrolls out of and back into the rendered window. The per-column
  // filter must restore its applied value on the recreated header rather than
  // reset to "All".
  test('per-column filter display survives a column scrolling out and back (#17806)', async ({ rstudioPage: page }) => {
    // 300 columns so the first data column is virtualized out of the DOM on a
    // full horizontal scroll; column 1 is made character so its filter is a
    // simple text box to drive.
    await consoleActions.executeInConsole(
      '{ df <- as.data.frame(matrix(1:30000, nrow = 100, ncol = 300)); df[[1]] <- rep(letters[1:5], length.out = 100); View(df) }',
    );
    await waitForViewer(dataViewer);

    // Wait for the initial row batch to land before touching the filter. The
    // info bar's row count only appears once the first fetch returns -- which is
    // also when the post-load column auto-size runs. Opening the filter before
    // that races the auto-size's header rebuild, which would tear the editor
    // down mid-type and force the retry loop below to spin (slow + flaky).
    await expect(dataViewer.gridInfo).toContainText('100', { timeout: TIMEOUTS.fileOpen });

    // Reveal the per-column filter row (the latching "Filter" toolbar button).
    await page.locator('#data_editing_toolbar').getByText('Filter', { exact: true }).click();
    const col1Filter = dataViewer.frame.locator('th[data-col-idx="1"] .colFilter');
    await expect(col1Filter).toBeVisible({ timeout: TIMEOUTS.fileOpen });

    // Apply a text filter to column 1. The text input only exists once the
    // filter editor is open (clicking the "All" chip opens it), and the editor
    // auto-dismisses if it blurs while still empty -- so the open-and-type has
    // to land as a unit. Retry the whole thing until the value sticks. Probe
    // for the input with count() (instant) rather than inputValue(), which
    // would block on the action timeout each iteration while the editor is
    // closed. pressSequentially fires real keyup (which the filter listens
    // for); fill() alone would not trigger the search.
    const filterInput = dataViewer.frame.locator('th[data-col-idx="1"] .textFilterBox');
    const allLabel = col1Filter.getByText('All');
    await expect(async () => {
      if ((await filterInput.count()) === 0) {
        await allLabel.click();
        await filterInput.waitFor({ state: 'visible', timeout: 2000 });
      }
      await filterInput.fill('');
      await filterInput.pressSequentially('a');
      await expect(filterInput).toHaveValue('a', { timeout: 2000 });
    }).toPass({ timeout: TIMEOUTS.fileOpen });

    // Confirm the filter actually applied -- the info bar gains the
    // "filtered from" suffix once the debounced search round-trips.
    await expect(dataViewer.gridInfo)
      .toContainText('filtered from 100', { timeout: TIMEOUTS.fileOpen });

    // Scroll the column window fully right: column 1 is evicted from the DOM
    // (this also confirms column virtualization is active).
    await dataViewer.viewport.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await expect(dataViewer.frame.locator('th[data-col-idx="1"]'))
      .toHaveCount(0, { timeout: TIMEOUTS.fileOpen });

    // Scroll back: the header is recreated and must show the active filter
    // value, not "All".
    await dataViewer.viewport.evaluate((el) => { el.scrollLeft = 0; });
    await expect(col1Filter).toBeVisible({ timeout: TIMEOUTS.fileOpen });
    await expect(col1Filter).toHaveClass(/filtered/);
    // filterInput is a lazy locator, so it re-resolves to the recreated input.
    await expect(filterInput).toHaveValue('a');
  });

  test('sort headers cycle through asc, desc, and unsorted', async () => {
    await consoleActions.executeInConsole('View(mtcars)');
    await waitForViewer(dataViewer);

    const header = dataViewer.frame.locator('th[data-col-idx="1"]');

    // Initial: just "sorting" (unsorted). The DataTables baseline class.
    await expect.poll(() => colHeaderClass(dataViewer, 1))
      .toMatch(/(?:^|\s)sorting(?:\s|$)/);

    await header.click();
    await expect.poll(() => colHeaderClass(dataViewer, 1))
      .toMatch(/sorting_asc/);

    await header.click();
    await expect.poll(() => colHeaderClass(dataViewer, 1))
      .toMatch(/sorting_desc/);

    // Third click drops back to the base class -- the asc/desc modifier
    // is gone but "sorting" remains.
    await header.click();
    await expect.poll(async () => {
      const cls = await colHeaderClass(dataViewer, 1);
      return /sorting/.test(cls) && !/sorting_(asc|desc)/.test(cls);
    }).toBe(true);
  });

  // Clearing the sort while a search stays active must restore original row
  // order. The transform layer refines a cached working copy for requests
  // whose row set shrinks or stays the same, and before the #18423 follow-up
  // a sort-clear request reused the previously *sorted* copy as-is, leaving
  // the grid stuck in stale sort order.
  //
  // The frame must be a NAMED global: a temporary expression's working copy
  // is wiped on every change-detection pass, so with View(data.frame(...))
  // each request recomputes from the full frame and the reuse path (and the
  // regression) is unreachable.
  test('clearing the sort restores original row order while a search is active (#18423)', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ e2eSortClear <- data.frame(id = c(3, 1, 2, 0), tag = c("kx", "ky", "kz", "zzz")); View(e2eSortClear) }',
    );
    await waitForViewer(dataViewer);

    // The tag column is the last cell of each rendered row; its values are
    // unique, so the sequence pins the full display order.
    const tagOrder = () => dataViewer.frame
      .locator('#gridBody tr:not(.spacer-row)')
      .evaluateAll((rows) => rows.map((row) => {
        const cells = row.querySelectorAll('td');
        return cells[cells.length - 1]?.textContent ?? '';
      }));

    // Search down to the three "k" rows; the row count dropping to 3 is the
    // signal that the debounced search round-tripped.
    const search = page.locator('#data_editing_toolbar').getByLabel('Search data table');
    await search.click();
    await page.keyboard.type('k');
    await expect(dataViewer.frame.locator('#gridBody tr:not(.spacer-row)'))
      .toHaveCount(3, { timeout: TIMEOUTS.fileOpen });
    await expect.poll(tagOrder).toEqual(['kx', 'ky', 'kz']);

    // Sort ascending by id; the search stays applied.
    await dataViewer.frame.locator('th[data-col-idx="1"]').click();
    await expect.poll(tagOrder, { timeout: TIMEOUTS.fileOpen })
      .toEqual(['ky', 'kz', 'kx']);

    // Clear the sort from the info bar. The searched row set is unchanged,
    // so the backend may reuse its working copy -- but the rows must come
    // back in original frame order, not the stale sorted order.
    await dataViewer.clearSortButton.click();
    await expect.poll(tagOrder, { timeout: TIMEOUTS.fileOpen })
      .toEqual(['kx', 'ky', 'kz']);
    await expect(dataViewer.sortStatus).toBeHidden();

    // best-effort cleanup of the named global (afterEach closes the tab)
    await consoleActions.executeInConsole('rm(e2eSortClear)');
  });

  test('pin icon moves a column to the pinned prefix', async () => {
    await consoleActions.executeInConsole('View(mtcars)');
    await waitForViewer(dataViewer);

    // Initial layout: rownames column (0), then mtcars columns 1..n in order.
    expect((await colOrder(dataViewer)).slice(0, 4)).toEqual(['0', '1', '2', '3']);

    // The pin icon is opacity:0 by default, which still passes Playwright's
    // actionability visibility check (only display:none / visibility:hidden
    // / an empty box fail it), so a locator click lands.
    const pinCol3 = dataViewer.frame.locator('th[data-col-idx="3"] .pin-icon');
    await pinCol3.click();

    await expect.poll(() => colHeaderClass(dataViewer, 3))
      .toMatch(/\bpinned\b/);

    // Column 3 now sits between rownames and the rest of the unpinned columns.
    expect((await colOrder(dataViewer)).slice(0, 3)).toEqual(['0', '3', '1']);

    // Toggle the pin off; original order returns.
    await pinCol3.click();
    await expect.poll(() => colHeaderClass(dataViewer, 3))
      .not.toMatch(/\bpinned\b/);
    expect((await colOrder(dataViewer)).slice(0, 4)).toEqual(['0', '1', '2', '3']);
  });

  // The summary sidebar mirrors the grid header's pin and sort affordances:
  // its icons both reflect state changes made in the grid and drive the same
  // toggle/cycle paths themselves.
  test('sidebar pin and sort icons mirror and control column state', async () => {
    await consoleActions.executeInConsole('View(mtcars)');
    await waitForViewer(dataViewer);

    const sidebarSort = dataViewer.frame
      .locator('.sidebar-col[data-col-idx="1"] .sidebar-sort-icon');
    const sidebarPin = dataViewer.frame
      .locator('.sidebar-col[data-col-idx="3"] .sidebar-pin-icon');

    // Sort from the sidebar: the grid header and the sidebar icon both
    // step through asc, then desc.
    await sidebarSort.click();
    await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_asc/);
    await expect(sidebarSort).toHaveClass(/sorting_asc/);

    await sidebarSort.click();
    await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_desc/);
    await expect(sidebarSort).toHaveClass(/sorting_desc/);

    // The sort actually re-fetched the rows, not just flipped the arrows:
    // mtcars' maximum mpg leads the grid when descending.
    await expect(dataViewer.frame.locator('#gridBody td[data-col-pos="1"]').first())
      .toHaveText('33.9');

    // Clearing the sort from the grid header (third cycle step) syncs back
    // into the sidebar icon.
    await dataViewer.frame.locator('th[data-col-idx="1"]').click();
    await expect(sidebarSort).not.toHaveClass(/sorting_(asc|desc)/);

    // Pin from the sidebar: the column moves to the pinned prefix and the
    // sidebar icon flips to its pinned state. (The icon is opacity:0 until
    // hover, which still passes Playwright's actionability visibility
    // check -- only display:none / visibility:hidden / an empty box fail it.)
    await sidebarPin.click();
    await expect.poll(() => colHeaderClass(dataViewer, 3)).toMatch(/\bpinned\b/);
    expect((await colOrder(dataViewer)).slice(0, 3)).toEqual(['0', '3', '1']);
    await expect(sidebarPin).toHaveClass(/\bpinned\b/);
    await expect(sidebarPin).toHaveAttribute('aria-pressed', 'true');

    // Unpin from the grid header: the sidebar icon follows.
    await dataViewer.frame.locator('th[data-col-idx="3"] .pin-icon').click();
    await expect.poll(() => colHeaderClass(dataViewer, 3)).not.toMatch(/\bpinned\b/);
    await expect(sidebarPin).not.toHaveClass(/\bpinned\b/);
    await expect(sidebarPin).toHaveAttribute('aria-pressed', 'false');
  });

  // The sidebar sort icon must work for a column whose <th> is virtualized
  // out of the rendered window: handleSortClick keys off column state, not
  // the rendered header (which the pre-sidebar implementation required).
  test('sidebar sorts a column whose header is virtualized out of the grid', async () => {
    // 300 columns so a full horizontal scroll evicts column 1's header from
    // the DOM (same harness as the #17806 filter test). V1 holds descending
    // values so an ascending sort visibly reverses the row order.
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_virt_df <- as.data.frame(matrix(1:30000, nrow = 100, ncol = 300)); .rs.sidebar_virt_df[[1]] <- 100:1; View(.rs.sidebar_virt_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.gridInfo).toContainText('100', { timeout: TIMEOUTS.fileOpen });

      // Scroll the rendered column window right far enough that column 1's
      // header is evicted from the DOM, but not so far that the viewport
      // leaves the fetched window (which would slide it and re-key the
      // sidebar). Its sidebar entry remains either way.
      await dataViewer.viewport.evaluate((el) => { el.scrollLeft = 2000; });
      await expect(dataViewer.frame.locator('th[data-col-idx="1"]'))
        .toHaveCount(0, { timeout: TIMEOUTS.fileOpen });

      // Anchor the row-order assertions on whichever data column is rendered
      // last (the exact column depends on measured widths). With no pins a
      // cell's data-col-pos equals its column index k, and Vk holds
      // (k-1)*100+1 .. k*100 in natural row order.
      //
      // The column is looked up on each read: the rendered columns follow the
      // viewport's width, which the sidebar narrows as it opens, so the last
      // column of one read may not be rendered by the next.
      const row0 = dataViewer.frame.locator('#gridBody tr[data-row="0"]');
      await expect(row0).toBeVisible();
      const readAnchor = () => row0.evaluate((tr) => {
        const cells = tr.querySelectorAll('td[data-col-pos]:not([data-col-pos="0"])');
        const cell = cells[cells.length - 1];
        const k = parseInt(cell?.getAttribute('data-col-pos') ?? '0', 10);
        return {
          pastFirstColumn: k > 1,
          rowInColumn: parseInt(cell?.textContent ?? '', 10) - (k - 1) * 100,
        };
      });
      await expect.poll(readAnchor).toEqual({ pastFirstColumn: true, rowInColumn: 1 });

      // Sort ascending from the sidebar: the icon reflects the new state
      // with no <th> for the column in the document, and the rows actually
      // reorder (V1 descends, so ascending brings the last row to the top).
      const sidebarSort = dataViewer.frame
        .locator('.sidebar-col[data-col-idx="1"] .sidebar-sort-icon');
      await sidebarSort.click();
      await expect(sidebarSort).toHaveClass(/sorting_asc/);
      await expect.poll(readAnchor, { timeout: TIMEOUTS.fileOpen })
        .toEqual({ pastFirstColumn: true, rowInColumn: 100 });

      // Scroll back: the recreated header carries the sort state.
      await dataViewer.viewport.evaluate((el) => { el.scrollLeft = 0; });
      await expect(dataViewer.frame.locator('th[data-col-idx="1"]'))
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_asc/);
    } finally {
      await consoleActions.executeInConsole('rm(".rs.sidebar_virt_df", envir = .GlobalEnv)');
    }
  });

  // The sidebar footer is uniform across entries: numeric columns show the
  // actual data range on the left (the sparkline has no axis ticks), and
  // every column shows an NA percentage on the right, dimmed (class "zero")
  // when the column has no missing values.
  test('sidebar footer shows the numeric range and a uniform NA stat', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_footer_df <- data.frame(num = c(1.5, NA, 4.2, 3), chr = letters[1:4]); View(.rs.sidebar_footer_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const numEntry = dataViewer.frame.locator('.sidebar-col[data-col-idx="1"]');
      const chrEntry = dataViewer.frame.locator('.sidebar-col[data-col-idx="2"]');

      // Numeric column: finite data range on the left, 25% NA on the right.
      await expect(numEntry.locator('.sidebar-col-summary')).toHaveText('[1.5, 4.2]');
      const numNa = numEntry.locator('.sidebar-col-na');
      await expect(numNa).toHaveText('25% NA');
      await expect(numNa).not.toHaveClass(/\bzero\b/);

      // Character column: distinct-value count on the left, and the NA stat
      // is still rendered (uniform footer), dimmed via the "zero" class.
      await expect(chrEntry.locator('.sidebar-col-summary')).toHaveText('4 unique');
      const chrNa = chrEntry.locator('.sidebar-col-na');
      await expect(chrNa).toHaveText('0% NA');
      await expect(chrNa).toHaveClass(/\bzero\b/);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_footer_df", envir = .GlobalEnv)',
      );
    }
  });

  // The sidebar summaries describe the rows currently in view: applying a
  // filter or search recomputes the histograms, ranges, and NA stats over the
  // filtered subset (and a "(filtered)" tag appears), reverting when cleared.
  test('sidebar summaries reflect the filtered rows, not the whole frame', async ({ rstudioPage: page }) => {
    // alpha rows have num 1..4 (no NA); beta rows include the only NA. So a
    // search that keeps only the alpha rows shifts num's range 1..80 -> 1..4
    // and its NA 13% -> 0% -- both visible, both computed over filtered rows.
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_filt_df <- data.frame(' +
        'grp = rep(c("alpha", "beta"), each = 4), ' +
        'num = c(1, 2, 3, 4, 50, 60, NA, 80)); View(.rs.sidebar_filt_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Read the num column's sidebar summary from the LIVE data-browser
      // document via the viewport element. During a View() tab swap two
      // iframes briefly share the "Data Browser" title, and a plain
      // frameLocator can resolve to the outgoing (stale) one; going through
      // the viewport's ownerDocument pins reads to the frame actually in view.
      const readNum = () => dataViewer.viewport.evaluate((vp) => {
        const doc = vp.ownerDocument;
        const sum = doc.querySelector('.sidebar-col[data-col-idx="2"] .sidebar-col-summary');
        const na = doc.querySelector('.sidebar-col[data-col-idx="2"] .sidebar-col-na');
        return {
          summary: sum ? sum.textContent : null,
          na: na ? na.textContent : null,
          naZero: !!(na && na.classList.contains('zero')),
          filtered: !!doc.querySelector('.sidebar-toggle-filtered'),
        };
      });

      // Whole-frame summary to start: full range, NA over all 8 rows, no tag.
      await expect.poll(async () => (await readNum()).summary, { timeout: TIMEOUTS.fileOpen })
        .toBe('[1, 80]');
      await expect.poll(async () => (await readNum()).na, { timeout: TIMEOUTS.fileOpen })
        .toBe('13% NA');
      expect((await readNum()).filtered).toBe(false);

      // Search to the alpha rows. (getByLabel reaches the search input via its
      // hidden "Search data table" label, regardless of GWT class names.)
      const search = page.locator('#data_editing_toolbar').getByLabel('Search data table');
      await search.click();
      await page.keyboard.type('alpha');

      // The grid confirms the filter landed; the sidebar then describes only
      // the 4 matching rows: range 1..4, no missing values, with the tag shown.
      await expect(dataViewer.gridInfo).toContainText('filtered from', { timeout: TIMEOUTS.fileOpen });
      await expect.poll(async () => (await readNum()).summary, { timeout: TIMEOUTS.fileOpen })
        .toBe('[1, 4]');
      const filtered = await readNum();
      expect(filtered.na).toBe('0% NA');
      expect(filtered.naZero).toBe(true);
      expect(filtered.filtered).toBe(true);

      // Clearing the search reverts the summaries to the whole frame.
      for (let i = 0; i < 'alpha'.length; i++)
        await search.press('Backspace');
      await expect.poll(async () => (await readNum()).summary, { timeout: TIMEOUTS.fileOpen })
        .toBe('[1, 80]');
      const reverted = await readNum();
      expect(reverted.na).toBe('13% NA');
      expect(reverted.filtered).toBe(false);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_filt_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17806
  // With the Summary panel hidden, search/filter changes must not issue the
  // filtered-summary describe (show=cols&filtered=1): it recomputes summary
  // statistics for every column of the fetched window on the R main thread,
  // and before the fix every search keystroke paid that cost even though
  // nothing displayed the result. The refresh is deferred until the panel is
  // reopened, at which point the summaries must reflect the active filter.
  test('hidden summary panel defers filtered summaries until reopened (#17806)', async ({ rstudioPage: page }) => {
    // Same shape as the filtered-summary test above: searching "alpha" keeps
    // rows whose num range (1..4) differs visibly from the whole frame's.
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_defer_df <- data.frame(' +
        'grp = rep(c("alpha", "beta"), each = 4), ' +
        'num = c(1, 2, 3, 4, 50, 60, NA, 80)); View(.rs.sidebar_defer_df) }',
    );
    // Record ALL grid_data traffic -- request dispatches and response
    // arrivals -- in one array, in CDP delivery order. gridDataFetch sends
    // URL-encoded bodies, so "filtered=1" is a stable substring marking the
    // filtered-summary describe. Recording responses too lets the absence
    // check below be a pure ordering assertion within this single event
    // stream: the pre-fix code dispatched the describe in the same
    // synchronous tick as the search's row fetch, so its request event is
    // recorded before that row fetch's response event -- no assumption about
    // when a DOM poll happens to observe the rendered response.
    //
    // NOTE: filtered=1 is sent both by fetchFilteredSummaries (the deferred
    // refresh under test) and by the sidebar's lazy off-window batches
    // (fetchSidebarSummaries) -- the request bodies are otherwise
    // indistinguishable. This fixture has 2 columns, both inside the fetched
    // window, so no lazy batches fire and the counts below are pinned to the
    // deferred refresh.
    type GridEvent = { kind: 'request' | 'response'; body: string };
    const gridEvents: GridEvent[] = [];
    const onRequest = (req: Request) => {
      if (req.url().includes('grid_data'))
        gridEvents.push({ kind: 'request', body: req.postData() ?? '' });
    };
    const onResponse = (res: Response) => {
      if (res.url().includes('grid_data'))
        gridEvents.push({ kind: 'response', body: res.request().postData() ?? '' });
    };
    const filteredRequestCount = (upTo?: number) =>
      gridEvents.slice(0, upTo)
        .filter((e) => e.kind === 'request' && e.body.includes('filtered=1'))
        .length;
    page.on('request', onRequest);
    page.on('response', onResponse);
    try {
      await waitForViewer(dataViewer);

      // Collapse the Summary panel via the host toolbar's latching button.
      // (The in-grid #sidebarToggle collapses fine but cannot be clicked to
      // reopen: the collapsed #sidebarPanel is width:0, so the toggle has no
      // hit target -- see 'the in-grid Summary toggle still works after a
      // data refresh' for the gory details.)
      const summaryButton = page.locator('#data_editing_toolbar .rstudio_dt_sidebar_toggle');
      const panel = dataViewer.frame.locator('#sidebarPanel');
      await expect(panel).toHaveClass(/\bexpanded\b/, { timeout: TIMEOUTS.fileOpen });
      await summaryButton.click();
      await expect(panel).not.toHaveClass(/\bexpanded\b/);

      // Search down to the alpha rows; the grid itself still filters.
      const search = page.locator('#data_editing_toolbar').getByLabel('Search data table');
      await search.click();
      await page.keyboard.type('alpha');
      await expect(dataViewer.gridInfo)
        .toContainText('filtered from', { timeout: TIMEOUTS.fileOpen });

      // No filtered-summary describe was issued for the hidden panel. Wait
      // for the search's row fetch to complete in the recorded stream, then
      // assert nothing before that point was a filtered describe. If the
      // gate regressed, the describe's request event would sit at or before
      // the row fetch's response event (both were dispatched from the same
      // synchronous tick in the pre-fix code), so this fails rather than
      // false-passing on delivery timing.
      const searchFetchDone = () => gridEvents.findIndex((e) =>
        e.kind === 'response' && e.body.includes('search%5Bvalue%5D=alpha'));
      await expect.poll(searchFetchDone, { timeout: TIMEOUTS.fileOpen })
        .toBeGreaterThan(-1);
      expect(filteredRequestCount(searchFetchDone() + 1)).toBe(0);

      // Reopen the panel: the deferred refresh fires now, and the summaries
      // describe the filtered rows (num range 1..4, "(filtered)" tag shown).
      await summaryButton.click();
      await expect(panel).toHaveClass(/\bexpanded\b/);
      await expect.poll(() => filteredRequestCount(), { timeout: TIMEOUTS.fileOpen })
        .toBeGreaterThan(0);
      await expect(dataViewer.frame.locator('.sidebar-toggle-filtered'))
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.frame.locator('.sidebar-col[data-col-idx="2"] .sidebar-col-summary'))
        .toHaveText('[1, 4]', { timeout: TIMEOUTS.fileOpen });

      // Change the search to a DIFFERENT non-empty value while hidden. The
      // gate drops the retained map and the header's "(filtered)" tag
      // synchronously (the tag is created only by initSidebar, which the
      // reopen path doesn't run) -- otherwise the whole-frame stats painted
      // on reopen would sit under a tag claiming they describe the filter.
      await summaryButton.click();
      await expect(panel).not.toHaveClass(/\bexpanded\b/);
      await search.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('beta');
      const betaFetchDone = () => gridEvents.findIndex((e) =>
        e.kind === 'response' && e.body.includes('search%5Bvalue%5D=beta'));
      await expect.poll(betaFetchDone, { timeout: TIMEOUTS.fileOpen })
        .toBeGreaterThan(-1);
      await expect(dataViewer.frame.locator('.sidebar-toggle-filtered')).toHaveCount(0);

      // Reopen: the deferred refresh lands, re-tags the header, and the
      // summaries describe the new filter (beta's num values are 50..80).
      await summaryButton.click();
      await expect(panel).toHaveClass(/\bexpanded\b/);
      await expect(dataViewer.frame.locator('.sidebar-toggle-filtered'))
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.frame.locator('.sidebar-col[data-col-idx="2"] .sidebar-col-summary'))
        .toHaveText('[50, 80]', { timeout: TIMEOUTS.fileOpen });

      // Collapse again and clear the search while hidden: the hidden-panel
      // gate must drop the retained filtered map (it describes the old search
      // state), so reopening paints whole-frame stats with no "(filtered)"
      // tag -- and the cleared filter state needs no filtered describe at all.
      const requestsBeforeClear = filteredRequestCount();
      await summaryButton.click();
      await expect(panel).not.toHaveClass(/\bexpanded\b/);
      await search.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await expect(dataViewer.gridInfo)
        .not.toContainText('filtered from', { timeout: TIMEOUTS.fileOpen });
      await summaryButton.click();
      await expect(panel).toHaveClass(/\bexpanded\b/);
      await expect(dataViewer.frame.locator('.sidebar-col[data-col-idx="2"] .sidebar-col-summary'))
        .toHaveText('[1, 80]', { timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.frame.locator('.sidebar-toggle-filtered')).toHaveCount(0);
      expect(filteredRequestCount()).toBe(requestsBeforeClear);
    } finally {
      page.off('request', onRequest);
      page.off('response', onResponse);
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_defer_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17806
  // The backend keeps the sort/filter working copy across console commands,
  // discarding it only when the viewed object is untrusted or observed to
  // change. data.table's := mutates in place -- same SEXP, class, dimensions,
  // and names -- which the change detection cannot observe, so data.tables
  // keep the conservative per-prompt wipe. Rows fetched after the := must be
  // recomputed from the mutated object, not served from a stale working copy.
  test('sorted data.table view serves fresh values after := mutation (#17806)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.dt_wc <- data.table::data.table(v = 1:2000); View(.rs.dt_wc) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Sort descending (two clicks); the reversed first row is the signal
      // that the sorted re-fetch landed, i.e. the server-side working copy
      // for these sort parameters has been materialized.
      const header = dataViewer.frame.locator('th[data-col-idx="1"]');
      await header.click();
      await header.click();
      await expect(dataViewer.frame.locator('#gridBody tr[data-row="0"] td[data-col-pos="1"]'))
        .toHaveText('2000', { timeout: TIMEOUTS.fileOpen });

      // Mutate in place at the console. Nothing the change detection checks
      // (SEXP pointer, class, dims, names) is altered by this; only the
      // per-prompt working-copy wipe keeps the sorted view honest.
      await consoleActions.executeInConsole('.rs.dt_wc[, v := v + 100000L]');

      // Scroll to a block that was not fetched before the mutation: the
      // initial fetch covers rows 0-499 plus one prefetched block, so rows
      // >= 1000 are cold, and serving one resolves the same sort parameters
      // on the server -- which on the pre-carve-out code would exact-match
      // the stale working copy. Derive the probe row from the scroll offset
      // and the RENDERED row height instead of hard-coding the row-height
      // constant (which shifts with platform fonts; see #18378). Descending,
      // 0-based row i holds 2000 - i, so the mutated value is 102000 - i.
      const scrollTop = 30000;
      const rowHeight = await dataViewer.frame
        .locator('#gridBody tr[data-row="0"]')
        .evaluate((el) => (el as HTMLElement).offsetHeight);
      const probeRow = Math.floor(scrollTop / rowHeight);
      expect(probeRow).toBeGreaterThanOrEqual(1000);
      await dataViewer.viewport.evaluate(
        (el: HTMLElement, top) => { el.scrollTop = top; },
        scrollTop,
      );
      await expect(dataViewer.frame.locator(`#gridBody tr[data-row="${probeRow}"] td[data-col-pos="1"]`))
        .toHaveText(String(102000 - probeRow), { timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.dt_wc", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17806
  // The headline retention change, from the other side: a plain data.frame's
  // working copy must SURVIVE console commands that don't touch the viewed
  // object (pre-fix it was wiped every prompt, forcing the next grid request
  // to re-sort the whole frame), while a value mutation -- observable via
  // copy-on-modify, since the viewer holds a preserved reference -- must
  // still invalidate it. Retention is probed in the server's working-data
  // environment directly, keyed by this viewer's cache key: rendered grid
  // values cannot distinguish a retained copy from a wiped-and-rebuilt one,
  // so without this probe the retention path could silently regress to the
  // per-prompt wipe with the whole suite still green.
  test('sorted data.frame working copy survives unrelated console commands (#17806)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.df_wc <- data.frame(v = 1:2000); View(.rs.df_wc) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Sort descending; the reversed first row signals the sorted re-fetch
      // landed, i.e. the working copy for these sort parameters exists.
      const header = dataViewer.frame.locator('th[data-col-idx="1"]');
      await header.click();
      await header.click();
      await expect(dataViewer.frame.locator('#gridBody tr[data-row="0"] td[data-col-pos="1"]'))
        .toHaveText('2000', { timeout: TIMEOUTS.fileOpen });

      // The working copy is keyed by the viewer's cache key; read it from
      // the grid frame's own URL so the probe is pinned to this viewer (the
      // worker session may have other viewers open from earlier tests).
      const cacheKey = await dataViewer.viewport.evaluate((vp) =>
        new URLSearchParams(vp.ownerDocument.location.search).get('cache_key'));
      expect(cacheKey).toBeTruthy();

      // An unrelated command must not wipe the working copy. The probe is a
      // separate console command, so change detection has already run for
      // the unrelated command by the time the probe evaluates.
      await consoleActions.executeInConsole('invisible(NULL)');
      expect(await consoleActions.evalRLogical(
        `exists("${cacheKey}", where = .rs.WorkingDataEnv, inherits = FALSE)`,
      )).toBe(true);

      // A value mutation replaces the SEXP (copy-on-modify), so the change
      // is detected: the viewer refreshes and re-sorts from the mutated
      // frame. Assert on the rendered value rather than the working-data
      // environment -- the client's refresh immediately rebuilds the working
      // copy, so probing the environment for the wipe would race it.
      await consoleActions.executeInConsole('.rs.df_wc$v[1] <- 999999L');
      await expect(dataViewer.frame.locator('#gridBody tr[data-row="0"] td[data-col-pos="1"]'))
        .toHaveText('999999', { timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.df_wc", envir = .GlobalEnv)',
      );
    }
  });

  // A go-to-column jump scrolls the target's sidebar entry into view (the
  // inverse of clicking a sidebar entry, which scrolls the grid), without
  // moving keyboard focus off the grid.
  test('go to column scrolls the sidebar entry into view, keeping grid focus', async () => {
    // Enough columns that the sidebar list overflows -- a late column's entry
    // starts well below the fold.
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_goto_df <- as.data.frame(matrix(1:600, nrow = 10, ncol = 60)); View(.rs.sidebar_goto_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Fractional position of column `idx`'s sidebar entry center within the
      // scrolled viewport of the (live) sidebar list: < 0 above the fold, > 1
      // below it, ~0.5 centered. Read through the viewport's own document to
      // pin to the frame in view (see the filtered-summary test).
      const entryCenterRatio = (idx: number) => dataViewer.viewport.evaluate((vp, i) => {
        const doc = vp.ownerDocument;
        const content = doc.getElementById('sidebarContent');
        const entry = doc.querySelector(`.sidebar-col[data-col-idx="${i}"]`) as HTMLElement | null;
        if (!content || !entry || content.clientHeight === 0) return null;
        const center = entry.offsetTop + entry.offsetHeight / 2;
        return (center - content.scrollTop) / content.clientHeight;
      }, idx);

      // Column 40 (mid-list) starts below the fold. The sidebar is virtualized,
      // so a below-fold entry isn't built at all -- its absence is how we know
      // it's off-screen (entryCenterRatio returns null when the entry is absent).
      await expect(dataViewer.frame.locator('.sidebar-col[data-col-idx="40"]'))
        .toHaveCount(0, { timeout: TIMEOUTS.fileOpen });

      // Jump to it via the go-to-column box.
      await dataViewer.goToColumn(40);

      // Its sidebar entry scrolls to roughly the center of the list (not flush
      // against the bottom edge, which "nearest" alignment would produce).
      await expect.poll(() => entryCenterRatio(40), { timeout: TIMEOUTS.fileOpen })
        .toBeLessThan(0.7);
      expect(await entryCenterRatio(40)).toBeGreaterThan(0.3);

      // ...but focus stays on the grid viewport (so arrow keys drive the
      // data), not anywhere in the sidebar.
      const focusOnGrid = await dataViewer.viewport.evaluate(
        (vp) => vp.ownerDocument.activeElement === vp);
      expect(focusOnGrid).toBe(true);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_goto_df", envir = .GlobalEnv)',
      );
    }
  });

  // Regression: the virtualized sidebar replaces all visible entries on every
  // scroll-driven render. With browser scroll anchoring enabled, that wholesale
  // content shift made the browser re-adjust scrollTop, which re-fired the
  // scroll handler -- a self-sustaining "runaway scroll" that kept paging
  // through columns after the user stopped. #sidebarContent now sets
  // overflow-anchor:none. Only real wheel events reproduce it (a programmatic
  // scrollTop set does not), so drive the wheel and assert the scroll settles.
  test('summary sidebar scroll settles instead of running away', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_scroll_df <- as.data.frame(matrix(1:6000, nrow = 10, ncol = 600)); View(.rs.sidebar_scroll_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      const content = dataViewer.frame.locator('#sidebarContent');
      await expect(content).toBeVisible({ timeout: TIMEOUTS.fileOpen });

      // Wheel over the sidebar, then confirm it scrolled.
      const box = await content.boundingBox();
      if (!box) throw new Error('sidebar content has no bounding box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 600);
      const readTop = () => content.evaluate((el) => el.scrollTop);
      await expect.poll(readTop, { timeout: TIMEOUTS.fileOpen }).toBeGreaterThan(0);

      // It must SETTLE: two reads a few hundred ms apart are identical. With the
      // anchoring loop, scrollTop kept changing on its own and these differ.
      await page.waitForTimeout(500);
      const t1 = await readTop();
      await page.waitForTimeout(400);
      const t2 = await readTop();
      expect(t2).toBe(t1);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_scroll_df", envir = .GlobalEnv)',
      );
    }
  });

  // The sidebar is a complete index: it lists every column of a wide frame
  // (not just the fetched window), lazy-loads an off-window column's summary
  // when it scrolls into view, and lets you pin/sort an off-window column
  // straight from its entry.
  test('sidebar lists all columns of a wide frame and acts on off-window ones', async () => {
    // 300 columns: wider than the ~200-column fetched window, so late columns
    // are off-window. Column 250 holds a known range for the summary check.
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_all_df <- as.data.frame(matrix(1:3000, nrow = 10, ncol = 300)); View(.rs.sidebar_all_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // The header reports the frame total once the complete index loads.
      await expect(dataViewer.frame.locator('#sidebarToggle .sidebar-toggle-label'))
        .toHaveText('300 columns', { timeout: TIMEOUTS.fileOpen });

      // The sidebar is virtualized, so a far-off column's entry isn't built
      // until it scrolls into the window. Scroll the list to column 250 (entry
      // height from the CSS var; the rowname is excluded so abs N sits at index
      // N-1), after which its entry exists.
      const scrollSidebarToCol = (abs: number) => dataViewer.viewport.evaluate((vp, a) => {
        const doc = vp.ownerDocument!;
        const content = doc.getElementById('sidebarContent');
        if (!content) return;
        const h = parseInt(
          getComputedStyle(doc.documentElement).getPropertyValue('--sidebar-entry-height'),
          10) || 78;
        content.scrollTop = (a - 1) * h;
      }, abs);
      await scrollSidebarToCol(250);
      const entry250 = dataViewer.frame.locator('.sidebar-col[data-col-idx="250"]');
      await expect(entry250).toHaveCount(1, { timeout: TIMEOUTS.fileOpen });

      // Its summary lazy-loads once the entry is built. matrix(1:3000) is
      // column-major with 10 rows, so column 250 holds 2491..2500.
      await expect(entry250.locator('.sidebar-col-summary'))
        .toHaveText('[2,491, 2,500]', { timeout: TIMEOUTS.fileOpen });

      // Sort descending from the off-window entry (two clicks). Sorting alone
      // doesn't scroll the column into view, so confirm via the entry's icon,
      // then jump to the column and confirm the grid actually reordered: 2500
      // (its max) lands in the first row.
      const sortIcon = entry250.locator('.sidebar-sort-icon');
      await sortIcon.click();
      await sortIcon.click();
      await expect(sortIcon).toHaveClass(/sorting_desc/, { timeout: TIMEOUTS.fileOpen });

      await dataViewer.goToColumn(250);
      await expect(dataViewer.columnHeader(250)).toBeVisible({ timeout: 15000 });
      const headerPos = await dataViewer.columnHeader(250).getAttribute('data-col-idx');
      await expect(
        dataViewer.frame.locator(`#gridBody tr[data-row="0"] td[data-col-pos="${headerPos}"]`),
      ).toHaveText('2500', { timeout: 15000 });

      // Pin the off-window-origin column from its (now rebuilt) entry; it
      // becomes pinned (sticky) and the entry's pin icon reflects it.
      const pinIcon = dataViewer.frame.locator('.sidebar-col[data-col-idx="250"] .sidebar-pin-icon');
      await pinIcon.click();
      await expect(pinIcon).toHaveClass(/pinned/, { timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.frame.locator('th[data-col-idx] .pin-icon.pinned'))
        .toHaveCount(1, { timeout: 15000 });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_all_df", envir = .GlobalEnv)',
      );
    }
  });

  // Low-cardinality factor / character columns get a categorical frequency
  // sparkline (one bar per distinct value, capped server-side at 24 bars);
  // above the cutoff the sidebar falls back to a text summary with the
  // dominant value -- omitted for ID-like columns where every value is
  // distinct and "top" would be noise.
  test('sidebar shows category bars below the cutoff and a text summary above it', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_cat_df <- data.frame(' +
        'fct = factor(rep(c("aa", "bb", "cc"), each = 10)), ' +
        'rpt = c(rep("dom", 6), sprintf("v%02d", 1:24)), ' +
        'ids = sprintf("id%02d", 1:30)); ' +
        'View(.rs.sidebar_cat_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const fctEntry = dataViewer.frame.locator('.sidebar-col[data-col-idx="1"]');
      const rptEntry = dataViewer.frame.locator('.sidebar-col[data-col-idx="2"]');
      const idsEntry = dataViewer.frame.locator('.sidebar-col[data-col-idx="3"]');

      // 3 levels: frequency bars, with the level count kept in the footer.
      await expect(fctEntry.locator('.sidebar-sparkline canvas')).toBeVisible();
      await expect(fctEntry.locator('.sidebar-col-summary')).toHaveText('3 levels');

      // 25 distinct values (> 24): no sparkline; the text summary names the
      // dominant value with its share of all rows (6 of 30). The entry keeps an
      // empty reserved sparkline slot (constant height for the virtualizer), so
      // assert there is no drawn canvas in it rather than no slot at all.
      await expect(rptEntry.locator('.sidebar-sparkline canvas')).toHaveCount(0);
      await expect(rptEntry.locator('.sidebar-col-summary'))
        .toHaveText('25 unique \u00b7 top: dom (20%)');

      // All-distinct (ID-like): cardinality only, no "top".
      await expect(idsEntry.locator('.sidebar-sparkline canvas')).toHaveCount(0);
      await expect(idsEntry.locator('.sidebar-col-summary')).toHaveText('30 unique');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_cat_df", envir = .GlobalEnv)',
      );
    }
  });

  // The sidebar header's "?" opens a dialog explaining the summary entries.
  // Opening it must not collapse the panel (the icon stops propagation to
  // the header toggle, unlike the decorative close glyph), and Escape
  // dismisses it with the panel still expanded.
  test('sidebar help icon opens the explainer dialog without collapsing the panel', async () => {
    await consoleActions.executeInConsole('View(mtcars)');
    await waitForViewer(dataViewer);

    const panel = dataViewer.frame.locator('#sidebarPanel');
    await expect(panel).toHaveClass(/\bexpanded\b/, { timeout: TIMEOUTS.fileOpen });

    const dialog = dataViewer.frame.locator('.sidebar-help-dialog');
    await dataViewer.frame.locator('#sidebarToggle .sidebar-toggle-help').click();
    await expect(dialog).toBeVisible();
    await expect(panel).toHaveClass(/\bexpanded\b/);

    // The dialog took focus on open, so Escape lands on it and dismisses.
    await dialog.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(panel).toHaveClass(/\bexpanded\b/);
  });

  // https://github.com/rstudio/rstudio/issues/17835
  test('a pinned column stays pinned to its original column across column pagination', async ({ rstudioPage: page }) => {
    // 300 columns exceeds the 200-column page size, so server-side column
    // windowing (the "Cols:" navigator) is active and column 1 can be paged
    // out of view. Column 1 carries a sentinel value so we can confirm its
    // data -- not just its header -- follows the pin into a window that does
    // not otherwise include column 1.
    await consoleActions.executeInConsole(
      '{ .rs.pin_paginate_df <- as.data.frame(matrix(1:30000, nrow = 100, ncol = 300)); .rs.pin_paginate_df[[1]] <- rep("PINSENTINEL", 100); View(.rs.pin_paginate_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Pin column 1 (V1), which is in the initial window.
      await dataViewer.frame.locator('th[data-col-idx="1"] .pin-icon').click();
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/\bpinned\b/);

      // Page to a window that starts well past column 1 (offset 100 -> columns
      // 101..300). This is the exact action from the bug report: with the bug,
      // the pinned slot started showing column 101 instead of column 1.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as
          { setOffsetAndMaxColumns?: (offset: number, max: number) => void } | undefined;
        if (!w?.setOffsetAndMaxColumns)
          throw new Error('setOffsetAndMaxColumns() not available on data viewer iframe');
        w.setOffsetAndMaxColumns(100, 200);
      }, VIEWER_FRAME);

      // The new window loaded: a header for column 101 (outside the old window)
      // is now present.
      await expect(dataViewer.frame.locator('th[title^="column 101:"]'))
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });

      // The pinned slot still tracks the ORIGINAL column 1: it is still pinned,
      // its header reports absolute column 1 (not the window's first column),
      // and a pinned body cell still shows column 1's sentinel value -- so the
      // column's data was fetched even though it lies outside the visible
      // window.
      const pinnedHeader = dataViewer.frame.locator('th[data-col-idx="1"]');
      await expect(pinnedHeader).toHaveClass(/\bpinned\b/);
      await expect(pinnedHeader).toHaveAttribute('title', /^column 1:/);
      // Pinned body cells render in the frozen pane's own table (#pinnedBody),
      // not the scrollable #gridBody, since #17977 split the panes.
      await expect(dataViewer.frame.locator('#pinnedBody td.pinned', { hasText: 'PINSENTINEL' }).first())
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole('rm(".rs.pin_paginate_df", envir = .GlobalEnv)');
    }
  });

  test('per-object state survives a refresh', async ({ rstudioPage: page }) => {
    // Use a uniquely-named object so localStorage for this viewer can't be
    // contaminated by a previous test that happened to View(mtcars).
    await consoleActions.executeInConsole(
      '{ .rs.persist_test_df <- mtcars; View(.rs.persist_test_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Sort col 1 descending (asc -> desc takes two clicks).
      const col1 = dataViewer.frame.locator('th[data-col-idx="1"]');
      await col1.click();
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_asc/);
      await col1.click();
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_desc/);

      // Pin col 3.
      await dataViewer.frame.locator('th[data-col-idx="3"] .pin-icon').click();
      await expect.poll(() => colHeaderClass(dataViewer, 3)).toMatch(/\bpinned\b/);

      // Trigger the iframe-level refresh path. The bootstrap then clears
      // the DOM, re-fetches, and re-applies persisted state from
      // localStorage. Both the sort and the pin should come back.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as { refreshData?: () => void } | undefined;
        if (!w?.refreshData) throw new Error('refreshData() not available on data viewer iframe');
        w.refreshData();
      }, VIEWER_FRAME);

      await expect.poll(async () => {
        const c1 = await colHeaderClass(dataViewer, 1);
        const c3 = await colHeaderClass(dataViewer, 3);
        return /sorting_desc/.test(c1) && /\bpinned\b/.test(c3);
      }).toBe(true);

      // The restored state also re-applies to the rebuilt sidebar (the
      // trailing updateSidebarColumnIndicators call in initSidebar).
      await expect(dataViewer.frame
        .locator('.sidebar-col[data-col-idx="1"] .sidebar-sort-icon'))
        .toHaveClass(/sorting_desc/);
      await expect(dataViewer.frame
        .locator('.sidebar-col[data-col-idx="3"] .sidebar-pin-icon'))
        .toHaveClass(/\bpinned\b/);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.persist_test_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17830
  // Saved per-object UI state lives in localStorage (shared same-origin between
  // the host page and the data viewer iframe). Explicitly closing the viewer
  // tab must discard it, so reopening the data set starts fresh -- the clear
  // runs host-side because the iframe is already detached by the time the close
  // reaches us.
  //
  // NOTE: the complementary half of this invariant -- that MOVING the tab
  // between source columns must PRESERVE the saved state -- is deliberately not
  // covered here. The gate lives in DataEditingTarget.onDismiss, which clears
  // only on DISMISS_TYPE_CLOSE and not on DISMISS_TYPE_MOVE. A cross-column tab
  // move is a drag-and-drop layout operation with no AppCommand to drive it
  // from the automation bridge, so it can't be exercised reliably from
  // Playwright. If a future refactor drops that dismissType guard (or clears
  // unconditionally), a column move would silently wipe the user's sorts and
  // filters and this suite would stay green -- so guard the invariant at the
  // source, not just here.
  test('explicitly closing the viewer clears its saved sorts and filters (#17830)', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.close_clear_df <- mtcars; View(.rs.close_clear_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Sort col 1 ascending -- this writes per-object state to localStorage.
      const col1 = dataViewer.frame.locator('th[data-col-idx="1"]');
      await col1.click();
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/sorting_asc/);

      // The saved-state entry for this object is readable from the host page,
      // which both confirms the write landed and proves the host/iframe share
      // localStorage (the assumption the host-side clear relies on).
      const savedKey = () => page.evaluate(() =>
        Object.keys(window.localStorage).find(
          (k) => k.startsWith('rstudio.dataViewer:') && k.includes('close_clear_df')) ?? null);
      await expect.poll(savedKey, { timeout: TIMEOUTS.fileOpen }).not.toBeNull();

      // Explicitly close the data viewer tab (DISMISS_TYPE_CLOSE).
      await executeCommand(page, 'closeSourceDoc');
      await expect(sourcePane.selectedTab).toContainText('Untitled', { timeout: 5000 });

      // The saved state must be gone, so a later View() of the same object
      // would start unsorted/unfiltered.
      await expect.poll(savedKey, { timeout: TIMEOUTS.fileOpen }).toBeNull();
    } finally {
      await consoleActions.executeInConsole('rm(".rs.close_clear_df", envir = .GlobalEnv)');
    }
  });

  // https://github.com/rstudio/rstudio/issues/17830
  // A saved filter is restored on open, but it must also reveal the filter row
  // so it's visible and editable -- before the fix the rows were filtered with
  // no filter UI shown. A page/iframe reload preserves saved state (it's not a
  // close), so it exercises the restore path.
  test('restored filters reveal the filter row after a reload (#17830)', async ({ rstudioPage: page }) => {
    // A character first column gives a simple text-box filter to drive.
    await consoleActions.executeInConsole(
      '{ .rs.restore_filter_df <- data.frame(x = letters, stringsAsFactors = FALSE); View(.rs.restore_filter_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const filterToggle = page.locator('#data_editing_toolbar .rstudio_dt_filter_toggle');

      // Reveal the filter row and apply a text filter to column 1. Mirrors the
      // open-and-type retry from the #17806 test (the editor auto-dismisses if
      // it blurs while empty, so the open + type has to land as a unit).
      await page.locator('#data_editing_toolbar').getByText('Filter', { exact: true }).click();
      const col1Filter = dataViewer.frame.locator('th[data-col-idx="1"] .colFilter');
      await expect(col1Filter).toBeVisible({ timeout: TIMEOUTS.fileOpen });

      const filterInput = dataViewer.frame.locator('th[data-col-idx="1"] .textFilterBox');
      const allLabel = col1Filter.getByText('All');
      await expect(async () => {
        if ((await filterInput.count()) === 0) {
          await allLabel.click();
          await filterInput.waitFor({ state: 'visible', timeout: 2000 });
        }
        await filterInput.fill('');
        await filterInput.pressSequentially('a');
        await expect(filterInput).toHaveValue('a', { timeout: 2000 });
      }).toPass({ timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.gridInfo)
        .toContainText('filtered from', { timeout: TIMEOUTS.fileOpen });

      // Reload only the data viewer iframe: a reload preserves saved state (it's
      // not a close), so the filter must come back -- and reveal its row.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        if (!f?.contentWindow) throw new Error('data viewer iframe not accessible');
        f.contentWindow.location.reload();
      }, VIEWER_FRAME);

      await waitForViewer(dataViewer);

      // The filter row is shown automatically (no manual toolbar click) and
      // still carries the active value -- the core of the bug.
      const col1FilterAfter = dataViewer.frame.locator('th[data-col-idx="1"] .colFilter');
      await expect(col1FilterAfter).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect(col1FilterAfter).toHaveClass(/filtered/);
      await expect(dataViewer.frame.locator('th[data-col-idx="1"] .textFilterBox'))
        .toHaveValue('a');

      // The toolbar funnel reflects the restored filter state (aria-pressed is
      // set by the LatchingToolbarButton when filterStateCallback latches it).
      await expect(filterToggle)
        .toHaveAttribute('aria-pressed', 'true', { timeout: TIMEOUTS.fileOpen });

      // ...and the data is still filtered.
      await expect(dataViewer.gridInfo)
        .toContainText('filtered from', { timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole('rm(".rs.restore_filter_df", envir = .GlobalEnv)');
    }
  });

  // https://github.com/rstudio/rstudio/issues/17861
  // Adding a column refreshes the grid in place. As long as the row count is
  // unchanged the refresh should keep the user where they were scrolled,
  // instead of snapping back to the first row. (Column removal -- another
  // in-place change -- is covered by the next test.)
  test('scroll position is preserved when a column is added (#17861)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.scroll_pos_df <- as.data.frame(matrix(0L, nrow = 2000, ncol = 5)); View(.rs.scroll_pos_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Scroll well down into the grid and record where we landed (clamped to
      // the scrollable range by the browser).
      const target = await dataViewer.viewport.evaluate((el: HTMLElement) => {
        el.scrollTop = 20000;
        return el.scrollTop;
      });
      expect(target).toBeGreaterThan(0);

      // Add a column: the row count is unchanged, so this is exactly the kind
      // of in-place change whose scroll position should survive. The
      // assignment fires the structure-changed refresh through the backend.
      await consoleActions.executeInConsole('.rs.scroll_pos_df$added <- 1L');

      // The refresh must both report the new column count (5 -> 6 total) and
      // actually bring the new sixth column into view. (The latter regressed
      // when a refresh reused the previous frame's stale totalCols to clamp the
      // requested column window, dropping any column added since.)
      await expect(dataViewer.gridInfo)
        .toContainText('6 total columns', { timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.frame.locator('th[data-col-idx="6"]'))
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });

      // Position should be restored to (about) where it was, not reset to the
      // top. Allow one ROW_HEIGHT (23px) of slack for rounding. On the pre-fix
      // code this would be 0.
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
        { message: 'scroll position should be preserved across the refresh' },
      ).toBeGreaterThan(target - 23);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.scroll_pos_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17861
  // When the refresh is for genuinely new data -- signalled by a change in the
  // underlying row count -- the grid resets to the top, since the previous row
  // position no longer maps to anything meaningful.
  test('scroll position resets to the top when the row count changes (#17861)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.scroll_reset_df <- as.data.frame(matrix(0L, nrow = 2000, ncol = 5)); View(.rs.scroll_reset_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      await dataViewer.viewport.evaluate((el: HTMLElement) => { el.scrollTop = 20000; });
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
      ).toBeGreaterThan(0);

      // Halve the rows: still tall enough to scroll, but a different row count,
      // so the refresh should snap back to the top rather than restoring the
      // old position.
      await consoleActions.executeInConsole(
        '.rs.scroll_reset_df <- .rs.scroll_reset_df[1:1000, ]',
      );

      // Wait for the refresh to report the new row count.
      await expect(dataViewer.gridInfo)
        .toContainText('1,000', { timeout: TIMEOUTS.fileOpen });

      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
        { message: 'scroll position should reset to the top for new data' },
      ).toBe(0);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.scroll_reset_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17861
  // Removing a column is the other in-place change (alongside column add)
  // that leaves the row count unchanged; the scroll position should survive
  // it too. This exercises a different refresh path than the add case.
  test('scroll position is preserved when a column is removed (#17861)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.scroll_drop_df <- as.data.frame(matrix(0L, nrow = 2000, ncol = 6)); View(.rs.scroll_drop_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.gridInfo)
        .toContainText('6 total columns', { timeout: TIMEOUTS.fileOpen });

      const target = await dataViewer.viewport.evaluate((el: HTMLElement) => {
        el.scrollTop = 20000;
        return el.scrollTop;
      });
      expect(target).toBeGreaterThan(0);

      // Drop a column: row count unchanged, so the position should be kept.
      await consoleActions.executeInConsole('.rs.scroll_drop_df$V6 <- NULL');

      // The refresh should report the reduced column count (6 -> 5 total)...
      await expect(dataViewer.gridInfo)
        .toContainText('5 total columns', { timeout: TIMEOUTS.fileOpen });

      // ...and keep the user where they were, not snap to the top. Allow one
      // ROW_HEIGHT (23px) of slack for rounding.
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
        { message: 'scroll position should be preserved across a column removal' },
      ).toBeGreaterThan(target - 23);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.scroll_drop_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17861
  // "Reset View" rebuilds the grid like an in-place refresh, but deliberately
  // returns to the top and discards the captured scroll position -- even when
  // the row count is unchanged (which would otherwise trigger a restore). This
  // guards the explicit pendingScrollRestore drop in refreshAndReset().
  test('Reset View returns to the top even when the row count is unchanged (#17861)', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.reset_view_df <- as.data.frame(matrix(0L, nrow = 2000, ncol = 5)); View(.rs.reset_view_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const target = await dataViewer.viewport.evaluate((el: HTMLElement) => {
        el.scrollTop = 20000;
        return el.scrollTop;
      });
      expect(target).toBeGreaterThan(0);

      // Drive the iframe's refreshAndReset() directly -- the same method the
      // toolbar's "Reset View" option invokes.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as { refreshAndReset?: () => void } | undefined;
        if (!w?.refreshAndReset) throw new Error('refreshAndReset() not available on data viewer iframe');
        w.refreshAndReset();
      }, VIEWER_FRAME);

      // Wait for the grid to finish rebuilding (headers + a real data cell --
      // body cells carry data-col-pos; the empty colspan spacer row does not --
      // back in the DOM), by which point any erroneous restore would already
      // have run.
      await waitForViewer(dataViewer);
      await expect(dataViewer.frame.locator('#gridBody td[data-col-pos]').first())
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });

      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
        { message: 'Reset View should return to the top' },
      ).toBe(0);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.reset_view_df", envir = .GlobalEnv)',
      );
    }
  });

  // Reset View must also return to the FIRST COLUMN on a wide frame. After a
  // horizontal scroll slides the fetched column window (columnOffset > 0), Reset
  // View clears the scroll position; if it didn't also reset columnOffset, the
  // window would stay parked far right while the viewport sat at scrollLeft 0
  // over the blank left spacer span -- a blank grid until the user scrolled.
  test('Reset View returns to the first column on a wide frame', async ({ rstudioPage: page }) => {
    // 500 columns exceeds the ~200-column fetched window, so scrolling slides it.
    await consoleActions.executeInConsole(
      '{ .rs.reset_view_wide_df <- as.data.frame(matrix(1:5000, nrow = 10, ncol = 500)); View(.rs.reset_view_wide_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.columnHeader(1)).toBeVisible({ timeout: 15000 });

      // Scroll fully right so the window slides far from column 1.
      await dataViewer.viewport.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await expect(dataViewer.columnHeader(500)).toBeVisible({ timeout: 15000 });

      // Reset View (the same iframe method the toolbar option invokes).
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as { refreshAndReset?: () => void } | undefined;
        if (!w?.refreshAndReset) throw new Error('refreshAndReset() not available on data viewer iframe');
        w.refreshAndReset();
      }, VIEWER_FRAME);

      // The grid rebuilds back at column 1 with real data visible -- not a blank
      // left-spacer band. V1's first row holds 1 (matrix is column-major).
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollLeft),
      ).toBe(0);
      // Check the first visible column (it may not be column 1 if the column
      // window hasn't fully reset -- verify the grid shows data, not a blank
      // spacer).  V1's first row holds 1 (matrix is column-major).
      const leftmostVisible = await dataViewer.frame.locator(
        '#gridBody tr[data-row="0"] td[data-col-pos]:not([data-col-pos="0"])',
      ).first().getAttribute('data-col-pos');
      const cell = dataViewer.frame.locator(
        `#gridBody tr[data-row="0"] td[data-col-pos="${leftmostVisible}"]`,
      );
      await expect(cell).toHaveText(/\d/, { timeout: 15000 });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.reset_view_wide_df", envir = .GlobalEnv)',
      );
    }
  });

  // The scroll position is part of the per-object UI state persisted to
  // localStorage (alongside sorts/filters/pins), so it survives a close/reopen
  // reload the same way they do. A page/iframe reload preserves saved state
  // (it's not a close), so it exercises the restore path -- mirroring the
  // #17830 filter-restore test.
  test('scroll position is restored after a reload', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.scroll_reload_df <- as.data.frame(matrix(0L, nrow = 2000, ncol = 5)); View(.rs.scroll_reload_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Scroll well down, then fire scrollend so the settled position is
      // persisted to localStorage (onScrollEnd -> saveState). Dispatching the
      // event explicitly removes the timing flake of waiting on the browser to
      // emit scrollend for a programmatic scroll.
      const target = await dataViewer.viewport.evaluate((el: HTMLElement) => {
        el.scrollTop = 20000;
        el.dispatchEvent(new Event('scrollend'));
        return el.scrollTop;
      });
      expect(target).toBeGreaterThan(0);

      // Confirm the position landed in the shared (host/iframe) localStorage
      // entry: both a wait gate for the write and proof it was persisted.
      const savedScrollTop = () => page.evaluate(() => {
        const key = Object.keys(window.localStorage).find(
          (k) => k.startsWith('rstudio.dataViewer:') && k.includes('scroll_reload_df'));
        if (!key)
          return null;
        try {
          const state = JSON.parse(window.localStorage.getItem(key) ?? '');
          return state && state.scroll ? state.scroll.top : null;
        } catch (e) {
          return null;
        }
      });
      await expect.poll(savedScrollTop, { timeout: TIMEOUTS.fileOpen })
        .toBeGreaterThan(0);

      // Reload only the data viewer iframe: a reload preserves saved state (it's
      // not a close), so the scroll position must come back.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        if (!f?.contentWindow) throw new Error('data viewer iframe not accessible');
        f.contentWindow.location.reload();
      }, VIEWER_FRAME);

      await waitForViewer(dataViewer);
      await expect(dataViewer.frame.locator('#gridBody td[data-col-pos]').first())
        .toBeVisible({ timeout: TIMEOUTS.fileOpen });

      // Position is restored to (about) where it was, not reset to the top.
      // Allow one ROW_HEIGHT (23px) of slack for rounding.
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollTop),
        { message: 'scroll position should be restored after a reload' },
      ).toBeGreaterThan(target - 23);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.scroll_reload_df", envir = .GlobalEnv)',
      );
    }
  });

  test('HTML-special cell values render as text, not markup', async () => {
    // textContent encodes <, >, and & but leaves quotes as plain text.
    // The security property is that nothing user-supplied becomes a real
    // DOM element.
    const setup = `{ .rs.escape_test_df <- data.frame(a = c("<script>x</script>", "tom & jerry", "\\"quoted\\"", "it's"), stringsAsFactors = FALSE); View(.rs.escape_test_df) }`;
    await consoleActions.executeInConsole(setup);
    try {
      await waitForViewer(dataViewer);

      // Nothing user-supplied should have escaped into a real DOM element.
      await expect(dataViewer.frame.locator('#gridBody script')).toHaveCount(0);

      // textContent of the rendered cells matches the original strings
      // exactly, including the un-encoded quotes.
      const cellText = await dataViewer.frame.locator('#gridBody .textCell')
        .evaluateAll((tds) => (tds as HTMLElement[]).map((td) => td.textContent ?? '').join('\n'));
      expect(cellText).toContain('<script>x</script>');
      expect(cellText).toContain('tom & jerry');
      expect(cellText).toContain('"quoted"');
      expect(cellText).toContain("it's");

      // innerHTML still encodes the chars textContent encodes -- guards
      // against a regression that would set innerHTML from a raw value.
      const cellHtml = await dataViewer.frame.locator('#gridBody .textCell')
        .evaluateAll((tds) => (tds as HTMLElement[]).map((td) => td.innerHTML).join('\n'));
      expect(cellHtml).toContain('&lt;script&gt;');
      expect(cellHtml).toContain('tom &amp; jerry');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.escape_test_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/19117
  test('cell values keep runs of spaces and escape line breaks', async ({ rstudioPage: page }) => {
    // Cells use white-space: pre so a run of spaces is drawn (and copied)
    // intact. The grid draws newlines and tabs escaped, so a multi-line value
    // still occupies a single row, while its tooltip and a copy of the cell
    // keep the value itself.
    const setup = `{ .rs.ws_test_df <- data.frame(a = c("test     this", "line1\\nline2\\tend"), stringsAsFactors = FALSE); View(.rs.ws_test_df) }`;
    await consoleActions.executeInConsole(setup);
    try {
      await waitForViewer(dataViewer);

      const cells = dataViewer.frame.locator('#gridBody .textCell');
      await expect(cells).toHaveCount(2);

      // innerText reflects the rendered text (after CSS white-space
      // processing), unlike textContent, so it is what a copy would yield.
      const rendered = await cells.evaluateAll((tds) =>
        (tds as HTMLElement[]).map((td) => td.innerText));
      expect(rendered).toEqual(['test     this', 'line1\\nline2\\tend']);

      // The escaped value did not wrap onto a second line and grow its row.
      const heights = await cells.evaluateAll((tds) =>
        (tds as HTMLElement[]).map((td) => td.getBoundingClientRect().height));
      expect(heights[1]).toBe(heights[0]);

      const multiLine = cells.nth(1);
      await expect(multiLine).toHaveAttribute('title', 'line1\nline2\tend');

      // Record what the grid's own Ctrl/Cmd+C handler (copyActiveCell) writes.
      // Replacing navigator.clipboard also covers insecure contexts, where
      // it is otherwise undefined and the handler falls back to execCommand.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const win = f?.contentWindow as (Window & { __dvCopyText?: string | null }) | null;
        if (!win) throw new Error('data viewer iframe not accessible');
        win.__dvCopyText = null;
        Object.defineProperty(win.navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: (text: string) => {
              win.__dvCopyText = text;
              return Promise.resolve();
            },
          },
        });
      }, VIEWER_FRAME);

      await multiLine.click();
      await page.keyboard.press('ControlOrMeta+c');
      await expect.poll(
        () => page.evaluate((sel: string) => {
          const f = document.querySelector(sel) as HTMLIFrameElement | null;
          const win = f?.contentWindow as (Window & { __dvCopyText?: string | null }) | null;
          return win?.__dvCopyText ?? null;
        }, VIEWER_FRAME),
        { message: 'copying the active cell never wrote to the clipboard' },
      ).toBe('line1\nline2\tend');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.ws_test_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17800
  //
  // The grid intercepts Ctrl/Cmd+C while the viewport is focused to copy the
  // single active cell. Regression: it did so unconditionally, clobbering a
  // multi-cell native text selection -- so after clicking a cell the user
  // could only ever copy that one cell. The fix steps aside when a non-empty
  // selection exists and lets the browser copy it.
  //
  // The test installs a one-shot `copy` listener in the iframe that records
  // window.getSelection().toString(). When the keystroke is correctly handed
  // to the browser, that listener fires with the full selection; with the old
  // behavior the keydown was preventDefault()ed and no `copy` event fired at
  // all, so the recorded text stays null and the poll below times out.
  test('Ctrl+C copies a multi-cell text selection, not just the active cell', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.copy_test_df <- data.frame(a = c("alpha", "bravo"), b = c("charlie", "delta"), stringsAsFactors = FALSE); View(.rs.copy_test_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Click a value cell first: this sets the active cell and focuses the
      // viewport, which is the precondition for the grid's keydown handler to
      // intercept Ctrl+C in the first place (and matches the user's report of
      // "the cell that I initially clicked on").
      await dataViewer.frame.locator('#gridBody tr[data-row="0"] td.textCell').first().click();

      // Select the whole first data row natively, then arm a copy listener.
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const win = f?.contentWindow as (Window & { __dvCopyText?: string | null }) | null;
        const doc = f?.contentDocument;
        if (!win || !doc) throw new Error('data viewer iframe not accessible');
        const tr = doc.querySelector('#gridBody tr[data-row="0"]');
        if (!tr) throw new Error('first data row not rendered');
        const selection = win.getSelection();
        if (!selection) throw new Error('no Selection object');
        selection.removeAllRanges();
        const range = doc.createRange();
        range.selectNodeContents(tr);
        selection.addRange(range);
        win.__dvCopyText = null;
        doc.addEventListener(
          'copy',
          () => { win.__dvCopyText = win.getSelection()?.toString() ?? ''; },
          { once: true },
        );
      }, VIEWER_FRAME);

      // ControlOrMeta so the platform copy accelerator fires the browser's
      // native copy (Cmd+C on macOS, Ctrl+C elsewhere); the grid handler
      // accepts either modifier too.
      await page.keyboard.press('ControlOrMeta+c');

      // The native copy should have captured both cells from row 0.
      await expect.poll(
        () => page.evaluate((sel: string) => {
          const f = document.querySelector(sel) as HTMLIFrameElement | null;
          const win = f?.contentWindow as (Window & { __dvCopyText?: string | null }) | null;
          return win?.__dvCopyText ?? null;
        }, VIEWER_FRAME),
        { timeout: TIMEOUTS.fileOpen, message: 'native copy of the multi-cell selection never fired' },
      ).toContain('alpha');

      const copied = await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const win = f?.contentWindow as (Window & { __dvCopyText?: string | null }) | null;
        return win?.__dvCopyText ?? '';
      }, VIEWER_FRAME);
      expect(copied).toContain('charlie');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.copy_test_df", envir = .GlobalEnv)',
      );
    }
  });

  // Regression from the column-virtualization work (#17812): getActiveCellTd
  // located the active cell by the rsGridCell_<row>_<col> id, but buildRow
  // assigns that id only to the cell that is *already* active. So clicking (or
  // arrow-keying to) a fresh cell set activeRow/activeCol logically, but the
  // lookup couldn't find the cell to mark and .activeCell was never applied --
  // the highlight only appeared once a later render pass (a scroll) rebuilt the
  // row. Column headers were unaffected (looked up by index). Asserting on the
  // class -- not the painted outline -- mirrors the actual defect and avoids
  // depending on focus/compositing state.
  test('clicking or arrow-keying a cell applies the active-cell highlight immediately', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.active_cell_df <- data.frame(a = c("alpha", "bravo"), b = c("charlie", "delta"), stringsAsFactors = FALSE); View(.rs.active_cell_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Click a value cell in the first data row. The cell is already
      // rendered and on screen, so nothing scrolls -- the regression was that
      // the class only landed after a scroll re-rendered the row.
      const firstRowCell = dataViewer.frame.locator('#gridBody tr[data-row="0"] td.textCell').first();
      await firstRowCell.click();
      await expect(firstRowCell).toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });

      // Arrow-down moves the highlight to the next row's cell and clears it
      // from the first, confirming setActiveCell tracks the live cell on
      // keyboard navigation too (clicking focused the viewport).
      await page.keyboard.press('ArrowDown');
      const secondRowCell = dataViewer.frame.locator('#gridBody tr[data-row="1"] td.textCell').first();
      await expect(secondRowCell).toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      await expect(firstRowCell).not.toHaveClass(/\bactiveCell\b/);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.active_cell_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17958
  // https://github.com/rstudio/rstudio/issues/18378
  //
  // Three regressions from the vanilla-JS grid rewrite: (1) End/Ctrl+End
  // jumped to the last *column* (Excel semantics) instead of scrolling to the
  // bottom of the current column like the pre-rewrite viewer; (2) the
  // bottom-edge math in ensureActiveCellVisible used the raw viewport
  // clientHeight, ignoring the sticky header inside it, so the jump landed a
  // header-height short and the target row stayed hidden below the fold;
  // (3) on platforms whose UI font has an 11px line box taller than 14px
  // (Segoe UI on Windows, Noto Sans on Fedora / RHEL 10+), rendered rows grew
  // past the 23px ROW_HEIGHT the scroll math assumes -- td height is only a
  // minimum -- so the jump stopped a pixel short per rendered row, ~24px in
  // this layout. Fixed by pinning the td line-height (#18378); this test was
  // previously test.fixme'd on Windows CI because of that shortfall.
  test('End scrolls to the last row of the current column, fully visible (#17958)', async ({ rstudioPage: page }) => {
    // 500 rows forces vertical virtual scrolling; 30 columns force horizontal
    // overflow so a wrong jump-to-last-column would visibly move scrollLeft.
    await consoleActions.executeInConsole(
      '{ .rs.ctrl_end_df <- as.data.frame(matrix(seq_len(500 * 30), nrow = 500)); View(.rs.ctrl_end_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Click the first data cell: sets the active cell to (0, 1) and focuses
      // the viewport so the grid keydown handler receives the End press.
      await dataViewer.frame.locator('#gridBody tr[data-row="0"] td.numberCell').first().click();
      await expect(dataViewer.frame.locator('#rsGridCell_0_1')).toHaveClass(/\bactiveCell\b/);

      await page.keyboard.press('ControlOrMeta+End');

      // The active cell lands on the last row of the *same* column -- not the
      // bottom-right corner -- and the viewport does not scroll horizontally.
      const lastCell = dataViewer.frame.locator('#rsGridCell_499_1');
      await expect(lastCell).toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      expect(await dataViewer.viewport.evaluate((el) => el.scrollLeft)).toBe(0);

      // The last row must be *fully* visible; before the fix the scroll
      // stopped a header-height short, leaving it below the bottom edge.
      const viewportBox = await dataViewer.viewport.boundingBox();
      const cellBox = await lastCell.boundingBox();
      expect(viewportBox).not.toBeNull();
      expect(cellBox).not.toBeNull();
      expect(cellBox!.y + cellBox!.height)
        .toBeLessThanOrEqual(viewportBox!.y + viewportBox!.height + 0.5);

      // The info bar's "Showing X to Y" range shares visibleBodyHeight with
      // the scroll math; at max scroll it must count the last row in view.
      await expect(dataViewer.gridInfo)
        .toContainText('to 500 of 500', { timeout: TIMEOUTS.fileOpen });

      // Home returns to the top of the same column.
      await page.keyboard.press('Home');
      await expect(dataViewer.frame.locator('#rsGridCell_0_1'))
        .toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      await expect.poll(() => dataViewer.viewport.evaluate((el) => el.scrollTop)).toBe(0);

      // Plain End (no modifier) behaves identically -- it was the keystroke
      // in the original report.
      await page.keyboard.press('End');
      await expect(lastCell).toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      expect(await dataViewer.viewport.evaluate((el) => el.scrollLeft)).toBe(0);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.ctrl_end_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18620
  //
  // The custom horizontal scrollbar floats over the bottom 11px of the panes
  // instead of taking layout space, and the grid had no vertical overscroll
  // past the last row -- so at maximum scroll the last row sat half covered by
  // the bar with nowhere left to scroll. visibleBodyHeight already discounted
  // those 11px (that is how ensureActiveCellVisible clears the bar for every
  // other row), which is exactly why the last row could never reach the same
  // place. renderVisibleRows now adds a matching overscroll tail to the bottom
  // spacer, the way the summary sidebar and the rightmost column already do.
  test('the last row clears the horizontal scrollbar at maximum scroll (#18620)', async ({ rstudioPage: page }) => {
    // 500 rows to force vertical virtual scrolling, 30 columns so the grid also
    // overflows horizontally and the floating horizontal scrollbar exists.
    await consoleActions.executeInConsole(
      '{ .rs.bottom_edge_df <- as.data.frame(matrix(seq_len(500 * 30), nrow = 500)); View(.rs.bottom_edge_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Preconditions: both axes actually overflow, and the custom overlay
      // scrollbar is in use (the default), since that is the bar whose height
      // the tail is sized against.
      await expectHorizontalOverflow(dataViewer);
      await expect(dataViewer.horizontalScrollbar).toBeAttached();

      await scrollGridToBottom(page, dataViewer, 499);
      await expectBottomToSettle(page, dataViewer);

      // The last row is rendered and its bottom edge sits exactly a bar's height
      // above the bottom of the viewport, which is where the bar floats. Before
      // the fix it was flush with the viewport, i.e. 11px below the bar's top.
      // Asserted two-sided so an oversized tail fails too, and against the
      // viewport's own client box rather than the bar's rect: the bar is hosted
      // on #gridPanes, so tying the assertion to its top would also encode that
      // the two share a bottom edge. The bar is then checked one-sided, which
      // is the property the report is about.
      const rect = await lastRenderedRowRect(dataViewer);
      const scrollbarTop = await dataViewer.horizontalScrollbar.evaluate(
        (el: HTMLElement) => el.getBoundingClientRect().top,
      );
      expect(rect.row).toBe('499');
      expect(Math.abs(rect.bottom - (rect.clientBottom - CUSTOM_H_SCROLLBAR_HEIGHT)))
        .toBeLessThanOrEqual(1);
      expect(rect.bottom).toBeLessThanOrEqual(scrollbarTop + 0.5);

      // The info bar counts the last row as visible, as it did before.
      await expect(dataViewer.gridInfo)
        .toContainText('to 500 of 500', { timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.bottom_edge_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18620
  //
  // The native-scrollbar half of the test above. hScrollbarOverlayHeight sizes
  // the tail from the viewport's measured gutter rather than from the
  // preference, because a native horizontal bar takes layout space on Windows
  // and Linux but floats over the rows on macOS ("Show scroll bars: When
  // scrolling"). The native overlay clearance is an independent minimum based
  // on the expanded platform scroller, not on the custom bar's height. The mode
  // is flipped on the open grid, which is the path that has to re-render the
  // window for the new tail to land.
  test('the last row clears a native horizontal scrollbar too (#18620)', async ({ rstudioPage: page }) => {
    // More columns than the fetched window guarantees an unfetched right span,
    // whose final layout-column width is the stable DEFAULT_COL_WIDTH estimate.
    // It also leaves enough off-screen fetched headers to exercise the rendered
    // column-window resync when native scrollbars change the viewport client box.
    await consoleActions.executeInConsole(
      '{ .rs.native_edge_df <- as.data.frame(matrix(seq_len(500 * 300), nrow = 500)); View(.rs.native_edge_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.horizontalScrollbar).toBeAttached();

      // Headers arrive before the first server-side row block. Wait for that
      // block so filteredRows, the virtualized tail and the data-refined column
      // widths have all landed before capturing geometry on either side of the
      // preference switch.
      await expect(dataViewer.frame.locator('#gridBody tr[data-row="0"]'))
        .toBeAttached({ timeout: TIMEOUTS.fileOpen });

      await expectHorizontalOverflow(dataViewer);

      // Put a right-buffered header's left edge one pixel inside the custom
      // mode's viewport. When a native vertical gutter narrows clientWidth,
      // that column falls outside the visible range and syncColumnWindow must
      // rebuild the buffered header window to end one column earlier.
      await dataViewer.viewport.evaluate((el: HTMLElement) => {
        const headers = Array.from(
          el.ownerDocument.querySelectorAll('#data_cols th[data-col-idx]'),
        ) as HTMLElement[];
        const target = headers[headers.length - 2];
        if (!target) throw new Error('not enough rendered headers to place an edge column');
        el.scrollLeft = Math.max(0, target.offsetLeft - el.clientWidth + 1);
      });
      await expect.poll(
        () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollLeft),
      ).toBeGreaterThan(0);
      await dataViewer.viewport.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));

      const measure = (el: HTMLElement) => {
        const table = el.ownerDocument.getElementById('rsGridData') as HTMLElement;
        return {
          scrollHeight: el.scrollHeight,
          clientWidth: el.clientWidth,
          // Horizontal overscroll padding past the rightmost column, sized from
          // clientWidth (applyPinnedColumns).
          paddingRight: parseFloat(table.style.paddingRight) || 0,
          renderedColumns: Array.from(
            el.ownerDocument.querySelectorAll('#data_cols th[data-col-idx]'),
            (th) => th.getAttribute('data-col-idx'),
          ),
          // #gridViewport carries no border, so offsetHeight - clientHeight is
          // exactly the layout space the native bar claimed; zero means the
          // platform draws it as an overlay.
          gutter: el.offsetHeight - el.clientHeight,
          overflow: el.scrollWidth - el.clientWidth,
        };
      };
      const overlay = await dataViewer.viewport.evaluate(measure);
      expect(overlay.renderedColumns.length).toBeGreaterThan(3);

      // The host pushes the preference into the iframe as a setOption, which
      // destroys the overlay bars and hands scrolling back to the browser.
      await setPref(page, 'data_viewer_use_overlay_scrollbars', false);
      await expect(dataViewer.horizontalScrollbar).toHaveCount(0);

      // The switch also insets the frozen pane by the native bar's gutter, so
      // the two panes share one vertical scroll range (0 = 0 where the
      // platform floats native bars). Read from the same refresh as the
      // geometry below, before any scroll input.
      const panes = await pinnedPaneRange(dataViewer);
      expect(panes.inset).toBe(panes.gutter);
      expect(Math.abs(panes.pinnedMax - panes.viewportMax)).toBeLessThanOrEqual(1);

      // Read before any scroll input: a scroll re-renders and would repair a
      // stale tail by itself, so this is the assertion that pins the resize to
      // the switch. The scroll range loses the tail where the native bar takes
      // layout space and keeps it where the platform draws an overlay.
      const native = await dataViewer.viewport.evaluate(measure);
      expect(native.overflow).toBeGreaterThan(1);
      const expectedTail = native.gutter > 0
        ? 0 : NATIVE_OVERLAY_SCROLLBAR_MIN_CLEARANCE;
      expect(native.scrollHeight - overlay.scrollHeight)
        .toBe(expectedTail - CUSTOM_H_SCROLLBAR_HEIGHT);

      // The unfetched right span makes the final layout column's width the
      // DEFAULT_COL_WIDTH estimate. This direct post-switch invariant covers
      // the explicit applyPinnedColumns refresh without comparing padding from
      // two different rendered windows.
      expect(native.paddingRight).toBeCloseTo(
        Math.max(0, native.clientWidth - DEFAULT_COL_WIDTH),
        1,
      );

      // A layout-taking native vertical bar narrows the viewport. The edge
      // placement above makes exactly one fewer column visible, so the buffered
      // window must lose its final header. Overlay-native platforms keep the
      // same client width and therefore the same rendered window.
      if (native.clientWidth < overlay.clientWidth - 1) {
        expect(native.renderedColumns).toEqual(overlay.renderedColumns.slice(0, -1));
      } else {
        expect(native.renderedColumns).toEqual(overlay.renderedColumns);
      }

      // The info bar's range is derived from the same client box, so it is
      // refreshed at the switch too. Computed rather than hardcoded: the two
      // modes differ by the native gutter minus the tail, a few px that may or
      // may not cross a row boundary on any given host, and the grid does not
      // always open at the top -- it restores a saved scroll offset for a frame
      // of the same name and row count, so a retry can reopen it at the bottom.
      const range = await dataViewer.viewport.evaluate(
        (el: HTMLElement, { tail, rowHeight }: { tail: number; rowHeight: number }) => {
          const headerRow = el.ownerDocument.getElementById('data_cols');
          const headerH = headerRow?.parentElement?.offsetHeight ?? 0;
          const bodyHeight = Math.max(0, el.clientHeight - headerH - tail);
          const first = Math.max(
            1,
            Math.min(Math.ceil((el.scrollTop + rowHeight / 2) / rowHeight), 500),
          );
          const last = Math.round((el.scrollTop + bodyHeight) / rowHeight);
          return { first, last: Math.max(first, Math.min(last, 500)) };
        },
        { tail: expectedTail, rowHeight: ROW_HEIGHT },
      );
      await expect(dataViewer.gridInfo)
        .toContainText(`Showing ${range.first} to ${range.last} of 500`);

      await scrollGridToBottom(page, dataViewer, 499);

      // With one shared range, maximum scroll puts both panes at the same
      // offset, so the row labels line up with their rows. Before the fix the
      // frozen pane's range ended a gutter short: it clamped early, a row out
      // of step with the grid, and under display scaling that early clamp made
      // onPinnedScroll yank the viewport back under the bar on every wheel
      // tick -- the bounce the report describes.
      const atBottom = await pinnedPaneRange(dataViewer);
      expect(Math.abs(atBottom.pinnedTop - atBottom.viewportTop)).toBeLessThanOrEqual(1);
      await expectBottomToSettle(page, dataViewer);

      // A bar that sits in layout is already outside clientHeight, so the last
      // row ends flush with the client box; an overlay bar needs the same tail
      // the custom one gets. The 1px tolerance is for fractional scroll offsets
      // under display scaling.
      const rect = await lastRenderedRowRect(dataViewer);
      expect(rect.row).toBe('499');
      expect(Math.abs(rect.bottom - (rect.clientBottom - expectedTail)))
        .toBeLessThanOrEqual(1);

      await expect(dataViewer.gridInfo)
        .toContainText('to 500 of 500', { timeout: TIMEOUTS.fileOpen });

      // Switching back restores the tail. This also validates the baseline the
      // delta above was measured against: had the pre-flip render committed no
      // tail, the scroll range would not come back to the same number here.
      await setPref(page, 'data_viewer_use_overlay_scrollbars', true);
      await expect(dataViewer.horizontalScrollbar).toBeAttached();
      await expect(dataViewer.horizontalScrollbar).toHaveClass(/\bvisible\b/);
      await expect
        .poll(
          () => dataViewer.viewport.evaluate((el: HTMLElement) => el.scrollHeight),
          { message: 'overlay mode should restore the overscroll tail' },
        )
        .toBe(overlay.scrollHeight);
      // The frozen pane's inset goes with the native gutter.
      await expect
        .poll(
          () => pinnedPaneRange(dataViewer).then((r) => r.inset),
          { message: 'overlay mode should drop the frozen pane inset' },
        )
        .toBe(0);
    } finally {
      await clearPref(page, 'data_viewer_use_overlay_scrollbars');
      await consoleActions.executeInConsole(
        'rm(".rs.native_edge_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18988
  //
  // The grid and its frozen row-number pane each mirror the other's scrollTop,
  // so each one's write comes back as a scroll event on the pane written to.
  // Chrome 154 delivers that event a frame after the write; while a scroll is
  // in progress the scrolled pane has moved on by then, and the handlers took
  // the echo for a scroll back to the previous frame's position and mirrored
  // it -- pulling the pane back on every frame, so a wheel gesture covered
  // about half its distance and could not reach the last row. The browsers
  // this suite runs on still deliver the echo within the frame, so it is
  // replayed here by hand: move the pane on, then dispatch the scroll event on
  // the other pane while it is still where the last mirror left it.
  test('a late scroll echo does not pull the scrolled pane back (#18988)', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.echo_df <- as.data.frame(matrix(seq_len(500 * 6), nrow = 500)); View(.rs.echo_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      const pinnedPane = dataViewer.frame.locator('#pinnedPane');
      const tops = () => dataViewer.viewport.evaluate((el: HTMLElement) => ({
        viewport: el.scrollTop,
        pinned: (el.ownerDocument.getElementById('pinnedPane') as HTMLElement).scrollTop,
      }));

      // Scrolling the grid: the frozen pane follows, then its echo arrives late.
      await dataViewer.viewport.evaluate((el: HTMLElement) => { el.scrollTop = 1000; });
      await expect.poll(tops).toEqual({ viewport: 1000, pinned: 1000 });
      const afterGridEcho = await dataViewer.viewport.evaluate((el: HTMLElement) => {
        const pinned = el.ownerDocument.getElementById('pinnedPane') as HTMLElement;
        el.scrollTop = 1200;
        pinned.dispatchEvent(new Event('scroll'));
        return el.scrollTop;
      });
      expect(afterGridEcho).toBe(1200);
      await expect.poll(tops).toEqual({ viewport: 1200, pinned: 1200 });

      // Scrolling the frozen pane, as the wheel does over the row numbers: the
      // grid follows, then its echo arrives late.
      await pinnedPane.evaluate((el: HTMLElement) => { el.scrollTop = 2000; });
      await expect.poll(tops).toEqual({ viewport: 2000, pinned: 2000 });
      const afterPinnedEcho = await pinnedPane.evaluate((el: HTMLElement) => {
        const viewport = el.ownerDocument.getElementById('gridViewport') as HTMLElement;
        el.scrollTop = 2200;
        viewport.dispatchEvent(new Event('scroll'));
        return el.scrollTop;
      });
      expect(afterPinnedEcho).toBe(2200);
      await expect.poll(tops).toEqual({ viewport: 2200, pinned: 2200 });

      // Either pane can still be scrolled back to where a mirror last left it.
      await pinnedPane.evaluate((el: HTMLElement) => { el.scrollTop = 2000; });
      await expect.poll(tops).toEqual({ viewport: 2000, pinned: 2000 });
      await dataViewer.viewport.evaluate((el: HTMLElement) => { el.scrollTop = 2200; });
      await expect.poll(tops).toEqual({ viewport: 2200, pinned: 2200 });
      await dataViewer.viewport.evaluate((el: HTMLElement) => { el.scrollTop = 2000; });
      await expect.poll(tops).toEqual({ viewport: 2000, pinned: 2000 });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.echo_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18988
  //
  // The report: the grid reaches the bottom and is pulled back, and the last
  // row stays cut off however it is scrolled to. The distances are the height
  // of the rows a render recycles off the top -- four for a wheel notch, one
  // for an arrow key -- which is what the browser does when it lays out after
  // those rows are removed but before the top spacer has grown to cover them:
  // the content is that much short, and scrollTop is clamped to it. The grid
  // forces no layout at that point itself, so each render path is exercised
  // here with one forced after every step, and has to be safe regardless.
  test('a layout pass in the middle of a render leaves the grid at the bottom (#18988)', async ({ rstudioPage: page }) => {
    // 500 rows to force vertical virtual scrolling. The frame is one fetch
    // block, so every row is cached and wheeling takes the incremental path.
    await consoleActions.executeInConsole(
      '{ .rs.recycle_df <- as.data.frame(matrix(seq_len(500 * 6), nrow = 500)); View(.rs.recycle_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expectHorizontalOverflow(dataViewer);
      await layoutAfterEveryGridMutation(dataViewer);

      // Incremental recycling, driven by the wheel.
      await scrollGridToBottom(page, dataViewer, 499);
      await expectBottomToSettle(page, dataViewer);
      await expectLastRowInView(dataViewer, '499');
      await expectLayoutsForced(dataViewer);

      // Full rebuild, which a resize triggers. The rebuilt rows are new
      // elements, so a mark left on the current ones is gone once it has run.
      await dataViewer.viewport.evaluate((el: HTMLElement) => {
        for (const row of el.ownerDocument.querySelectorAll('#gridBody tr'))
          row.setAttribute('data-before-rebuild', '');
        window.dispatchEvent(new Event('resize'));
      });
      await expect(dataViewer.frame.locator('#gridBody tr[data-before-rebuild]'))
        .toHaveCount(0, { timeout: TIMEOUTS.fileOpen });
      await expectBottomToSettle(page, dataViewer);
      await expectLastRowInView(dataViewer, '499');

      // Incremental recycling a row at a time, driven by the keyboard: away
      // from the bottom and back down onto the last row.
      await dataViewer.frame.locator('#gridBody tr[data-row="495"] td.numberCell').first().click();
      await expect(dataViewer.frame.locator('#rsGridCell_495_1')).toHaveClass(/\bactiveCell\b/);
      for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowUp');
      await expect(dataViewer.frame.locator('#rsGridCell_435_1'))
        .toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      for (let i = 0; i < 64; i++) await page.keyboard.press('ArrowDown');
      await expect(dataViewer.frame.locator('#rsGridCell_499_1'))
        .toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      await expectLastRowInView(dataViewer, '499');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.recycle_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18988
  //
  // The summary sidebar is virtualized the same way and had the same gap: its
  // entry container was emptied before the new window's entries went in.
  test('a layout pass in the middle of a render leaves the summary sidebar at the bottom (#18988)', async ({ rstudioPage: page }) => {
    // 600 columns make 600 sidebar entries, far more than fit the panel.
    await consoleActions.executeInConsole(
      '{ .rs.recycle_wide_df <- as.data.frame(matrix(1:6000, nrow = 10, ncol = 600)); View(.rs.recycle_wide_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      const content = dataViewer.frame.locator('#sidebarContent');
      await expect(content).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await layoutAfterEveryGridMutation(dataViewer);

      const box = await content.boundingBox();
      if (!box) throw new Error('sidebar content has no bounding box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

      // Keep wheeling until the panel is at maximum scroll; it takes a number
      // of gestures to cover 600 entries.
      const remaining = () => content.evaluate(
        (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop,
      );
      await expect.poll(
        async () => {
          await page.mouse.wheel(0, 4000);
          return remaining();
        },
        { message: 'sidebar should reach maximum scroll', timeout: TIMEOUTS.fileOpen },
      ).toBeLessThanOrEqual(1);
      await expectLayoutsForced(dataViewer);

      // It stays there, with the last column's entry built.
      for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 400);
      await page.waitForTimeout(500);
      expect(await remaining()).toBeLessThanOrEqual(1);
      await expect(dataViewer.frame.locator('.sidebar-col[data-col-idx="600"]'))
        .toBeAttached({ timeout: TIMEOUTS.fileOpen });
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.recycle_wide_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18988
  //
  // What was pulling the reporter's grid back. With the browser reducing
  // motion (Windows "Animation effects" off), the grid's stylesheet gave every
  // element a near-zero transition-duration to shorten its fades. That starts
  // a transition for every inline style change too, and an element whose
  // transition has just started is laid out at its old value for that frame:
  // the spacer a render grows to cover the rows it recycles did not grow until
  // the frame after the rows were gone. The content was one recycled window
  // short for a frame, both panes were clamped to it, and the last row stayed
  // out of reach however the grid was scrolled. The preference is emulated for
  // the whole page, so it reaches the grid's document.
  test('the grid reaches the bottom when the browser reduces motion (#18988)', async ({ rstudioPage: page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // 500 rows to force vertical virtual scrolling, all in one fetch block so
    // wheeling takes the incremental path (as in the mid-render layout test).
    await consoleActions.executeInConsole(
      '{ .rs.motion_df <- as.data.frame(matrix(seq_len(500 * 6), nrow = 500)); View(.rs.motion_df) }',
    );
    try {
      await waitForViewer(dataViewer);
      await expectHorizontalOverflow(dataViewer);
      // Without the preference in the grid's own document the test would pass
      // on the very stylesheet it is meant to catch.
      expect(await dataViewer.viewport.evaluate(
        (el: HTMLElement) => el.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches,
      )).toBe(true);

      // Rows recycled several at a time, driven by the wheel.
      await scrollGridToBottom(page, dataViewer, 499);
      await expectBottomToSettle(page, dataViewer);
      await expectLastRowInView(dataViewer, '499');

      // A row at a time, driven by the keyboard: away from the bottom and back
      // down onto the last row, which lands one row short if the content is a
      // row short when the last ArrowDown scrolls.
      await dataViewer.frame.locator('#gridBody tr[data-row="495"] td.numberCell').first().click();
      await expect(dataViewer.frame.locator('#rsGridCell_495_1')).toHaveClass(/\bactiveCell\b/);
      for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowUp');
      await expect(dataViewer.frame.locator('#rsGridCell_435_1'))
        .toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      for (let i = 0; i < 64; i++) await page.keyboard.press('ArrowDown');
      await expect(dataViewer.frame.locator('#rsGridCell_499_1'))
        .toHaveClass(/\bactiveCell\b/, { timeout: TIMEOUTS.fileOpen });
      await expectLastRowInView(dataViewer, '499');
    } finally {
      await page.emulateMedia({ reducedMotion: null });
      await consoleActions.executeInConsole(
        'rm(".rs.motion_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/17800
  //
  // The grid uses auto-hide overlay scrollbars that fade after ~1.2s of
  // inactivity and only reappear on a scroll event. Regression: returning to
  // the data viewer tab re-ran layout but never re-showed the bars, so the
  // horizontal scrollbar stayed hidden (and horizontal scrolls rarely happen
  // via the wheel, so it was effectively gone). The fix calls showScrollbars()
  // from the tab-activation hook.
  test('horizontal scrollbar reappears after returning to the data viewer tab', async ({ rstudioPage: page }) => {
    // 60 columns guarantees the grid overflows its viewport horizontally
    // regardless of the source pane width in CI.
    await consoleActions.executeInConsole(
      '{ .rs.wide_test_df <- as.data.frame(matrix(seq_len(300), nrow = 5, ncol = 60)); View(.rs.wide_test_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Precondition: the grid is actually horizontally scrollable.
      await expect.poll(
        () => dataViewer.viewport.evaluate(
          (el: HTMLElement) => el.scrollWidth - el.clientWidth,
        ),
        { message: 'wide data frame should overflow the viewport horizontally' },
      ).toBeGreaterThan(1);

      // Let the initial activity-based show fade out so the next assertion is
      // meaningful: the bar must be hidden before we switch back to it.
      await expect(dataViewer.horizontalScrollbar)
        .not.toHaveClass(/\bvisible\b/, { timeout: 2500 });

      // Switch away to the kept Untitled tab, then back to the viewer tab.
      // Selecting the viewer tab fires the data viewer's onActivate hook.
      const sourceTabs = page.locator("[class*='rstudio_source_panel'] .gwt-TabLayoutPanelTab");
      await sourceTabs.filter({ hasText: 'Untitled' }).first().click();
      await sourceTabs.filter({ hasText: '.rs.wide_test_df' }).first().click();

      // The bar is shown again on activation (it fades after ~1.2s, but
      // toHaveClass polls fast enough to observe the visible window).
      await expect(dataViewer.horizontalScrollbar).toHaveClass(/\bvisible\b/);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.wide_test_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18215
  //
  // While the viewer tab is hidden its iframe has no layout: the grid
  // viewport reads clientWidth/scrollLeft as 0. Grid events that land in that
  // state (e.g. the scrollend of a gesture interrupted by the tab switch)
  // used to (a) fold the zeroed scroll position into the lastScrollTop/Left
  // mirrors, losing the saved position, and (b) collapse the virtualized
  // column window to a single edge column, which the tab-activation re-render
  // then used as-is -- leaving the grid mostly spacer. Both reads are now
  // ignored while the tab has no layout, and onActivate re-derives the
  // column window from live geometry.
  test('scroll events on a hidden viewer tab do not corrupt position or column window', async ({ rstudioPage: page }) => {
    // Wide enough that the rendered column window is a strict subset of the
    // columns, so a collapsed window is observable.
    await consoleActions.executeInConsole(
      '{ .rs.hidden_evt_df <- as.data.frame(matrix(seq_len(4000), nrow = 10, ncol = 400)); View(.rs.hidden_evt_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Scroll deep into the columns and capture the settled position.
      await dataViewer.goToColumn(300);
      await expect(dataViewer.columnHeader(300)).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      const scrollLeftBefore = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(scrollLeftBefore).toBeGreaterThan(0);

      // Hide the viewer tab, then replay the tail of a scroll gesture into
      // the now-hidden grid (both handlers read zeroed geometry here).
      const sourceTabs = page.locator("[class*='rstudio_source_panel'] .gwt-TabLayoutPanelTab");
      await sourceTabs.filter({ hasText: 'Untitled' }).first().click();
      await expect(sourcePane.selectedTab).toContainText('Untitled');
      await dataViewer.viewport.evaluate((el) => {
        el.dispatchEvent(new Event('scroll'));
        el.dispatchEvent(new Event('scrollend'));
      });

      // Back to the viewer: the grid must still be at column 300, with real
      // cells rendered there (a collapsed window leaves only spacer here).
      await sourceTabs.filter({ hasText: '.rs.hidden_evt_df' }).first().click();
      await expect(dataViewer.columnHeader(300)).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect.poll(() => dataViewer.viewport.evaluate((el) => el.scrollLeft))
        .toBe(scrollLeftBefore);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.hidden_evt_df", envir = .GlobalEnv)',
      );
    }
  });

  // https://github.com/rstudio/rstudio/issues/18215
  //
  // Some activation paths (SourceColumn.onActivate) invoke the target's
  // onActivate before its tab widget is shown. With no layout the scroll
  // restore is a no-op that used to overwrite the lastScrollTop/Left mirrors
  // with the hidden viewport's zeros, so the next real activation restored
  // the top-left corner instead of the user's position. onActivate now
  // defers itself until the tab has layout.
  test('onActivate on a hidden viewer tab defers until layout exists', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.hidden_act_df <- as.data.frame(matrix(seq_len(4000), nrow = 10, ncol = 400)); View(.rs.hidden_act_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      await dataViewer.goToColumn(300);
      await expect(dataViewer.columnHeader(300)).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      const scrollLeftBefore = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(scrollLeftBefore).toBeGreaterThan(0);

      // Hide the viewer tab, then fire the activation hook by hand while the
      // iframe still has no layout (what the early-activation path does).
      const sourceTabs = page.locator("[class*='rstudio_source_panel'] .gwt-TabLayoutPanelTab");
      await sourceTabs.filter({ hasText: 'Untitled' }).first().click();
      await expect(sourcePane.selectedTab).toContainText('Untitled');
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as { onActivate?: () => void } | undefined;
        if (!w?.onActivate) throw new Error('onActivate() not available on data viewer iframe');
        w.onActivate();
      }, VIEWER_FRAME);

      // Returning to the tab must land on the saved position, not the
      // top-left corner the hidden onActivate observed.
      await sourceTabs.filter({ hasText: '.rs.hidden_act_df' }).first().click();
      await expect(dataViewer.columnHeader(300)).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect.poll(() => dataViewer.viewport.evaluate((el) => el.scrollLeft))
        .toBe(scrollLeftBefore);
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.hidden_act_df", envir = .GlobalEnv)',
      );
    }
  });

  // Adding a column flips the server-side column fingerprint, which discards
  // the saved per-object UI state (it can no longer be trusted against the new
  // column structure). The live sidebar choice must NOT be discarded with it:
  // before the fix, the structure-changed refresh re-applied the
  // data_viewer_show_summary preference default, silently re-opening a summary
  // sidebar the user had just dismissed.
  test('dismissed summary sidebar stays dismissed when a column is added', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.sidebar_keep_df <- as.data.frame(matrix(0L, nrow = 10, ncol = 5)); View(.rs.sidebar_keep_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const sidebarPanel = dataViewer.frame.locator('#sidebarPanel');
      const sidebarToggle = page.locator('#data_editing_toolbar .rstudio_dt_sidebar_toggle');

      // The summary sidebar opens by default (data_viewer_show_summary).
      await expect(sidebarPanel).toHaveClass(/\bexpanded\b/, { timeout: TIMEOUTS.fileOpen });

      // Dismiss it via the toolbar toggle; the latch reflects the new state
      // once the iframe fires sidebarStateCallback back at the host.
      await sidebarToggle.click();
      await expect(sidebarPanel).not.toHaveClass(/\bexpanded\b/, { timeout: TIMEOUTS.fileOpen });
      await expect(sidebarToggle).toHaveAttribute('aria-pressed', 'false');

      // Add a column: the structure-changed refresh re-bootstraps the grid
      // with a new column fingerprint, discarding the saved UI state.
      await consoleActions.executeInConsole('.rs.sidebar_keep_df$added <- 1L');
      await expect(dataViewer.gridInfo)
        .toContainText('6 total columns', { timeout: TIMEOUTS.fileOpen });

      // The sidebar stays dismissed -- it must not snap back to the
      // preference default. The host latch agrees.
      await expect(sidebarPanel).not.toHaveClass(/\bexpanded\b/);
      await expect(sidebarToggle).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.sidebar_keep_df", envir = .GlobalEnv)',
      );
    }
  });

  test('HTML-special column names render as text, not markup', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.escape_hdr_df <- data.frame(x = 1, check.names = FALSE); names(.rs.escape_hdr_df) <- "<b>&\\"\'"; View(.rs.escape_hdr_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const th = dataViewer.frame.locator('th[data-col-idx="1"]');

      // No <b> element should have appeared in the header from the column
      // name alone -- if escaping regressed, this query would find one.
      await expect(th.locator('b')).toHaveCount(0);

      // textContent of the header matches the original column name verbatim.
      expect(await th.textContent()).toContain('<b>&"\'');

      // innerHTML still encodes <, >, and & -- guards against a regression
      // that sets innerHTML directly from a raw column name.
      const html = await th.innerHTML();
      expect(html).toContain('&lt;b&gt;');
      expect(html).toContain('&amp;');
      expect(html).not.toContain('<b>');
    } finally {
      await consoleActions.executeInConsole(
        'rm(".rs.escape_hdr_df", envir = .GlobalEnv)',
      );
    }
  });

  // The saved-state fingerprint covers column types and factor levels, not
  // just names. A column changing type with unchanged names must discard the
  // saved per-object state: a numeric filter restored onto a now-character
  // column would otherwise be applied with the wrong semantics server-side
  // (is.finite() on character is all-FALSE), silently showing an empty grid.
  test('a saved numeric filter is discarded when the column type changes', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '{ .rs.type_change_df <- data.frame(x = 1:20); View(.rs.type_change_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      // Reveal the filter row and apply a numeric range filter to column 1.
      await page.locator('#data_editing_toolbar').getByText('Filter', { exact: true }).click();
      const colFilter = dataViewer.frame.locator('th[data-col-idx="1"] .colFilter');
      await expect(colFilter).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await colFilter.getByText('All').click();

      const numBox = dataViewer.frame.locator('.filterPopup .numValueBox');
      await numBox.fill('5 - 10');
      await numBox.dispatchEvent('change');
      await expect(dataViewer.gridInfo)
        .toContainText('of 6 entries (filtered from 20', { timeout: TIMEOUTS.fileOpen });
      const excludedCell = dataViewer.frame
        .locator('#gridBody td')
        .filter({ hasText: /^15$/ });
      await expect(excludedCell).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dataViewer.frame.locator('.filterPopup')).toHaveCount(0);

      // Change the column's type without renaming it, then refresh in place.
      // (The console mutation may also trigger an automatic refresh; the
      // explicit call just makes the re-bootstrap deterministic.)
      await consoleActions.executeInConsole(
        '.rs.type_change_df$x <- as.character(.rs.type_change_df$x)',
      );
      await page.evaluate((sel: string) => {
        const f = document.querySelector(sel) as HTMLIFrameElement | null;
        const w = f?.contentWindow as unknown as { refreshData?: () => void } | undefined;
        if (!w?.refreshData) throw new Error('refreshData() not available on data viewer iframe');
        w.refreshData();
      }, VIEWER_FRAME);

      // The fingerprint mismatch discards the stale filter: all rows return
      // (including the value the range had excluded) and nothing reports as
      // filtered. Pre-fix, the names-only fingerprint validated and the
      // restored filter emptied the grid.
      await expect(dataViewer.gridInfo)
        .toContainText('of 20 entries', { timeout: TIMEOUTS.fileOpen });
      await expect(dataViewer.gridInfo).not.toContainText('filtered from');
      await expect(excludedCell.first()).toBeVisible();
    } finally {
      await consoleActions.executeInConsole('rm(".rs.type_change_df", envir = .GlobalEnv)');
    }
  });

  // initSidebar runs on every bootstrap and re-registers the toggle's
  // listeners on the persistent #sidebarToggle element. Pre-fix it added a
  // fresh closure each time, so after one refresh a single click ran two
  // toggles -- a visible no-op. The in-grid toggle (inside the iframe, as
  // opposed to the host toolbar's latching button) must keep working after
  // a data refresh.
  test('the in-grid Summary toggle still works after a data refresh', async () => {
    await consoleActions.executeInConsole(
      '{ .rs.toggle_df <- as.data.frame(matrix(0L, nrow = 10, ncol = 5)); View(.rs.toggle_df) }',
    );
    try {
      await waitForViewer(dataViewer);

      const sidebarPanel = dataViewer.frame.locator('#sidebarPanel');
      const sidebarToggle = dataViewer.frame.locator('#sidebarToggle');
      await expect(sidebarPanel).toHaveClass(/\bexpanded\b/, { timeout: TIMEOUTS.fileOpen });

      // Add a column: the resulting in-place refresh re-bootstraps the grid
      // (re-running initSidebar); the column count is the completion gate.
      await consoleActions.executeInConsole('.rs.toggle_df$added <- 1L');
      await expect(dataViewer.gridInfo)
        .toContainText('6 total columns', { timeout: TIMEOUTS.fileOpen });

      // One click flips the sidebar exactly once...
      await sidebarToggle.click();
      await expect(sidebarPanel).not.toHaveClass(/\bexpanded\b/);
      await expect(sidebarToggle).toHaveAttribute('aria-expanded', 'false');

      // ...and once more brings it back. The collapsed #sidebarPanel is
      // width:0 / overflow:hidden, so the toggle has no hit target at all --
      // a forced click hit-tests to whatever is topmost at the zero-width
      // box's center, which differs between retina (local) and 1x (CI)
      // displays and landed on the grid panel on CI. Dispatch the click
      // synthetically: what's under test is how many times the listener
      // runs, not the hit target (re-expanding from the UI goes through the
      // host toolbar's Summary button, covered elsewhere).
      await sidebarToggle.dispatchEvent('click');
      await expect(sidebarPanel).toHaveClass(/\bexpanded\b/);
      await expect(sidebarToggle).toHaveAttribute('aria-expanded', 'true');
    } finally {
      await consoleActions.executeInConsole('rm(".rs.toggle_df", envir = .GlobalEnv)');
    }
  });

  // Manual (drag-resized) column widths are keyed by absolute column
  // identity, like pins/sort/filters. Pre-fix they were positional within
  // the fetched window, so paging to the next set of columns re-applied a
  // saved width to whatever column occupied the same position -- and the
  // resized column lost its width.
  test('a manually resized width follows its column across column pagination', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '.rs.width_df <- as.data.frame(matrix(1:4000, nrow = 10, ncol = 400))',
      { wait: true },
    );
    await consoleActions.executeInConsole('View(.rs.width_df)');
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.gotoColumnInput).toBeVisible();
      // Let the post-first-fetch auto-size pass settle before measuring.
      await expect(dataViewer.gridInfo)
        .toContainText('of 10 entries', { timeout: TIMEOUTS.fileOpen });

      const col1 = dataViewer.frame.locator('th[data-col-idx="1"]');
      const before = (await col1.boundingBox())!;

      // Drag column 1's resize handle 150px to the right.
      const handle = col1.locator('.resizer');
      const hb = (await handle.boundingBox())!;
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await page.mouse.down();
      await page.mouse.move(hb.x + hb.width / 2 + 150, hb.y + hb.height / 2, { steps: 10 });
      await page.mouse.up();

      await expect.poll(async () => (await col1.boundingBox())!.width)
        .toBeGreaterThan(before.width + 100);
      const resizedWidth = (await col1.boundingBox())!.width;

      // Jump forward: the column occupying the same window position (201)
      // must keep its own auto-sized width, not inherit column 1's. Note
      // data-col-idx is a position within the fetched window, so after the
      // jump the header for column 201 is found by its absolute title.
      await expect(dataViewer.gotoColumnInput).toBeVisible();
      await dataViewer.goToColumn(201);
      // The post-slide width-refinement pass rebuilds the header row, which
      // can momentarily detach the <th> between poll iterations -- treat a
      // null boundingBox as "retry", not an error.
      const col201 = dataViewer.columnHeader(201);
      await expect(col201).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await expect.poll(async () =>
        (await col201.boundingBox())?.width ?? Number.MAX_SAFE_INTEGER)
        .toBeLessThan(resizedWidth - 50);

      // Jump back: column 1 still carries the manual width.
      await dataViewer.goToColumn(1);
      await expect.poll(async () =>
        (await dataViewer.frame.locator('th[data-col-idx="1"]').boundingBox())?.width ?? 0,
      { timeout: TIMEOUTS.fileOpen }).toBeGreaterThan(before.width + 100);
    } finally {
      await consoleActions.executeInConsole('rm(".rs.width_df", envir = .GlobalEnv)');
    }
  });

  // Pinned columns render in a separate frozen pane, so resizing one only
  // grows that pane -- it must NOT disturb the independent horizontal scroll
  // position of the unpinned pane. (Regression: the old single-table sticky
  // layout snapped the unpinned scroll back to the start when a pinned column
  // was widened.)
  test('resizing a pinned column preserves the unpinned scroll position', async ({ rstudioPage: page }) => {
    await consoleActions.executeInConsole(
      '.rs.pin_resize_df <- as.data.frame(matrix(1:40000, nrow = 100, ncol = 400))',
      { wait: true },
    );
    await consoleActions.executeInConsole('View(.rs.pin_resize_df)');
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.gridInfo)
        .toContainText('of 100 entries', { timeout: TIMEOUTS.fileOpen });

      // Pin column 1 -- it moves into the frozen pane.
      const pinCol1 = dataViewer.frame.locator('th[data-col-idx="1"] .pin-icon');
      await pinCol1.click();
      await expect.poll(() => colHeaderClass(dataViewer, 1)).toMatch(/\bpinned\b/);

      // Scroll the unpinned pane well to the right.
      await dataViewer.viewport.evaluate((el) => { el.scrollLeft = 600; });
      const scrollBefore = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(scrollBefore).toBeGreaterThan(0);

      // Drag the pinned column's resize handle (in the frozen pane) to widen it.
      // (boundingBox() does not wait for a header to show, and the grid may
      // still be redrawing this one after the pin and the scroll.)
      const col1 = dataViewer.frame.locator('th[data-col-idx="1"]');
      await expect(col1).toBeVisible();
      const beforeW = (await col1.boundingBox())!.width;
      const handle = col1.locator('.resizer');
      const hb = (await handle.boundingBox())!;
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await page.mouse.down();
      await page.mouse.move(hb.x + hb.width / 2 + 120, hb.y + hb.height / 2, { steps: 10 });
      await page.mouse.up();

      // The pinned column grew...
      await expect.poll(async () => (await col1.boundingBox())!.width)
        .toBeGreaterThan(beforeW + 80);

      // ...and the unpinned pane's horizontal scroll did not reset.
      const scrollAfter = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(3);
    } finally {
      await consoleActions.executeInConsole('rm(".rs.pin_resize_df", envir = .GlobalEnv)');
    }
  });

  // Pinning/unpinning is a reorder, not a navigation: a mouse/sidebar toggle
  // must not scroll the viewport, even when the toggled column is the active
  // header (which togglePinColumn restores). Regression: unpinning re-applied
  // the active header via setActiveHeader, scrolling the column into view at
  // its new location. Single-fetch frame (<= maxDisplayColumns) so no column-
  // window slide perturbs the scroll position.
  test('pin/unpin via the sidebar does not scroll the viewport', async () => {
    await consoleActions.executeInConsole(
      '.rs.pin_noscroll_df <- as.data.frame(matrix(1:4000, nrow = 100, ncol = 40))',
      { wait: true },
    );
    await consoleActions.executeInConsole('View(.rs.pin_noscroll_df)');
    try {
      await waitForViewer(dataViewer);
      await expect(dataViewer.gridInfo)
        .toContainText('of 100 entries', { timeout: TIMEOUTS.fileOpen });

      // Pin column 2 via its grid pin icon, which also makes it the active
      // header (the condition under which the scroll-on-unpin bug fired).
      const gridPin2 = dataViewer.frame.locator('th[data-col-idx="2"] .pin-icon');
      await gridPin2.click();
      await expect.poll(() => colHeaderClass(dataViewer, 2)).toMatch(/\bpinned\b/);

      // Scroll the unpinned pane right so column 2's unpinned location (far
      // left) is off-screen.
      await dataViewer.viewport.evaluate((el) => { el.scrollLeft = 500; });
      const scrollBefore = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(scrollBefore).toBeGreaterThan(0);

      // Unpin from the sidebar; the viewport must stay put (the old code
      // scrolled column 2 back into view at its new, far-left location).
      const sidebarPin2 = dataViewer.frame
        .locator('.sidebar-col[data-col-idx="2"] .sidebar-pin-icon');
      await sidebarPin2.click();
      // Confirm the unpin via the sidebar pin icon, NOT column 2's header:
      // once unpinned, column 2 returns to its far-left position, which is
      // scrolled out of the virtualized column window and has no rendered
      // <th>, so colHeaderClass(2) would block on a missing element.
      await expect(sidebarPin2).not.toHaveClass(/\bpinned\b/);

      const scrollAfter = await dataViewer.viewport.evaluate((el) => el.scrollLeft);
      expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(3);
    } finally {
      await consoleActions.executeInConsole('rm(".rs.pin_noscroll_df", envir = .GlobalEnv)');
    }
  });
});
