// Changing a document's Markdown format in the visual editor shows a warning bar
// whose Reload Now link replaces the editor with one for the new format.

import { test, expect } from '@fixtures/rstudio.fixture';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { useSuiteSandbox } from '@utils/sandbox';
import { writeAndOpenFile, closeAndDeleteSandboxFiles } from '@utils/files';

const FILE = 'visual_mode_reload.md';

function content(mode: string): string {
  return `title: Reload\neditor_options:\n  markdown:\n    mode: ${mode}`;
}

test.describe('Visual editor format reload', () => {
  const sandbox = useSuiteSandbox();

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, [FILE]);
  });

  test('Reload Now moves focus to the reloaded editor', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(
      page, sandbox.dir, FILE, `---\n${content('markdown')}\n---\n\nSome text.\n`);
    const sourceActions = new SourcePaneActions(page, new ConsolePaneActions(page));
    await sourceActions.ensureVisualMode();

    const editor = page.locator('.ProseMirror:visible');
    await editor.locator('.ace_editor').first().evaluate((el, yaml) => {
      (el as unknown as { env: { editor: { setValue(v: string): void } } }).env.editor.setValue(yaml);
    }, `---\n${content('gfm')}\n---`);

    const reload = page.getByRole('link', { name: 'Reload Now' });
    await expect(reload).toBeVisible({ timeout: 30000 });

    // The mark goes away with the editor being replaced.
    await editor.evaluate((el) => el.setAttribute('data-e2e-original', ''));
    await reload.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-e2e-original]')).toHaveCount(0, { timeout: 30000 });

    await expect(editor).toBeVisible({ timeout: 30000 });
    await expect(editor).toContainText('Some text.');
    await expect
      .poll(() => editor.evaluate((el) => el.contains(document.activeElement)))
      .toBe(true);
  });
});
