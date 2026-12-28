// Changing a document's Markdown format in the visual editor shows a warning bar
// whose Reload Now link replaces the editor with one for the new format.

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';

// One file per test: a file reopens in visual mode, where the format could be
// changed before the document has finished loading.
const FILES = ['visual_mode_reload.md', 'visual_mode_reload_focus.md'];

function content(mode: string): string {
  return `title: Reload\neditor_options:\n  markdown:\n    mode: ${mode}`;
}

function reloadLink(page: Page): Locator {
  return page.getByRole('link', { name: 'Reload Now' });
}

test.describe('Visual editor format reload', () => {
  const sandbox = useSuiteSandbox();

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, FILES);
  });

  // Opens a document in the visual editor and changes its Markdown format there.
  // Returns the visual editor, marked so that its replacement can be told apart.
  async function changeFormat(page: Page, file: string): Promise<Locator> {
    await writeAndOpenFile(
      page, sandbox.dir, file, `---\n${content('markdown')}\n---\n\nSome text.\n`);
    const sourceActions = new SourcePaneActions(page, new ConsolePaneActions(page));
    await sourceActions.ensureVisualMode();

    const editor = page.locator('.ProseMirror:visible');
    await AceEditor.visualModeChunk(page, 'title: Reload', editor)
      .setValue(`---\n${content('gfm')}\n---`);
    await expect(reloadLink(page)).toBeVisible({ timeout: 30000 });

    await editor.evaluate((el) => el.setAttribute('data-e2e-original', ''));
    return editor;
  }

  async function expectReloaded(page: Page, editor: Locator): Promise<void> {
    await expect(page.locator('[data-e2e-original]')).toHaveCount(0, { timeout: 30000 });
    await expect(editor).toContainText('Some text.', { timeout: 30000 });
  }

  test('Reload Now moves focus to the reloaded editor', async ({ rstudioPage: page }) => {
    const editor = await changeFormat(page, FILES[0]);
    await reloadLink(page).focus();
    await page.keyboard.press('Enter');

    await expectReloaded(page, editor);
    await expect
      .poll(() => editor.evaluate((el) => el.contains(document.activeElement)))
      .toBe(true);
  });

  test('Reload Now leaves focus alone if it moves during the reload',
    async ({ rstudioPage: page }) => {
      const editor = await changeFormat(page, FILES[1]);

      // In one task, so that the move comes before the reload can finish.
      await reloadLink(page).evaluate((link) => {
        (link as HTMLElement).click();
        document.querySelector<HTMLElement>('#rstudio_console_input .ace_text-input')!.focus();
      });

      // The reload takes focus, if it does, as it shows the new editor.
      await expectReloaded(page, editor);
      await expect(page.locator('#rstudio_console_input .ace_text-input')).toBeFocused();
    });
});
