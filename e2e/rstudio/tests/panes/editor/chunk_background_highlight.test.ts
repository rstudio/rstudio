// The background highlight behind code chunks (the "Highlight code chunks"
// preference) has to follow edits. One command can make several separate
// document changes before the highlighter next runs -- moving lines is a
// removal plus an insertion, and typing with several cursors is one change
// per cursor -- and every row those changes touch must end up highlighted,
// or not, as a fresh pass over the document would have it (#20073).

import { test, expect } from '@fixtures/rstudio.fixture';
import { Page } from '@playwright/test';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { executeCommand } from '@utils/commands';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';
import { heredoc } from '@utils/heredoc';

const FILE = 'chunk_background_highlight.Rmd';

const fence = '```';

// rows:  0-2 front matter, 3 blank, 4 text, 5 blank, 6-11 chunk, 12 blank, 13-14 text
const CONTENT = heredoc`
  ---
  title: Chunk background highlight
  ---

  Some text.

  ${fence}{r}
  a <- 1
  b <- 2
  c <- 3
  d <- 4
  ${fence}

  More text.
  The end.
`;

const CHUNK_ROWS = [6, 7, 8, 9, 10, 11];

// Rows carrying the chunk background, in order.
async function highlightedRows(editor: AceEditor): Promise<number[]> {
  const markers = await editor.getMarkers();
  return markers
    .filter((m) => /background_highlight/.test(m.clazz))
    .map((m) => m.range?.start.row ?? -1)
    .sort((a, b) => a - b);
}

// Open FILE with `content` and focus the source editor once `rows` have their
// highlight, so a later mismatch is down to the edit under test.
async function openDocument(
  page: Page,
  dir: string,
  content = CONTENT,
  rows = CHUNK_ROWS,
): Promise<AceEditor> {
  await writeAndOpenFile(page, dir, FILE, content);

  const editor = new AceEditor(page, '');
  await expect.poll(() => editor.getValue()).toBe(content);
  await expect.poll(() => highlightedRows(editor)).toEqual(rows);

  await executeCommand(page, 'activateSource');
  return editor;
}

// Resolves once the highlighter has processed the edits made so far. An edit
// queues the highlighter on a zero-delay timer, and timers with equal delays
// fire in the order they were queued, so one queued now fires after it. Needed
// before asserting that an edit left the highlight as it was: that assertion
// would otherwise also hold of the rows the highlighter hasn't revisited yet.
// Only good for documents the highlighter covers in one pass (under 200 rows).
async function highlighterRan(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

test.describe('Chunk background highlight', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterEach(async ({ rstudioPage: page }) => {
    // leave multi-select mode before the buffer is closed out from under it
    await page.keyboard.press('Escape');
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [FILE]);
  });

  test('moving a line down within a chunk keeps the chunk highlighted', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    await editor.gotoLine(8);
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => editor.getLine(8)).toBe('a <- 1');
    await highlighterRan(page);

    await expect.poll(() => highlightedRows(editor)).toEqual(CHUNK_ROWS);
  });

  test('moving several lines down within a chunk keeps the chunk highlighted', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    // a selection ending at column 0 wouldn't take its last row along
    await editor.gotoLine(8, 2);
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => editor.getLine(7)).toBe('c <- 3');
    await highlighterRan(page);

    await expect.poll(() => highlightedRows(editor)).toEqual(CHUNK_ROWS);
  });

  test('moving a line down above a chunk keeps the chunk header highlighted', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    await editor.gotoLine(5);
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => editor.getLine(5)).toBe('Some text.');
    await highlighterRan(page);

    await expect.poll(() => highlightedRows(editor)).toEqual(CHUNK_ROWS);
  });

  test('moving a line up within a chunk keeps the chunk highlighted', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    await editor.gotoLine(10);
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(() => editor.getLine(8)).toBe('c <- 3');
    await highlighterRan(page);

    await expect.poll(() => highlightedRows(editor)).toEqual(CHUNK_ROWS);
  });

  test('typing at cursors on separate chunk lines keeps the chunk highlighted', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    await editor.gotoLine(8);
    await editor.addCursor(10);
    await page.keyboard.type('x');
    await expect.poll(() => editor.getLine(7)).toBe('xa <- 1');
    await expect.poll(() => editor.getLine(10)).toBe('xd <- 4');
    await highlighterRan(page);

    await expect.poll(() => highlightedRows(editor)).toEqual(CHUNK_ROWS);
  });

  test('deleting a chunk line and its closing fence together highlights the text that follows', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    await editor.gotoLine(8);
    await editor.addCursor(11);
    await page.keyboard.press('ControlOrMeta+d');
    await expect.poll(() => editor.getLine(10)).toBe('');

    // with its closing fence gone, the chunk runs to the end of the document
    const rowCount = (await editor.getValue()).split('\n').length;
    const expected = Array.from({ length: rowCount - 6 }, (_, i) => 6 + i);
    await expect.poll(() => highlightedRows(editor)).toEqual(expected);
  });

  test('deleting a line of text and a later closing fence together highlights the text that follows', async ({ rstudioPage: page }) => {
    const editor = await openDocument(page, sandbox.dir);

    // the first cursor is far enough above the chunk that the rows between
    // the two deletions, the chunk header among them, keep their cached state
    await editor.gotoLine(4);
    await editor.addCursor(11);
    await page.keyboard.press('ControlOrMeta+d');
    await expect.poll(() => editor.getLine(3)).toBe('Some text.');
    await expect.poll(() => editor.getLine(10)).toBe('');

    // the chunk, now on rows 5-9, runs to the end of the document
    const rowCount = (await editor.getValue()).split('\n').length;
    const expected = Array.from({ length: rowCount - 5 }, (_, i) => 5 + i);
    await expect.poll(() => highlightedRows(editor)).toEqual(expected);
  });

  test('a change to a long chunk\'s opening fence reaches its closing fence', async ({ rstudioPage: page }) => {
    // longer than the 200 rows the highlighter handles per pass, so the change
    // has to carry over from one pass to the next
    const body = Array.from({ length: 230 }, (_, i) => `x${i} <- ${i}`);
    const content = ['````{r}', ...body, '````', '', 'After the chunk.'].join('\n');
    const chunkRows = Array.from({ length: 232 }, (_, i) => i);
    const editor = await openDocument(page, sandbox.dir, content, chunkRows);

    // with a three-backtick opening fence, the four-backtick line no longer
    // closes the chunk, which then runs to the end of the document
    await editor.gotoLine(1);
    await page.keyboard.press('Delete');
    await expect.poll(() => editor.getLine(0)).toBe('```{r}');

    const allRows = Array.from({ length: 234 }, (_, i) => i);
    await expect.poll(() => highlightedRows(editor)).toEqual(allRows);
  });

  test('an edit made while a fence change is still spreading through a long chunk does not cut it short', async ({ rstudioPage: page }) => {
    const body = Array.from({ length: 230 }, (_, i) => `x${i} <- ${i}`);
    const content = ['```{r}', ...body, '```', '', 'After the chunk.'].join('\n');
    const chunkRows = Array.from({ length: 232 }, (_, i) => i);
    const editor = await openDocument(page, sandbox.dir, content, chunkRows);

    // the first edit lengthens the opening fence, so the three-backtick line
    // no longer closes the chunk. the second lands on the next row once the
    // highlighter has handled the first 200 rows and before it continues
    await editor.insertAcrossTimerTicks([
      { row: 0, column: 0, text: '`' },
      { row: 1, column: 0, text: 'y' },
    ]);
    await expect.poll(() => editor.getLine(0)).toBe('````{r}');
    await expect.poll(() => editor.getLine(1)).toBe('yx0 <- 0');

    const allRows = Array.from({ length: 234 }, (_, i) => i);
    await expect.poll(() => highlightedRows(editor)).toEqual(allRows);
  });
});
