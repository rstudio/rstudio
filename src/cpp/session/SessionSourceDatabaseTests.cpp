/*
 * SessionSourceDatabaseTests.cpp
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

#include <session/SessionSourceDatabase.hpp>

#include <ctime>
#include <map>
#include <string>
#include <vector>

#include <boost/make_shared.hpp>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>

#include <core/FileSerializer.hpp>
#include <core/http/Util.hpp>
#include <core/tests/ScratchDir.hpp>

#include <session/SessionModuleContext.hpp>

#include "SessionSourceDatabaseSupervisor.hpp"

using namespace rstudio::core;
using rstudio::core::tests::scratchDir;

namespace rstudio {
namespace session {
namespace source_database {
namespace tests {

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

// Documents with a path, whose properties the source database also keeps by
// that path so that they outlive the document being closed. The database is
// the test session's own; the tests only read its index.
class SourceDatabasePropertiesTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      dir_ = scratchDir();
   }

   void TearDown() override
   {
      // As closing a document does; the event clears the database's record
      // of the document's path, which remove() leaves.
      for (const boost::shared_ptr<SourceDocument>& pDoc : docs_)
      {
         source_database::remove(pDoc->id());
         source_database::events().onDocRemoved(pDoc->id(), pDoc->path());
      }
      dir_.removeIfExists();
   }

   std::string aliasedPath(const std::string& fileName)
   {
      FilePath path = dir_.completeChildPath(fileName);
      EXPECT_FALSE(writeStringToFile(path, "x <- 1\n"));
      return module_context::createAliasedPath(path);
   }

   // A new document with a property set, as opening a file leaves it.
   boost::shared_ptr<SourceDocument> openDocument(const std::string& fileName)
   {
      auto pDoc = boost::make_shared<SourceDocument>(kSourceDocumentTypeRSource);
      EXPECT_FALSE(pDoc->setPathAndContents(aliasedPath(fileName)));
      setProperty(pDoc, "one");
      EXPECT_FALSE(put(pDoc));
      docs_.push_back(pDoc);
      return pDoc;
   }

   // The document as a later request finds it: read from its record.
   static boost::shared_ptr<SourceDocument> load(const std::string& id, bool includeContents = true)
   {
      auto pDoc = boost::make_shared<SourceDocument>();
      EXPECT_FALSE(get(id, includeContents, pDoc));
      return pDoc;
   }

   static void setProperty(boost::shared_ptr<SourceDocument> pDoc, const std::string& value)
   {
      json::Object properties;
      properties["marker"] = value;
      pDoc->editProperties(properties);
   }

   static std::string durableProperty(const std::string& path)
   {
      json::Object properties;
      EXPECT_FALSE(getDurableProperties(path, &properties));

      std::string value;
      EXPECT_FALSE(json::readObject(properties, "marker", value));
      return value;
   }

   // The file the index gives for the properties kept for a path.
   static FilePath propertiesFile(const std::string& path)
   {
      FilePath propertiesDir =
         module_context::scopedScratchPath().completePath(kSessionSourceDatabasePrefix "/prop");

      std::map<std::string, std::string> index;
      EXPECT_FALSE(readStringMapFromFile(propertiesDir.completePath("INDEX"), &index));

      std::string fileName = index[http::util::urlEncode(path)];
      EXPECT_FALSE(fileName.empty());
      return propertiesDir.completePath(fileName);
   }

   FilePath dir_;
   std::vector<boost::shared_ptr<SourceDocument>> docs_;
};

} // anonymous namespace

// Every change to a document goes through put(), and few of them change its
// path or properties.
TEST_F(SourceDatabasePropertiesTest, PutLeavesUnchangedPropertiesAlone)
{
   auto pDoc = openDocument("unchanged.R");
   EXPECT_EQ("one", durableProperty(pDoc->path()));

   FilePath file = propertiesFile(pDoc->path());
   ASSERT_TRUE(file.exists());
   backdate(file);

   // the same object put again
   pDoc->setContents("x <- 2\n");
   ASSERT_FALSE(put(pDoc));
   EXPECT_FALSE(isRewritten(file));

   // and the document as read back by a later request
   auto pLoaded = load(pDoc->id());
   pLoaded->setContents("x <- 3\n");
   ASSERT_FALSE(put(pLoaded));
   EXPECT_FALSE(isRewritten(file));
   EXPECT_EQ("one", durableProperty(pDoc->path()));
}

// As modify_document_properties does it: without the document's contents.
TEST_F(SourceDatabasePropertiesTest, PutWritesChangedProperties)
{
   auto pDoc = openDocument("changed.R");
   FilePath file = propertiesFile(pDoc->path());
   backdate(file);

   auto pLoaded = load(pDoc->id(), false);
   setProperty(pLoaded, "two");
   ASSERT_FALSE(put(pLoaded, false));
   EXPECT_TRUE(isRewritten(file));
   EXPECT_EQ("two", durableProperty(pDoc->path()));

   // a property set to the value it has is no change
   backdate(file);
   pLoaded = load(pDoc->id(), false);
   setProperty(pLoaded, "two");
   ASSERT_FALSE(put(pLoaded, false));
   EXPECT_FALSE(isRewritten(file));
}

// As a Save As does: the properties are the same, but nothing has been
// written for the new path yet.
TEST_F(SourceDatabasePropertiesTest, PutWritesPropertiesForNewPath)
{
   auto pDoc = openDocument("before.R");

   auto pLoaded = load(pDoc->id());
   ASSERT_FALSE(pLoaded->setPathAndContents(aliasedPath("after.R")));
   ASSERT_FALSE(put(pLoaded));

   EXPECT_EQ("one", durableProperty(pLoaded->path()));
   EXPECT_EQ("one", durableProperty(pDoc->path()));
}

} // namespace tests
} // namespace source_database
} // namespace session
} // namespace rstudio
