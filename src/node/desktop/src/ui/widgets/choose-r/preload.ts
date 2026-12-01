/*
 * preload.ts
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
import { contextBridge, ipcRenderer } from 'electron';
import { getDesktopLoggerBridge, logString } from '../../../renderer/logger-bridge';
import { exposeDesktopLanguage } from '../../../renderer/language-bridge';
import { normalizeSeparatorsNative, kWindowsRExe } from '../../utils';

export interface CallbackData {
  useDefault32BitR?: boolean;
  useDefault64BitR?: boolean;
  binaryPath?: string;
  renderingEngine?: string;
}

export interface Callbacks {
  useDefault32bit(data: CallbackData): Promise<boolean>;
  useDefault64bit(data: CallbackData): Promise<boolean>;
  use(data: CallbackData): Promise<boolean>;
  browse(data: CallbackData): Promise<boolean>;
  cancel(): void;
  downloadR(): void;
}

// this needs to be done in the preload of any widget wanting to use logging
contextBridge.exposeInMainWorld('desktopLogger', getDesktopLoggerBridge());
exposeDesktopLanguage();

ipcRenderer.on('css', (_event, data) => {
  const styleEl = document.createElement('style');
  styleEl.setAttribute('language', 'text/css');
  styleEl.innerText = data;
  document.head.appendChild(styleEl);
});

// initialize select input
ipcRenderer.on('initialize', (_event, data) => {
  const use32 = document.getElementById('use-default-32') as HTMLInputElement;
  const use64 = document.getElementById('use-default-64') as HTMLInputElement;
  const useCustomEl = document.getElementById('use-custom') as HTMLInputElement;
  const selectCustom = document.getElementById('select') as HTMLSelectElement;
  const buttonOk = document.getElementById('button-ok') as HTMLButtonElement;
  const buttonDownload = document.getElementById('button-download') as HTMLButtonElement;

  // if we have a default 32-bit R installation, enable it
  const useDefault32BitR = data.useDefault32BitR as boolean;
  const default32BitPath = data.default32bitPath as string;
  if (default32BitPath) {
    use32.removeAttribute('disabled');
    use32.checked = useDefault32BitR;
  }

  // if we have a default 64-bit R installation, enable it
  const useDefault64BitR = data.useDefault64BitR as boolean;
  const default64BitPath = data.default64bitPath as string;
  if (default64BitPath) {
    use64.removeAttribute('disabled');
    use64.checked = useDefault64BitR;
  }

  // cast received data
  const rInstalls = data.rInstalls as string[];
  const renderingEngine = data.renderingEngine as string;

  // set the current rendering engine
  const renderingEngineEl = document.getElementById('rendering-engine') as HTMLSelectElement;
  renderingEngineEl.value = renderingEngine;

  // get access to the select element
  const selectEl = document.getElementById('select') as HTMLSelectElement;

  // keep track of which R installations we've already visited,
  // in case the registry had multiple or duplicate copies
  const visitedInstallations: { [index: string]: boolean } = {};

  // sort so that newer versions are shown first
  rInstalls.sort((lhs, rhs) => {
    return rhs.localeCompare(lhs);
  });

  const selectWidget = document.getElementById('select') as HTMLSelectElement;
  selectWidget.disabled = !(rInstalls.length > 0 && useCustomEl.checked);

  // the entry selected from the saved choice, if any
  let preselectedOption: HTMLOptionElement | undefined;

  const listed = rInstalls.map(async (rInstall) => {
    // normalize separators, etc
    rInstall = normalizeSeparatorsNative(await ipcRenderer.invoke('path_normalize', rInstall));

    // skip if we've already seen this
    if (visitedInstallations[rInstall]) {
      return;
    }
    visitedInstallations[rInstall] = true;

    // check for an executable in bin itself (ARM64 R has no architecture subfolder)
    const rBin = `${rInstall}/bin/${kWindowsRExe}`;

    const rBinExists = (await ipcRenderer.invoke('fs_existsSync', rBin)) as boolean;
    const arch = rBinExists ? ((await ipcRenderer.invoke('r_architecture', `${rInstall}/bin`)) as string) : '';

    // an ARM64 R needs an ARM64 rsession, which this RStudio may not have
    if (rBinExists && (arch !== 'arm64' || (data.arm64Supported as boolean))) {
      const label = new Map([
        ['arm64', '[ARM64]'],
        ['x64', '[64-bit]'],
        ['i386', '[32-bit]'],
      ]).get(arch);
      const optionEl = window.document.createElement('option');
      optionEl.value = rBin;
      optionEl.innerText = label !== undefined ? `${label} ${rInstall}` : rInstall;
      optionEl.dataset.arch = arch;
      selectEl.appendChild(optionEl);

      if (!useDefault64BitR && isRVersionSelected(data.selectedRVersion as string, rBin)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const useCustomRadioInput = document.getElementById('use-custom') as any;
        useCustomRadioInput.checked = true;
        selectWidget.disabled = false;
        selectWidget.selectedIndex = selectEl.childElementCount - 1;
        selectWidget.focus();
        preselectedOption = optionEl;
      }
    }

    // check for 64 bit executable
    const r64 = `${rInstall}/bin/x64/${kWindowsRExe}`;

    // eslint-disable-next-line @typescript-eslint/strict-boolean-expressions
    if (await ipcRenderer.invoke('fs_existsSync', r64)) {
      const optionEl = window.document.createElement('option');
      optionEl.value = r64;
      optionEl.innerText = `[64-bit] ${rInstall}`;
      selectEl.appendChild(optionEl);

      if (!useDefault64BitR && isRVersionSelected(data.selectedRVersion as string, r64)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const useCustomRadioInput = document.getElementById('use-custom') as any;
        useCustomRadioInput.checked = true;
        selectWidget.disabled = false;
        selectWidget.selectedIndex = selectEl.childElementCount - 1;
        selectWidget.focus();
        preselectedOption = optionEl;
      }
    }

    // check for 32 bit executable
    const r32 = `${rInstall}/bin/i386/${kWindowsRExe}`;
    // eslint-disable-next-line @typescript-eslint/strict-boolean-expressions
    if (await ipcRenderer.invoke('fs_existsSync', r32)) {
      const optionEl = window.document.createElement('option');
      optionEl.value = r32;
      optionEl.innerText = `[32-bit] ${rInstall}`;
      selectEl.appendChild(optionEl);

      if (!useDefault32BitR && isRVersionSelected(data.selectedRVersion as string, r32)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const useCustomRadioInput = document.getElementById('use-custom') as any;
        useCustomRadioInput.checked = true;
        selectWidget.disabled = false;
        selectWidget.selectedIndex = selectEl.childElementCount - 1;
        selectWidget.focus();
        preselectedOption = optionEl;
      }
    }
  });

  // on an ARM64 machine, list the native (ARM64) installations first, in their
  // order, and with no saved choice, select the first of them
  if (data.preferArm64 as boolean) {
    void Promise.all(listed)
      .then(() => {
        const arm64Options = Array.from(selectEl.options).filter((option) => option.dataset.arch === 'arm64');
        for (const option of arm64Options.reverse()) {
          selectEl.insertBefore(option, selectEl.firstChild);
        }
        if (preselectedOption !== undefined) {
          preselectedOption.selected = true;
        } else {
          selectEl.selectedIndex = 0;
        }
      })
      .catch((error: unknown) => {
        logString('err', `Could not list the ARM64 R installations first: ${String(error)}`);
      });
  }

  useCustomEl.checked = !default32BitPath && !default64BitPath && rInstalls.length > 0;
  selectWidget.disabled = !useCustomEl.checked;
  if (rInstalls.length > 0) {
    buttonDownload.remove();
  }

  buttonOk.disabled = !((useCustomEl.checked && selectCustom.value) || use32.checked || use64.checked);
});

// export callbacks
const callbacks: Callbacks = {
  useDefault32bit: async (data: CallbackData) => {
    const shouldCloseDialog = await ipcRenderer.invoke('use-default-32bit', data);
    return shouldCloseDialog;
  },

  useDefault64bit: async (data: CallbackData) => {
    const shouldCloseDialog = await ipcRenderer.invoke('use-default-64bit', data);
    return shouldCloseDialog;
  },

  use: async (data: CallbackData) => {
    const shouldCloseDialog = await ipcRenderer.invoke('use-custom', data);
    return shouldCloseDialog;
  },

  browse: async (data: CallbackData) => {
    const shouldCloseDialog = await ipcRenderer.invoke('browse-r-exe', data);
    return shouldCloseDialog;
  },

  cancel: () => {
    ipcRenderer.send('cancel');
  },

  downloadR: async () => {
    await ipcRenderer.invoke('download-r');
  },
};

contextBridge.exposeInMainWorld('callbacks', callbacks);

function isRVersionSelected(selectedVersion: string, versionToCompare: string) {
  return normalizeSeparatorsNative(selectedVersion) === normalizeSeparatorsNative(versionToCompare);
}
