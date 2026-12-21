/*
 * theme-background.test.ts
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

import { assert } from 'chai';
import { describe } from 'mocha';

import { hexColorFromRgb, isDarkColor, isHexColor, kDefaultBackgroundColor } from '../../../src/main/theme-background';

describe('theme-background', () => {
  it('converts the RGB array GWT sends to a hex color', () => {
    assert.strictEqual(hexColorFromRgb([50, 76, 99]), '#324c63');
    assert.strictEqual(hexColorFromRgb([0, 0, 0]), '#000000');
    assert.strictEqual(hexColorFromRgb([255, 255, 255]), '#ffffff');
  });

  it('rejects anything but three channels from 0 to 255', () => {
    assert.isUndefined(hexColorFromRgb(undefined));
    assert.isUndefined(hexColorFromRgb('#324c63'));
    assert.isUndefined(hexColorFromRgb([50, 76]));
    assert.isUndefined(hexColorFromRgb([50, 76, 99, 1]));
    assert.isUndefined(hexColorFromRgb([50, 76, 256]));
    assert.isUndefined(hexColorFromRgb([50, 76, -1]));
    assert.isUndefined(hexColorFromRgb([50, 76, 99.5]));
    assert.isUndefined(hexColorFromRgb([50, 76, '99']));
  });

  it('accepts only #rrggbb colors', () => {
    assert.isTrue(isHexColor('#324c63'));
    assert.isTrue(isHexColor('#324C63'));
    assert.isFalse(isHexColor('#324c6'));
    assert.isFalse(isHexColor('324c63'));
    assert.isFalse(isHexColor('rgb(50, 76, 99)'));
    assert.isFalse(isHexColor(undefined));
  });

  it('tells dark backgrounds from light ones', () => {
    assert.isTrue(isDarkColor('#324c63'));
    assert.isTrue(isDarkColor('#272822'));
    assert.isFalse(isDarkColor(kDefaultBackgroundColor));
    assert.isFalse(isDarkColor('#f6f7f9'));
  });
});
