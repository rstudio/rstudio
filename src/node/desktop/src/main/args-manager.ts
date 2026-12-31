/*
 * args-manager.ts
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

import { app } from 'electron';
import path from 'path';
import { getenv, setenv } from '../core/environment';
import { FilePath } from '../core/file-path';
import { enableDiagnosticsOutput, logger, setLogger } from '../core/logger';
import { kProjectNone, kRStudioInitialProject, kRStudioInitialWorkingDir } from '../core/r-user-data';
import { buildInfo } from './build-info';
import { installationKey, takeRelaunchProject } from './relaunch-project';
import { WinstonLogger } from '../core/winston-logger';
import { Application } from './application';
import { appState } from './app-state';
import LogOptions from './log-options';
import { exitSuccess, ProgramStatus, run } from './program-status';
import { getComponentVersions } from './utils';
import { resolveProjectFile } from './application-launch';
import { existsSync } from 'fs';
import { safeError } from '../core/err';
import { kOzonePlatformFromConfigSwitch, kOzonePlatformSwitch, switchName } from './electron-flags';

// RStudio command-line switches
export const kRunDiagnosticsOption = '--run-diagnostics';
/** passed by the Windows installer when it brings the previous build back after a failed in-app update */
export const kAfterFailedUpdateOption = '--after-failed-update';
export const kVersion = '--version';
export const kVersionJson = '--version-json';
export const kLogLevel = 'log-level';
export const kLoggerType = 'logger-type';
export const kLogMessageFormat = 'log-message-format';
export const kLogDir = 'log-dir';
export const kNoArg = '';
export const kDelaySession = 'session-delay';
export const kSessionExit = 'session-exit';
export const kHelp = '--help';

export interface Option {
  arg: string;
  env: string;
}

export interface OptionList {
  logLevel: Option;
  loggerType: Option;
  logMessageFormat: Option;
  logDir: Option;
  logConfFile: Option;
}

// this maps the option key to the environment variable
// use kNoArg if it is not configurable from the conf file
export const options: OptionList = {
  logLevel: { arg: kLogLevel, env: 'RS_LOG_LEVEL' },
  loggerType: { arg: kLoggerType, env: 'RS_LOGGER_TYPE' },
  logMessageFormat: { arg: kLogMessageFormat, env: 'RS_LOG_MESSAGE_FORMAT' },
  logDir: { arg: kLogDir, env: 'RS_LOG_DIR' },
  logConfFile: { arg: kNoArg, env: 'RS_LOG_CONF_FILE' },
};

// Switches that are for the launch they were given to: an instance started from this one
// (see relaunchSwitches) would otherwise run diagnostics again, stage the same startup
// screen, or take an update's reopen-project marker that isn't meant for it.
const kOneLaunchSwitches = [kRunDiagnosticsOption, kAfterFailedUpdateOption, kDelaySession, kSessionExit].map(
  switchName,
);

/**
 * Whether Chromium has this '--name[=value]' argument in effect as given. It doesn't when a
 * later argument set the switch again, perhaps in a spelling that isn't carried over ('-name',
 * or another case on Windows), or when startup replaced its value from electron-flags.conf
 * or RSTUDIO_CHROMIUM_ARGUMENTS. Nor does a name that isn't lower case, except on Windows:
 * elsewhere Chromium matches names by case, and those of its switches are lower case.
 */
function isInEffect(arg: string): boolean {
  const name = switchName(arg);
  const equalsIndex = arg.indexOf('=');
  const value = equalsIndex === -1 ? '' : arg.substring(equalsIndex + 1);

  // Electron looks the name up in lower case
  return app.commandLine.hasSwitch(name) && app.commandLine.getSwitchValue(name) === value;
}

/**
 * The switches to start another instance of RStudio with (a restart, or a new window), so
 * that what was set up on this instance's command line, such as a user data directory or a
 * log level, holds for that one too. `args` is this instance's command line after the
 * executable and, in a development build, the app's directory.
 *
 * Arguments that aren't switches are left out: they name what this instance was to open,
 * and the new one is told what to open through its environment.
 */
export function relaunchSwitches(args: readonly string[]): string[] {
  // Chromium reads anything after a '--' as a plain argument, not a switch
  const terminatorIndex = args.indexOf('--');
  const beforeTerminator = terminatorIndex === -1 ? args : args.slice(0, terminatorIndex);

  // the same test as setUnswitchedArgs(), so that nothing the new instance would take as a
  // file or project to open is passed on (Chromium also reads '-name' as a switch)
  const switches = beforeTerminator.filter((arg) => arg.startsWith('--') && isInEffect(arg));

  // in lower case, as the ones in effect are known to Chromium
  const names = switches.map((arg) => switchName(arg).toLowerCase());

  const ozoneFromConfig = names.includes(kOzonePlatformFromConfigSwitch);

  return switches.filter((arg, index) => {
    const name = names[index];
    if (kOneLaunchSwitches.includes(name)) {
      return false;
    }

    // the new instance reads the configuration itself, and relaunches for what it asks now
    if (ozoneFromConfig && (name === kOzonePlatformFromConfigSwitch || name === kOzonePlatformSwitch)) {
      return false;
    }

    // the new instance is started without this one's output streams, so its log would be
    // lost; it uses the configured destination instead (rdesktop.log, by default)
    if (name === kLoggerType && arg.endsWith('=stderr')) {
      return false;
    }

    return true;
  });
}

// !IMPORTANT: If some args should early exit the application, add them to `webpack.plugins.js`
export class ArgsManager {
  unswitchedArgs: string[] = [];

  initCommandLine(application: Application, argv: string[] = process.argv): ProgramStatus {
    // display usage help
    if (argv.indexOf(kHelp) > -1) {
      console.log('Options:');
      console.log('  --version          Display RStudio version');
      console.log('  --version-json     Display versions of major components in JSON format');
      console.log('  --run-diagnostics  Run diagnostics and save in a file');
      console.log('  --log-level        Sets the verbosity of the logging');
      console.log('                     --log-level=ERROR|WARNING|INFO|DEBUG|TRACE');
      // prettier-ignore
      console.log('  --log-dir          The log directory to store log files in. The resulting log file name is based on the executable name.');
      console.log('  --session-delay    Pause the rsession so the "Loading R" screen displays longer');
      console.log('  --session-exit     Terminate the rsession immediately forcing error page to display');
      console.log('  --help             Show this help');
      return exitSuccess();
    }

    // look for a version check request; if we have one, just do that and exit
    if (argv.indexOf(kVersion) > -1) {
      console.log(app.getVersion());
      return exitSuccess();
    }

    // report extended version info and exit
    if (argv.indexOf(kVersionJson) > -1) {
      console.log(getComponentVersions());
      return exitSuccess();
    }

    if (argv.indexOf(kRunDiagnosticsOption) > -1) {
      application.runDiagnostics = true;
      enableDiagnosticsOutput();
    }

    this.setUnswitchedArgs(process.argv);

    return run();
  }

  setUnswitchedArgs(args: string[]) {
    // filter out the process path and . (occurs in dev mode)
    this.unswitchedArgs = args.filter(
      (value) => !value.startsWith('--') && value !== process.execPath && value !== '.',
    );
  }

  // Only ordinary files can be handed to an existing session. A directory or
  // project needs its own session, along with any files named on the same command line.
  hasOnlyFileArgs(): boolean {
    const paths = this.unswitchedArgs.filter((arg) => FilePath.existsSync(arg));
    return (
      paths.length > 0 &&
      paths.every((arg) => path.extname(arg).toLowerCase() !== '.rproj' && !new FilePath(arg).isDirectory())
    );
  }

  handleAfterSessionLaunchCommands() {
    if (this.unswitchedArgs.length) {
      this.unswitchedArgs.forEach((arg) => {
        if (FilePath.existsSync(arg) && !new FilePath(arg).isDirectory()) {
          app
            .whenReady()
            .then(() => {
              void appState().gwtCallback?.openFileInMainWindow(path.resolve(arg));
            })
            .catch((error: unknown) => {
              logger().logError(error);
            });
        }
      });
    }
  }

  handleAppReadyCommands(application: Application) {
    // switch for setting a session start delay in seconds (used for testing, troubleshooting)
    if (app.commandLine.hasSwitch(kDelaySession)) {
      application.sessionStartDelaySeconds = 5;
    }

    // switch for forcing rsession to exit immediately with non-zero exit code
    // (will happen after session start delay above, if also specified)
    if (app.commandLine.hasSwitch(kSessionExit)) {
      application.sessionEarlyExitCode = 1;
    }

    if (this.unswitchedArgs.length) {
      this.unswitchedArgs = this.unswitchedArgs.filter((arg) => {
        if (FilePath.existsSync(arg)) {
          const absolutePath = path.resolve(arg);
          const ext = path.extname(absolutePath).toLowerCase();

          let workingDir;
          let projectFile = '';
          const isDirectory = new FilePath(absolutePath).isDirectory();
          if (isDirectory) {
            workingDir = absolutePath;
            // find project file in working dir, if any
            projectFile = resolveProjectFile(workingDir);
          } else {
            workingDir = path.dirname(absolutePath);
            if (ext === '.rproj') {
              projectFile = absolutePath;
            }
          }
          if (existsSync(projectFile)) {
            setenv(kRStudioInitialProject, projectFile);
            return false;
          }
          setenv(kRStudioInitialWorkingDir, workingDir);
          logger().logDebug(`RS_INITIAL_WD: ${workingDir}`);
          return !isDirectory;
        }
        return true;
      });
    }

    // an in-app update relaunches RStudio with no arguments; reopen what was
    // open when the update was accepted, as "Restart RStudio" does. The
    // marker names the build and installation it is for, so an unrelated
    // launch in between leaves it alone; the previous build takes it only
    // when the installer brings it back after a failed update, and says so.
    if (!getenv(kRStudioInitialProject)) {
      const identity = { version: buildInfo().RSTUDIO_VERSION, installKey: installationKey(process.execPath) };
      const afterFailedUpdate = process.argv.indexOf(kAfterFailedUpdateOption) > -1;
      const project = takeRelaunchProject(identity, Date.now(), undefined, afterFailedUpdate);
      if (project === kProjectNone) {
        setenv(kRStudioInitialProject, kProjectNone);
      } else if (project && existsSync(project)) {
        setenv(kRStudioInitialProject, project);
        setenv(kRStudioInitialWorkingDir, path.dirname(project));
      }
    }
  }

  handleLogLevel() {
    // constructing LogOptions can throw if logging.conf is unreadable
    try {
      const logOptions = new LogOptions();
      setLogger(new WinstonLogger(logOptions));
    } catch (error: unknown) {
      console.error(safeError(error));
    }
  }
}
