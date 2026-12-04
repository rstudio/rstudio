/*
 * RProjectFileTests.cpp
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

#include <core/r_util/RProjectFile.hpp>

#include <string>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

#include <core/FileSerializer.hpp>
#include <core/tests/ScratchDir.hpp>

namespace rstudio {
namespace core {
namespace r_util {
namespace {

TEST(RProjectFileTests, EditorThemeRoundTrips)
{
   FilePath projPath;
   ASSERT_FALSE(FilePath::tempFilePath(".Rproj", projPath));

   RProjectConfig config;
   config.editorTheme = "Cobalt";

   ASSERT_FALSE(writeProjectFile(projPath, RProjectBuildDefaults(), config));

   RProjectConfig readConfig;
   std::string errMsg;
   ASSERT_FALSE(readProjectFile(projPath, &readConfig, &errMsg));

   EXPECT_EQ(readConfig.editorTheme, "Cobalt");

   projPath.removeIfExists();
}

TEST(RProjectFileTests, EmptyEditorThemeOmitted)
{
   FilePath projPath;
   ASSERT_FALSE(FilePath::tempFilePath(".Rproj", projPath));

   RProjectConfig config; // editorTheme defaults to ""
   ASSERT_FALSE(writeProjectFile(projPath, RProjectBuildDefaults(), config));

   std::string contents;
   ASSERT_FALSE(readStringFromFile(projPath, &contents));
   EXPECT_EQ(contents.find("EditorTheme"), std::string::npos);

   RProjectConfig readConfig;
   std::string errMsg;
   ASSERT_FALSE(readProjectFile(projPath, &readConfig, &errMsg));
   EXPECT_EQ(readConfig.editorTheme, "");

   projPath.removeIfExists();
}

TEST(RProjectFileTests, UnknownSortedFieldPreservedAlongsideEditorTheme)
{
   FilePath projPath;
   ASSERT_FALSE(FilePath::tempFilePath(".Rproj", projPath));

   RProjectConfig config;
   config.editorTheme = "Cobalt";
   config.sortedFields["FutureUnknownField"] = "keepme";

   ASSERT_FALSE(writeProjectFile(projPath, RProjectBuildDefaults(), config));

   RProjectConfig readConfig;
   std::string errMsg;
   ASSERT_FALSE(readProjectFile(projPath, &readConfig, &errMsg));

   EXPECT_EQ(readConfig.editorTheme, "Cobalt");
   ASSERT_TRUE(readConfig.sortedFields.count("FutureUnknownField") == 1);
   EXPECT_EQ(readConfig.sortedFields["FutureUnknownField"], "keepme");

   projPath.removeIfExists();
}

TEST(RProjectFileTests, TabCharacterWidthRoundTrips)
{
   FilePath projPath;
   ASSERT_FALSE(FilePath::tempFilePath(".Rproj", projPath));

   RProjectConfig config;
   config.useSpacesForTab = false;
   config.numSpacesForTab = 4;
   config.tabCharacterWidth = 8;

   ASSERT_FALSE(writeProjectFile(projPath, RProjectBuildDefaults(), config));

   std::string contents;
   // the file is written with the platform's line endings
   ASSERT_FALSE(readStringFromFile(projPath, &contents, string_utils::LineEndingPosix));
   EXPECT_NE(contents.find("TabCharacterWidth: 8\n"), std::string::npos);

   RProjectConfig readConfig;
   std::string errMsg;
   ASSERT_FALSE(readProjectFile(projPath, &readConfig, &errMsg));
   EXPECT_EQ(readConfig.numSpacesForTab, 4);
   EXPECT_EQ(readConfig.tabCharacterWidth, 8);

   projPath.removeIfExists();
}

TEST(RProjectFileTests, UnsetTabCharacterWidthOmitted)
{
   FilePath projPath;
   ASSERT_FALSE(FilePath::tempFilePath(".Rproj", projPath));

   // a stale value among the preserved fields must not survive either
   RProjectConfig config;
   config.sortedFields["TabCharacterWidth"] = "8";

   ASSERT_FALSE(writeProjectFile(projPath, RProjectBuildDefaults(), config));

   std::string contents;
   ASSERT_FALSE(readStringFromFile(projPath, &contents));
   EXPECT_EQ(contents.find("TabCharacterWidth"), std::string::npos);

   // nor is it taken from the defaults: a project without the field was
   // written for tabs as wide as its indent
   RProjectConfig defaultConfig;
   defaultConfig.tabCharacterWidth = 8;

   RProjectConfig readConfig;
   bool providedDefaults = false;
   std::string errMsg;
   ASSERT_FALSE(readProjectFile(
      projPath,
      defaultConfig,
      RProjectBuildDefaults(),
      &readConfig,
      &providedDefaults,
      &errMsg));
   EXPECT_EQ(readConfig.tabCharacterWidth, 0);

   projPath.removeIfExists();
}

// A project directory holding a project file with no build type,
// to which each test adds the files that auto-detection looks for.
class RProjectBuildTypeTests : public ::testing::Test
{
protected:
   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(projectDir_));
      ASSERT_FALSE(projectDir_.ensureDirectory());

      projectFile_ = projectDir_.completeChildPath("project.Rproj");
      ASSERT_FALSE(writeProjectFile(projectFile_, RProjectBuildDefaults(), RProjectConfig()));
   }

   void TearDown() override
   {
      projectDir_.removeIfExists();
   }

   void addFile(const std::string& name, const std::string& contents = "")
   {
      ASSERT_FALSE(writeStringToFile(projectDir_.completeChildPath(name), contents));
   }

   RProjectConfig readConfig()
   {
      RProjectConfig config;
      bool providedDefaults = false;
      std::string errMsg;
      Error error = readProjectFile(
               projectFile_,
               RProjectConfig(),
               RProjectBuildDefaults(),
               &config,
               &providedDefaults,
               &errMsg);
      EXPECT_FALSE(error) << errMsg;
      return config;
   }

   std::string writeConfig(const RProjectConfig& config)
   {
      EXPECT_FALSE(writeProjectFile(projectFile_, RProjectBuildDefaults(), config));

      std::string contents;
      EXPECT_FALSE(readStringFromFile(projectFile_, &contents));
      return contents;
   }

   FilePath projectDir_;
   FilePath projectFile_;
};

TEST_F(RProjectBuildTypeTests, NoBuildTypeWithoutBuildFiles)
{
   RProjectConfig config = readConfig();
   EXPECT_EQ(config.buildType, kBuildTypeNone);
   EXPECT_EQ(writeConfig(config).find("BuildType"), std::string::npos);
}

TEST_F(RProjectBuildTypeTests, MakefileInferredForEachMakefileName)
{
   for (const char* name : { "Makefile", "makefile", "GNUmakefile" })
   {
      SCOPED_TRACE(name);
      addFile(name);

      EXPECT_FALSE(findMakefile(projectDir_).isEmpty());
      EXPECT_EQ(readConfig().buildType, kBuildTypeMakefile);

      ASSERT_FALSE(projectDir_.completeChildPath(name).remove());
   }
}

TEST_F(RProjectBuildTypeTests, InferredMakefileBuildIsNotWritten)
{
   addFile("Makefile");

   RProjectConfig config = readConfig();
   ASSERT_EQ(config.buildType, kBuildTypeMakefile);
   EXPECT_EQ(writeConfig(config).find("BuildType"), std::string::npos);

   // so the project follows its files, rather than its first detection
   ASSERT_FALSE(projectDir_.completeChildPath("Makefile").remove());
   EXPECT_EQ(readConfig().buildType, kBuildTypeNone);
}

TEST_F(RProjectBuildTypeTests, ExplicitBuildTypesAreWritten)
{
   // a Makefile project with nothing to detect
   RProjectConfig config;
   config.buildType = kBuildTypeMakefile;
   EXPECT_NE(writeConfig(config).find("BuildType: Makefile"), std::string::npos);
   EXPECT_EQ(readConfig().buildType, kBuildTypeMakefile);

   addFile("Makefile");

   // a makefile somewhere other than where detection found one
   config.makefilePath = "build";
   std::string contents = writeConfig(config);
   EXPECT_NE(contents.find("BuildType: Makefile"), std::string::npos);
   EXPECT_NE(contents.find("MakefilePath: build"), std::string::npos);
   EXPECT_EQ(readConfig().makefilePath, "build");

   // build tools turned off for a project where a makefile was detected
   config = RProjectConfig();
   config.buildType = kBuildTypeNone;
   EXPECT_NE(writeConfig(config).find("BuildType: None"), std::string::npos);
   EXPECT_EQ(readConfig().buildType, kBuildTypeNone);
}

TEST_F(RProjectBuildTypeTests, DetectedPackageBuildIsStillWritten)
{
   addFile("DESCRIPTION", "Package: example\nType: Package\nVersion: 1.0\n");
   addFile("Makefile");

   RProjectConfig config = readConfig();
   ASSERT_EQ(config.buildType, kBuildTypePackage);
   EXPECT_NE(writeConfig(config).find("BuildType: Package"), std::string::npos);
}

#ifndef _WIN32

TEST_F(RProjectBuildTypeTests, MakefileInferredForConfigureProject)
{
   // a configure script alone says nothing about make
   addFile("configure");
   EXPECT_FALSE(isConfigureDirectory(projectDir_));
   EXPECT_EQ(readConfig().buildType, kBuildTypeNone);

   addFile("Makefile.in");
   EXPECT_TRUE(isConfigureDirectory(projectDir_));
   EXPECT_TRUE(findMakefile(projectDir_).isEmpty());

   RProjectConfig config = readConfig();
   EXPECT_EQ(config.buildType, kBuildTypeMakefile);
   EXPECT_EQ(config.makefilePath, "");
   EXPECT_EQ(writeConfig(config).find("BuildType"), std::string::npos);
}

#endif

#ifdef _WIN32

// A document on a network path, here this machine's administrative share.
// The search for the site walks up through the share: it has to end when
// there is no site (at the share's root, which has no parent to look in),
// and to find one in a directory on the way up.
TEST(RProjectFileTests, WebsiteRootDirectoryOnNetworkShare)
{
   FilePath dir = core::tests::scratchDir();
   FilePath shareDir = core::tests::loopbackSharePath(dir);
   if (shareDir.isEmpty())
   {
      dir.remove();
      GTEST_SKIP() << "no access to the administrative share for " << dir.getAbsolutePath();
   }

   FilePath siteDir = shareDir.completePath("site");
   FilePath postDir = siteDir.completePath("posts/2026");
   ASSERT_FALSE(postDir.ensureDirectory());
   FilePath postPath = postDir.completePath("post.Rmd");

   EXPECT_TRUE(websiteRootDirectory(postPath).isEmpty());

   ASSERT_FALSE(writeStringToFile(siteDir.completePath("index.Rmd"), ""));
   ASSERT_FALSE(writeStringToFile(siteDir.completePath("_site.yml"), ""));
   EXPECT_EQ(siteDir.getAbsolutePath(), websiteRootDirectory(postPath).getAbsolutePath());

   dir.remove();
}

#endif

} // anonymous namespace
} // namespace r_util
} // namespace core
} // namespace rstudio
