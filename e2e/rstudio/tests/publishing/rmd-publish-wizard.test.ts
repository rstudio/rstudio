// The Publish wizard, as an R Markdown document reaches it.
//
// A document is published through a wizard: which service, then whether to
// publish the source or the rendered output, then a last page that lists the
// files and the account to publish from, with the wizard's Publish button.
// These tests cover when that button is available (#19870); the deployment
// itself is covered for a Plumber API in tests/plumber/plumber-publish.test.ts.

import { test, expect } from '@fixtures/rstudio.fixture';
import { externalServerUrl } from '@fixtures/server.fixture';
import type { Locator, Page } from '@playwright/test';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { executeInConsoleChecked } from '@pages/console_pane.page';
import { YES_BTN, installDepIfPrompted } from '@pages/modals.page';
import { dismissAllModals } from '@utils/commands';
import { ConnectMock } from '@utils/connect-mock';
import { openFile, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { holdRpc } from '@utils/rpc';
import { isolateRsconnectConfig, restoreRsconnectConfig } from '@utils/rsconnect';
import { useSuiteSandbox } from '@utils/sandbox';
import { sessionsRunLocally } from '@utils/session-liveness';

const RMD_SOURCE = heredoc`
  ---
  title: "Report"
  output: html_document
  ---

  A report.
`;

const PUBLISH_WIZARD = 'div.gwt-DialogBox[aria-label="Publish"]';
// A wizard's choices and its confirm button take their ids from their labels.
// The wizard builds a page per service and kind of content, so the ids on
// those pages repeat; only the page that is showing is of interest.
const CONNECT_CHOICE = '#rstudio_label_posit_connect_wizard_page';
const SOURCE_CHOICE = '#rstudio_label_publish_document_with_source_code_wizard_page:visible';
const PUBLISH_BTN = '#rstudio_label_publish_wizard_confirm';
const ACCOUNT_WIZARD = 'div.gwt-DialogBox[aria-label="Connect Account"]';
// Stacked dialogs number their buttons' ids.
const CANCEL_BTN = "[id^='rstudio_dlg_cancel']";
const ACCOUNT_LIST = '#rstudio_rsc_account_list:visible';

// Covers a cold transitive install of one package on a fresh CI runner.
const INSTALL_TIMEOUT = 180_000;

test.describe.serial('publishing an R Markdown document', () => {
  const sandbox = useSuiteSandbox();
  let consoleActions: ConsolePaneActions;
  let sourceActions: SourcePaneActions;
  let missingPackages: string[] = [];
  let rmdPath = '';

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    sourceActions = new SourcePaneActions(page, consoleActions);

    test.setTimeout(2 * INSTALL_TIMEOUT + 60_000);
    missingPackages = await consoleActions.ensurePackages(['rmarkdown', 'rsconnect'], INSTALL_TIMEOUT);
    await consoleActions.clearConsole();

    await isolateRsconnectConfig(page, `${sandbox.dir}/r-config`);
    rmdPath = await seedSandboxFile(page, sandbox.dir, 'report/report.Rmd', RMD_SOURCE);
  });

  test.afterAll(async ({ rstudioPage: page }) => {
    // A dialog left open by a failed test would keep the console from taking
    // the command.
    await dismissAllModals(page);
    await restoreRsconnectConfig(page);
  });

  function skipUnlessPackagesAvailable(): void {
    test.skip(
      missingPackages.length > 0,
      `required R packages not available: ${missingPackages.join(', ')}`,
    );
  }

  /**
   * Click the Publish button of the document, open in the editor, and step
   * the wizard to the page that publishes its source to Posit Connect.
   */
  async function openPublishPage(page: Page): Promise<Locator> {
    await sourceActions.sourcePane.publishBtn.click();
    // The rsconnect update prompt can show up after installDepIfPrompted has stopped looking.
    await page
      .locator(`${YES_BTN}:visible, ${PUBLISH_WIZARD}:visible`)
      .first()
      .waitFor({ timeout: 30000 });
    await installDepIfPrompted(page);
    const wizard = page.locator(PUBLISH_WIZARD);
    await wizard.locator(CONNECT_CHOICE).click({ timeout: 30000 });
    await wizard.locator(SOURCE_CHOICE).click();
    return wizard;
  }

  /** The document's entry in the list of files to publish. */
  function documentRow(wizard: Locator): Locator {
    return wizard.getByRole('row').filter({ hasText: 'report.Rmd', visible: true });
  }

  test('the wizard does not publish without an account', async ({ rstudioPage: page }) => {
    skipUnlessPackagesAvailable();
    // Covers the IDE updating an rsconnect older than it asks for, from source.
    test.setTimeout(600_000);

    await openFile(page, rmdPath);
    const wizard = await openPublishPage(page);
    const accountWizard = page.locator(ACCOUNT_WIZARD);
    await expect(accountWizard).toBeVisible({ timeout: 30000 });

    // Declining leaves the page with no account to publish from.
    await accountWizard.locator(CANCEL_BTN).click();
    await expect(accountWizard).toBeHidden();
    await expect(wizard.locator(ACCOUNT_LIST)).toContainText('No accounts connected.');

    // The wizard's buttons are disabled while the page lists the document's
    // files, and enabled together once it has: all but Publish.
    await expect(documentRow(wizard)).toBeVisible({ timeout: 30000 });
    await expect(wizard.locator(CANCEL_BTN)).toBeEnabled({ timeout: 30000 });
    await expect(wizard.locator(PUBLISH_BTN)).toBeDisabled();

    await wizard.locator(CANCEL_BTN).click();
    await expect(wizard).toBeHidden();
  });

  test.describe('with a Posit Connect account', () => {
    let connect: ConnectMock;
    let connectReachable = false;

    test.beforeAll(async ({ rstudioPage: page, mode }) => {
      connect = await ConnectMock.start();

      // The mock listens on this machine's loopback, which only an rsession
      // on this machine can reach.
      connectReachable = missingPackages.length === 0 && sessionsRunLocally(mode, externalServerUrl());
      if (connectReachable)
        await executeInConsoleChecked(page, connect.registerAccountCall());
    });

    test.afterAll(async () => {
      // Unset if beforeAll failed before the mock started. The account goes
      // with the suite's rsconnect configuration.
      await connect?.close();
    });

    test('the wizard offers to publish once the account list arrives', async ({ rstudioPage: page }) => {
      skipUnlessPackagesAvailable();
      test.skip(!connectReachable, 'the Connect mock is unreachable from a remote rsession');

      // The page asks for the document's files and for the accounts at once.
      // Hold the accounts back so the files arrive first, which is when the
      // wizard's buttons are enabled.
      await openFile(page, rmdPath);
      const accounts = await holdRpc(page, 'get_rsconnect_account_list');
      try {
        const wizard = await openPublishPage(page);
        await expect(documentRow(wizard)).toBeVisible({ timeout: 30000 });
        await expect(wizard.locator(CANCEL_BTN)).toBeEnabled({ timeout: 30000 });
        await expect(wizard.locator(PUBLISH_BTN)).toBeDisabled();

        await accounts.release();
        await expect(wizard.locator(ACCOUNT_LIST)).toContainText(`${connect.accountName}:`, { timeout: 30000 });
        await expect(wizard.locator(PUBLISH_BTN)).toBeEnabled({ timeout: 30000 });

        await wizard.locator(CANCEL_BTN).click();
        await expect(wizard).toBeHidden();
      } finally {
        await accounts.release();
      }
    });
  });
});
