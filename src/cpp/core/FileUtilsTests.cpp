/*
 * FileUtilsTests.cpp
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

#include <core/FileUtils.hpp>

#include <string>
#include <vector>

#include <gtest/gtest.h>

#include <shared_core/FilePath.hpp>

namespace rstudio {
namespace core {
namespace file_utils {
namespace tests {

TEST(FileUtilsTest, FirstUnusedPath)
{
   FilePath root;
   ASSERT_FALSE(FilePath::tempFilePath(root));
   ASSERT_FALSE(root.ensureDirectory());

   // an unused path is returned as is
   FilePath path = root.completeChildPath("state.json");
   EXPECT_EQ(path.getAbsolutePath(), firstUnusedPath(path).getAbsolutePath());

   // the number goes after the whole file name, and skips anything in the way
   ASSERT_FALSE(path.ensureFile());
   EXPECT_EQ("state.json-2", firstUnusedPath(path).getFilename());
   ASSERT_FALSE(root.completeChildPath("state.json-2").ensureDirectory());
   EXPECT_EQ("state.json-3", firstUnusedPath(path).getFilename());

   EXPECT_FALSE(root.removeIfExists());
}

#ifdef _WIN32

TEST(FileUtilsTest, IsUncShareRoot)
{
   EXPECT_TRUE(isUncShareRoot(FilePath("//server/share")));
   EXPECT_TRUE(isUncShareRoot(FilePath("//server/share/")));
   EXPECT_TRUE(isUncShareRoot(FilePath("\\\\server\\share$")));
   EXPECT_TRUE(isUncShareRoot(FilePath("//server")));
   EXPECT_TRUE(isUncShareRoot(FilePath("//server/")));

   EXPECT_FALSE(isUncShareRoot(FilePath("//server/share/project")));
   EXPECT_FALSE(isUncShareRoot(FilePath("\\\\server\\share\\project\\R")));
   EXPECT_FALSE(isUncShareRoot(FilePath("C:/")));
   EXPECT_FALSE(isUncShareRoot(FilePath("C:/Users")));
   EXPECT_FALSE(isUncShareRoot(FilePath("/")));
   EXPECT_FALSE(isUncShareRoot(FilePath()));
}

// The loop of a search for a file in the parent directories: it has to look
// in the share root, and at nothing above it.
TEST(FileUtilsTest, WalkingUpFromUncPathEndsAtShareRoot)
{
   std::vector<std::string> visited;
   for (FilePath dir("//server/share/project/R"); !dir.isEmpty(); dir = dir.getParent())
   {
      visited.push_back(dir.getAbsolutePath());
      if (isUncShareRoot(dir))
         break;
   }

   std::vector<std::string> expected = {
      "//server/share/project/R",
      "//server/share/project",
      "//server/share"
   };
   EXPECT_EQ(expected, visited);
}

#endif // _WIN32

} // namespace tests
} // namespace file_utils
} // namespace core
} // namespace rstudio
