/*
 * SessionGitTests.cpp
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

#include <gtest/gtest.h>

#ifndef _WIN32
#include <unistd.h>
#endif

#include <git2.h>

#include <boost/algorithm/string.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <core/FileSerializer.hpp>

#include <session/SessionAiToolState.hpp>

#include "SessionGit.hpp"
#include "SessionLibGit2.hpp"

namespace rstudio {
namespace session {
namespace modules {
namespace git {
namespace {

using namespace core;

TEST(SessionGitTests, KeepsTheRenamedPairForItsNewPath)
{
   // two files staged in place of the one they came from (the directory
   // of its name is in the pathspec for it), the one without hunks first
   std::string whole =
         "diff --git a/foo b/foo/a.R\n"
         "similarity index 100%\n"
         "copy from foo\n"
         "copy to foo/a.R\n";
   std::string edited =
         "diff --git a/foo b/foo/z.R\n"
         "similarity index 77%\n"
         "rename from foo\n"
         "rename to foo/z.R\n"
         "index dbe1d57..3daa188 100644\n"
         "--- a/foo\n"
         "+++ b/foo/z.R\n"
         "@@ -2 +2 @@ a <- 1\n"
         "-b <- 2\n"
         "+b <- 20\n";

   EXPECT_EQ(renamedPairFor(whole + edited, "foo/z.R"), edited);
   EXPECT_EQ(renamedPairFor(whole + edited, "foo/a.R"), whole);
   EXPECT_EQ(renamedPairFor(edited + whole, "foo/z.R"), edited);

   // the path whole, not one ending the same
   EXPECT_EQ(renamedPairFor(whole + edited, "z.R"), whole + edited);

   // a path Git quotes (a double quote, a backslash, a tab) is matched as
   // Git prints it; one with a non-ASCII name is not quoted (core.quotepath
   // is off for this diff)
   std::string quoted =
         "diff --git \"a/foo\" \"b/foo/z\\\".R\"\n"
         "similarity index 77%\n"
         "rename from foo\n"
         "rename to \"foo/z\\\".R\"\n"
         "--- \"a/foo\"\n"
         "+++ \"b/foo/z\\\".R\"\n"
         "@@ -2 +2 @@ a <- 1\n"
         "-b <- 2\n"
         "+b <- 20\n";
   EXPECT_EQ(renamedPairFor(whole + quoted, "foo/z\".R"), quoted);
   std::string escaped = boost::algorithm::replace_all_copy(quoted, "z\\\".R", "z\\\\\\t\\001.R");
   EXPECT_EQ(renamedPairFor(whole + escaped, "foo/z\\\t\001.R"), escaped);
   std::string accented = boost::algorithm::replace_all_copy(edited, "z.R", "caf\xc3\xa9.R");
   EXPECT_EQ(renamedPairFor(whole + accented, "foo/caf\xc3\xa9.R"), accented);

   // one pair, or none for the path, stays as it is
   EXPECT_EQ(renamedPairFor(edited, "foo/a.R"), edited);
   EXPECT_EQ(renamedPairFor(whole + edited, "other.R"), whole + edited);
   EXPECT_EQ(renamedPairFor("", "foo/z.R"), "");
}

TEST(SessionGitTests, ParsesWorktreeListPorcelain)
{
   std::string output =
         "worktree /home/user/repo\n"
         "HEAD 0123456789abcdef0123456789abcdef01234567\n"
         "branch refs/heads/main\n"
         "\n"
         "worktree /home/user/repo/.worktrees/feature\n"
         "HEAD fedcba9876543210fedcba9876543210fedcba98\n"
         "branch refs/heads/feature/x\n"
         "locked reason with spaces\n"
         "\n"
         "worktree /home/user/detached\n"
         "HEAD 1111111111111111111111111111111111111111\n"
         "detached\n"
         "prunable gitdir file points to non-existent location\n"
         "\n";

   json::Array worktrees = parseWorktreeList(output);
   ASSERT_EQ(worktrees.getSize(), 3u);

   json::Object main = worktrees[0].getObject();
   EXPECT_EQ(main["path"].getString(), "/home/user/repo");
   EXPECT_EQ(main["head"].getString(), "01234567");
   EXPECT_EQ(main["branch"].getString(), "main");
   EXPECT_TRUE(main["is_main"].getBool());
   EXPECT_FALSE(main["detached"].getBool());
   EXPECT_FALSE(main["locked"].getBool());

   json::Object feature = worktrees[1].getObject();
   EXPECT_EQ(feature["path"].getString(), "/home/user/repo/.worktrees/feature");
   EXPECT_EQ(feature["branch"].getString(), "feature/x");
   EXPECT_FALSE(feature["is_main"].getBool());
   EXPECT_TRUE(feature["locked"].getBool());
   EXPECT_FALSE(feature["prunable"].getBool());

   json::Object detached = worktrees[2].getObject();
   EXPECT_EQ(detached["branch"].getString(), "");
   EXPECT_EQ(detached["head"].getString(), "11111111");
   EXPECT_TRUE(detached["detached"].getBool());
   EXPECT_TRUE(detached["prunable"].getBool());
}

TEST(SessionGitTests, ParsesBareAndCrlfWorktreeList)
{
   // a bare repository lists itself first, and Windows git may emit CRLF
   std::string output =
         "worktree C:/repo.git\r\n"
         "bare\r\n"
         "\r\n"
         "worktree C:/repo\r\n"
         "HEAD 0123456789abcdef0123456789abcdef01234567\r\n"
         "branch refs/heads/main\r\n";

   json::Array worktrees = parseWorktreeList(output);
   ASSERT_EQ(worktrees.getSize(), 2u);
   EXPECT_TRUE(worktrees[0].getObject()["bare"].getBool());
   EXPECT_EQ(worktrees[1].getObject()["path"].getString(), "C:/repo");
   EXPECT_EQ(worktrees[1].getObject()["branch"].getString(), "main");
}

TEST(SessionGitTests, ParsesEmptyWorktreeList)
{
   EXPECT_TRUE(parseWorktreeList("").isEmpty());
   EXPECT_TRUE(parseWorktreeList("\n\n").isEmpty());
}

// A repository for augmentGitIgnore() to work on. It is made with libgit2, so
// that making it doesn't depend on the version of the git that is installed.
class AugmentGitIgnoreTest : public ::testing::Test
{
protected:
   static void SetUpTestSuite()
   {
      git_libgit2_init();
   }

   void SetUp() override
   {
      FilePath::tempFilePath(repoDir_);
      repoDir_.ensureDirectory();
      gitIgnore_ = repoDir_.completeChildPath(".gitignore");

      git_repository* repo = nullptr;
      ASSERT_EQ(git_repository_init(&repo, repoDir_.getAbsolutePath().c_str(), 0), 0);
      git_repository_free(repo);

      // the global ignore rules of whoever runs the tests would otherwise
      // decide what is ignored here
      FilePath excludes = repoDir_.completeChildPath(".git/info/no-excludes");
      ASSERT_FALSE(writeStringToFile(excludes, ""));
      setConfig({{"core.excludesfile", excludes.getAbsolutePath()}});
   }

   void TearDown() override
   {
      repoDir_.removeIfExists();
   }

   void setConfig(const std::vector<std::pair<std::string, std::string>>& entries)
   {
      git_repository* repo = nullptr;
      ASSERT_EQ(git_repository_open(&repo, repoDir_.getAbsolutePath().c_str()), 0);
      git_config* config = nullptr;
      ASSERT_EQ(git_repository_config(&config, repo), 0);
      for (const auto& entry : entries)
         EXPECT_EQ(git_config_set_string(config, entry.first.c_str(), entry.second.c_str()), 0);
      git_config_free(config);
      git_repository_free(repo);
   }

   // Marks the repository as using a repository format extension, the way git
   // does (extensions need repository format version 1). libgit2 refuses to
   // open a repository with an extension it doesn't support.
   void useExtension(const std::string& name, const std::string& value)
   {
      setConfig({{"core.repositoryformatversion", "1"},
                 {"extensions." + name, value}});
      ASSERT_FALSE(libgit2::Git(repoDir_).isOpen());
   }

   // Makes the repository a partial clone ('git clone --filter=...'), which
   // libgit2 doesn't open. Returns whether git reads it, which takes a git that
   // is installed and that knows about partial clones.
   bool usePartialClone()
   {
      useExtension("partialclone", "origin");
      return isGitDirectory(repoDir_);
   }

   // The contents of .gitignore, with the line endings of any platform.
   std::string gitIgnore()
   {
      std::string contents;
      EXPECT_FALSE(readStringFromFile(gitIgnore_, &contents));
      boost::algorithm::replace_all(contents, "\r\n", "\n");
      return contents;
   }

   FilePath repoDir_;
   FilePath gitIgnore_;
};

TEST_F(AugmentGitIgnoreTest, AppendsMissingEntryOnce)
{
   ASSERT_FALSE(writeStringToFile(gitIgnore_, "*.log\n"));

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(), "*.log\n.Rproj.user\n");
}

// https://github.com/rstudio/rstudio/issues/19956
//
// A partial clone ('git clone --filter=...') is a repository that git reads
// and libgit2 doesn't, whichever versions of the two are in use.
TEST_F(AugmentGitIgnoreTest, LeavesIgnoredEntryAloneWhenLibGit2CannotOpenRepository)
{
   if (!usePartialClone())
      GTEST_SKIP() << "git is not available, or doesn't read partial clones";

   // ignored by name, as RStudio writes it, or by a broader rule
   for (const std::string rules : {".Rproj.user\n", ".Rproj.*\n"})
   {
      ASSERT_FALSE(writeStringToFile(gitIgnore_, rules));

      EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
      EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

      EXPECT_EQ(gitIgnore(), rules);
   }
}

TEST_F(AugmentGitIgnoreTest, LeavesTrackedIgnoredEntryAloneWhenLibGit2CannotOpenRepository)
{
   // a file in .Rproj.user that was committed before the directory was
   // ignored. git doesn't report a path with tracked files as ignored unless
   // it is asked about the rules alone, which is what libgit2 goes by
   FilePath tracked = repoDir_.completeChildPath(".Rproj.user/keep");
   ASSERT_FALSE(tracked.getParent().ensureDirectory());
   ASSERT_FALSE(writeStringToFile(tracked, ""));

   git_repository* repo = nullptr;
   ASSERT_EQ(git_repository_open(&repo, repoDir_.getAbsolutePath().c_str()), 0);
   git_index* index = nullptr;
   ASSERT_EQ(git_repository_index(&index, repo), 0);
   EXPECT_EQ(git_index_add_bypath(index, ".Rproj.user/keep"), 0);
   EXPECT_EQ(git_index_write(index), 0);
   git_index_free(index);
   git_repository_free(repo);

   if (!usePartialClone())
      GTEST_SKIP() << "git is not available, or doesn't read partial clones";

   ASSERT_FALSE(writeStringToFile(gitIgnore_, ".Rproj.user\n"));

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(), ".Rproj.user\n");
}

TEST_F(AugmentGitIgnoreTest, AppendsMissingEntryOnceWhenLibGit2CannotOpenRepository)
{
   if (!usePartialClone())
      GTEST_SKIP() << "git is not available, or doesn't read partial clones";

   ASSERT_FALSE(writeStringToFile(gitIgnore_, "*.log\n"));

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(), "*.log\n.Rproj.user\n");
}

TEST_F(AugmentGitIgnoreTest, CreatesFileWhenLibGit2CannotOpenRepository)
{
   // both Posit Assistant state directories exist, and the repository already
   // ignores one of them without a .gitignore
   ASSERT_FALSE(repoDir_.completeChildPath(kPositAssistantStateDir).ensureDirectory());
   ASSERT_FALSE(repoDir_.completeChildPath(kPositAssistantStateDirLegacy).ensureDirectory());
   ASSERT_FALSE(writeStringToFile(repoDir_.completeChildPath(".git/info/exclude"),
                                  std::string(kPositAssistantStateDirLegacy) + "\n"));

   if (!usePartialClone())
      GTEST_SKIP() << "git is not available, or doesn't read partial clones";

   ASSERT_FALSE(gitIgnore_.exists());

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(),
             std::string(".Rproj.user\n.Rhistory\n.RData\n.Ruserdata\n") + kPositAssistantStateDir + "\n");
}

TEST_F(AugmentGitIgnoreTest, LeavesFileAloneWhenRepositoryCannotBeRead)
{
   // neither libgit2 nor git reads a repository with an extension that
   // doesn't exist, so neither can say what is ignored in it
   useExtension("rstudiotest", "true");
   ASSERT_FALSE(writeStringToFile(gitIgnore_, "*.log\n"));

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(), "*.log\n");
}

#ifndef _WIN32

TEST_F(AugmentGitIgnoreTest, AppendsMissingEntryWhenAnotherCannotBeChecked)
{
   if (!usePartialClone())
      GTEST_SKIP() << "git is not available, or doesn't read partial clones";

   // a Posit Assistant state directory that is reached through a symlink:
   // git doesn't say whether a path beyond one is ignored
   FilePath elsewhere;
   FilePath::tempFilePath(elsewhere);
   ASSERT_FALSE(elsewhere.completeChildPath("assistant").ensureDirectory());
   ASSERT_EQ(::symlink(elsewhere.getAbsolutePath().c_str(),
                       repoDir_.completeChildPath(".posit").getAbsolutePath().c_str()),
             0);

   ASSERT_FALSE(writeStringToFile(gitIgnore_, "*.log\n"));

   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));
   EXPECT_FALSE(augmentGitIgnore(gitIgnore_));

   EXPECT_EQ(gitIgnore(), "*.log\n.Rproj.user\n");

   elsewhere.removeIfExists();
}

#endif

} // anonymous namespace
} // namespace git
} // namespace modules
} // namespace session
} // namespace rstudio
