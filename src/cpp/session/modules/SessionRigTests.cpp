/*
 * SessionRigTests.cpp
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

#include "SessionRig.hpp"

#include <gtest/gtest.h>

namespace rstudio {
namespace session {
namespace modules {
namespace rig {
namespace tests {

TEST(SessionRigTest, AcceptsOnlyRVersionNumbers)
{
   EXPECT_TRUE(isRequestedRVersion("4.5"));
   EXPECT_TRUE(isRequestedRVersion("4.5.2"));

   EXPECT_FALSE(isRequestedRVersion(""));
   EXPECT_FALSE(isRequestedRVersion("4"));
   EXPECT_FALSE(isRequestedRVersion("4.5.2.1"));
   EXPECT_FALSE(isRequestedRVersion("release"));
   EXPECT_FALSE(isRequestedRVersion("4.5.2 --devel"));
}

TEST(SessionRigTest, AcceptsOnlyTheBuildsOfRTheDialogOffers)
{
   EXPECT_TRUE(isRequestedArchitecture(""));
   EXPECT_TRUE(isRequestedArchitecture("arm64"));
   EXPECT_TRUE(isRequestedArchitecture("x86_64"));

   // rig's other names for them, and anything else, aren't accepted
   EXPECT_FALSE(isRequestedArchitecture("aarch64"));
   EXPECT_FALSE(isRequestedArchitecture("x86-64"));
   EXPECT_FALSE(isRequestedArchitecture("i386"));
   EXPECT_FALSE(isRequestedArchitecture("x86_64 --devel"));
}

TEST(SessionRigTest, PassesTheBuildToRigOnlyWhenOneWasChosen)
{
   std::vector<std::string> rigDefault = { "add", "4.5.2", "--user" };
   std::vector<std::string> x64 = { "add", "4.5.2", "--user", "--arch", "x86_64" };
   EXPECT_EQ(rigAddArgs("4.5.2", ""), rigDefault);
   EXPECT_EQ(rigAddArgs("4.5.2", "x86_64"), x64);
}

} // namespace tests
} // namespace rig
} // namespace modules
} // namespace session
} // namespace rstudio
