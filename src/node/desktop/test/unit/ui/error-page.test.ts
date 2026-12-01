/*
 * error-page.test.ts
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
import { readFileSync } from 'fs';
import { join } from 'path';

// The startup failure page runs only in a window, which the unit tests don't
// open, so its markup and script are checked as text.
describe('Startup failure page', () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, '..', '..', '..', 'src', ...parts), 'utf8');

  it('translates every labeled element on the page', () => {
    const labeled = new Set([...read('ui', 'error', 'error.html').matchAll(/id="i18n-(\w+)"/g)].map((match) => match[1]));
    const script = read('ui', 'error', 'error.ts');
    const strings = (JSON.parse(read('assets', 'locales', 'en.json')) as { uiFolder: Record<string, string> }).uiFolder;

    // the warning icon's label among them
    assert.isTrue(labeled.has('warning'));
    for (const id of labeled) {
      assert.include(script, `'${id}'`, `error.ts doesn't translate ${id}`);
      assert.property(strings, id, `en.json has no string for ${id}`);
    }
  });
});
