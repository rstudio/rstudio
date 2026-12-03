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

#ifndef _WIN32
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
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

   // for paths whose API directory can be worked out: not being able to
   // fails the test
   FilePath apiDir(const FilePath& path)
   {
      FilePath result;
      core::Error error = plumberApiDir(path, &result);
      EXPECT_FALSE(error) << error.asString();

      return result;
   }

   // for directories that can be listed: not being able to tell fails the test
   bool isPublishable(const FilePath& apiDir)
   {
      bool publishable = false;
      core::Error error = isPublishablePlumberApiDir(apiDir, &publishable);
      EXPECT_FALSE(error) << error.asString();

      return publishable;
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

TEST_F(SessionPlumberTest, RFileWithOnlyPlumber2AnnotationsIsAPlumber2Api)
{
   for (const std::string tag : {"any", "message", "statics", "redirect", "forward", "shiny", "report"})
   {
      std::string contents = "#* @" + tag + " /path\nfunction() NULL\n";
      EXPECT_EQ(
         PlumberFileType::Plumber2Api,
         getPlumberFileType(FilePath("/api/routes.R"), contents))
         << "tag: " << tag;
   }
}

TEST_F(SessionPlumberTest, RFileWithSharedAndPlumber2AnnotationsIsAnApi)
{
   // such a file was a PlumberApi before plumber2's own tags were recognized,
   // and keeps the editor behavior it had
   std::string contents = std::string(kRoutes) + "\n#* @message\nfunction(message) NULL\n";

   EXPECT_EQ(
      PlumberFileType::PlumberApi,
      getPlumberFileType(FilePath("/api/routes.R"), contents));
}

TEST_F(SessionPlumberTest, ServerYmlWithPlumber2EngineIsRecognized)
{
   for (const std::string name : {"_server.yml", "_server.yaml"})
   {
      EXPECT_EQ(
         PlumberFileType::Plumber2Api,
         getPlumberFileType(FilePath("/api/" + name), "engine: plumber2\nroutes:\n  - api.R\n"))
         << "name: " << name;
   }
}

TEST_F(SessionPlumberTest, ServerYmlEngineIsMatchedWithoutRegardToCase)
{
   EXPECT_EQ(
      PlumberFileType::Plumber2Api,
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

   EXPECT_EQ(dir("api"), apiDir(plumberR));
}

TEST_F(SessionPlumberTest, ApiDirOfServerYmlIsItsDirectory)
{
   FilePath serverYml = write("api/_server.yml", "engine: plumber2\n");

   EXPECT_EQ(dir("api"), apiDir(serverYml));
}

TEST_F(SessionPlumberTest, ApiDirOfADirectoryIsThatDirectory)
{
   write("api/_server.yml", "engine: plumber2\n");

   EXPECT_EQ(dir("api"), apiDir(dir("api")));
}

TEST_F(SessionPlumberTest, ApiDirOfRoutesFileBesideServerYmlIsItsDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath routes = write("api/api.R", kRoutes);

   EXPECT_EQ(dir("api"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirOfRoutedFileInSubdirectoryIsTheServerYmlDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n  - routes/users.R\n");
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirFollowsARoutedDirectoryRecursively)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   FilePath routes = write("api/routes/v1/users.R", kRoutes);

   EXPECT_EQ(dir("api"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresAnAncestorServerYmlThatDoesNotRouteTheFile)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath legacy = write("api/legacy/plumber.R", kRoutes);

   EXPECT_EQ(dir("api/legacy"), apiDir(legacy));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresAnAncestorServerYmlForAnotherEngine)
{
   write("api/_server.yml", "engine: fiery\nroutes:\n  - routes/users.R\n");
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api/routes"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirPrefersTheNearestServerYml)
{
   write("api/_server.yml", "engine: plumber2\nroutes: nested\n");
   write("api/nested/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath routes = write("api/nested/api.R", kRoutes);

   EXPECT_EQ(dir("api/nested"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirSkipsANeighboringServerYmlThatDoesNotRouteTheFile)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - nested/ping.R\n");
   write("api/nested/_server.yml", "engine: plumber2\nroutes:\n  - other.R\n");
   write("api/nested/other.R", kRoutes);
   FilePath routes = write("api/nested/ping.R", kRoutes);

   EXPECT_EQ(dir("api"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirOfFileNoServerYmlRoutesIsItsDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes:\n  - api.R\n");
   FilePath unlisted = write("api/unlisted.R", kRoutes);

   EXPECT_EQ(dir("api"), apiDir(unlisted));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresRoutesThatEscapeTheServerYmlDirectory)
{
   // '..' resolves to a directory that does contain the file, so only the
   // check that a route stays below its _server.yml keeps 'api' from
   // claiming it
   write("api/_server.yml", "engine: plumber2\nroutes: ..\n");
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api/routes"), apiDir(routes));
}

#ifndef _WIN32

TEST_F(SessionPlumberTest, DanglingEntrypointSymlinkIsNotPublishable)
{
   ASSERT_FALSE(dir("api").ensureDirectory());
   ASSERT_EQ(0, ::symlink("missing.R", dir("api/plumber.R").getAbsolutePath().c_str()));

   EXPECT_FALSE(isPublishable(dir("api")));
}

TEST_F(SessionPlumberTest, DirectoryThatCannotBeListedIsAnErrorRatherThanNotPublishable)
{
   // root reads the directory whatever its mode
   if (::geteuid() == 0)
      GTEST_SKIP() << "directory permissions do not bind root";

   write("api/plumber.R", kRoutes);
   ASSERT_EQ(0, ::chmod(dir("api").getAbsolutePath().c_str(), 0));

   bool publishable = true;
   core::Error error = isPublishablePlumberApiDir(dir("api"), &publishable);

   // TearDown has to be able to remove it
   EXPECT_EQ(0, ::chmod(dir("api").getAbsolutePath().c_str(), 0700));

   EXPECT_TRUE(error);
   EXPECT_FALSE(publishable);
}

TEST_F(SessionPlumberTest, ServerYmlThatCannotBeReadIsAnErrorRatherThanSkipped)
{
   // root reads the file whatever its mode
   if (::geteuid() == 0)
      GTEST_SKIP() << "file permissions do not bind root";

   // the outer _server.yml lists the file too: it must not be settled for
   // while the nearer one, which may list it as well, can't be read
   write("api/_server.yml", "engine: plumber2\nroutes: inner/routes\n");
   FilePath serverYml = write("api/inner/_server.yml", "engine: plumber2\nroutes: routes\n");
   FilePath routes = write("api/inner/routes/users.R", kRoutes);
   ASSERT_EQ(0, ::chmod(serverYml.getAbsolutePath().c_str(), 0));

   FilePath result;
   core::Error error = plumberApiDir(routes, &result);

   EXPECT_TRUE(error);
   EXPECT_NE(std::string::npos, error.getMessage().find("_server.yml")) << error.getMessage();
}

TEST_F(SessionPlumberTest, ApiDirMatchesARouteOpenedThroughALink)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   write("api/routes/users.R", kRoutes);
   ASSERT_EQ(0, ::symlink("routes", dir("api/shortcut").getAbsolutePath().c_str()));

   EXPECT_EQ(dir("api"), apiDir(dir("api/shortcut/users.R")));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresAServerYmlThatIsNotARegularFile)
{
   // opening a FIFO with no writer blocks, so this test hangs rather than
   // fails if the _server.yml is read
   ASSERT_FALSE(dir("api").ensureDirectory());
   ASSERT_EQ(0, ::mkfifo(dir("api/_server.yml").getAbsolutePath().c_str(), 0600));
   FilePath routes = write("api/routes/users.R", kRoutes);

   EXPECT_EQ(dir("api/routes"), apiDir(routes));
}

TEST_F(SessionPlumberTest, ApiDirMatchesALinkToARouteFile)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   write("api/routes/users.R", kRoutes);
   ASSERT_FALSE(dir("api/shortcuts").ensureDirectory());
   ASSERT_EQ(0, ::symlink("../routes/users.R", dir("api/shortcuts/users.R").getAbsolutePath().c_str()));

   EXPECT_EQ(dir("api"), apiDir(dir("api/shortcuts/users.R")));
}

TEST_F(SessionPlumberTest, ApiDirMatchesARouteOpenedThroughALinkToANestedDirectory)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   write("api/routes/v1/users.R", kRoutes);
   ASSERT_FALSE(dir("api/shortcuts").ensureDirectory());
   ASSERT_EQ(0, ::symlink("../routes/v1", dir("api/shortcuts/v1").getAbsolutePath().c_str()));

   EXPECT_EQ(dir("api"), apiDir(dir("api/shortcuts/v1/users.R")));
}

TEST_F(SessionPlumberTest, ApiDirIgnoresALinkToAFileTheServerYmlDoesNotList)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes\n");
   write("api/routes/users.R", kRoutes);
   write("api/other/helpers.R", kRoutes);
   ASSERT_FALSE(dir("api/shortcuts").ensureDirectory());
   ASSERT_EQ(0, ::symlink("../other/helpers.R", dir("api/shortcuts/helpers.R").getAbsolutePath().c_str()));

   EXPECT_EQ(dir("api/shortcuts"), apiDir(dir("api/shortcuts/helpers.R")));
}

#endif // _WIN32

TEST_F(SessionPlumberTest, ServerYmlOpenedInAnotherCaseIsStillAServerYml)
{
   const std::string contents = "engine: plumber2\nroutes: routes\n";
   write("api/_server.yml", contents);

   FilePath otherCase = dir("api/_SERVER.YML");
   if (!otherCase.exists())
      GTEST_SKIP() << "the temporary directory is on a case-sensitive volume";

   EXPECT_EQ(PlumberFileType::Plumber2Api, getPlumberFileType(otherCase, contents));
   EXPECT_EQ(dir("api"), apiDir(otherCase));
}

TEST_F(SessionPlumberTest, ApiDirMatchesARouteOpenedInAnotherCase)
{
   write("api/_server.yml", "engine: plumber2\nroutes: routes/users.R\n");
   write("api/routes/users.R", kRoutes);

   FilePath otherCase = dir("api/routes/USERS.R");
   if (!otherCase.exists())
      GTEST_SKIP() << "the temporary directory is on a case-sensitive volume";

   EXPECT_EQ(dir("api"), apiDir(otherCase));
}

TEST_F(SessionPlumberTest, DirectoryWithAnApiEntrypointIsPublishable)
{
   for (const std::string name : {"plumber.R", "entrypoint.r", "_server.yml", "_server.yaml"})
   {
      std::string apiDir = "publishable-" + name;
      write(apiDir + "/" + name, "");
      EXPECT_TRUE(isPublishable(dir(apiDir))) << "name: " << name;
   }
}

TEST_F(SessionPlumberTest, DirectoryWithoutAnApiEntrypointIsNotPublishable)
{
   write("api/api.R", kRoutes);

   EXPECT_FALSE(isPublishable(dir("api")));
}

TEST_F(SessionPlumberTest, MissingDirectoryIsAnErrorRatherThanNotPublishable)
{
   bool publishable = true;
   core::Error error = isPublishablePlumberApiDir(dir("missing"), &publishable);

   EXPECT_TRUE(error);
   EXPECT_FALSE(publishable);
}

} // namespace tests
} // namespace session
} // namespace rstudio
