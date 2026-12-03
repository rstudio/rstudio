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

#include <gtest/gtest.h>

#include <shared_core/FilePath.hpp>

#include <session/SessionSourceDatabase.hpp>

namespace rstudio {
namespace session {
namespace modules {
namespace source {
namespace {

std::string typeFor(const std::string& path)
{
   return documentTypeFromExtension(core::FilePath(path));
}

TEST(SessionSourceTests, DocumentTypeFromExtensionMapsKnownTypes)
{
   EXPECT_EQ(typeFor("/home/user/analysis.R"), kSourceDocumentTypeRSource);
   EXPECT_EQ(typeFor("/home/user/report.Rmd"), kSourceDocumentTypeRMarkdown);
   EXPECT_EQ(typeFor("/home/user/report.qmd"), kSourceDocumentTypeQuartoMarkdown);
   EXPECT_EQ(typeFor("/home/user/report.Rnw"), kSourceDocumentTypeSweave);
   EXPECT_EQ(typeFor("/home/user/page.Rhtml"), kSourceDocumentTypeRHTML);
   EXPECT_EQ(typeFor("/home/user/script.py"), kSourceDocumentTypePython);
   EXPECT_EQ(typeFor("/home/user/query.sql"), kSourceDocumentTypeSQL);
   EXPECT_EQ(typeFor("/home/user/run.sh"), kSourceDocumentTypeShell);
   EXPECT_EQ(typeFor("/home/user/code.cpp"), kSourceDocumentTypeCpp);
   EXPECT_EQ(typeFor("/home/user/app.js"), kSourceDocumentTypeJS);
}

TEST(SessionSourceTests, DocumentTypeFromExtensionIgnoresCase)
{
   EXPECT_EQ(typeFor("/home/user/analysis.r"), kSourceDocumentTypeRSource);
   EXPECT_EQ(typeFor("/home/user/SCRIPT.PY"), kSourceDocumentTypePython);
   EXPECT_EQ(typeFor("/home/user/Query.SQL"), kSourceDocumentTypeSQL);
}

TEST(SessionSourceTests, DocumentTypeFromExtensionHandlesPathsWithSpaces)
{
   EXPECT_EQ(typeFor("/home/user/my project/analysis.R"), kSourceDocumentTypeRSource);
}

TEST(SessionSourceTests, DocumentTypeFromExtensionReturnsEmptyForUnknownTypes)
{
   EXPECT_EQ(typeFor("/home/user/notes.txt"), "");
   EXPECT_EQ(typeFor("/home/user/data.csv"), "");
   EXPECT_EQ(typeFor("/home/user/README"), "");
   EXPECT_EQ(typeFor("/home/user/archive.R.bak"), "");
}

} // anonymous namespace
} // namespace source
} // namespace modules
} // namespace session
} // namespace rstudio
