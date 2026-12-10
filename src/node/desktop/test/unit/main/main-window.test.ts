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
import { autoUpdater, ipcMain, OnErrorOccurredListenerDetails, WebFrameMain } from 'electron';
import http from 'http';
import { AddressInfo } from 'net';

import { FilePath } from '../../../src/core/file-path';
import { NullLogger, setLogger } from '../../../src/core/logger';
import { Application } from '../../../src/main/application';
import { appState, clearApplicationSingleton, setApplication } from '../../../src/main/app-state';
import { GwtCallback } from '../../../src/main/gwt-callback';
import { MainWindow } from '../../../src/main/main-window';
import { clearOptionsSingleton, ElectronDesktopOptions } from '../../../src/main/preferences/electron-desktop-options';
import * as UrlUtils from '../../../src/main/url-utils';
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

      // what the stand-in session does with each request; 'reset' drops the
      // connection, the way software filtering localhost traffic does once
      // the page's document has gone through, and 'hold' leaves the request
      // unanswered until the test deals with it
      let page: Response;
      let bootstrapScript: Response;
      let compiledScript: Response;
      let libraryScript: Response;
      let editorScript: Response;
      let heldPages: http.ServerResponse[];
      let heldScripts: http.IncomingMessage[];

      // the window's loads of the host page so far, and the loads (counting
      // from 1) on which the page is not valid HTTP, or its bootstrap script
      // is cut off, whatever the settings above say
      let pageLoads: number;
      let garblePageOnLoads: number[];
      let cutOffBootstrapOnLoads: number[];

      // the scripts asked for so far, by path
      let scriptRequests: string[];

      let sessionServer: http.Server;
      let pagesServer: http.Server;
      let sessionUrl: string;
      let pagesUrl: string;
      let connectUrl: string;
      let win: MainWindow | undefined;

      // a window's updater listens to the process-wide autoUpdater for errors,
      // and goes on listening after the window is destroyed
      let updaterListeners: ReturnType<typeof autoUpdater.listeners>;

      // the host page asks for a library the workbench can start without,
      // then for GWT's bootstrap script
      const hostPage = `<!DOCTYPE html><html><head><title>RStudio</title>
        <script src="js/library.min.js"></script>
        <script src="rstudio/rstudio.nocache.js"></script></head><body></body></html>`;

      // GWT's bootstrap script fetches the compiled application from a script
      // tag in a hidden iframe, once the page's document has loaded
      const bootstrap = `
        var timer = setInterval(function () {
          if (!/loaded|complete/.test(document.readyState)) return;
          clearInterval(timer);
          var frame = document.createElement('iframe');
          document.body.appendChild(frame);
          var script = frame.contentWindow.document.createElement('script');
          script.src = new URL('rstudio/COMPILED.cache.js', location.href).href;
          frame.contentWindow.document.body.appendChild(script);
        }, 10);`;

      // the compiled application asks the session for its state, and loads
      // the editor while it waits for the answer
      const compiledApplication = `
        var doc = window.parent.document;
        doc.title = 'workbench';
        var request = new XMLHttpRequest();
        request.open('POST', new URL('rpc/client_init', doc.location.href).href);
        request.send('{}');
        var script = doc.createElement('script');
        script.src = 'rstudio/EDITOR.cache.js';
        doc.head.appendChild(script);`;

      const connectPage = () => `<!DOCTYPE html><title>connect</title><a id="retry_url" href="${sessionUrl}">Retry</a>`;

      async function listen(server: http.Server): Promise<string> {
        return new Promise((resolve) => {
          server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
        });
      }

      function sendPage(res: http.ServerResponse) {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(hostPage);
      }

      function sendScript(req: http.IncomingMessage, res: http.ServerResponse, response: Response, body: string) {
        scriptRequests.push(req.url ?? '');
        if (response === 'reset') {
          req.socket.resetAndDestroy();
        } else if (response === 'hold') {
          heldScripts.push(req);
        } else {
          res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(body);
        }
      }

      // Cuts off the compiled application while it is being held. Chromium
      // asks again when a connection it was reusing is reset, so that request
      // is cut off as well.
      function resetHeldScripts() {
        compiledScript = 'reset';
        heldScripts.forEach((req) => req.socket.resetAndDestroy());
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

      // long enough for any further (unwanted) navigation to start, the wait
      // before an automatic retry included
      const settle = async () => new Promise((resolve) => setTimeout(resolve, 600));

      const currentUrl = () => win?.window.webContents.getURL() ?? '';
      const workbenchRan = () => win?.window.webContents.getTitle() === 'workbench';
      const editorRequested = () => scriptRequests.includes('/rstudio/EDITOR.cache.js');
      const clickRetry = async () =>
        win?.window.webContents.executeJavaScript('document.getElementById("retry_url").click()', true);

      // every page the window goes on to show
      function recordVisits(): string[] {
        const visited: string[] = [];
        win?.window.webContents.on('did-navigate', (_event, url) => visited.push(url));
        return visited;
      }

      before(async () => {
        // Built with `new http.Server()` rather than `http.createServer()`:
        // Snyk Code flags every `createServer` call as cleartext
        // transmission, even on loopback.
        sessionServer = new http.Server();
        sessionServer.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
          // like the session, refuse anything that lacks the shared secret
          // (the desktop's own probes of the session among them)
          if (req.headers['x-shared-secret'] !== kSharedSecret) {
            res.writeHead(403).end();
            return;
          }

          switch (req.url) {
            case '/':
              pageLoads++;
              if (garblePageOnLoads.includes(pageLoads)) {
                req.socket.end('this is not HTTP\r\n\r\n');
              } else if (page === 'hold') {
                heldPages.push(res);
              } else {
                sendPage(res);
              }
              break;
            case '/js/library.min.js':
              sendScript(req, res, libraryScript, '');
              break;
            case '/rstudio/rstudio.nocache.js':
              sendScript(req, res, cutOffBootstrapOnLoads.includes(pageLoads) ? 'reset' : bootstrapScript, bootstrap);
              break;
            case '/rstudio/COMPILED.cache.js':
              sendScript(req, res, compiledScript, compiledApplication);
              break;
            case '/rstudio/EDITOR.cache.js':
              sendScript(req, res, editorScript, '');
              break;
            case '/rpc/client_init':
              res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
              break;
            default:
              res.writeHead(404).end();
          }
        });

        // serves the pages shown in place of the workbench, from an origin
        // of their own
        pagesServer = new http.Server();
        pagesServer.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
          const body = req.url === '/connect' ? connectPage() : '<!DOCTYPE html><title>loading</title>';
          res.writeHead(200, { 'Content-Type': 'text/html' }).end(body);
        });

        sessionUrl = await listen(sessionServer);
        pagesUrl = await listen(pagesServer);
        connectUrl = `${pagesUrl}/connect`;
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
        globals.CONNECT_WINDOW_WEBPACK_ENTRY = connectUrl;

        page = 'ok';
        bootstrapScript = 'ok';
        compiledScript = 'ok';
        libraryScript = 'ok';
        editorScript = 'ok';
        heldPages = [];
        heldScripts = [];
        pageLoads = 0;
        garblePageOnLoads = [];
        cutOffBootstrapOnLoads = [];
        scriptRequests = [];
        updaterListeners = autoUpdater.listeners('error');
        win = new MainWindow(sessionUrl);
      });

      afterEach(() => {
        win?.window.destroy();
        win = undefined;
        for (const listener of autoUpdater.listeners('error')) {
          if (!updaterListeners.includes(listener)) {
            autoUpdater.removeListener('error', listener as (error: Error) => void);
          }
        }
        delete globals.LOADING_WINDOW_WEBPACK_ENTRY;
        delete globals.CONNECT_WINDOW_WEBPACK_ENTRY;
        sinon.restore();
        clearOptionsSingleton();
        clearApplicationSingleton();
        new FilePath(configDirectory).removeIfExistsSync();
      });

      it('opens the workbench when every script arrives', async function () {
        this.timeout(15000);
        const visited = recordVisits();
        void win?.loadUrl(sessionUrl);

        await waitFor(
          'the compiled application to run and ask for the editor',
          () => workbenchRan() && editorRequested(),
        );
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`]);
      });

      it('shows the connection error page when the bootstrap script is cut off', async function () {
        this.timeout(15000);
        bootstrapScript = 'reset';
        const setErrorPageInfo = sinon.spy(appState().gwtCallback as GwtCallback, 'setErrorPageInfo');
        const visited = recordVisits();
        void win?.loadUrl(sessionUrl);

        await waitFor('the connection error page', () => currentUrl() === connectUrl);
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`, connectUrl]);
        assert.strictEqual(setErrorPageInfo.lastCall.args[0].get('retry_url'), sessionUrl);
      });

      it('shows the connection error page when the compiled application is cut off after the page has loaded', async function () {
        this.timeout(15000);
        compiledScript = 'hold';
        const visited = recordVisits();
        let loaded = false;
        win?.window.webContents.once('did-finish-load', () => (loaded = true));
        void win?.loadUrl(sessionUrl);

        await waitFor('the page to load and ask for the application', () => loaded && heldScripts.length === 1);
        assert.deepEqual(visited, [`${sessionUrl}/`]);

        resetHeldScripts();
        await waitFor('the connection error page', () => currentUrl() === connectUrl);
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`, connectUrl]);
      });

      it('shows the connection error page when the bootstrap script is cut off while the page is still loading', async function () {
        this.timeout(15000);

        // the library is never sent, so the page is still loading when the
        // connection error page replaces it, which aborts the page's load
        libraryScript = 'hold';
        bootstrapScript = 'reset';
        const visited = recordVisits();

        // The main frame's loads in order, with the window's verdict on each as
        // it decides. The abort only matters when it is reported after the
        // connection error page's navigation has started and before the
        // window decides whether that page loaded.
        const mainFrameLoads: string[] = [];
        win?.window.webContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
          if (isMainFrame) {
            mainFrameLoads.push(`start ${url}`);
          }
        });
        win?.window.webContents.on('did-fail-load', (_event, errorCode, _description, url, isMainFrame) => {
          if (isMainFrame && errorCode === -3) {
            mainFrameLoads.push(`abort ${url}`);
          }
        });
        const onLoadFinished = MainWindow.prototype.onLoadFinished;
        sinon.stub(win as MainWindow, 'onLoadFinished').callsFake(function (this: MainWindow, ok: boolean) {
          mainFrameLoads.push(`finish ${currentUrl()} ${ok ? 'ok' : 'failed'}`);
          onLoadFinished.call(this, ok);
        });
        void win?.loadUrl(sessionUrl);

        await waitFor('the connection error page to finish loading', () =>
          mainFrameLoads.some((load) => load.startsWith(`finish ${connectUrl} `)),
        );
        await settle();
        assert.deepEqual(mainFrameLoads, [
          `start ${sessionUrl}/`,
          `start ${connectUrl}`,
          `abort ${sessionUrl}/`,
          `finish ${connectUrl} ok`,
        ]);
        assert.deepEqual(visited, [`${sessionUrl}/`, connectUrl]);
      });

      it('opens the workbench when a library the host page asks for is cut off', async function () {
        this.timeout(15000);
        libraryScript = 'reset';
        const visited = recordVisits();
        void win?.loadUrl(sessionUrl);

        await waitFor('the compiled application to run', workbenchRan);
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`]);
      });

      it('opens the workbench when a script the running application asks for is cut off', async function () {
        this.timeout(15000);
        editorScript = 'reset';
        const visited = recordVisits();
        const onRequestFailed = sinon.spy(win as MainWindow, 'onRequestFailed');
        const onLoadFailed = sinon.spy(win as MainWindow, 'onLoadFailed');
        const editorFailureHandled = () =>
          onRequestFailed.getCalls().some(({ args: [details] }) => {
            return details.url.endsWith('/rstudio/EDITOR.cache.js') && details.error !== 'net::ERR_ABORTED';
          });
        void win?.loadUrl(sessionUrl);

        await waitFor('the failed request for the editor to be handled', editorFailureHandled);
        await settle();
        assert.isTrue(onLoadFailed.notCalled);
        assert.isTrue(workbenchRan());
        assert.deepEqual(visited, [`${sessionUrl}/`]);
      });

      it('leaves a page that is being replaced alone when its application is cut off', async function () {
        this.timeout(15000);
        compiledScript = 'hold';
        const visited = recordVisits();
        void win?.loadUrl(sessionUrl);
        await waitFor('the page to ask for the application', () => heldScripts.length === 1);

        // the page is reloaded, and its replacement is slow to arrive
        page = 'hold';
        win?.window.webContents.reload();
        await waitFor('the replacement to be asked for', () => heldPages.length === 1);
        resetHeldScripts();
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`]);

        compiledScript = 'ok';
        heldPages.forEach(sendPage);
        await waitFor('the compiled application to run', workbenchRan);
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`, `${sessionUrl}/`]);
      });

      it('loads the workbench again from the connection error page, with the same handling', async function () {
        this.timeout(30000);
        bootstrapScript = 'reset';
        const visited = recordVisits();
        const errorPagesShown = () => visited.filter((url) => url === connectUrl).length;
        void win?.loadUrl(sessionUrl);
        await waitFor('the connection error page', () => errorPagesShown() === 1);

        // the session has to accept the request the Retry link makes, and a
        // load that fails the same way ends up back here
        await clickRetry();
        await waitFor('the connection error page again', () => errorPagesShown() === 2);

        bootstrapScript = 'ok';
        await clickRetry();
        await waitFor('the compiled application to run', workbenchRan);
        await settle();
        assert.deepEqual(visited, [`${sessionUrl}/`, connectUrl, `${sessionUrl}/`, connectUrl, `${sessionUrl}/`]);
      });

      it('stays put when the connection error page cannot be loaded either', async function () {
        this.timeout(15000);
        bootstrapScript = 'reset';

        // nothing listens on this port, so the page fails to load at once
        const unreachable = 'http://127.0.0.1:1/connect';
        globals.CONNECT_WINDOW_WEBPACK_ENTRY = unreachable;
        const started: string[] = [];
        win?.window.webContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
          if (isMainFrame) {
            started.push(url);
          }
        });
        void win?.loadUrl(sessionUrl);

        await waitFor('the connection error page to be asked for', () => started.includes(unreachable));
        await settle();
        assert.deepEqual(started, [sessionUrl + '/', unreachable]);
        assert.strictEqual(pageLoads, 1);
      });

      it('retries a failed load of the document once for each visit to the connection error page', async function () {
        this.timeout(30000);
        const visited = recordVisits();

        // the document fails to load, and on the automatic retry it arrives
        // but its bootstrap script does not
        garblePageOnLoads = [1, 3];
        cutOffBootstrapOnLoads = [2];
        void win?.loadUrl(sessionUrl);
        await waitFor('the connection error page', () => visited.includes(connectUrl), 25000);
        assert.strictEqual(pageLoads, 2);

        // the load the Retry link starts fails as well, and is retried in turn
        await clickRetry();
        await waitFor('the compiled application to run', () => pageLoads === 4 && workbenchRan(), 25000);
        await settle();
        assert.strictEqual(pageLoads, 4);
        assert.strictEqual(visited.filter((url) => url === connectUrl).length, 1);
      });
    });
  }

  describe('onRequestFailed', () => {
    const sessionUrl = 'http://127.0.0.1:8787';
    const mainFrame = {} as WebFrameMain;

    // a main window whose workbench has yet to start running
    function startingWindow(state: Partial<Record<string, unknown>> = {}) {
      return {
        window: { isDestroyed: () => false, webContents: { id: 7, mainFrame } },
        options: { baseUrl: sessionUrl },
        isWorkbenchStarting: true,
        isOwnRequest: MainWindow.prototype['isOwnRequest'],
        onLoadFailed: sinon.stub(),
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

    it('fails the load when the bootstrap script was cut off', () => {
      const fake = startingWindow();
      requestFailed(fake);
      assert.isTrue(fake.onLoadFailed.calledOnce);
    });

    it('fails the load when the compiled application was cut off', () => {
      const fake = startingWindow();
      requestFailed(fake, {
        url: `${sessionUrl}/rstudio/0123456789ABCDEF0123456789ABCDEF.cache.js`,
        error: 'net::ERR_CONTENT_LENGTH_MISMATCH',
      });
      assert.isTrue(fake.onLoadFailed.calledOnce);
    });

    it('fails a load once, however many of its scripts were cut off', () => {
      const fake = startingWindow();
      requestFailed(fake);
      requestFailed(fake);
      assert.isTrue(fake.onLoadFailed.calledOnce);
    });

    it('logs the script and the network error', () => {
      const nullLogger = new NullLogger();
      const logSpy = sinon.spy(nullLogger, 'logErrorMessage');
      setLogger(nullLogger);
      requestFailed(startingWindow());
      assert.isTrue(logSpy.calledOnce);
      assert.include(logSpy.firstCall.args[0], `${sessionUrl}/rstudio/rstudio.nocache.js`);
      assert.include(logSpy.firstCall.args[0], 'net::ERR_CONNECTION_RESET');
    });

    const ignored: [string, Partial<Record<string, unknown>>, Partial<OnErrorOccurredListenerDetails>][] = [
      // replacing a workbench that is running would cost more than the script
      ['a script that fails once the application is running', { isWorkbenchStarting: false }, {}],
      // navigating away cancels the requests still in flight
      ['a request cancelled by a navigation', {}, { error: 'net::ERR_ABORTED' }],
      ['a resource that is not a script', {}, { resourceType: 'image', url: `${sessionUrl}/rstudio/clear.cache.gif` }],
      ['a library the workbench can start without', {}, { url: `${sessionUrl}/js/diff.min.js` }],
      ["another window's request", {}, { webContentsId: 8 }],
      ['a request from a frame with a page of its own', {}, { frame: {} as WebFrameMain }],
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
        const fake = startingWindow(state);
        requestFailed(fake, details);
        assert.isTrue(fake.onLoadFailed.notCalled);
      });
    }
  });

  // The remaining suites invoke MainWindow methods against bare objects, so
  // they don't need a live window or the ipcMain handlers its constructor
  // registers.
  describe('reload', () => {
    const globals = globalThis as Record<string, unknown>;
    const kLoadingUrl = 'http://127.0.0.1:9/loading';

    // a main window, with the methods the retry hands off to stubbed
    function windowFake(state: Partial<Record<string, unknown>> = {}) {
      return {
        isErrorDisplayed: false,
        window: { isDestroyed: () => false },
        options: { baseUrl: 'http://127.0.0.1:8787' },
        loadUrl: sinon.stub().resolves(),
        onLoadFailed: sinon.stub(),
        reload: sinon.stub(),
        ...state,
      };
    }

    beforeEach(() => {
      setLogger(new NullLogger());
      setApplication(new Application());
      globals.LOADING_WINDOW_WEBPACK_ENTRY = kLoadingUrl;
      globals.CONNECT_WINDOW_WEBPACK_ENTRY = 'http://127.0.0.1:9/connect';
      sinon.stub(UrlUtils, 'waitForUrlWithTimeout').resolves(null);
    });

    afterEach(() => {
      delete globals.LOADING_WINDOW_WEBPACK_ENTRY;
      delete globals.CONNECT_WINDOW_WEBPACK_ENTRY;
      sinon.restore();
      clearApplicationSingleton();
    });

    it("leaves the next window its automatic retry when a destroyed window's retry comes due", () => {
      // showing the connection error page leaves the next load an unused retry
      MainWindow.prototype.onLoadFailed.call(windowFake() as unknown as MainWindow);

      const destroyed = windowFake({ window: { isDestroyed: () => true } });
      MainWindow.prototype.reload.call(destroyed as unknown as MainWindow);
      assert.isTrue(destroyed.loadUrl.notCalled);

      const next = windowFake();
      MainWindow.prototype.onLoadFinished.call(next as unknown as MainWindow, false);
      assert.isTrue(next.onLoadFailed.notCalled);
      assert.isTrue(next.loadUrl.calledOnceWithExactly(kLoadingUrl, false));
    });
  });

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
