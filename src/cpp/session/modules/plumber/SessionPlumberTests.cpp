/*
 * SessionPlumberTests.cpp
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

#include "SessionPlumber.hpp"

#include <string>

#include <gtest/gtest.h>

#include <shared_core/FilePath.hpp>

#include <core/FileSerializer.hpp>

namespace rstudio {
namespace session {
namespace tests {

using core::FilePath;
using modules::plumber::PlumberFileType;
using modules::plumber::getPlumberFileType;
using modules::plumber::isPublishablePlumberApiDir;
using modules::plumber::plumberApiDir;

namespace {

const char* const kRoutes = R"(#* Echo a message
#*
#* @get /echo/<msg>
function(msg) {
  list(msg = msg)
}
)";

class SessionPlumberTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(root_));
      ASSERT_FALSE(root_.ensureDirectory());
   }

   void TearDown() override
   {
      root_.removeIfExists();
   }

   FilePath write(const std::string& relativePath, const std::string& contents)
   {
      FilePath path = root_.completeChildPath(relativePath);
      EXPECT_FALSE(path.getParent().ensureDirectory());
      EXPECT_FALSE(core::writeStringToFile(path, contents));
      return path;
   }

   FilePath dir(const std::string& relativePath)
   {
      return root_.completeChildPath(relativePath);
   }

   FilePath root_;
};

} // anonymous namespace

TEST_F(SessionPlumberTest, RFileWithRouteAnnotationIsAnApi)
{
   EXPECT_EQ(
      PlumberFileType::PlumberApi,
      getPlumberFileType(FilePath("/api/routes.R"), kRoutes));
}

TEST_F(SessionPlumberTest, RFileWithoutAnnotationsIsNotAnApi)
{
   EXPECT_EQ(
      PlumberFileType::PlumberNone,
      getPlumberFileType(FilePath("/api/routes.R"), "f <- function(msg) msg\n"));
}

TEST_F(SessionPlumberTest, Plumber2OnlyAnnotationsAreRecognized)
{
   for (const std::string tag : {"any", "message", "statics", "redirect", "forward", "shiny", "report"})
   {
      std::string contents = "#* @" + tag + " /path\nfunction() NULL\n";
      EXPECT_EQ(
         PlumberFileType::PlumberApi,
         getPlumberFileType(FilePath("/api/routes.R"), contents))
         << "tag: " << tag;
   }
}

TEST_F(SessionPlumberTest, ServerYmlWithPlumber2EngineIsRecognized)
{
   for (const std::string name : {"_server.yml", "_server.yaml"})
   {
      EXPECT_EQ(
         PlumberFileType::Plumber2ServerYml,
         getPlumberFileType(FilePath("/api/" + name), "engine: plumber2\nroutes:\n  - api.R\n"))
         << "name: " << name;
   }
}

TEST_F(SessionPlumberTest, ServerYmlEngineIsMatchedWithoutRegardToCase)
{
   EXPECT_EQ(
      PlumberFileType::Plumber2ServerYml,
      getPlumberFileType(FilePath("/api/_server.yml"), "engine: 'Plumber2'\n"));
}

TEST_F(SessionPlumberTest, ServerYmlForAnotherEngineIsNotRecognized)
{
   EXPECT_EQ(
      PlumberFileType::PlumberNone,
      getPlumberFileType(FilePath("/api/_server.yml"), "engine: fiery\n"));
}

TEST_F(SessionPlumberTest, MalformedServerYmlIsNotRecognized)
{
   EXPECT_EQ(
      PlumberFileType::PlumberNone,
      getPlumberFileType(FilePath("/api/_server.yml"), "engine: [plumber2\n"));
}

TEST_F(SessionPlumberTest, OtherYamlFilesAreNotRecognized)
{
   EXPECT_EQ(
      PlumberFileType::PlumberNone,
      getPlumberFileType(FilePath("/api/config.yml"), "engine: plumber2\n"));
}

TEST_F(SessionPlumberTest, ApiDirOfClassicPlumberFileIsItsDirectory)
{
   FilePath plumberR = write("api/plumber.R", kRoutes);

   EXPECT_EQ(dir("api"), plumberApiDir(plumberR));
}

TEST_F(SessionPlumberTest, ApiDirOfServerYmlIsItsDirectory)
{
   FilePath serverYml = write("api/_server.yml", "engine: plumber2\n");

   EXPECT_EQ(dir("api"), plumberApiDir(serverYml));
}

TEST_F(SessionPlumberTest, ApiDirOfADirectoryIsThatDirectory)
{
   write("api/_server.yml", "engine: plumber2\n");

   EXPECT_EQ(dir("api"), plumberApiDir(dir("api")));
}

TEST_F(SessionPlumberTest, ApiDirOfRoutesFileBesideServerYmlIsItsDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath routes = write("api/api.R", kRoutes);

   EXPECT_EQ(dir("api"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirOfRoutedFileInSubdirectoryIsTheServerYmlDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n  - routes/users.R\n");
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirFollowsARoutedDirectoryRecursively)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   FilePath routes = write("api/routes/v1/users.R", kRoutes);

   EXPECT_EQ(dir("api"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresAnAncestorServerYmlThatDoesNotRouteTheFile)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath legacy = write("api/legacy/plumber.R", kRoutes);

   EXPECT_EQ(dir("api/legacy"), plumberApiDir(legacy));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresAnAncestorServerYmlForAnotherEngine)
{
   write("api/_server.yml", "engine: fiery\nroutes:\n  - routes/users.R\n");
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api/routes"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirPrefersTheNearestServerYml)
{
   write("api/_server.yml", "engine: plumber2\nroutes: nested\n");
   write("api/nested/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath routes = write("api/nested/api.R", kRoutes);

   EXPECT_EQ(dir("api/nested"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresRoutesThatEscapeTheServerYmlDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - ../other\n");
   FilePath routes = write("other/users.R", kRoutes);

   EXPECT_EQ(dir("other"), plumberApiDir(routes));
}

TEST_F(SessionPlumberTest, DirectoryWithAnApiEntrypointIsPublishable)
{
   for (const std::string name : {"plumber.R", "entrypoint.r", "_server.yml", "_server.yaml"})
   {
      std::string apiDir = "publishable-" + name;
      write(apiDir + "/" + name, "");
      EXPECT_TRUE(isPublishablePlumberApiDir(dir(apiDir))) << "name: " << name;
   }
}

TEST_F(SessionPlumberTest, DirectoryWithoutAnApiEntrypointIsNotPublishable)
{
   write("api/api.R", kRoutes);

   EXPECT_FALSE(isPublishablePlumberApiDir(dir("api")));
   EXPECT_FALSE(isPublishablePlumberApiDir(dir("missing")));
}

} // namespace tests
} // namespace session
} // namespace rstudio
