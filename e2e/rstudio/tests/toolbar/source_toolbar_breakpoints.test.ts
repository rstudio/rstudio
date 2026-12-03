// Source editor toolbar: as its column narrows, the toolbar gives up width
// (buttons, then labels) until its controls fit, rather than at fixed widths
// that cannot anticipate what a document's toolbar holds. No control may be
// pushed past the toolbar's right edge, widening it again brings back what it
// gave up, and a control that widens later on is fitted too.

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
const REFIT_QMD_FILE = 'breakpoints-refit.qmd';
const QMD_CONTENT = '---\ntitle: "Breakpoints"\n---\n\n## One\n\n```{r}\n1 + 1\n```\n';

async function splitterCenter(page: Page): Promise<{ left: number; x: number; y: number }> {
  const box = await page.locator(MIDDLE_COLUMN_SPLITTER).boundingBox();
  if (!box)
    throw new Error('Middle column splitter has no bounding box; is it rendered?');
  return { left: box.x, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Drags the splitter, the right edge of the column the Source pane is in, by
// what the toolbar is short of the width; again if a drag doesn't take, as one
// made while the IDE is still settling can be undone.
async function dragToolbarTo(page: Page, width: number): Promise<void> {
  await expect(async () => {
    const center = await splitterCenter(page);
    await dragSplitterTo(page, center, center.x + (width - (await toolbarWidth(page))));
    expect(Math.abs((await toolbarWidth(page)) - width)).toBeLessThanOrEqual(2);
  }).toPass({ timeout: 10000 });
}

async function clippedControls(page: Page): Promise<string[]> {
  return (await toolbarControls(page))
    .filter((control) => control.clipped)
    .map((control) => control.name);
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

// Selecting a tab fits its toolbar in a deferred command, so read the controls
// once two reads agree; not once none is clipped, as a toolbar in a narrow
// column can have nothing left to give up.
async function settledControlNames(page: Page): Promise<string[]> {
  let last: string[] | null = null;
  await expect.poll(async () => {
    const names = (await toolbarControls(page)).map((control) => control.name);
    const settled = JSON.stringify(names) === JSON.stringify(last);
    last = names;
    return settled;
  }).toBe(true);
  return last ?? [];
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
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [R_FILE, QMD_FILE, REFIT_QMD_FILE]);
  });

  test('the toolbar fits its controls as it narrows, and restores them as it widens', async ({
    rstudioPage: page,
  }) => {
    await writeAndOpenFile(page, sandbox.dir, R_FILE, 'x <- 1\n');
    await writeAndOpenFile(page, sandbox.dir, QMD_FILE, QMD_CONTENT);

    const home = await splitterCenter(page);

    try {
      // Each document's tab is selected once, before its toolbar is resized:
      // activating a tab fits its toolbar too, which would hide a toolbar
      // that resizing left clipped.
      for (const file of [R_FILE, QMD_FILE]) {
        await selectTab(page, file);
        const startControls = await settledControlNames(page);

        for (const width of TARGET_WIDTHS) {
          await dragToolbarTo(page, width);
          await expect.poll(async () => clippedControls(page), { message: `${file} at ${width}px` })
            .toEqual([]);
        }

        await dragSplitterTo(page, await splitterCenter(page), home.x);
        await expect.poll(async () => (await toolbarControls(page)).map((control) => control.name),
          { message: `${file} back at its starting width` })
          .toEqual(startControls);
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

  test('a control that widens after the toolbar is fitted is fitted again', async ({
    rstudioPage: page,
  }) => {
    await writeAndOpenFile(page, sandbox.dir, REFIT_QMD_FILE, QMD_CONTENT);
    await selectTab(page, REFIT_QMD_FILE);

    const home = await splitterCenter(page);
    try {
      await dragToolbarTo(page, 512);
      await expect.poll(async () => clippedControls(page)).toEqual([]);

      // Show the labels the fit hid, as a document's state changing can (a
      // YAML edit restores Render's, a running Shiny app relabels Run App),
      // with no resize to prompt a refit.
      const shown = await page.locator(EDITOR_TOOLBAR).locator('visible=true').evaluate((toolbar) => {
        const hidden = [...toolbar.querySelectorAll<HTMLElement>('button *, [role="button"] *')]
          .filter((label) => label.style.display === 'none' && label.textContent?.trim()
            && label.closest<HTMLElement>('button, [role="button"]')?.offsetWidth);
        hidden.forEach((label) => { label.style.display = 'block'; });
        return hidden.length;
      });
      expect(shown, 'labels the fit hid at 512px').toBeGreaterThan(0);
      await expect.poll(async () => clippedControls(page), { message: 'after labels widened' })
        .toEqual([]);
    } finally {
      await page.mouse.up();
      await dragSplitterTo(page, await splitterCenter(page), home.x);
    }
    await expect.poll(async () => Math.abs((await splitterCenter(page)).left - home.left))
      .toBeLessThanOrEqual(2);
  });
});
