// Publishing plumber2 APIs from the editor (#16529).
//
// A plumber2 API is defined by a _server.yml that names its engine and lists
// its route files, which can sit in subfolders. The Publish button is offered
// on the _server.yml as well as on route files, and publishing a route file
// deploys the nearest folder at or above it that has a _server.yml rather
// than the file's own folder.
//
// Nothing here reaches a Connect server: the tests stop at what the IDE
// decides before a deployment starts.

import * as path from 'path';

import type { Page } from 'playwright';

import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { executeInConsoleChecked } from '@pages/console_pane.page';
import {
  CANCEL_BTN,
  CONFIRM_BTN,
  dismissBlockingModals,
  installDepIfPrompted,
} from '@pages/modals.page';
import { openFile, seedSandboxFile } from '@utils/files';
import { heredoc } from '@utils/heredoc';
import { rPathLiteral } from '@utils/r';
import { useSuiteSandbox } from '@utils/sandbox';

const ROUTES = heredoc`
  #* @get /ping
  function() {
    "pong"
  }
`;

const PLUMBER2_ONLY_ROUTES = heredoc`
  #* @any /ping
  function() {
    "pong"
  }
`;

// By its title, which a toolbar too narrow for the button's text still has.
const RUN_API_BTN =
  "xpath=//div[@role='tabpanel' and not(contains(@style, 'display: none'))]//button[@title='Run the Plumber API']";
const DEPLOYMENTS_MENU_BTN =
  "xpath=//div[@role='tabpanel' and not(contains(@style, 'display: none'))]//*[starts-with(@id,'rstudio_show_deployments_editor')]";
const FAKE_SERVER = 'plumber2-e2e';
const FAKE_ACCOUNT = 'tester';
const NOT_PUBLISHABLE_DIALOG = 'div.gwt-DialogBox[aria-label="API Not Publishable"]';
const PUBLISH_DIALOG = 'div.gwt-DialogBox[aria-label="Publish to Server"]';

test.describe('plumber2 publishing (#16529)', () => {
  const sandbox = useSuiteSandbox();
  let consoleActions: ConsolePaneActions;
  let sourceActions: SourcePaneActions;

  test.beforeAll(async ({ rstudioPage: page }) => {
    consoleActions = new ConsolePaneActions(page);
    sourceActions = new SourcePaneActions(page, consoleActions);
  });

  test.afterEach(async () => {
    await consoleActions.resetSourcePane();
  });

  test('Publish is offered on a plumber2 _server.yml', async ({ rstudioPage: page }) => {
    const serverYml = await seedSandboxFile(
      page,
      sandbox.dir,
      'plumber2-api/_server.yml',
      heredoc`
        engine: plumber2
        routes:
          - routes/ping.R
      `,
    );
    await seedSandboxFile(page, sandbox.dir, 'plumber2-api/routes/ping.R', ROUTES);

    await openFile(page, serverYml);
    await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });
  });

  test('Publish is not offered on a _server.yml for another engine', async ({
    rstudioPage: page,
  }) => {
    // The plumber2 file goes second, so that its Publish button appearing
    // shows the first file had been given the time to get one too.
    const otherYml = await seedSandboxFile(
      page,
      sandbox.dir,
      'other-api/_server.yml',
      'engine: fiery\n',
    );
    const plumber2Yml = await seedSandboxFile(
      page,
      sandbox.dir,
      'second-plumber2-api/_server.yml',
      'engine: plumber2\n',
    );

    await openFile(page, otherYml);
    await openFile(page, plumber2Yml);
    await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });

    await openFile(page, otherYml);
    await expect(sourceActions.sourcePane.publishBtn).toBeHidden();
  });

  test('a route file only plumber2 can run is publishable but has no Run API', async ({
    rstudioPage: page,
  }) => {
    const plumber2Only = await seedSandboxFile(
      page,
      sandbox.dir,
      'plumber2-only/api.R',
      PLUMBER2_ONLY_ROUTES,
    );
    const shared = await seedSandboxFile(page, sandbox.dir, 'shared-routes/api.R', ROUTES);

    await openFile(page, plumber2Only);
    await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });

    // The file plumber can run goes second, so that its Run API button
    // appearing shows the first file had been given the time to get one too.
    await openFile(page, shared);
    await expect(page.locator(RUN_API_BTN)).toBeVisible({ timeout: 10000 });

    await openFile(page, plumber2Only);
    await expect(sourceActions.sourcePane.publishBtn).toBeVisible();
    await expect(page.locator(RUN_API_BTN)).toBeHidden();
  });

  test('publishing routes with no entrypoint says what is missing', async ({
    rstudioPage: page,
  }) => {
    // 180s covers a cold transitive install on a fresh CI runner.
    test.setTimeout(300_000);
    const rsconnectAvailable = await consoleActions.ensurePackage('rsconnect', 180_000);
    test.skip(!rsconnectAvailable, 'required R package not available: rsconnect');
    await consoleActions.clearConsole();

    // Neither plumber.R, entrypoint.R nor a _server.yml: rsconnect has no
    // way to tell that this folder is an API.
    const routes = await seedSandboxFile(page, sandbox.dir, 'no-entrypoint/api.R', ROUTES);
    await openFile(page, routes);

    await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });
    await sourceActions.sourcePane.publishBtn.click();

    // An rsconnect older than the IDE asks for is offered an update first.
    await installDepIfPrompted(page);

    const dialog = page.locator(NOT_PUBLISHABLE_DIALOG);
    await expect(dialog).toBeVisible({ timeout: 20000 });
    await expect(dialog).toContainText('no-entrypoint');
    await expect(dialog).toContainText('_server.yml');

    await dialog.locator(CONFIRM_BTN).click();
    await expect(dialog).toBeHidden();
  });

  // The Publish dialog only lists files once there is an account to publish
  // to. rsconnect has no exported way to record one without contacting its
  // server, so this leans on an internal function, and skips where rsconnect
  // no longer has it. The account is kept out of the user's own rsconnect
  // configuration.
  async function withFakeAccount(page: Page, body: () => Promise<void>): Promise<void> {
    const rsconnectAvailable = await consoleActions.ensurePackage('rsconnect', 180_000);
    test.skip(!rsconnectAvailable, 'required R package not available: rsconnect');

    const canRegisterAccount = await consoleActions.evalRLogical(
      'exists("registerAccount", envir = asNamespace("rsconnect"), mode = "function")',
    );
    test.skip(canRegisterAccount === false, 'rsconnect:::registerAccount is not available');
    expect(canRegisterAccount, 'could not tell whether rsconnect can register an account').toBe(
      true,
    );

    // The value to put back is kept in R: read out through the console it
    // would come back as R prints it, and an unset variable could not be told
    // from an empty one.
    const configDir = path.join(sandbox.dir, 'rsconnect-config');
    await executeInConsoleChecked(page, heredoc`
      local({
        options(plumber2.e2e.config.dir = Sys.getenv("R_USER_CONFIG_DIR", unset = NA_character_))
        Sys.setenv(R_USER_CONFIG_DIR = ${rPathLiteral(configDir)})
      })
    `);

    try {
      await executeInConsoleChecked(page, heredoc`
        local({
          rsconnect::addServer("https://connect.invalid", name = "${FAKE_SERVER}", validate = FALSE, quiet = TRUE)
          rsconnect:::registerAccount("${FAKE_SERVER}", "${FAKE_ACCOUNT}", 1, apiKey = "not-a-key")
        })
      `);
      await consoleActions.clearConsole();

      await body();
    } finally {
      // A failed check in the body leaves the Publish dialog up, and the
      // console can't be typed into behind it: the restore below would then
      // time out, and report that instead of the check that failed.
      await dismissBlockingModals(page);
      await consoleActions.executeInConsole(heredoc`
        local({
          previous <- getOption("plumber2.e2e.config.dir", NA_character_)
          if (is.na(previous))
            Sys.unsetenv("R_USER_CONFIG_DIR")
          else
            Sys.setenv(R_USER_CONFIG_DIR = previous)
          options(plumber2.e2e.config.dir = NULL)
        })
      `);
    }
  }

  test('publishing a route file in a subfolder deploys the _server.yml folder', async ({
    rstudioPage: page,
  }) => {
    test.setTimeout(300_000);

    await seedSandboxFile(
      page,
      sandbox.dir,
      'nested-api/_server.yml',
      heredoc`
        engine: plumber2
        routes:
          - routes/ping.R
      `,
    );
    const routes = await seedSandboxFile(page, sandbox.dir, 'nested-api/routes/ping.R', ROUTES);

    await withFakeAccount(page, async () => {
      await openFile(page, routes);
      await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });
      await sourceActions.sourcePane.publishBtn.click();
      await installDepIfPrompted(page);

      // Deploying the route file's own folder would list ping.R alone, and
      // rsconnect could not tell that it is an API.
      const dialog = page.locator(PUBLISH_DIALOG);
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(dialog).toContainText('_server.yml', { timeout: 20000 });
      await expect(dialog).toContainText('routes/ping.R');

      await dialog.locator(CANCEL_BTN).click();
      await expect(dialog).toBeHidden();
    });
  });

  test('a route file that joins another API is not republished over the first', async ({
    rstudioPage: page,
  }) => {
    test.setTimeout(300_000);

    const outerDir = path.join(sandbox.dir, 'outer-api');
    await seedSandboxFile(
      page,
      sandbox.dir,
      'outer-api/_server.yml',
      heredoc`
        engine: plumber2
        routes:
          - inner/ping.R
      `,
    );
    const routes = await seedSandboxFile(page, sandbox.dir, 'outer-api/inner/ping.R', ROUTES);

    await withFakeAccount(page, async () => {
      // A record of the outer API having been published, as rsconnect leaves
      // one in the folder it deployed.
      const recordDir = path.join(outerDir, 'rsconnect', FAKE_SERVER, FAKE_ACCOUNT);
      await executeInConsoleChecked(page, heredoc`
        local({
          dir.create(${rPathLiteral(recordDir)}, recursive = TRUE)
          write.dcf(
            list(
              name = "outer-app",
              title = "outer-app",
              username = "${FAKE_ACCOUNT}",
              account = "${FAKE_ACCOUNT}",
              server = "${FAKE_SERVER}",
              hostUrl = "https://connect.invalid",
              appId = "1",
              bundleId = "1",
              url = "https://connect.invalid/content/1/",
              version = "1"
            ),
            file.path(${rPathLiteral(recordDir)}, "outer-app.dcf")
          )
        })
      `);
      await consoleActions.clearConsole();

      await openFile(page, routes);
      await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });

      // The button's menu lists the deployment of the folder above the file.
      const listedDeployment = page.locator('.gwt-MenuItem', { hasText: 'outer-app' });
      await page.locator(DEPLOYMENTS_MENU_BTN).click();
      await expect(listedDeployment).toBeVisible({ timeout: 10000 });
      await page.keyboard.press('Escape');
      await expect(listedDeployment).toBeHidden();

      // As things stand, publishing updates that content: the dialog names
      // it, and has no title to ask for. It hides that field as it is given
      // the deployment to update, which is what the checks further down
      // rely on.
      const dialog = page.locator(PUBLISH_DIALOG);
      const newContentTitle = dialog.getByText('Title:', { exact: true });
      await sourceActions.sourcePane.publishBtn.click();
      await installDepIfPrompted(page);
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(dialog).toContainText('inner/ping.R', { timeout: 20000 });
      await expect(dialog).toContainText('outer-app');
      await expect(newContentTitle).toBeHidden();
      await dialog.locator(CANCEL_BTN).click();
      await expect(dialog).toBeHidden();

      // The file's own folder now has a _server.yml: the file belongs to
      // that API, which has never been published. Nothing tells the button.
      await seedSandboxFile(
        page,
        sandbox.dir,
        'outer-api/inner/_server.yml',
        heredoc`
          engine: plumber2
          routes:
            - ping.R
        `,
      );

      await sourceActions.sourcePane.publishBtn.click();
      await installDepIfPrompted(page);

      // The dialog is for the inner folder, whose files are listed relative
      // to it, and it publishes new content: it was given no deployment to
      // update, the outer API's included.
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(newContentTitle).toBeVisible();
      await expect(dialog).toContainText('ping.R', { timeout: 20000 });
      await expect(dialog).not.toContainText('inner/ping.R');
      await expect(dialog).not.toContainText('outer-app');

      await dialog.locator(CANCEL_BTN).click();
      await expect(dialog).toBeHidden();
    });
  });
});
