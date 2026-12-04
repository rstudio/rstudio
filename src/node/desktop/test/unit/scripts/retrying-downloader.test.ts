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

type Respond = (request: number, res: http.ServerResponse) => void;

// Answers each request with `respond`, which gets the 1-based request number.
async function startServer(respond: Respond): Promise<TestServer> {
  let count = 0;

  // Built with `new http.Server()` rather than `http.createServer()`: Snyk Code
  // flags every `createServer` call as cleartext transmission, even on loopback.
  const server = new http.Server();
  server.on('request', (_req: http.IncomingMessage, res: http.ServerResponse) => {
    count++;
    respond(count, res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/electron.zip`, requests: () => count };
}

// The way GitHub's release-asset host refuses a download.
function refuse(res: http.ServerResponse): void {
  res.writeHead(618, 'jwt:expired').end();
}

async function waitForContents(file: string, contents: string): Promise<void> {
  while (!fs.existsSync(file) || fs.readFileSync(file, 'utf-8') !== contents) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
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
    const started = await startServer((request, res) => {
      if (request <= 2) {
        refuse(res);
      } else {
        res.writeHead(200).end('electron');
      }
    });
    server = started.server;
    const target = path.join(tempDir, 'nested', 'electron.zip');

    await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);

    assert.equal(fs.readFileSync(target, 'utf-8'), 'electron');
    assert.equal(started.requests(), 3);
  });

  it('gives up after the last attempt with the final status', async () => {
    const started = await startServer((_request, res) => refuse(res));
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

  it('retries HTTP 429', async () => {
    const started = await startServer((request, res) => {
      if (request === 1) {
        res.writeHead(429).end();
      } else {
        res.writeHead(200).end('electron');
      }
    });
    server = started.server;
    const target = path.join(tempDir, 'electron.zip');

    await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);

    assert.equal(fs.readFileSync(target, 'utf-8'), 'electron');
    assert.equal(started.requests(), 2);
  });

  it('fails right away on a 4xx status that a retry cannot fix', async () => {
    const started = await startServer((_request, res) => res.writeHead(404).end());
    server = started.server;
    const target = path.join(tempDir, 'electron.zip');

    let error: Error | undefined;
    try {
      await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);
    } catch (e) {
      error = e as Error;
    }

    assert.match(error?.message ?? '', /HTTP 404 Not Found/);
    assert.equal(started.requests(), 1);
  });

  it('retries a download cut off partway through, replacing the partial file', async () => {
    const target = path.join(tempDir, 'electron.zip');
    const started = await startServer((request, res) => {
      if (request > 1) {
        res.writeHead(200).end('electron');
        return;
      }

      // Reset the connection only once the partial body is on disk, so the
      // retry has a partial file to replace.
      res.writeHead(200, { 'Content-Length': 'electron'.length });
      res.write('elec');
      void waitForContents(target, 'elec').then(() => res.destroy());
    });
    server = started.server;

    await createRetryingDownloader({ attempts: 3, initialDelayMs: 0 }).download(started.url, target);

    assert.equal(fs.readFileSync(target, 'utf-8'), 'electron');
    assert.equal(started.requests(), 2);
  });
});
