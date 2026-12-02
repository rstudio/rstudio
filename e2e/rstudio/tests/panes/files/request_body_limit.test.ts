// Request body limits and streamed Files pane uploads.
//
// The limit for clients that are not signed in is on by default, and its test
// expects rserver's default www-max-unauthenticated-request-size-mb of 1.
//
// The buffered limit's tests skip unless PW_REQUEST_BODY_LIMIT_MB is set:
// rserver's default leaves signed-in bodies unlimited. An in-tree spawned
// server is started with that limit; an external server must have
// www-max-request-size-mb set to match.

import { once } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';

import type { Page } from '@playwright/test';

import { test, expect } from '@fixtures/rstudio.fixture';
import { externalServerUrl, requestBodyLimitMb } from '@fixtures/server.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { CONFIRM_BTN } from '@pages/modals.page';
import { executeCommand } from '@utils/commands';
import { rPathLiteral } from '@utils/r';
import { useSuiteSandbox } from '@utils/sandbox';

const MB = 1024 * 1024;

// rserver's default www-max-unauthenticated-request-size-mb
const UNAUTHENTICATED_LIMIT_BYTES = 1 * MB;

function maxRequestSizeBytes(): number {
  return requestBodyLimitMb() * MB;
}

// Keep any reverse-proxy prefix configured for an external server.
function clientInitUrl(page: Page): URL {
  const baseUrl = externalServerUrl() ?? new URL(page.url()).origin;
  return new URL(`${baseUrl.replace(/\/$/, '')}/rpc/client_init`);
}

// The Cookie header the page's own requests to `url` carry, sign-in included.
async function signedInCookies(page: Page, url: URL): Promise<string> {
  const cookies = await page.context().cookies(url.toString());
  expect(cookies.length).toBeGreaterThan(0);
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

// Stream the body from a small reusable buffer and stop on an early response.
// Without `cookies` the request is one from a client that has not signed in.
async function postBody(url: URL, size: number, cookies?: string): Promise<number> {
  const client = url.protocol === 'https:' ? https : http;
  const headers: http.OutgoingHttpHeaders = { 'Content-Type': 'text/plain', 'Content-Length': size };
  if (cookies)
    headers['Cookie'] = cookies;
  const req = client.request(url, { method: 'POST', headers });
  req.setTimeout(30_000, () => req.destroy(new Error('Request timed out')));

  let responded = false;
  const response = new Promise<number>((resolve, reject) => {
    req.on('response', (res) => {
      responded = true;
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', (error) => {
      if (!responded)
        reject(error);
    });
  });

  try {
    const chunk = Buffer.alloc(MB, 'x');
    let remaining = size;
    while (remaining > 0 && !responded) {
      const n = Math.min(remaining, chunk.length);
      const flushed = req.write(n === chunk.length ? chunk : chunk.subarray(0, n));
      remaining -= n;
      if (!flushed)
        await Promise.race([once(req, 'drain'), response]);
    }
    if (!responded)
      req.end();
    return await response;
  } finally {
    req.destroy();
  }
}

test.describe('Unauthenticated request body limit', { tag: ['@server_only'] }, () => {
  test('body over the limit receives 413 unless signed in', async ({ rstudioPage: page }) => {
    // a buffered limit at or below this one would answer 413 in its place
    const bufferedLimit = maxRequestSizeBytes();
    test.skip(
      bufferedLimit > 0 && bufferedLimit <= UNAUTHENTICATED_LIMIT_BYTES,
      'PW_REQUEST_BODY_LIMIT_MB leaves no room above the unauthenticated limit',
    );

    const url = clientInitUrl(page);

    const atLimitStatus = await postBody(url, UNAUTHENTICATED_LIMIT_BYTES);
    expect(atLimitStatus).toBeGreaterThan(0);
    expect(atLimitStatus).not.toBe(413);
    expect(await postBody(url, UNAUTHENTICATED_LIMIT_BYTES + 1)).toBe(413);

    // the same body from a signed-in client is only subject to the buffered limit
    const signedInStatus = await postBody(
      url,
      UNAUTHENTICATED_LIMIT_BYTES + 1,
      await signedInCookies(page, url),
    );
    expect(signedInStatus).toBeGreaterThan(0);
    expect(signedInStatus).not.toBe(413);
  });
});

test.describe('Request body limit', { tag: ['@server_only'] }, () => {
  test.skip(requestBodyLimitMb() === 0, 'set PW_REQUEST_BODY_LIMIT_MB to run with a limit');

  const sandbox = useSuiteSandbox();

  test('buffered body over the limit receives 413', async ({ rstudioPage: page }) => {
    test.setTimeout(180_000);
    const maxBytes = maxRequestSizeBytes();

    // signed in, so that the limit met is the buffered one
    const url = clientInitUrl(page);
    const cookies = await signedInCookies(page, url);
    const smallStatus = await postBody(url, 1024, cookies);
    expect(smallStatus).toBeGreaterThan(0);
    expect(smallStatus).not.toBe(413);
    expect(await postBody(url, maxBytes + 1, cookies)).toBe(413);
  });

  test('Files pane upload larger than the buffered limit succeeds', async (
    { rstudioPage: page }, testInfo,
  ) => {
    test.setTimeout(300_000);
    const maxBytes = maxRequestSizeBytes();

    const fileName = 'large_upload.bin';
    const fileSize = maxBytes + MB;
    const filePath = testInfo.outputPath(fileName);
    fs.writeFileSync(filePath, '');
    fs.truncateSync(filePath, fileSize);

    const consoleActions = new ConsolePaneActions(page);
    const uploadedPath = rPathLiteral(`${sandbox.dir}/${fileName}`);
    try {
      await consoleActions.executeInConsole(
        `writeLines('ready', file.path(${rPathLiteral(sandbox.dir)}, 'upload_ready.txt')); ` +
        `.rs.api.filesPaneNavigate(${rPathLiteral(sandbox.dir)})`,
        { wait: true },
      );
      await executeCommand(page, 'activateFiles');
      const filesPanel = page.locator('#rstudio_workbench_panel_files');
      await expect(filesPanel.locator('div[title="upload_ready.txt"]')).toBeVisible();
      await executeCommand(page, 'uploadFile');
      const dialog = page.getByRole('dialog', { name: 'Upload Files', exact: true });
      await expect(dialog).toBeVisible();
      await dialog.locator('input[type="file"]').setInputFiles(filePath);
      await dialog.locator(CONFIRM_BTN).click();

      await expect(filesPanel.locator(`div[title="${fileName}"]`)).toBeVisible({ timeout: 180_000 });
      const marker = `__UPLOADED_SIZE_${Date.now()}__`;
      await consoleActions.executeInConsole(
        `cat('${marker}', sprintf('%.0f', file.size(${uploadedPath})), '${marker}\\n')`,
        { wait: true },
      );
      await expect(consoleActions.consolePane.consoleOutput).toContainText(
        `${marker} ${fileSize} ${marker}`,
      );
      await consoleActions.executeInConsole(`unlink(${uploadedPath})`, { wait: true });
    } finally {
      fs.unlinkSync(filePath);
    }
  });
});
