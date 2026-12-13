/*
 * windows-r-installation.ts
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

import { existsSync } from 'fs';
import { basename, dirname, join } from 'path';

import { logger } from '../core/logger';
import { readPeMachine } from '../core/pe';
import { kWindowsRExe } from '../ui/utils';

// whether this RStudio can start an ARM64 rsession on this machine; set at
// startup (application.ts), and true until then so that nothing is hidden by default
let arm64SessionAvailable = true;

/**
 * True when the rsession at `sessionPath` has an ARM64 build beside it, in
 * arm64 (a package built with `arm64`), or is itself ARM64 (a native build).
 */
export function hasArm64SessionWin32(sessionPath: string): boolean {
  if (existsSync(join(dirname(sessionPath), 'arm64', basename(sessionPath)))) {
    return true;
  }
  try {
    return readPeMachine(sessionPath) === 'arm64';
  } catch (error: unknown) {
    logger().logDebug(`Could not read machine type from ${sessionPath}: ${String(error)}`);
    return false;
  }
}

/** Records whether this RStudio can start an ARM64 rsession (see hasArm64SessionWin32). */
export function setArm64SessionAvailableWin32(available: boolean): void {
  arm64SessionAvailable = available;
}

/**
 * At startup, on Windows: records whether this RStudio, whose rsession is
 * `sessionPath`, can start an ARM64 rsession here. A build made without arm64
 * has none, and an x64 machine can't run the one a build made with arm64 has.
 */
export function noteArm64SessionWin32(
  sessionPath: string,
  platform = process.platform,
  arm64Machine: () => boolean = isArm64MachineWin32,
): void {
  if (platform === 'win32') {
    setArm64SessionAvailableWin32(hasArm64SessionWin32(sessionPath) && arm64Machine());
  }
}

/**
 * Whether this RStudio can start an ARM64 rsession on this machine. Without
 * one, an R built only for ARM64 is neither offered nor picked: its session
 * couldn't start.
 */
export function arm64SessionAvailableWin32(): boolean {
  return arm64SessionAvailable;
}

/**
 * Machine type of the R whose programs are in `binDir`, read from the R.dll
 * there ('arm64', 'x64', 'i386', ...). Undefined when it can't be read.
 */
export function rArchitectureWin32(binDir: string): string | undefined {
  const rDll = join(binDir, 'R.dll');
  try {
    const machine = readPeMachine(rDll);
    logger().logDebug(`R architecture from ${rDll}: ${machine ?? 'not a PE image'}`);
    return machine;
  } catch (error: unknown) {
    // an x64 or 32-bit R has no bin\R.dll, so only a missing file is expected
    const message = `Could not read R architecture from ${rDll}: ${String(error)}`;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      logger().logDebug(message);
    } else {
      logger().logWarning(message);
    }
    return undefined;
  }
}

/**
 * True on ARM64 Windows, even in an x64 process under emulation, where
 * process.arch, os.arch() and os.machine() all report an x64 machine: reads the machine
 * type of System32's kernel32.dll (or of `kernel32`, for tests).
 */
export function isArm64MachineWin32(
  kernel32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'kernel32.dll'),
): boolean {
  try {
    return readPeMachine(kernel32) === 'arm64';
  } catch (error: unknown) {
    logger().logDebug(`Could not read machine type from ${kernel32}: ${String(error)}`);
    return false;
  }
}

/**
 * True when the 64-bit R at `rHome` should run from bin\Rterm.exe rather than
 * bin\x64\Rterm.exe: an ARM64 R has no architecture subfolder. When both exist,
 * bin\Rterm.exe wins only if its R.dll is ARM64. Never, when this RStudio has
 * no ARM64 rsession to run that R with.
 */
export function rTermInBinFolderWin32(rHome: string): boolean {
  if (!arm64SessionAvailable || !existsSync(join(rHome, 'bin', kWindowsRExe))) {
    return false;
  }
  if (!existsSync(join(rHome, 'bin', 'x64', kWindowsRExe))) {
    return true;
  }
  return rArchitectureWin32(join(rHome, 'bin')) === 'arm64';
}

/**
 * Rterm.exe of the 64-bit R at `rHome`: bin\x64\Rterm.exe, or bin\Rterm.exe
 * for an R with no architecture subfolder (see rTermInBinFolderWin32).
 */
export function rExecutablePathWin32(rHome: string): string {
  return rTermInBinFolderWin32(rHome) ? `${rHome}/bin/${kWindowsRExe}` : `${rHome}/bin/x64/${kWindowsRExe}`;
}
