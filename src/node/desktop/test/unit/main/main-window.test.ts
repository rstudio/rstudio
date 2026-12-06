/*
 * main-window.test.ts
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

import { assert } from 'chai';
import { describe } from 'mocha';
import sinon from 'sinon';

import { ChildProcess } from 'child_process';
import { ipcMain, OnErrorOccurredListenerDetails, WebFrameMain } from 'electron';
import http from 'http';
import { AddressInfo } from 'net';

import { FilePath } from '../../../src/core/file-path';
import { NullLogger, setLogger } from '../../../src/core/logger';
import { Application } from '../../../src/main/application';
import { appState, clearApplicationSingleton, setApplication } from '../../../src/main/app-state';
import { GwtCallback } from '../../../src/main/gwt-callback';
import { MainWindow } from '../../../src/main/main-window';
import { clearOptionsSingleton, ElectronDesktopOptions } from '../../../src/main/preferences/electron-desktop-options';
import desktop from '../../../src/native/desktop.node';
import { isWindowsDocker, tempDirectory } from '../unit-utils';

describe('MainWindow', () => {
  if (!isWindowsDocker()) {
    describe('construction', () => {
      const configDirectory = tempDirectory('MainWindowTesting').toString();

      beforeEach(() => {
        setApplication(new Application());
        clearOptionsSingleton();
        ElectronDesktopOptions(configDirectory);

        // GwtCallback and MenuCallback register ipcMain handlers in their
        // constructors, and a channel can only be handled once per process
        sinon.stub(ipcMain, 'handle');
        sinon.stub(ipcMain, 'on');
      });

      afterEach(() => {
        sinon.restore();
        clearOptionsSingleton();
        clearApplicationSingleton();
        new FilePath(configDirectory).removeIfExistsSync();
      });

      it('creates the window at its saved size', () => {
        ElectronDesktopOptions().saveWindowBounds({ width: 1000, height: 600, x: 100, y: 100, maximized: true });

        const win = new MainWindow('http://127.0.0.1:8080');
        try {
          assert.deepEqual(win.window.getSize(), [1000, 600]);
        } finally {
          win.window.destroy();
        }
      });
    });

    // https://github.com/rstudio/rstudio/issues/19791
    describe('workbench scripts that fail to load', () => {
      const configDirectory = tempDirectory('MainWindowTesting').toString();
      const globals = globalThis as Record<string, unknown>;
      const kSharedSecret = 'main-window-test-secret';

      type Response = 'ok' | 'reset' | 'hold';

      // what the stand-in session does with each script request; 'reset'
      // drops the connection, the way software filtering localhost traffic
      // does once the page's document has gone through, and 'hold' leaves the
      // request unanswered until the test resets it
      let bootstrapScript: Response;
      let compiledScripts: Response;
      let libraryScript: Response;
      let held: http.IncomingMessage[];

      // the window's loads of the host page so far, and the ones (counting
      // from 1) whose bootstrap script is cut off whatever bootstrapScript says
      let pageLoads: number;
      let cutOffBootstrapOnLoads: number[];
      let scriptRequests: number;

      let sessionServer: http.Server;
      let pagesServer: http.Server;
      let sessionUrl: string;
      let pagesUrl: string;
      let win: MainWindow | undefined;

      // the host page asks for a library the workbench can start without,
      // then for GWT's bootstrap script
      const hostPage = `<!DOCTYPE html><html><head><title>RStudio</title>
        <script src="js/library.min.js"></script>
        <script src="rstudio/rstudio.nocache.js"></script></head><body></body></html>`;

      // GWT's bootstrap script fetches the compiled application, and the
      // scripts compiled in alongside it, from script tags in a hidden iframe,
      // once the page's document has loaded
      const bootstrap = `
        var timer = setInterval(function () {
          if (!/loaded|complete/.test(document.readyState)) return;
          clearInterval(timer);
          var frame = document.createElement('iframe');
          document.body.appendChild(frame);
          ['rstudio/COMPILED.cache.js', 'rstudio/EDITOR.cache.js'].forEach(function (src) {
            var script = frame.contentWindow.document.createElement('script');
            script.src = new URL(src, location.href).href;
            frame.contentWindow.document.body.appendChild(script);
          });
        }, 10);`;

      const connectPage = () =>
        `<!DOCTYPE html><title>/connect</title><a id="retry_url" href="${sessionUrl}">Retry</a>`;

      async function listen(server: http.Server): Promise<string> {
        return new Promise((resolve) => {
          server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
        });
      }

      function sendScript(req: http.IncomingMessage, res: http.ServerResponse, response: Response, body: string) {
        scriptRequests++;
        if (response === 'reset') {
          req.socket.resetAndDestroy();
        } else if (response === 'hold') {
          held.push(req);
        } else {
          res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(body);
        }
      }

      async function waitFor(what: string, condition: () => boolean, timeoutMs = 10000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (!condition()) {
          if (Date.now() > deadline) {
            assert.fail(`timed out waiting for ${what}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }

      // long enough for any further (unwanted) load reports to arrive
      const settle = async () => new Promise((resolve) => setTimeout(resolve, 250));

      const currentUrl = () => win?.window.webContents.getURL() ?? '';

      before(async () => {
        sessionServer = http.createServer((req, res) => {
          // like the session, refuse anything that lacks the shared secret
          const isProbe = !req.headers['user-agent']?.includes('Electron');
          if (!isProbe && req.headers['x-shared-secret'] !== kSharedSecret) {
            res.writeHead(403).end();
            return;
          }

          switch (req.url) {
            case '/':
              // the window's loads, not the desktop's probes of the session
              if (!isProbe) {
                pageLoads++;
              }
              res.writeHead(200, { 'Content-Type': 'text/html' }).end(hostPage);
              break;
            case '/js/library.min.js':
              sendScript(req, res, libraryScript, '');
              break;
            case '/rstudio/rstudio.nocache.js':
              sendScript(req, res, cutOffBootstrapOnLoads.includes(pageLoads) ? 'reset' : bootstrapScript, bootstrap);
              break;
            case '/rstudio/COMPILED.cache.js':
              sendScript(req, res, compiledScripts, 'window.parent.document.title = "workbench";');
              break;
            case '/rstudio/EDITOR.cache.js':
              sendScript(req, res, compiledScripts, '');
              break;
            default:
              res.writeHead(404).end();
          }
        });

        // the placeholder pages the desktop shows while retrying and on giving up
        pagesServer = http.createServer((req, res) => {
          const page = req.url === '/connect' ? connectPage() : `<!DOCTYPE html><title>${req.url}</title>`;
          res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
        });

        sessionUrl = await listen(sessionServer);
        pagesUrl = await listen(pagesServer);
      });

      after(() => {
        sessionServer.closeAllConnections();
        sessionServer.close();
        pagesServer.closeAllConnections();
        pagesServer.close();
      });

      beforeEach(() => {
        setLogger(new NullLogger());
        setApplication(new Application());
        clearOptionsSingleton();
        ElectronDesktopOptions(configDirectory);
        sinon.stub(ipcMain, 'handle');
        sinon.stub(ipcMain, 'on');

        sinon.stub(process, 'env').value({ ...process.env, RS_SHARED_SECRET: kSharedSecret });
        globals.LOADING_WINDOW_WEBPACK_ENTRY = `${pagesUrl}/loading`;
        globals.CONNECT_WINDOW_WEBPACK_ENTRY = `${pagesUrl}/connect`;

        bootstrapScript = 'ok';
        compiledScripts = 'ok';
        libraryScript = 'ok';
        held = [];
        pageLoads = 0;
        cutOffBootstrapOnLoads = [];
        scriptRequests = 0;
        win = new MainWindow(sessionUrl);
      });

      afterEach(() => {
        win?.window.destroy();
        win = undefined;
        delete globals.LOADING_WINDOW_WEBPACK_ENTRY;
        delete globals.CONNECT_WINDOW_WEBPACK_ENTRY;
        sinon.restore();
        clearOptionsSingleton();
        clearApplicationSingleton();
        new FilePath(configDirectory).removeIfExistsSync();
      });

      // loads the stand-in session with the retry-and-error-page handling
      // stubbed out, and returns the outcomes it was asked to handle
      function loadAndRecordOutcomes(): boolean[] {
        const outcomes: boolean[] = [];
        sinon.stub(win as MainWindow, 'onLoadFinished').callsFake((ok: boolean) => void outcomes.push(ok));
        void win?.loadUrl(sessionUrl);
        return outcomes;
      }

      const workbenchRan = () => win?.window.webContents.getTitle() === 'workbench';

      it('reports a successful load when every script arrives', async function () {
        this.timeout(15000);
        const outcomes = loadAndRecordOutcomes();

        await waitFor('the compiled script to run', workbenchRan);
        await settle();
        assert.deepEqual(outcomes, [true]);
      });

      it('reports a failed load when the bootstrap script is cut off', async function () {
        this.timeout(15000);
        bootstrapScript = 'reset';
        const outcomes = loadAndRecordOutcomes();

        await waitFor('the load to finish', () => outcomes.length > 0);
        await settle();
        assert.deepEqual(outcomes, [false]);
      });

      it('reports one failed load when the compiled scripts are cut off after the page has loaded', async function () {
        this.timeout(15000);
        compiledScripts = 'hold';
        const outcomes = loadAndRecordOutcomes();

        await waitFor('the page to load and ask for both scripts', () => outcomes.length > 0 && held.length === 2);
        assert.deepEqual(outcomes, [true]);

        // Chromium asks again when a connection it was reusing is reset, so
        // those requests have to be cut off as well
        compiledScripts = 'reset';
        held.forEach((req) => req.socket.resetAndDestroy());
        await waitFor('the load to be reported as failed', () => outcomes.length > 1);
        await settle();
        assert.deepEqual(outcomes, [true, false]);
      });

      it('opens the workbench when a script it can start without is cut off', async function () {
        this.timeout(15000);
        libraryScript = 'reset';
        const outcomes = loadAndRecordOutcomes();

        await waitFor('the compiled script to run', workbenchRan);
        await settle();
        assert.deepEqual(outcomes, [true]);
      });

      it('leaves a workbench that has initialized alone when a script is cut off', async function () {
        this.timeout(15000);
        const outcomes = loadAndRecordOutcomes();
        await waitFor('the compiled script to run', workbenchRan);
        win?.onWorkbenchInitialized();

        // the workbench asks for another of its scripts, as it does for
        // features that load on first use
        compiledScripts = 'reset';
        const requests = scriptRequests;
        await win?.window.webContents.executeJavaScript(`
          var script = document.createElement('script');
          script.src = 'rstudio/EDITOR.cache.js';
          document.head.appendChild(script);
          undefined;`);
        await waitFor('the script to be requested', () => scriptRequests > requests);
        await settle();
        assert.deepEqual(outcomes, [true]);
      });

      it('retries once, then shows the connection error page, whose Retry link starts over', async function () {
        this.timeout(30000);
        compiledScripts = 'reset';
        const setErrorPageInfo = sinon.spy(appState().gwtCallback as GwtCallback, 'setErrorPageInfo');
        void win?.loadUrl(sessionUrl);

        await waitFor('the connection error page', () => currentUrl() === `${pagesUrl}/connect`, 25000);
        assert.strictEqual(pageLoads, 2);
        assert.strictEqual(setErrorPageInfo.lastCall.args[0].get('retry_url'), sessionUrl);

        // the session has to accept the request the link makes, and the load
        // it starts is handled like the first
        await win?.window.webContents.executeJavaScript('document.getElementById("retry_url").click()', true);
        await waitFor(
          'the connection error page again',
          () => pageLoads === 4 && currentUrl() === `${pagesUrl}/connect`,
          25000,
        );
      });

      it('retries each load of the workbench once', async function () {
        this.timeout(30000);
        const visited: string[] = [];
        win?.window.webContents.on('did-navigate', (_event, url) => visited.push(url));

        // the first load fails, and its retry succeeds
        cutOffBootstrapOnLoads = [1, 3];
        void win?.loadUrl(sessionUrl);
        await waitFor('the compiled script to run', () => pageLoads === 2 && workbenchRan());

        // so does a later load in the same window, such as the workbench
        // reloading itself to apply a preference, or a project switch
        win?.window.webContents.reload();
        await waitFor('the compiled script to run again', () => pageLoads === 4 && workbenchRan());

        await settle();
        assert.strictEqual(pageLoads, 4);
        assert.notInclude(visited, `${pagesUrl}/connect`);
      });

      it('gives up when the connection error page cannot be loaded either', async function () {
        this.timeout(30000);
        compiledScripts = 'reset';

        // nothing listens on this port, so the page fails to load at once
        const connectUrl = 'http://127.0.0.1:1/connect';
        globals.CONNECT_WINDOW_WEBPACK_ENTRY = connectUrl;
        let attempts = 0;
        win?.window.webContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
          if (isMainFrame && url === connectUrl) {
            attempts++;
          }
        });
        void win?.loadUrl(sessionUrl);

        await waitFor('the connection error page to be asked for', () => attempts > 0, 25000);
        await settle();
        assert.strictEqual(attempts, 1);
        assert.strictEqual(pageLoads, 2);
      });
    });
  }

  describe('reload', () => {
    const retryingWindow = (retry: string) => ({
      isErrorDisplayed: false,
      options: { baseUrl: 'http://127.0.0.1:8787' },
      retry,
      loadUrl: sinon.stub().resolves(),
    });

    it('makes the retry that a failed load asked for', () => {
      const fake = retryingWindow('requested');
      MainWindow.prototype.reload.call(fake as unknown as MainWindow);
      assert.isTrue(fake.loadUrl.calledOnceWithExactly('http://127.0.0.1:8787'));
    });

    // the wait before a retry can outlast the session it was waiting for;
    // by then a replacement session may be up and running
    it('leaves the workbench alone once another load of it has taken over', () => {
      for (const retry of ['none', 'loading']) {
        const fake = retryingWindow(retry);
        MainWindow.prototype.reload.call(fake as unknown as MainWindow);
        assert.isTrue(fake.loadUrl.notCalled, retry);
      }
    });
  });

  describe('onRequestFailed', () => {
    const sessionUrl = 'http://127.0.0.1:8787';
    const mainFrame = {} as WebFrameMain;

    // a main window part-way through loading the workbench
    function loadingWindow(state: Partial<Record<string, unknown>> = {}) {
      return {
        window: { isDestroyed: () => false, webContents: { id: 7, mainFrame } },
        options: { baseUrl: sessionUrl },
        isWorkbenchLoading: true,
        didMainFrameLoadSuccessfully: true,
        didMainFrameFinishLoad: true,
        onLoadFinished: sinon.stub(),
        ...state,
      };
    }

    function requestFailed(fake: object, details: Partial<OnErrorOccurredListenerDetails> = {}): void {
      MainWindow.prototype.onRequestFailed.call(
        fake as unknown as MainWindow,
        {
          webContentsId: 7,
          frame: mainFrame,
          resourceType: 'script',
          url: `${sessionUrl}/rstudio/rstudio.nocache.js`,
          error: 'net::ERR_CONNECTION_RESET',
          ...details,
        } as OnErrorOccurredListenerDetails,
      );
    }

    beforeEach(() => {
      setLogger(new NullLogger());
    });

    afterEach(() => {
      sinon.restore();
    });

    it('fails the load for a workbench script that was cut off', () => {
      const fake = loadingWindow();
      requestFailed(fake);
      assert.isTrue(fake.onLoadFinished.calledOnceWithExactly(false));
    });

    it('leaves a load that has not finished to be reported when it does', () => {
      const fake = loadingWindow({ didMainFrameFinishLoad: false });
      requestFailed(fake);
      assert.isTrue(fake.onLoadFinished.notCalled);
      assert.isFalse(fake.didMainFrameLoadSuccessfully);
    });

    it('logs the script and the network error', () => {
      const nullLogger = new NullLogger();
      const logSpy = sinon.spy(nullLogger, 'logErrorMessage');
      setLogger(nullLogger);
      requestFailed(loadingWindow());
      assert.isTrue(logSpy.calledOnce);
      assert.include(logSpy.firstCall.args[0], `${sessionUrl}/rstudio/rstudio.nocache.js`);
      assert.include(logSpy.firstCall.args[0], 'net::ERR_CONNECTION_RESET');
    });

    const ignored: [string, Partial<Record<string, unknown>>, Partial<OnErrorOccurredListenerDetails>][] = [
      // reloading a workbench that is already running would interrupt the user
      ['a script that fails once the workbench has initialized', { isWorkbenchLoading: false }, {}],
      ['a second script from a load that already failed', { didMainFrameLoadSuccessfully: false }, {}],
      // navigating away cancels the requests still in flight
      ['a request cancelled by a navigation', {}, { error: 'net::ERR_ABORTED' }],
      ['a resource that is not a script', {}, { resourceType: 'image', url: `${sessionUrl}/rstudio/clear.cache.gif` }],
      ['a library the workbench can start without', {}, { url: `${sessionUrl}/js/diff.min.js` }],
      ['a feature the workbench can start without', {}, { url: `${sessionUrl}/mathjax4/tex-mml-chtml.js` }],
      ["another window's request", {}, { webContentsId: 8 }],
      ['a request from a pane showing its own content', {}, { frame: {} as WebFrameMain }],
      ['a request whose frame is gone', {}, { frame: undefined }],
      [
        'a script served by something other than the session',
        {},
        { url: 'http://127.0.0.1:9876/rstudio/rstudio.nocache.js' },
      ],
      ['a request for a window that has been destroyed', { window: { isDestroyed: () => true } }, {}],
    ];

    for (const [what, state, details] of ignored) {
      it(`ignores ${what}`, () => {
        const fake = loadingWindow(state);
        const before = fake.didMainFrameLoadSuccessfully;
        requestFailed(fake, details);
        assert.isTrue(fake.onLoadFinished.notCalled);
        assert.strictEqual(fake.didMainFrameLoadSuccessfully, before);
      });
    }
  });

  // The remaining suites invoke MainWindow methods against bare objects, so
  // they don't need a live window or the ipcMain handlers its constructor
  // registers.
  describe('setSessionProcess', () => {
    function setSessionProcess(sessionProcess?: { pid?: number }): void {
      MainWindow.prototype.setSessionProcess.call({} as MainWindow, sessionProcess as ChildProcess | undefined);
    }

    let watchStub: sinon.SinonStub;
    let stopStub: sinon.SinonStub;

    beforeEach(() => {
      watchStub = sinon.stub(desktop, 'win32WatchSessionDialogs');
      stopStub = sinon.stub(desktop, 'win32StopWatchingSessionDialogs');
    });

    afterEach(() => {
      sinon.restore();
    });

    it('watches the session pid (win32)', () => {
      setSessionProcess({ pid: 1234 });
      if (process.platform === 'win32') {
        assert.isTrue(watchStub.calledOnceWithExactly(1234));
      } else {
        assert.isTrue(watchStub.notCalled);
      }
      assert.isTrue(stopStub.notCalled);
    });

    it('stops watching when the session process is cleared (win32)', () => {
      setSessionProcess(undefined);
      assert.isTrue(watchStub.notCalled);
      if (process.platform === 'win32') {
        assert.isTrue(stopStub.calledOnce);
      } else {
        assert.isTrue(stopStub.notCalled);
      }
    });

    it('never watches a falsy pid (win32)', () => {
      // pid is undefined when spawn fails; a pid of 0 must never reach the
      // native watch, where it would mean "watch all processes"
      setSessionProcess({ pid: undefined });
      setSessionProcess({ pid: 0 });
      assert.isTrue(watchStub.notCalled);
      if (process.platform === 'win32') {
        assert.isTrue(stopStub.calledTwice);
      } else {
        assert.isTrue(stopStub.notCalled);
      }
    });
  });

  describe('closeEvent', () => {
    const configDirectory = tempDirectory('MainWindowTesting').toString();

    let nullLogger: NullLogger;
    let logSpy: sinon.SinonSpy;
    let saveWindowBounds: sinon.SinonStub;

    beforeEach(() => {
      nullLogger = new NullLogger();
      logSpy = sinon.spy(nullLogger, 'logErrorAtLevel');
      setLogger(nullLogger);
      setApplication(new Application()); // closeEvent() asks it for the updater

      // point the options singleton at a temp directory so the real user
      // config is never touched, then stub the write itself
      clearOptionsSingleton();
      saveWindowBounds = sinon.stub(ElectronDesktopOptions(configDirectory), 'saveWindowBounds');
    });

    afterEach(() => {
      sinon.restore();
      setLogger(new NullLogger());
      clearApplicationSingleton();
      clearOptionsSingleton();
      new FilePath(configDirectory).removeIfExistsSync();
    });

    const windowStub = () => ({
      getNormalBounds: sinon.stub().returns({ x: 10, y: 20, width: 800, height: 600 }),
      isMaximized: sinon.stub().returns(false),
    });

    // simulates the close-during-crashed-renderer path from #18391: the
    // window is closing while a session is still attached, and the renderer
    // can no longer run the '!!window.desktopHooks' probe
    function closeEventWithRejectingRenderer(error: Error) {
      const fake = {
        quitConfirmed: false,
        sessionProcess: { exitCode: null },
        window: windowStub(),
        executeJavaScript: sinon.stub().rejects(error),
        quit: sinon.stub(),
      };
      const event = { preventDefault: sinon.stub() } as unknown as Electron.Event;
      MainWindow.prototype.closeEvent.call(fake as unknown as MainWindow, event);
      return fake;
    }

    it('logs the original error when the desktopHooks probe rejects', async () => {
      const boom = new Error('render frame was disposed');
      closeEventWithRejectingRenderer(boom);
      await new Promise(setImmediate);
      assert.isTrue(logSpy.calledWith('error', boom));
    });

    it('quits instead of leaving a headless process when the desktopHooks probe rejects', async () => {
      const fake = closeEventWithRejectingRenderer(new Error('render frame was disposed'));
      await new Promise(setImmediate);
      assert.isTrue(fake.quit.calledOnce);
    });

    // simulates the healthy path: the renderer answers the probe and quitR()
    // resolves as soon as the GWT save prompt is on screen, which is well
    // before the user has answered it (#18818). Nothing here distinguishes a
    // quit the user cancelled from one still waiting on an answer -- the main
    // process is not told either way -- so both are this same state.
    function closeEventWithLiveRenderer() {
      const fake = {
        quitConfirmed: false,
        sessionProcess: { exitCode: null },
        window: windowStub(),
        executeJavaScript: sinon.stub().resolves(true),
        quit: sinon.stub(),
      };
      const close = () => {
        const event = { preventDefault: sinon.stub() };
        MainWindow.prototype.closeEvent.call(fake as unknown as MainWindow, event as unknown as Electron.Event);
        return event;
      };
      return { fake, close };
    }

    it('refuses to close while the quit is deciding whether to install an update', () => {
      const fake = {
        quitConfirmed: true,
        sessionProcess: { exitCode: 0 },
        window: windowStub(),
        executeJavaScript: sinon.stub(),
        quit: sinon.stub(),
      };
      appState().gwtCallback = { updater: { isHandingOff: () => true } } as unknown as GwtCallback;
      const event = { preventDefault: sinon.stub() };
      MainWindow.prototype.closeEvent.call(fake as unknown as MainWindow, event as unknown as Electron.Event);
      assert.isTrue(event.preventDefault.calledOnce);
      assert.isTrue(saveWindowBounds.notCalled);
    });

    it('does not confirm the quit just because quitR() was dispatched', async () => {
      const { fake, close } = closeEventWithLiveRenderer();
      close();
      await new Promise(setImmediate);
      assert.isTrue(fake.executeJavaScript.calledWith('window.desktopHooks.quitR()'));
      assert.isFalse(fake.quitConfirmed);
    });

    it('still intercepts the close after a cancelled quit', async () => {
      const { fake, close } = closeEventWithLiveRenderer();
      close();
      await new Promise(setImmediate);

      // the session is still running, so the next close must run the quit
      // sequence again rather than closing the window. Suppressing the
      // re-run would need a cancellation signal ApplicationQuit does not
      // send; without one, suppression would leave the close button dead.
      const second = close();
      await new Promise(setImmediate);
      assert.isTrue(second.preventDefault.calledOnce);
      assert.strictEqual(fake.executeJavaScript.withArgs('window.desktopHooks.quitR()').callCount, 2);
      assert.isTrue(fake.quit.notCalled);
    });

    it('saves the geometry of the window that is actually closing', () => {
      const fake = {
        quitConfirmed: true,
        sessionProcess: { exitCode: null },
        window: windowStub(),
        executeJavaScript: sinon.stub().resolves(true),
        quit: sinon.stub(),
      };
      const event = { preventDefault: sinon.stub() };
      MainWindow.prototype.closeEvent.call(fake as unknown as MainWindow, event as unknown as Electron.Event);

      assert.isTrue(event.preventDefault.notCalled);
      assert.isTrue(
        saveWindowBounds.calledOnceWithExactly({ x: 10, y: 20, width: 800, height: 600, maximized: false }),
      );
    });

    it('does not save geometry for a close the user may still cancel', async () => {
      // bounds recorded here would go stale the moment the user cancelled and
      // carried on moving or resizing the window (#18818)
      const { close } = closeEventWithLiveRenderer();
      close();
      await new Promise(setImmediate);
      assert.isTrue(saveWindowBounds.notCalled);
    });
  });
});
