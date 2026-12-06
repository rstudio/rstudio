import { test, expect } from '@playwright/test';
import { openProject } from '@utils/commands';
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

test('open reports the project that is active when the requested one never opens', async ({ page }) => {
  await page.evaluate(() => {
    window.rstudio = {
      ready: true,
      project: { path: () => '/old/old.Rproj', open: (_target: string) => {} },
    } as typeof window.rstudio;
  });

  await expect(openProject(page, '/new/new.Rproj', 1500)).rejects.toThrow(
    'did not become ready with the active project "/new/new.Rproj" within 1500ms (active project: /old/old.Rproj)',
  );
});
