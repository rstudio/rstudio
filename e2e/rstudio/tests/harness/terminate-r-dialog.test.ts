import { test, expect, type Page } from '@playwright/test';
import { ensureConsoleIdle } from '@pages/console_pane.page';

const IDE_URL = 'http://rstudio.test/';
const ABORT_DELAY_MS = 1500;
const CONSOLE_DELAY_MS = 1500;

interface StubOptions {
  busy: boolean;
  // caption of the dialog under the topmost "Terminate R" one
  covered?: string;
  // how long R takes to honor an interrupt, which leaves open dialogs
  // showing; by default it never does
  interruptedAfterMs?: number;
  // whether the topmost dialog's Yes and No buttons can be clicked
  canTerminate?: boolean;
  canDecline?: boolean;
  // whether the console goes away when R would have gone idle
  losesConsole?: boolean;
  // whether the new session reports the abort in a modal, as on Server
  reportsAbend?: boolean;
}

function dialogHtml(caption: string, buttons: string, attributes = ''): string {
  return `<div role="alertdialog" aria-label="${caption}" ${attributes}>${caption} ${buttons}</div>`;
}

const terminateButtons = (canTerminate = true, canDecline = true) => `
  <button onclick="terminate()" ${canTerminate ? '' : 'disabled'}>Yes</button>
  <button onclick="closeDialog(this)" ${canDecline ? '' : 'disabled'}>No</button>`;

const ABEND_NOTICE = `
  <div class="gwt-DialogBox" role="alertdialog" aria-label="R Session Error">
    The previous R session was abnormally terminated due to an unexpected crash.
    <button onclick="closeDialog(this)">OK</button>
  </div>`;

// The IDE raises another "Terminate R" dialog for each interrupt request made
// while R stays busy, and makes every dialog but the topmost inert. Aborting R
// takes a while, during which the page still reports a ready, busy session;
// the page then reloads with a new one, which can report ready before it has
// built its console. Returns the number of page loads.
async function showStackedDialogs(page: Page, options: StubOptions): Promise<() => number> {
  const {
    busy, covered = 'Terminate R', interruptedAfterMs, canTerminate, canDecline,
    losesConsole = false, reportsAbend = false,
  } = options;
  let loads = 0;

  await page.route(IDE_URL, (route) => {
    loads++;
    const first = loads === 1;
    const coveredButtons = covered === 'Terminate R' ? terminateButtons() : '<button>Cancel</button>';
    return route.fulfill({
      contentType: 'text/html',
      body: `
        ${first ? `<div id="rstudio_console_input" class="${busy ? 'rstudio-console-busy' : ''}">&gt;</div>` : ''}
        ${first ? dialogHtml(covered, coveredButtons, 'inert') : ''}
        ${first ? dialogHtml('Terminate R', terminateButtons(canTerminate, canDecline)) : ''}
        ${!first && reportsAbend ? ABEND_NOTICE : ''}
        <script>
          const interruptR = () => {
            const goIdle = () => {
              const input = document.getElementById('rstudio_console_input');
              if (${losesConsole})
                input.remove();
              else
                input.classList.remove('rstudio-console-busy');
            };
            // without a delay, R must be idle before the helper next looks
            if (${interruptedAfterMs === 0})
              goIdle();
            else if (${interruptedAfterMs !== undefined})
              setTimeout(goIdle, ${interruptedAfterMs});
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
  const pageLoads = await showStackedDialogs(page, { busy: true, interruptedAfterMs: 0 });
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
  expect(pageLoads()).toBe(1);
});

test('the notice a new session shows about the abort is dismissed', async ({ page }) => {
  await showStackedDialogs(page, { busy: true, reportsAbend: true });
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('a dialog that cannot be confirmed does not hide that R went idle', async ({ page }) => {
  const pageLoads = await showStackedDialogs(page, {
    busy: true, canTerminate: false, interruptedAfterMs: 700,
  });
  // well under the wait for a new session, which isn't coming
  test.setTimeout(15000);
  page.setDefaultTimeout(2000);
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
  expect(pageLoads()).toBe(1);
});

test('a console that is gone after a failed confirmation is not reported as idle', async ({ page }) => {
  await showStackedDialogs(page, {
    busy: true, canTerminate: false, interruptedAfterMs: 700, losesConsole: true,
  });
  page.setDefaultTimeout(2000);
  expect(await ensureConsoleIdle(page)).toBe(false);
});

const blockedDialogCases: [string, StubOptions][] = [
  ['the console is already idle', { busy: false }],
  ['the interrupt lands', { busy: true, interruptedAfterMs: 0 }],
  ['confirming it failed too', { busy: true, interruptedAfterMs: 700, canTerminate: false }],
];

for (const [when, options] of blockedDialogCases) {
  test(`a dialog that cannot be declined is reported when ${when}`, async ({ page }) => {
    await showStackedDialogs(page, { ...options, canDecline: false });
    page.setDefaultTimeout(2000);
    expect(await ensureConsoleIdle(page)).toBe(false);
  });
}

test('a Terminate Running Jobs dialog is left alone', async ({ page }) => {
  await showStackedDialogs(page, { busy: false, covered: 'Terminate Running Jobs' });
  // well under the time a click on a missing button would take to give up
  test.setTimeout(10000);
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog')).toHaveAccessibleName('Terminate Running Jobs');
});
