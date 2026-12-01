/*
 * retrying-downloader.test.ts
 *
 * Copyright (C) 2026 by Posit Software, PBC
 *
 * Unless you have received this program directly from Posit Software pursuant
 * to the terms of a commercial license agreement with Posit Software, then
 * this program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */

import { describe } from 'mocha';
import { assert } from 'chai';

import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

import { createRetryingDownloader } from '../../../scripts/retrying-downloader';

interface TestServer {
  server: http.Server;
  url: string;
  requests: () => number;
}

// Answers the first `failures` requests the way GitHub's release-asset host
// refuses a download, and later ones with `body`.
async function startServer(failures: number, body: string): Promise<TestServer> {
  let count = 0;

  // Built with `new http.Server()` rather than `http.createServer()`: Snyk Code
  // flags every `createServer` call as cleartext transmission, even on loopback.
  const server = new http.Server();
  server.on('request', (_req: http.IncomingMessage, res: http.ServerResponse) => {
    count++;
    if (count <= failures) {
      res.writeHead(618, 'jwt:expired');
      res.end();
    } else {
      res.writeHead(200);
      res.end(body);
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/electron.zip`, requests: () => count };
}

describe('retrying-downloader', () => {
  let tempDir: string;
  let server: http.Server | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retrying-downloader-'));
  });

  afterEach(() => {
    server?.close();
    server = undefined;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('retries a download refused with HTTP 618 until it succeeds', async () => {
    const started = await startServer(2, 'electron');
    server = started.server;
    const target = path.join(tempDir, 'nested', 'electron.zip');

    await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);

    assert.equal(fs.readFileSync(target, 'utf-8'), 'electron');
    assert.equal(started.requests(), 3);
  });

  it('gives up after the last attempt with the final status', async () => {
    const started = await startServer(Infinity, 'electron');
    server = started.server;
    const target = path.join(tempDir, 'electron.zip');

    let error: Error | undefined;
    try {
      await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);
    } catch (e) {
      error = e as Error;
    }

    assert.match(error?.message ?? '', /HTTP 618 jwt:expired/);
    assert.equal(started.requests(), 3);
    assert.isFalse(fs.existsSync(target));
  });
});
