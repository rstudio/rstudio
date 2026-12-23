// The Toggle Minimize commands put a quadrant away and bring it back, the way
// its header's Minimize button does, so the gesture can have a keyboard
// shortcut (#6073).
//
// The per-test reset ends any zoom or maximize and leaves one Untitled
// document, so every test starts with all four quadrants open.

import { test, expect } from '@fixtures/rstudio.fixture';
import {
  clearPref,
  dismissAllModals,
  documentCloseAllNoSave,
  executeCommand,
  getPref,
  isCommandChecked,
  resetSourcePaneState,
  setPref,
} from '@utils/commands';
import {
  ACCESSIBILITY_PANEL,
  ACCESSIBILITY_TAB,
  GLOBAL_OPTIONS_DIALOG,
  OPTIONS_OK,
  openGlobalOptions,
} from '@pages/global_options.page';
import { writeAndOpenFile } from '@utils/files';
import { useSuiteSandbox } from '@utils/sandbox';
import { SOURCE_WINDOW_URL, closeSourceWindows } from '@utils/source-windows';
import { TIMEOUTS } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { BACKUP_BINDINGS, RESTORE_BINDINGS, writeAppBindings } from '@utils/keybindings';
import { focusConsole } from '@pages/console_pane.page';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import type { Locator, Page } from 'playwright';

const SOURCE_PANE = '#rstudio_Source_pane';
const CONSOLE_PANE = '#rstudio_Console_pane';
const TABSET1_PANE = '#rstudio_TabSet1_pane';
const TABSET2_PANE = '#rstudio_TabSet2_pane';
const FILES_PANEL = '#rstudio_workbench_panel_files';
const HISTORY_PANEL = '#rstudio_workbench_panel_history';

// Outlasts the 250ms quadrant animation, for checks that nothing moved.
const NO_CHANGE_WINDOW_MS = 1000;

interface Quadrant {
  command: string;
  name: string;
  pane: string;
  // The other quadrant in the same column, which fills it while this one is
  // minimized.
  sibling: string;
}

const SOURCE: Quadrant = { command: 'minimizeSource', name: 'Source', pane: SOURCE_PANE, sibling: CONSOLE_PANE };
const CONSOLE: Quadrant = { command: 'minimizeConsole', name: 'Console', pane: CONSOLE_PANE, sibling: SOURCE_PANE };
const TABSET1: Quadrant = { command: 'minimizeTabSet1', name: 'TabSet1', pane: TABSET1_PANE, sibling: TABSET2_PANE };
const TABSET2: Quadrant = { command: 'minimizeTabSet2', name: 'TabSet2', pane: TABSET2_PANE, sibling: TABSET1_PANE };

function minimizedRegion(page: Page, quadrant: Quadrant): Locator {
  return page.getByRole('region', { name: `${quadrant.name} minimized`, exact: true });
}

async function expectMinimized(page: Page, quadrant: Quadrant): Promise<void> {
  await expect(minimizedRegion(page, quadrant)).toBeVisible();
  await expect(page.locator(quadrant.pane)).toBeHidden();
  await expect(page.locator(quadrant.sibling)).toBeVisible();
}

async function hasFocusWithin(page: Page, pane: string): Promise<boolean> {
  return page.locator(pane).evaluate(el => el.contains(document.activeElement));
}

async function isEditorFocused(page: Page): Promise<boolean> {
  return page.locator(SOURCE_PANE).evaluate(el => {
    const focused = document.activeElement;
    return focused !== null && el.contains(focused) && focused.classList.contains('ace_text-input');
  });
}

async function focusEditor(page: Page): Promise<void> {
  await executeCommand(page, 'activateSource');
  await expect.poll(() => isEditorFocused(page), { message: 'precondition: focus in the editor' }).toBe(true);
}

// Swap the Console with TabSet1, the quadrant to the right of Source, through
// the Pane Layout options; running it again swaps them back.
async function swapConsoleAndTabSet1(page: Page): Promise<void> {
  await executeCommand(page, 'paneLayout');
  const leftBottom = page.locator('#rstudio_pane_layout_left_bottom select');
  const rightTop = page.locator('#rstudio_pane_layout_right_top select');
  await expect(leftBottom).toBeVisible();

  const rightTopText = await rightTop.evaluate(el => {
    const select = el as HTMLSelectElement;
    return select.options[select.selectedIndex].text;
  });
  await leftBottom.evaluate((el, text) => {
    const select = el as HTMLSelectElement;
    const index = [...select.options].findIndex(option => option.text === text);
    if (index < 0)
      throw new Error(`no option '${text}'`);
    select.selectedIndex = index;
    select.dispatchEvent(new Event('change'));
  }, rightTopText);

  await page.locator(OPTIONS_OK).click();
  await expect(page.locator(GLOBAL_OPTIONS_DIALOG)).toHaveCount(0);
}

async function reloadPage(page: Page): Promise<void> {
  await page.reload();
  await page.waitForFunction(() => window.rstudio?.ready === true, null, { timeout: TIMEOUTS.sessionRestart });
}

async function expectOpen(page: Page, quadrant: Quadrant): Promise<void> {
  await expect(minimizedRegion(page, quadrant)).toBeHidden();
  await expect(page.locator(quadrant.pane)).toBeVisible();
  await expect(page.locator(quadrant.sibling)).toBeVisible();
}

test.describe('Toggle Minimize pane commands (#6073)', () => {
  const sandbox = useSuiteSandbox();

  for (const quadrant of [SOURCE, CONSOLE, TABSET1, TABSET2]) {
    test(`${quadrant.command} minimizes ${quadrant.name}, and again restores it`, async ({ rstudioPage: page }) => {
      await expectOpen(page, quadrant);

      await executeCommand(page, quadrant.command);
      await expectMinimized(page, quadrant);

      await executeCommand(page, quadrant.command);
      await expectOpen(page, quadrant);
    });
  }

  // A zoom hides the frames' Minimize buttons. A state change fired at a
  // zoomed pane, or at the sibling the zoom hid, would leave PaneManager's
  // zoom bookkeeping behind, and a stale zoom re-zooms the next pane that
  // raises itself (#18444). The Zoom Console checkmark reads that bookkeeping.
  // Ending the zoom animates the columns unless motion is reduced, and the
  // minimize waits for that, so both are covered.
  for (const reducedMotion of [false, true]) {
    test.describe(`reduced motion ${reducedMotion ? 'on' : 'off'}`, () => {
      let fixtureReducedMotion: boolean;

      test.beforeEach(async ({ rstudioPage: page }) => {
        fixtureReducedMotion = await getPref(page, 'reduced_motion') as boolean;
        await setPref(page, 'reduced_motion', reducedMotion);
      });

      test.afterEach(async ({ rstudioPage: page }) => {
        await setPref(page, 'reduced_motion', fixtureReducedMotion);
      });

      // The zoomed pane, the sibling the zoom hid, and a pane in the column
      // the zoom collapsed.
      for (const quadrant of [CONSOLE, SOURCE, TABSET2]) {
        test(`${quadrant.command} ends a Console zoom, then minimizes ${quadrant.name}`, async ({ rstudioPage: page }) => {
          await executeCommand(page, 'layoutZoomConsole');
          await expect(page.locator(TABSET1_PANE)).toBeHidden();
          expect(await isCommandChecked(page, 'layoutZoomConsole'), 'precondition: Console zoomed').toBe(true);

          await executeCommand(page, quadrant.command);
          await expectMinimized(page, quadrant);
          await expect.poll(
            () => isCommandChecked(page, 'layoutZoomConsole'),
            { message: 'the zoom bookkeeping should be cleared' },
          ).toBe(false);
          for (const pane of [SOURCE_PANE, CONSOLE_PANE, TABSET1_PANE, TABSET2_PANE].filter(p => p !== quadrant.pane))
            await expect(page.locator(pane), `${pane} after the zoom ends`).toBeVisible();
        });
      }

      // A column zoom leaves the quadrants' states alone; only the zoom
      // bookkeeping says the other column is collapsed.
      test('minimizeTabSet2 ends a left column zoom, then minimizes TabSet2', async ({ rstudioPage: page }) => {
        await executeCommand(page, 'layoutZoomLeftColumn');
        await expect(page.locator(TABSET1_PANE)).toBeHidden();

        await executeCommand(page, TABSET2.command);
        await expectMinimized(page, TABSET2);
        for (const pane of [SOURCE_PANE, CONSOLE_PANE, TABSET1_PANE])
          await expect(page.locator(pane), `${pane} after the zoom ends`).toBeVisible();
      });

      // The zoom's end resets every quadrant to normal, so the direction has to
      // come from the state the user can see, here a minimized strip. The strip
      // hides with focus in it, which has to move into the pane.
      test('minimizeConsole under a left column zoom restores a minimized Console', async ({ rstudioPage: page }) => {
        await executeCommand(page, CONSOLE.command);
        await expectMinimized(page, CONSOLE);
        await executeCommand(page, 'layoutZoomLeftColumn');
        await expect(page.locator(TABSET1_PANE)).toBeHidden();
        const stripButton = minimizedRegion(page, CONSOLE).getByRole('button').first();
        await stripButton.focus();
        await expect(stripButton).toBeFocused();

        await executeCommand(page, CONSOLE.command);
        await expectOpen(page, CONSOLE);
        for (const pane of [TABSET1_PANE, TABSET2_PANE])
          await expect(page.locator(pane), `${pane} after the zoom ends`).toBeVisible();
        await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
          expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(false);
        });
        await expect.poll(
          () => hasFocusWithin(page, CONSOLE_PANE),
          { message: 'focus should be in the restored Console' },
        ).toBe(true);
      });

      // The first toggle minimizes once the zoom's animation has ended; the
      // second gets there first. Both run in one task, so the second is always
      // in time. With reduced motion the first finishes before the second
      // starts, and the second rightly restores the pane.
      if (!reducedMotion) {
        test('minimizeConsole run twice as a Console zoom ends leaves it minimized', async ({ rstudioPage: page }) => {
          await executeCommand(page, 'layoutZoomConsole');
          await expect(page.locator(TABSET1_PANE)).toBeHidden();

          await page.evaluate((command) => {
            window.rstudio!.commands[command]();
            window.rstudio!.commands[command]();
          }, CONSOLE.command);
          await expectMinimized(page, CONSOLE);
          await expect(page.locator(TABSET1_PANE)).toBeVisible();
          await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
            expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(true);
          });
        });
      }

      // Minimizing hides the focused element with its pane, so focus moves to
      // the sibling that expands rather than dropping to the page body.
      for (const quadrant of [TABSET1, CONSOLE]) {
        test(`minimizing a focused ${quadrant.name} moves focus to its sibling`, async ({ rstudioPage: page }) => {
          if (quadrant === CONSOLE)
            await focusConsole(page);
          else
            await page.locator(`${quadrant.pane} [role="tab"][aria-selected="true"]`).first().focus();
          expect(await hasFocusWithin(page, quadrant.pane), 'precondition: focus in the pane').toBe(true);

          await executeCommand(page, quadrant.command);
          await expectMinimized(page, quadrant);
          await expect.poll(
            () => hasFocusWithin(page, quadrant.sibling),
            { message: `focus should move to ${quadrant.sibling}` },
          ).toBe(true);
        });
      }

      // A toggle leaves focus that is elsewhere alone, including once the
      // restore animation ends, when the layout would focus the Console.
      test('restoring Console leaves focus in Source', async ({ rstudioPage: page }) => {
        await executeCommand(page, CONSOLE.command);
        await expectMinimized(page, CONSOLE);
        await executeCommand(page, 'activateSource');
        await expect.poll(() => hasFocusWithin(page, SOURCE_PANE)).toBe(true);

        await executeCommand(page, CONSOLE.command);
        await expectOpen(page, CONSOLE);
        await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
          expect(await hasFocusWithin(page, SOURCE_PANE), 'focus in Source').toBe(true);
        });
      });

      // Restoring hides the minimized strip, and with it a focused tab there,
      // so focus has to move into the pane rather than drop to the page body.
      test('restoring from a focused minimized strip moves focus into the pane', async ({ rstudioPage: page }) => {
        await executeCommand(page, TABSET1.command);
        const region = minimizedRegion(page, TABSET1);
        const selectedTab = region.getByRole('tab', { selected: true });
        await selectedTab.focus();
        await expect(selectedTab).toBeFocused();

        await executeCommand(page, TABSET1.command);
        await expectOpen(page, TABSET1);
        await expect.poll(
          () => hasFocusWithin(page, TABSET1_PANE),
          { message: 'focus should be in the restored TabSet1' },
        ).toBe(true);
      });
    });
  }

  // With no documents open, the Source quadrant is hidden and the Console
  // fills the column; neither frame offers Minimize. Minimizing the Console
  // would bring up an empty Source pane in its place.
  test('with no documents open, minimizing Source or Console changes nothing', async ({ rstudioPage: page }) => {
    await documentCloseAllNoSave(page);
    await expect(page.locator(SOURCE_PANE)).toBeHidden();
    await expect(page.locator(CONSOLE_PANE)).toBeVisible();

    for (const quadrant of [CONSOLE, SOURCE]) {
      await executeCommand(page, quadrant.command);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await page.locator(CONSOLE_PANE).isVisible(), `Console after ${quadrant.command}`).toBe(true);
        expect(await page.locator(SOURCE_PANE).isVisible(), `Source after ${quadrant.command}`).toBe(false);
        expect(await minimizedRegion(page, CONSOLE).isVisible(), `Console minimized after ${quadrant.command}`).toBe(false);
        expect(await minimizedRegion(page, SOURCE).isVisible(), `Source minimized after ${quadrant.command}`).toBe(false);
      });
    }
  });

  // The commands have no default shortcut, and custom ones load only at startup.
  test('holding a shortcut assigned to minimizeConsole minimizes it once', async ({ rstudioPage: page }) => {
    const consoleActions = new ConsolePaneActions(page);
    await consoleActions.executeInConsole(BACKUP_BINDINGS);
    try {
      await consoleActions.executeInConsole(writeAppBindings({ [CONSOLE.command]: 'Ctrl+Alt+Shift+K' }));
      await reloadPage(page);
      await focusConsole(page);

      await page.keyboard.down('Control');
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      for (let i = 0; i < 4; i++)
        await page.keyboard.down('K');
      await page.keyboard.up('K');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');
      await page.keyboard.up('Control');

      await expectMinimized(page, CONSOLE);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(true);
      });
    } finally {
      await consoleActions.executeInConsole(RESTORE_BINDINGS);
      await reloadPage(page);
    }
  });

  // focus_shortcut_minimizes_pane: a pane's own shortcut, pressed while focus
  // is already where it puts focus, minimizes the pane. These tests press the
  // keys, since running the command any other way doesn't count.
  test('by default, Ctrl+2 in the Console leaves it open', async ({ rstudioPage: page }) => {
    const fixtureValue = await getPref(page, 'focus_shortcut_minimizes_pane') as boolean;
    try {
      await clearPref(page, 'focus_shortcut_minimizes_pane');
      await focusConsole(page);

      await page.keyboard.press('Control+2');
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(false);
        expect(await hasFocusWithin(page, CONSOLE_PANE), 'focus in the Console').toBe(true);
      });
    } finally {
      await setPref(page, 'focus_shortcut_minimizes_pane', fixtureValue);
    }
  });

  test('the Keyboard section of the Accessibility options turns the setting on', async ({ rstudioPage: page }) => {
    const fixtureValue = await getPref(page, 'focus_shortcut_minimizes_pane') as boolean;
    try {
      await setPref(page, 'focus_shortcut_minimizes_pane', false);
      await openGlobalOptions(page);
      await page.locator(ACCESSIBILITY_TAB).click();
      const panel = page.locator(ACCESSIBILITY_PANEL);
      await expect(panel.getByText('Keyboard', { exact: true })).toBeVisible();
      const checkbox = panel.getByRole('checkbox', { name: "Pressing a pane's shortcut again minimizes the pane" });
      await expect(checkbox).not.toBeChecked();

      await checkbox.check();
      await page.locator(OPTIONS_OK).click();
      await expect(page.locator(GLOBAL_OPTIONS_DIALOG)).toHaveCount(0);
      await expect.poll(() => getPref(page, 'focus_shortcut_minimizes_pane')).toBe(true);
    } finally {
      await dismissAllModals(page);
      await setPref(page, 'focus_shortcut_minimizes_pane', fixtureValue);
    }
  });

  // A popped-out document's window has no panes. Ctrl+1 there must not reach
  // PaneManager, which would build a second workbench around the editor.
  test('Ctrl+1 in a popped-out document leaves its editor usable', async ({ rstudioPage: page }) => {
    try {
      const detached = page.context().waitForEvent('page');
      await executeCommand(page, 'popoutDoc');
      const satellite = await detached;
      await satellite.waitForURL(SOURCE_WINDOW_URL);
      const editor = satellite.locator('.ace_editor').first();
      await expect(editor).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      await editor.click();
      await expect(satellite.locator('.ace_text-input').first()).toBeFocused();

      await satellite.keyboard.press('Control+1');
      await satellite.keyboard.type('popout_marker');
      await expect(editor).toBeVisible();
      await expect(editor.locator('.ace_line').first()).toContainText('popout_marker');
    } finally {
      await closeSourceWindows(page);
      await resetSourcePaneState(page);
    }
  });

  test.describe('with focus_shortcut_minimizes_pane on', () => {
    let fixtureValue: boolean;

    test.beforeEach(async ({ rstudioPage: page }) => {
      fixtureValue = await getPref(page, 'focus_shortcut_minimizes_pane') as boolean;
      await setPref(page, 'focus_shortcut_minimizes_pane', true);
    });

    test.afterEach(async ({ rstudioPage: page }) => {
      await setPref(page, 'focus_shortcut_minimizes_pane', fixtureValue);
    });

    test('Ctrl+2 in the Console minimizes it, and Ctrl+2 again brings it back', async ({ rstudioPage: page }) => {
      await focusConsole(page);

      await page.keyboard.press('Control+2');
      await expectMinimized(page, CONSOLE);
      await expect.poll(() => hasFocusWithin(page, SOURCE_PANE), { message: 'focus should move to Source' }).toBe(true);

      await page.keyboard.press('Control+2');
      await expectOpen(page, CONSOLE);
      await expect.poll(() => hasFocusWithin(page, CONSOLE_PANE), { message: 'focus should be in the Console' }).toBe(true);
    });

    test('Ctrl+2 from Source moves focus to the Console and leaves it open', async ({ rstudioPage: page }) => {
      await focusEditor(page);

      await page.keyboard.press('Control+2');
      await expect.poll(() => hasFocusWithin(page, CONSOLE_PANE)).toBe(true);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(false);
      });
    });

    test('Ctrl+1 in the editor minimizes Source', async ({ rstudioPage: page }) => {
      await focusEditor(page);

      await page.keyboard.press('Control+1');
      await expectMinimized(page, SOURCE);
      await expect.poll(() => hasFocusWithin(page, CONSOLE_PANE), { message: 'focus should move to the Console' }).toBe(true);
    });

    // The find bar is in the Source pane, but Ctrl+1 is how people get from it
    // back to the text.
    test('Ctrl+1 in the find bar returns to the editor and leaves Source open', async ({ rstudioPage: page }) => {
      await focusEditor(page);
      await executeCommand(page, 'findReplace');
      const findInput = page.locator(SOURCE_PANE).getByRole('textbox', { name: 'Find', exact: true });
      await expect(findInput).toBeFocused();

      await page.keyboard.press('Control+1');
      await expect.poll(() => isEditorFocused(page), { message: 'focus should return to the editor' }).toBe(true);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, SOURCE).isVisible(), 'Source minimized').toBe(false);
      });
    });

    test('Ctrl+1 in the visual editor minimizes Source', async ({ rstudioPage: page }) => {
      const sourceActions = new SourcePaneActions(page, new ConsolePaneActions(page));
      await sourceActions.newDocument('newMarkdownDoc');
      await sourceActions.ensureVisualMode();
      const content = page.locator(`${SOURCE_PANE} .ProseMirror`).first();
      await content.click();
      await expect.poll(
        () => content.evaluate(el => el.contains(document.activeElement)),
        { message: 'precondition: focus in the visual editor' },
      ).toBe(true);

      await page.keyboard.press('Control+1');
      await expectMinimized(page, SOURCE);
    });

    test('Ctrl+1 in a visual editor code chunk minimizes Source', async ({ rstudioPage: page }) => {
      const sourceActions = new SourcePaneActions(page, new ConsolePaneActions(page));
      await writeAndOpenFile(page, sandbox.dir, 'minimize_visual_chunk.Rmd', '---\ntitle: chunk\n---\n\n```{r}\n1 + 1\n```\n');
      await sourceActions.ensureVisualMode();
      const chunk = page.locator(`${SOURCE_PANE} .ProseMirror .ace_editor`).first();
      await chunk.click();
      await expect(chunk.locator('.ace_text-input')).toBeFocused();

      await page.keyboard.press('Control+1');
      await expectMinimized(page, SOURCE);
    });

    // Show History puts focus in the History tab, so a second press finds it
    // there.
    test('Ctrl+4 pressed twice minimizes the pane holding History', async ({ rstudioPage: page }) => {
      await page.keyboard.press('Control+4');
      await expect.poll(() => hasFocusWithin(page, TABSET1_PANE), { message: 'precondition: focus in History' }).toBe(true);

      await page.keyboard.press('Control+4');
      await expectMinimized(page, TABSET1);
    });

    // Show Files leaves focus where it is, so its second press minimizes only
    // once focus has been moved into the tab.
    test('Ctrl+5 with focus in Files minimizes the pane holding Files', async ({ rstudioPage: page }) => {
      await page.keyboard.press('Control+5');
      const filesButton = page.locator(FILES_PANEL).getByRole('button').first();
      await filesButton.focus();
      await expect(filesButton).toBeFocused();

      await page.keyboard.press('Control+5');
      await expectMinimized(page, TABSET2);
    });

    test('Ctrl+5 pressed twice from the Console shows Files and leaves it showing', async ({ rstudioPage: page }) => {
      await executeCommand(page, 'activatePlots');
      await expect(page.locator(FILES_PANEL)).toBeHidden();
      await focusConsole(page);

      await page.keyboard.press('Control+5');
      await expect(page.locator(FILES_PANEL)).toBeVisible();
      expect(await hasFocusWithin(page, CONSOLE_PANE), 'Show Files leaves focus in the Console').toBe(true);

      await page.keyboard.press('Control+5');
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await page.locator(FILES_PANEL).isVisible(), 'Files showing').toBe(true);
        expect(await minimizedRegion(page, TABSET2).isVisible(), 'TabSet2 minimized').toBe(false);
      });
    });

    // With no documents open, a tab set sharing the Source column fills it
    // and has no Minimize. Ctrl+4 there keeps its usual move to History's
    // search box rather than doing nothing.
    test('Ctrl+4 in History filling the Source column still focuses its search box', async ({ rstudioPage: page }) => {
      await swapConsoleAndTabSet1(page);
      try {
        await documentCloseAllNoSave(page);
        await expect(page.locator(SOURCE_PANE)).toBeHidden();
        await expect(page.locator(TABSET1_PANE)).toBeVisible();

        await page.keyboard.press('Control+4');
        const search = page.locator(HISTORY_PANEL).getByRole('searchbox').or(page.locator(`${HISTORY_PANEL} input[type="text"]`)).first();
        await expect(search).toBeFocused();
        const button = page.locator(HISTORY_PANEL).getByRole('button').first();
        await button.focus();
        await expect(button).toBeFocused();

        await page.keyboard.press('Control+4');
        await expect(search).toBeFocused();
      } finally {
        await dismissAllModals(page);
        await swapConsoleAndTabSet1(page);
      }
    });

    // Each repeat of a held key would otherwise toggle the pane again.
    test('holding Ctrl+2 in the Console minimizes it once', async ({ rstudioPage: page }) => {
      await focusConsole(page);

      await page.keyboard.down('Control');
      for (let i = 0; i < 4; i++)
        await page.keyboard.down('2');
      await page.keyboard.up('2');
      await page.keyboard.up('Control');

      await expectMinimized(page, CONSOLE);
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(true);
      });
    });

    // Minimizing the Console moves focus into the script, where a fresh Ctrl+2
    // means the Terminal; a repeat must not get that far.
    test('holding Ctrl+2 in the Console, with a shell script open, minimizes it once', async ({ rstudioPage: page }) => {
      await writeAndOpenFile(page, sandbox.dir, 'minimize_held_key.sh', 'echo hello\n');
      await focusConsole(page);

      await page.keyboard.down('Control');
      await page.keyboard.down('2');
      await expectMinimized(page, CONSOLE);
      await expect.poll(() => hasFocusWithin(page, SOURCE_PANE), { message: 'focus should move to the script' }).toBe(true);
      await page.keyboard.down('2');
      await page.keyboard.up('2');
      await page.keyboard.up('Control');

      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(true);
      });
      await documentCloseAllNoSave(page);
    });

    // Code that runs the command wants the Console shown, wherever focus is.
    test('running Move Focus to Console from code leaves the Console open', async ({ rstudioPage: page }) => {
      await focusConsole(page);

      await executeCommand(page, 'activateConsole');
      await expectHoldsFor(NO_CHANGE_WINDOW_MS, async () => {
        expect(await minimizedRegion(page, CONSOLE).isVisible(), 'Console minimized').toBe(false);
      });
    });
  });
});
