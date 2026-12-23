// Publishing a Plumber API to Posit Connect.
//
// A Plumber API is published from its source file: the editor toolbar's
// Publish button opens the "Publish to Server" dialog for the API's
// directory, and Publish there hands the directory to rsconnect::deployApp()
// in a separate R process, whose progress the Deploy tab shows.
//
// The deployment itself comes from the rsession, so these tests point it at a
// local stand-in for Connect (see utils/connect-mock.ts) and assert on what
// arrived there.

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
import { holdRpc, waitForRpcResponse } from '@utils/rpc';
import { isolateRsconnectConfig, restoreRsconnectConfig } from '@utils/rsconnect';
import { useSuiteSandbox } from '@utils/sandbox';
import { sessionsRunLocally } from '@utils/session-liveness';

const API_DIR = 'ping-api';
const API_TITLE = 'Ping API';
// What rsconnect::generateAppName() makes of the title.
const API_NAME = 'ping_api';

const API_SOURCE = heredoc`
  #* @get /ping
  function() {
    "pong"
  }
`;

const DEPLOY_DIALOG = 'div.gwt-DialogBox[aria-label="Publish to Server"]';
const DEPLOY_BTN = '#rstudio_deploy_content';
const ACCOUNT_WIZARD = 'div.gwt-DialogBox[aria-label="Connect Account"]';
// Stacked dialogs number their buttons' ids.
const CANCEL_BTN = "[id^='rstudio_dlg_cancel']";
const ACCOUNT_LIST = '#rstudio_rsc_account_list';
const DEPLOY_OUTPUT = '#rstudio_workbench_panel_deploy';

// Bundling takes a snapshot of the API's package dependencies, which looks
// each one up in the package repository.
const DEPLOY_TIMEOUT = 120_000;

// Covers a cold transitive install of one package on a fresh CI runner.
const INSTALL_TIMEOUT = 180_000;

test.describe.serial('publishing a plumber api', () => {
  const sandbox = useSuiteSandbox();
  let consoleActions: ConsolePaneActions;
  let sourceActions: SourcePaneActions;
  let missingPackages: string[] = [];
  let apiPath = '';

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    sourceActions = new SourcePaneActions(page, consoleActions);

    test.setTimeout(2 * INSTALL_TIMEOUT + 60_000);
    missingPackages = await consoleActions.ensurePackages(['plumber', 'rsconnect'], INSTALL_TIMEOUT);
    await consoleActions.clearConsole();

    await isolateRsconnectConfig(page, `${sandbox.dir}/r-config`);
    apiPath = await seedSandboxFile(page, sandbox.dir, `${API_DIR}/plumber.R`, API_SOURCE);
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

  /** Click the Publish button of the API's source file, open in the editor. */
  async function clickPublish(page: Page): Promise<Locator> {
    await sourceActions.sourcePane.publishBtn.click();
    return page.locator(DEPLOY_DIALOG);
  }

  test('the editor offers to publish a Plumber API', async ({ rstudioPage: page }) => {
    skipUnlessPackagesAvailable();

    await openFile(page, apiPath);
    await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 15000 });
  });

  test('publishing without an account asks to connect one', async ({ rstudioPage: page }) => {
    skipUnlessPackagesAvailable();
    // Covers the IDE updating an rsconnect older than it asks for, from source.
    test.setTimeout(600_000);

    await openFile(page, apiPath);
    const dialog = await clickPublish(page);
    // The rsconnect update prompt can show up after installDepIfPrompted has stopped looking.
    await page
      .locator(`${YES_BTN}:visible, ${ACCOUNT_WIZARD}:visible`)
      .first()
      .waitFor({ timeout: 30000 });
    await installDepIfPrompted(page);
    const wizard = page.locator(ACCOUNT_WIZARD);
    await expect(wizard).toBeVisible({ timeout: 30000 });
    await expect(wizard).toContainText('Connect Publishing Account');

    // Declining leaves the publish dialog with no account to publish from.
    await wizard.locator(CANCEL_BTN).click();
    await expect(wizard).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(ACCOUNT_LIST)).toContainText('No accounts connected.');

    // The dialog's buttons are disabled while it lists the API's files, and
    // enabled together once it has: all but Publish, which has no account to
    // publish from (#19870).
    await expect(dialog.locator(CANCEL_BTN)).toBeEnabled({ timeout: 30000 });
    await expect(page.locator(DEPLOY_BTN)).toBeDisabled();

    await dialog.locator(CANCEL_BTN).click();
    await expect(dialog).toBeHidden();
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

    function skipUnlessConnectReachable(): void {
      skipUnlessPackagesAvailable();
      test.skip(!connectReachable, 'the Connect mock is unreachable from a remote rsession');
    }

    /** Publish from the open dialog and wait for the deployment to finish. */
    async function publishAndWait(page: Page, dialog: Locator, deployCount: number): Promise<void> {
      // Left checked, a finished deployment opens the content in a browser.
      await dialog.getByLabel('Launch browser').uncheck();
      await expect(page.locator(DEPLOY_BTN)).toBeEnabled({ timeout: 30000 });
      await page.locator(DEPLOY_BTN).click();
      await expect(dialog).toBeHidden({ timeout: 30000 });

      // The Deploy tab keeps the previous deployment's output until this one
      // starts, so wait for this deployment to reach the server before
      // reading it.
      await expect.poll(() => connect.deploys.length, { timeout: DEPLOY_TIMEOUT }).toBe(deployCount);
      await expect(page.locator(DEPLOY_OUTPUT)).toContainText('Successfully deployed', { timeout: 30000 });
    }

    test('Publish becomes available once the account list arrives', async ({ rstudioPage: page }) => {
      skipUnlessConnectReachable();

      // The dialog asks for the API's files and for the accounts at once.
      // Hold the accounts back so the files arrive first, which is when the
      // dialog's buttons are enabled.
      await openFile(page, apiPath);
      const accounts = await holdRpc(page, 'get_rsconnect_account_list');
      try {
        const dialog = await clickPublish(page);
        const apiFile = dialog.getByRole('row').filter({ hasText: 'plumber.R' });
        await expect(apiFile).toBeVisible({ timeout: 30000 });
        await expect(dialog.locator(CANCEL_BTN)).toBeEnabled({ timeout: 30000 });
        await expect(page.locator(DEPLOY_BTN)).toBeDisabled();

        await accounts.release();
        await expect(dialog.locator(ACCOUNT_LIST)).toContainText(`${connect.accountName}:`, { timeout: 30000 });
        await expect(page.locator(DEPLOY_BTN)).toBeEnabled({ timeout: 30000 });

        await dialog.locator(CANCEL_BTN).click();
        await expect(dialog).toBeHidden();
      } finally {
        await accounts.release();
      }
    });

    test('publishing deploys the API to Posit Connect', async ({ rstudioPage: page }) => {
      skipUnlessConnectReachable();
      test.setTimeout(DEPLOY_TIMEOUT + 90_000);

      await openFile(page, apiPath);
      const dialog = await clickPublish(page);
      await expect(dialog).toBeVisible({ timeout: 30000 });

      // The dialog offers the API's directory, and the account to publish from.
      const apiFile = dialog.getByRole('row').filter({ hasText: 'plumber.R' });
      await expect(apiFile.getByRole('checkbox')).toBeChecked({ timeout: 30000 });
      await expect(dialog.locator(ACCOUNT_LIST)).toContainText(`${connect.accountName}:`);
      await expect(dialog.locator(ACCOUNT_LIST)).toContainText(connect.serverName);

      // The title starts as the directory's name. The content's name is
      // generated from the title on each key-up, and Publish uses whichever
      // name arrived last: enter the title with a single key-up, and wait
      // for the name generated from it.
      const title = dialog.getByLabel('Title:');
      await expect(title).toHaveValue(API_DIR);

      // A modal dialog focuses its first control 100ms after it shows
      // (ModalDialogBase.showModal). A key whose release comes after that
      // goes to that control, and generates no name.
      await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);

      const nameGenerated = waitForRpcResponse(page, 'generate_app_name', {
        request: (request) => (request.postData() ?? '').includes(JSON.stringify(API_TITLE)),
      });
      await title.fill(API_TITLE);
      await title.press('End');
      expect((await nameGenerated).result).toMatchObject({ name: API_NAME, valid: true });

      await publishAndWait(page, dialog, 1);

      expect(connect.content).toEqual([
        { guid: expect.any(String), name: API_NAME, title: API_TITLE },
      ]);
      const [content] = connect.content;
      const [bundle] = connect.bundles;
      expect(connect.bundles).toHaveLength(1);
      expect(bundle.contentGuid).toBe(content.guid);
      expect(bundle.files.sort()).toEqual(['manifest.json', 'plumber.R']);
      expect(bundle.manifest.metadata).toMatchObject({ appmode: 'api', content_category: 'api' });
      expect(Object.keys(bundle.manifest.packages ?? {})).toContain('plumber');
      expect(connect.deploys).toEqual([{ contentGuid: content.guid, bundleId: bundle.id }]);

      await expect(page.locator(DEPLOY_OUTPUT)).toContainText(connect.contentUrl(content.guid));
    });

    test('republishing updates the published API', async ({ rstudioPage: page }) => {
      skipUnlessConnectReachable();
      test.skip(connect.content.length === 0, 'needs the API the previous test published');
      test.setTimeout(DEPLOY_TIMEOUT + 90_000);

      // The editor now knows where the API was published.
      await openFile(page, apiPath);
      await sourceActions.sourcePane.publishMenuBtn.click();
      const destination = page.getByRole('menuitemcheckbox', { name: new RegExp(API_TITLE) });
      await expect(destination).toBeChecked({ timeout: 15000 });
      await page.keyboard.press('Escape');
      await expect(destination).toBeHidden();

      // Publish goes back to that content, without asking for a title.
      const dialog = await clickPublish(page);
      await expect(dialog).toBeVisible({ timeout: 30000 });
      const [content] = connect.content;
      await expect(dialog.getByLabel('Title:')).toBeHidden();
      await expect(dialog).toContainText('Update:');
      await expect(dialog.getByRole('link', { name: connect.dashboardUrl(content.guid) })).toBeVisible();

      await publishAndWait(page, dialog, 2);

      expect(connect.content).toEqual([content]);
      expect(connect.bundles).toHaveLength(2);
      expect(connect.bundles[1].contentGuid).toBe(content.guid);
      expect(connect.deploys[1]).toEqual({ contentGuid: content.guid, bundleId: connect.bundles[1].id });
    });
  });
});
