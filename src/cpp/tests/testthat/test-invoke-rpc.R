#
# test-invoke-rpc.R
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

context("invokeRpc")

test_that(".rs.invokeRpc() raises an R error for an RPC that responds with an error", {

   # execute_r_addin reports an unregistered addin by setting an error on its
   # response, rather than by returning one
   expect_error(
      .rs.invokeRpc("execute_r_addin", "nosuchpkg::nosuchfn"),
      "no addin with id 'nosuchpkg::nosuchfn' registered",
      fixed = TRUE
   )

})
