// Opening a file at a line (Go to File/Function, Find in Files) scrolls the
// line to a few rows below the top of the editor. With soft wrap on, that
// scroll is only right for the width the editor has at the time: Ace keeps its
// scroll offset in pixels while lines re-wrap. A newly opened document was
// scrolled before the layout that gives its editor its width -- beside the
// document's outline, say -- had been applied, so the editor narrowed
// afterwards and the line slid down the view, often out of it (#20057). The
// layout is now applied before the navigation scrolls. A navigation also
// keeps the line in the upper half of a view too short for the usual offset,
// where the line used to land below the bottom edge.

import type { Page } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { closeAndDeleteSandboxFiles, seedSandboxFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';
import {
  clearPref,
  documentOpen,
  executeCommand,
  resetSourcePaneState,
  setPref,
} from '@utils/commands';

// the offset AceEditor.moveCursorNearTop() uses
const NEAR_TOP_ROWS = 7;

const LINE_COUNT = 300;
const MIDDLE_LINE = 200;

// Every line is several times wider than the editor, so each one wraps, and
// wraps into more rows when the editor narrows.
const CONTENT = Array.from({ length: LINE_COUNT }, (_, i) => {
  const words = Array.from({ length: 40 }, (_, j) => `"w${j + 1}"`).join(', ');
  return `value_${i + 1} <- c(${words})`;
}).join('\n') + '\n';

interface View {
  wrapLimit: number;
  cursorLine: number;
  // a smooth-scrolling animation is under way
  animating: boolean;
  scrollTop: number;
  lineHeight: number;
  scrollerHeight: number;
  // pixel offset, from the top of the document, of the first screen row of
  // the line
  lineTop: number;
}

// `line` (1-based) is the line `lineTop` is measured at.
async function readView(page: Page, line: number): Promise<View> {
  return page.evaluate((row) => {
    const editor = window.rstudio!.documents.activeEditor()!;
    const { renderer, session } = editor;
    return {
      wrapLimit: session.getWrapLimit(),
      cursorLine: editor.getCursorPosition().row + 1,
      animating: !!renderer.$scrollAnimation,
      scrollTop: renderer.scrollTop,
      lineHeight: renderer.lineHeight,
      scrollerHeight: renderer.$size.scrollerHeight,
      lineTop: session.documentToScreenRow(row, 0) * renderer.lineHeight,
    };
  }, line - 1);
}

// Screen rows between the top of the view and the line.
function rowsFromTop(view: View): number {
  return (view.lineTop - view.scrollTop) / view.lineHeight;
}

function visibleRows(view: View): number {
  return Math.floor(view.scrollerHeight / view.lineHeight);
}

// Where a navigation leaves its line; see AceEditor.moveCursorNearTop().
function nearTopOffset(view: View): number {
  return Math.min(NEAR_TOP_ROWS, Math.floor((visibleRows(view) - 1) / 2));
}

// Expects the line near the top of the view, with the cursor on it.
async function expectLineNearTop(page: Page, line: number): Promise<void> {
  await expect.poll(async () => {
    const view = await readView(page, line);
    return {
      cursorLine: view.cursorLine,
      rowsFromTop: rowsFromTop(view) - nearTopOffset(view),
    };
  }).toEqual({
    cursorLine: line,
    rowsFromTop: 0,
  });
}

// Shows or hides the active document's outline, which takes its width from
// the editor's, and waits until the editor has re-wrapped. Returns the view
// after the change.
//
// The toggle animates unless reduced motion is on, which the fixture turns on
// for every test; the document property it saves when done is awaited too, so
// that a document closed right after reopens with the outline as left.
async function toggleOutline(page: Page, line: number): Promise<View> {
  const before = await readView(page, line);
  const saved = page.waitForResponse((response) =>
    response.url().includes('modify_document_properties') &&
    (response.request().postData() ?? '').includes('docOutlineVisible'));
  await executeCommand(page, 'toggleDocumentOutline');
  await saved;

  await expect.poll(async () => {
    const view = await readView(page, line);
    return view.wrapLimit !== before.wrapLimit && !view.animating;
  }).toBe(true);
  return readView(page, line);
}

test.describe('Navigating to a line in a soft-wrapped file (#20057)', () => {
  const sandbox = useSuiteSandbox();

  const stamp = Date.now();
  const files: string[] = [];
  let fileCount = 0;

  // A file the IDE has not seen: a document's outline visibility, cursor and
  // scroll position are all remembered by path.
  async function seedFile(page: Page): Promise<string> {
    const name = `navigate_wrap_${stamp}_${++fileCount}.R`;
    files.push(name);
    return seedSandboxFile(page, sandbox.dir, name, CONTENT);
  }

  test.beforeAll(async ({ rstudioPage: page }) => {
    await setPref(page, 'soft_wrap_r_files', true);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, files);
    await clearPref(page, 'soft_wrap_r_files');
  });

  test.beforeEach(async ({ rstudioPage: page }) => {
    await resetSourcePaneState(page);
  });

  test('the line stays near the top when the outline narrows the editor as the file opens', async ({
    rstudioPage: page,
  }) => {
    const file = await seedFile(page);

    // Leave the file closed with its outline shown, and note the width the
    // editor wraps at beside it.
    await documentOpen(page, file);
    const wide = await readView(page, MIDDLE_LINE);
    const narrow = await toggleOutline(page, MIDDLE_LINE);
    expect(narrow.wrapLimit).toBeLessThan(wide.wrapLimit);
    await resetSourcePaneState(page);

    // The outline takes its width as the file opens.
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expect.poll(async () => (await readView(page, MIDDLE_LINE)).wrapLimit).toBe(narrow.wrapLimit);
    await expectLineNearTop(page, MIDDLE_LINE);
  });

  test('the line stays near the top when the editor is clamped to the margin column', async ({
    rstudioPage: page,
  }) => {
    const file = await seedFile(page);

    try {
      // The clamp only narrows an editor wider than the margin column.
      await executeCommand(page, 'layoutZoomSource');
      await documentOpen(page, file);
      const wide = await readView(page, MIDDLE_LINE);
      await resetSourcePaneState(page);

      // The editor is clamped once it has rendered, as the file opens.
      await setPref(page, 'margin_column_editor_width', true);
      await documentOpen(page, file, { line: MIDDLE_LINE });
      await expect.poll(async () => (await readView(page, MIDDLE_LINE)).wrapLimit).toBeLessThan(wide.wrapLimit);
      await expectLineNearTop(page, MIDDLE_LINE);
    } finally {
      await clearPref(page, 'margin_column_editor_width');
      await page.evaluate(() => window.rstudio!.layout.reset());
    }
  });

  test('the line lands inside a view shorter than the usual offset', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

    // Shrink the window until the editor shows fewer rows than the offset.
    await documentOpen(page, file);
    let rows = visibleRows(await readView(page, MIDDLE_LINE));
    try {
      for (let height = originalSize.height - 40; rows > NEAR_TOP_ROWS && height > 250; height -= 40) {
        const before = await readView(page, MIDDLE_LINE);
        await page.setViewportSize({ width: originalSize.width, height });

        // The editor takes its new height when the IDE next lays out its
        // panes, which is after the window has its new size.
        await expect.poll(async () => (await readView(page, MIDDLE_LINE)).scrollerHeight)
          .toBeLessThan(before.scrollerHeight);
        rows = visibleRows(await readView(page, MIDDLE_LINE));
      }
      expect(rows).toBeLessThanOrEqual(NEAR_TOP_ROWS);
      expect(rows).toBeGreaterThanOrEqual(3);

      await resetSourcePaneState(page);
      await documentOpen(page, file, { line: MIDDLE_LINE });
      await expectLineNearTop(page, MIDDLE_LINE);

      const view = await readView(page, MIDDLE_LINE);
      expect(rowsFromTop(view)).toBeLessThan(visibleRows(view));
    } finally {
      await page.setViewportSize(originalSize);
    }
  });
});
