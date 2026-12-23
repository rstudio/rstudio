import { test, expect, type Page } from '@playwright/test';
import { installDepIfPrompted } from '@pages/modals.page';

test('an already open result leaves unrelated Yes buttons alone', async ({ page }) => {
  await page.setContent(`
    <div class="gwt-DialogBox">Save workspace?
      <button id="rstudio_dlg_yes" onclick="this.remove()">Yes</button>
    </div>
    <div id="result">New document</div>
  `);
  await installDepIfPrompted(page, page.locator('#result'));
  await expect(page.getByRole('button')).toBeVisible();
});

async function showInstallPrompt(page: Page, state: number, delay = 0): Promise<void> {
  await page.route('http://rstudio.test/', route => route.fulfill({
    contentType: 'text/html',
    body: `
      <iframe srcdoc="<p>Old preview</p>"></iframe>
      <div class="gwt-DialogBox" hidden>Install Required Packages
        <button id="rstudio_dlg_yes" onclick="install()">Yes</button>
      </div>
      <script>
        setTimeout(() => document.querySelector('div').hidden = false, ${delay});
        async function install() {
          document.querySelector('div').hidden = true;
          await fetch('/rpc/install_dependencies', { method: 'POST' });
          await fetch('/events/get_events');
        }
      </script>
    `,
  }));
  await page.route('**/rpc/install_dependencies', route => route.fulfill({ json: { result: 'install' } }));
  await page.route('**/events/get_events', route => route.fulfill({
    json: { result: [
      { type: 'job_updated', data: { job: { id: 'unrelated', state: 5 } } },
      { type: 'job_updated', data: { job: { id: 'install', state } } },
    ] },
  }));
  await page.goto('http://rstudio.test/');
}

test('a late install waits for fresh Viewer output even after the job succeeds', async ({ page }) => {
  // Playwright's locator timeout uses real time even with a mocked page clock.
  // Exercise the old five-second cutoff on this path alone.
  await showInstallPrompt(page, 3, 6000);
  const result = page.frameLocator('iframe').getByText('New preview');
  let resumed = false;
  await Promise.all([
    page.waitForResponse('**/events/get_events').then(async () => {
      await expect(page.frameLocator('iframe').getByText('Old preview')).toBeVisible();
      expect(resumed).toBe(false);
      await page.locator('iframe').evaluate(frame => frame.setAttribute('srcdoc', 'New preview'));
    }),
    installDepIfPrompted(page, result).then(() => { resumed = true; }),
  ]);
  expect(await result.isVisible()).toBe(true);
});

test('install success alone cannot satisfy a preview request', async ({ page }) => {
  await showInstallPrompt(page, 3);
  const result = page.frameLocator('iframe').getByText('New preview');
  await expect(installDepIfPrompted(page, result, 1000))
    .rejects.toThrow(/Command did not resume after dependency installation/);
});

for (const [state, reason] of [[4, 'cancelled'], [5, 'failed']] as const) {
  test(`an install that ${reason} reports the job instead of waiting for the command`, async ({ page }) => {
    await showInstallPrompt(page, state);
    await expect(installDepIfPrompted(page, page.locator('#missing')))
      .rejects.toThrow(`Dependency installation job install ${reason}`);
  });
}
