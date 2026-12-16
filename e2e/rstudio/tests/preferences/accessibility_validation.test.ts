import { test, expect } from '@fixtures/rstudio.fixture';
import { clearPref, dismissAllModals } from '@utils/commands';
import { CONFIRM_BTN } from '@pages/modals.page';
import {
  CONSOLE_TAB,
  DIALOG_BOX,
  OPTIONS_APPLY,
  OPTIONS_OK,
  openGlobalOptions,
} from '@pages/global_options.page';

test('Validate accessibility numbers with screen reader support off', async ({
  rstudioPage: page,
}) => {
  const openAccessibility = async () => {
    await openGlobalOptions(page);
    await page.locator('#rstudio_label_accessibility_options').click();
  };
  const delay = page.getByLabel('Milliseconds after typing before speaking results:', {
    exact: true,
  });
  const lines = page.getByLabel('Maximum number of console output lines to read:', {
    exact: true,
  });

  try {
    await openAccessibility();
    await expect(page.getByRole('checkbox', { name: /Screen reader support/ })).not.toBeChecked();

    for (const [input, invalid, valid] of [[delay, '0', '1'], [lines, '1000', '999']] as const) {
      for (const [value, button] of [[invalid, OPTIONS_APPLY], ['', OPTIONS_OK]]) {
        await input.fill(value);
        await page.getByRole('tab', { name: 'Announcements' }).click();
        await page.locator(CONSOLE_TAB).click();
        await page.locator(button).click();
        await expect(page.locator(CONFIRM_BTN)).toBeVisible();
        await page.locator(CONFIRM_BTN).click();
        await expect(input).toBeFocused();
      }
      await input.fill(valid);
    }

    await page.locator(OPTIONS_OK).click();
    await expect(page.locator(OPTIONS_OK)).toBeHidden();
    await openAccessibility();
    await expect(delay).toHaveValue('1');
    await expect(lines).toHaveValue('999');
  } finally {
    await dismissAllModals(page);
    await page.waitForSelector(DIALOG_BOX, { state: 'detached' });
    await clearPref(page, 'typing_status_delay_ms');
    await clearPref(page, 'screenreader_console_announce_limit');
  }
});
