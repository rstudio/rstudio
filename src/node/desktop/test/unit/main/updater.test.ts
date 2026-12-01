/*
 * updater.test.ts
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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import {
  installationKey,
  kRelaunchProjectTtlMs,
  parseRelaunchMarker,
  takeRelaunchProject,
} from '../../../src/main/relaunch-project';
import { changeLanguage, initI18n } from '../../../src/main/i18n-manager';
import { FileStamp } from '../../../src/main/installer-staging';
import { BuildArtifact, LinuxInstall } from '../../../src/main/update-feed';
import {
  InstallFailure,
  installerEnvironment,
  readLinuxInstall,
  UpdateHook,
  Updater,
  UpdaterHost,
} from '../../../src/main/updater';
import { WindowsInstallMode } from '../../../src/main/windows-install-mode';
import { restore, saveAndClear } from '../unit-utils';

// The updater's state machine, driven through a host that stands in for the
// API, the process list, Squirrel, the NSIS installer and the GWT client.
// Downloads complete only when a test says so, so requests can overlap the
// way dialogs answered in any order make them overlap.

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** let every settled promise run its continuations */
const flush = async () => new Promise<void>((resolve) => setImmediate(resolve));

const current = '2026.12.0-daily+10';
const A = '2026.12.0-daily+11';
const B = '2026.12.0-daily+12';
const project = '/home/me/proj/proj.Rproj';

function artifact(version: string, ext: string): Record<string, unknown> {
  const filename = `RStudio-${version.replace('+', '-')}.${ext}`;
  return {
    version,
    link: `https://dl.test/${filename}`,
    filename,
    sha256: 'ab'.repeat(32),
    size: 100,
    date: '2026-11-02T00:00:00Z',
  };
}

/** a branch index whose newest build is `version` */
function indexFor(version: string): string {
  const platforms = {
    macos: artifact(version, 'dmg'),
    'macos-zip': artifact(version, 'zip'),
    windows: artifact(version, 'exe'),
    'jammy-amd64': artifact(version, 'deb'),
    'jammy-amd64-xcopy': artifact(version, 'tar.gz'),
    'rhel9-x86_64': artifact(version, 'rpm'),
  };
  return JSON.stringify({ products: { electron: { platforms } } });
}

class FakeHost implements UpdaterHost {
  readonly arch = 'x64';
  readonly execPath: string;
  index = indexFor(A);
  /** answers for particular urls; anything else gets `index` */
  responses = new Map<string, string | Error>();
  requests: string[] = [];
  others: number | null = 0;
  /** when set, otherInstances() waits for it, so a test can act mid-preflight */
  othersGate: Deferred<boolean> | null = null;
  installMode: WindowsInstallMode | null = 'allusers';
  admin: boolean | null = true;
  /** what canCheckSignatures() answers, and how often it was asked */
  signaturesCheckable = true;
  signatureProbes = 0;
  verifies = true;
  /** how often the staged installer was hashed */
  verifications = 0;
  /** what fileStamp() answers per file; a file without one is gone */
  stamps = new Map<string, FileStamp>();
  downloads: { entry: BuildArtifact; done: Deferred<boolean>; onProgress: (fraction: number) => void }[] = [];
  installs = 0;
  installedVersions: string[] = [];
  onInstall: () => void = () => undefined;
  launched: { file: string; mode: WindowsInstallMode }[] = [];
  /** what launchInstaller() answers, once `launchGate` (if set) resolves */
  launches = true;
  launchGate: Deferred<boolean> | null = null;
  notifications: [UpdateHook, ...(string | number)[]][] = [];
  /** what the dock / taskbar progress bar was set to */
  progress: number[] = [];
  warnings: [string, InstallFailure][] = [];

  constructor(
    readonly platform: NodeJS.Platform,
    readonly dir: string,
    readonly linuxInstall: LinuxInstall | null = null,
  ) {
    this.execPath =
      platform === 'win32' ? 'C:\\RStudio\\rstudio.exe' : '/Applications/RStudio.app/Contents/MacOS/RStudio';
  }

  async fetchText(url: string): Promise<string> {
    this.requests.push(url);
    const response = this.responses.get(url);
    if (response instanceof Error) {
      throw response;
    }
    return response ?? this.index;
  }

  async otherInstances(): Promise<number | null> {
    if (this.othersGate) {
      await this.othersGate.promise;
    }
    return this.others;
  }

  async detectWindowsInstallMode(): Promise<WindowsInstallMode | null> {
    return this.installMode;
  }

  async isAdministrator(): Promise<boolean | null> {
    return this.admin;
  }

  async canCheckSignatures(): Promise<boolean> {
    this.signatureProbes++;
    return this.signaturesCheckable;
  }

  stagingDir(): string {
    return path.join(this.dir, 'staging');
  }

  markerDir(): string {
    return path.join(this.dir, 'markers');
  }

  async squirrelDownload(
    entry: BuildArtifact,
    _notesUrl: string,
    onProgress: (fraction: number) => void,
  ): Promise<void> {
    await this.download(entry, onProgress).promise;
  }

  squirrelInstall(version: string): void {
    this.installs++;
    this.installedVersions.push(version);
    this.onInstall();
  }

  async stageInstaller(entry: BuildArtifact, onProgress: (fraction: number) => void): Promise<string> {
    await this.download(entry, onProgress).promise;
    const file = path.join(this.stagingDir(), entry.filename);
    this.stamps.set(file, { size: 100, mtimeMs: 1 });
    return file;
  }

  async verifyInstaller(): Promise<boolean> {
    this.verifications++;
    return this.verifies;
  }

  async fileStamp(file: string): Promise<FileStamp | null> {
    return this.stamps.get(file) ?? null;
  }

  async launchInstaller(file: string, mode: WindowsInstallMode): Promise<boolean> {
    this.launched.push({ file, mode });
    if (this.launchGate) {
      await this.launchGate.promise;
    }
    return this.launches;
  }

  notify(hook: UpdateHook, ...args: (string | number)[]): void {
    this.notifications.push([hook, ...args]);
  }

  setProgress(value: number): void {
    this.progress.push(value);
  }

  warnNotInstalled(version: string, reason: InstallFailure): void {
    this.warnings.push([version, reason]);
  }

  /** complete a download (the latest by default) and let the updater react */
  async finishDownload(index = this.downloads.length - 1): Promise<void> {
    this.downloads[index].done.resolve(true);
    await flush();
  }

  lastNotification(): [UpdateHook, ...(string | number)[]] | undefined {
    return this.notifications[this.notifications.length - 1];
  }

  private download(entry: BuildArtifact, onProgress: (fraction: number) => void): Deferred<boolean> {
    const done = deferred<boolean>();
    this.downloads.push({ entry, done, onProgress });
    return done;
  }
}

describe('updater', () => {
  const env = {
    RSTUDIO_UPDATE_VERSION: '',
    RSTUDIO_UPDATE_CHANNEL: '',
    RSTUDIO_UPDATE_BRANCH: '',
    RSTUDIO_UPDATE_API_URL: '',
    RSTUDIO_DISABLE_IN_APP_UPDATES: '',
  };
  let dir: string;

  before(() => {
    saveAndClear(env);
    process.env.RSTUDIO_UPDATE_VERSION = current;
    process.env.RSTUDIO_UPDATE_CHANNEL = 'daily';
    process.env.RSTUDIO_UPDATE_BRANCH = 'parrot-balsam';
    process.env.RSTUDIO_UPDATE_API_URL = 'https://api.test';
  });

  after(() => {
    restore(env);
  });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'updater-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function setup(platform: NodeJS.Platform = 'darwin', linux: LinuxInstall | null = null) {
    const host = new FakeHost(platform, dir, linux);
    return { host, updater: new Updater(host) };
  }

  /** the next check finds `version`, and the user is shown its dialog */
  async function offer(updater: Updater, host: FakeHost, version: string): Promise<void> {
    host.index = indexFor(version);
    const result = await updater.checkForUpdates(true);
    assert.equal(result.status, 'available');
    assert.equal(result['update-version'], version);
    assert.isTrue(result['can-install']);
  }

  /** download `version` to completion, as the user accepting its dialog does */
  async function download(updater: Updater, host: FakeHost, version: string): Promise<void> {
    const downloading = updater.downloadUpdate(version);
    await host.finishDownload();
    await downloading;
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloaded', version]);
  }

  function rememberedProject(host: FakeHost, version: string): string | null {
    const identity = { version, installKey: installationKey(host.execPath, host.platform) };
    return takeRelaunchProject(identity, Date.now(), host.markerDir());
  }

  it('downloads the accepted update and has Squirrel install it on quit', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(host.downloads[0].entry.version, A);

    assert.equal(await updater.canInstallUpdate(A), '');
    assert.equal(await updater.installUpdate(A, project), '');
    assert.isTrue(updater.hasPendingInstall());

    assert.isTrue(await updater.applyPendingUpdate());
    assert.equal(host.installs, 1);
    assert.isFalse(updater.hasPendingInstall());
    assert.equal(rememberedProject(host, A), project);
  });

  it('remembers the project at the handoff to the installer, not when the restart is accepted', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    // the session's shutdown runs between these two; the marker's lifetime
    // must not
    assert.isTrue(!existsSync(host.markerDir()) || readdirSync(host.markerDir()).length === 0);

    const handoff = Date.now();
    assert.isTrue(await updater.applyPendingUpdate());
    const [file] = readdirSync(host.markerDir());
    const marker = parseRelaunchMarker(readFileSync(path.join(host.markerDir(), file), 'utf8'));
    assert.equal(marker?.project, project);
    assert.isAtLeast(marker?.expires ?? 0, handoff + kRelaunchProjectTtlMs);
  });

  it('runs the staged Windows installer on quit', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    assert.isFalse(await updater.applyPendingUpdate()); // the window still closes itself
    assert.equal(host.launched.length, 1);
    assert.equal(host.launched[0].mode, 'allusers');
    assert.match(host.launched[0].file, /RStudio-2026\.12\.0-daily-11\.exe$/);
    assert.equal(rememberedProject(host, A), project);
  });

  it('warns, and drops the relaunch marker, when the Windows installer will not start', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    host.launches = false;
    host.launchGate = deferred();
    const applying = updater.applyPendingUpdate();
    await flush();
    assert.equal(host.launched.length, 1);
    assert.isTrue(updater.isHandingOff()); // the window waits for the launch too

    host.launchGate.resolve(true);
    assert.isFalse(await applying);
    assert.isFalse(updater.isHandingOff());
    assert.deepEqual(host.warnings, [[A, 'launch-failed']]);
    assert.isNull(rememberedProject(host, A));
  });

  it('offers a downloaded update again without downloading it twice', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);

    await updater.downloadUpdate(A);
    assert.equal(host.downloads.length, 1);
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloaded', A]);
  });

  it('reports a download asked for another build while one runs, and ignores a repeat', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await offer(updater, host, B);

    const downloadingA = updater.downloadUpdate(A);
    await updater.downloadUpdate(B);
    const [hook, message] = host.lastNotification() ?? [];
    assert.equal(hook, 'onUpdateDownloadFailed');
    assert.include(message, `${A} is still being downloaded`);

    const before = host.notifications.length;
    await updater.downloadUpdate(A);
    assert.equal(host.notifications.length, before);

    await host.finishDownload();
    await downloadingA;
    assert.equal(host.downloads.length, 1);
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloaded', A]);
  });

  it('tells the running build its percentage again after refusing another, so GWT can show it', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await offer(updater, host, B);
    void updater.downloadUpdate(A);
    await flush();

    host.downloads[0].onProgress(0.42);
    const before = host.notifications.length;
    await updater.downloadUpdate(B);

    const told = host.notifications.slice(before);
    assert.equal(told.length, 2);
    assert.equal(told[0][0], 'onUpdateDownloadFailed');
    assert.deepEqual(told[1], ['onUpdateDownloadProgress', A, 42]);
    assert.equal(host.downloads.length, 1);
  });

  for (const platform of ['darwin', 'win32'] as const) {
    it(`tells GWT each new percentage of a download on ${platform}`, async () => {
      const { host, updater } = setup(platform);
      await offer(updater, host, A);
      const downloading = updater.downloadUpdate(A);
      await flush();

      // chunks arrive far more often than the percentage changes
      const { onProgress } = host.downloads[0];
      for (const fraction of [0, 0.004, 0.009, 0.01, 0.017, 0.5, 0.5, 1]) {
        onProgress(fraction);
      }
      assert.deepEqual(host.notifications, [
        ['onUpdateDownloadProgress', A, 0],
        ['onUpdateDownloadProgress', A, 1],
        ['onUpdateDownloadProgress', A, 50],
        ['onUpdateDownloadProgress', A, 100],
      ]);

      // the dock / taskbar bar follows every chunk, after its indeterminate start
      assert.deepEqual(host.progress, [2, 0, 0.004, 0.009, 0.01, 0.017, 0.5, 0.5, 1]);

      await host.finishDownload();
      await downloading;
      assert.deepEqual(host.lastNotification(), ['onUpdateDownloaded', A]);
    });
  }

  it('keeps a percentage within 0 to 100 when the size the server gave is wrong', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    void updater.downloadUpdate(A);
    await flush();

    host.downloads[0].onProgress(1.5);
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloadProgress', A, 100]);
    assert.equal(host.progress[host.progress.length - 1], 1); // not the indeterminate bar
  });

  it('repeats the percentage for a repeat request, whose indicator in GWT is new', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    void updater.downloadUpdate(A);
    await flush();

    // nothing to repeat before the download has reported anything
    await updater.downloadUpdate(A);
    assert.deepEqual(host.notifications, []);

    host.downloads[0].onProgress(0.42);
    await updater.downloadUpdate(A);
    assert.deepEqual(host.notifications, [
      ['onUpdateDownloadProgress', A, 42],
      ['onUpdateDownloadProgress', A, 42],
    ]);
    assert.equal(host.downloads.length, 1);
  });

  it('ignores progress from a download that has ended, and starts the next from nothing', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    const downloading = updater.downloadUpdate(A);
    await flush();
    host.downloads[0].onProgress(0.42);

    await host.finishDownload();
    await downloading;
    const settled = host.notifications.length;
    const bar = host.progress.length;

    host.downloads[0].onProgress(0.9);
    assert.equal(host.notifications.length, settled);
    assert.equal(host.progress.length, bar); // the bar stays cleared

    // another build: its first report is told even though it repeats A's last
    await offer(updater, host, B);
    void updater.downloadUpdate(B);
    await flush();
    host.downloads[1].onProgress(0.42);
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloadProgress', B, 42]);
  });

  it('treats a ready dialog for a build that is no longer the downloaded one as missing', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await offer(updater, host, B);
    await download(updater, host, A);
    await download(updater, host, B);

    assert.equal(await updater.canInstallUpdate(A), 'missing');
    assert.equal(await updater.canInstallUpdate(B), '');

    // GWT answers 'missing' by downloading the version the dialog named
    await download(updater, host, A);
    assert.equal(host.downloads.length, 3);
    assert.equal(await updater.canInstallUpdate(A), '');
    assert.equal(await updater.canInstallUpdate(B), 'missing');
  });

  it('refuses the install when a download started during its checks', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await offer(updater, host, B);
    await download(updater, host, A);

    host.othersGate = deferred();
    const installing = updater.installUpdate(A, project);
    await flush();
    void updater.downloadUpdate(B); // accepted from a dialog that stayed open
    host.othersGate.resolve(true);

    assert.equal(await installing, 'missing');
    assert.isFalse(updater.hasPendingInstall());
    assert.isNull(rememberedProject(host, A));
  });

  it('records nothing for an install whose quit was abandoned during its checks', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);

    // the session was replaced (Terminate R, say) while the process listing ran
    host.othersGate = deferred();
    const installing = updater.installUpdate(A, project);
    await flush();
    updater.cancelPendingInstall();
    host.othersGate.resolve(true);

    assert.equal(await installing, 'missing');
    assert.isFalse(updater.hasPendingInstall());
    assert.isFalse(await updater.applyPendingUpdate());
    assert.equal(host.installs, 0);

    // a cancellation naming another request is not this one's
    host.othersGate = deferred();
    const again = updater.installUpdate(A, project, 'this');
    await flush();
    updater.cancelPendingInstall('other');
    host.othersGate.resolve(true);
    assert.equal(await again, '');
    assert.isTrue(updater.hasPendingInstall());
  });

  it('refuses downloads while an install is pending, until the quit is abandoned', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await offer(updater, host, B);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    await updater.downloadUpdate(B);
    const [hook, message] = host.lastNotification() ?? [];
    assert.equal(hook, 'onUpdateDownloadFailed');
    assert.include(message, `${A} is about to be installed`);
    assert.equal(host.downloads.length, 1);

    updater.cancelPendingInstall();
    assert.isFalse(updater.hasPendingInstall());
    assert.isNull(rememberedProject(host, A));
    void updater.downloadUpdate(B);
    assert.equal(host.downloads.length, 2);
  });

  it('keeps the window from closing while the handoff decides, not once it installs', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');
    assert.isFalse(updater.isHandingOff());

    // Squirrel closes the windows itself from inside squirrelInstall()
    let handingOffAtInstall: boolean | null = null;
    host.onInstall = () => (handingOffAtInstall = updater.isHandingOff());
    host.othersGate = deferred();
    const applying = updater.applyPendingUpdate();
    await flush();
    assert.isTrue(updater.isHandingOff());

    host.othersGate.resolve(true);
    assert.isTrue(await applying);
    assert.isFalse(updater.isHandingOff());
    assert.isFalse(handingOffAtInstall);
  });

  it('installs nothing when the install is cancelled while the handoff decides', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project, 'accepted'), '');

    host.othersGate = deferred();
    const applying = updater.applyPendingUpdate();
    await flush();
    updater.cancelPendingInstall('accepted');
    host.othersGate.resolve(true);

    assert.isFalse(await applying);
    assert.equal(host.installs, 0);
    assert.deepEqual(host.warnings, []); // the quit was given up, not blocked
    assert.isNull(rememberedProject(host, A));
  });

  it('drops only the install record it was asked about', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project, 'kept'), '');

    updater.cancelPendingInstall('earlier'); // another request's, not this one's
    assert.isTrue(updater.hasPendingInstall());
    assert.isTrue(await updater.applyPendingUpdate());
    assert.equal(host.installs, 1);
  });

  it('lets an install request finishing late neither replace nor cancel a newer one', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);

    // the first request's checks outlast GWT's hold on the quit, and a
    // second restart into the same version completes first
    const gate = deferred<boolean>();
    host.othersGate = gate;
    const first = updater.installUpdate(A, project, 'first');
    await flush();
    host.othersGate = null;
    assert.equal(await updater.installUpdate(A, project, 'second'), '');

    gate.resolve(true);
    assert.equal(await first, 'superseded');

    // the first request's quit is refused, and it drops its own record
    updater.cancelPendingInstall('first');
    assert.isTrue(updater.hasPendingInstall());
    assert.isTrue(await updater.applyPendingUpdate());
    assert.equal(host.installs, 1);
  });

  it('lets an install request drop its record without failing a newer one still in its checks', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);

    // the first request records its install before the second reaches the
    // main process; the first's refused quit then drops its record while
    // the second's checks run
    assert.equal(await updater.installUpdate(A, project, 'first'), '');
    host.othersGate = deferred();
    const second = updater.installUpdate(A, project, 'second');
    await flush();
    updater.cancelPendingInstall('first');
    host.othersGate.resolve(true);

    assert.equal(await second, '');
    assert.isTrue(updater.hasPendingInstall());
    assert.isTrue(await updater.applyPendingUpdate());
    assert.equal(host.installs, 1);
  });

  it('gives up at the quit handoff when another window opened meanwhile, and says so', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    host.others = 1;
    assert.isFalse(await updater.applyPendingUpdate());
    assert.equal(host.installs, 0);
    assert.deepEqual(host.warnings, [[A, 'other-instances']]);
    assert.isFalse(updater.hasPendingInstall());
    assert.isNull(rememberedProject(host, A));

    // the download is still there for the next check
    host.others = 0;
    assert.equal(await updater.canInstallUpdate(A), '');
  });

  it('blocks on other windows, or on not knowing, before the save prompts', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);

    host.others = 2;
    assert.equal(await updater.canInstallUpdate(A), 'other-instances');
    host.others = null;
    assert.equal(await updater.canInstallUpdate(A), 'unknown');
    assert.equal(await updater.installUpdate(A, project), 'unknown');
    assert.isFalse(updater.hasPendingInstall());
  });

  it('asks for the Windows installer again when the staged one no longer verifies', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);

    host.verifies = false;
    assert.equal(await updater.canInstallUpdate(A), 'missing');

    // the repeat request downloads again rather than reporting the stale file
    const downloading = updater.downloadUpdate(A);
    await flush();
    assert.equal(host.downloads.length, 2);
    host.verifies = true;
    await host.finishDownload();
    await downloading;
    assert.equal(await updater.canInstallUpdate(A), '');
  });

  it('hashes the staged installer once while it is unchanged, and again once it changes', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);
    const file = path.join(host.stagingDir(), 'RStudio-2026.12.0-daily-11.exe');

    assert.equal(await updater.canInstallUpdate(A), '');
    assert.equal(await updater.installUpdate(A, project), '');
    assert.equal(host.verifications, 1);

    // touched: not trusted until it hashes again
    host.stamps.set(file, { size: 100, mtimeMs: 2 });
    assert.equal(await updater.canInstallUpdate(A), '');
    assert.equal(host.verifications, 2);
    assert.equal(await updater.canInstallUpdate(A), '');
    assert.equal(host.verifications, 2);

    // gone: missing without hashing
    host.stamps.delete(file);
    assert.equal(await updater.canInstallUpdate(A), 'missing');
    assert.equal(host.verifications, 2);
  });

  it('hashes the installer in full at the handoff, whatever its stamp says', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');
    assert.equal(host.verifications, 1);

    assert.isFalse(await updater.applyPendingUpdate());
    assert.equal(host.verifications, 2);
    assert.equal(host.launched.length, 1);
    assert.deepEqual(host.warnings, []);
  });

  it('does not launch an installer swapped for one with the same stamp', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');

    // same size and mtime, other bytes
    host.verifies = false;
    assert.isFalse(await updater.applyPendingUpdate());
    assert.deepEqual(host.launched, []);
    assert.deepEqual(host.warnings, [[A, 'missing']]);

    // nor is the stamp trusted afterwards
    const verifications = host.verifications;
    assert.equal(await updater.canInstallUpdate(A), 'missing');
    assert.equal(host.verifications, verifications + 1);
  });

  it('offers only a manual download where installer signatures cannot be checked', async () => {
    const { host, updater } = setup('win32');
    host.signaturesCheckable = false;
    host.index = indexFor(A);
    let result = await updater.checkForUpdates(true);
    assert.equal(result.status, 'available');
    assert.isFalse(result['can-install']);

    // probed once per process
    result = await updater.checkForUpdates(true);
    assert.isFalse(result['can-install']);
    assert.equal(host.signatureProbes, 1);

    // macOS has Squirrel check the signature, and never probes
    const mac = setup('darwin');
    await offer(mac.updater, mac.host, A);
    assert.equal(mac.host.signatureProbes, 0);
  });

  it('keeps the install mode from the last check that could read it', async () => {
    const { host, updater } = setup('win32');
    await offer(updater, host, A);
    await download(updater, host, A);

    // a transient registry failure on a later check must not strand the
    // downloaded installer with no mode to run it in
    host.installMode = null;
    await offer(updater, host, B);
    assert.equal(await updater.installUpdate(A, project), '');
    assert.isFalse(await updater.applyPendingUpdate());
    assert.equal(host.launched.length, 1);
    assert.equal(host.launched[0].mode, 'allusers');
    assert.deepEqual(host.warnings, []);
  });

  it('offers a non-administrator only a manual download of an all-users install', async () => {
    const { host, updater } = setup('win32');
    host.admin = false;
    host.index = indexFor(A);
    let result = await updater.checkForUpdates(true);
    assert.equal(result.status, 'available');
    assert.isFalse(result['can-install']);

    // nor when that could not be determined
    host.admin = null;
    result = await updater.checkForUpdates(true);
    assert.isFalse(result['can-install']);

    // a per-user install needs no elevation
    host.installMode = 'currentuser';
    result = await updater.checkForUpdates(true);
    assert.isTrue(result['can-install']);
  });

  it('tells Squirrel which version it is installing', async () => {
    const { host, updater } = setup('darwin');
    await offer(updater, host, A);
    await download(updater, host, A);
    assert.equal(await updater.installUpdate(A, project), '');
    assert.isTrue(await updater.applyPendingUpdate());
    assert.deepEqual(host.installedVersions, [A]);
  });

  describe('on the release channel', () => {
    const releaseIndexUrl = 'https://api.test/api/v1/release/index.json';
    const buildsUrl = `https://api.test/api/v1/build/${A}/index.json`;
    const releaseIndex = JSON.stringify({
      released: [{ published: [{ build: A, builds_url: buildsUrl, notes_url: 'https://notes.test/' }] }],
    });

    function releaseSetup(builds: string | Error) {
      process.env.RSTUDIO_UPDATE_CHANNEL = 'release';
      try {
        const { host, updater } = setup('darwin');
        host.responses.set(releaseIndexUrl, releaseIndex);
        host.responses.set(buildsUrl, builds);
        host.index = 'not to be read';
        return { host, updater };
      } finally {
        process.env.RSTUDIO_UPDATE_CHANNEL = 'daily';
      }
    }

    it('reads the release index, then the build it names', async () => {
      const { host, updater } = releaseSetup(indexFor(A));
      const result = await updater.checkForUpdates(false);
      assert.deepEqual(host.requests, [releaseIndexUrl, buildsUrl]);
      assert.equal(result.status, 'available');
      assert.equal(result['update-version'], A);
      assert.equal(result['update-url'], 'https://dl.test/RStudio-2026.12.0-daily-11.dmg');
      assert.isTrue(result['can-install']);

      // rstudio.org's check_for_update has the final say for releases
      assert.isTrue(result['confirm-with-session']);
      host.responses.set(buildsUrl, indexFor(current));
      const upToDate = await updater.checkForUpdates(false);
      assert.equal(upToDate.status, 'up-to-date');
      assert.isTrue(upToDate['confirm-with-session']);
    });

    it('answers error, and so the session check, when the build index cannot be read', async () => {
      const { updater } = releaseSetup(new Error('HTTP 503'));
      const result = await updater.checkForUpdates(false);
      assert.equal(result.status, 'error');
      assert.include(result.error, 'HTTP 503');
    });

    it('offers only a manual download when the macOS zip is missing or from another build', async () => {
      const dmgOnly = JSON.parse(indexFor(A)) as { products: { electron: { platforms: Record<string, unknown> } } };
      delete dmgOnly.products.electron.platforms['macos-zip'];
      const dmgOnlyResult = await releaseSetup(JSON.stringify(dmgOnly)).updater.checkForUpdates(false);
      assert.equal(dmgOnlyResult.status, 'available');
      assert.isFalse(dmgOnlyResult['can-install']);

      const mixed = JSON.parse(indexFor(A)) as { products: { electron: { platforms: Record<string, unknown> } } };
      mixed.products.electron.platforms['macos-zip'] = artifact(B, 'zip');
      const { host, updater } = releaseSetup(JSON.stringify(mixed));
      const result = await updater.checkForUpdates(false);
      assert.equal(result.status, 'available');
      assert.equal(result['update-version'], A);
      assert.isFalse(result['can-install']);

      // and the dialog's fallback is all there is: nothing to download in-app
      await updater.downloadUpdate(A);
      assert.deepEqual(host.lastNotification(), [
        'onUpdateDownloadFailed',
        `RStudio ${A} is not available to download.`,
      ]);
    });
  });

  describe('on a branch that has been released', () => {
    const releaseIndexUrl = 'https://api.test/api/v1/release/index.json';
    const branchUrl = 'https://api.test/rstudio/parrot-balsam/index.json';
    const releasedBuild = '2026.12.1+300';
    const buildsUrl = `https://api.test/api/v1/build/${releasedBuild}/index.json`;
    const releaseIndex = JSON.stringify({
      released: [{ branch: 'parrot-balsam', published: [{ build: releasedBuild, builds_url: buildsUrl }] }],
      in_development: [],
    });

    function previewSetup() {
      process.env.RSTUDIO_UPDATE_VERSION = '2026.12.0-preview+200';
      process.env.RSTUDIO_UPDATE_CHANNEL = 'preview';
      try {
        const { host, updater } = setup('darwin');
        host.responses.set(releaseIndexUrl, releaseIndex);
        // the branch's own index lists an unpublished patch candidate
        host.responses.set(branchUrl, indexFor('2026.12.2+310'));
        host.responses.set(buildsUrl, indexFor(releasedBuild));
        return { host, updater };
      } finally {
        process.env.RSTUDIO_UPDATE_VERSION = current;
        process.env.RSTUDIO_UPDATE_CHANNEL = 'daily';
      }
    }

    it('offers a preview build the published release, never the branch index', async () => {
      const { host, updater } = previewSetup();
      const result = await updater.checkForUpdates(false);
      assert.deepEqual(host.requests, [releaseIndexUrl, buildsUrl]);
      assert.equal(result.status, 'available');
      assert.equal(result['update-version'], releasedBuild);
      assert.isTrue(result['can-install']);
    });

    it('reads the branch index while the branch is unreleased, but offers only builds of its channel', async () => {
      const { host, updater } = previewSetup();
      host.responses.set(releaseIndexUrl, JSON.stringify({ released: [], in_development: [] }));
      host.responses.set(branchUrl, indexFor('2026.12.0-preview+201'));
      let result = await updater.checkForUpdates(false);
      assert.deepEqual(host.requests, [releaseIndexUrl, branchUrl]);
      assert.equal(result['update-version'], '2026.12.0-preview+201');

      // release candidates land on the branch index before it is released
      host.responses.set(branchUrl, indexFor('2026.12.0+205'));
      result = await updater.checkForUpdates(false);
      assert.equal(result.status, 'unsupported');
    });

    it('sends a daily build left on a released branch through the release API too', async () => {
      const { host } = previewSetup();
      // RSTUDIO_UPDATE_BRANCH pins the branch throughout these tests, as a
      // release cut with no new daily branch yet would leave it
      const daily = new Updater(host);
      const result = await daily.checkForUpdates(false);
      assert.deepEqual(host.requests, [releaseIndexUrl, buildsUrl]);
      assert.equal(result['update-version'], releasedBuild);
    });
  });

  it('keeps what this instance was launched for out of the installer', () => {
    const env = installerEnvironment({
      PATH: '/usr/bin',
      RS_INITIAL_PROJECT: '/home/me/proj/proj.Rproj',
      RS_INITIAL_WD: '/home/me/proj',
      RSTUDIO_UPDATE_VERSION: '2020.01.0+1',
    });
    assert.deepEqual(env, { PATH: '/usr/bin' });
  });

  for (const [format, ext] of [
    ['deb', 'deb'],
    ['rpm', 'rpm'],
  ] as const) {
    it(`announces a newer build on Linux (${format}) and links its package, but never installs it`, async () => {
      const { host, updater } = setup('linux', { format, packaged: true });
      const result = await updater.checkForUpdates(true);
      assert.equal(result.status, 'available');
      assert.equal(result['update-version'], A);
      assert.equal(result['update-url'], `https://dl.test/RStudio-2026.12.0-daily-11.${ext}`);
      assert.isFalse(result['can-install']);
      // rstudio.org answers nothing for a daily build, so its answer must not overrule this one
      assert.isFalse(result['confirm-with-session']);

      await updater.downloadUpdate(A);
      assert.deepEqual(host.lastNotification(), [
        'onUpdateDownloadFailed',
        `RStudio ${A} is not available to download.`,
      ]);
      assert.lengthOf(host.downloads, 0);
    });
  }

  it('follows dailies to the branch now receiving them after a release cut, on Linux too', async () => {
    const releaseIndexUrl = 'https://api.test/api/v1/release/index.json';
    const newBranchUrl = 'https://api.test/rstudio/quince-tree/index.json';
    const newDaily = '2027.01.0-daily+3';

    delete process.env.RSTUDIO_UPDATE_BRANCH;
    try {
      const { host, updater } = setup('linux', { format: 'deb', packaged: true });
      host.responses.set(
        releaseIndexUrl,
        JSON.stringify({
          released: [],
          in_development: [
            { branch: 'parrot-balsam', latest_build: { build: '2026.12.0+205' } },
            { branch: 'quince-tree', latest_build: { build: newDaily } },
          ],
        }),
      );
      host.responses.set(newBranchUrl, indexFor(newDaily));
      // the build's own branch, which now gets only release candidates
      host.index = indexFor('2026.12.0+205');

      const result = await updater.checkForUpdates(true);
      assert.deepEqual(host.requests, [releaseIndexUrl, newBranchUrl]);
      assert.equal(result.status, 'available');
      assert.equal(result['update-version'], newDaily);
      assert.equal(result['update-url'], 'https://dl.test/RStudio-2027.01.0-daily-3.deb');
    } finally {
      process.env.RSTUDIO_UPDATE_BRANCH = 'parrot-balsam';
    }
  });

  it("announces an update in the UI's language", async () => {
    initI18n();
    await changeLanguage('en');
    try {
      const { updater } = setup('linux', { format: 'deb', packaged: true });
      let result = await updater.checkForUpdates(true);
      assert.equal(result['update-message'], `RStudio ${A} is now available (you're using ${current})`);

      await changeLanguage('fr');
      result = await updater.checkForUpdates(true);
      assert.equal(result['update-message'], `RStudio ${A} est maintenant disponible (vous utilisez ${current})`);
    } finally {
      await changeLanguage('en');
    }
  });

  it('links the tarball for a Linux copy unpacked from one', async () => {
    const { updater } = setup('linux', { format: 'deb', packaged: false });
    const result = await updater.checkForUpdates(true);
    assert.equal(result.status, 'available');
    assert.equal(result['update-url'], 'https://dl.test/RStudio-2026.12.0-daily-11.tar.gz');
    assert.isFalse(result['can-install']);
  });

  it('says when a Linux build is up to date', async () => {
    const { host, updater } = setup('linux', { format: 'deb', packaged: true });
    host.index = indexFor(current);
    assert.equal((await updater.checkForUpdates(true)).status, 'up-to-date');
  });

  describe('readLinuxInstall', () => {
    const ubuntu = 'ID=ubuntu\nID_LIKE=debian\n';
    const rocky = 'ID="rocky"\nID_LIKE="rhel centos fedora"\n';

    /** a reader that answers `files` and fails for any other file, recording what was read */
    function reader(files: Record<string, string>) {
      const read: string[] = [];
      const readFile = (file: string): string => {
        read.push(file);
        if (!(file in files)) {
          throw new Error(`ENOENT: ${file}`);
        }
        return files[file];
      };
      return { read, readFile };
    }

    it('prefers /etc/os-release', () => {
      const { read, readFile } = reader({ '/etc/os-release': ubuntu, '/usr/lib/os-release': rocky });
      assert.deepEqual(readLinuxInstall('/usr/lib/rstudio/rstudio', readFile), { format: 'deb', packaged: true });
      assert.deepEqual(read, ['/etc/os-release']);
    });

    it('falls back to /usr/lib/os-release when /etc/os-release cannot be read', () => {
      const { read, readFile } = reader({ '/usr/lib/os-release': rocky });
      assert.deepEqual(readLinuxInstall('/usr/lib/rstudio/rstudio', readFile), { format: 'rpm', packaged: true });
      assert.deepEqual(read, ['/etc/os-release', '/usr/lib/os-release']);
    });

    it('knows nothing when neither file can be read, or the format is unknown', () => {
      assert.isNull(readLinuxInstall('/usr/lib/rstudio/rstudio', reader({}).readFile));
      assert.isNull(readLinuxInstall('/usr/lib/rstudio/rstudio', reader({ '/etc/os-release': 'ID=arch\n' }).readFile));
    });

    it('tells a copy unpacked elsewhere from one the packages installed', () => {
      const { readFile } = reader({ '/etc/os-release': ubuntu });
      assert.deepEqual(readLinuxInstall('/home/me/rstudio-2026.12.0-daily-240/rstudio', readFile), {
        format: 'deb',
        packaged: false,
      });
    });
  });

  it('is unsupported when disabled, on a Linux of unknown format, and for a version never offered', async () => {
    process.env.RSTUDIO_DISABLE_IN_APP_UPDATES = '1';
    try {
      assert.equal((await setup('darwin').updater.checkForUpdates(true)).status, 'unsupported');
      const linux = setup('linux', { format: 'deb', packaged: true });
      assert.equal((await linux.updater.checkForUpdates(true)).status, 'unsupported');
    } finally {
      delete process.env.RSTUDIO_DISABLE_IN_APP_UPDATES;
    }
    assert.equal((await setup('linux').updater.checkForUpdates(true)).status, 'unsupported');

    const { host, updater } = setup('darwin');
    await updater.downloadUpdate(B);
    assert.deepEqual(host.lastNotification(), ['onUpdateDownloadFailed', `RStudio ${B} is not available to download.`]);
  });
});
