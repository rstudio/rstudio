// Environment pane: the Import Dataset menu button keeps its accessible name
// when a narrow pane hides its label (#19786). Between 325px and 370px the
// toolbar showed the button's icon alone, with no name for screen readers.

import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';

import { executeCommand } from '@utils/commands';

const ENVIRONMENT_PANEL = '#rstudio_workbench_panel_environment';
const IMPORT_BUTTON = `${ENVIRONMENT_PANEL} [id^="rstudio_mb_import_dataset"]`;
const MIDDLE_COLUMN_SPLITTER = '#rstudio_middle_column_splitter';

// Inside the range EnvironmentPane.manageToolbarSizes hides the label in
const NARROW_WIDTH = 345;

async function splitterCenter(page: Page): Promise<{ left: number; x: number; y: number }> {
  const box = await page.locator(MIDDLE_COLUMN_SPLITTER).boundingBox();
  if (!box)
    throw new Error('Middle column splitter has no bounding box; is it rendered?');
  return { left: box.x, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function environmentWidth(page: Page): Promise<number> {
  return (await page.locator(ENVIRONMENT_PANEL).boundingBox())?.width ?? 0;
}

async function dragSplitterTo(page: Page, from: { x: number; y: number }, x: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(x, from.y, { steps: 10 });
  await page.mouse.up();
}

test.describe('Environment pane narrow toolbar (#19786)', () => {
  test('the Import Dataset button keeps its name when its label is hidden', async ({
    rstudioPage: page,
  }) => {
    await executeCommand(page, 'activateEnvironment');
    const importButton = page.locator(IMPORT_BUTTON).locator('visible=true');
    await expect(importButton).toHaveAccessibleName('Import Dataset');

    const home = await splitterCenter(page);
    const startWidth = await environmentWidth(page);
    expect(startWidth, 'the Environment pane has to start wider than the label').toBeGreaterThan(400);

    try {
      // Dragging the splitter right narrows the column the pane is in.
      await dragSplitterTo(page, home, home.x + (startWidth - NARROW_WIDTH));
      await expect.poll(() => environmentWidth(page)).toBeLessThan(370);
      expect(await environmentWidth(page)).toBeGreaterThan(325);

      await expect(importButton.getByText('Import Dataset')).toBeHidden();
      await expect(importButton).toHaveAccessibleName('Import Dataset');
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
