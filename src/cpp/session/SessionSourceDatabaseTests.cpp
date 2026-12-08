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

// Moves a file or directory of the source database out of the way for the
// length of a test, and puts it back afterwards. The database is the running
// session's, with the documents of other tests in it (and a developer's own,
// when the tests are run against their profile), so a test may not remove
// from it what it didn't put there.
class MovedAside
{
public:
   MovedAside(const FilePath& path, const FilePath& holdingDir)
      : path_(path),
        saved_(holdingDir.completePath(path.getFilename()))
   {
      EXPECT_FALSE(path_.move(saved_));
   }

   ~MovedAside()
   {
      // what the test left in its place holds only the test's documents
      EXPECT_FALSE(path_.removeIfExists());
      EXPECT_FALSE(saved_.move(path_));
   }

private:
   FilePath path_;
   FilePath saved_;
};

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

   // The file the index gives for the document's properties.
   static FilePath propertiesFile(boost::shared_ptr<SourceDocument> pDoc)
   {
      std::map<std::string, std::string> index;
      EXPECT_FALSE(readStringMapFromFile(indexFile(), &index));

      std::string fileName = index[http::util::urlEncode(pDoc->path())];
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

// A put() that leaves the properties alone doesn't read the index either. The
// index is moved away to show that: had it been read, the properties would
// have gone to a new file and an index naming it would have been written.
TEST_F(SourceDatabasePropertiesTest, PutWithUnchangedPropertiesDoesNotReadIndex)
{
   auto pDoc = openDocument("index.R");
   setProperty(pDoc, "one");
   ASSERT_FALSE(put(pDoc));

   MovedAside movedIndex(indexFile(), dir_);

   pDoc->setContents("x <- 2\n");
   EXPECT_FALSE(put(pDoc));
   EXPECT_FALSE(indexFile().exists());
}

// Properties are remembered as written only for as long as the index leads
// to them. When the database turns out not to be the one they were written
// to (here its directory is gone, as after a 'git clean'), every document's
// properties are written again, changed or not.
TEST_F(SourceDatabasePropertiesTest, PutWritesPropertiesAgainWhenDatabaseWasReplaced)
{
   auto pChanged = openDocument("changed.R");
   auto pUnchanged = openDocument("unchanged.R");
   setProperty(pChanged, "one");
   setProperty(pUnchanged, "kept");
   ASSERT_FALSE(put(pChanged));
   ASSERT_FALSE(put(pUnchanged));

   MovedAside movedDatabase(propertiesDir(), dir_);

   // a write to the new database finds the path missing from its index
   setProperty(pChanged, "two");
   ASSERT_FALSE(put(pChanged));
   EXPECT_EQ("two", durableProperty(pChanged));

   // which is when the other documents stop counting as written
   pUnchanged->setContents("x <- 2\n");
   ASSERT_FALSE(put(pUnchanged));
   EXPECT_EQ("kept", durableProperty(pUnchanged));
}

// Closing a document forgets what was written for its path, so that opening
// it again doesn't depend on what happened to the database in between.
TEST_F(SourceDatabasePropertiesTest, PutWritesPropertiesAgainAfterDocumentWasClosed)
{
   auto pDoc = openDocument("closed.R");
   setProperty(pDoc, "one");
   ASSERT_FALSE(put(pDoc));

   FilePath file = propertiesFile(pDoc);
   backdate(file);

   events().onDocRemoved(pDoc->id(), pDoc->path());
   ASSERT_FALSE(put(pDoc));
   EXPECT_TRUE(isRewritten(file));
}

} // namespace tests
} // namespace source_database
} // namespace session
} // namespace rstudio
