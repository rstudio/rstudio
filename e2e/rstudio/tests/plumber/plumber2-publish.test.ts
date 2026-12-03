// Publishing plumber2 APIs from the editor (#16529).
//
// A plumber2 API is defined by a _server.yml that names its engine and lists
// its route files, which can sit in subfolders. The Publish button is offered
// on the _server.yml as well as on route files, and publishing a route file
// deploys the folder of the _server.yml that lists it rather than the file's
// own folder.
//
// Nothing here reaches a Connect server: the tests stop at what the IDE
// decides before a deployment starts.

import * as path from 'path';

import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { SourcePaneActions } from '@actions/source_pane.actions';
import { CANCEL_BTN, CONFIRM_BTN, installDepIfPrompted } from '@pages/modals.page';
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

const RUN_API_BTN =
  "xpath=//div[@role='tabpanel' and not(contains(@style, 'display: none'))]//button[contains(., 'Run API')]";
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
    await installDepIfPrompted(page, 2500);

    const dialog = page.locator(NOT_PUBLISHABLE_DIALOG);
    await expect(dialog).toBeVisible({ timeout: 20000 });
    await expect(dialog).toContainText('no-entrypoint');
    await expect(dialog).toContainText('_server.yml');

    await dialog.locator(CONFIRM_BTN).click();
    await expect(dialog).toBeHidden();
  });

  test('publishing a route file in a subfolder deploys the _server.yml folder', async ({
    rstudioPage: page,
  }) => {
    test.setTimeout(300_000);
    const rsconnectAvailable = await consoleActions.ensurePackage('rsconnect', 180_000);
    test.skip(!rsconnectAvailable, 'required R package not available: rsconnect');

    // The Publish dialog only lists files once there is an account to publish
    // to. rsconnect has no exported way to record one without contacting its
    // server, so this leans on an internal function and skips without it.
    const canRegisterAccount = await consoleActions.evalRLogical(
      'exists("registerAccount", envir = asNamespace("rsconnect"), mode = "function")',
    );
    test.skip(canRegisterAccount !== true, 'rsconnect:::registerAccount is not available');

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

    // Keep the made-up account out of the user's own rsconnect configuration.
    const configDir = path.join(sandbox.dir, 'rsconnect-config');
    const previousConfigDir = await consoleActions.evalRString('Sys.getenv("R_USER_CONFIG_DIR")');
    await consoleActions.executeInConsole(
      `Sys.setenv(R_USER_CONFIG_DIR = ${rPathLiteral(configDir)})`,
    );

    try {
      await consoleActions.executeInConsole(heredoc`
        local({
          rsconnect::addServer("https://connect.invalid", name = "plumber2-e2e", validate = FALSE, quiet = TRUE)
          rsconnect:::registerAccount("plumber2-e2e", "tester", 1, apiKey = "not-a-key")
        })
      `);
      await consoleActions.clearConsole();

      await openFile(page, routes);
      await expect(sourceActions.sourcePane.publishBtn).toBeVisible({ timeout: 10000 });
      await sourceActions.sourcePane.publishBtn.click();
      await installDepIfPrompted(page, 2500);

      // Deploying the route file's own folder would list ping.R alone, and
      // rsconnect could not tell that it is an API.
      const dialog = page.locator(PUBLISH_DIALOG);
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(dialog).toContainText('_server.yml', { timeout: 20000 });
      await expect(dialog).toContainText('routes/ping.R');

      await dialog.locator(CANCEL_BTN).click();
      await expect(dialog).toBeHidden();
    } finally {
      await consoleActions.executeInConsole(
        previousConfigDir
          ? `Sys.setenv(R_USER_CONFIG_DIR = ${rPathLiteral(previousConfigDir)})`
          : 'Sys.unsetenv("R_USER_CONFIG_DIR")',
      );
    }
  });
});
