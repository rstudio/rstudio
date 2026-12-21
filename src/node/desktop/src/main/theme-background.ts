/*
 * theme-background.ts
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

// The background a GWT window paints before its page has applied the theme
// (LoadingBackground.java on the GWT side).

/**
 * Used until a theme has been seen. Matches BACKGROUNDGRADIENT in themeStyles.css,
 * to reduce the flashbulb effect while loading:
 * https://github.com/rstudio/rstudio/issues/13768
 */
export const kDefaultBackgroundColor = '#e1e2e5';

export function isHexColor(color: unknown): color is string {
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

/**
 * Converts the [red, green, blue] array GWT sends to #rrggbb, or undefined if it
 * is not one.
 */
export function hexColorFromRgb(rgb: unknown): string | undefined {
  if (!Array.isArray(rgb) || rgb.length !== 3) {
    return undefined;
  }

  const isChannel = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255;
  if (!rgb.every(isChannel)) {
    return undefined;
  }

  return '#' + rgb.map((value: number) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Whether text on this background should be light. The same test as
 * RGBColor.isDark() in ColorUtil.java, which picks the GWT loading spinner's color.
 */
export function isDarkColor(hexColor: string): boolean {
  const channels = [1, 3, 5].map((start) => parseInt(hexColor.slice(start, start + 2), 16));
  const sumOfSquares = channels.reduce((sum, value) => sum + value * value, 0);
  return sumOfSquares < 3 * 127 * 127;
}
