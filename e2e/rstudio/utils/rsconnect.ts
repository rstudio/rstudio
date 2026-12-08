/**
 * rsconnect keeps the servers and accounts it knows in the R user
 * configuration directory. A session the harness starts has a home of its
 * own, and so an empty one; a session on a server the harness was pointed at
 * has its user's, with whatever accounts that user has connected.
 *
 * These give a publishing suite a configuration directory of its own, for
 * the session and the R processes it starts for deployments: the suite
 * begins with no accounts, and can add its own without a real one ever being
 * offered to publish to.
 */

import type { Page } from '@playwright/test';
import { executeInConsole, executeInConsoleChecked } from '@pages/console_pane.page';
import { heredoc } from './heredoc';
import { rPathLiteral } from './r';

// Holds the session's own R_USER_CONFIG_DIR while a suite's is in place,
// after a prefix: setting a variable to "" removes it on Windows, which
// would lose the record of a session that had none.
const SAVED = 'PW_SAVED_R_USER_CONFIG_DIR';
const SAVED_PREFIX = 'was:';

/** Point the session's rsconnect at `dir`, which need not exist yet. */
export async function isolateRsconnectConfig(page: Page, dir: string): Promise<void> {
  await executeInConsoleChecked(
    page,
    heredoc`
      {
        if (is.na(Sys.getenv("${SAVED}", NA)))
          Sys.setenv(${SAVED} = paste0("${SAVED_PREFIX}", Sys.getenv("R_USER_CONFIG_DIR")))
        Sys.setenv(R_USER_CONFIG_DIR = ${rPathLiteral(dir)})
      }
    `,
  );
}

/** Undo isolateRsconnectConfig(), whether or not it ran. */
export async function restoreRsconnectConfig(page: Page): Promise<void> {
  await executeInConsole(
    page,
    heredoc`
      local({
        saved <- Sys.getenv("${SAVED}", NA)
        if (!is.na(saved)) {
          was <- substring(saved, nchar("${SAVED_PREFIX}") + 1)
          if (nzchar(was))
            Sys.setenv(R_USER_CONFIG_DIR = was)
          else
            Sys.unsetenv("R_USER_CONFIG_DIR")
          Sys.unsetenv("${SAVED}")
        }
      })
    `,
    { wait: true },
  );
}
