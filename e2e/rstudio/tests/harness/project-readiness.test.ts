import { test, expect } from '@playwright/test';
import { openProject, waitForProjectOpen } from '@utils/commands';
import { closeProjectIfOpen } from '@utils/project';

// Exercise the helpers against a controlled workbench lifecycle. Project
// identity and deferred initialization deliberately arrive separately, as
// they do when a desktop window switches sessions.
test.beforeEach(async ({ page }) => {
  await page.setContent(`
    <button id="rstudio_project_menubutton_toolbar">Project: example</button>
    <button id="rstudio_label_close_project_command">Close Project</button>
    <div id="rstudio_console_input"><textarea class="ace_text-input"></textarea></div>
  `);
});

test('close waits for the replacement session to be ready and idle', async ({ page }) => {
  await page.evaluate(() => {
    let active = true;
    window.rstudio = {
      ready: true,
      project: { isActive: () => active },
    } as typeof window.rstudio;
    document.getElementById('rstudio_label_close_project_command')!.onclick = () => {
      window.rstudio!.ready = false;
      active = false;
      // The old console looks idle while the new bridge is being installed.
      setTimeout(() => {
        document.getElementById('rstudio_console_input')!.classList.add('rstudio-console-busy');
        window.rstudio!.ready = true;
        setTimeout(() => {
          document.getElementById('rstudio_console_input')!.classList.remove('rstudio-console-busy');
        }, 250);
      }, 1000);
    };
  });

  expect(await closeProjectIfOpen(page)).toBe(false);
  expect(await page.evaluate(() => window.rstudio!.ready)).toBe(true);
  await expect(page.locator('#rstudio_console_input')).not.toHaveClass(/rstudio-console-busy/);
});

test('open requires ready and the requested project in the same session', async ({ page }) => {
  await page.evaluate(() => {
    let activePath = '/old/old.Rproj';
    window.rstudio = {
      ready: false,
      project: {
        path: () => activePath,
        open: (target: string) => {
          // The outgoing session finishes deferred init during the switch.
          window.rstudio!.ready = true;
          // Its replacement publishes SessionInfo before deferred init.
          setTimeout(() => {
            activePath = target;
            window.rstudio!.ready = false;
            setTimeout(() => { window.rstudio!.ready = true; }, 1000);
          }, 250);
        },
      },
    } as typeof window.rstudio;
  });

  await openProject(page, '/new/new.Rproj');
  expect(await page.evaluate(() => window.rstudio!.ready)).toBe(true);
  expect(await page.evaluate(() => window.rstudio!.project.path())).toBe('/new/new.Rproj');
});

// What Desktop does when a script the workbench cannot start without fails to
// load during the switch (rstudio#19791): the window ends up on the
// connection error page, with no bridge, until the page's Retry link is
// followed. The link is in the page from the start, and gets its address a
// moment later.
async function installSwitchThatNeedsRetry(
  page: import('@playwright/test').Page,
  outgoingReportsReady: boolean,
  timing = { errorPageAfter: 250, readyAfterRetry: 250 },
) {
  await page.evaluate(({ reportReady, errorPageAfter, readyAfterRetry }) => {
    const state = window as unknown as { retryClicks: string[] };
    state.retryClicks = [];
    let ready = false;
    let showErrorPage = () => {};
    const bridge = {
      project: {
        path: () => '/old/old.Rproj',
        open: (target: string) => {
          // The outgoing session finishes deferred init during the switch,
          // and the window navigates only once that has been seen.
          ready = reportReady;
          if (!reportReady) {
            setTimeout(() => showErrorPage(), errorPageAfter);
          }
          showErrorPage = () => {
            showErrorPage = () => {};
            delete (window as { rstudio?: unknown }).rstudio;
            const link = document.createElement('a');
            link.id = 'retry_url';
            link.textContent = 'Retry';
            link.onclick = () => {
              state.retryClicks.push(link.getAttribute('href') ?? '');
              link.remove();
              setTimeout(() => {
                window.rstudio = { ready: true, project: { path: () => target } } as typeof window.rstudio;
              }, readyAfterRetry);
            };
            document.body.appendChild(link);
            setTimeout(() => link.setAttribute('href', '#session'), 500);
          };
        },
      },
    };
    Object.defineProperty(bridge, 'ready', {
      configurable: true,
      get: () => {
        if (ready) {
          setTimeout(() => showErrorPage(), 0);
        }
        return ready;
      },
    });
    window.rstudio = bridge as unknown as typeof window.rstudio;
  }, { reportReady: outgoingReportsReady, ...timing });
}

const retryClicks = async (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { retryClicks: string[] }).retryClicks);

test('open follows the connection error page\'s Retry link, once it has its address', async ({ page }) => {
  await installSwitchThatNeedsRetry(page, false);

  await openProject(page, '/new/new.Rproj');
  expect(await page.evaluate(() => window.rstudio!.project.path())).toBe('/new/new.Rproj');
  expect(await retryClicks(page)).toEqual(['#session']);
});

test('open follows the Retry link when the outgoing session reported ready first', async ({ page }) => {
  await installSwitchThatNeedsRetry(page, true);

  await openProject(page, '/new/new.Rproj');
  expect(await page.evaluate(() => window.rstudio!.project.path())).toBe('/new/new.Rproj');
  expect(await retryClicks(page)).toEqual(['#session']);
});

test('open does not reload the session that a late Retry loaded', async ({ page }) => {
  // With 6 seconds allowed, the helper would reload a window with no ready
  // session after 2. Here the error page goes up at 1.3 seconds and has its
  // address at 1.8, and the session the link loads is ready a second later.
  // A reload would discard this page, and the session with it.
  await installSwitchThatNeedsRetry(page, false, { errorPageAfter: 1300, readyAfterRetry: 1000 });

  await openProject(page, '/new/new.Rproj', 6000);
  expect(await page.evaluate(() => window.rstudio!.project.path())).toBe('/new/new.Rproj');
  expect(await retryClicks(page)).toEqual(['#session']);
});

// What a workbench document does as it starts: GWT's bootstrap defines a
// global function named `rstudio`, and the agent later installs the bridge
// on that function.
const kBootstrap = 'function rstudio() {}';
const kConsole = '<div id="rstudio_console_input"><textarea class="ace_text-input"></textarea></div>';
const installBridge = (ready: boolean, path: string) =>
  `rstudio.ready = ${ready}; rstudio.project = { path: function () { return '${path}'; }, open: function () {} };`;
const workbench = (script: string) => `<!DOCTYPE html><title>workbench</title>${kConsole}<script>${script}</script>`;

// Serves a document per load of the window, and counts the loads.
async function serveLoads(
  page: import('@playwright/test').Page,
  documentForLoad: (load: number) => { status?: number; body: string },
) {
  const served = { loads: 0 };
  await page.route('http://workbench.test/', async (route) => {
    served.loads++;
    await route.fulfill({ contentType: 'text/html', ...documentForLoad(served.loads) });
  });
  await page.goto('http://workbench.test/');
  return served;
}

// In the tests below the helper is given 6 seconds, which makes its grace
// period 2 seconds.

test('open reports the project that is active when the requested one never opens', async ({ page }) => {
  // OpenProjectErrorEvent marks the session ready with its project unchanged.
  // The window must be left as it is, well past the grace period: a reload
  // would dismiss the error the session is showing.
  const served = await serveLoads(page, () => ({
    body: workbench(`${kBootstrap} ${installBridge(true, '/old/old.Rproj')}`),
  }));

  await expect(openProject(page, '/new/new.Rproj', 6000)).rejects.toThrow(
    'did not become ready with the active project "/new/new.Rproj" within 6000ms (active project: /old/old.Rproj)',
  );
  expect(served.loads).toBe(1);
});

test('a window whose workbench never starts is reloaded once', async ({ page }) => {
  // the first load gets no further than the bootstrap
  const served = await serveLoads(page, (load) => ({
    body: load === 1 ? workbench(kBootstrap) : workbench(`${kBootstrap} ${installBridge(true, '/new/new.Rproj')}`),
  }));

  await waitForProjectOpen(page, '/new/new.Rproj', 6000);
  expect(served.loads).toBe(2);
});

test('a window showing something other than the workbench is reloaded once', async ({ page }) => {
  // Server answers with its "offline" page while it cannot reach the session
  const served = await serveLoads(page, (load) =>
    load === 1
      ? { status: 503, body: '<!DOCTYPE html><title>RStudio</title><h1>RStudio is temporarily offline</h1>' }
      : { body: workbench(`${kBootstrap} ${installBridge(true, '/new/new.Rproj')}`) },
  );

  await waitForProjectOpen(page, '/new/new.Rproj', 6000);
  expect(served.loads).toBe(2);
});

test('a Retry whose session is slow to answer is followed once', async ({ page }) => {
  // the session's document takes longer to arrive than the click is given
  let sessionLoads = 0;
  await page.route('http://workbench.test/', async (route) => {
    sessionLoads++;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.fulfill({
      contentType: 'text/html',
      body: workbench(`${kBootstrap} ${installBridge(true, '/new/new.Rproj')}`),
    });
  });
  await page.route('http://connect.test/', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: '<!DOCTYPE html><title>connect</title><a id="retry_url" href="http://workbench.test/">Retry</a>',
    });
  });
  await page.goto('http://connect.test/');

  await waitForProjectOpen(page, '/new/new.Rproj', 9000);
  expect(sessionLoads).toBe(1);
});
