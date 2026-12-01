/*
 * session-launcher.test.ts
 *
 * Copyright (C) 2022 by Posit Software, PBC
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
import sinon from 'sinon';
import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fakeRInstallWin32, restore, saveAndClear } from '../unit-utils';
import i18next from 'i18next';
import { initI18n } from '../../../src/main/i18n-manager';

import { FilePath } from '../../../src/core/file-path';
import { getenv, setenv } from '../../../src/core/environment';
import { kRStudioInitialProject } from '../../../src/core/r-user-data';

import { launchFailedDetail, SessionLauncher, withMissingArm64SessionNote } from '../../../src/main/session-launcher';
import { ApplicationLaunch } from '../../../src/main/application-launch';
import { Application } from '../../../src/main/application';
import { appState, clearApplicationSingleton, setApplication } from '../../../src/main/app-state';
import { MainWindow } from '../../../src/main/main-window';
import { GwtCallback } from '../../../src/main/gwt-callback';
import * as DetectR from '../../../src/main/detect-r';
import * as RChoice from '../../../src/main/r-choice';
import * as UrlUtils from '../../../src/main/url-utils';
import { setArm64SessionAvailableWin32 } from '../../../src/main/windows-r-installation';

function getNewLauncher(): SessionLauncher {
  return new SessionLauncher(new FilePath(), new FilePath(), new FilePath(), new ApplicationLaunch(), null);
}

describe('SessionLauncher', () => {
  const saveVars: Record<string, string> = {
    RS_LOCAL_PEER: '',
    RSTUDIO_ARM64_SESSION_AVAILABLE: '',
  };

  // some messages asserted on come from the translations
  before(async () => {
    initI18n();
    await new Promise<void>((resolve) => {
      if (i18next.isInitialized) {
        resolve();
      } else {
        i18next.on('initialized', () => resolve());
      }
    });
  });

  beforeEach(() => {
    setApplication(new Application());
    saveAndClear(saveVars);
  });

  afterEach(() => {
    clearApplicationSingleton();
    restore(saveVars);
  });

  it('generates and stores launcher token', () => {
    const token = SessionLauncher.launcherToken;
    assert.isNotEmpty(token);
    assert.strictEqual(SessionLauncher.launcherToken, token);
  });
  describe('launchFailedDetail', () => {
    const issues = [{ directory: '/home/user/.local/share/rstudio/log', message: 'permission denied' }];

    it('prefers the abend log message when present', () => {
      assert.strictEqual(launchFailedDetail('session aborted', issues), 'session aborted');
    });
    it('reports state folder issues when there is no abend message', () => {
      const detail = launchFailedDetail(null, issues);
      assert.include(detail, '/home/user/.local/share/rstudio/log');
      assert.include(detail, 'permission denied');
    });
    it('falls back to a placeholder when there is nothing to report', () => {
      assert.strictEqual(launchFailedDetail(null, []), '[No error available]');
    });
  });
  describe('withMissingArm64SessionNote', () => {
    it('replaces the placeholder with the note', () => {
      const note = i18next.t('sessionLauncherTs.noArm64Session');
      assert.strictEqual(withMissingArm64SessionNote(launchFailedDetail(null, []), 0xc000007b), note);
    });
    it('puts the note above real error details', () => {
      const note = i18next.t('sessionLauncherTs.noArm64Session');
      assert.strictEqual(withMissingArm64SessionNote('session aborted', 0xc000007b), `${note}\n\nsession aborted`);
    });
    it('leaves the detail alone when the session failed for another reason', () => {
      assert.strictEqual(withMissingArm64SessionNote('session aborted', 3), 'session aborted');
    });
  });
  describe('showLaunchErrorPage', () => {
    // the failure detail handed to the launch error page; with no window open, no page loads
    async function launchFailedText(missingArm64Session: boolean, exitCode: number): Promise<string> {
      const launcher = getNewLauncher();
      launcher.missingArm64Session = missingArm64Session;
      launcher.sessionProcess = { exitCode } as never;
      sinon.stub(launcher, 'getRecentSessionLogs').resolves(['Log File', '[No logs available]']);
      const setErrorPageInfo = sinon.stub();
      appState().gwtCallback = { setErrorPageInfo } as unknown as GwtCallback;
      await launcher.showLaunchErrorPage();
      return (setErrorPageInfo.firstCall.args[0] as Map<string, string>).get('launch_failed') ?? '';
    }

    afterEach(() => {
      sinon.restore();
    });

    it('explains a missing ARM64 session when the session could not load', async () => {
      const note = i18next.t('sessionLauncherTs.noArm64Session');
      assert.isTrue((await launchFailedText(true, 0xc000007b)).startsWith(note));
    });
    it('adds no note when an ARM64 session was found', async () => {
      const note = i18next.t('sessionLauncherTs.noArm64Session');
      assert.notInclude(await launchFailedText(false, 0xc000007b), note);
    });
    it('adds no note when the session failed for another reason', async () => {
      const note = i18next.t('sessionLauncherTs.noArm64Session');
      assert.notInclude(await launchFailedText(true, 1), note);
    });
  });
  it('buildLaunchContext sets RS_LOCAL_PEER on Win32', async () => {
    const launcher = getNewLauncher();
    await launcher.buildLaunchContext();
    const localPeer = getenv('RS_LOCAL_PEER');
    if (process.platform === 'win32') {
      assert.isNotEmpty(localPeer);
      assert.isAbove(localPeer.indexOf(appState().port.toString()), -1);
    } else {
      assert.isEmpty(localPeer);
    }
  });
  it('buildLaunchContext tells the session on Windows whether there is an ARM64 rsession', async () => {
    const launcher = getNewLauncher();
    try {
      sinon.stub(process, 'platform').value('win32');
      setArm64SessionAvailableWin32(false);
      await launcher.buildLaunchContext();
      assert.strictEqual(getenv('RSTUDIO_ARM64_SESSION_AVAILABLE'), '0');

      setArm64SessionAvailableWin32(true);
      await launcher.buildLaunchContext();
      assert.strictEqual(getenv('RSTUDIO_ARM64_SESSION_AVAILABLE'), '1');

      // elsewhere it isn't set
      sinon.restore();
      sinon.stub(process, 'platform').value('linux');
      delete process.env.RSTUDIO_ARM64_SESSION_AVAILABLE;
      await launcher.buildLaunchContext();
      assert.strictEqual(getenv('RSTUDIO_ARM64_SESSION_AVAILABLE'), '');
    } finally {
      sinon.restore();
      setArm64SessionAvailableWin32(true);
    }
  });
  it('buildLaunchContext reuses same port', async () => {
    const launcher = getNewLauncher();
    const origPort = appState().port;
    await launcher.buildLaunchContext(true);
    const newPort = appState().port;
    assert.equal(origPort, newPort);
  });
  it('buildLaunchContext triggers new port number', async () => {
    const launcher = getNewLauncher();
    await launcher.buildLaunchContext(false);
    const newPort = appState().port;
    assert.isAbove(newPort, 0);
  });

  describe('launchNextSession', () => {
    // A minimal stand-in for MainWindow: launchNextSession only touches
    // setSessionProcess, the pending R version, and (on reload)
    // workbenchInitialized.
    function fakeMainWindow(): MainWindow {
      return {
        workbenchInitialized: true,
        setSessionProcess: () => {},
        collectPendingRVersion: () => null,
      } as unknown as MainWindow;
    }

    // Stub the private launchSession to throw so launchNextSession returns
    // right after the flag handling under test, without spawning a process.
    function stubLaunchSession(launcher: SessionLauncher): void {
      sinon
        .stub(launcher as unknown as { launchSession: () => unknown }, 'launchSession')
        .throws(new Error('no session process in unit tests'));
    }

    it('clears workbenchInitialized when reloading', async () => {
      const launcher = getNewLauncher();
      const mainWindow = fakeMainWindow();
      launcher.mainWindow = mainWindow;
      stubLaunchSession(launcher);

      const error = await launcher.launchNextSession(true);

      assert.isNotNull(error);
      assert.isFalse(mainWindow.workbenchInitialized);
    });

    it('keeps the project this instance was launched to open only when asked to', async () => {
      const saved = { [kRStudioInitialProject]: '' };
      saveAndClear(saved);
      try {
        const launcher = getNewLauncher();
        launcher.mainWindow = fakeMainWindow();
        stubLaunchSession(launcher);

        setenv(kRStudioInitialProject, '/home/user/analysis/analysis.Rproj');
        await launcher.launchNextSession(true, true);
        assert.equal(getenv(kRStudioInitialProject), '/home/user/analysis/analysis.Rproj');

        await launcher.launchNextSession(true);
        assert.equal(getenv(kRStudioInitialProject), '');
      } finally {
        restore(saved);
      }
    });

    it('preserves workbenchInitialized when not reloading', async () => {
      const launcher = getNewLauncher();
      const mainWindow = fakeMainWindow();
      launcher.mainWindow = mainWindow;
      stubLaunchSession(launcher);

      const error = await launcher.launchNextSession(false);

      assert.isNotNull(error);
      assert.isTrue(mainWindow.workbenchInitialized);
    });

    // A reload waits for the new session's URL before loading it; by then
    // the session may have exited (leaving the launch error page up), or a
    // later launch (going back to the previous R) may have replaced it.
    describe('loading the page of a reloaded session', () => {
      interface FakeProcess {
        exitCode: number | null;
        signalCode: string | null;
      }

      interface Setup {
        launcher: SessionLauncher;
        loaded: string[];
        processes: FakeProcess[];
        answerWait: Array<() => void>;
      }

      function setup(): Setup {
        const launcher = getNewLauncher();
        const loaded: string[] = [];
        launcher.mainWindow = {
          workbenchInitialized: true,
          setSessionProcess: sinon.stub(),
          collectPendingRVersion: () => null,
          loadUrl: async (url: string) => {
            loaded.push(url);
          },
        } as unknown as MainWindow;

        const contexts = sinon.stub(launcher, 'buildLaunchContext');
        contexts.onFirstCall().resolves({ host: '', port: 1, url: 'http://failed/', argList: [] });
        contexts.onSecondCall().resolves({ host: '', port: 2, url: 'http://recovered/', argList: [] });

        const processes: FakeProcess[] = [
          { exitCode: null, signalCode: null },
          { exitCode: null, signalCode: null },
        ];
        const launch = sinon.stub(launcher as unknown as { launchSession: () => unknown }, 'launchSession');
        launch.onFirstCall().returns(processes[0]);
        launch.onSecondCall().returns(processes[1]);

        const answerWait: Array<() => void> = [];
        sinon
          .stub(UrlUtils, 'waitForUrlWithTimeout')
          .callsFake(async () => new Promise((resolve) => answerWait.push(() => resolve(null))));

        return { launcher, loaded, processes, answerWait };
      }

      async function settle(): Promise<void> {
        for (let i = 0; i < 5; i++) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }

      afterEach(() => {
        sinon.restore();
      });

      it('loads the page of the session that is running', async () => {
        const { launcher, loaded, answerWait } = setup();

        await launcher.launchNextSession(true);
        answerWait[0]();
        await settle();

        assert.deepEqual(loaded, ['http://failed/']);
      });

      it('keeps the launch error page when the session has exited', async () => {
        const { launcher, loaded, processes, answerWait } = setup();

        await launcher.launchNextSession(true);
        processes[0].exitCode = 1;
        answerWait[0]();
        await settle();

        assert.deepEqual(loaded, []);
      });

      it('keeps the launch error page when the session exits just before its page loads', async () => {
        const { launcher, loaded, processes, answerWait } = setup();

        // the load is deferred, and the session exits once it is scheduled
        const deferred: Array<() => void> = [];
        sinon.stub(global, 'setImmediate').callsFake(((callback: () => void) => {
          deferred.push(callback);
          return {} as NodeJS.Immediate;
        }) as unknown as typeof setImmediate);

        await launcher.launchNextSession(true);
        answerWait[0]();
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.lengthOf(deferred, 1);

        processes[0].exitCode = 1;
        deferred[0]();
        await new Promise((resolve) => setTimeout(resolve, 0));

        assert.deepEqual(loaded, []);
      });

      it('loads only the page of a later launch that replaced it', async () => {
        const { launcher, loaded, answerWait } = setup();

        await launcher.launchNextSession(true);
        await launcher.launchNextSession(true);
        answerWait[1]();
        await settle();
        answerWait[0]();
        await settle();

        assert.deepEqual(loaded, ['http://recovered/']);
      });
    });
  });

  describe('applyPendingRVersion', () => {
    // The R a restart asked for is prepared for the next session; the current
    // R stays in place when nothing is pending or the requested R fails.
    function launcherWithPendingR(
      pending: string,
      useDefault = false,
    ): {
      launcher: SessionLauncher;
      gwtCallback: EventEmitter;
      store: sinon.SinonStub;
      storeChosen: sinon.SinonStub;
    } {
      const launcher = getNewLauncher();
      launcher.rPath = '/opt/R/4.3.3/bin/R';
      launcher.mainWindow = {
        collectPendingRVersion: () => (pending ? { path: pending, useDefault } : null),
        clearErrorDisplayed: sinon.stub(),
        setErrorDisplayed: sinon.stub(),
      } as unknown as MainWindow;

      const gwtCallback = new EventEmitter();
      appState().gwtCallback = gwtCallback as unknown as GwtCallback;

      // going back keeps an R by its path; a switch keeps it as it was chosen
      const store = sinon.stub(DetectR, 'storeRChoice').resolves();
      const storeChosen = sinon.stub(DetectR, 'storeChosenR').resolves();
      sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([{ envVars: {} } as never, null]);
      sinon.stub(DetectR, 'rExecutableProblem').returns(null);
      return { launcher, gwtCallback, store, storeChosen };
    }

    afterEach(() => {
      sinon.restore();
    });

    it('does nothing when no R version is pending', () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment');
      const { launcher, gwtCallback, store, storeChosen } = launcherWithPendingR('');

      launcher.applyPendingRVersion();
      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);

      assert.isFalse(prepare.called);
      assert.isFalse(store.called);
      assert.isFalse(storeChosen.called);
      assert.equal(launcher.rPath, '/opt/R/4.3.3/bin/R');
    });

    it('prepares the environment for the pending R', () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher } = launcherWithPendingR('/opt/R/4.4.1/bin/R');

      launcher.applyPendingRVersion();

      assert.isTrue(prepare.calledOnceWithExactly('/opt/R/4.4.1/bin/R'));
      assert.equal(launcher.rPath, '/opt/R/4.4.1/bin/R');
    });

    it('stores the switch as the chosen R once a session starts with it', () => {
      sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, gwtCallback, storeChosen } = launcherWithPendingR('/opt/R/4.4.1/bin/R');

      launcher.applyPendingRVersion();
      assert.isFalse(storeChosen.called);

      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);

      assert.isTrue(storeChosen.calledOnceWithExactly('/opt/R/4.4.1/bin/R', false));
    });

    it('stores a switch to the default R, chosen as such, to be followed', () => {
      sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, gwtCallback, storeChosen } = launcherWithPendingR('/opt/R/4.4.1/bin/R', true);

      launcher.applyPendingRVersion();
      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);

      assert.isTrue(storeChosen.calledOnceWithExactly('/opt/R/4.4.1/bin/R', true));
    });

    it('keeps the current R when the pending one cannot be prepared', () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment').returns(new Error('no such R'));
      const { launcher, gwtCallback, storeChosen } = launcherWithPendingR('/opt/R/missing/bin/R');

      launcher.applyPendingRVersion();
      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);

      assert.isTrue(prepare.calledOnce);
      assert.isFalse(storeChosen.called);
      assert.equal(launcher.rPath, '/opt/R/4.3.3/bin/R');
    });

    it('goes back to the R in use before a switch whose session failed, without storing either', async () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, gwtCallback, store, storeChosen } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      const relaunch = sinon.stub(launcher, 'launchNextSession').resolves(null);
      sinon.stub(RChoice, 'savedRChoice').returns(null);
      sinon.stub(DetectR, 'defaultR').resolves('/usr/local/bin/R');

      launcher.applyPendingRVersion();
      assert.equal(await launcher.restartWithPreviousR(), '');
      await new Promise((resolve) => setImmediate(resolve));

      assert.isTrue(prepare.secondCall.calledWithExactly('/opt/R/4.3.3/bin/R'));
      assert.isTrue(relaunch.calledOnceWithExactly(true, false));
      assert.equal(launcher.rPath, '/opt/R/4.3.3/bin/R');

      // RStudio follows the default R, which wasn't the one that failed
      assert.isFalse(store.called);

      // the session that now starts is not the one switched to
      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);
      assert.isFalse(store.called);
      assert.isFalse(storeChosen.called);
    });

    it('keeps the R in use before when the default R chosen in Global Options failed', async () => {
      sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, store } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      sinon.stub(launcher, 'launchNextSession').resolves(null);
      sinon.stub(RChoice, 'savedRChoice').returns(null);
      sinon.stub(DetectR, 'defaultR').resolves('/opt/R/4.4.1/bin/R');

      launcher.applyPendingRVersion();
      assert.equal(await launcher.restartWithPreviousR(), '');
      await new Promise((resolve) => setImmediate(resolve));

      assert.isTrue(store.calledOnceWithExactly('/opt/R/4.3.3/bin/R'));
    });

    it('puts back the R in use before, when the R that failed was already kept', async () => {
      // Global Options keeps the R chosen there before offering the switch
      sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, store } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      sinon.stub(launcher, 'launchNextSession').resolves(null);
      const saved = sinon.stub(RChoice, 'savedRChoice').returns({ path: '/opt/R/4.4.1/bin/R', rstudioWhichR: '' });

      launcher.applyPendingRVersion();
      await launcher.restartWithPreviousR();

      assert.isTrue(store.calledOnceWithExactly('/opt/R/4.3.3/bin/R'));

      // a choice made since, of yet another R, is left alone
      store.resetHistory();
      saved.returns({ path: '/opt/R/4.5.0/bin/R', rstudioWhichR: '' });
      launcher.applyPendingRVersion();
      await launcher.restartWithPreviousR();
      assert.isFalse(store.called);
    });

    it('offers no way back once a session has started with the R switched to', async () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, gwtCallback } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      const relaunch = sinon.stub(launcher, 'launchNextSession').resolves(null);

      launcher.applyPendingRVersion();
      gwtCallback.emit(GwtCallback.WORKBENCH_INITIALIZED);

      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.isTrue(prepare.calledOnce);
      assert.isFalse(relaunch.called);
    });

    it('reports when the R in use before cannot be prepared, and lets the user try again', async () => {
      const prepare = sinon.stub(DetectR, 'prepareEnvironment');
      prepare.onFirstCall().returns(null);
      prepare.onSecondCall().returns(new Error('R is gone'));
      prepare.onThirdCall().returns(null);
      const { launcher, store } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      const relaunch = sinon.stub(launcher, 'launchNextSession').resolves(null);
      sinon.stub(RChoice, 'savedRChoice').returns(null);
      sinon.stub(DetectR, 'defaultR').resolves('/usr/local/bin/R');

      launcher.applyPendingRVersion();
      assert.include(await launcher.restartWithPreviousR(), 'R is gone');
      assert.isFalse(relaunch.called);
      assert.equal(launcher.rPath, '/opt/R/4.4.1/bin/R');

      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.isTrue(relaunch.calledOnce);
      assert.equal(launcher.rPath, '/opt/R/4.3.3/bin/R');
      assert.isFalse(store.called);
    });

    it('reports when the session cannot be launched, and lets the user try again', async () => {
      sinon.stub(DetectR, 'prepareEnvironment').returns(null);
      const { launcher, store } = launcherWithPendingR('/opt/R/4.4.1/bin/R');
      const relaunch = sinon.stub(launcher, 'launchNextSession');
      relaunch.onFirstCall().resolves(new Error('spawn failed'));
      relaunch.onSecondCall().resolves(null);
      sinon.stub(RChoice, 'savedRChoice').returns({ path: '/opt/R/4.4.1/bin/R', rstudioWhichR: '' });

      launcher.applyPendingRVersion();
      assert.include(await launcher.restartWithPreviousR(), 'spawn failed');
      assert.equal(launcher.rPath, '/opt/R/4.4.1/bin/R');
      assert.isTrue((launcher.mainWindow?.setErrorDisplayed as sinon.SinonStub).calledOnce);
      assert.isFalse(store.called);

      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.equal(launcher.rPath, '/opt/R/4.3.3/bin/R');
      assert.isTrue(store.calledOnceWithExactly('/opt/R/4.3.3/bin/R'));
    });
  });

  describe('a first session started with the R chosen in RStudio', () => {
    // paths that name no R on the host, which could resolve to one another
    const kChosenR = '/nonexistent/chosen-r/bin/R';
    const kDefaultR = '/nonexistent/default-r/bin/R';

    function launcherWithStartupR(rPath: string, pending = '') {
      const launcher = getNewLauncher();
      launcher.mainWindow = {
        collectPendingRVersion: () => (pending ? { path: pending, useDefault: false } : null),
        clearErrorDisplayed: sinon.stub(),
        setErrorDisplayed: sinon.stub(),
      } as unknown as MainWindow;
      appState().gwtCallback = new EventEmitter() as unknown as GwtCallback;

      sinon.stub(RChoice, 'savedRChoice').returns({ path: kChosenR, rstudioWhichR: RChoice.launchRStudioWhichR() });
      launcher.setStartupR(rPath);

      return {
        launcher,
        prepare: sinon.stub(DetectR, 'prepareEnvironment').returns(null),
        relaunch: sinon.stub(launcher, 'launchNextSession').resolves(null),
        store: sinon.stub(DetectR, 'storeRChoice').resolves(),
        query: sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([{ envVars: {} } as never, null]),
        check: sinon.stub(DetectR, 'rExecutableProblem').returns(null),
      };
    }

    afterEach(() => {
      sinon.restore();
    });

    it('goes back to the default R, which RStudio then follows', async () => {
      sinon.stub(DetectR, 'defaultR').resolves(kDefaultR);
      const { launcher, prepare, relaunch, store } = launcherWithStartupR(kChosenR);

      assert.equal(await launcher.restartWithPreviousR(), '');

      assert.isTrue(prepare.calledOnceWithExactly(kDefaultR));
      assert.isTrue(relaunch.calledOnceWithExactly(true, true));
      assert.equal(launcher.rPath, kDefaultR);
      assert.isTrue(store.calledOnceWithExactly(kDefaultR));

      // and only once
      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.isTrue(relaunch.calledOnce);
    });

    it('offers nothing when the session runs an R other than the chosen one', async () => {
      const { launcher, prepare, relaunch } = launcherWithStartupR(kDefaultR);

      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.isFalse(prepare.called);
      assert.isFalse(relaunch.called);
    });

    it('reports a default R that is gone or would not run as itself, without querying it', async () => {
      sinon.stub(DetectR, 'defaultR').resolves(kDefaultR);
      const { launcher, prepare, query, check } = launcherWithStartupR(kChosenR);
      check.returns(`${kDefaultR} does not exist`);

      assert.include(await launcher.restartWithPreviousR(), 'does not exist');
      assert.isFalse(query.called);
      assert.isFalse(prepare.called);
    });

    it('reports a default R that does not answer, without preparing it', async () => {
      sinon.stub(DetectR, 'defaultR').resolves(kDefaultR);
      const { launcher, prepare, relaunch, query } = launcherWithStartupR(kChosenR);
      query.resolves([{ envVars: {} } as never, new Error(`${kDefaultR} did not answer`)]);

      assert.include(await launcher.restartWithPreviousR(), 'did not answer');
      assert.isTrue(query.calledOnceWith(kDefaultR));
      assert.isAbove(query.firstCall.args[1] as number, 0, 'the query is bounded');
      assert.isFalse(prepare.called);
      assert.isFalse(relaunch.called);

      // the way back is still offered
      query.resolves([{ envVars: {} } as never, null]);
      assert.equal(await launcher.restartWithPreviousR(), '');
      assert.isTrue(prepare.calledOnceWithExactly(kDefaultR));
    });

    it('reports a default R without the shared library a session needs, without preparing it', async function () {
      if (process.platform === 'win32') {
        this.skip();
      }

      sinon.stub(DetectR, 'defaultR').resolves(kDefaultR);
      const { launcher, prepare, relaunch, query } = launcherWithStartupR(kChosenR);
      const home = mkdtempSync(join(tmpdir(), 'r-home-without-library-'));
      try {
        query.resolves([{ envVars: { R_HOME: home } } as never, null]);

        assert.include(await launcher.restartWithPreviousR(), process.platform === 'darwin' ? 'libR.dylib' : 'libR.so');
        assert.isFalse(prepare.called);
        assert.isFalse(relaunch.called);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    it('says so when the default R is a link to the R that failed', async function () {
      if (process.platform === 'win32') {
        this.skip();
      }

      const dir = mkdtempSync(join(tmpdir(), 'r-default-link-'));
      try {
        const failedR = join(dir, 'R-4.4.1');
        const defaultLink = join(dir, 'R');
        writeFileSync(failedR, '');
        symlinkSync(failedR, defaultLink);
        sinon.stub(DetectR, 'defaultR').resolves(defaultLink);
        sinon.stub(RChoice, 'savedRChoice').returns({ path: failedR, rstudioWhichR: RChoice.launchRStudioWhichR() });

        const launcher = getNewLauncher();
        launcher.mainWindow = { clearErrorDisplayed: sinon.stub() } as unknown as MainWindow;
        launcher.setStartupR(failedR);
        const prepare = sinon.stub(DetectR, 'prepareEnvironment').returns(null);
        sinon.stub(DetectR, 'rExecutableProblem').returns(null);
        const query = sinon.stub(DetectR, 'detectREnvironmentAsync').resolves([{ envVars: {} } as never, null]);

        assert.isNotEmpty(await launcher.restartWithPreviousR());
        assert.isFalse(query.called);
        assert.isFalse(prepare.called);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('says so when the default R is the R that failed', async () => {
      sinon.stub(DetectR, 'defaultR').resolves(kChosenR);
      const { launcher, prepare, relaunch } = launcherWithStartupR(kChosenR);

      assert.isNotEmpty(await launcher.restartWithPreviousR());
      assert.isFalse(prepare.called);
      assert.isFalse(relaunch.called);
      assert.equal(launcher.rPath, kChosenR);
    });

    it('leaves the way back to a switch made since', async () => {
      const defaultLookup = sinon.stub(DetectR, 'defaultR').resolves(kDefaultR);
      const { launcher, prepare } = launcherWithStartupR(kChosenR, '/opt/R/4.5.0/bin/R');

      launcher.applyPendingRVersion();
      assert.equal(await launcher.restartWithPreviousR(), '');

      assert.isTrue(prepare.secondCall.calledWithExactly(kChosenR));
      assert.isFalse(defaultLookup.called);
    });
  });

  describe('showUnusableRChoice', () => {
    const kUnusable = { path: '/opt/R/external/bin/R', reason: 'it does not exist' };

    function answer(response: number) {
      sinon.stub(appState().modalTracker, 'trackElectronModalAsync').resolves({ response, checkboxChecked: false });
    }

    afterEach(() => {
      sinon.restore();
    });

    it('forgets the choice when the user goes with the default R', async () => {
      sinon.stub(RChoice, 'savedRChoice').returns({ path: kUnusable.path, rstudioWhichR: '' });
      const clear = sinon.stub(RChoice, 'clearRChoice');
      answer(0);

      await getNewLauncher().showUnusableRChoice(kUnusable);

      assert.isTrue(clear.calledOnce);
    });

    it('keeps the choice, to try again at the next launch, when the user asks to', async () => {
      sinon.stub(RChoice, 'savedRChoice').returns({ path: kUnusable.path, rstudioWhichR: '' });
      const clear = sinon.stub(RChoice, 'clearRChoice');
      answer(1);

      await getNewLauncher().showUnusableRChoice(kUnusable);

      assert.isFalse(clear.called);
    });

    it('leaves a choice made while the dialog was up', async () => {
      const saved = sinon.stub(RChoice, 'savedRChoice').returns({ path: kUnusable.path, rstudioWhichR: '' });
      const clear = sinon.stub(RChoice, 'clearRChoice');
      sinon.stub(appState().modalTracker, 'trackElectronModalAsync').callsFake(async () => {
        // the user chooses another R in Global Options, then answers
        saved.returns({ path: '/opt/R/4.5.0/bin/R', rstudioWhichR: '' });
        return { response: 0, checkboxChecked: false };
      });

      await getNewLauncher().showUnusableRChoice(kUnusable);

      assert.isFalse(clear.called);
    });
  });

  describe('sessionBinaryForR', () => {
    const vars: Record<string, string> = {
      R_RUNTIME: '',
      R_ARCH: '',
      R_HOME: '',
    };

    const kArm64 = 0xaa64;
    const kX64 = 0x8664;
    let temps: string[] = [];

    function tempDir(prefix: string): string {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      temps.push(dir);
      return dir;
    }

    function launcherIn(dir: string): SessionLauncher {
      return new SessionLauncher(
        new FilePath(join(dir, 'rsession.exe')),
        new FilePath(),
        new FilePath(),
        new ApplicationLaunch(),
        null,
      );
    }

    // a session folder with the given subfolders, each holding both session builds
    function launcherWithSessions(...subdirs: string[]): SessionLauncher {
      const dir = tempDir('rsession-');
      for (const subdir of ['', ...subdirs]) {
        mkdirSync(join(dir, subdir), { recursive: true });
        writeFileSync(join(dir, subdir, 'rsession.exe'), '');
        writeFileSync(join(dir, subdir, 'rsession-utf8.exe'), '');
      }
      return launcherIn(dir);
    }

    // a fake UCRT R of the given machine type: ARM64 in bin, anything else in bin\x64
    function useR(machine: number): void {
      const rHome = tempDir('r-home-');
      fakeRInstallWin32(rHome, machine === kArm64 ? { bin: machine } : { x64: machine });
      process.env.R_HOME = rHome;
      process.env.R_ARCH = machine === kArm64 ? '' : 'x64';
      process.env.R_RUNTIME = 'ucrt';
    }

    // the Windows rules, run on every platform
    beforeEach(() => {
      saveAndClear(vars);
      sinon.stub(process, 'platform').value('win32');
    });

    afterEach(() => {
      sinon.restore();
      restore(vars);
      for (const dir of temps) {
        rmSync(dir, { recursive: true, force: true });
      }
      temps = [];
    });

    it('picks the build for the R in use on every launch', () => {
      const launcher = launcherWithSessions();

      // a UCRT R needs the UTF-8 build, and switching back to an older R
      // returns to the regular one
      process.env.R_RUNTIME = 'ucrt';
      assert.equal(launcher.sessionBinaryForR().getFilename(), 'rsession-utf8.exe');

      process.env.R_RUNTIME = '';
      assert.equal(launcher.sessionBinaryForR().getFilename(), 'rsession.exe');
    });

    it('picks the ARM64 build for an ARM64 R', () => {
      const launcher = launcherWithSessions('arm64');
      useR(kArm64);
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession-utf8.exe');
      assert.equal(sessionPath.getParent().getFilename(), 'arm64');
      assert.isFalse(launcher.missingArm64Session);
    });

    it('picks the ARM64 build of the regular session for an ARM64 R that is not UCRT', () => {
      const launcher = launcherWithSessions('arm64');
      useR(kArm64);
      process.env.R_RUNTIME = '';
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession.exe');
      assert.equal(sessionPath.getParent().getFilename(), 'arm64');
    });

    it('keeps the regular build for an ARM64 R when no ARM64 build is installed', () => {
      const launcher = launcherWithSessions();
      useR(kArm64);
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession-utf8.exe');
      assert.notEqual(sessionPath.getParent().getFilename(), 'arm64');
      assert.isTrue(launcher.missingArm64Session);
    });

    it('reports the ARM64 build missing when arm64 holds only the other build', () => {
      const dir = tempDir('rsession-');
      mkdirSync(join(dir, 'arm64'));
      writeFileSync(join(dir, 'rsession.exe'), '');
      writeFileSync(join(dir, 'rsession-utf8.exe'), '');
      writeFileSync(join(dir, 'arm64', 'rsession.exe'), '');
      const launcher = launcherIn(dir);
      useR(kArm64);
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession-utf8.exe');
      assert.notEqual(sessionPath.getParent().getFilename(), 'arm64');
      assert.isTrue(launcher.missingArm64Session);
    });

    it('clears the missing ARM64 build once the R in use is x64', () => {
      const launcher = launcherWithSessions();
      useR(kArm64);
      launcher.sessionBinaryForR();
      assert.isTrue(launcher.missingArm64Session);

      useR(kX64);
      launcher.sessionBinaryForR();
      assert.isFalse(launcher.missingArm64Session);
    });

    it('treats an R whose R.dll cannot be read as not ARM64', () => {
      const launcher = launcherWithSessions('arm64');
      process.env.R_HOME = tempDir('r-home-');
      process.env.R_ARCH = 'x64';
      process.env.R_RUNTIME = 'ucrt';
      const sessionPath = launcher.sessionBinaryForR();
      assert.notEqual(sessionPath.getParent().getFilename(), 'arm64');
      assert.isFalse(launcher.missingArm64Session);
    });

    it('keeps the regular build for an x64 R even when an ARM64 build is installed', () => {
      const launcher = launcherWithSessions('arm64');
      useR(kX64);
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession-utf8.exe');
      assert.notEqual(sessionPath.getParent().getFilename(), 'arm64');
      assert.isFalse(launcher.missingArm64Session);
    });

    it('still picks the 32-bit build for a 32-bit R', () => {
      const launcher = launcherWithSessions('x86', 'arm64');
      process.env.R_ARCH = 'i386';
      const sessionPath = launcher.sessionBinaryForR();
      assert.equal(sessionPath.getFilename(), 'rsession.exe');
      assert.equal(sessionPath.getParent().getFilename(), 'x86');
    });
  });
});
