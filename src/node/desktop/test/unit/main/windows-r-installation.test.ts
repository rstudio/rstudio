/*
 * windows-r-installation.test.ts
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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sinon from 'sinon';

import { logger } from '../../../src/core/logger';
import { readPeMachine } from '../../../src/core/pe';
import {
  arm64SessionAvailableWin32,
  hasArm64SessionWin32,
  isArm64MachineWin32,
  noteArm64SessionWin32,
  rArchitectureWin32,
  rExecutablePathWin32,
  rTermInBinFolderWin32,
  setArm64SessionAvailableWin32,
} from '../../../src/main/windows-r-installation';
import { fakePeImage, fakeRInstallWin32 } from '../unit-utils';

const kArm64 = 0xaa64;
const kX64 = 0x8664;

describe('windows-r-installation', () => {
  let rHome: string;

  beforeEach(() => {
    rHome = mkdtempSync(join(tmpdir(), 'windows-r-installation-test-'));
  });

  afterEach(() => {
    rmSync(rHome, { recursive: true, force: true });
    setArm64SessionAvailableWin32(true);
  });

  it('finds an ARM64 rsession beside the session, or as the session itself', () => {
    const bin = join(rHome, 'bin');
    mkdirSync(join(bin, 'arm64'), { recursive: true });
    const session = join(bin, 'rsession.exe');
    writeFileSync(session, fakePeImage(kX64));
    assert.isFalse(hasArm64SessionWin32(session));

    // a package built with arm64 has it in bin\arm64
    writeFileSync(join(bin, 'arm64', 'rsession.exe'), fakePeImage(kArm64));
    assert.isTrue(hasArm64SessionWin32(session));

    // a native ARM64 build's own session is ARM64
    const native = join(rHome, 'native', 'rsession.exe');
    mkdirSync(join(rHome, 'native'));
    writeFileSync(native, fakePeImage(kArm64));
    assert.isTrue(hasArm64SessionWin32(native));

    // a session that can't be read has none
    assert.isFalse(hasArm64SessionWin32(join(rHome, 'missing', 'rsession.exe')));
  });

  it('notes at startup, on Windows only, whether there is an ARM64 rsession', () => {
    const bin = join(rHome, 'bin');
    mkdirSync(bin);
    const session = join(bin, 'rsession.exe');
    writeFileSync(session, fakePeImage(kX64));

    // elsewhere nothing is hidden
    noteArm64SessionWin32(session, 'linux');
    assert.isTrue(arm64SessionAvailableWin32());

    // a build made without arm64
    noteArm64SessionWin32(session, 'win32', () => true);
    assert.isFalse(arm64SessionAvailableWin32());

    // a build made with arm64, on an ARM64 machine
    mkdirSync(join(bin, 'arm64'));
    writeFileSync(join(bin, 'arm64', 'rsession.exe'), fakePeImage(kArm64));
    noteArm64SessionWin32(session, 'win32', () => true);
    assert.isTrue(arm64SessionAvailableWin32());

    // the same build on an x64 machine, which can't run its ARM64 rsession
    noteArm64SessionWin32(session, 'win32', () => false);
    assert.isFalse(arm64SessionAvailableWin32());
  });

  it('never runs an ARM64 R from bin when there is no ARM64 rsession', () => {
    fakeRInstallWin32(rHome, { bin: kArm64 });
    assert.isTrue(arm64SessionAvailableWin32());
    assert.isTrue(rTermInBinFolderWin32(rHome));

    setArm64SessionAvailableWin32(false);
    assert.isFalse(arm64SessionAvailableWin32());
    assert.isFalse(rTermInBinFolderWin32(rHome));
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/x64/Rterm.exe`);
  });

  it('uses bin\\x64 for an x64 R', () => {
    fakeRInstallWin32(rHome, { x64: kX64 });
    assert.isFalse(rTermInBinFolderWin32(rHome));
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/x64/Rterm.exe`);
  });

  it('uses bin for an R with no architecture subfolder', () => {
    fakeRInstallWin32(rHome, { bin: kArm64 });
    assert.isTrue(rTermInBinFolderWin32(rHome));
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/Rterm.exe`);
  });

  it('prefers bin when both exist and bin holds an ARM64 R', () => {
    fakeRInstallWin32(rHome, { bin: kArm64, x64: kX64 });
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/Rterm.exe`);
  });

  it('prefers bin\\x64 when both exist and bin does not hold an ARM64 R', () => {
    fakeRInstallWin32(rHome, { bin: kX64, x64: kX64 });
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/x64/Rterm.exe`);
  });

  it('falls back to bin\\x64 when neither exists', () => {
    assert.strictEqual(rExecutablePathWin32(rHome), `${rHome}/bin/x64/Rterm.exe`);
  });

  it('reads the architecture of the R.dll in the given folder only', () => {
    fakeRInstallWin32(rHome, { bin: kArm64, x64: kX64 });
    assert.strictEqual(rArchitectureWin32(join(rHome, 'bin')), 'arm64');
    assert.strictEqual(rArchitectureWin32(join(rHome, 'bin', 'x64')), 'x64');
  });

  it('reports no architecture when R.dll is missing, logging it at debug level', () => {
    const debug = sinon.stub(logger(), 'logDebug');
    const warning = sinon.stub(logger(), 'logWarning');
    try {
      assert.isUndefined(rArchitectureWin32(join(rHome, 'bin')));
      assert.isTrue(debug.calledOnce);
      assert.isTrue(warning.notCalled);
    } finally {
      debug.restore();
      warning.restore();
    }
  });

  it('warns when R.dll is there but cannot be read', () => {
    // a folder in place of the file can't be read as one
    mkdirSync(join(rHome, 'bin', 'R.dll'), { recursive: true });
    const warning = sinon.stub(logger(), 'logWarning');
    try {
      assert.isUndefined(rArchitectureWin32(join(rHome, 'bin')));
      assert.isTrue(warning.calledOnce);
    } finally {
      warning.restore();
    }
  });

  it('tells an ARM64 machine by the machine type of kernel32.dll', () => {
    const arm64 = join(rHome, 'arm64-kernel32.dll');
    const x64 = join(rHome, 'x64-kernel32.dll');
    writeFileSync(arm64, fakePeImage(kArm64));
    writeFileSync(x64, fakePeImage(kX64));
    assert.isTrue(isArm64MachineWin32(arm64));
    assert.isFalse(isArm64MachineWin32(x64));
    assert.isFalse(isArm64MachineWin32(join(rHome, 'missing-kernel32.dll')));
  });

  it('tells an ARM64 machine from kernel32.dll on Windows, and is false elsewhere', () => {
    if (process.platform === 'win32') {
      const kernel32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'kernel32.dll');
      assert.strictEqual(isArm64MachineWin32(), readPeMachine(kernel32) === 'arm64');
    } else {
      assert.isFalse(isArm64MachineWin32());
    }
  });
});
