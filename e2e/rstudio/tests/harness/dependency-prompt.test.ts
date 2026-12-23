import { test, expect } from '@playwright/test';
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

test('waits for the command to resume in the Viewer after a late install prompt', async ({ page }) => {
  await page.setContent(`
    <iframe srcdoc="<p>Old preview</p>"></iframe>
    <div class="gwt-DialogBox" hidden>Install Required Packages
      <button id="rstudio_dlg_yes" onclick="
        this.parentNode.hidden = true;
        setTimeout(() => document.querySelector('iframe').srcdoc = 'New preview', 100);
      ">Yes</button>
    </div>
    <script>setTimeout(() => document.querySelector('div').hidden = false, 100)</script>
  `);
  const result = page.frameLocator('iframe').getByText('New preview');
  await installDepIfPrompted(page, result);
  expect(await result.isVisible()).toBe(true);
});
