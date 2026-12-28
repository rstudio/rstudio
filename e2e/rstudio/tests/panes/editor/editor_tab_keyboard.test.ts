// Keyboard use of the editor tab strip (#20139): arrow keys only move focus, in
// the order the tabs are displayed, Enter or Space opens the focused document, and
// Delete closes it.

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@fixtures/rstudio.fixture';
import { CONSOLE_INPUT, executeInConsole } from '@pages/console_pane.page';
import { CANCEL_BTN, CONFIRM_BTN, NO_BTN, YES_BTN } from '@pages/modals.page';
import { documentOpen, executeCommand, resetSourcePaneState } from '@utils/commands';
import { TIMEOUTS, sleep } from '@utils/constants';
import { expectHoldsFor } from '@utils/expect-holds';
import { removeSandboxFile, seedSandboxFile } from '@utils/files';
import { holdRpc } from '@utils/rpc';
import { useSuiteSandbox } from '@utils/sandbox';
import { SOURCE_WINDOW_URL, closeSourceWindows } from '@utils/source-windows';
import {
  MENU_KEYS, TAB_CLOSE_BUTTON, dragMiddleSplitter, expectMenuBelowTab, holdKey, swapTabs,
} from '@utils/tab-strip';

const SOURCE_TABS = '.rstudio_source_panel [role="tab"]';
const EDITOR_INPUT = '.rstudio_source_panel .ace_text-input';

// Outlasts the deferred commands that move focus into an editor.
const SETTLE_MS = 500;

// Long enough for the strip to scroll, animated or not.
const SCROLL_MS = 5000;

test.describe('Editor tab strip keyboard use (#20139)', () => {
  const sandbox = useSuiteSandbox();
  let files: string[] = [];

  test.afterEach(async ({ rstudioPage: page }) => {
    await closeSourceWindows(page);
    await resetSourcePaneState(page);
    for (const file of files)
      await removeSandboxFile(page, file);
    files = [];
  });

  function editorTab(page: Page, name: string): Locator {
    return page.locator(SOURCE_TABS).filter({ hasText: name });
  }

  /** Open a saved file for each name, in order, leaving the last one selected. */
  async function openFiles(page: Page, names: string[]): Promise<Locator[]> {
    for (const name of names) {
      const file = await seedSandboxFile(page, sandbox.dir, name, `# ${name}\n`);
      files.push(file);
      await documentOpen(page, file);
    }
    return names.map((name) => editorTab(page, name));
  }

  async function select(tab: Locator): Promise<void> {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }

  async function activeText(page: Page): Promise<string> {
    return page.evaluate(() => window.rstudio!.documents.activeEditor()!.getValue());
  }

  const focusedEditor = (page: Page) => page.locator(`${EDITOR_INPUT}:focus`);

  /** Select a document and type in it. */
  async function makeUnsaved(page: Page, tab: Locator): Promise<void> {
    await select(tab);
    await expect(focusedEditor(page)).toHaveCount(1);
    await page.keyboard.type('x');
    await expect.poll(() => page.evaluate(() => window.rstudio!.documents.active()!.dirty)).toBe(true);
  }

  async function pressDeleteOn(page: Page, tab: Locator): Promise<void> {
    await tab.focus();
    await expect(tab).toBeFocused();
    await page.keyboard.press('Delete');
  }

  test('Enter opens the focused document in its editor', async ({ rstudioPage: page }) => {
    const [first, second] = await openFiles(page, ['enter_a.R', 'enter_b.R']);
    await second.focus();
    await page.keyboard.press('ArrowLeft');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expect(first).toBeFocused();
      await expect(second).toHaveAttribute('aria-selected', 'true');
    });

    await page.keyboard.press('Enter');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`${EDITOR_INPUT}:focus`)).toHaveCount(1);
    expect(await activeText(page)).toContain('enter_a.R');
  });

  for (const key of ['Enter', 'Space']) {
    test(`holding ${key} does not change the document`, async ({ rstudioPage: page }) => {
      const [first, second] = await openFiles(page, ['hold_a.R', 'hold_b.R']);
      await second.focus();
      await page.keyboard.press('ArrowLeft');
      await holdKey(page, key);
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(`${EDITOR_INPUT}:focus`)).toHaveCount(1);
      await expectHoldsFor(SETTLE_MS, async () => {
        expect(await activeText(page)).toBe('# hold_a.R\n');
      });
    });
  }

  test('arrows follow the displayed order after a drag', async ({ rstudioPage: page }) => {
    const [a, b, c] = await openFiles(page, ['drag_a.R', 'drag_b.R', 'drag_c.R']);
    await swapTabs(page, a, b);

    await select(b);
    await b.focus();
    await page.keyboard.press('ArrowRight');
    await expectHoldsFor(SETTLE_MS, async () => {
      await expect(a).toBeFocused();
      await expect(b).toHaveAttribute('aria-selected', 'true');
    });
    await page.keyboard.press('ArrowRight');
    await expect(c).toBeFocused();
  });

  test.describe('closing with Delete', () => {
    /** Focus must land there and stay, whatever else the close sets off. */
    async function expectFocusStaysOn(target: Locator): Promise<void> {
      await expect(target).toBeFocused();
      await expectHoldsFor(SETTLE_MS, () => expect(target).toBeFocused());
    }

    test('Delete closes an unselected tab', async ({ rstudioPage: page }) => {
      const [a, b, c] = await openFiles(page, ['close_a.R', 'close_b.R', 'close_c.R']);
      await pressDeleteOn(page, a);
      await expect(a).toHaveCount(0);
      await expectFocusStaysOn(b);
      await expect(c).toHaveAttribute('aria-selected', 'true');
    });

    test('Delete on the selected tab focuses its neighbor', async ({ rstudioPage: page }) => {
      const [a, b, c] = await openFiles(page, ['near_a.R', 'near_b.R', 'near_c.R']);
      // The most recent document is selected next, whichever is nearest.
      await select(a);
      await select(b);
      await b.focus();
      await page.evaluate((editor) => {
        document.addEventListener('focusin', (event) => {
          if ((event.target as Element).matches(editor))
            document.body.dataset.pwEditorFocused = 'true';
        });
        delete document.body.dataset.pwEditorFocused;
      }, EDITOR_INPUT);

      await page.keyboard.press('Delete');
      await expect(b).toHaveCount(0);
      await expectFocusStaysOn(c);
      await expect(a).toHaveAttribute('aria-selected', 'true');
      expect(await page.evaluate(() => document.body.dataset.pwEditorFocused)).toBeUndefined();
    });

    test('Delete follows the displayed order', async ({ rstudioPage: page }) => {
      const [a, b] = await openFiles(page, ['order_a.R', 'order_b.R', 'order_c.R']);
      await swapTabs(page, a, b);
      await pressDeleteOn(page, b);
      await expect(b).toHaveCount(0);
      await expectFocusStaysOn(a);
    });

    test('Cancel returns focus to the tab', async ({ rstudioPage: page }) => {
      const [, b, c] = await openFiles(page, ['cancel_a.R', 'cancel_b.R', 'cancel_c.R']);
      await makeUnsaved(page, b);
      await select(c);
      await pressDeleteOn(page, b);
      await page.locator(CANCEL_BTN).click();
      await expectFocusStaysOn(b);
    });

    test('canceling the file name of a new document returns focus to the tab', async ({ rstudioPage: page }) => {
      const tab = page.locator(SOURCE_TABS);
      await makeUnsaved(page, tab);
      await pressDeleteOn(page, tab);
      await page.locator(YES_BTN).click();
      const dialog = page.getByRole('dialog', { name: /^Save File/ });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expectFocusStaysOn(tab);
    });

    test('a document that takes focus when shown does not keep it', async ({ rstudioPage: page }) => {
      await executeInConsole(page, 'View(list(a = 1, b = 2), "taker")', { wait: true });
      const explorer = editorTab(page, 'taker');
      await expect(explorer).toHaveAttribute('aria-selected', 'true');
      // It also takes focus when its data arrives, whatever the user is doing.
      await expect(page.locator('.rstudio_source_panel').getByText('List of length 2')).toBeVisible();
      await expect(page.locator('.rstudio_source_panel :focus')).toHaveCount(1);
      const [a] = await openFiles(page, ['taker_a.R']);
      await pressDeleteOn(page, a);
      await expect(a).toHaveCount(0);
      await expect(explorer).toHaveAttribute('aria-selected', 'true');
      await expectFocusStaysOn(explorer);
    });

    for (const [name, button] of [['Save', YES_BTN], ["Don't Save", NO_BTN]]) {
      test(`${name} moves focus along`, async ({ rstudioPage: page }) => {
        const [, b, c] = await openFiles(page, ['prompt_a.R', 'prompt_b.R', 'prompt_c.R']);
        await makeUnsaved(page, b);
        await pressDeleteOn(page, b);
        await page.locator(button).click();
        await expect(b).toHaveCount(0);
        await expectFocusStaysOn(c);
      });
    }

    for (const where of ['tab', 'editor']) {
      test(`an ordinary close after a cancel focuses the editor, from the ${where}`, async ({ rstudioPage: page }) => {
        const [, b] = await openFiles(page, ['later_a.R', 'later_b.R', 'later_c.R']);
        await makeUnsaved(page, b);
        await pressDeleteOn(page, b);
        await page.locator(CANCEL_BTN).click();
        await expectFocusStaysOn(b);
        if (where === 'editor') {
          await page.locator('.rstudio_source_panel .ace_content:visible').first().click();
          await expect(focusedEditor(page)).toHaveCount(1);
        }

        await executeCommand(page, 'closeSourceDoc');
        await page.locator(YES_BTN).click();
        await expect(b).toHaveCount(0);
        await expectHoldsFor(SETTLE_MS, () => expect(focusedEditor(page)).toHaveCount(1));
      });
    }

    for (const where of ['the console', 'another tab']) {
      test(`a canceled close does not take focus from a later dialog, from ${where}`, async ({ rstudioPage: page }) => {
        const [a, b] = await openFiles(page, ['stale_a.R', 'stale_b.R']);
        await makeUnsaved(page, b);
        await pressDeleteOn(page, b);
        await page.locator(CANCEL_BTN).click();
        await expectFocusStaysOn(b);
        if (where === 'the console') {
          await page.locator(CONSOLE_INPUT).focus();
        } else {
          await page.keyboard.press('ArrowLeft');
          await expect(a).toBeFocused();
        }

        // Declining a personal library opens a second dialog from the first, whose
        // button is gone by the time the second one tries to return focus to it.
        const context = {
          cranMirrorConfigured: [true], selectedRepositoryNames: ['CRAN'], packageArchiveExtension: ['.tgz'],
          defaultLibraryPath: ['/library'], defaultLibraryWriteable: [false], writeableLibraryPaths: [],
          defaultUserLibraryPath: ['~/library'], devModeOn: [false],
        };
        const rpc = /\/rpc\/get_package_install_context(?:\?|$)/;
        await page.route(rpc, (route) => route.fulfill({ json: { result: context } }));
        try {
          await executeCommand(page, 'installPackage');
          await page.getByRole('alertdialog', { name: 'Create Package Library' }).locator(NO_BTN).click();
          const second = page.getByRole('alertdialog', { name: 'Install Packages' });
          await second.locator(CONFIRM_BTN).click();
          await expect(second).toBeHidden();
        } finally {
          await page.unroute(rpc);
        }
        await expectHoldsFor(SETTLE_MS, () => expect(b).not.toBeFocused());
      });
    }

    test('Cancel after a mouse close still returns to the editor', async ({ rstudioPage: page }) => {
      const [, b] = await openFiles(page, ['mouse_a.R', 'mouse_b.R', 'mouse_c.R']);
      await makeUnsaved(page, b);
      await b.locator(TAB_CLOSE_BUTTON).click();
      await page.locator(CANCEL_BTN).click();
      await expect(focusedEditor(page)).toHaveCount(1);
      await expect(b).toHaveAttribute('aria-selected', 'true');
    });

    test('closing the last document focuses the console input', async ({ rstudioPage: page }) => {
      const tab = page.locator(SOURCE_TABS);
      await expect(tab).toHaveCount(1);
      await pressDeleteOn(page, tab);
      await expect(tab).toHaveCount(0);
      await expectFocusStaysOn(page.locator(CONSOLE_INPUT));
    });

    for (const where of ['the console', 'another tab']) {
      test(`focus moved to ${where} during a slow save stays there`, async ({ rstudioPage: page }) => {
        const [a, b] = await openFiles(page, ['slow_a.R', 'slow_b.R', 'slow_c.R']);
        await makeUnsaved(page, b);
        const target = where === 'the console' ? page.locator(CONSOLE_INPUT) : a;
        const held = [await holdRpc(page, 'save_document'), await holdRpc(page, 'save_document_diff')];
        try {
          await pressDeleteOn(page, b);
          await page.locator(YES_BTN).click();
          await expect(b).toBeFocused();
          if (target === a)
            await page.keyboard.press('ArrowLeft');
          else
            await target.focus();
          await expect(target).toBeFocused();
          await expect(b).toHaveCount(1);
        } finally {
          for (const rpc of held)
            await rpc.release();
        }
        await expect(b).toHaveCount(0);
        await expectFocusStaysOn(target);
      });
    }

    test('the last tab in a source window closes the window', async ({ rstudioPage: page }) => {
      await openFiles(page, ['window.R']);
      const opened = page.context().waitForEvent('page');
      await executeCommand(page, 'popoutDoc');
      const satellite = await opened;
      await satellite.waitForURL(SOURCE_WINDOW_URL);
      const tab = editorTab(satellite, 'window.R');
      await expect(tab).toBeVisible({ timeout: TIMEOUTS.fileOpen });
      const closed = satellite.waitForEvent('close');
      await pressDeleteOn(satellite, tab);
      await closed;
    });

    test('Delete typed in the editor closes nothing', async ({ rstudioPage: page }) => {
      const [a, b] = await openFiles(page, ['typed_a.R', 'typed_b.R']);
      await select(b);
      await expect(focusedEditor(page)).toHaveCount(1);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Delete');
      await page.keyboard.type('ab');
      await page.keyboard.press('Backspace');
      expect(await activeText(page)).toBe('a');
      await expect(a).toBeVisible();
      await expect(b).toBeVisible();
    });

    test('the mouse still focuses the next editor', async ({ rstudioPage: page }) => {
      const [, b] = await openFiles(page, ['next_a.R', 'next_b.R', 'next_c.R']);
      await select(b);
      await b.locator(TAB_CLOSE_BUTTON).click();
      await expect(b).toHaveCount(0);
      await expect(focusedEditor(page)).toHaveCount(1);
    });
  });

  test.describe('context menu', () => {
    const menu = (page: Page) => page.locator('#rstudio_editor_tab_context');

    for (const key of MENU_KEYS) {
      test(`${key} opens it below the focused tab`, async ({ rstudioPage: page }) => {
        const [a, b, c] = await openFiles(page, ['menu_a.R', 'menu_b.R', 'menu_c.R']);
        await a.focus();
        await page.keyboard.press(key);
        await expectMenuBelowTab(page, menu(page), a);

        await page.keyboard.press('Escape');
        await expect(menu(page)).toBeHidden();
        await expect(a).toBeFocused();
        await expect(c).toHaveAttribute('aria-selected', 'true');

        // Close acts as Delete does.
        await page.keyboard.press(key);
        await expectMenuBelowTab(page, menu(page), a);
        // Close All and Close All Others are after it.
        for (const step of ['End', 'ArrowUp', 'ArrowUp'])
          await page.keyboard.press(step);
        await expect(page.locator('#rstudio_tab_close')).toHaveClass(/gwt-MenuItem-selected/);
        await page.keyboard.press('Enter');
        await expect(a).toHaveCount(0);
        await expectHoldsFor(SETTLE_MS, () => expect(b).toBeFocused());
        await expect(c).toHaveAttribute('aria-selected', 'true');
      });
    }

    async function closeAllFrom(page: Page, tab: Locator): Promise<void> {
      await tab.focus();
      await page.keyboard.press('Shift+F10');
      await expectMenuBelowTab(page, menu(page), tab);
      for (const step of ['End', 'ArrowUp'])
        await page.keyboard.press(step);
      await expect(page.locator('#rstudio_tab_close_all')).toHaveClass(/gwt-MenuItem-selected/);
      await page.keyboard.press('Enter');
    }

    for (const which of ['selected', 'unselected']) {
      test(`Close All on the ${which} tab focuses the console input`, async ({ rstudioPage: page }) => {
        const [a, b, c] = await openFiles(page, ['all_a.R', 'all_b.R', 'all_c.R']);
        await select(b);
        await closeAllFrom(page, which === 'selected' ? b : c);
        for (const tab of [a, b, c])
          await expect(tab).toHaveCount(0);
        await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
        await expectHoldsFor(SETTLE_MS, () => expect(page.locator(CONSOLE_INPUT)).toBeFocused());
      });
    }

    for (const [name, steps] of [['Close', ['End', 'ArrowUp', 'ArrowUp']], ['Close All', ['End', 'ArrowUp']]] as const) {
      test(`holding Enter on ${name} runs nothing in the console`, async ({ rstudioPage: page }) => {
        const tab = page.locator(SOURCE_TABS);
        await expect(tab).toHaveCount(1);
        await page.locator(CONSOLE_INPUT).focus();
        await page.keyboard.type('held_20139 <- 1');
        await tab.focus();
        await page.keyboard.press('Shift+F10');
        await expectMenuBelowTab(page, menu(page), tab);
        for (const step of steps)
          await page.keyboard.press(step);
        await holdKey(page, 'Enter');
        await expect(tab).toHaveCount(0);
        await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
        await expectHoldsFor(SETTLE_MS, async () => {
          expect(await page.locator('#rstudio_console_input').innerText()).toContain('held_20139 <- 1');
        });

        // The next press is a new one.
        await page.keyboard.press('Enter');
        await expect(page.locator('#rstudio_console_input')).not.toContainText('held_20139');
        await executeInConsole(page, 'rm(held_20139)', { wait: true });
      });
    }

    test('holding Enter on Close does not answer the prompt it opens', async ({ rstudioPage: page }) => {
      const [, b] = await openFiles(page, ['ask_a.R', 'ask_b.R']);
      await makeUnsaved(page, b);
      await b.focus();
      await page.keyboard.press('Shift+F10');
      await expectMenuBelowTab(page, menu(page), b);
      for (const step of ['End', 'ArrowUp', 'ArrowUp'])
        await page.keyboard.press(step);
      await holdKey(page, 'Enter');
      await expect(page.locator(CANCEL_BTN)).toBeVisible();
      await expectHoldsFor(SETTLE_MS, () => expect(page.locator(CANCEL_BTN)).toBeVisible());
      await page.locator(CANCEL_BTN).click();
      await expect(b).toBeFocused();
    });

    test('canceling a file name during Close All returns focus to the tab', async ({ rstudioPage: page }) => {
      const untitled = page.locator(SOURCE_TABS).first();
      await makeUnsaved(page, untitled);
      const [b, c] = await openFiles(page, ['multi_b.R', 'multi_c.R']);
      await makeUnsaved(page, b);
      await closeAllFrom(page, c);
      await page.getByRole('alertdialog').getByRole('button', { name: 'Save Selected', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /^Save File/ });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(c).toBeFocused();
      await expectHoldsFor(SETTLE_MS, () => expect(c).toBeFocused());
    });

    test('canceling Close All returns focus to the tab', async ({ rstudioPage: page }) => {
      const [a, b] = await openFiles(page, ['undo_a.R', 'undo_b.R']);
      await makeUnsaved(page, b);
      await closeAllFrom(page, a);
      await page.locator(CANCEL_BTN).click();
      await expect(a).toBeFocused();
      await expectHoldsFor(SETTLE_MS, () => expect(a).toBeFocused());
    });

    for (const [name, button] of [['Save', YES_BTN], ["Don't Save", NO_BTN]]) {
      // Tabs close in order, each selecting the next one.
      for (const where of ['before', 'after']) {
        test(`${name} in Close All, on a tab ${where} the unsaved one, focuses the console input`, async ({ rstudioPage: page }) => {
          const [a, b] = await openFiles(page, ['answer_a.R', 'answer_b.R']);
          await makeUnsaved(page, where === 'before' ? b : a);
          await closeAllFrom(page, where === 'before' ? a : b);
          await page.locator(button).click();
          for (const tab of [a, b])
            await expect(tab).toHaveCount(0);
          await expect(page.locator(CONSOLE_INPUT)).toBeFocused();
          await expectHoldsFor(SETTLE_MS, () => expect(page.locator(CONSOLE_INPUT)).toBeFocused());
        });
      }
    }

    test('a right-click still opens it at the pointer', async ({ rstudioPage: page }) => {
      const [a] = await openFiles(page, ['pointer_a.R', 'pointer_b.R']);
      const box = (await a.boundingBox())!;
      const x = box.x + 40;
      await page.mouse.click(x, box.y + box.height / 2, { button: 'right' });
      await expect(menu(page)).toBeVisible();
      // Popup menus have a -6px margin.
      expect(Math.abs((await menu(page).boundingBox())!.x + 6 - x)).toBeLessThanOrEqual(2);
      await page.keyboard.press('Escape');
      await expect(menu(page)).toBeHidden();
    });
  });

  test.describe('with more tabs than fit', () => {
    const NAMES = [1, 2, 3, 4, 5].map((i) => `overflowing_with_a_long_name_${i}.R`);
    const minimizeLeft = async (page: Page) =>
      (await page.locator('#rstudio_Source_pane [class*="rstudio_panel_min_btn"]').first().boundingBox())!.x;

    // Pressing the mouse focuses an editor tab. If that scrolled the tab into
    // view, the release would land on something else and the click would be lost.
    test('a partly hidden tab can still be clicked', async ({ rstudioPage: page }) => {
      const tabs = await openFiles(page, NAMES);
      // Not the last one: with no tab after it, it can't scroll out from under the mouse.
      const target = tabs[3];
      await select(tabs[0]);
      // Leave only the start of the tab showing, clear of the button that lists
      // hidden tabs, which overlaps the strip's end.
      const point = await target.evaluate((tab, right) => {
        const strip = tab.parentElement!.parentElement!;
        const shown = 80;
        strip.scrollLeft = 0;
        strip.scrollLeft = tab.getBoundingClientRect().left + shown - right;
        const box = tab.getBoundingClientRect();
        return { x: box.left + 25, y: box.top + box.height / 2, cutOff: box.right - right };
      }, await minimizeLeft(page));
      expect(point.cutOff, 'the tab has to be cut off').toBeGreaterThan(50);

      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await sleep(90);
      await page.mouse.up();
      await expect(target).toHaveAttribute('aria-selected', 'true');
    });

    test('a slow close elsewhere keeps the focused tab in view', async ({ rstudioPage: page }) => {
      const tabs = await openFiles(page, NAMES);
      const last = tabs[tabs.length - 1];
      // Selected next, at the far end from the tab that will have focus.
      await select(tabs[1]);
      await makeUnsaved(page, tabs[0]);
      const held = [await holdRpc(page, 'save_document'), await holdRpc(page, 'save_document_diff')];
      const expectLastInView = async () => {
        const box = (await last.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(await minimizeLeft(page));
      };
      try {
        await pressDeleteOn(page, tabs[0]);
        await page.locator(YES_BTN).click();
        await expect(tabs[0]).toBeFocused();
        await page.keyboard.press('End');
        await expect(last).toBeFocused();
        await expect(expectLastInView).toPass({ timeout: SCROLL_MS });
      } finally {
        for (const rpc of held)
          await rpc.release();
      }
      await expect(tabs[0]).toHaveCount(0);
      await expect(last).toBeFocused();
      await expectHoldsFor(SETTLE_MS, expectLastInView);
    });

    test('resizing the pane keeps the focused tab in view', async ({ rstudioPage: page }) => {
      const tabs = await openFiles(page, NAMES);
      const last = tabs[tabs.length - 1];
      const expectLastInView = async () => {
        const box = (await last.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(await minimizeLeft(page));
      };
      await select(tabs[0]);
      await tabs[0].focus();
      await page.keyboard.press('End');
      await expect(expectLastInView).toPass({ timeout: SCROLL_MS });

      await dragMiddleSplitter(page, -30);
      try {
        await expect(last).toBeFocused();
        await expect(expectLastInView).toPass({ timeout: SCROLL_MS });
        await expectHoldsFor(SETTLE_MS, expectLastInView);
      } finally {
        await dragMiddleSplitter(page, 30);
      }
    });
  });
});
