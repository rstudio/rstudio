/*
 * gwt-window.test.ts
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

import { isWindowsDocker, tempDirectory } from '../unit-utils';
import { FilePath } from '../../../src/core/file-path';
import { clearOptionsSingleton, ElectronDesktopOptions } from '../../../src/main/preferences/electron-desktop-options';
import { GwtWindow } from '../../../src/main/gwt-window';

class TestGwtWindow extends GwtWindow {
  onActivated(): void {
    throw new Error('Method not implemented.');
  }
}

if (!isWindowsDocker()) {
  describe('GwtWindow', () => {
    it('construction creates a hidden BrowserWindow', () => {
      const gwtWin = new TestGwtWindow({ name: 'some name' });
      assert.isObject(gwtWin);
      assert.isObject(gwtWin.window);
      assert.isFalse(gwtWin.window.isVisible());
    });

    it('paints the background of the theme applied last', () => {
      const configDirectory = tempDirectory('GwtWindowBackground').toString();
      clearOptionsSingleton();
      ElectronDesktopOptions(configDirectory).setBackgroundColor('#324c63');
      try {
        const gwtWin = new TestGwtWindow({ name: 'some name' });
        assert.strictEqual(gwtWin.window.getBackgroundColor().toLowerCase(), '#324c63');
      } finally {
        clearOptionsSingleton();
        new FilePath(configDirectory).removeIfExistsSync();
      }
    });
  });
}
