import type { Page, Request } from 'playwright';
import { test, expect } from '@fixtures/rstudio.fixture';
import { TIMEOUTS, sleep, CODE_SUGGESTION_PROVIDERS } from '@utils/constants';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { AssistantOptionsActions } from '@actions/assistant_options.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { SourcePane } from '@pages/source_pane.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { resetSourcePaneState, setPref } from '@utils/commands';
import {
  failUnlessAiServiceGone,
  hasAiCredentials,
  requireAiCredentials,
  skipForAiServiceFailure,
  type AIProvider,
} from '@utils/ai-credentials';
import { AssistantRequestWatcher, slowAssistantReason } from '@utils/assistant-requests';

for (const [key, provider] of Object.entries(CODE_SUGGESTION_PROVIDERS)) {
  test.describe(provider, { tag: ['@ai'] }, () => {
    const aiProvider: AIProvider = key === 'copilot' ? 'copilot' : 'positai';
    requireAiCredentials(test, aiProvider);

    // Sets cwd to a per-spec sandbox; relative paths used by createAndOpenFile
    // and closeSourceAndDeleteFile land there.
    useSuiteSandbox();
    const prefix = provider.toLowerCase().replace(/\s+/g, '_');

    let consoleActions: ConsolePaneActions;
    let assistantActions: AssistantOptionsActions;
    let sourceActions: SourcePaneActions;
    let sourcePane: SourcePane;
    let assistantRequests: AssistantRequestWatcher | undefined;

    // Puts the cursor on a fresh line at the end of the file, types the
    // trigger text, then clears any Ace autocomplete popup so the ghost-text
    // assertion that follows isn't racing it.
    //
    // Deliberately NOT sourcePane.contentPane.click(). Playwright clicks the
    // centre of the element's box after clipping it to the viewport, and Ace
    // sizes .ace_content's HEIGHT from the viewport -- minHeight is
    // scrollerHeight plus a couple of line heights (ace-uncompressed.js, the
    // $computeLayerConfig path) -- so which ROW that centre lands on moves with
    // the window height. Width is document-derived (the longest line), so the
    // column does not vary between engines; the row does.
    //
    // Observed on the server engine: the click landed on a content row and the
    // trigger text split an existing statement, leaving a syntactically broken
    // line that the model declined to complete, so the tests waited out the
    // full ghost-text timeout for a suggestion that was never coming. The
    // likely reason desktop passed is that its taller window put the same
    // click past the last row, where Ace clamps to the trailing blank line
    // every fixture here ends with -- inferred, not directly observed.
    //
    // The two windows are sized in different units, so compare the fixtures
    // rather than the raw numbers: the server engine runs a headed browser
    // window (fixtures/server.fixture.ts) whose page viewport is shorter than
    // the desktop Electron client area (fixtures/desktop.fixture.ts).
    const typeTriggerOnNewLine = async (page: Page, trigger: string) => {
      const cursor = () => page.evaluate(() => {
        const editor = window.rstudio?.documents.activeEditor() ?? null;
        if (!editor) throw new Error('No active source editor');
        return { row: editor.getCursorPosition().row, lastRow: editor.session.getLength() - 1 };
      });

      // Each key is sent once the editor shows the one before it has landed.
      await sourceActions.goToEnd();
      await expect.poll(async () => {
        const { row, lastRow } = await cursor();
        return row === lastRow;
      }).toBe(true);

      const { row: endRow } = await cursor();
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await cursor()).row).toBe(endRow + 1);

      assistantRequests?.markTrigger();
      await page.keyboard.type(trigger);

      const popup = page.locator('#rstudio_popup_completions');
      await popup.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
      if (await popup.isVisible().catch(() => false)) {
        // One Escape, and no insisting that the popup went: a suggestion that
        // is already on its way can take the key, and a second one would
        // dismiss the ghost text the caller is about to look for. The popup
        // does not hide ghost text, so the caller's own check decides.
        await page.keyboard.press('Escape');
        const dismissed = await popup
          .waitFor({ state: 'hidden', timeout: 500 })
          .then(() => true, () => false);
        console.log(dismissed
          ? '  Dismissed autocomplete popup (pre-ghost-text)'
          : '  Autocomplete popup still open after Escape (pre-ghost-text)');
      }
    };

    // Runs `step` -- opening a document, or an edit -- and waits for the
    // assistant to answer the request it sets off, in place of pausing for as
    // long as an answer might take. `cap` is that pause: when no request goes
    // out, or its answer is late, this costs what the pause did and no more.
    // What the test looks for next decides it either way.
    const withAssistantAnswer = async (step: () => Promise<void>, cap = 5000) => {
      if (!assistantRequests)
        throw new Error('withAssistantAnswer: no request watcher; call it from a test');

      assistantRequests.markTrigger();
      const settledBefore = assistantRequests.settledCount();
      await step();
      await assistantRequests.answeredSince(settledBefore, cap);
    };

    // A suggestion that never arrived is a real failure only while the
    // provider's service keeps up. Skip retroactively when it did not:
    //
    // - Too slow: in run 40398345386 every Posit AI answer took 10s+, and the
    //   session gave up on the re-request at its 10s cutoff, so no suggestion
    //   could arrive within the wait. See slowAssistantReason().
    // - Gone: the gate probed the service at test start, but the runner's
    //   network can degrade mid-run (run 34728179667: the manifest download
    //   timed out and the agent reported NotSignedIn, which surfaced here as
    //   a 30s ghost-text timeout). Re-probe it.
    //
    // Otherwise rethrow untouched.
    const failUnlessServiceFailed = async (err: unknown): Promise<never> => {
      const slow = slowAssistantReason(assistantRequests?.outcomes() ?? []);
      if (slow !== null) {
        skipForAiServiceFailure(aiProvider, slow);
      }
      return failUnlessAiServiceGone(aiProvider, err);
    };

    const expectSuggestionIndicator = async (timeout = TIMEOUTS.nesApply) => {
      try {
        await sourceActions.waitForNesSuggestion(timeout);
      } catch (err) {
        await failUnlessServiceFailed(err);
      }
    };

    const expectGhostText = async (timeout = TIMEOUTS.ghostText) => {
      try {
        await sourceActions.waitForGhostText(timeout);
      } catch (err) {
        await failUnlessServiceFailed(err);
      }
    };

    test.beforeAll(async ({ rstudioPage: page }) => {
      consoleActions = new ConsolePaneActions(page);
      assistantActions = new AssistantOptionsActions(page, consoleActions);

      // beforeAll runs before the beforeEach gate; skip the assistant setup
      // (which can spend a minute on install prompts against a dead network)
      // when the tests are going to be skipped anyway. The cleanup in
      // afterAll still needs the console actions.
      if (!(await hasAiCredentials(aiProvider))) {
        return;
      }

      // Close any leftover source buffers from previous runs WITHOUT saving --
      // a save here would race a now-gone sandbox path from an earlier aborted
      // run and surface an ENOENT "Save File" dialog whose popup-glass blocks
      // every subsequent click.
      await resetSourcePaneState(page);

      // Delete all possible test files in a single R command
      const testFiles = [
        `${prefix}_ghost_text_accept.R`,
        `${prefix}_nes_trigger_accept.R`,
        `${prefix}_nes_distant_rename.R`,
        `${prefix}_nes_gap_rename.R`,
        `${prefix}_nes_multi_rename.R`,
        `${prefix}_nes_multiline_diff.R`,
        `${prefix}_nes_multiline_apply.R`,
        `${prefix}_ghost_dismiss.R`,
        `${prefix}_ghost_cursor_dismiss.R`,
        `${prefix}_nes_dismiss.R`,
        `${prefix}_nes_persist.R`,
        `${prefix}_nes_leak_a.R`,
        `${prefix}_nes_leak_b.R`,
        `${prefix}_statusbar_nav.R`,
        `${prefix}_visual_no_completions.qmd`,
        `${prefix}_visual_source_probe.R`,
      ];
      const unlinkExpr = testFiles.map(f => `"${f}"`).join(', ');
      await consoleActions.executeInConsole(`for (f in c(${unlinkExpr})) unlink(f)`);

      await assistantActions.setupAssistantOptions(provider);
    });

    // Watch the whole test, not just the wait: the request a wait depends on
    // goes out as the trigger text is typed, before the wait starts.
    test.beforeEach(async ({ rstudioPage: page }) => {
      assistantRequests = new AssistantRequestWatcher(page);
      sourceActions = new SourcePaneActions(page, consoleActions, assistantRequests);
      sourcePane = sourceActions.sourcePane;
    });

    test.afterEach(async () => {
      assistantRequests?.stop();
      assistantRequests = undefined;
    });

    test('ghost text accept', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_ghost_text_accept.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'result <- calculate_total(100, 0.08)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent), 1000);

      await typeTriggerOnNewLine(page, 'x <- func');

      await expectGhostText();

      const ghostTextParts = await sourcePane.ghostText.allTextContents();
      const ghostTextContent = ghostTextParts.join('');
      console.log('Ghost text before accept: ' + ghostTextContent);

      await page.keyboard.press('ControlOrMeta+;');

      await expect(sourcePane.contentPane).toContainText(ghostTextContent, { timeout: 5000 });
      await expect(sourcePane.ghostText).toHaveCount(0, { timeout: 5000 });

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES manual trigger and accept', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_trigger_accept.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'result <- calculate_total(100, 0.08)\n' +
        'print(result)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      await sourceActions.selectInEditor('calculate_total', 6, 0, 6);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_result'), 2000);

      await sourceActions.acceptNesRename();

      await expect(sourcePane.contentPane).toContainText('final_result', { timeout: 5000 });

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES adjacent rename', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_distant_rename.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'total_price <- calculate_total(100, 0.08)\n' +
        'print(total_price)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      await sourceActions.selectInEditor('total_price', 6, 0, 11);

      const selectedText = await sourceActions.getSelectedText('total_price');
      console.log('Selected text: "' + selectedText + '"');

      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_price'));

      // Accepting sets off a request for the next suggestion, and that request
      // is when the Posit AI agent adds the accepted edit to the edit history
      // it shows the model; a file closed first takes the edit with it. The
      // history is shared by every file, and the model has not offered "NES
      // gap rename" below its suggestion without this rename in it, so let
      // the request go out before the file is closed.
      if (aiProvider === 'positai') {
        await sourceActions.waitForNesSuggestion();
        await withAssistantAnswer(
          async () => {
            await sourceActions.acceptNesRename();
          },
          3000,
        );
      } else {
        await sourceActions.acceptNesRename();
      }

      await expect(sourcePane.contentPane).toContainText('print(final_price)', { timeout: 5000 });
      await expect(sourcePane.contentPane).not.toContainText('total_price', { timeout: 5000 });

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES gap rename', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_gap_rename.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'order_total <- calculate_total(100, 0.08)\n' +
        'tax_amount <- 100 * 0.08\n' +
        'discount <- 0.10\n' +
        'print(order_total)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      await sourceActions.selectInEditor('order_total', 6, 0, 11);

      const selectedText = await sourceActions.getSelectedText('order_total');
      console.log('Selected text: "' + selectedText + '"');

      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_total'));

      await sourceActions.acceptNesRename();

      await expect(sourcePane.contentPane).toContainText('print(final_total)', { timeout: 5000 });

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES multiple renames', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_multi_rename.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'score <- calculate_total(100, 0.08)\n' +
        'print(score)\n' +
        'tax_amount <- 100 * 0.08\n' +
        'cat(score)\n' +
        'summary(score)\n' +
        'message(score)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      await sourceActions.selectInEditor('summary(score)', 6, 0, 5);

      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_score'));

      const occurrences = ['print', 'cat', 'summary', 'message'];
      // Call sites still holding the old name. Checking for the absence of
      // `fn(score)` rather than the presence of `fn(final_score)` matters: a
      // suggestion that duplicates a call instead of replacing it satisfies
      // the positive form while leaving the old call behind.
      const stillOldName = async () => {
        const content = await sourceActions.getEditorContent();
        return occurrences.filter((fn) => content.includes(`${fn}(score)`));
      };

      // How many suggestions it takes to rename every call site is the
      // provider's choice: one per site, or several batched into a single
      // accept (a multi-edit preview accepted with one keypress). So loop on
      // the document state, not on a count of accepts -- once nothing is left
      // to rename, no further suggestion is offered, and asking for one more
      // round just waits out acceptNesRename's timeout on a suggestion that
      // will never come.
      let accepted = 0;
      const maxAcceptances = 4;
      while (accepted < maxAcceptances) {
        const remaining = await stillOldName();
        if (remaining.length === 0) break;

        accepted++;
        console.log(`Accepting NES rename ${accepted} (still old: ${remaining.join(', ')})...`);
        try {
          // acceptNesRename does its own wait for the suggestion; a guard wait
          // here would only open a stale window between the two checks, where
          // a preview seen by the guard is torn down before the accept runs.
          await sourceActions.acceptNesRename();
        } catch (err) {
          // Stop hunting and let the occurrence assertions below report what
          // is actually missing -- a more useful failure than this helper's
          // combined-locator timeout.
          console.log(`  No further NES suggestion: ${(err as Error).message.split('\n')[0]}`);
          break;
        }
      }
      console.log(`Accepted ${accepted} NES suggestion(s)`);

      for (const fn of occurrences) {
        await expect(sourcePane.contentPane).toContainText(`${fn}(final_score)`, { timeout: 5000 });
        await expect(sourcePane.contentPane).not.toContainText(`${fn}(score)`, { timeout: 5000 });
      }

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES multiline diff view with Discard', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_multiline_diff.R`;

      // Parameter used across multiple consecutive lines in body
      const fileContent =
        'summarize <- function(nums) {\n' +
        '  mean_val <- mean(nums)\n' +
        '  sd_val <- sd(nums)\n' +
        '  range_val <- range(nums)\n' +
        '  list(mean = mean_val, sd = sd_val, range = range_val)\n' +
        '}\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      // Rename parameter in signature to trigger multiline NES in body
      await sourceActions.selectInEditor('nums', 1, 22, 26);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('measurements'));

      await expectSuggestionIndicator();

      // If diff view appeared (Apply visible), test the Discard button
      if (await sourcePane.nesApply.first().isVisible()) {
        console.log('  Multiline diff view detected — testing Discard');
        await expect(sourcePane.nesDiscard.first()).toBeVisible();

        // Capture editor content before discard
        const contentBefore = await sourceActions.getEditorContent();

        await sourcePane.nesDiscard.first().click();

        // Verify diff view is fully dismissed
        await expect(sourcePane.nesApply).toHaveCount(0, { timeout: 5000 });
        await expect(sourcePane.nesDiscard).toHaveCount(0, { timeout: 5000 });
        await expect(sourcePane.nesSuggestionContent).toHaveCount(0, { timeout: 5000 });

        // Verify editor content unchanged (suggestion was not applied)
        const contentAfter = await sourceActions.getEditorContent();
        expect(contentAfter).toBe(contentBefore);
        console.log('  Discard confirmed — diff view dismissed, content unchanged');
      } else {
        // Got a non-diff NES presentation; log and accept it so the test isn't stuck
        console.log('  WARNING: Expected multiline diff view but got a different NES type');
        await sourceActions.acceptNesRename();
      }

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES multiline diff view with Apply', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_multiline_apply.R`;

      // Same code as Discard test, different replacement name
      const fileContent =
        'summarize <- function(nums) {\n' +
        '  mean_val <- mean(nums)\n' +
        '  sd_val <- sd(nums)\n' +
        '  range_val <- range(nums)\n' +
        '  list(mean = mean_val, sd = sd_val, range = range_val)\n' +
        '}\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      // Rename parameter in signature to trigger multiline NES in body
      // 'nums' starts at column 22: summarize <- function(nums) {
      await sourceActions.selectInEditor('nums', 1, 22, 26);
      // Use .first() because leaked NES diff view (#17361) may add a second readonly textarea
      await withAssistantAnswer(() => sourcePane.aceTextInput.first().pressSequentially('measurements'));

      // Wait for any NES indicator, re-asking if the provider came back empty
      await expectSuggestionIndicator();

      // If diff view appeared (Apply visible), test the Apply button
      if (await sourcePane.nesApply.first().isVisible()) {
        console.log('  Multiline diff view detected — testing Apply');

        await sourcePane.nesApply.first().click();

        // Verify diff view is dismissed
        await expect(sourcePane.nesApply).toHaveCount(0, { timeout: 5000 });
        await expect(sourcePane.nesDiscard).toHaveCount(0, { timeout: 5000 });
        await expect(sourcePane.nesSuggestionContent).toHaveCount(0, { timeout: 5000 });

        // Verify the suggestion was applied — body should now use 'measurements'
        const content = await sourceActions.getEditorContent();
        console.log('  Editor content after Apply: ' + content.replace(/\n/g, '\n'));
        expect(content).toContain('measurements');
        expect(content).not.toContain('nums');
        console.log('  Apply confirmed — suggestion applied to editor');
      } else {
        // Got a non-diff NES presentation; accept it
        console.log('  WARNING: Expected multiline diff view but got a different NES type');
        await sourceActions.acceptNesRename();
      }

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('ghost text dismissed with Escape', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_ghost_dismiss.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'result <- calculate_total(100, 0.08)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent), 1000);

      await typeTriggerOnNewLine(page, 'x <- func');

      await expectGhostText();
      console.log('  Ghost text visible — pressing Escape');

      // Press Escape until the suggestion is gone AND no completion request is
      // still in flight. An in-flight request -- shown as "Waiting for
      // completions..." in the status bar -- can land a response that re-renders
      // ghost text right after we dismiss it (the original flake; the failure
      // snapshot showed a late "Completion response received"). Gating on "no
      // request pending" is the meaningful signal that nothing can resurrect the
      // suggestion, so we don't need a blind stability sleep. This also covers
      // the case where the first Escape only closes the Ace autocomplete popup.
      await expect(async () => {
        await page.keyboard.press('Escape');
        await expect(sourcePane.statusBarCompletionPending).toHaveCount(0, { timeout: 1000 });
        await expect(sourcePane.ghostText).toHaveCount(0, { timeout: 1000 });
      }).toPass({ timeout: 15000 });
      console.log('  Ghost text dismissed with Escape');

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('ghost text dismissed when cursor moves away', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_ghost_cursor_dismiss.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'result <- calculate_total(100, 0.08)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent), 1000);

      await typeTriggerOnNewLine(page, 'x <- func');

      await expectGhostText();
      console.log('  Ghost text visible — moving cursor away');

      // Moving the cursor away from the completion point should dismiss the
      // ghost text (https://github.com/rstudio/rstudio/issues/17147). As in
      // the Escape test above, gate on no in-flight completion request so a
      // late response can't re-render ghost text after we check.
      await expect(async () => {
        await page.keyboard.press('ArrowLeft');
        await expect(sourcePane.statusBarCompletionPending).toHaveCount(0, { timeout: 1000 });
        await expect(sourcePane.ghostText).toHaveCount(0, { timeout: 1000 });
      }).toPass({ timeout: 15000 });
      console.log('  Ghost text dismissed by cursor movement');

      // The typed text is intact and the suggestion was not inserted
      const content = await sourceActions.getEditorContent();
      expect(content).toContain('x <- func');

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES dismissed with Escape', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_dismiss.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        'result <- calculate_total(100, 0.08)\n' +
        'print(result)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      // Rename to trigger NES
      await sourceActions.selectInEditor('calculate_total', 6, 0, 6);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_result'), 2000);

      await expectSuggestionIndicator();

      const contentBefore = await sourceActions.getEditorContent();
      console.log('  NES suggestion visible — pressing Escape');

      await page.keyboard.press('Escape');

      // Verify all NES indicators are cleared
      await expect(sourcePane.nesApply).toHaveCount(0, { timeout: 5000 });
      await expect(sourcePane.nesDiscard).toHaveCount(0, { timeout: 5000 });
      await expect(sourcePane.nesInsertionPreview).toHaveCount(0, { timeout: 5000 });
      await expect(sourcePane.nesGutter).toHaveCount(0, { timeout: 5000 });
      await expect(sourcePane.ghostText).toHaveCount(0, { timeout: 5000 });

      // Verify content unchanged
      const contentAfter = await sourceActions.getEditorContent();
      expect(contentAfter).toBe(contentBefore);
      console.log('  NES dismissed with Escape — clean state confirmed');

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES suggestion survives unrelated edit', async ({ rstudioPage: page }) => {
      const fileName = `${prefix}_nes_persist.R`;

      const fileContent =
        'calculate_total <- function(price, tax_rate) {\n' +
        '  total <- price + (price * tax_rate)\n' +
        '  return(total)\n' +
        '}\n' +
        '\n' +
        '# placeholder line\n' +
        'order_total <- calculate_total(100, 0.08)\n' +
        'tax_amount <- 100 * 0.08\n' +
        'discount <- 0.10\n' +
        'print(order_total)\n';

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent));
      await sourceActions.dismissSuggestionsFromOpen();

      // Rename variable on line 7 to trigger NES on line 10
      await sourceActions.selectInEditor('order_total', 7, 0, 11);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_total'));

      await expectSuggestionIndicator();
      console.log('  NES suggestion visible — editing unrelated line');

      // Edit an unrelated line (the placeholder comment on line 6)
      await sourceActions.selectInEditor('# placeholder line', 6, 0, 18);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('# edited comment'), 2000);

      // Verify NES suggestion is still visible after unrelated edit
      const stillVisible = await sourcePane.nesApply.first().isVisible().catch(() => false)
        || await sourcePane.ghostText.first().isVisible().catch(() => false)
        || await sourcePane.nesInsertionPreview.first().isVisible().catch(() => false)
        || await sourcePane.nesGutter.first().isVisible().catch(() => false);

      if (stillVisible) {
        console.log('  NES suggestion persisted after unrelated edit');
        await sourceActions.acceptNesRename();
      } else {
        console.log('  WARNING: NES suggestion was dismissed by unrelated edit');
      }

      expect(stillVisible).toBe(true);

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('NES suggestion does not leak across documents', async ({ rstudioPage: page }) => {
      if (key === 'posit-assistant') test.fixme(true, 'Posit Assistant NES suggestion leaks across documents (https://github.com/rstudio/rstudio/issues/17361)');

      const fileNameA = `${prefix}_nes_leak_a.R`;
      const fileNameB = `${prefix}_nes_leak_b.R`;

      const originalCode =
        'order_total <- calculate_total(100, 0.08)\n' +
        'tax_amount <- 100 * 0.08\n' +
        'discount <- 0.10\n' +
        'print(order_total)\n';

      // --- File A: trigger and accept NES ---
      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileNameA, originalCode));
      await sourceActions.dismissSuggestionsFromOpen();

      // Pre-edit: rename order_total on line 1
      await sourceActions.selectInEditor('order_total', 1, 0, 11);
      await withAssistantAnswer(() => sourcePane.aceTextInput.pressSequentially('final_total'));

      // Accept the NES suggestion (post-edit)
      await sourceActions.acceptNesRename();
      await expect(sourcePane.contentPane).toContainText('print(final_total)', { timeout: 5000 });
      console.log('  File A: NES accepted — order_total renamed to final_total');

      // Close File A without saving -- the file is in the per-suite sandbox
      // and a save here would race that sandbox's later teardown.
      await resetSourcePaneState(page);

      // --- File B: same original code, no edits ---
      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileNameB, originalCode));

      // Check for leaked NES suggestion — none should appear
      const leaked = await sourcePane.nesApply.first().isVisible().catch(() => false)
        || await sourcePane.ghostText.first().isVisible().catch(() => false)
        || await sourcePane.nesInsertionPreview.first().isVisible().catch(() => false)
        || await sourcePane.nesGutter.first().isVisible().catch(() => false);

      if (leaked) {
        console.log('  BUG: NES suggestion leaked from File A into File B');
      } else {
        console.log('  File B: no leaked NES suggestion — OK');
      }

      expect(leaked).toBe(false);

      await sourceActions.closeSourceAndDeleteFile(fileNameB);
      await consoleActions.executeInConsole(`unlink("${fileNameA}")`);
    });

    test('status bar navigates to most recent completion on click', async ({ rstudioPage: page }) => {
      if (key === 'copilot') test.fixme(true, 'Copilot clears status bar click handler after autocomplete dismiss (https://github.com/rstudio/rstudio/issues/17372)');
      const fileName = `${prefix}_statusbar_nav.R`;

      // Build a long file so the editor needs to scroll
      const lines: string[] = [
        'calculate_total <- function(price, tax_rate) {',
        '  total <- price + (price * tax_rate)',
        '  return(total)',
        '}',
        '',
      ];
      for (let i = 1; i <= 35; i++) {
        lines.push(`value_${i} <- ${i} * 2`);
      }
      lines.push('');
      lines.push('result <- calculate_total(100, 0.08)');
      lines.push('');

      const fileContent = lines.join('\n');

      await withAssistantAnswer(() => sourceActions.createAndOpenFile(fileName, fileContent), 1000);

      await typeTriggerOnNewLine(page, 'x <- calc');

      // Wait for ghost text to confirm a real suggestion arrived
      await expectGhostText();
      const ghostParts = await sourcePane.ghostText.allTextContents();
      console.log('  Ghost text: "' + ghostParts.join('') + '"');

      // Wait for the status bar to show "Completion response received"
      await expect(sourcePane.statusBarCompletionReceived).toBeVisible({ timeout: 5000 });
      console.log('  Status bar shows "Completion response received"');

      // Scroll the active editor to the top WITHOUT moving the cursor (the
      // completion is at the bottom where we typed, so clicking the status bar
      // produces an observable downward scroll). Using keyboard shortcuts would
      // move the cursor and trigger a new completion request, replacing the
      // click handler we want to test. Target activeEditor() rather than the
      // first .ace_editor in the DOM: the suite keeps an empty Untitled tab
      // open, whose editor sorts first and would otherwise absorb the scroll.
      await page.evaluate(`(function() {
        var editor = window.rstudio && window.rstudio.documents.activeEditor();
        if (editor) editor.scrollToLine(0, false);
      })()`);
      await expect.poll(() => sourceActions.getFirstVisibleRow()).toBe(0);

      const rowBefore = await sourceActions.getFirstVisibleRow();
      console.log(`  After scrolling viewport to top: first visible row = ${rowBefore}`);

      // Verify the status bar label is still clickable (cursor: pointer = handler is set).
      // The click handler is attached to the "Completion response received" label
      // itself, not to the surrounding footer container -- clicking the container
      // hits dead space and the scroll handler never fires.
      const cursor = await sourcePane.statusBarCompletionReceived.evaluate(
        el => window.getComputedStyle(el).cursor
      );
      console.log(`  Status bar cursor style: ${cursor}`);

      await sourcePane.statusBarCompletionReceived.click({ force: true });

      // The click handler scrolls to completion.range.start.line - 5.
      // The completion could be near the top or the end of the file, but
      // either way the scroll position should change from the middle.
      await expect.poll(() => sourceActions.getFirstVisibleRow()).not.toBe(rowBefore);
      console.log(`  After clicking status bar: first visible row = ${await sourceActions.getFirstVisibleRow()}`);

      await sourceActions.closeSourceAndDeleteFile(fileName);
    });

    test('no completion requests in visual mode', async ({ rstudioPage: page }) => {
      const qmdFile = `${prefix}_visual_no_completions.qmd`;
      const rFile = `${prefix}_visual_source_probe.R`;

      // The two RPCs the editor issues for inline completions and next-edit
      // suggestions. The fix suppresses these in visual mode, so assert on the
      // RPC itself -- the status bar can retain its last message across a mode
      // switch, which makes it a misleading proxy.
      const completionRpc = /\/rpc\/(assistant_generate_completions|assistant_next_edit_suggestions)/;

      // --- Source mode (plain R file): a completion request IS issued, and the
      // request monitoring observes it. This guards the visual-mode check below
      // against a false pass (completions or monitoring silently broken). A
      // fresh R file is always a single editor, avoiding the ambiguous editor
      // state a document leaves behind after visual mode. ---
      await sourceActions.createAndOpenFile(rFile, 'x <- 1\n');
      try {
        await sleep(1000);
        // Arm the wait before typing so a fast request isn't missed.
        const sourceRequest = page.waitForRequest(completionRpc, { timeout: TIMEOUTS.ghostText });
        await sourceActions.goToEnd();
        await page.keyboard.press('Enter');
        await page.keyboard.type('y <- fun');
        await sourceRequest;
        console.log('  Completion request issued in source mode');
      } finally {
        await sourceActions.closeSourceAndDeleteFile(rFile).catch(() => {});
      }

      // --- Visual mode (Quarto doc): editing must not issue a completion
      // request -- neither in prose nor inside the code chunk's embedded editor.
      // Visual mode is only offered for markdown documents. No YAML header, so
      // the R chunk is the only embedded editor (simplifies targeting it). ---
      const fileContent =
        '## Section\n' +
        '\n' +
        'Some introductory prose.\n' +
        '\n' +
        '```{r}\n' +
        'x <- 1\n' +
        '```\n' +
        '\n' +
        'Closing prose.\n';

      await sourceActions.createAndOpenFile(qmdFile, fileContent);
      try {
        await sleep(1000);
        await sourceActions.ensureVisualMode();
        const proseMirror = page.locator('.ProseMirror').first();
        // Fail loudly if visual mode didn't actually activate, rather than
        // silently exercising source mode and passing for the wrong reason.
        await expect(proseMirror).toBeVisible({ timeout: 15000 });

        // Start watching only after visual mode is active, so requests from
        // opening the document or the source->visual sync don't count.
        let visualCompletionRpc: string | null = null;
        const onVisualRequest = (request: Request) => {
          if (completionRpc.test(request.url())) visualCompletionRpc = request.url();
        };
        page.on('request', onVisualRequest);

        try {
          await proseMirror.click();
          await page.keyboard.type('Typing in the visual editor.');
          await page.keyboard.press('Enter');
          await page.keyboard.press('Enter');

          // Also type inside the code chunk's embedded Ace editor -- where a
          // user writes code and where completions would normally fire. Its
          // edits reach completions through the same source documentChanged
          // handler the guard sits on. Force-click because an ace_content
          // overlay intercepts normal clicks on the hidden textarea.
          const chunkInput = page.locator('.ProseMirror textarea.ace_text-input').first();
          await chunkInput.click({ force: true });
          await page.keyboard.press('End');
          await page.keyboard.press('Enter');
          await page.keyboard.type('y <- fun');

          // Give the visual editor's sync-on-idle, the completion delay, and a
          // backend round-trip ample time, so a regression (request issued in
          // visual mode) reliably shows up.
          await sleep(10000);

          expect(
            visualCompletionRpc,
            `unexpected completion request in visual mode: ${visualCompletionRpc}`,
          ).toBeNull();
          console.log('  No completion request issued in visual mode');
        } finally {
          page.off('request', onVisualRequest);
        }
      } finally {
        // Closing the tab tears down the visual editor entirely. Prefer this to
        // toggling back to source mode, which only hides the panmirror and
        // leaves its embedded Ace editors mounted -- that makes the source
        // aceTextInput locator ambiguous for later tests in the shared IDE.
        await sourceActions.closeSourceAndDeleteFile(qmdFile).catch(() => {});
      }
    });

    test.afterAll(async ({ rstudioPage: page }) => {
      // Disable the assistant before anything else that could fail: the suite
      // leaves a signed-in provider with automatic suggestions enabled, and
      // later editor suites then race real completions (seen displacing the
      // injected NES in edit_suggestions.test.ts). The pref defaults to
      // "posit", so it must be set to "none" explicitly, not cleared.
      await setPref(page, 'assistant', 'none');

      // Post-suite cleanup: discard any open buffers and delete artifacts.
      // Don't save -- the sandbox is about to be unlinked by useSuiteSandbox's
      // afterAll, so saving races the directory removal and surfaces an
      // "Error Saving File" dialog whose popup-glass blocks the shutdown.
      await resetSourcePaneState(page);

      const testFiles = [
        `${prefix}_ghost_text_accept.R`,
        `${prefix}_nes_trigger_accept.R`,
        `${prefix}_nes_distant_rename.R`,
        `${prefix}_nes_gap_rename.R`,
        `${prefix}_nes_multi_rename.R`,
        `${prefix}_nes_multiline_diff.R`,
        `${prefix}_nes_multiline_apply.R`,
        `${prefix}_ghost_dismiss.R`,
        `${prefix}_ghost_cursor_dismiss.R`,
        `${prefix}_nes_dismiss.R`,
        `${prefix}_nes_persist.R`,
        `${prefix}_nes_leak_a.R`,
        `${prefix}_nes_leak_b.R`,
        `${prefix}_statusbar_nav.R`,
        `${prefix}_visual_no_completions.qmd`,
        `${prefix}_visual_source_probe.R`,
      ];
      const unlinkExpr = testFiles.map(f => `"${f}"`).join(', ');
      await consoleActions.executeInConsole(`for (f in c(${unlinkExpr})) unlink(f)`);
    });
  });
}
