import { test, expect, type Page } from '@playwright/test';
import { ensureConsoleIdle } from '@pages/console_pane.page';

// The IDE raises another "Terminate R" dialog for each interrupt request made
// while R stays busy, and makes every dialog but the topmost inert.
async function showStackedDialogs(page: Page, { busy }: { busy: boolean }): Promise<void> {
  const dialog = (id: string, inert: string) => `
    <div role="alertdialog" id="${id}" ${inert}>Terminate R
      <button onclick="terminate()">Yes</button>
      <button onclick="decline(this)">No</button>
    </div>`;

  await page.setContent(`
    <div id="rstudio_console_input" class="${busy ? 'rstudio-console-busy' : ''}">&gt;</div>
    ${dialog('covered', 'inert')}
    ${dialog('topmost', '')}
    <script>
      const interruptR = () => {};
      interruptR.isEnabled = () => true;
      interruptR.isVisible = () => true;
      window.rstudio = { ready: true, commands: { interruptR } };
      window.terminated = false;

      function terminate() {
        window.terminated = true;
        document.querySelectorAll('[role="alertdialog"]').forEach(el => el.remove());
        document.getElementById('rstudio_console_input').classList.remove('rstudio-console-busy');
      }

      function decline(button) {
        button.closest('[role="alertdialog"]').remove();
        const dialogs = document.querySelectorAll('[role="alertdialog"]');
        dialogs[dialogs.length - 1]?.removeAttribute('inert');
      }
    </script>
  `);
}

const wasTerminated = (page: Page) =>
  page.evaluate(() => (window as unknown as { terminated: boolean }).terminated);

test('a busy console is freed through the topmost of several Terminate R dialogs', async ({ page }) => {
  await showStackedDialogs(page, { busy: true });
  expect(await ensureConsoleIdle(page)).toBe(true);
  expect(await wasTerminated(page)).toBe(true);
});

test('an idle console declines every stale Terminate R dialog', async ({ page }) => {
  await showStackedDialogs(page, { busy: false });
  expect(await ensureConsoleIdle(page)).toBe(true);
  await expect(page.getByRole('alertdialog', { includeHidden: true })).toHaveCount(0);
  expect(await wasTerminated(page)).toBe(false);
});
