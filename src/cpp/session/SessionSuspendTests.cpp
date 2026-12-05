/*
 * SessionSuspendTests.cpp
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

#include <session/SessionSuspend.hpp>

#include <algorithm>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include <core/Algorithm.hpp>

#include <session/SessionConstants.hpp>

namespace rstudio {
namespace session {
namespace suspend {
namespace tests {

// A suspended session's environment is saved as plain text, and its successor
// generates a secret of its own.
TEST(SuspendTest, PostbackSecretIsNotSavedWithTheEnvironment)
{
   std::vector<std::string> names = core::algorithm::split(noSaveEnvVars(), ":");

   EXPECT_NE(names.end(), std::find(names.begin(), names.end(), kRSessionPostbackSecret));
   EXPECT_EQ(names.end(), std::find(names.begin(), names.end(), ""));
}

} // namespace tests
} // namespace suspend
} // namespace session
} // namespace rstudio
