/*
 * application-launch.test.ts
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
import fs from 'fs';
import os from 'os';
import path from 'path';
import childProcess, { ChildProcess, SpawnOptions } from 'child_process';
import { app } from 'electron';

import * as Environment from '../../../src/core/environment';
import { getenv, launchEnvironment, setenv } from '../../../src/core/environment';
import { kProjectNone, kRStudioInitialProject, kRStudioInitialWorkingDir } from '../../../src/core/r-user-data';
import { ApplicationLaunch, resolveProjectFile } from '../../../src/main/application-launch';
import { kOzonePlatformFromConfigSwitch } from '../../../src/main/electron-flags';
import { MainWindow } from '../../../src/main/main-window';
import { createSinonStubInstance, restore, saveAndClear } from '../unit-utils';

describe('ApplicationLaunch', () => {
  // where a development build is run from; Electron is started on it
  const kAppDir = '.';

  const tempDirs: string[] = [];
  const launchEnvVars: Record<string, string> = {
    [kRStudioInitialProject]: '',
    [kRStudioInitialWorkingDir]: '',
  };

  beforeEach(() => {
    saveAndClear(launchEnvVars);
  });

  afterEach(() => {
    restore(launchEnvVars);
    sinon.restore();
    while (tempDirs.length) {
      fs.rmSync(tempDirs.pop() as string, { recursive: true, force: true });
    }
  });

  function projectDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rstudio-application-launch-test-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'test.Rproj'), '');
    return dir;
  }

  // the relaunched instance picks up its initial project and working directory
  // from the environment passed to spawn
  function captureLaunchEnv(): { project: string; workingDir: string } {
    const launchEnv = { project: '', workingDir: '' };
    sinon.stub(childProcess, 'spawn').callsFake((...args: unknown[]) => {
      const env = (args[2] as SpawnOptions).env ?? {};
      launchEnv.project = env[kRStudioInitialProject] ?? '';
      launchEnv.workingDir = env[kRStudioInitialWorkingDir] ?? '';
      return { unref: sinon.stub() } as unknown as ChildProcess;
    });
    return launchEnv;
  }

  it('static init returns new instance', () => {
    const appLaunch = ApplicationLaunch.init();
    assert.isObject(appLaunch);
  });

  it('new window matches created window', () => {
    const appLaunch = ApplicationLaunch.init();
    const testWindow = createSinonStubInstance(MainWindow);
    appLaunch.setActivationWindow(testWindow);

    const createdWindow = appLaunch.mainWindow as MainWindow;

    assert.strictEqual(testWindow, createdWindow, 'Test window does not match created window');
  });

  // The switches of a command line as Chromium has them: '-name' is a switch too, a later one
  // replaces an earlier one, and nothing after a '--' is a switch. Names keep their case
  // except on Windows, and Electron looks a name up in lower case either way.
  function chromiumSwitches(args: string[], platform: NodeJS.Platform): Map<string, string> {
    const switches = new Map<string, string>();
    for (const arg of args) {
      if (arg === '--') {
        break;
      }
      if (!arg.startsWith('-')) {
        continue;
      }

      const [, name, value] = /^--?([^=]*)=?(.*)$/.exec(arg) as RegExpExecArray;
      switches.set(platform === 'win32' ? name.toLowerCase() : name, value);
    }
    return switches;
  }

  interface LaunchState {
    isPackaged?: boolean;
    platform?: NodeJS.Platform;
    // switches startup added from electron-flags.conf or RSTUDIO_CHROMIUM_ARGUMENTS
    configured?: Record<string, string>;
  }

  // the arguments launchRStudio starts the new instance with, when this one's command line
  // (after the executable and, in a development build, the app's directory) was `args`
  function launchArgs(args: string[], state: LaunchState = {}): string[] {
    const isPackaged = state.isPackaged ?? true;
    const switches = chromiumSwitches(args, state.platform ?? 'linux');
    for (const [name, value] of Object.entries(state.configured ?? {})) {
      switches.set(name, value);
    }

    const spawnStub = sinon.stub(childProcess, 'spawn').returns({ unref: sinon.stub() } as unknown as ChildProcess);
    sinon.stub(app.commandLine, 'hasSwitch').callsFake((name) => switches.has(name.toLowerCase()));
    sinon.stub(app.commandLine, 'getSwitchValue').callsFake((name) => switches.get(name.toLowerCase()) ?? '');
    sinon.stub(app, 'isPackaged').value(isPackaged);
    sinon.stub(process, 'argv').value([process.execPath, ...(isPackaged ? [] : [kAppDir]), ...args]);

    try {
      ApplicationLaunch.init().launchRStudio({ noProject: true });
      return spawnStub.firstCall.args[1] as string[];
    } finally {
      sinon.restore();
    }
  }

  it('launchRStudio starts the new instance with the switches this one was started with', () => {
    const switches = [
      '--remote-debugging-port=9254',
      '--user-data-dir=/tmp/electron user data',
      '--automation-agent',
      '--no-sandbox',
      '--log-level=DEBUG',
      '--logger-type=file',
    ];

    assert.deepEqual(launchArgs(switches), switches);
  });

  it('launchRStudio keeps the app directory first in a development build', () => {
    assert.deepEqual(launchArgs(['--no-sandbox', '--automation-agent'], { isPackaged: false }), [
      kAppDir,
      '--no-sandbox',
      '--automation-agent',
    ]);
    assert.deepEqual(launchArgs([], { isPackaged: false }), [kAppDir]);
  });

  it('launchRStudio starts the new instance with no arguments when this one had none', () => {
    assert.deepEqual(launchArgs([]), []);
  });

  it('launchRStudio leaves out the project, files and directories this instance was started with', () => {
    const dir = projectDir();
    const args = ['--automation-agent', path.join(dir, 'test.Rproj'), dir, 'script.R', '-old.Rproj', '--no-sandbox'];

    assert.deepEqual(launchArgs(args), ['--automation-agent', '--no-sandbox']);
  });

  it('launchRStudio leaves out everything from a -- on, which Chromium reads as plain arguments', () => {
    const args = ['--automation-agent', '--', '--file-named-like-a-switch.R', '--use-gl=angle'];

    // in effect all the same, from configuration: only its place after the '--' keeps it out
    assert.deepEqual(launchArgs(args, { configured: { 'use-gl': 'angle' } }), ['--automation-agent']);
  });

  it('launchRStudio passes on --no-sandbox and --automation-agent however this instance came by them', () => {
    // spelled as Chromium also accepts, next to a file named alike
    assert.deepEqual(launchArgs(['-no-sandbox', '-automation-agent', '-old.Rproj']), [
      '--no-sandbox',
      '--automation-agent',
    ]);

    // from electron-flags.conf or RSTUDIO_CHROMIUM_ARGUMENTS
    const configured = { 'no-sandbox': '', 'automation-agent': '' };
    assert.deepEqual(launchArgs(['--log-level=DEBUG'], { configured }), [
      '--log-level=DEBUG',
      '--no-sandbox',
      '--automation-agent',
    ]);

    // on the command line already: once is enough
    assert.deepEqual(launchArgs(['--automation-agent', '--no-sandbox'], { configured }), [
      '--automation-agent',
      '--no-sandbox',
    ]);
  });

  it('launchRStudio leaves out a switch that a later one replaced', () => {
    // in a spelling that isn't carried over, so the earlier one would take effect again
    assert.deepEqual(launchArgs(['--ozone-platform=x11', '-ozone-platform=wayland', '--use-gl=angle']), [
      '--use-gl=angle',
    ]);
    assert.deepEqual(launchArgs(['--log-level=DEBUG', '--log-level=INFO']), ['--log-level=INFO']);

    // by startup, from electron-flags.conf or RSTUDIO_CHROMIUM_ARGUMENTS, which the new instance
    // applies itself
    assert.deepEqual(launchArgs(['--use-gl=angle'], { configured: { 'use-gl': 'desktop' } }), []);
  });

  it('launchRStudio reads the case of switch names as Chromium does on each platform', () => {
    const args = ['--log-level=DEBUG', '--LOG-LEVEL=INFO'];

    // two switches, of which Chromium and RStudio know the first
    assert.deepEqual(launchArgs(args, { platform: 'linux' }), ['--log-level=DEBUG']);

    // one switch, given twice
    assert.deepEqual(launchArgs(args, { platform: 'win32' }), ['--LOG-LEVEL=INFO']);
  });

  it('launchRStudio leaves out the switches that are for one launch only', () => {
    const args = [
      '--run-diagnostics',
      '--session-delay',
      '--session-exit',
      '--after-failed-update',
      '--log-level=DEBUG',
    ];

    assert.deepEqual(launchArgs(args), ['--log-level=DEBUG']);
    assert.deepEqual(launchArgs(['--session-delay=5', '--Session-Exit'], { platform: 'win32' }), []);
  });

  it('launchRStudio keeps a switch whose name only starts like a one-launch switch', () => {
    const args = ['--session-delay-extra', '--run-diagnostics-dir=/tmp'];

    assert.deepEqual(launchArgs(args), args);
  });

  it('launchRStudio leaves out an Ozone platform that startup took from the configuration', () => {
    // as planOzoneRelaunch() relaunches; the new instance reads the configuration itself
    const args = ['--ozone-platform=wayland', `--${kOzonePlatformFromConfigSwitch}`, '--use-gl=angle'];

    assert.deepEqual(launchArgs(args), ['--use-gl=angle']);
  });

  it('launchRStudio keeps an Ozone platform given on the command line', () => {
    const args = ['--ozone-platform=x11', '--use-gl=angle'];

    assert.deepEqual(launchArgs(args), args);
  });

  it('launchRStudio leaves out a request to log to the terminal, which the new instance is not attached to', () => {
    assert.deepEqual(launchArgs(['--logger-type=stderr', '--log-level=DEBUG']), ['--log-level=DEBUG']);
    assert.deepEqual(launchArgs(['--LOGGER-TYPE=stderr'], { platform: 'win32' }), []);

    // no earlier or differently spelled one takes over from it
    assert.deepEqual(launchArgs(['--logger-type=syslog', '--logger-type=stderr']), []);
    assert.deepEqual(launchArgs(['--logger-type=syslog', '-logger-type=stderr']), []);
    assert.deepEqual(launchArgs(['--logger-type=stderr', '--LOGGER-TYPE=file'], { platform: 'linux' }), []);

    // and one that replaced it is kept
    assert.deepEqual(launchArgs(['--logger-type=stderr', '--logger-type=syslog']), ['--logger-type=syslog']);
    assert.deepEqual(launchArgs(['--logger-type=stderr', '--LOGGER-TYPE=file'], { platform: 'win32' }), [
      '--LOGGER-TYPE=file',
    ]);
  });

  it('launchRStudio leaves the same request out of the new instance environment', () => {
    const spawnStub = sinon.stub(childProcess, 'spawn').returns({ unref: sinon.stub() } as unknown as ChildProcess);
    const launched = launchEnvironment();
    const launchEnvironmentStub = sinon.stub(Environment, 'launchEnvironment');

    const launchedLoggerType = (loggerType: string): string | undefined => {
      launchEnvironmentStub.returns({ ...launched, RS_LOGGER_TYPE: loggerType });
      ApplicationLaunch.init().launchRStudio({ noProject: true });
      return (spawnStub.lastCall.args[2] as SpawnOptions).env?.RS_LOGGER_TYPE;
    };

    assert.isUndefined(launchedLoggerType('stderr'));
    assert.equal(launchedLoggerType('syslog'), 'syslog');
    assert.equal(launchedLoggerType('file'), 'file');
  });

  it('launchRStudio opens the project found in the working directory', () => {
    const launchEnv = captureLaunchEnv();
    const dir = projectDir();

    ApplicationLaunch.init().launchRStudio({ workingDirectory: dir });

    assert.equal(launchEnv.project, path.join(dir, 'test.Rproj'));
    assert.equal(launchEnv.workingDir, dir);
  });

  it('launchRStudio opens the given project file in its directory', () => {
    const launchEnv = captureLaunchEnv();
    const dir = projectDir();
    const projectFile = path.join(dir, 'test.Rproj');

    ApplicationLaunch.init().launchRStudio({ projectFilePath: projectFile });

    assert.equal(launchEnv.project, projectFile);
    assert.equal(launchEnv.workingDir, dir);
  });

  it('launchRStudio asks for no project, and no working directory, when noProject is requested', () => {
    const launchEnv = captureLaunchEnv();

    ApplicationLaunch.init().launchRStudio({ noProject: true });

    // the session needs an explicit "none" so it doesn't restore the last project, and no
    // working directory of ours so it uses the user's default working directory
    assert.equal(launchEnv.project, kProjectNone);
    assert.isEmpty(launchEnv.workingDir);
  });

  it('launchRStudio ignores an inherited project and working directory when noProject is requested', () => {
    const launchEnv = captureLaunchEnv();
    const dir = projectDir();

    // set when this instance was itself started by opening a project
    setenv(kRStudioInitialProject, path.join(dir, 'test.Rproj'));
    setenv(kRStudioInitialWorkingDir, dir);

    ApplicationLaunch.init().launchRStudio({ noProject: true });

    assert.equal(launchEnv.project, kProjectNone);
    assert.isEmpty(launchEnv.workingDir);

    // and our own environment is left alone
    assert.equal(getenv(kRStudioInitialProject), path.join(dir, 'test.Rproj'));
    assert.equal(getenv(kRStudioInitialWorkingDir), dir);
  });

  it('launchRStudio passes on the environment this instance was launched with, not the one prepared for its R', () => {
    const spawnStub = sinon.stub(childProcess, 'spawn').returns({ unref: sinon.stub() } as unknown as ChildProcess);
    const libraryPath = process.platform === 'darwin' ? 'DYLD_FALLBACK_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
    const saved = { RSTUDIO_WHICH_R: '', R_HOME: '', [libraryPath]: '' };
    saveAndClear(saved);

    // as startup prepares them for the R this instance runs (Windows exports
    // the R it picked as RSTUDIO_WHICH_R)
    const rHome = path.join(os.tmpdir(), 'running-r');
    setenv('RSTUDIO_WHICH_R', path.join(rHome, 'bin', 'R.exe'));
    setenv('R_HOME', rHome);
    setenv(libraryPath, path.join(rHome, 'lib'));
    try {
      ApplicationLaunch.init().launchRStudio({ noProject: true });
    } finally {
      restore(saved);
    }

    const env = (spawnStub.firstCall.args[2] as SpawnOptions).env ?? {};
    const launched = launchEnvironment();
    for (const name of ['RSTUDIO_WHICH_R', 'R_HOME', libraryPath]) {
      assert.equal(env[name], launched[name], name);
    }
  });

  it('Resolve Empty Project File Path', () => {
    const projectFilePath = resolveProjectFile('./../');
    assert.isEmpty(projectFilePath);
  });

  it('Resolve Project File Path', () => {
    const filename = 'test.rproj';
    fs.writeFileSync('./' + filename, '');

    const rprojExtension = 'rproj';
    const projectFilePath = resolveProjectFile('./');
    const extensionRegexp = new RegExp(/(?:\.([^.]+))?$/);

    const hasExtension = extensionRegexp.test(projectFilePath);
    assert.isTrue(hasExtension, 'File does not have extension');
    assert.equal(projectFilePath, filename, 'Filename does not match with test file');

    try {
      const isRprojExtensionValid =
        (extensionRegexp.exec(projectFilePath) as string[])[1].toLowerCase() === rprojExtension;

      assert.isTrue(isRprojExtensionValid, 'File extension is not .rproj');

      fs.unlinkSync('./' + filename);
    } catch (_err: unknown) {
      assert.isTrue(false, 'Error happened when trying to assert rproj extension');
    }
  });
});
