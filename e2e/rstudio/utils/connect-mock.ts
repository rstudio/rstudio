/**
 * A local stand-in for a Posit Connect server, answering what the IDE's
 * publishing UI and rsconnect::deployApp() ask of one: who the API key
 * belongs to, which content exists, and the create / upload / deploy / task
 * round trip of a deployment.
 *
 * Those requests come from the rsession (and the R process it starts for a
 * deployment), not the browser, so Playwright routing cannot intercept them.
 * Instead the session registers this mock as a Connect server and account
 * (see registerAccountCall()), and publishing then runs the real code path
 * end to end. The mock keeps what was published, so a test can assert on
 * what reached the "server".
 */

import * as http from 'http';
import * as zlib from 'zlib';
import type { AddressInfo } from 'net';
import { heredoc } from './heredoc';
import { rStringLiteral } from './r';

/** The metadata block of the manifest.json rsconnect writes into a bundle. */
export interface ConnectManifestMetadata {
  appmode?: string;
  content_category?: string;
}

export interface ConnectManifest {
  metadata?: ConnectManifestMetadata;
  /** Bundled files by path. */
  files?: Record<string, unknown>;
  /** R package dependencies by package name. */
  packages?: Record<string, unknown>;
}

export interface ConnectContent {
  guid: string;
  name: string;
  title: string | null;
}

export interface ConnectBundle {
  id: string;
  contentGuid: string;
  /** Paths of the files in the uploaded archive, without a leading "./". */
  files: string[];
  manifest: ConnectManifest;
}

export interface ConnectDeploy {
  contentGuid: string;
  bundleId: string;
}

interface Answer {
  status: number;
  body?: unknown;
}

const NOT_FOUND: Answer = { status: 404, body: { code: 4, error: 'The requested object does not exist.' } };

const USER = {
  id: 1,
  guid: 'a01792e3-2e67-402e-99af-be04a48da074',
  username: 'e2e',
  first_name: 'End',
  last_name: 'ToEnd',
  email: 'e2e@example.com',
  user_role: 'publisher',
};

/** The files of a gzipped tar archive, by path without a leading "./". */
function readTarGz(archive: Buffer): Map<string, Buffer> {
  const tar = zlib.gunzipSync(archive);
  const files = new Map<string, Buffer>();
  const text = (start: number, end: number): string =>
    tar.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');

  for (let offset = 0; offset + 512 <= tar.length; ) {
    const name = text(offset, offset + 100);
    if (name === '')
      break;
    const prefix = text(offset + 345, offset + 500);
    const size = parseInt(text(offset + 124, offset + 136).trim() || '0', 8);
    const type = text(offset + 156, offset + 157);
    const data = offset + 512;

    // '0' (or NUL, in pre-POSIX archives) marks a regular file.
    if (type === '0' || type === '') {
      const fullName = prefix === '' ? name : `${prefix}/${name}`;
      files.set(fullName.replace(/^\.\//, ''), tar.subarray(data, data + size));
    }
    offset = data + Math.ceil(size / 512) * 512;
  }
  return files;
}

export class ConnectMock {
  /** Content created on the server, oldest first. */
  readonly content: ConnectContent[] = [];
  /** Bundles uploaded to the server, oldest first. */
  readonly bundles: ConnectBundle[] = [];
  /** Deployments requested of the server, oldest first. */
  readonly deploys: ConnectDeploy[] = [];

  /** The name the session knows this server by. */
  readonly serverName = 'e2e-connect';
  /** The name the session knows the account on this server by. */
  readonly accountName = USER.username;

  private constructor(
    private readonly server: http.Server,
    private readonly baseUrl: string,
  ) {}

  /** Start the mock on a free loopback port. */
  static async start(): Promise<ConnectMock> {
    // Not http.createServer, which Snyk Code reports as cleartext transmission
    // even for a loopback-only test server.
    const server = new http.Server();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const mock = new ConnectMock(server, `http://127.0.0.1:${port}`);
    server.on('request', (req, res) => mock.handle(req, res));
    return mock;
  }

  /**
   * R code that registers this mock as a Connect server and an account on
   * it. The account is authenticated with an API key, which the mock accepts
   * whatever its value. Nothing removes them again: run it in a suite with an
   * rsconnect configuration of its own (see utils/rsconnect.ts).
   */
  registerAccountCall(): string {
    const server = rStringLiteral(this.serverName);
    const account = rStringLiteral(this.accountName);
    const url = rStringLiteral(`${this.baseUrl}/__api__`);
    return heredoc`
      {
        rsconnect::addServer(${url}, name = ${server}, validate = FALSE, quiet = TRUE)
        rsconnect::connectApiUser(account = ${account}, server = ${server}, apiKey = "e2e-api-key", quiet = TRUE)
      }
    `;
  }

  /** The address content with `guid` is served from. */
  contentUrl(guid: string): string {
    return `${this.baseUrl}/content/${guid}/`;
  }

  /** The address of the page for managing content with `guid`. */
  dashboardUrl(guid: string): string {
    return `${this.baseUrl}/connect/#/apps/${guid}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', this.baseUrl);
      const resource = url.pathname.replace(/^\/__api__/, '');
      const method = req.method ?? 'GET';

      let answer: Answer;
      try {
        answer = this.answer(method, resource, url.searchParams, Buffer.concat(chunks));
      } catch (err) {
        // The reason goes to the run's log and stays out of the response,
        // which the code scan reads as leaking an error to the client.
        console.error(`[connect-mock] ${method} ${resource} failed:`, err);
        answer = { status: 500, body: { code: 1, error: 'The mock could not answer; see the run log.' } };
      }

      // A request the mock has no answer for most likely means rsconnect
      // changed which endpoints it uses; say so where the run's log shows it.
      if (answer === NOT_FOUND)
        console.warn(`[connect-mock] no answer for ${method} ${resource}`);

      res.writeHead(answer.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer.body ?? {}));
    });
  }

  private answer(method: string, resource: string, params: URLSearchParams, body: Buffer): Answer {
    if (method === 'GET' && resource === '/users/current')
      return { status: 200, body: USER };

    if (method === 'GET' && resource === '/applications') {
      // Filters arrive as repeated "filter=<field>:<value>" parameters.
      const name = params.getAll('filter').find((filter) => filter.startsWith('name:'))?.slice('name:'.length);
      const matches = this.content.filter((item) => name === undefined || item.name === name);
      return {
        status: 200,
        body: {
          applications: matches.map((item) => this.describe(item)),
          count: matches.length,
          total: matches.length,
          continuation: '',
        },
      };
    }

    if (method === 'POST' && resource === '/v1/content') {
      const details = JSON.parse(body.toString('utf8')) as { name: string; title?: string };
      const item: ConnectContent = {
        guid: `00000000-0000-4000-8000-${String(this.content.length + 1).padStart(12, '0')}`,
        name: details.name,
        title: details.title ?? null,
      };
      this.content.push(item);
      return { status: 200, body: this.describe(item) };
    }

    const [, guid, action] = /^\/v1\/content\/([^/]+)(?:\/([^/]+))?$/.exec(resource) ?? [];
    const item = this.content.find((candidate) => candidate.guid === guid);
    if (item !== undefined) {
      if (method === 'GET' && action === undefined)
        return { status: 200, body: this.describe(item) };

      // The environment variables set on the content, which the dialog reads
      // when republishing.
      if (method === 'GET' && action === 'environment')
        return { status: 200, body: [] };

      if (method === 'POST' && action === 'bundles') {
        const files = readTarGz(body);
        const manifest = files.get('manifest.json');
        const bundle: ConnectBundle = {
          id: String(this.bundles.length + 1),
          contentGuid: item.guid,
          files: [...files.keys()],
          manifest: manifest === undefined ? {} : (JSON.parse(manifest.toString('utf8')) as ConnectManifest),
        };
        this.bundles.push(bundle);
        return { status: 200, body: { id: bundle.id, content_guid: item.guid } };
      }

      if (method === 'POST' && action === 'deploy') {
        const { bundle_id: bundleId } = JSON.parse(body.toString('utf8')) as { bundle_id: string };
        this.deploys.push({ contentGuid: item.guid, bundleId });
        return { status: 200, body: { task_id: `task-${this.deploys.length}` } };
      }
    }

    if (method === 'GET' && /^\/v1\/tasks\/task-\d+$/.test(resource)) {
      const output = ['Building Plumber API...', 'Launching Plumber API...'];
      return {
        status: 200,
        body: { id: resource.split('/').pop(), output, last: output.length, finished: true, code: 0, error: '' },
      };
    }

    return NOT_FOUND;
  }

  /** `item` as the content API describes it. */
  private describe(item: ConnectContent): Record<string, unknown> {
    const url = this.contentUrl(item.guid);
    const deployed = this.deploys.some((deploy) => deploy.contentGuid === item.guid);
    return {
      id: String(this.content.indexOf(item) + 1),
      guid: item.guid,
      name: item.name,
      title: item.title,
      url,
      content_url: url,
      dashboard_url: this.dashboardUrl(item.guid),
      app_mode: deployed ? 'api' : 'unknown',
      build_status: deployed ? 2 : 0,
      created_time: '2026-01-01T00:00:00Z',
      last_deployed_time: '2026-01-01T00:00:00Z',
    };
  }
}
