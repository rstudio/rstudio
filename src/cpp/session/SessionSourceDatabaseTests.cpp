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
   return std::time(nullptr) - file.getLastWriteTime() < kBackdateSeconds / 2;
}

// Documents with a path, whose properties the source database also keeps by
// that path so that they outlive the document being closed.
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

   boost::shared_ptr<SourceDocument> openDocument(const std::string& fileName)
   {
      FilePath path = dir_.completeChildPath(fileName);
      EXPECT_FALSE(writeStringToFile(path, "x <- 1\n"));

      auto pDoc = boost::make_shared<SourceDocument>(kSourceDocumentTypeRSource);
      EXPECT_FALSE(pDoc->setPathAndContents(module_context::createAliasedPath(path)));
      docs_.push_back(pDoc);
      return pDoc;
   }

   static void setProperty(boost::shared_ptr<SourceDocument> pDoc, const std::string& value)
   {
      json::Object properties;
      properties["marker"] = value;
      pDoc->editProperties(properties);
   }

   static std::string durableProperty(boost::shared_ptr<SourceDocument> pDoc)
   {
      json::Object properties;
      EXPECT_FALSE(getDurableProperties(pDoc->path(), &properties));

      std::string value;
      EXPECT_FALSE(json::readObject(properties, "marker", value));
      return value;
   }

   static FilePath propertiesDir()
   {
      return module_context::scopedScratchPath().completePath(kSessionSourceDatabasePrefix "/prop");
   }

   static FilePath indexFile()
   {
      return propertiesDir().completePath("INDEX");
   }

   static std::map<std::string, std::string> readIndex()
   {
      std::map<std::string, std::string> index;
      EXPECT_FALSE(readStringMapFromFile(indexFile(), &index));
      return index;
   }

   static bool isInIndex(boost::shared_ptr<SourceDocument> pDoc)
   {
      return readIndex().count(http::util::urlEncode(pDoc->path())) != 0;
   }

   // Take the documents' paths out of the index, which is what a session
   // finds after the index was replaced by one that never had them (another
   // session's, or a new one once the directory was removed). The database
   // is the running session's, so only the tests' own entries are touched.
   static void removeFromIndex(const std::vector<boost::shared_ptr<SourceDocument>>& docs)
   {
      std::map<std::string, std::string> index = readIndex();
      for (const boost::shared_ptr<SourceDocument>& pDoc : docs)
         index.erase(http::util::urlEncode(pDoc->path()));

      EXPECT_FALSE(writeStringMapToFile(indexFile(), index));
   }

   // The file the index gives for the document's properties.
   static FilePath propertiesFile(boost::shared_ptr<SourceDocument> pDoc)
   {
      std::string fileName = readIndex()[http::util::urlEncode(pDoc->path())];
      EXPECT_FALSE(fileName.empty());
      return propertiesDir().completePath(fileName);
   }

   FilePath dir_;
   std::vector<boost::shared_ptr<SourceDocument>> docs_;
};

} // anonymous namespace

// Every change to a document goes through put(), and few of them change its
// properties.
TEST_F(SourceDatabasePropertiesTest, PutLeavesUnchangedPropertiesAlone)
{
   auto pDoc = openDocument("unchanged.R");
   setProperty(pDoc, "one");
   ASSERT_FALSE(put(pDoc));

   FilePath file = propertiesFile(pDoc);
   ASSERT_TRUE(file.exists());
   backdate(file);

   pDoc->setContents("x <- 2\n");
   ASSERT_FALSE(put(pDoc));
   EXPECT_FALSE(isRewritten(file));
   EXPECT_EQ("one", durableProperty(pDoc));

   setProperty(pDoc, "two");
   ASSERT_FALSE(put(pDoc));
   EXPECT_TRUE(isRewritten(file));
   EXPECT_EQ("two", durableProperty(pDoc));
}

// A put() that leaves the properties alone doesn't read the index either.
// The document's entry is taken out of the index to show that: had the index
// been read, the properties would have been registered in it again.
TEST_F(SourceDatabasePropertiesTest, PutWithUnchangedPropertiesDoesNotReadIndex)
{
   auto pDoc = openDocument("index.R");
   setProperty(pDoc, "one");
   ASSERT_FALSE(put(pDoc));
   ASSERT_TRUE(isInIndex(pDoc));

   removeFromIndex({ pDoc });

   pDoc->setContents("x <- 2\n");
   EXPECT_FALSE(put(pDoc));
   EXPECT_FALSE(isInIndex(pDoc));
}

// Properties count as written only for as long as the index leads to them.
// Whichever document's properties are written next, the index read for that
// shows which of the others it has lost, and those are written again on
// their next put(), changed or not.
TEST_F(SourceDatabasePropertiesTest, PutWritesPropertiesAgainWhenIndexLostThem)
{
   auto pUnchanged = openDocument("unchanged.R");
   auto pChanged = openDocument("changed.R");
   setProperty(pUnchanged, "kept");
   setProperty(pChanged, "one");
   ASSERT_FALSE(put(pUnchanged));
   ASSERT_FALSE(put(pChanged));

   removeFromIndex({ pUnchanged, pChanged });

   // a document not seen before is what reads the index
   auto pOther = openDocument("other.R");
   setProperty(pOther, "other");
   ASSERT_FALSE(put(pOther));

   pUnchanged->setContents("x <- 2\n");
   ASSERT_FALSE(put(pUnchanged));
   EXPECT_EQ("kept", durableProperty(pUnchanged));

   setProperty(pChanged, "two");
   ASSERT_FALSE(put(pChanged));
   EXPECT_EQ("two", durableProperty(pChanged));
   EXPECT_EQ("other", durableProperty(pOther));
}

// Once a document has left a path (closed, or saved under another name),
// what was written for the path is forgotten, so that a document coming back
// to it doesn't depend on what happened to the database in between.
TEST_F(SourceDatabasePropertiesTest, PutWritesPropertiesAgainAfterDocumentLeftPath)
{
   auto pDoc = openDocument("left.R");
   setProperty(pDoc, "one");
   ASSERT_FALSE(put(pDoc));
   FilePath file = propertiesFile(pDoc);

   backdate(file);
   events().onDocRemoved(pDoc->id(), pDoc->path());
   ASSERT_FALSE(put(pDoc));
   EXPECT_TRUE(isRewritten(file));

   backdate(file);
   events().onDocRenamed(pDoc->path(), pDoc);
   ASSERT_FALSE(put(pDoc));
   EXPECT_TRUE(isRewritten(file));

   backdate(file);
   events().onRemoveAll();
   ASSERT_FALSE(put(pDoc));
   EXPECT_TRUE(isRewritten(file));
}

} // namespace tests
} // namespace source_database
} // namespace session
} // namespace rstudio
