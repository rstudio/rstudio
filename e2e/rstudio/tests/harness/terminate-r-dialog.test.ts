import { test, expect, type Page } from '@playwright/test';
import { ensureConsoleIdle } from '@pages/console_pane.page';

const IDE_URL = 'http://rstudio.test/';
const ABORT_DELAY_MS = 1500;
const CONSOLE_DELAY_MS = 1500;

interface StubOptions {
  busy: boolean;
  // caption of the dialog under the topmost "Terminate R" one
  covered?: string;
  // whether R honors an interrupt, which leaves open dialogs showing
  interruptible?: boolean;
}

function dialogHtml(caption: string, buttons: string, attributes = ''): string {
  return `<div role="alertdialog" aria-label="${caption}" ${attributes}>${caption} ${buttons}</div>`;
}

const TERMINATE_BUTTONS = `
  <button onclick="terminate()">Yes</button>
  <button onclick="closeDialog(this)">No</button>`;

// The IDE raises another "Terminate R" dialog for each interrupt request made
// while R stays busy, and makes every dialog but the topmost inert. Aborting R
// takes a while, during which the page still reports a ready, busy session;
// the page then reloads with a new one, which can report ready before it has
// built its console. Returns the number of page loads.
async function showStackedDialogs(page: Page, options: StubOptions): Promise<() => number> {
  const { busy, covered = 'Terminate R', interruptible = false } = options;
  let loads = 0;

  await page.route(IDE_URL, (route) => {
    loads++;
    const first = loads === 1;
    const coveredButtons = covered === 'Terminate R' ? TERMINATE_BUTTONS : '<button>Cancel</button>';
    return route.fulfill({
      contentType: 'text/html',
      body: `
        ${first ? `<div id="rstudio_console_input" class="${busy ? 'rstudio-console-busy' : ''}">&gt;</div>` : ''}
        ${first ? dialogHtml(covered, coveredButtons, 'inert') : ''}
        ${first ? dialogHtml('Terminate R', TERMINATE_BUTTONS) : ''}
        <script>
          const interruptR = () => {
            if (${interruptible})
              document.getElementById('rstudio_console_input').classList.remove('rstudio-console-busy');
          };
          interruptR.isEnabled = () => true;
          interruptR.isVisible = () => true;
          window.rstudio = { ready: true, commands: { interruptR } };
          if (${!first}) {
            setTimeout(() => {
              const input = document.createElement('div');
              input.id = 'rstudio_console_input';
              document.body.append(input);
            }, ${CONSOLE_DELAY_MS});
          }

          function terminate() {
            setTimeout(() => location.reload(), ${ABORT_DELAY_MS});
          }

          function closeDialog(button) {
            button.closest('[role="alertdialog"]').remove();
            const dialogs = document.querySelectorAll('[role="alertdialog"]');
            dialogs[dialogs.length - 1]?.removeAttribute('inert');
          }
        </script>
      `,
    });
  });
  await page.goto(IDE_URL);

  return () => loads;
}

test('a stuck console is freed by terminating R, once the new session is up', async ({ page }) => {
  const pageLoads = await showStackedDialogs(page, { busy: true });
  expect(await ensureConsoleIdle(page)).toBe(true);
  expect(await page.locator('#rstudio_console_input').count()).toBe(1);
  expect(pageLoads()).toBe(2);
});

test('an idle console declines every stale Terminate R dialog', async ({ page }) => {
  const pageLoads = await showStackedDialogs(page, { busy: false });
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
  expect(pageLoads()).toBe(1);
});

test('stale Terminate R dialogs are declined when the interrupt lands', async ({ page }) => {
  const pageLoads = await showStackedDialogs(page, { busy: true, interruptible: true });
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
  expect(pageLoads()).toBe(1);
});

test('a Terminate Running Jobs dialog is left alone', async ({ page }) => {
  await showStackedDialogs(page, { busy: false, covered: 'Terminate Running Jobs' });
  // well under the time a click on a missing button would take to give up
  test.setTimeout(10000);
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog')).toHaveAccessibleName('Terminate Running Jobs');
});
