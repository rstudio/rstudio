/*
 * SessionListsTests.cpp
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

#include <list>
#include <string>
#include <vector>

#include <boost/shared_ptr.hpp>

#include <core/FileSerializer.hpp>
#include <core/collection/MruList.hpp>
#include <shared_core/FilePath.hpp>
#include <session/SessionConstants.hpp>

#include "SessionLists.hpp"

namespace rstudio {
namespace session {
namespace modules {
namespace lists {
namespace {

using core::FilePath;

const char kSep = kProjectNameSepChar;

std::string withName(const std::string& path, const std::string& name)
{
   return path + kSep + name;
}

#ifdef _WIN32
FilePath fakeHome()
{
   return FilePath("C:/Users/test");
}
#else
FilePath fakeHome()
{
   return FilePath("/home/test");
}
#endif

TEST(SessionListsTest, SplitEntry_PathOnly)
{
   auto parts = detail::splitProjectMruEntry("/home/test/foo/foo.Rproj");
   EXPECT_EQ("/home/test/foo/foo.Rproj", parts.first);
   EXPECT_EQ("", parts.second);
}

TEST(SessionListsTest, SplitEntry_PathWithName)
{
   auto parts = detail::splitProjectMruEntry(withName("/home/test/foo/foo.Rproj", "My Project"));
   EXPECT_EQ("/home/test/foo/foo.Rproj", parts.first);
   EXPECT_EQ("My Project", parts.second);
}

TEST(SessionListsTest, SplitEntry_Empty)
{
   auto parts = detail::splitProjectMruEntry("");
   EXPECT_EQ("", parts.first);
   EXPECT_EQ("", parts.second);
}

TEST(SessionListsTest, JoinEntry_NoName)
{
   EXPECT_EQ("/home/test/foo/foo.Rproj",
             detail::joinProjectMruEntry("/home/test/foo/foo.Rproj", ""));
}

TEST(SessionListsTest, JoinEntry_WithName)
{
   EXPECT_EQ(withName("/home/test/foo/foo.Rproj", "My Project"),
             detail::joinProjectMruEntry("/home/test/foo/foo.Rproj", "My Project"));
}

TEST(SessionListsTest, SplitJoin_RoundTrips)
{
   const std::string entries[] = {
      "/home/test/foo/foo.Rproj",
      withName("/home/test/foo/foo.Rproj", "Display Name"),
      "",
   };

   for (const std::string& entry : entries)
   {
      auto parts = detail::splitProjectMruEntry(entry);
      EXPECT_EQ(entry, detail::joinProjectMruEntry(parts.first, parts.second));
   }
}

TEST(SessionListsTest, Canonicalize_ResolvesTildePath)
{
   FilePath home = fakeHome();
   std::string aliased = "~/foo/foo.Rproj";
   std::string canonical = detail::canonicalizeProjectMruEntry(aliased, home);

   // After canonicalize, the path is no longer aliased.
   EXPECT_FALSE(FilePath::isAliasedPath(detail::splitProjectMruEntry(canonical).first));

   // Aliasing the canonical form against the same home returns the
   // original aliased entry, so the transformation is reversible.
   EXPECT_EQ(aliased, detail::aliasProjectMruEntry(canonical, home));
}

TEST(SessionListsTest, Canonicalize_PreservesProjectName)
{
   FilePath home = fakeHome();
   std::string entry = withName("~/foo/foo.Rproj", "My Project");
   std::string canonical = detail::canonicalizeProjectMruEntry(entry, home);

   auto parts = detail::splitProjectMruEntry(canonical);
   EXPECT_FALSE(FilePath::isAliasedPath(parts.first));
   EXPECT_EQ("My Project", parts.second);
}

TEST(SessionListsTest, Canonicalize_PreservesPathsOutsideHome)
{
#ifdef _WIN32
   const std::string outside = "D:/projects/foo/foo.Rproj";
#else
   const std::string outside = "/opt/projects/foo/foo.Rproj";
#endif
   FilePath home = fakeHome();
   std::string canonical = detail::canonicalizeProjectMruEntry(outside, home);
   EXPECT_EQ(outside, detail::splitProjectMruEntry(canonical).first);
}

TEST(SessionListsTest, Canonicalize_PassesThroughEmpty)
{
   FilePath home = fakeHome();
   EXPECT_EQ("", detail::canonicalizeProjectMruEntry("", home));
}

TEST(SessionListsTest, Canonicalize_AliasedAndAbsoluteMatch)
{
   // Same project recorded both ways should produce the same canonical form
   // so the dedup pass in normalizeProjectMru collapses them.
   FilePath home = fakeHome();
   std::string aliased = "~/foo/foo.Rproj";
   std::string absolute = home.getAbsolutePath() + "/foo/foo.Rproj";

   EXPECT_EQ(detail::canonicalizeProjectMruEntry(aliased, home),
             detail::canonicalizeProjectMruEntry(absolute, home));
}

#ifdef _WIN32
TEST(SessionListsTest, Canonicalize_NormalizesWindowsSeparators)
{
   // The same project with native vs. generic separators must canonicalize
   // identically -- this is what the dedup pass relies on for the duplicate
   // entries reported in rstudio/rstudio#17225 on Windows.
   FilePath home = fakeHome();
   std::string native = "C:\\Users\\test\\foo\\foo.Rproj";
   std::string generic = "C:/Users/test/foo/foo.Rproj";

   EXPECT_EQ(detail::canonicalizeProjectMruEntry(native, home),
             detail::canonicalizeProjectMruEntry(generic, home));
}
#endif

TEST(SessionListsTest, Alias_RewritesPathsInsideHome)
{
   FilePath home = fakeHome();
   std::string absolute = home.getAbsolutePath() + "/foo/foo.Rproj";
   std::string aliased = detail::aliasProjectMruEntry(absolute, home);
   EXPECT_EQ("~/foo/foo.Rproj", aliased);
}

TEST(SessionListsTest, Alias_PreservesProjectName)
{
   FilePath home = fakeHome();
   std::string entry = withName(home.getAbsolutePath() + "/foo/foo.Rproj", "My Project");
   std::string aliased = detail::aliasProjectMruEntry(entry, home);
   EXPECT_EQ(withName("~/foo/foo.Rproj", "My Project"), aliased);
}

TEST(SessionListsTest, Alias_PassesThroughExternalPaths)
{
#ifdef _WIN32
   const std::string outside = "D:/projects/foo/foo.Rproj";
#else
   const std::string outside = "/opt/projects/foo/foo.Rproj";
#endif
   FilePath home = fakeHome();
   EXPECT_EQ(outside, detail::aliasProjectMruEntry(outside, home));
}

TEST(SessionListsTest, Alias_PassesThroughAlreadyAliased)
{
   FilePath home = fakeHome();
   EXPECT_EQ("~/foo", detail::aliasProjectMruEntry("~/foo", home));
}

// The spellings of one project that can be found in a list: aliased, absolute, and
// absolute but not normalized
std::vector<std::string> spellingsOf(const std::string& homeRelativePath, const FilePath& home)
{
   return {
      "~/" + homeRelativePath,
      home.getAbsolutePath() + "/" + homeRelativePath,
      home.getAbsolutePath() + "/other/../" + homeRelativePath,
   };
}

TEST(SessionListsTest, Stored_PathsInsideHomeHaveOneSpelling)
{
   FilePath home = fakeHome();
#ifdef _WIN32
   const std::string expected = home.getAbsolutePath() + "/foo/foo.Rproj";
#else
   const std::string expected = "~/foo/foo.Rproj";
#endif
   for (const std::string& path : spellingsOf("foo/foo.Rproj", home))
   {
      EXPECT_EQ(expected, detail::storedProjectMruEntry(path, home));
      EXPECT_EQ(withName(expected, "My Project"),
                detail::storedProjectMruEntry(withName(path, "My Project"), home));
   }
}

#ifndef _WIN32
TEST(SessionListsTest, Stored_EntryResolvesUnderAnotherHomePath)
{
   // the session and the host have the same home directory mounted at different paths
   FilePath sessionHome = fakeHome();
   FilePath hostHome = sessionHome.getParent().completeChildPath("other");
   std::string absolute = sessionHome.completeChildPath("foo/foo.Rproj").getAbsolutePath();

   std::string stored = detail::storedProjectMruEntry(absolute, sessionHome);
   EXPECT_EQ(hostHome.completeChildPath("foo/foo.Rproj").getAbsolutePath(),
             FilePath::resolveAliasedPath(stored, hostHome).getAbsolutePath());
}
#endif

TEST(SessionListsTest, Stored_PathsOutsideHomeAreAbsolute)
{
#ifdef _WIN32
   const std::string outside = "D:/projects/foo/foo.Rproj";
#else
   const std::string outside = "/opt/projects/foo/foo.Rproj";
#endif
   EXPECT_EQ(outside, detail::storedProjectMruEntry(outside, fakeHome()));
}

TEST(SessionListsTest, StoredEntries_ListsEachProjectOnce)
{
   FilePath home = fakeHome();
   std::string absoluteFoo = home.getAbsolutePath() + "/foo/foo.Rproj";
   std::string absoluteBar = home.getAbsolutePath() + "/bar/bar.Rproj";
#ifdef _WIN32
   const std::string storedFoo = absoluteFoo;
   const std::string storedBar = absoluteBar;
#else
   const std::string storedFoo = "~/foo/foo.Rproj";
   const std::string storedBar = "~/bar/bar.Rproj";
#endif

   std::list<std::string> entries = {
      withName(absoluteFoo, "First"),
      "~/bar/bar.Rproj",
      withName("~/foo/foo.Rproj", "Second"),
      absoluteBar,
   };
   std::list<std::string> expected = {withName(storedFoo, "First"), storedBar};
   EXPECT_EQ(expected, detail::storedProjectMruEntries(entries, home));

   // converting a stored list changes nothing, so it's only rewritten once
   EXPECT_EQ(expected, detail::storedProjectMruEntries(expected, home));
}

TEST(SessionListsTest, StoredEntries_AreKeptWhenHomeIsEmpty)
{
   std::string home = fakeHome().getAbsolutePath();
   std::list<std::string> entries = {
      withName(home + "/foo/foo.Rproj", "My Project"),
      home + "/bar/bar.Rproj",
      withName("~/baz/baz.Rproj", "Other Project"),
      "~/qux/qux.Rproj",
   };
   EXPECT_EQ(entries, detail::storedProjectMruEntries(entries, FilePath()));

   for (const std::string& entry : entries)
      EXPECT_EQ(entry, detail::projectMruEntryForClient(entry, FilePath(), FilePath()));
}

#ifndef _WIN32
TEST(SessionListsTest, Client_TildeIsTheSessionHomeAndInTheListItIsHome)
{
   // a session with R_USER set, which shares its list with sessions that don't have it
   FilePath listHome = fakeHome();
   FilePath sessionHome("/scratch/test");

   struct
   {
      std::string client;
      std::string stored;
   } cases[] = {
      { "~/foo/foo.Rproj", "/scratch/test/foo/foo.Rproj" },
      { "/home/test/foo/foo.Rproj", "~/foo/foo.Rproj" },
      { "/opt/projects/foo/foo.Rproj", "/opt/projects/foo/foo.Rproj" },
   };

   for (const auto& test : cases)
   {
      std::string client = withName(test.client, "My Project");
      std::string stored = withName(test.stored, "My Project");
      EXPECT_EQ(stored, detail::projectMruEntryFromClient(client, sessionHome, listHome));
      EXPECT_EQ(client, detail::projectMruEntryForClient(stored, sessionHome, listHome));
   }
}
#endif

// A list file that another session rewrote, in its own spelling, while this one runs
class ProjectMruListTest : public testing::Test
{
protected:
   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(".list", file_));
   }

   void TearDown() override
   {
      ASSERT_FALSE(file_.removeIfExists());
   }

   boost::shared_ptr<core::collection::MruList> readListWith(const std::list<std::string>& entries)
   {
      EXPECT_FALSE(core::writeCollectionToFile<std::list<std::string>>(
         file_, entries, core::stringifyString));

      auto list = detail::projectMruList(file_, 15, fakeHome());
      EXPECT_FALSE(list->initialize());
      return list;
   }

   std::string stored(const std::string& path)
   {
      return detail::storedProjectMruEntry(path, fakeHome());
   }

   FilePath file_;
};

TEST_F(ProjectMruListTest, FindsEntriesInAnySpelling)
{
   std::string bar = stored("~/bar/bar.Rproj");
   std::string foo = stored("~/foo/foo.Rproj");

   for (const std::string& path : spellingsOf("foo/foo.Rproj", fakeHome()))
   {
      std::list<std::string> entries = {"~/bar/bar.Rproj", withName(path, "My Project")};

      // opening the project moves it to the front
      auto list = readListWith(entries);
      list->prepend(withName(foo, "My Project"));
      EXPECT_EQ((std::list<std::string>{withName(foo, "My Project"), bar}), list->contents());

      // renaming
      list = readListWith(entries);
      list->updateExtraData(withName(foo, "New Name"));
      EXPECT_EQ((std::list<std::string>{bar, withName(foo, "New Name")}), list->contents());

      // removing
      list = readListWith(entries);
      list->remove(foo);
      EXPECT_EQ(std::list<std::string>{bar}, list->contents());
   }
}

} // anonymous namespace
} // namespace lists
} // namespace modules
} // namespace session
} // namespace rstudio
