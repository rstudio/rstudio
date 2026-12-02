// Source editor toolbar: as its column narrows, the toolbar gives up width
// (buttons, then labels) until its controls fit, rather than at fixed widths
// that cannot anticipate what a document's toolbar holds. No control may be
// pushed past the toolbar's right edge, and widening it again brings back what
// it gave up.

import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { closeAndDeleteSandboxFiles, writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';

const MIDDLE_COLUMN_SPLITTER = '#rstudio_middle_column_splitter';
const EDITOR_TOOLBAR = '[role="toolbar"][aria-label="Code Editor Tab"]';

// Widths a few pixels into where fixed breakpoints left a control clipped
// (#19786's fixed widths: the split editor button at 660px and 610px in a
// Quarto document, the outline button at 510px in an R script). All are wide
// enough to fit: below about 450px a toolbar may have nothing left to give up.
const TARGET_WIDTHS = [662, 612, 512];

const R_FILE = 'breakpoints.R';
const QMD_FILE = 'breakpoints.qmd';
const QMD_CONTENT = '---\ntitle: "Breakpoints"\n---\n\n## One\n\n```{r}\n1 + 1\n```\n';

async function splitterCenter(page: Page): Promise<{ left: number; x: number; y: number }> {
  const box = await page.locator(MIDDLE_COLUMN_SPLITTER).boundingBox();
  if (!box)
    throw new Error('Middle column splitter has no bounding box; is it rendered?');
  return { left: box.x, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function toolbarWidth(page: Page): Promise<number> {
  return (await page.locator(EDITOR_TOOLBAR).locator('visible=true').boundingBox())?.width ?? 0;
}

async function dragSplitterTo(page: Page, from: { x: number; y: number }, x: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(x, from.y, { steps: 10 });
  await page.mouse.up();
}

// The shown toolbar's visible controls, each named with any label it shows,
// and whether it ends past the toolbar's right edge, which clips it.
async function toolbarControls(page: Page): Promise<{ name: string; clipped: boolean }[]> {
  return page.locator(EDITOR_TOOLBAR).locator('visible=true').evaluate((toolbar) => {
    const right = toolbar.getBoundingClientRect().right;
    const controls = toolbar.querySelectorAll<HTMLElement>(
      '[role="button"], button, input, .gwt-Label');
    return [...controls]
      .filter((control) => control.offsetWidth > 0)
      .map((control) => ({
        name: [control.getAttribute('aria-label') ?? control.title, control.innerText.trim()]
          .filter((part) => part)
          .join(' / '),
        clipped: control.getBoundingClientRect().right > right + 1,
      }));
  });
}

async function selectTab(page: Page, fileName: string): Promise<void> {
  await page.locator('[role="tab"]', { hasText: fileName }).click();
  await expect(page.locator('[role="tab"][aria-selected="true"]', { hasText: fileName }))
    .toBeVisible();
}

test.describe('Source toolbar breakpoints', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [R_FILE, QMD_FILE]);
  });

  test('the toolbar fits its controls as it narrows, and restores them as it widens', async ({
    rstudioPage: page,
  }) => {
    await writeAndOpenFile(page, sandbox.dir, R_FILE, 'x <- 1\n');
    await writeAndOpenFile(page, sandbox.dir, QMD_FILE, QMD_CONTENT);

    const home = await splitterCenter(page);
    const startWidth = await toolbarWidth(page);
    const startControls: Record<string, string[]> = {};
    for (const file of [R_FILE, QMD_FILE]) {
      await selectTab(page, file);
      startControls[file] = (await toolbarControls(page)).map((control) => control.name);
    }

    try {
      for (const width of TARGET_WIDTHS) {
        // The splitter is the right edge of the column the Source pane is in.
        await dragSplitterTo(page, await splitterCenter(page), home.x + (width - startWidth));
        await expect.poll(async () => Math.abs((await toolbarWidth(page)) - width))
          .toBeLessThanOrEqual(1);

        for (const file of [R_FILE, QMD_FILE]) {
          await selectTab(page, file);
          await expect.poll(async () => (await toolbarControls(page))
            .filter((control) => control.clipped)
            .map((control) => control.name), { message: `${file} at ${width}px` })
            .toEqual([]);
        }
      }

      await dragSplitterTo(page, await splitterCenter(page), home.x);
      for (const file of [R_FILE, QMD_FILE]) {
        await selectTab(page, file);
        await expect.poll(async () => (await toolbarControls(page)).map((control) => control.name),
          { message: `${file} back at its starting width` })
          .toEqual(startControls[file]);
      }
    } finally {
      // A custom layout outlives the test, so put the splitter back. Checking
      // that here would replace a failure from the try block with its own.
      await page.mouse.up();
      await dragSplitterTo(page, await splitterCenter(page), home.x);
    }
    await expect.poll(async () => Math.abs((await splitterCenter(page)).left - home.left))
      .toBeLessThanOrEqual(2);
  });
});
