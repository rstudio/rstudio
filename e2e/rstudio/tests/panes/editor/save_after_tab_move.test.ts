// With an external formatter and "Reformat documents on save" on, a save waits
// for the formatter. If the tab is moved to another window or source column in
// the meantime, the editor it left behind still finishes that save, and must not
// undo what has been saved from the new editor since (#20123).

import * as fs from 'node:fs';
import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { executeInConsole } from '@pages/console_pane.page';
import { clearPref, documentOpen, executeCommand, resetSourcePaneState, setPref } from '@utils/commands';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { rPathLiteral } from '@utils/r';
import { waitForRpcResponse } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';
import { SOURCE_WINDOW_URL, closeSourceWindows } from '@utils/source-windows';

const MAIN_COLUMN = '#rstudio_Source_pane';
const EXTRA_COLUMN = '[id^="rstudio_Source"][id$="_pane"]:not(#rstudio_Source_pane)';
const SELECTED_TAB = "[class*='PanelTab-selected']";

interface PendingSave {
  file: string;
  /** Let the formatter go, so that the save goes on. */
  finish: () => Promise<void>;
}

/** Whether a save_document_diff request saves to the file, rather than only backing the document up. */
function isFileSave(request: Request): boolean {
  return (request.postDataJSON() as { params: unknown[] }).params[1] !== null;
}

/** Type at the end of the document shown in `pane`. */
async function append(page: Page, pane: Locator, text: string): Promise<void> {
  await pane.locator('.ace_content:visible').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type(text);
}

/** The selected tab's unsaved marker, which is in the page even when it is not shown. */
function unsavedMarker(pane: Locator): Locator {
  return pane.locator(SELECTED_TAB).getByText('*', { exact: true });
}

test.describe('Moving a tab while its save waits for the formatter (#20123)', { tag: ['@serial'] }, () => {
  const sandbox = useSuiteSandbox();

  test.afterEach(async ({ rstudioPage: page }) => {
    for (const pref of ['reformat_on_save', 'code_formatter', 'code_formatter_external_command'])
      await clearPref(page, pref);
    await closeSourceWindows(page);
    await resetSourcePaneState(page);
  });

  const read = (path: string): string => fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

  /**
   * Open `name`, edit it, and save it with a formatter that runs until it is
   * let go. Only that first run waits, so that later saves go straight through.
   */
  async function saveWithSlowFormatter(page: Page, name: string): Promise<PendingSave> {
    const started = `${sandbox.dir}/${name}.started`;
    const finished = `${name}.finished`;
    const script = heredoc`
      path <- commandArgs(TRUE)[[1]]
      if (!file.exists(${rPathLiteral(started)})) {
        file.create(${rPathLiteral(started)})
        deadline <- Sys.time() + 60
        while (!file.exists(${rPathLiteral(`${sandbox.dir}/${finished}`)}) && Sys.time() < deadline)
          Sys.sleep(0.05)
      }
      writeLines(gsub("1+1", "1 + 1", readLines(path), fixed = TRUE), path)
    `;
    const formatter = await seedSandboxFile(page, sandbox.dir, `${name}.formatter.R`, script);

    await setPref(page, 'reformat_on_save', true);
    await setPref(page, 'code_formatter', 'external');
    await executeInConsole(
      page,
      '.rs.api.writeRStudioPreference("code_formatter_external_command", ' +
        `sprintf('"%s" --vanilla "%s"', file.path(R.home("bin"), "Rscript"), ${rPathLiteral(formatter)}))`,
    );

    const file = await seedSandboxFile(page, sandbox.dir, name, 'x <- 1+1\n');
    await documentOpen(page, file);
    await append(page, page.locator(MAIN_COLUMN), '# first edit\n');
    await executeCommand(page, 'saveSourceDoc');
    await expect.poll(() => fs.existsSync(started), { timeout: TIMEOUTS.fileOpen }).toBe(true);

    return {
      file,
      finish: async () => {
        await seedSandboxFile(page, sandbox.dir, finished, '');
      },
    };
  }

  /** Pop the active document out, returning its new window. */
  async function popOut(page: Page, name: string): Promise<Page> {
    const detached = page.context().waitForEvent('page');
    await executeCommand(page, 'popoutDoc');
    const satellite = await detached;
    await satellite.waitForURL(SOURCE_WINDOW_URL);
    await expect(satellite.locator(SELECTED_TAB)).toContainText(name, { timeout: TIMEOUTS.fileOpen });
    return satellite;
  }

  /**
   * Save another edit from `pane`, in the window `target`, where the document
   * is now. Then let the first save go on, and check that it changes nothing.
   */
  async function expectNewerSaveKept(
    page: Page,
    target: Page,
    pane: Locator,
    { file, finish }: PendingSave,
  ): Promise<void> {
    const newer = 'x <- 1 + 1\n# first edit\n# second edit\n';
    await append(target, pane, '# second edit\n');
    await target.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => read(file), { timeout: TIMEOUTS.fileOpen }).toBe(newer);
    await expect(unsavedMarker(pane)).toBeHidden();

    // A popped-out window sends its requests through the main one, so `page`
    // sees those of either editor. By now only the first save is left.
    const firstSave = waitForRpcResponse(page, 'save_document_diff', { request: isFileSave });
    await finish();
    await firstSave;

    await expectHoldsFor(TIMEOUTS.settleDelay, async () => {
      expect(read(file)).toBe(newer);
    });
    await expect(unsavedMarker(pane)).toBeHidden();
  }

  test('keeps a newer save made in a popped-out window', async ({ rstudioPage: page }) => {
    const name = 'move_popout.R';
    const save = await saveWithSlowFormatter(page, name);
    const satellite = await popOut(page, name);

    await expectNewerSaveKept(page, satellite, satellite.locator('body'), save);
  });

  // On Desktop, the end of a drag also looks at where the real mouse cursor is.
  test('keeps a newer save made in another source column', { tag: ['@server_only'] }, async ({ rstudioPage: page }) => {
    const extraColumn = page.locator(EXTRA_COLUMN);
    await executeCommand(page, 'newSourceColumn');
    await expect(extraColumn.locator('.ace_editor')).toHaveCount(1);
    await page.locator(`${MAIN_COLUMN} .ace_content`).click();

    const name = 'move_column.R';
    const save = await saveWithSlowFormatter(page, name);
    await page.locator(`${MAIN_COLUMN} ${SELECTED_TAB}`).dragTo(extraColumn.locator(SELECTED_TAB));
    await expect(extraColumn.locator(SELECTED_TAB)).toContainText(name, { timeout: TIMEOUTS.fileOpen });

    await expectNewerSaveKept(page, page, extraColumn, save);
  });

  test('still finishes the save when there is no newer one', async ({ rstudioPage: page }) => {
    const name = 'move_only.R';
    const { file, finish } = await saveWithSlowFormatter(page, name);
    await popOut(page, name);

    await finish();
    await expect.poll(() => read(file), { timeout: TIMEOUTS.fileOpen }).toBe('x <- 1 + 1\n# first edit\n');
  });
});
