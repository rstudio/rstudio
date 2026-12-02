/*
 * SessionOptionsTests.cpp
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

#include <session/SessionOptions.hpp>

#include <core/tests/ScratchDir.hpp>

#include <gtest/gtest.h>

namespace rstudio {
namespace session {
namespace {

// An installation's folders: the main rsession in bin, the 32-bit and ARM64
// ones in bin\x86 and bin\arm64. Each session's install path is the folder
// above its own, so bin for the latter two.
class SessionOptionsTests : public testing::Test
{
protected:
   void SetUp() override
   {
      root_ = core::tests::scratchDir();
      bin_ = root_.completePath("bin");
      ASSERT_FALSE(bin_.completePath("x86").ensureDirectory());
      ASSERT_FALSE(bin_.completePath("arm64").ensureDirectory());
   }

   void TearDown() override
   {
      EXPECT_FALSE(root_.remove());
   }

   std::string resources(const core::FilePath& installPath)
   {
      return sessionResourcePath(installPath).getAbsolutePath();
   }

   core::FilePath root_;
   core::FilePath bin_;
};

TEST_F(SessionOptionsTests, MainSessionFindsResourcesAtTheRoot)
{
   EXPECT_EQ(root_.getAbsolutePath(), resources(root_));
}

TEST_F(SessionOptionsTests, SessionsBesideTheMainOneFindResourcesAtTheRoot)
{
   EXPECT_EQ(root_.getAbsolutePath(), resources(bin_));
}

#ifdef _WIN32

TEST_F(SessionOptionsTests, ArmSessionFindsResourcesWithNo32BitSessionBeside)
{
   ASSERT_FALSE(bin_.completePath("x86").remove());
   EXPECT_EQ(root_.getAbsolutePath(), resources(bin_));
}

TEST_F(SessionOptionsTests, ArmSessionStepsUpFromAFolderNotNamedBin)
{
   // a development build runs it from the session folder's arm64 subfolder
   core::FilePath session = root_.completePath("session");
   ASSERT_FALSE(session.completePath("arm64").ensureDirectory());
   EXPECT_EQ(root_.getAbsolutePath(), resources(session));
}

#endif

} // anonymous namespace
} // namespace session
} // namespace rstudio
