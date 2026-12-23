import type { Locator, Page } from 'playwright';
import { errors, expect } from '@playwright/test';
import type { AssistantRequestWatcher } from '../utils/assistant-requests';
import { SourcePane } from '../pages/source_pane.page';
import { ConsolePaneActions } from './console_pane.actions';
import { TIMEOUTS, sleep } from '../utils/constants';
import { rStringLiteral } from '../utils/r';
import { executeCommand } from '../utils/commands';
import { openFile } from '../utils/files';
import { Ace, AceEditorElement } from '../utils/ace';
import { CONFIRM_BTN, NEW_DOCUMENT_ERROR_MODAL } from '../pages/modals.page';

export class SourcePaneActions {
  readonly page: Page;
  readonly sourcePane: SourcePane;
  readonly consolePaneActions: ConsolePaneActions;

  constructor(
    page: Page,
    consolePaneActions: ConsolePaneActions,
    private readonly assistantRequests?: AssistantRequestWatcher,
  ) {
    this.page = page;
    this.sourcePane = new SourcePane(page);
    this.consolePaneActions = consolePaneActions;
  }

  /**
   * Write `fileContent` to `fileName` in R's current working directory and
   * open it in the editor. Pass real newlines and unescaped quotes -- the
   * helper routes the content through `rStringLiteral` (JSON-stringify) so
   * R receives it intact. Earlier callers had to pre-escape `\n` to `\\n`
   * because the previous implementation interpolated the content into a
   * plain `writeLines("...", ...)` template; that gotcha is gone.
   */
  async createAndOpenFile(fileName: string, fileContent: string): Promise<void> {
    // wait: true ensures the writeLines completes before file.edit() reads
    // the file we just wrote (polls the busy class, no blind sleep).
    await this.consolePaneActions.executeInConsole(
      `writeLines(${rStringLiteral(fileContent)}, ${rStringLiteral(fileName)})`,
      { wait: true },
    );

    await openFile(this.page, fileName);
  }

  async closeSourceAndDeleteFile(fileName: string): Promise<void> {
    // No saveAllSourceDocs here: the file is deleted two lines down, so
    // saving it changes nothing -- but it prompts Save File for any dirty
    // Untitled tab, and that modal's glass panel blocks every later click
    // (it broke the markdown HTML-preview spec on all four platforms).
    // resetSourcePane reverts dirty file-backed tabs instead, which needs no
    // dialog.
    //
    // resetSourcePane closes every tab except a single Untitled placeholder,
    // so the source pane never transits through the zero-tab HIDE state
    // (#17738) and the next test starts from a known good state. The previous
    // closeAllSourceDocs + toHaveCount(0) wait left the pane briefly empty,
    // and the auto-spawned Untitled1 that filled the gap collided with the
    // new file the next test opened (two publishBtns -> strict-mode error).
    await this.consolePaneActions.resetSourcePane();
    await this.consolePaneActions.executeInConsole(`unlink("${fileName}")`, { wait: true });
  }

  async sendText(text: string): Promise<void> {
    await this.sourcePane.contentPane.click();
    await this.page.keyboard.type(text);
  }

  /**
   * Wait for a suggestion `indicator` (ghost text, or any next-edit
   * suggestion presentation), re-requesting when the assistant answers with
   * nothing.
   *
   * An automatic request that comes back empty is a terminal state: the
   * status bar reads "<provider>: No completions available." and nothing
   * re-asks, so a plain toBeVisible() burns the whole budget waiting for a
   * suggestion that is never coming. That is a live model talking, not a
   * bug -- it declines a context some of the time, and when it does it
   * tends to do so on every platform at once, which is how one empty answer
   * shows up as four "flaky" rows in a CI report (ghost text in run
   * 34627740555, the NES rename tests in run 34637770965).
   *
   * `rerequest` is the command that re-asks, and it has to match the kind of
   * suggestion being waited for. assistantRequestCompletions (Request
   * Completions in the menu) only ever asks for an at-cursor completion: its
   * empty-result fallback to a next-edit request is Copilot-only
   * (shouldFallbackToNes() is !isPositAi), so under Posit AI it re-paints
   * "No completions available" without a next-edit request ever going out
   * (run 34711642587). assistantAcceptNextEditSuggestion with no suggestion
   * on screen calls requestNextEditSuggestions() directly, the same request
   * the automatic document-change path makes. The assertion still fails if
   * nothing ever arrives.
   */
  async waitForSuggestion(indicator: Locator, timeout: number, rerequest: string): Promise<void> {
    // Only ghost text benefits from immediate retries. On the live next-edit
    // service two rapid retries exhausted the budget before a useful answer
    // (run 51412072258). Keep next edits and unobserved requests 10s apart.
    const watcher = this.assistantRequests;
    const allowEarly = rerequest === 'assistantRequestCompletions';
    const { statusBarNoCompletions, statusBarCompletionPending } = this.sourcePane;
    // Keep the previous limit of one retry per full 10s before the deadline.
    let retries = Math.ceil(timeout / 10000) - 1;
    let nextRetry = Date.now() + 10000;
    const readyToRetry = () => watcher ? watcher.canRetry(nextRetry, allowEarly) : Date.now() >= nextRetry;
    await expect.poll(async () => {
      if (await indicator.isVisible()) return true;
      if (retries <= 0 || !readyToRetry())
        return false;
      if (!(await statusBarNoCompletions.isVisible()) || await statusBarCompletionPending.isVisible())
        return false;

      // The NES command accepts a visible edit. Check again immediately
      // before dispatch, and consume this answer only once.
      if (await indicator.isVisible()) return true;
      if (!readyToRetry()) return false;
      const boundary = watcher?.requestCount;
      // Don't queue a command behind an enablement wait. By then this
      // answer may have been superseded, or the deadline may have passed.
      const sent = await this.page.evaluate((id) => {
        const command = window.rstudio?.commands[id];
        if (!command || !command.isEnabled()) return false;
        command();
        return true;
      }, rerequest);
      if (sent) {
        console.log(`  No completions available -- re-requesting via ${rerequest}`);
        watcher?.markTrigger(boundary);
        retries--;
        nextRetry = Date.now() + 10000;
      }
      return false;
    }, {
      message: `Waiting for a suggestion at ${indicator}`,
      timeout,
      intervals: [100, 250, 500],
    }).toBe(true);
  }

  async waitForGhostText(timeout = TIMEOUTS.ghostText): Promise<void> {
    await this.waitForSuggestion(this.sourcePane.ghostText.first(), timeout, 'assistantRequestCompletions');
  }

  async waitForNesSuggestion(timeout = TIMEOUTS.nesApply): Promise<void> {
    await this.waitForSuggestion(this.sourcePane.nesIndicator, timeout, 'assistantAcceptNextEditSuggestion');
  }

  /**
   * Dismiss any suggestion the provider offered for the document as it was
   * opened, so the edit a test is about to make is the only thing the next
   * suggestion can answer.
   *
   * Opening a document sends a request of its own, and the live model
   * sometimes answers it with an edit. In run 38982090628 a next-edit
   * suggestion inserting a copy of three lines arrived before the rename was
   * typed, survived the rename (suggestions are meant to outlive edits; see
   * the "survives unrelated edit" spec), and acceptNesRename applied it: the
   * stale lines went in and print(order_total) stayed unrenamed.
   *
   * Escape is the dismissal the product offers for every presentation, the
   * gutter-only icon included (which also covers the gutter marker that can
   * persist from an earlier file, #17108). Loop rather than press once: a
   * request still in flight when Escape lands re-renders its answer
   * afterwards, so the exit condition is "no request pending and nothing on
   * screen", the same gate the ghost-text dismissal specs use.
   */
  async dismissSuggestionsFromOpen(): Promise<void> {
    const { nesIndicator, statusBarCompletionPending, aceTextInput } = this.sourcePane;
    let dismissed = 0;

    await expect(async () => {
      if (await nesIndicator.isVisible().catch(() => false)) {
        dismissed++;
        await aceTextInput.first().press('Escape');
      }
      await expect(statusBarCompletionPending).toHaveCount(0, { timeout: 1000 });
      await expect(nesIndicator).not.toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });

    if (dismissed > 0)
      console.log(`  Dismissed a suggestion offered for the document as opened (${dismissed} Escape press(es))`);
  }

  async acceptNesRename(): Promise<string> {
    const { nesApply, ghostText, nesInsertionPreview, nesGutter, nesSuggestionContent } = this.sourcePane;

    await this.waitForNesSuggestion();

    if (await nesApply.first().isVisible()) {
      const nesSuggestion = nesSuggestionContent.first();
      await expect(nesSuggestion).toBeVisible();
      const nesSuggestionText = await nesSuggestion.textContent();
      const nesSuggestionHtml = await nesSuggestion.innerHTML();
      console.log('  NES Apply suggestion (text): ' + nesSuggestionText);
      console.log('  NES Apply suggestion (html): ' + nesSuggestionHtml);
      await nesApply.first().click();
      return 'apply';
    } else if (await nesInsertionPreview.first().isVisible()) {
      const insertionText = await nesInsertionPreview.first().textContent();
      const count = await nesInsertionPreview.count();
      console.log(`  NES inline diff: "${insertionText}" (${count} suggestion(s) visible)`);
      await this.page.keyboard.press('ControlOrMeta+;');
      return 'inline-diff';
    } else if (await ghostText.first().isVisible()) {
      const ghostTextParts = await ghostText.allTextContents();
      console.log('  NES ghost text: "' + ghostTextParts.join('') + '"');
      await this.page.keyboard.press('ControlOrMeta+;');
      return 'ghost-text';
    } else {
      console.log('  NES gutter icon detected — clicking to reveal suggestion...');
      await nesGutter.first().click();

      try {
        await expect(nesApply.or(ghostText).or(nesInsertionPreview).first()).toBeVisible({ timeout: 15000 });

        if (await nesApply.first().isVisible()) {
          const nesSuggestionText = await nesSuggestionContent.first().textContent();
          console.log('  NES Apply suggestion (after gutter click): ' + nesSuggestionText);
          await nesApply.first().click();
        } else if (await nesInsertionPreview.first().isVisible()) {
          const insertionText = await nesInsertionPreview.first().textContent();
          console.log('  NES inline diff (after gutter click): "' + insertionText + '"');
          await this.page.keyboard.press('ControlOrMeta+;');
        } else {
          const ghostParts = await ghostText.allTextContents();
          console.log('  NES ghost text (after gutter click): "' + ghostParts.join('') + '"');
          await this.page.keyboard.press('ControlOrMeta+;');
        }
        return 'gutter-clicked';
      } catch {
        console.log('  WARNING: No suggestion appeared after clicking gutter icon');
        throw new Error('NES gutter icon clicked but no suggestion appeared');
      }
    }
  }

  /** Move cursor to end of document (cross-platform). */
  async goToEnd(): Promise<void> {
    await this.sourcePane.aceTextInput.click({ force: true });
    const goToEnd = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
    await this.page.keyboard.press(goToEnd);
  }

  /** Move cursor to top of document (cross-platform). */
  async goToTop(): Promise<void> {
    await this.sourcePane.aceTextInput.click({ force: true });
    const goToTop = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
    await this.page.keyboard.press(goToTop);
  }

  /**
   * Navigate to a chunk by its 1-based index.
   * Clicks into the editor, goes to the top of the document,
   * then calls goToNextChunk N times.
   */
  async navigateToChunkByIndex(chunkNumber: number): Promise<void> {
    await this.goToTop();
    for (let i = 0; i < chunkNumber; i++) {
      await executeCommand(this.page, 'goToNextChunk');
      await sleep(500);
    }
  }

  /**
   * Navigate to a chunk by its label (e.g., 'slow_plot' for ```{r slow_plot}).
   * Uses the Ace editor API to find the chunk header and position the cursor there.
   */
  async navigateToChunkByLabel(label: string): Promise<void> {
    await this.sourcePane.aceTextInput.click({ force: true });
    await this.page.evaluate((lbl) => {
      const editors = document.querySelectorAll('.ace_editor');
      for (let i = 0; i < editors.length; i++) {
        if (editors[i].closest('#rstudio_console_input')) continue;
        const editor = (editors[i] as unknown as AceEditorElement).env?.editor;
        if (!editor) continue;
        const lines = editor.getValue().split('\n');
        const pattern = new RegExp('```\\{[A-Za-z]+\\s+' + lbl + '[\\s,}]');
        for (let j = 0; j < lines.length; j++) {
          if (pattern.test(lines[j])) {
            editor.gotoLine(j + 1, 0);
            return;
          }
        }
      }
    }, label);
  }

  /**
   * Select text in the active editor using Ace's API.
   * Finds the editor whose content contains `marker`, moves to `line`,
   * and selects from column `startCol` to `endCol`.
   */
  async selectInEditor(marker: string, line: number, startCol: number, endCol: number): Promise<void> {
    await this.page.evaluate(({ marker: m, line: ln, startCol: sc, endCol: ec }) => {
      const editors = document.querySelectorAll('.ace_editor');
      for (let i = 0; i < editors.length; i++) {
        const editor = (editors[i] as unknown as AceEditorElement).env?.editor;
        if (!editor) continue;
        if (editor.getValue().indexOf(m) === -1) continue;
        editor.focus();
        editor.gotoLine(ln, 0);
        // Ace's Range constructor lives on the global ace module loader; we
        // grab it here rather than in utils/ace.ts because it's the only
        // construction site and the module-loader surface isn't worth typing.
        const aceModule = (window as unknown as {
          ace: { require(path: string): { Range: new (sr: number, sc: number, er: number, ec: number) => Ace.Range } };
        }).ace;
        const Range = aceModule.require('ace/range').Range;
        editor.selection.setRange(new Range(ln - 1, sc, ln - 1, ec));
        return;
      }
    }, { marker, line, startCol, endCol });
    await sleep(1000);
  }

  /**
   * Get the full text content of the active source editor via the
   * automation bridge. `window.rstudio.documents.activeEditor()` returns
   * the same native Ace instance the GWT side already tracks as "the
   * active doc," so there's no DOM scan and no chance of landing on the
   * console scroll panel, dialog editors, or stale source editors that
   * linger in the DOM after a tab close.
   */
  async getEditorContent(): Promise<string> {
    return await this.page.evaluate(() => {
      const editor = window.rstudio?.documents.activeEditor() ?? null;
      if (!editor) throw new Error('No active source editor');
      return editor.getValue();
    });
  }

  async getSelectedText(marker: string): Promise<string> {
    return await this.page.evaluate((m) => {
      const editors = document.querySelectorAll('.ace_editor');
      for (let i = 0; i < editors.length; i++) {
        const editor = (editors[i] as unknown as AceEditorElement).env?.editor;
        if (editor && editor.getValue().indexOf(m) !== -1) {
          return editor.getSelectedText();
        }
      }
      return '';
    }, marker);
  }

  /**
   * Get the first visible row index (0-based) of the active source editor.
   * Uses the automation bridge's activeEditor() rather than scanning
   * `.ace_editor` nodes -- a DOM scan can land on a stale or background
   * editor (e.g. the empty Untitled tab the suite keeps open), which sorts
   * first and always reports row 0. See getEditorContent for the same pattern.
   */
  async getFirstVisibleRow(): Promise<number> {
    return await this.page.evaluate(() => {
      const editor = window.rstudio?.documents.activeEditor() ?? null;
      if (!editor) throw new Error('No active source editor');
      return editor.getFirstVisibleRow();
    });
  }

  /**
   * Create a document with a "new file" command (e.g. 'newMarkdownDoc') and
   * wait until it is the active document.
   *
   * The wait keys on the active document's id changing, not on the selected
   * tab's title: the suite keeps an Untitled placeholder open, so a check for
   * "Untitled" passes even when no document was created.
   *
   * A Windows CI runner can drop the new_document RPC at the transport layer
   * (net::ERR_NO_BUFFER_SPACE in run 44136608397). The IDE reports the failure
   * in an "Error Creating New Document" dialog, which is the signal to dismiss
   * it and retry once.
   *
   * The retry can leave an extra document behind. The error is thought to be
   * ephemeral port exhaustion, which fails the connect before the request
   * reaches the session, but a transport error can't rule out a lost response
   * instead. In that case the session already created the document, and it
   * shows up as an extra tab after the next reload.
   *
   * Only for commands that create the document directly. A command that
   * opens a wizard or a dependency prompt first needs its own handling.
   */
  async newDocument(commandId: string): Promise<void> {
    const previousId = await this.page.evaluate(() => window.rstudio?.documents.active()?.id ?? null);
    const errorDialog = this.page.locator(NEW_DOCUMENT_ERROR_MODAL);

    for (let attempt = 1; ; attempt++) {
      await executeCommand(this.page, commandId);

      const outcome = await this.page
        .waitForFunction(
          ({ prevId, dialogSelector }) => {
            const doc = window.rstudio?.documents.active() ?? null;
            if (doc !== null && doc.id !== prevId)
              return 'created';
            if (document.querySelector(dialogSelector) !== null)
              return 'failed';
            return null;
          },
          { prevId: previousId, dialogSelector: NEW_DOCUMENT_ERROR_MODAL },
          { timeout: TIMEOUTS.fileOpen, polling: 50 },
        )
        .then(
          (handle) => handle.jsonValue(),
          (err: unknown) => {
            // Anything else (a closed page, a throwing predicate) is not a
            // missing document; let it surface as itself.
            if (err instanceof errors.TimeoutError)
              return 'timeout';
            throw err;
          },
        );

      if (outcome === 'created')
        return;

      if (outcome === 'timeout')
        throw new Error(`${commandId} opened no new document within ${TIMEOUTS.fileOpen}ms`);

      const message = (await errorDialog.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      await errorDialog.locator(CONFIRM_BTN).click();
      await expect(errorDialog).toBeHidden();
      if (attempt >= 2)
        throw new Error(`${commandId} failed to create a document twice; last error: ${message}`);
      console.log(`newDocument: ${commandId} failed (${message}); retrying once`);
    }
  }

  /**
   * Ensures the editor is in visual mode. If already in visual mode, does nothing.
   * Throws when the active document has no visual mode to switch to.
   */
  async ensureVisualMode(): Promise<void> {
    const toggle = this.sourcePane.visualMdToggle;
    const proseMirror = this.page.locator('.ProseMirror');

    // Already in visual mode? The editor mounts a .ProseMirror surface.
    if (await proseMirror.first().isVisible().catch(() => false)) return;

    try {
      // Wait for the toggle to mount -- a freshly created template document
      // takes a moment before its editor toolbar is ready, and a 3s attribute
      // read could race that.
      await toggle.waitFor({ state: 'visible', timeout: 10000 });
    } catch {
      // Every caller goes on to drive the visual editor, so returning here
      // only moves the failure to a later, unrelated-looking step (run
      // 44136608397 timed out on the Insert menu because the active tab was
      // the Untitled R script placeholder, whose toggle is hidden).
      throw new Error('ensureVisualMode: the active document has no visible visual-mode toggle; is it a markdown document?');
    }

    await toggle.click();

    // The first switch to visual mode for a document can raise a confirmation
    // dialog, but only after the pandoc conversion returns -- a server roundtrip
    // that on a loaded machine can exceed a fixed dialog-poll window. A separate
    // short timeout here races that roundtrip and, when it loses, leaves the
    // modal unconfirmed so the editor never mounts. Instead wait for whichever
    // appears first -- the dialog or the mounted editor -- then dismiss the
    // dialog if it showed.
    const okBtn = this.page.locator('#rstudio_dlg_ok');
    await expect(proseMirror.first().or(okBtn)).toBeVisible({ timeout: 90000 });
    if (await okBtn.isVisible().catch(() => false))
      await okBtn.click();

    // Wait for the visual editor to actually mount rather than sleeping a fixed
    // interval: converting a heavier document (a template with chunks/plots)
    // through pandoc takes longer than a blank one, and the old 2s sleep could
    // return before .ProseMirror existed -- leaving callers asserting against a
    // still-source-mode editor.
    await proseMirror.first().waitFor({ state: 'visible', timeout: 90000 });
  }

  /**
   * Ensures the editor is in source mode. If already in source mode, does nothing.
   */
  async ensureSourceMode(): Promise<void> {
    const toggle = this.sourcePane.visualMdToggle;
    try {
      const ariaPressed = await toggle.getAttribute('aria-pressed', { timeout: 3000 });
      if (ariaPressed === 'true') {
        await toggle.click();
        await sleep(1000);
      }
    } catch {
      // Toggle not found — already in source mode
    }
  }
}
