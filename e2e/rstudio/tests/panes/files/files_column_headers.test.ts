// Files pane column header semantics (#19170).
//
// Sortable DataGrid headers used to put role="button" on the <th> itself,
// which replaced its columnheader role, so screen readers saw no column
// headers and the sort direction couldn't be exposed. Each sortable <th> now
// stays a columnheader, carries aria-sort while its column is sorted, and holds
// the sort button.

import type { Locator, Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { executeCommand } from '@utils/commands';

const FILES_PANEL = '#rstudio_workbench_panel_files';

function reversed(direction: string): string {
  return direction === 'ascending' ? 'descending' : 'ascending';
}

async function showHomeInFiles(page: Page): Promise<Locator> {
  await new ConsolePaneActions(page).executeInConsole(
    '.rs.api.filesPaneNavigate(path.expand("~"))',
    { wait: true },
  );
  await executeCommand(page, 'activateFiles');
  return page.locator(FILES_PANEL);
}

function columnHeader(filesPanel: Locator, name: string): Locator {
  return filesPanel.getByRole('columnheader', { name, exact: true });
}

// Sorts by the named column, in either direction, and waits for the redraw.
async function sortBy(filesPanel: Locator, name: string): Promise<void> {
  const header = columnHeader(filesPanel, name);
  await header.getByRole('button', { name, exact: true }).click();
  await expect(header).toHaveAttribute('aria-sort', /^(ascending|descending)$/);
}

// How the header's label is laid out: the box that directly holds its text,
// whether that text overflows the box, and how the box renders the overflow.
async function labelLayout(header: Locator, label: string) {
  return header.evaluate((th, text) => {
    const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode()) && node.textContent !== text);
    if (!node?.parentElement)
      throw new Error(`no text node "${text}" in header: ${th.outerHTML}`);
    const box = node.parentElement;
    const style = getComputedStyle(box);
    return {
      width: box.getBoundingClientRect().width,
      overflows: box.scrollWidth > box.clientWidth,
      overflow: style.overflowX,
      textOverflow: style.textOverflow,
    };
  }, label);
}

// Drags the resize handle on the left edge of column `index` by dx pixels.
async function dragResizeHandle(page: Page, filesPanel: Locator, index: number, dx: number) {
  const box = await filesPanel.locator(`thead [data-index="${index}"]`).boundingBox();
  if (!box)
    throw new Error(`resize handle for column ${index} has no bounding box; is it rendered?`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 10 });
  await page.mouse.up();
}

async function headerWidth(header: Locator): Promise<number> {
  return (await header.boundingBox())?.width ?? 0;
}

test.describe('Files pane column headers (#19170)', () => {
  test('sortable headers are column headers that report their sort direction', async ({ rstudioPage: page }) => {
    const filesPanel = await showHomeInFiles(page);
    const nameHeader = columnHeader(filesPanel, 'Name');
    await expect(nameHeader).toBeVisible();
    for (const name of ['Type', 'Size', 'Modified'])
      await expect(columnHeader(filesPanel, name)).toBeVisible();

    // Each click on the sort button sorts by Name: a newly sorted Name column
    // starts ascending, and a click on the sorted one reverses it. Only the
    // sorted column's header carries aria-sort.
    const sortButton = nameHeader.getByRole('button', { name: 'Name', exact: true });
    for (let i = 0; i < 2; i++) {
      const before = await nameHeader.getAttribute('aria-sort');
      await sortButton.click();
      await expect(nameHeader).toHaveAttribute('aria-sort',
        before === null ? 'ascending' : reversed(before));
      await expect(filesPanel.locator('th[aria-sort]')).toHaveCount(1);
    }
  });
});

// DataGrid renders its header and body as separate <table>s so the header can
// stay fixed while the body scrolls, which read as a headers-only table and a
// headerless data table (#19173). They are now exposed as one ARIA table, and
// the rows that only reserve scroll height for unrendered files are not rows.
test.describe('Files pane table structure (#19173)', () => {
  test('headers and file cells form one table', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    const dir = 'file.path(tempdir(), "a11y-grid")';

    try {
      // Enough files that the virtualized grid pads for the unrendered ones.
      // local() keeps the setup's variable out of the global environment.
      await consoleActions.executeInConsole(
        `local({ d <- ${dir}; dir.create(d, showWarnings = FALSE); ` +
        'invisible(file.create(file.path(d, sprintf("file-%03d.txt", 1:300)))); ' +
        '.rs.api.filesPaneNavigate(d) })',
        { wait: true },
      );
      await executeCommand(page, 'activateFiles');

      const filesPanel = page.locator('#rstudio_workbench_panel_files');
      const table = filesPanel.getByRole('table');
      await expect(table.getByRole('cell', { name: /^file-\d{3}\.txt$/ }).first()).toBeVisible();
      await expect(table).toHaveCount(1);
      await expect(table).toMatchAriaSnapshot(`
        - table:
          - rowgroup:
            - row:
              - columnheader "Selected"
              - columnheader "Type"
              - columnheader "Name"
              - columnheader "Size"
              - columnheader "Modified"
          - rowgroup:
            - row:
              - cell
              - cell
              - cell /file-\\d{3}\\.txt/
      `);

      // Padding rows reserve scroll height but are not rows: every row the
      // table exposes is a header or file row.
      const paddingRows = filesPanel.locator('tbody tr[height]');
      await expect(paddingRows).not.toHaveCount(0);
      for (const row of await paddingRows.all())
        await expect(row).toHaveAttribute('role', 'presentation');
      const contentRows = table.locator('tr:not([height])');
      expect(await table.getByRole('row').count()).toBe(await contentRows.count());
    } finally {
      await consoleActions.executeInConsole(
        `unlink(${dir}, recursive = TRUE); .rs.api.filesPaneNavigate(path.expand("~"))`,
        { wait: true },
      );
    }
  });
});

// The icon column's header was blank until sorted, when it showed only the
// sort arrow; it now shows "Type" whether sorted or not. A label too long for
// its column was cut off mid-letter, since the header's ellipsis styling sat on
// the <th> while the text is in boxes inside it (#19858).
test.describe('Files pane header labels (#19858)', () => {
  // Columns as DataGrid numbers them; a resize handle sits on its column's left edge.
  const SIZE_COLUMN = 3;
  const MODIFIED_COLUMN = 4;
  const NARROW_WIDTH = 32;

  async function sortByNameAscending(filesPanel: Locator): Promise<void> {
    const header = columnHeader(filesPanel, 'Name');
    for (let i = 0; i < 2 && (await header.getAttribute('aria-sort')) !== 'ascending'; i++)
      await sortBy(filesPanel, 'Name');
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
  }

  async function expectEllipsis(header: Locator, label: string, state: string): Promise<void> {
    const layout = await labelLayout(header, label);
    expect(layout.overflows, `"${label}" is too long for its column, ${state}`).toBe(true);
    expect(layout, `"${label}" ends in an ellipsis, ${state}`)
      .toMatchObject({ overflow: 'hidden', textOverflow: 'ellipsis' });
  }

  test('the Type header shows its whole label, sorted or not', async ({ rstudioPage: page }) => {
    const filesPanel = await showHomeInFiles(page);
    const typeHeader = columnHeader(filesPanel, 'Type');

    try {
      await sortByNameAscending(filesPanel);
      expect((await labelLayout(typeHeader, 'Type')).overflows, 'unsorted').toBe(false);
      await sortBy(filesPanel, 'Type');
      expect((await labelLayout(typeHeader, 'Type')).overflows, 'sorted').toBe(false);
    } finally {
      await sortByNameAscending(filesPanel);
    }
  });

  // The column is wider than its icons now that it has a label to fit.
  test('file icons are centered in the Type column', async ({ rstudioPage: page }) => {
    const filesPanel = await showHomeInFiles(page);
    // [height] rows only pad the scroll height for unrendered files
    const rows = filesPanel.locator('tbody tr[__gwt_row]:not([height])');
    await expect(rows.first().locator('img').first()).toBeVisible();

    const typeColumn = 1;
    const offsets = await rows.evaluateAll((trs, column) => trs.map((tr) => {
      const cell = tr.children[column].getBoundingClientRect();
      const icon = tr.children[column].querySelector('img')!.getBoundingClientRect();
      return (icon.left + icon.width / 2) - (cell.left + cell.width / 2);
    }), typeColumn);
    for (const offset of offsets)
      expect(Math.abs(offset), 'icon center from cell center, px').toBeLessThanOrEqual(1);
  });

  test('labels too long for their column end in an ellipsis', async ({ rstudioPage: page }) => {
    const filesPanel = await showHomeInFiles(page);
    const nameHeader = columnHeader(filesPanel, 'Name');
    const modifiedHeader = columnHeader(filesPanel, 'Modified');

    try {
      // Narrowing Modified while it is sorted also shows that its resize
      // handle still works beside the sort icon.
      await sortBy(filesPanel, 'Modified');
      const modifiedWidth = await headerWidth(modifiedHeader);
      expect(modifiedWidth, 'Modified has to start wider than it is narrowed to')
        .toBeGreaterThan(NARROW_WIDTH + 20);
      await dragResizeHandle(page, filesPanel, MODIFIED_COLUMN, modifiedWidth - NARROW_WIDTH);
      await expect.poll(() => headerWidth(modifiedHeader)).toBeLessThanOrEqual(NARROW_WIDTH + 2);
      await expectEllipsis(modifiedHeader, 'Modified', 'sorted');
      await sortBy(filesPanel, 'Name');
      await expectEllipsis(modifiedHeader, 'Modified', 'unsorted');

      // Name's text sits directly in its sort button, not in a box of
      // ResizableHeader's.
      await dragResizeHandle(page, filesPanel, SIZE_COLUMN,
        NARROW_WIDTH - await headerWidth(nameHeader));
      await expect.poll(() => headerWidth(nameHeader)).toBeLessThanOrEqual(NARROW_WIDTH + 2);
      await expectEllipsis(nameHeader, 'Name', 'sorted');
      await sortBy(filesPanel, 'Type');
      await expectEllipsis(nameHeader, 'Name', 'unsorted');
    } finally {
      // Refresh restores the default column widths.
      await executeCommand(page, 'refreshFiles');
      await sortByNameAscending(filesPanel);
    }
  });
});
