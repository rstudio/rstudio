/*
 * SessionClientStateTests.cpp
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

#include <r/session/RClientState.hpp>

#include <ctime>

#ifndef _WIN32
# include <sys/stat.h>
# include <unistd.h>
#endif

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>

#include <core/FileSerializer.hpp>
#include <core/tests/ScratchDir.hpp>

using namespace rstudio::core;
using rstudio::core::tests::scratchDir;

namespace rstudio {
namespace r {
namespace session {
namespace tests {

// Each commit replaces the state files in place of wiping the directories
// first, then removes the files that are no longer part of the state.
TEST(ClientStateTest, CommitRemovesStateThatIsNoLongerPresent)
{
   FilePath stateDir = scratchDir();
   FilePath projectStateDir = scratchDir();

   ClientState& state = clientState();
   state.clear();
   state.putPersistent("layout", "width", json::Value(100));
   state.putTemporary("editor", "cursor", json::Value(1));
   state.putProjectPersistent("build", "target", json::Value(std::string("all")));
   ASSERT_FALSE(state.commit(ClientStateCommitAll, stateDir, projectStateDir));

   EXPECT_TRUE(stateDir.completePath("layout.persistent").exists());
   EXPECT_TRUE(stateDir.completePath("editor.temporary").exists());
   EXPECT_TRUE(projectStateDir.completePath("build.pper").exists());

   // left over from an earlier version of the state
   ASSERT_FALSE(writeStringToFile(stateDir.completePath("old.persistent"), "{}"));

   // committing only the persistent state drops the temporary state
   ASSERT_FALSE(state.commit(ClientStateCommitPersistentOnly, stateDir, projectStateDir));

   EXPECT_TRUE(stateDir.completePath("layout.persistent").exists());
   EXPECT_TRUE(projectStateDir.completePath("build.pper").exists());
   EXPECT_FALSE(stateDir.completePath("editor.temporary").exists());
   EXPECT_FALSE(stateDir.completePath("old.persistent").exists());

   // and what was committed restores
   state.clear();
   ASSERT_FALSE(state.restore(stateDir, projectStateDir));
   EXPECT_EQ(100, state.getPersistent("layout", "width").getInt());
   EXPECT_EQ("all", state.getProjectPersistent("build", "target").getString());

   state.clear();
   stateDir.remove();
   projectStateDir.remove();
}

namespace {

const std::time_t kBackdateSeconds = 60 * 60;

// Writing a file again replaces it, so a file made to look old that still
// looks old afterwards wasn't written.
void backdate(const FilePath& file)
{
   file.setLastWriteTime(std::time(nullptr) - kBackdateSeconds);
}

bool isRewritten(const FilePath& file)
{
   // a file that is gone wasn't left alone either
   std::time_t lastWriteTime = 0;
   EXPECT_FALSE(file.getLastWriteTime(lastWriteTime)) << file.getAbsolutePath();
   return std::time(nullptr) - lastWriteTime < kBackdateSeconds / 2;
}

// The state the tests below start from: two scopes of each kind, committed.
class ClientStateChangesTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      stateDir_ = scratchDir();
      projectStateDir_ = scratchDir();

      layoutFile_ = stateDir_.completePath("layout.persistent");
      historyFile_ = stateDir_.completePath("history.persistent");
      buildFile_ = projectStateDir_.completePath("build.pper");
      tabsFile_ = projectStateDir_.completePath("tabs.pper");

      ClientState& state = clientState();
      state.clear();
      state.putPersistent("layout", "width", json::Value(100));
      state.putPersistent("layout", "height", json::Value(50));
      state.putPersistent("history", "size", json::Value(5));
      state.putProjectPersistent("build", "target", json::Value(std::string("all")));
      state.putProjectPersistent("tabs", "active", json::Value(1));
      ASSERT_FALSE(state.commit(ClientStateCommitPersistentOnly, stateDir_, projectStateDir_));

      for (const FilePath& file : { layoutFile_, historyFile_, buildFile_, tabsFile_ })
      {
         ASSERT_TRUE(file.exists());
         backdate(file);
      }
   }

   void TearDown() override
   {
      clientState().clear();
      stateDir_.removeIfExists();
      projectStateDir_.removeIfExists();
   }

   Error commitChanges()
   {
      return clientState().commit(ClientStateCommitPersistentChanges, stateDir_, projectStateDir_);
   }

   FilePath stateDir_;
   FilePath projectStateDir_;
   FilePath layoutFile_;
   FilePath historyFile_;
   FilePath buildFile_;
   FilePath tabsFile_;
};

} // anonymous namespace

// The commit that follows each set_client_state request writes the scopes the
// request changed, not the whole state.
TEST_F(ClientStateChangesTest, WritesOnlyChangedScopes)
{
   ClientState& state = clientState();
   state.putPersistent("layout", "width", json::Value(200));
   state.putProjectPersistent("tabs", "active", json::Value(2));
   ASSERT_FALSE(commitChanges());

   EXPECT_TRUE(isRewritten(layoutFile_));
   EXPECT_FALSE(isRewritten(historyFile_));
   EXPECT_FALSE(isRewritten(buildFile_));
   EXPECT_TRUE(isRewritten(tabsFile_));

   // a scope stays written until it changes again
   backdate(layoutFile_);
   backdate(tabsFile_);
   ASSERT_FALSE(commitChanges());
   EXPECT_FALSE(isRewritten(layoutFile_));
   EXPECT_FALSE(isRewritten(tabsFile_));

   state.clear();
   ASSERT_FALSE(state.restore(stateDir_, projectStateDir_));
   EXPECT_EQ(200, state.getPersistent("layout", "width").getInt());
   EXPECT_EQ(50, state.getPersistent("layout", "height").getInt());
   EXPECT_EQ(5, state.getPersistent("history", "size").getInt());
   EXPECT_EQ("all", state.getProjectPersistent("build", "target").getString());
   EXPECT_EQ(2, state.getProjectPersistent("tabs", "active").getInt());
}

// A value sent again unchanged, or state that is only temporary, leaves
// nothing to write.
TEST_F(ClientStateChangesTest, WritesNothingWhenNothingPersistentChanged)
{
   ClientState& state = clientState();
   state.putPersistent("layout", "width", json::Value(100));
   state.putProjectPersistent("tabs", "active", json::Value(1));
   state.putTemporary("editor", "cursor", json::Value(1));
   ASSERT_FALSE(commitChanges());

   EXPECT_FALSE(isRewritten(layoutFile_));
   EXPECT_FALSE(isRewritten(historyFile_));
   EXPECT_FALSE(isRewritten(buildFile_));
   EXPECT_FALSE(isRewritten(tabsFile_));

   // the temporary state is dropped, as ClientStateCommitPersistentOnly does
   EXPECT_FALSE(stateDir_.completePath("editor.temporary").exists());
   json::Object current;
   state.currentState(&current);
   EXPECT_FALSE(current.hasMember("editor"));
}

TEST_F(ClientStateChangesTest, WritesNewScopes)
{
   ClientState& state = clientState();
   state.putPersistent("plots", "zoom", json::Value(2));
   state.putProjectPersistent("vcs", "branch", json::Value(std::string("main")));
   ASSERT_FALSE(commitChanges());

   EXPECT_TRUE(stateDir_.completePath("plots.persistent").exists());
   EXPECT_TRUE(projectStateDir_.completePath("vcs.pper").exists());
   EXPECT_FALSE(isRewritten(layoutFile_));
   EXPECT_FALSE(isRewritten(buildFile_));
}

// The directories aren't listed, so what doesn't belong there waits for the
// next complete commit (a suspend or a quit).
TEST_F(ClientStateChangesTest, LeavesOtherFilesForACompleteCommit)
{
   FilePath other = stateDir_.completePath("old.persistent");
   ASSERT_FALSE(writeStringToFile(other, "{}"));

   ClientState& state = clientState();
   state.putPersistent("layout", "width", json::Value(200));
   ASSERT_FALSE(commitChanges());
   EXPECT_TRUE(other.exists());

   ASSERT_FALSE(state.commit(ClientStateCommitPersistentOnly, stateDir_, projectStateDir_));
   EXPECT_FALSE(other.exists());
   EXPECT_TRUE(isRewritten(historyFile_));
}

// After a commit that wrote the temporary state (a suspend that the session
// outlived), the files for it have to go, which takes a complete commit.
TEST_F(ClientStateChangesTest, RemovesTemporaryStateWrittenByCommitAll)
{
   ClientState& state = clientState();
   state.putTemporary("editor", "cursor", json::Value(1));
   ASSERT_FALSE(state.commit(ClientStateCommitAll, stateDir_, projectStateDir_));
   ASSERT_TRUE(stateDir_.completePath("editor.temporary").exists());

   ASSERT_FALSE(commitChanges());
   EXPECT_FALSE(stateDir_.completePath("editor.temporary").exists());
   EXPECT_TRUE(layoutFile_.exists());
}

#ifndef _WIN32

// A file that a complete commit couldn't remove (here from a directory that
// can't be written to; on Windows, one that another program has open) is
// still to be removed, so the next commit is a complete one as well.
TEST_F(ClientStateChangesTest, RetriesRemovalThatFailed)
{
   if (::geteuid() == 0)
      GTEST_SKIP() << "root ignores directory permissions";

   FilePath temporary = stateDir_.completePath("editor.temporary");
   ASSERT_FALSE(writeStringToFile(temporary, "{ \"cursor\": 1 }"));

   ClientState& state = clientState();
   ASSERT_EQ(0, ::chmod(stateDir_.getAbsolutePath().c_str(), 0500));
   Error error = state.commit(ClientStateCommitPersistentOnly, stateDir_, projectStateDir_);
   ASSERT_EQ(0, ::chmod(stateDir_.getAbsolutePath().c_str(), 0700));
   ASSERT_FALSE(error);
   ASSERT_TRUE(temporary.exists());

   ASSERT_FALSE(commitChanges());
   EXPECT_FALSE(temporary.exists());
}

#endif

// Nothing is known about the directories of a state that was just restored,
// e.g. whether a suspended session left temporary state there.
TEST_F(ClientStateChangesTest, FirstCommitAfterRestoreIsComplete)
{
   FilePath temporary = stateDir_.completePath("editor.temporary");
   ASSERT_FALSE(writeStringToFile(temporary, "{ \"cursor\": 1 }"));

   ClientState& state = clientState();
   ASSERT_FALSE(state.restore(stateDir_, projectStateDir_));
   ASSERT_FALSE(commitChanges());

   EXPECT_FALSE(temporary.exists());
   EXPECT_TRUE(isRewritten(layoutFile_));
   EXPECT_TRUE(isRewritten(buildFile_));
}

TEST_F(ClientStateChangesTest, CommitToOtherDirectoriesIsComplete)
{
   FilePath otherStateDir = scratchDir();
   FilePath otherProjectStateDir = scratchDir();

   ClientState& state = clientState();
   ASSERT_FALSE(state.commit(ClientStateCommitPersistentChanges, otherStateDir, otherProjectStateDir));

   EXPECT_TRUE(otherStateDir.completePath("layout.persistent").exists());
   EXPECT_TRUE(otherStateDir.completePath("history.persistent").exists());
   EXPECT_TRUE(otherProjectStateDir.completePath("build.pper").exists());
   EXPECT_TRUE(otherProjectStateDir.completePath("tabs.pper").exists());

   otherStateDir.remove();
   otherProjectStateDir.remove();
}

// A scope whose file can't be replaced (here a directory is in its place; on
// Windows, typically another program has the file open) is that file's
// problem: the other changes are written, nothing else is, and the scope is
// written once it can be.
TEST_F(ClientStateChangesTest, KeepsScopeThatCouldNotBeWritten)
{
   ASSERT_FALSE(layoutFile_.remove());
   ASSERT_FALSE(layoutFile_.ensureDirectory());

   ClientState& state = clientState();
   state.putPersistent("layout", "width", json::Value(200));
   state.putPersistent("history", "size", json::Value(6));
   ASSERT_FALSE(commitChanges());

   EXPECT_TRUE(layoutFile_.isDirectory());
   EXPECT_TRUE(isRewritten(historyFile_));
   EXPECT_FALSE(isRewritten(buildFile_));
   EXPECT_FALSE(isRewritten(tabsFile_));

   ASSERT_FALSE(layoutFile_.remove());
   backdate(historyFile_);
   ASSERT_FALSE(commitChanges());

   EXPECT_TRUE(layoutFile_.isRegularFile());
   EXPECT_FALSE(isRewritten(historyFile_));

   state.clear();
   ASSERT_FALSE(state.restore(stateDir_, projectStateDir_));
   EXPECT_EQ(200, state.getPersistent("layout", "width").getInt());
}

// e.g. .Rproj.user removed by 'git clean' while the session runs: the scope
// that changed can't be written on its own, and the rest is gone as well.
TEST_F(ClientStateChangesTest, RecoversWhenDirectoryWasRemoved)
{
   ASSERT_FALSE(projectStateDir_.remove());

   ClientState& state = clientState();
   state.putProjectPersistent("tabs", "active", json::Value(2));
   ASSERT_FALSE(commitChanges());

   EXPECT_TRUE(buildFile_.exists());
   EXPECT_TRUE(tabsFile_.exists());

   state.clear();
   ASSERT_FALSE(state.restore(stateDir_, projectStateDir_));
   EXPECT_EQ("all", state.getProjectPersistent("build", "target").getString());
   EXPECT_EQ(2, state.getProjectPersistent("tabs", "active").getInt());
}

} // namespace tests
} // namespace session
} // namespace r
} // namespace rstudio
