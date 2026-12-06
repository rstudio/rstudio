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
async function installSwitchThatNeedsRetry(page: import('@playwright/test').Page, outgoingReportsReady: boolean) {
  await page.evaluate((reportReady) => {
    const state = window as unknown as { retryClicks: string[] };
    state.retryClicks = [];
    window.rstudio = {
      ready: false,
      project: {
        path: () => '/old/old.Rproj',
        open: (target: string) => {
          if (reportReady) {
            // The outgoing session finishes deferred init during the switch.
            window.rstudio!.ready = true;
          }
          setTimeout(() => {
            delete (window as { rstudio?: unknown }).rstudio;
            const link = document.createElement('a');
            link.id = 'retry_url';
            link.textContent = 'Retry';
            link.onclick = () => {
              state.retryClicks.push(link.getAttribute('href') ?? '');
              link.remove();
              setTimeout(() => {
                window.rstudio = { ready: true, project: { path: () => target } } as typeof window.rstudio;
              }, 250);
            };
            document.body.appendChild(link);
            setTimeout(() => link.setAttribute('href', '#session'), 500);
          }, 250);
        },
      },
    } as typeof window.rstudio;
  }, outgoingReportsReady);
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

// The agent installs the bridge on the global function named `rstudio` that
// GWT's bootstrap defines, so that is what these documents do.
const kBootstrap = 'function rstudio() {}';
const kConsole = '<div id="rstudio_console_input"><textarea class="ace_text-input"></textarea></div>';
const installBridge = (ready: boolean, path: string) =>
  `rstudio.ready = ${ready}; rstudio.project = { path: function () { return '${path}'; }, open: function () {} };`;

// Serves a workbench document per load of the window, and counts the loads.
async function serveWorkbench(page: import('@playwright/test').Page, scriptForLoad: (load: number) => string) {
  const served = { loads: 0 };
  await page.route('http://workbench.test/', async (route) => {
    served.loads++;
    await route.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html><title>workbench</title>${kConsole}<script>${scriptForLoad(served.loads)}</script>`,
    });
  });
  await page.goto('http://workbench.test/');
  return served;
}

test('open reports the project that is active when the requested one never opens', async ({ page }) => {
  // OpenProjectErrorEvent marks the session ready with its project unchanged.
  // The window must be left as it is, well past the grace period: a reload
  // would dismiss the error the session is showing.
  const served = await serveWorkbench(page, () => `${kBootstrap} ${installBridge(true, '/old/old.Rproj')}`);

  await expect(openProject(page, '/new/new.Rproj', 3000)).rejects.toThrow(
    'did not become ready with the active project "/new/new.Rproj" within 3000ms (active project: /old/old.Rproj)',
  );
  expect(served.loads).toBe(1);
});

test('a window left blank after the switch is reloaded once', async ({ page }) => {
  // the first load never gets as far as installing the bridge
  const served = await serveWorkbench(page, (load) =>
    load === 1 ? kBootstrap : `${kBootstrap} ${installBridge(true, '/new/new.Rproj')}`,
  );

  await waitForProjectOpen(page, '/new/new.Rproj', 6000);
  expect(served.loads).toBe(2);
});

test('a session that is slow to become ready is not reloaded', async ({ page }) => {
  // the bridge is installed at once, and deferred initialization outlasts
  // the grace period (2 seconds of the 6 allowed)
  const served = await serveWorkbench(
    page,
    () => `${kBootstrap} ${installBridge(false, '/new/new.Rproj')} setTimeout(function () { rstudio.ready = true; }, 3000);`,
  );

  await waitForProjectOpen(page, '/new/new.Rproj', 6000);
  expect(served.loads).toBe(1);
});

test('the grace period for a blank window starts when its document loads', async ({ page }) => {
  // The outgoing session takes 1.5 seconds to save before the window
  // navigates, and the incoming one a second to install its bridge: it is
  // still without one 2 seconds after the switch began, but not 2 seconds
  // after it loaded.
  const served = await serveWorkbench(page, (load) =>
    load === 1
      ? `${kBootstrap} ${installBridge(true, '/old/old.Rproj')} setTimeout(function () { location.reload(); }, 1500);`
      : `${kBootstrap} setTimeout(function () { ${installBridge(true, '/new/new.Rproj')} }, 1000);`,
  );

  await waitForProjectOpen(page, '/new/new.Rproj', 6000);
  expect(served.loads).toBe(2);
});
