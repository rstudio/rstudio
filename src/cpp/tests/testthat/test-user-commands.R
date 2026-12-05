#
# test-user-commands.R
#
# Copyright (C) 2026 by Posit Software, PBC
#
# Unless you have received this program directly from Posit Software pursuant
# to the terms of a commercial license agreement with Posit Software, then
# this program is licensed to you under the terms of version 3 of the
# GNU Affero General Public License. This program is distributed WITHOUT
# ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
# MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
# AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
#
#

context("user commands")

# https://github.com/rstudio/rstudio/issues/19937
test_that("a user command can read the user's last error", {
   name <- "rstudio.tests.readLastError"
   on.exit(rm(list = name, envir = .rs.userCommands), add = TRUE)

   seen <- NULL
   .rs.registerUserCommand(name, character(), function() {
      seen <<- geterrmessage()
   })

   try(stop("the user error"), silent = TRUE)
   .rs.invokeRpc("execute_user_command", name)

   expect_match(seen, "the user error", fixed = TRUE)
   expect_match(geterrmessage(), "the user error", fixed = TRUE)
})
