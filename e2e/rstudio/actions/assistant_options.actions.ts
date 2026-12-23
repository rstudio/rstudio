import type { Locator, Page } from 'playwright';
import { expect } from '@playwright/test';
import { AssistantOptions } from '../pages/assistant_options.page';
import { ConsolePaneActions } from './console_pane.actions';
import { sleep } from '../utils/constants';
import { executeCommand } from '../utils/commands';
import { waitForRpcResponse } from '../utils/rpc';

// How long the Posit Assistant install/update check may take: a network
// manifest fetch.
const INSTALL_CHECK_TIMEOUT = 30000;

// How long the install prompt may trail the check's answer. The prompt opens
// in the handler of that answer, so this only covers the page getting to it.
const INSTALL_PROMPT_GRACE = 3000;

export class AssistantOptionsActions {
  readonly page: Page;
  readonly assistantOptions: AssistantOptions;
  readonly consolePaneActions: ConsolePaneActions;

  constructor(page: Page, consolePaneActions: ConsolePaneActions) {
    this.page = page;
    this.assistantOptions = new AssistantOptions(page);
    this.consolePaneActions = consolePaneActions;
  }

  /** Accept the Posit Assistant install/update prompt if it is showing, then dismiss "Installation Complete" */
  private async acceptUpdateDialog(): Promise<void> {
    // Snapshot: acts only if the prompt is already rendered. selectProvider()
    // waits for it to appear.
    const updateBtn = this.page.locator('#rstudio_dlg_yes');
    if (!(await updateBtn.isVisible())) {
      return;
    }
    await updateBtn.click();
    console.log('Accepted Posit Assistant update dialog');

    // Wait for "Installation Complete" dialog and dismiss it. This wait IS
    // legitimate -- the install runs asynchronously and the OK button only
    // appears once it completes.
    const installOkBtn = this.page.locator('#rstudio_dlg_ok');
    await installOkBtn.click({ timeout: 30000 });
    console.log('Dismissed Installation Complete dialog');
    await sleep(500);
  }

  /**
   * Select `label` in one of the provider dropdowns. Choosing a Posit provider
   * starts an asynchronous install/update check that can end in an install
   * prompt; see the check through and complete the install, so the prompt's
   * modal cannot intercept later configuration clicks (issue #18350).
   *
   * With the addon installed and current the check ends without showing
   * anything, which waiting for the prompt can only learn by timing out. So
   * wait for the check's own answer (chat_check_for_updates), and give the
   * prompt a moment to follow it.
   */
  private async selectProvider(select: Locator, label: string): Promise<void> {
    // The check runs from the dropdown's change handler: no change, no check.
    const selected = (await select.locator('option:checked').textContent())?.trim();
    const startsCheck = label.startsWith('Posit') && selected !== label;
    const check = startsCheck
      ? waitForRpcResponse(this.page, 'chat_check_for_updates', { timeout: INSTALL_CHECK_TIMEOUT })
        .then(() => true, () => false)
      : null;

    await select.selectOption({ label });
    await sleep(1000);

    if (check === null) {
      return;
    }

    // An unanswered check has had its 30 seconds; either way the prompt is
    // now due at once or not at all. confirmOptions() still accepts one that
    // turns up later.
    await check;
    await this.page
      .locator('#rstudio_dlg_yes')
      .waitFor({ state: 'visible', timeout: INSTALL_PROMPT_GRACE })
      .catch(() => {});
    await this.acceptUpdateDialog();
  }

  /**
   * Confirm (OK) the Options dialog, retrying until it actually closes. While a
   * Posit Assistant install/update check is in flight, OK is blocked and pops a
   * "Checking for Updates" warning instead of closing (issue #18350); accept a
   * late-appearing install prompt and dismiss that warning, then retry.
   */
  private async confirmOptions(): Promise<void> {
    await expect(async () => {
      // A blocked OK leaves a "Checking for Updates" warning whose OK button is
      // #rstudio_dlg_ok. Dismiss it before accepting any install prompt, so it
      // cannot coexist with the install-complete dialog (same id).
      const warningOk = this.page.locator('#rstudio_dlg_ok');
      if (await warningOk.isVisible()) {
        await warningOk.click();
      }

      await this.acceptUpdateDialog();

      if (await this.assistantOptions.optionsOkButton.isVisible()) {
        await this.assistantOptions.optionsOkButton.click();
      }

      await expect(this.assistantOptions.optionsOkButton).toBeHidden({ timeout: 2000 });
    }).toPass({ timeout: 60000 });
  }

  async setupAssistantOptions(provider: string): Promise<void> {
    await executeCommand(this.page, 'showOptions');
    await this.page.waitForSelector('#rstudio_preferences_confirm', { timeout: 15000 });

    await expect(this.assistantOptions.assistantTab).toBeVisible({ timeout: 15000 });
    await this.assistantOptions.assistantTab.click();
    await expect(this.assistantOptions.assistantPanel).toBeVisible();
    await sleep(1000);

    console.log(`Configuring code assistant: ${provider}`);
    const options = await this.assistantOptions.codeAssistantSelect.locator('option').all();
    let matchedLabel: string | undefined;
    for (const option of options) {
      const label = await option.textContent();
      if (label?.startsWith(provider)) {
        matchedLabel = label;
        break;
      }
    }
    if (!matchedLabel) {
      throw new Error(`No code assistant option starting with "${provider}"`);
    }
    await this.selectProvider(this.assistantOptions.codeAssistantSelect, matchedLabel);

    await this.assistantOptions.showCodeSuggestionsSelect.selectOption({ label: 'Automatically' });
    await sleep(1000);

    if (!(await this.assistantOptions.enableNesCheckbox.isChecked())) {
      await this.assistantOptions.enableNesCheckbox.click();
    }
    await sleep(1000);

    await this.confirmOptions();
  }

  async setChatProvider(provider: string): Promise<void> {
    await executeCommand(this.page, 'showOptions');
    await this.page.waitForSelector('#rstudio_preferences_confirm', { timeout: 15000 });

    await expect(this.assistantOptions.assistantTab).toBeVisible({ timeout: 15000 });
    await this.assistantOptions.assistantTab.click();
    await expect(this.assistantOptions.assistantPanel).toBeVisible();
    await sleep(1000);

    console.log(`Setting chat provider: ${provider}`);
    await this.selectProvider(this.assistantOptions.chatProviderSelect, provider);
    await this.confirmOptions();

    // Toggle sidebar twice to refresh a potentially stale chat pane
    await executeCommand(this.page, 'toggleSidebar');
    await sleep(1000);
    await executeCommand(this.page, 'toggleSidebar');
    await sleep(1000);
    await this.consolePaneActions.clearConsole();
  }

  async getChatProviderValue(): Promise<string> {
    await executeCommand(this.page, 'showOptions');
    await this.page.waitForSelector('#rstudio_preferences_confirm', { timeout: 15000 });

    await expect(this.assistantOptions.assistantTab).toBeVisible({ timeout: 15000 });
    await this.assistantOptions.assistantTab.click();
    await expect(this.assistantOptions.assistantPanel).toBeVisible();
    await sleep(1000);

    const value = await this.assistantOptions.chatProviderSelect.inputValue();

    await this.confirmOptions();

    return value;
  }
}
