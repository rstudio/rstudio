// SAS files open as source, and an existing document can acquire a SAS
// outline without an edit to start the background tokenizer (#20038).

import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AceEditor } from '@pages/ace_editor.page';
import { SourcePane } from '@pages/source_pane.page';
import { executeCommand, isCommandEnabled } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { closeAndDeleteSandboxFiles, writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';

test.describe('SAS editor', () => {
  const sandbox = useSuiteSandbox();

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeAndDeleteSandboxFiles(page, sandbox.dir, ['sample.sas', 'data.csv', 'data.por', 'steps.txt']);
  });

  test('the Files pane opens SAS directly and offers to import data files', async ({ rstudioPage: page }) => {
    await new ConsolePaneActions(page).executeInConsole(
      'writeLines(c("data example;", "run;"), "sample.sas"); ' +
      'writeLines(c("a,b", "1,2"), "data.csv"); file.create("data.por"); .rs.api.filesPaneNavigate(getwd())',
      { wait: true },
    );
    await executeCommand(page, 'activateFiles');
    const files = page.locator('#rstudio_workbench_panel_files');
    await files.locator('div[title="sample.sas"]').click();
    await expect.poll(
      () => page.evaluate(() => window.rstudio?.documents.activeEditor()?.session.$mode?.$id),
      { timeout: TIMEOUTS.fileOpen },
    ).toBe('mode/sas');

    const editor = new AceEditor(page, '');
    const program = await editor.getValue();
    await editor.gotoLine(1);
    await editor.focus();
    await executeCommand(page, 'commentUncomment');
    expect(await editor.getLine(0)).toBe('/*data example;*/');
    await executeCommand(page, 'commentUncomment');
    expect(await editor.getValue()).toBe(program);

    for (const file of ['data.csv', 'data.por']) {
      await files.locator(`div[title="${file}"]`).click();
      const menu = page.getByRole('menuitem', { name: 'Import Dataset...' });
      await expect(menu).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  });

  test('choosing SAS builds the outline of an unedited document', async ({ rstudioPage: page }) => {
    await writeAndOpenFile(page, sandbox.dir, 'steps.txt', 'data sample;\nx=1;\nrun;\nproc print;\nrun;\n');
    const footer = new SourcePane(page).footerTable;
    await footer.getByText('Text file', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'SAS', exact: true }).click();
    await expect.poll(() => isCommandEnabled(page, 'toggleDocumentOutline')).toBe(true);
    await executeCommand(page, 'toggleDocumentOutline');

    // Calling getScopeTree() here would build the tree synchronously and
    // hide a missing notification to the outline widget.
    await expect(page.getByRole('treeitem', { name: 'data sample', exact: true })).toBeVisible();
    await expect(page.getByRole('treeitem', { name: 'proc print', exact: true })).toBeVisible();
  });
});
