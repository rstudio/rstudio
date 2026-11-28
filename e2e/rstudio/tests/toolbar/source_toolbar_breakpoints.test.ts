// Source editor toolbar: a split button's 24px menu half moves the toolbar's
// width breakpoints only when the toolbar shows one (#19786). At 600px a C++
// file's toolbar, which has none, keeps the split editor button; an R
// script's, with its Source options half, drops it.

import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';

import { ConsolePaneActions } from '@actions/console_pane.actions';
import { closeAndDeleteSandboxFiles, writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';

const MIDDLE_COLUMN_SPLITTER = '#rstudio_middle_column_splitter';
const EDITOR_TOOLBAR = '[role="toolbar"][aria-label="Code Editor Tab"]';
const SPLIT_EDITOR = 'Toggle the second view of this document';

// TextEditingTargetWidget.manageToolbarSizes shows the split editor button
// from 590px, or from 610px on a toolbar with a menu half.
const TARGET_WIDTH = 600;

const CPP_FILE = 'breakpoints.cpp';
const R_FILE = 'breakpoints.R';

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

test.describe('Source toolbar breakpoints (#19786)', () => {
  const sandbox = useSuiteSandbox();

  test.beforeAll(async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).resetSourcePane();
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [CPP_FILE, R_FILE]);
  });

  test('only a toolbar with a menu half drops the split editor button sooner', async ({
    rstudioPage: page,
  }) => {
    await writeAndOpenFile(page, sandbox.dir, R_FILE, 'x <- 1\n');
    await writeAndOpenFile(page, sandbox.dir, CPP_FILE, 'int x = 1;\n');
    const splitEditor = page.locator(EDITOR_TOOLBAR).locator('visible=true')
      .getByRole('button', { name: SPLIT_EDITOR });

    const home = await splitterCenter(page);
    const startWidth = await toolbarWidth(page);

    try {
      // The splitter is the right edge of the column the Source pane is in;
      // both breakpoints are 10px away.
      await dragSplitterTo(page, home, home.x + (TARGET_WIDTH - startWidth));
      await expect.poll(async () => Math.abs((await toolbarWidth(page)) - TARGET_WIDTH))
        .toBeLessThanOrEqual(8);

      await expect(splitEditor).toBeVisible();

      await page.locator('[role="tab"]', { hasText: R_FILE }).click();
      await expect(splitEditor).toBeHidden();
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
