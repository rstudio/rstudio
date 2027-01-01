/*
 * application-launch.ts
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

import path from 'path';
import { spawn } from 'child_process';
import { Dir, existsSync, opendirSync } from 'fs';
import { logger } from '../core/logger';
import { kProjectNone, kRStudioInitialProject, kRStudioInitialWorkingDir } from '../core/r-user-data';
import { MainWindow } from './main-window';
import { options as logOptions, relaunchSwitches } from './args-manager';
import { switchName } from './electron-flags';
import { launchEnvironment } from '../core/environment';
import { app } from 'electron';

// every launch states exactly one intent: open this project file, start in this directory
// (opening the project found there, if any), or start with no project in the user's default
// working directory
export type LaunchRStudioOptions = { projectFilePath: string } | { workingDirectory: string } | { noProject: true };

export function resolveProjectFile(projectDir: string): string {
  // check that the project directory exists
  if (!existsSync(projectDir)) {
    return '';
  }

  // look through the directory for a .Rproj file. Not with readdirSync: the directory can be
  // one named on the command line (see handleAppReadyCommands), which Snyk's code scan then
  // reports as a path traversal
  let dir: Dir | undefined;
  try {
    dir = opendirSync(projectDir);
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.rproj' && !entry.isDirectory()) {
        return path.join(projectDir, entry.name);
      }
    }
  } catch (error: unknown) {
    // A folder may be accessible as a working directory even if we can't list it.
    logger().logError(error);
  } finally {
    dir?.closeSync();
  }

  // nothing found
  return '';
}

export class ApplicationLaunch {
  mainWindow?: MainWindow;
  static init(): ApplicationLaunch {
    return new ApplicationLaunch();
  }

  setActivationWindow(window: MainWindow): void {
    this.mainWindow = window;
  }

  activateWindow(): void {
    // TODO - reimplement (if needed at all)
  }

  launchRStudio(options: LaunchRStudioOptions): void {
    // in devmode, we need to pass the directory path when launching the application;
    // for package builds, we have no such requirement
    const firstArg = app.isPackaged ? 1 : 2;
    const appArgs = process.argv.slice(1, firstArg);

    const switches = relaunchSwitches(process.argv.slice(firstArg));

    // the new instance can't do without these two, so they are passed on however this
    // instance came by them (e.g. spelled '-no-sandbox', which Chromium reads as a switch but
    // isn't carried over): without --no-sandbox it aborts at startup where Chromium's sandbox
    // can't start (e.g. a dev build on Linux with unprivileged user namespaces restricted),
    // and without --automation-agent it steals focus during automation runs
    for (const name of ['no-sandbox', 'automation-agent']) {
      if (app.commandLine.hasSwitch(name) && !switches.some((arg) => switchName(arg) === name)) {
        switches.push(`--${name}`);
      }
    }

    const argv = [...appArgs, ...switches];

    // the new instance starts from the environment this one was launched with, not the one
    // startup prepared for this instance's R: it would take this R's library path as the
    // user's own, and the R Windows startup exports as RSTUDIO_WHICH_R as the user's choice
    // (which supersedes the R chosen in RStudio, see rChoiceApplies). This instance may also
    // have been started by opening a project or a file, which leaves these variables set
    const env = launchEnvironment();
    delete env[kRStudioInitialProject];
    delete env[kRStudioInitialWorkingDir];

    // the same request as --logger-type=stderr, which relaunchSwitches() leaves out, and
    // the variable would be read ahead of any switch
    if (env[logOptions.loggerType.env] === 'stderr') {
      delete env[logOptions.loggerType.env];
    }

    if ('noProject' in options) {
      // ask for no project explicitly, so the session doesn't restore the last one; with no
      // working directory of our own the session uses the user's default working directory
      env[kRStudioInitialProject] = kProjectNone;
    } else if ('projectFilePath' in options) {
      env[kRStudioInitialWorkingDir] = path.dirname(options.projectFilePath);
      if (existsSync(options.projectFilePath)) {
        env[kRStudioInitialProject] = options.projectFilePath;
      }
    } else {
      env[kRStudioInitialWorkingDir] = options.workingDirectory;
      const projectFile = resolveProjectFile(options.workingDirectory);
      if (projectFile) {
        env[kRStudioInitialProject] = projectFile;
      }
    }

    // run it
    const childProcess = spawn(process.execPath, argv, {
      detached: true,
      stdio: 'ignore', // don't reuse the stdio from parent
      env,
    });
    childProcess.unref();
  }
}
