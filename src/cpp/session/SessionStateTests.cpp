/*
 * SessionStateTests.cpp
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

#include <r/RExec.hpp>
#include <r/session/RSessionState.hpp>

#include <ctime>
#include <string>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

#include <core/FileSerializer.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace r {
namespace session {
namespace tests {

namespace {

const char* const kContentsFile = "contents";

class StateRestoreTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(root_));
      statePath_ = root_.completeChildPath("suspended-session-data");
      writeState("first");
   }

   void TearDown() override
   {
      EXPECT_FALSE(root_.removeIfExists());
   }

   void writeState(const std::string& contents) const
   {
      ASSERT_FALSE(statePath_.ensureDirectory());
      ASSERT_FALSE(writeStringToFile(statePath_.completeChildPath(kContentsFile), contents));
   }

   std::string readContents(const FilePath& statePath) const
   {
      std::string contents;
      EXPECT_FALSE(readStringFromFile(statePath.completeChildPath(kContentsFile), &contents));
      return contents;
   }

   FilePath setAsidePath(const std::string& suffix = std::string()) const
   {
      return root_.completeChildPath("suspended-session-data-unrestored" + suffix);
   }

   FilePath root_;
   FilePath statePath_;
};

} // anonymous namespace

TEST_F(StateRestoreTest, UnfinishedRestoreIsSetAside)
{
   state::restoreStarted(statePath_);

   FilePath setAside = state::setAsideUnfinishedRestore(statePath_);

   EXPECT_FALSE(statePath_.exists());
   EXPECT_EQ("first", readContents(setAsidePath()));
   EXPECT_EQ(setAsidePath().getAbsolutePath(), setAside.getAbsolutePath());
}

TEST_F(StateRestoreTest, FinishedRestoreIsLeftInPlace)
{
   // never restored
   EXPECT_TRUE(state::setAsideUnfinishedRestore(statePath_).isEmpty());
   EXPECT_TRUE(statePath_.exists());

   state::restoreStarted(statePath_);
   state::restoreFinished(statePath_);

   EXPECT_TRUE(state::setAsideUnfinishedRestore(statePath_).isEmpty());
   EXPECT_EQ("first", readContents(statePath_));
   EXPECT_FALSE(setAsidePath().exists());
}

TEST_F(StateRestoreTest, LaterSetAsideKeepsEarlierOne)
{
   state::restoreStarted(statePath_);
   ASSERT_FALSE(state::setAsideUnfinishedRestore(statePath_).isEmpty());

   // state saved later fails to restore the same way
   writeState("second");
   state::restoreStarted(statePath_);
   FilePath setAside = state::setAsideUnfinishedRestore(statePath_);

   EXPECT_EQ("first", readContents(setAsidePath()));
   EXPECT_EQ("second", readContents(setAsidePath("-2")));
   EXPECT_EQ(setAsidePath("-2").getAbsolutePath(), setAside.getAbsolutePath());
}

TEST_F(StateRestoreTest, FileIsSetAsideFromStateLeftInPlace)
{
   ASSERT_FALSE(writeStringToFile(statePath_.completeChildPath("other"), "other"));

   FilePath setAside = state::setAsideFile(statePath_, kContentsFile);
   EXPECT_EQ(setAsidePath().completeChildPath(kContentsFile).getAbsolutePath(), setAside.getAbsolutePath());
   EXPECT_EQ("first", readContents(setAsidePath()));
   EXPECT_FALSE(statePath_.completeChildPath(kContentsFile).exists());
   EXPECT_TRUE(statePath_.completeChildPath("other").exists());

   // a later one doesn't replace it
   writeState("second");
   ASSERT_FALSE(state::setAsideFile(statePath_, kContentsFile).isEmpty());
   EXPECT_EQ("first", readContents(setAsidePath()));
   EXPECT_EQ("second", readContents(setAsidePath("-2")));
}

TEST_F(StateRestoreTest, EnvironmentIsSavedInOneFormat)
{
   // saved by an earlier version of RStudio
   FilePath environment = statePath_.completeChildPath("environment");
   ASSERT_FALSE(writeStringToFile(environment, "older"));

   ASSERT_TRUE(state::saveMinimal(statePath_, "", "", true));

   EXPECT_TRUE(statePath_.completeChildPath("environment.rws").exists());
   EXPECT_FALSE(environment.exists());
   EXPECT_TRUE(state::setAsideSupersededEnvironment(statePath_).isEmpty());
}

TEST_F(StateRestoreTest, EnvironmentIsSavedByRWhenRwsFails)
{
   FilePath environment = statePath_.completeChildPath("environment");
   FilePath rwsEnvironment = statePath_.completeChildPath("environment.rws");

   // the workspace of an earlier suspend, which must not be the one restored
   ASSERT_FALSE(writeStringToFile(rwsEnvironment, "older"));

   ASSERT_FALSE(r::exec::executeString(R"EOF(
      local({
         env <- as.environment("tools:rstudio")
         env$.rs.testCompress <- env$.rs.rws.compress
         env$.rs.rws.compress <- function(...) "unknown"
      })
   )EOF"));

   bool saved = state::saveMinimal(statePath_, "", "", true);

   ASSERT_FALSE(r::exec::executeString(R"EOF(
      local({
         env <- as.environment("tools:rstudio")
         env$.rs.rws.compress <- env$.rs.testCompress
         rm(".rs.testCompress", envir = env)
      })
   )EOF"));

   EXPECT_TRUE(saved);
   EXPECT_TRUE(environment.exists());
   EXPECT_FALSE(rwsEnvironment.exists());
}

TEST_F(StateRestoreTest, SupersededEnvironmentIsSetAside)
{
   FilePath rwsEnvironment = statePath_.completeChildPath("environment.rws");
   ASSERT_FALSE(writeStringToFile(rwsEnvironment, "newer version"));
   EXPECT_TRUE(state::setAsideSupersededEnvironment(statePath_).isEmpty());
   EXPECT_TRUE(rwsEnvironment.exists());

   // An earlier version of RStudio resumes the session, doesn't find an
   // environment it knows of, and saves its own when it suspends
   FilePath environment = statePath_.completeChildPath("environment");
   ASSERT_FALSE(writeStringToFile(environment, "older version"));

   FilePath setAside = state::setAsideSupersededEnvironment(statePath_);
   EXPECT_EQ(setAsidePath().completeChildPath("environment.rws").getAbsolutePath(), setAside.getAbsolutePath());
   EXPECT_TRUE(setAside.exists());
   EXPECT_FALSE(rwsEnvironment.exists());
   EXPECT_TRUE(environment.exists());
}

TEST_F(StateRestoreTest, ExpiredSetAsideStateIsRemoved)
{
   const std::time_t kDay = 24 * 60 * 60;
   std::time_t now = std::time(nullptr);

   state::restoreStarted(statePath_);
   FilePath expired = state::setAsideUnfinishedRestore(statePath_);
   ASSERT_FALSE(expired.isEmpty());
   expired.setLastWriteTime(now - (state::kSetAsideStateMaxAgeDays + 1) * kDay);

   writeState("second");
   state::restoreStarted(statePath_);
   FilePath recent = state::setAsideUnfinishedRestore(statePath_);
   ASSERT_FALSE(recent.isEmpty());
   recent.setLastWriteTime(now - (state::kSetAsideStateMaxAgeDays - 1) * kDay);

   // state still in use is left alone, however old
   writeState("third");
   statePath_.setLastWriteTime(now - 2 * state::kSetAsideStateMaxAgeDays * kDay);

   // as is anything else in the directory, whatever its name
   FilePath other = root_.completeChildPath("other-unrestored");
   ASSERT_FALSE(writeStringToFile(other, "other"));
   other.setLastWriteTime(now - 2 * state::kSetAsideStateMaxAgeDays * kDay);

   state::removeExpiredSetAsideState(root_, statePath_.getFilename());

   EXPECT_FALSE(expired.exists());
   EXPECT_TRUE(recent.exists());
   EXPECT_TRUE(other.exists());
   EXPECT_EQ("third", readContents(statePath_));
}

TEST_F(StateRestoreTest, SavingStateClearsUnfinishedRestore)
{
   // the state is replaced by the save, so how an earlier restore of it went
   // no longer matters
   state::restoreStarted(statePath_);
   state::saveMinimal(statePath_, "", "", false);

   EXPECT_TRUE(state::setAsideUnfinishedRestore(statePath_).isEmpty());
   EXPECT_TRUE(statePath_.exists());
   EXPECT_FALSE(setAsidePath().exists());
}

} // namespace tests
} // namespace session
} // namespace r
} // namespace rstudio
