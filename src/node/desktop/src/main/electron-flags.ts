/*
 * electron-flags.ts
 *
 * Copyright (C) 2026 by Posit Software, PBC
 *
 * Unless you have received this program directly from Posit Software pursuant
 * to the terms of a commercial license agreement with Posit Software, then
 * this program is licensed to you under the terms of version 3 of the GNU
 * Affero General Public License. This program is distributed WITHOUT ANY
 * EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 */

import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { safeError } from '../core/err';

export const kOzonePlatformSwitch = 'ozone-platform';

// Accompanies an --ozone-platform that planOzoneRelaunch() put on the command line, to tell
// it from one the user passed: an instance started from this one must take the platform
// from RSTUDIO_CHROMIUM_ARGUMENTS or electron-flags.conf again, as that file may have
// changed (see relaunchSwitches).
export const kOzonePlatformFromConfigSwitch = 'ozone-platform-from-config';

// Chromium aborts during Ozone initialization, before main.ts runs and so
// without any log or error dialog, if it is asked for a backend it lacks.
const kSupportedOzonePlatforms = ['x11', 'wayland'];

export const kXdgPortalRequiredVersionSwitch = 'xdg-portal-required-version';

// Electron uses the file chooser portal only if its version is at least
// --xdg-portal-required-version, which it reads as a 32-bit unsigned integer.
// No portal has this one.
const kXdgPortalVersionNone = '4294967295';

export interface ElectronFlag {
  name: string;
  value?: string;
}

export interface ElectronFlagsConfig {
  path: string;
  flags: ElectronFlag[];
}

/**
 * Parse the line-based electron-flags.conf format.
 *
 * This intentionally preserves the existing syntax: only lines beginning
 * with '--' are recognized, and the first '=' separates a switch name from
 * its value. Trailing whitespace is dropped.
 */
export function parseElectronFlags(contents: string): ElectronFlag[] {
  const flags: ElectronFlag[] = [];

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.startsWith('--')) {
      continue;
    }

    const equalsIndex = line.indexOf('=');
    if (equalsIndex === -1) {
      flags.push({ name: line.substring(2) });
    } else {
      flags.push({
        name: line.substring(2, equalsIndex),
        value: line.substring(equalsIndex + 1),
      });
    }
  }

  return flags;
}

/**
 * Find and parse electron-flags.conf, honoring the supplied directory
 * precedence. No application or command-line state is modified here.
 */
export function loadElectronFlags(configDirs: readonly string[]): ElectronFlagsConfig | undefined {
  for (const configDir of configDirs) {
    const configPath = path.join(configDir, 'electron-flags.conf');
    if (!existsSync(configPath)) {
      continue;
    }

    let contents: string;
    try {
      contents = readFileSync(configPath, { encoding: 'utf-8' });
    } catch (error: unknown) {
      // tsconfig's es2021 lib has no Error `cause` option; the message carries it instead
      // eslint-disable-next-line preserve-caught-error
      throw new Error(
        `Unable to read Electron flags from ${configPath}: ${safeError(error).message}. ` +
          'Make sure it is a readable file, or remove it.',
      );
    }

    return { path: configPath, flags: parseElectronFlags(contents) };
  }

  return undefined;
}

/** A switch's name as Chromium reads it: without its '--' or '-' prefix, or its value. */
export function switchName(arg: string): string {
  return arg.split('=', 1)[0].replace(/^--?/, '');
}

/**
 * Whether a process argument sets the Ozone platform. Chromium reads argv
 * switches with a '--' or '-' prefix, and on Linux matches names by case.
 */
export function isOzonePlatformArg(arg: string): boolean {
  return arg.startsWith('-') && switchName(arg) === kOzonePlatformSwitch;
}

/**
 * Whether app.commandLine.appendSwitch(name) sets the Ozone platform; it
 * drops a '--' or '-' prefix and lowercases the name.
 */
export function isOzonePlatformSwitchName(name: string): boolean {
  return switchName(name).toLowerCase() === kOzonePlatformSwitch;
}

/**
 * Whether an RSTUDIO_CHROMIUM_ARGUMENTS piece sets the Ozone platform. Pieces
 * without a leading '-' are passed as plain arguments, not switches.
 */
export function isOzonePlatformChromiumArgument(piece: string): boolean {
  return piece.startsWith('-') && isOzonePlatformSwitchName(piece);
}

interface RequestedOzonePlatform {
  platform: string;
  source: string;
}

function requestedOzonePlatform(
  chromiumArguments: string,
  config: ElectronFlagsConfig | undefined,
): RequestedOzonePlatform | undefined {
  // last occurrence wins, as it does for Chromium's own switch parsing; a
  // bare switch has an empty value, which is then reported as unsupported
  const fromEnv = chromiumArguments.split(' ').filter(isOzonePlatformChromiumArgument).pop();
  if (fromEnv !== undefined) {
    const equalsIndex = fromEnv.indexOf('=');
    const platform = equalsIndex === -1 ? '' : fromEnv.substring(equalsIndex + 1);
    return { platform, source: 'RSTUDIO_CHROMIUM_ARGUMENTS' };
  }

  const fromConfig = config?.flags.filter((flag) => isOzonePlatformSwitchName(flag.name)).pop();
  if (config && fromConfig) {
    return { platform: fromConfig.value ?? '', source: config.path };
  }

  return undefined;
}

export interface OzonePlatformInputs {
  /** process.argv of the current launch */
  argv: readonly string[];
  /** the --ozone-platform value Chromium started with, if any */
  currentPlatform: string | undefined;
  /** the value of RSTUDIO_CHROMIUM_ARGUMENTS */
  chromiumArguments: string;
  config: ElectronFlagsConfig | undefined;
  isPackaged: boolean;
}

export interface OzoneRelaunchPlan {
  /** arguments for app.relaunch(), when a relaunch is needed */
  relaunchArgs?: string[];
  /** explains the decision, when a requested value is used or ignored */
  message?: string;
}

/**
 * Decide whether to relaunch so that Chromium starts with the requested Ozone
 * platform. A value on the command line takes precedence over
 * RSTUDIO_CHROMIUM_ARGUMENTS, which takes precedence over electron-flags.conf.
 */
export function planOzoneRelaunch(inputs: OzonePlatformInputs): OzoneRelaunchPlan {
  const requested = requestedOzonePlatform(inputs.chromiumArguments, inputs.config);
  if (!requested || requested.platform === inputs.currentPlatform) {
    return {};
  }

  const { platform, source } = requested;
  const switchText = `--${kOzonePlatformSwitch}=${platform}`;

  // this also covers a process that was already relaunched by this code;
  // Chromium reads anything after a '--' as a plain argument, not a switch
  const terminatorIndex = inputs.argv.indexOf('--');
  const switchArgs = terminatorIndex === -1 ? inputs.argv : inputs.argv.slice(0, terminatorIndex);
  if (switchArgs.some(isOzonePlatformArg)) {
    return { message: `Ignoring ${switchText} from ${source}: the command line sets --${kOzonePlatformSwitch}` };
  }

  if (!kSupportedOzonePlatforms.includes(platform)) {
    return {
      message: `Ignoring ${switchText} from ${source}: expected one of ${kSupportedOzonePlatforms.join(', ')}`,
    };
  }

  // electron-forge stops its dev server when the first process exits, which
  // would leave the relaunched process with nothing to load
  if (!inputs.isPackaged) {
    return {
      message: `Ignoring ${switchText} from ${source} in a development build; pass it on the command line instead`,
    };
  }

  // first, as Chromium reads no switches after a '--' among the original arguments
  const relaunchArgs = [switchText, `--${kOzonePlatformFromConfigSwitch}`, ...inputs.argv.slice(1)];
  return {
    relaunchArgs,
    message:
      `Relaunching with ${switchText} from ${source} ` +
      `(started with ${inputs.currentPlatform ?? 'none'}): ${relaunchArgs.join(' ')}`,
  };
}

export interface FileDialogInputs {
  platform: NodeJS.Platform;
  /** the value of XDG_CURRENT_DESKTOP */
  currentDesktop: string;
  /** whether the command line, or electron-flags.conf, sets --xdg-portal-required-version */
  hasRequiredVersionSwitch: boolean;
  /** the value of RSTUDIO_CHROMIUM_ARGUMENTS */
  chromiumArguments: string;
}

/** Whether an RSTUDIO_CHROMIUM_ARGUMENTS piece sets --xdg-portal-required-version. */
function isXdgPortalRequiredVersionChromiumArgument(piece: string): boolean {
  return piece.startsWith('-') && switchName(piece).toLowerCase() === kXdgPortalRequiredVersionSwitch;
}

/**
 * The --xdg-portal-required-version to start with so that file dialogs are
 * the toolkit's own (GTK), or undefined to leave Electron's choice alone.
 *
 * Electron shows file dialogs through xdg-desktop-portal whenever the portal
 * on the user's session bus offers a file chooser, and doesn't fall back when
 * a request then fails. The portal's dialogs come from services that belong to
 * a desktop session and use that session's display, not the caller's. Started
 * without a desktop session (over ssh -X, or as a single remote application),
 * RStudio can still find a portal offering a file chooser, one that then fails
 * each request or opens the dialog on another display, so Open and Save
 * appeared to do nothing (https://github.com/rstudio/rstudio/issues/19908).
 */
export function xdgPortalRequiredVersion(inputs: FileDialogInputs): string | undefined {
  if (inputs.platform !== 'linux') {
    return undefined;
  }

  // the user's own value stands, wherever it was given
  const fromEnv = inputs.chromiumArguments.split(' ').some(isXdgPortalRequiredVersionChromiumArgument);
  if (inputs.hasRequiredVersionSwitch || fromEnv) {
    return undefined;
  }

  // desktop sessions name themselves here, and xdg-desktop-portal chooses the
  // services that show its dialogs by it
  if (inputs.currentDesktop) {
    return undefined;
  }

  return kXdgPortalVersionNone;
}
