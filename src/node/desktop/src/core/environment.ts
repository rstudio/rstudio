/*
 * environment.ts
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

import process from 'process';

export type Environment = Record<string, string>;

// As RStudio was launched, before startup prepared the environment for its
// R sessions (R_HOME, the library path, PATH, RSTUDIO_WHICH_R, ...).
const kLaunchEnvironment: NodeJS.ProcessEnv = { ...process.env };

/**
 * A copy of the environment RStudio was launched with, for launching another
 * instance: one that inherited what startup prepared for this instance's R
 * would take it as the user's own, and mix it into its own R's.
 */
export function launchEnvironment(): NodeJS.ProcessEnv {
  return { ...kLaunchEnvironment };
}

/**
 * Get value of process environment variable; returns empty string it not found.
 */
export function getenv(name: string): string {
  return process.env[name] ?? '';
}

/**
 * Add given name=value to process environment.
 */
export function setenv(name: string, value: string): void {
  process.env[name] = value;
}

/**
 * Unset given environment variable in process environment.
 */
export function unsetenv(name: string): void {
  delete process.env[name];
}

/**
 * Expand environment variables in a string; for example /$USER/foo to
 * /bob/foo when USER=bob
 */
export function expandEnvVars(environment: Environment, str: string): string {
  // One pass over the input, with a replacer function, so that a value goes in
  // as it is: a replacement string would have its '$' patterns ($$, $&)
  // expanded, and a pass per variable would expand a '$NAME' inside a value
  // inserted earlier. expandEnvVars() in src/cpp/core/system/Environment.cpp
  // has to accept the same references.
  const reReference = /\$(?:\{(\w+)\}|(\w+))/g;
  return str.replace(reReference, (reference: string, braced?: string, bare?: string) => {
    const name = braced ?? bare ?? '';
    return Object.prototype.hasOwnProperty.call(environment, name) ? environment[name] : reference;
  });
}

/**
 * Apply Environment to current process environment
 *
 * @param vars Environment to set
 */
export function setVars(vars: Environment): void {
  for (const name in vars) {
    setenv(name, vars[name]);
  }
}
