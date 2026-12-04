/*
 * SessionSourceTests.cpp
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

#include "SessionSource.hpp"

#include <string>
#include <vector>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>

#include <core/FileSerializer.hpp>

#include <session/SessionClientEvent.hpp>
#include <session/SessionModuleContext.hpp>

namespace rstudio {
namespace session {
namespace tests {

using core::FilePath;
using modules::source::emitStartupFileEdits;

namespace json = core::json;

namespace {

const std::string kSvgContents = "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n";

// The first bytes of a PNG file, with the NUL bytes that make it binary.
const std::string kPngContents("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", 16);

class StartupFileEditsTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(dir_));
      ASSERT_FALSE(dir_.ensureDirectory());
   }

   void TearDown() override
   {
      EXPECT_FALSE(dir_.removeIfExists());
   }

   FilePath writeFile(const std::string& name, const std::string& contents) const
   {
      FilePath filePath = dir_.completeChildPath(name);
      EXPECT_FALSE(core::writeStringToFile(filePath, contents));
      return filePath;
   }

   FilePath dir_;
};

// Returns each event that emitStartupFileEdits emits, in the JSON form that the
// client receives.
std::vector<json::Object> startupFileEdits(const std::string& openFiles)
{
   std::vector<json::Object> events;
   emitStartupFileEdits(openFiles, [&events](const ClientEvent& event)
   {
      json::Object eventJson;
      event.asJsonObject(0, &eventJson);
      events.push_back(eventJson);
   });
   return events;
}

void expectPlainTextFileEdit(json::Object event, const FilePath& filePath)
{
   EXPECT_EQ("file_edit", event["type"].getString());

   json::Object data = event["data"].getObject();
   json::Object file = data["file"].getObject();
   EXPECT_EQ(module_context::createAliasedPath(filePath), file["path"].getString());
   EXPECT_EQ("text/plain", file["mime_type"].getString());
   EXPECT_TRUE(data["position"].isNull());
}

} // anonymous namespace

TEST_F(StartupFileEditsTest, SkipsMissingFile)
{
   FilePath missing = dir_.completeChildPath("missing.R");
   FilePath svg = writeFile("diagram.svg", kSvgContents);

   std::vector<json::Object> events =
         startupFileEdits(missing.getAbsolutePath() + "," + svg.getAbsolutePath());

   ASSERT_EQ(1u, events.size());
   expectPlainTextFileEdit(events[0], svg);
}

TEST_F(StartupFileEditsTest, SkipsBinaryFile)
{
   FilePath png = writeFile("image.png", kPngContents);
   FilePath svg = writeFile("diagram.svg", kSvgContents);

   std::vector<json::Object> events =
         startupFileEdits(png.getAbsolutePath() + "," + svg.getAbsolutePath());

   ASSERT_EQ(1u, events.size());
   expectPlainTextFileEdit(events[0], svg);
}

TEST_F(StartupFileEditsTest, SkipsEmptyEntries)
{
   FilePath svg = writeFile("diagram.svg", kSvgContents);

   std::vector<json::Object> events = startupFileEdits("," + svg.getAbsolutePath() + ",");

   ASSERT_EQ(1u, events.size());
   expectPlainTextFileEdit(events[0], svg);
}

} // namespace tests
} // namespace session
} // namespace rstudio
