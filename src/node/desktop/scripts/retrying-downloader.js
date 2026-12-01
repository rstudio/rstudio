/*
 * retrying-downloader.js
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

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

async function downloadOnce(url, targetFilePath) {
  const response = await fetch(url);
  if (!response.ok) {
    await response.body?.cancel();

    const error = new Error(`HTTP ${response.status} ${response.statusText} for ${url}`);
    error.status = response.status;
    throw error;
  }

  await fs.promises.mkdir(path.dirname(targetFilePath), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(targetFilePath));
}

// A 4xx says the request itself is wrong (a bad ELECTRON_MIRROR, a version
// that was never published), so asking again gets the same answer; 408 and 429
// are the two that ask for a retry. Everything else may be transient: network
// errors, 5xx, and non-standard codes such as GitHub's 618.
function isRetryable(error) {
  const status = error.status;
  if (status === 408 || status === 429) {
    return true;
  }

  return !(status >= 400 && status < 500);
}

/**
 * An @electron/get downloader that retries downloads that failed in a way
 * another attempt could fix.
 *
 * GitHub serves release downloads through a signed redirect to
 * release-assets.githubusercontent.com, which intermittently refuses even a
 * freshly signed URL with HTTP 618 (jwt:expired). Each attempt requests the
 * original URL again, so it gets a newly signed redirect.
 */
function createRetryingDownloader({ attempts = 5, initialDelayMs = 2000 } = {}) {
  return {
    async download(url, targetFilePath) {
      for (let attempt = 1; ; attempt++) {
        try {
          await downloadOnce(url, targetFilePath);
          return;
        } catch (error) {
          if (attempt >= attempts || !isRetryable(error)) {
            throw error;
          }

          const delayMs = initialDelayMs * 2 ** (attempt - 1);
          console.warn(`${error.message}; retrying in ${delayMs / 1000}s (${attempt}/${attempts - 1})`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    },
  };
}

module.exports = { createRetryingDownloader };
