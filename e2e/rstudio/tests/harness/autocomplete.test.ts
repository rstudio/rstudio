import { expect, test } from '@playwright/test';
import { AutocompleteActions } from '@actions/autocomplete.actions';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';

test('console cleanup retries Escape if a message consumes it', async ({ page }) => {
  const consoleActions = new ConsolePaneActions(page);
  const actions = new AutocompleteActions(page, consoleActions, new SourcePaneActions(page, consoleActions));
  consoleActions.typeInConsole = async () => {
    await page.setContent(`
      <div id="rstudio_console_input">mea</div>
      <table id="rstudio_popup_completions"><tr><td><span>mean</span></td></tr></table>
      <script>
        const input = document.querySelector('div');
        input.env = { editor: { getValue: () => input.textContent } };
        let escapes = 0;
        document.addEventListener('keydown', event => {
          if (event.key !== 'Escape') return;
          document.body.dataset.escapes = ++escapes;
          if (escapes === 1) document.querySelector('table').remove();
          // A message without a completion grid consumes the next Escape.
          if (escapes === 3) input.textContent = '';
        });
      </script>
    `);
  };

  expect(await actions.getCompletionsInConsole([], 'mea')).toEqual(['mean']);
  await expect(page.locator('body')).toHaveAttribute('data-escapes', '3');
});
