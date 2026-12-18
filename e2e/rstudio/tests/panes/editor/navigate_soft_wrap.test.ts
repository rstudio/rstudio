// Opening a file at a line (Go to File/Function, Find in Files) scrolls the
// line to a few rows below the top of the editor. With soft
// wrap on, that scroll is only right for the width the editor had at the time:
// Ace keeps its scroll offset in pixels while lines re-wrap, so when the editor
// narrowed afterwards -- the document's outline laid out a moment after the
// file opened, say -- the line slid down the view, often out of it (#20057).
// The editor now scrolls to the line again when the wrapping changes, for as
// long as the cursor and the scroll offset are still where the navigation left
// them. It also keeps the line in the upper half of a view too short for the
// usual offset, where the line used to land below the bottom edge.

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

// AceEditor.NEAR_TOP_ROWS
const NEAR_TOP_ROWS = 7;

const LINE_COUNT = 300;
const MIDDLE_LINE = 200;

// far enough along a line to be on a later row of it at any width
const LATE_COLUMN = 250;

// Every line but the last is several times wider than the editor, so each one
// wraps, and wraps into more rows when the editor narrows. The last line is
// short, so that only a row or two follow it whatever the editor's width.
const CONTENT = Array.from({ length: LINE_COUNT }, (_, i) => {
  if (i === LINE_COUNT - 1)
    return `value_${i + 1} <- NULL`;

  const words = Array.from({ length: 40 }, (_, j) => `"w${j + 1}"`).join(', ');
  return `value_${i + 1} <- c(${words})`;
}).join('\n') + '\n';

interface View {
  wrapLimit: number;
  cursorLine: number;
  cursorColumn: number;
  // a smooth-scrolling animation is under way
  animating: boolean;
  scrollTop: number;
  // rows as rendered: a wrapped line counts once per row it takes up
  screenRows: number;
  maxScrollTop: number;
  lineHeight: number;
  scrollerHeight: number;
  // pixel offset, from the top of the document, of the screen row the
  // position is on
  lineTop: number;
}

// `line` and `column` (both 1-based) are the position `lineTop` is measured at.
async function readView(page: Page, line: number, column = 1): Promise<View> {
  return page.evaluate(({ row, column }) => {
    const editor = window.rstudio!.documents.activeEditor()!;
    const { renderer, session } = editor;
    return {
      wrapLimit: session.getWrapLimit(),
      cursorLine: editor.getCursorPosition().row + 1,
      cursorColumn: editor.getCursorPosition().column,
      animating: !!renderer.$scrollAnimation,
      scrollTop: renderer.scrollTop,
      screenRows: session.getScreenLength(),
      maxScrollTop: session.getScreenLength() * renderer.lineHeight - renderer.$size.scrollerHeight,
      lineHeight: renderer.lineHeight,
      scrollerHeight: renderer.$size.scrollerHeight,
      lineTop: session.documentToScreenRow(row, column) * renderer.lineHeight,
    };
  }, { row: line - 1, column: column - 1 });
}

// Screen rows between the top of the view and the position.
function rowsFromTop(view: View): number {
  return (view.lineTop - view.scrollTop) / view.lineHeight;
}

function visibleRows(view: View): number {
  return Math.floor(view.scrollerHeight / view.lineHeight);
}

// Where a navigation leaves its line; see AceEditor.scrollPositionNearTop.
function nearTopOffset(view: View): number {
  return Math.min(NEAR_TOP_ROWS, Math.floor((visibleRows(view) - 1) / 2));
}

// Expects the position near the top of the view. The cursor is on it too,
// unless the navigation left the cursor on `cursorLine`.
async function expectLineNearTop(
  page: Page,
  line: number,
  { column = 1, cursorLine = line }: { column?: number; cursorLine?: number } = {},
): Promise<void> {
  await expect.poll(async () => {
    const view = await readView(page, line, column);
    return {
      cursorLine: view.cursorLine,
      cursorColumn: view.cursorColumn + 1,
      rowsFromTop: rowsFromTop(view) - nearTopOffset(view),
    };
  }).toEqual({
    cursorLine,
    cursorColumn: cursorLine === line ? column : 1,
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
//
// `trigger` runs the command by default; a test passes its own to time the
// toggle against something else in the page.
async function toggleOutline(
  page: Page,
  line: number,
  trigger: () => Promise<void> = () => executeCommand(page, 'toggleDocumentOutline'),
): Promise<View> {
  const before = await readView(page, line);
  const saved = page.waitForResponse((response) =>
    response.url().includes('modify_document_properties') &&
    (response.request().postData() ?? '').includes('docOutlineVisible'));
  await trigger();
  await saved;

  await expect.poll(async () => {
    const view = await readView(page, line);
    return view.wrapLimit !== before.wrapLimit && !view.animating;
  }).toBe(true);
  return readView(page, line);
}

// Scrolls up with the mouse wheel until the line is well below the view. The
// cursor stays where it is.
async function wheelLineOutOfView(page: Page, line: number): Promise<void> {
  const editor = page.locator("[class*='rstudio_source_panel'] .ace_editor:visible").first();
  await editor.hover();
  const placed = await readView(page, line);
  await page.mouse.wheel(0, -4 * placed.scrollerHeight);
  await expect.poll(async () => {
    const view = await readView(page, line);
    return rowsFromTop(view) - visibleRows(view);
  }).toBeGreaterThan(0);
}

// Turns soft wrap on or off for the active document, and waits until its
// lines have been laid out again. Returns the view after the change.
async function toggleSoftWrap(page: Page, line: number): Promise<View> {
  const before = await readView(page, line);
  await executeCommand(page, 'toggleSoftWrapMode');
  await expect.poll(async () => (await readView(page, line)).screenRows).not.toBe(before.screenRows);
  return readView(page, line);
}

// A scroll that animates when smooth scrolling is on: a navigation within the
// active document, or one of Ace's own commands.
type AnimatedScroll =
  | { navigateTo: { path: string; line: number } }
  | { aceCommand: string };

// A scroll to start, and the point in its animation to toggle the outline at:
// as soon as it is under way, or once it has put the view at its destination.
// Ace keeps the animation around for one more tick of its timer after that.
interface DuringScroll {
  start: AnimatedScroll;
  toggle: 'underWay' | 'atDestination';
}

// What the editor did when toggling the outline re-wrapped it.
interface Rewrap {
  // the view once everything has settled
  view: View;
  // where the scroll animation running at the time was heading, if one was
  destination: number | null;
  // whether the editor started a scroll animation in response
  startedAnimation: boolean;
  // screen rows between the top of the view and the line, as drawn once the
  // editor had responded
  rowsFromTop: number;
}

// Toggles the outline, during a scroll if one is given, and reports what the
// editor did about the re-wrap from inside the page: a scroll's animation is
// over in a few frames, so a test of what a re-wrap does to it has to see
// whether one was running at that moment.
async function toggleOutlineObserved(
  page: Page,
  line: number,
  during: DuringScroll | null = null,
): Promise<Rewrap> {
  let observed = { destination: null as number | null, startedAnimation: false, rowsFromTop: NaN };
  const view = await toggleOutline(page, line, async () => {
    observed = await page.evaluate(({ row, during }) => new Promise<typeof observed>((resolve, reject) => {
      const rstudio = window.rstudio!;
      const editor = rstudio.documents.activeEditor()!;
      const { renderer, session } = editor;
      let toggled = false;
      let animation: typeof renderer.$scrollAnimation = null;

      const toggle = () => {
        toggled = true;
        rstudio.commands.toggleDocumentOutline();
      };

      const onScroll = (scrollTop: number) => {
        const running = renderer.$scrollAnimation;
        if (!running)
          return;

        if (during!.toggle === 'atDestination' && scrollTop !== running.to)
          return;

        // Not from in here: Ace reports the animation's first step part-way
        // through setting the animation up, and a re-wrap that starts another
        // at that point leaves both running.
        session.off('changeScrollTop', onScroll);
        setTimeout(toggle, 0);
      };

      // The editor's own listener runs between these two.
      const beforeEditor = () => {
        animation = renderer.$scrollAnimation ?? null;
      };

      const afterEditor = () => {
        const now = renderer.$scrollAnimation ?? null;
        stop();
        resolve({
          destination: animation ? animation.to : null,
          startedAnimation: now !== null && now !== animation,
          rowsFromTop: session.documentToScreenRow(row, 0) - renderer.scrollTop / renderer.lineHeight,
        });
      };

      const stop = () => {
        clearTimeout(timer);
        session.off('changeScrollTop', onScroll);
        session.off('changeWrapLimit', beforeEditor);
        session.off('changeWrapLimit', afterEditor);
      };

      const timer = setTimeout(() => {
        stop();
        reject(new Error(toggled
          ? 'the editor did not re-wrap when the outline was toggled'
          : 'the scroll did not animate as far as the point to toggle the outline at'));
      }, 5000);

      session.on('changeWrapLimit', beforeEditor, true);
      session.on('changeWrapLimit', afterEditor);

      if (during === null) {
        toggle();
        return;
      }

      session.on('changeScrollTop', onScroll);
      if ('navigateTo' in during.start)
        rstudio.documents.open(during.start.navigateTo.path, { line: during.start.navigateTo.line });
      else
        editor.execCommand(during.start.aceCommand);
    }), { row: line - 1, during });
  });

  return { view, ...observed };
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

    // The outline is laid out after the navigation has scrolled.
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expect.poll(async () => (await readView(page, MIDDLE_LINE)).wrapLimit).toBe(narrow.wrapLimit);
    await expectLineNearTop(page, MIDDLE_LINE);
  });

  test('the line stays near the top when the editor narrows later', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    await toggleOutline(page, MIDDLE_LINE);
    await expectLineNearTop(page, MIDDLE_LINE);

    // and when it widens again
    await toggleOutline(page, MIDDLE_LINE);
    await expectLineNearTop(page, MIDDLE_LINE);
  });

  test('the line stays near the top when soft wrap is turned on', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    await documentOpen(page, file);
    const wrapped = await readView(page, MIDDLE_LINE);

    const unwrapped = await toggleSoftWrap(page, MIDDLE_LINE);
    // (one row a line, and the empty line that ends the file)
    expect(unwrapped.screenRows).toBe(LINE_COUNT + 1);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    // The editor is as wide as before, so lines wrap at the same column as
    // before: only the wrap mode changes.
    const rewrapped = await toggleSoftWrap(page, MIDDLE_LINE);
    expect(rewrapped.wrapLimit).toBe(wrapped.wrapLimit);
    expect(rewrapped.lineTop).toBeGreaterThan(unwrapped.lineTop);
    await expectLineNearTop(page, MIDDLE_LINE);
  });

  test('the line stays near the top when the navigation leaves the cursor behind', async ({
    rstudioPage: page,
  }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE, moveCursor: false });
    await expectLineNearTop(page, MIDDLE_LINE, { cursorLine: 1 });

    await toggleOutline(page, MIDDLE_LINE);
    await expectLineNearTop(page, MIDDLE_LINE, { cursorLine: 1 });
  });

  test('a column on a later row of a wrapped line stays near the top', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE, col: LATE_COLUMN });
    await expectLineNearTop(page, MIDDLE_LINE, { column: LATE_COLUMN });

    const atColumn = await readView(page, MIDDLE_LINE, LATE_COLUMN);
    const atLineStart = await readView(page, MIDDLE_LINE);
    expect(atColumn.lineTop).toBeGreaterThan(atLineStart.lineTop);

    await toggleOutline(page, MIDDLE_LINE);
    await expectLineNearTop(page, MIDDLE_LINE, { column: LATE_COLUMN });
  });

  test('a line at the end of the document stays in view when the editor narrows', async ({
    rstudioPage: page,
  }) => {
    // The last line can't be scrolled up to the usual offset: the view stops
    // at the document's end, short of the offset the navigation asked for.
    const file = await seedFile(page);
    await documentOpen(page, file, { line: LINE_COUNT });

    const atEnd = async () => {
      const view = await readView(page, LINE_COUNT);
      return { cursorLine: view.cursorLine, fromEnd: view.maxScrollTop - view.scrollTop };
    };
    await expect.poll(atEnd).toEqual({ cursorLine: LINE_COUNT, fromEnd: 0 });

    const wide = await readView(page, LINE_COUNT);
    expect(wide.lineTop - nearTopOffset(wide) * wide.lineHeight).toBeGreaterThan(wide.maxScrollTop);

    await toggleOutline(page, LINE_COUNT);
    await expect.poll(atEnd).toEqual({ cursorLine: LINE_COUNT, fromEnd: 0 });
  });

  // With scrolling past the end allowed, the last line can be scrolled to as
  // any other, and the offset a view ends at without it is one like any other.
  test('a view scrolled back to the end of the document is left where it is', async ({
    rstudioPage: page,
  }) => {
    const file = await seedFile(page);
    await setPref(page, 'scroll_past_end_of_document', true);
    try {
      await documentOpen(page, file, { line: LINE_COUNT });
      await expectLineNearTop(page, LINE_COUNT);

      const placed = await readView(page, LINE_COUNT);
      expect(placed.scrollTop).toBeGreaterThan(placed.maxScrollTop);
      await page.evaluate((scrollTop) => {
        window.rstudio!.documents.activeEditor()!.session.setScrollTop(scrollTop);
      }, placed.maxScrollTop);
      await expect.poll(async () => (await readView(page, LINE_COUNT)).scrollTop).toBe(placed.maxScrollTop);

      const narrow = await toggleOutline(page, LINE_COUNT);
      expect(rowsFromTop(narrow)).toBeGreaterThan(visibleRows(narrow));
    } finally {
      await clearPref(page, 'scroll_past_end_of_document');
    }
  });

  test('a view scrolled since the navigation is left where it is', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    // Narrowing the editor only moves the line further down, unless the
    // editor scrolls back to it.
    await wheelLineOutOfView(page, MIDDLE_LINE);

    // the editor scrolls back, if it does, as part of re-wrapping
    const narrow = await toggleOutline(page, MIDDLE_LINE);
    expect(rowsFromTop(narrow)).toBeGreaterThan(visibleRows(narrow));
  });

  test('a cursor moved since the navigation releases the line', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    // Down one screen row of the wrapped line: the cursor moves, the view
    // doesn't.
    const placed = await readView(page, MIDDLE_LINE);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => {
      const view = await readView(page, MIDDLE_LINE);
      return view.cursorLine !== placed.cursorLine || view.cursorColumn !== placed.cursorColumn;
    }).toBe(true);
    expect((await readView(page, MIDDLE_LINE)).scrollTop).toBe(placed.scrollTop);

    // (as before this change: Ace holds the scroll offset, and the line goes
    // out of view)
    const narrow = await toggleOutline(page, MIDDLE_LINE);
    expect(rowsFromTop(narrow)).toBeGreaterThan(visibleRows(narrow));
  });

  test('a navigation to the line the cursor is on brings it back near the top', async ({
    rstudioPage: page,
  }) => {
    const file = await seedFile(page);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    await wheelLineOutOfView(page, MIDDLE_LINE);
    await documentOpen(page, file, { line: MIDDLE_LINE });
    await expectLineNearTop(page, MIDDLE_LINE);

    await toggleOutline(page, MIDDLE_LINE);
    await expectLineNearTop(page, MIDDLE_LINE);
  });

  test('the line lands inside a view shorter than the usual offset', async ({ rstudioPage: page }) => {
    const file = await seedFile(page);
    const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

    // Shrink the window until the editor shows fewer rows than the offset.
    await documentOpen(page, file);
    let rows = visibleRows(await readView(page, MIDDLE_LINE));
    try {
      for (let height = originalSize.height; rows > NEAR_TOP_ROWS && height > 250; height -= 40) {
        await page.setViewportSize({ width: originalSize.width, height });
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

  // With smooth scrolling, a scroll is still on its way to its destination
  // for a few frames, during which the session reports offsets along the way.
  test.describe('with smooth scrolling', () => {
    test.beforeAll(async ({ rstudioPage: page }) => {
      await setPref(page, 'smooth_scrolling', true);
    });

    test.afterAll(async ({ rstudioPage: page }) => {
      await clearPref(page, 'smooth_scrolling');
    });

    test('a navigation still animating follows the line when the editor narrows', async ({
      rstudioPage: page,
    }) => {
      const file = await seedFile(page);
      await documentOpen(page, file);

      const rewrap = await toggleOutlineObserved(page, MIDDLE_LINE, {
        start: { navigateTo: { path: file, line: MIDDLE_LINE } },
        toggle: 'underWay',
      });
      expect(rewrap.destination).not.toBeNull();
      await expectLineNearTop(page, MIDDLE_LINE);
    });

    // An animation would run on for some frames, overriding a scroll the user
    // makes in the meantime.
    test('a navigation that has settled is corrected without animating', async ({
      rstudioPage: page,
    }) => {
      const file = await seedFile(page);
      await documentOpen(page, file, { line: MIDDLE_LINE });
      await expectLineNearTop(page, MIDDLE_LINE);
      await expect.poll(async () => (await readView(page, MIDDLE_LINE)).animating).toBe(false);

      const rewrap = await toggleOutlineObserved(page, MIDDLE_LINE);
      expect(rewrap).toMatchObject({
        destination: null,
        startedAnimation: false,
        rowsFromTop: nearTopOffset(rewrap.view),
      });
    });

    test('a navigation at the end of its animation follows the line when the editor narrows', async ({
      rstudioPage: page,
    }) => {
      const file = await seedFile(page);
      await documentOpen(page, file);

      const rewrap = await toggleOutlineObserved(page, MIDDLE_LINE, {
        start: { navigateTo: { path: file, line: MIDDLE_LINE } },
        toggle: 'atDestination',
      });

      // (Ace had yet to clear the finished animation away)
      expect(rewrap.destination).not.toBeNull();
      await expectLineNearTop(page, MIDDLE_LINE);

      // and the line is still followed once Ace has
      await expect.poll(async () => (await readView(page, MIDDLE_LINE)).animating).toBe(false);
      await toggleOutline(page, MIDDLE_LINE);
      await expectLineNearTop(page, MIDDLE_LINE);
    });

    test('an animated scroll under way since the navigation is left to finish', async ({
      rstudioPage: page,
    }) => {
      const file = await seedFile(page);
      await documentOpen(page, file, { line: MIDDLE_LINE });
      await expectLineNearTop(page, MIDDLE_LINE);
      await expect.poll(async () => (await readView(page, MIDDLE_LINE)).animating).toBe(false);

      // Paging the view scrolls it and leaves the cursor alone.
      const placed = await readView(page, MIDDLE_LINE);
      const rewrap = await toggleOutlineObserved(page, MIDDLE_LINE, {
        start: { aceCommand: 'pageup' },
        toggle: 'underWay',
      });

      expect(rewrap.destination).not.toBeNull();
      expect(rewrap.destination).toBeLessThan(placed.scrollTop);
      expect(rewrap.view.scrollTop).toBe(rewrap.destination);
    });
  });
});
