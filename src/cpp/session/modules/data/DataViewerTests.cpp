/*
 * DataViewerTests.cpp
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

#include <string>
#include <vector>

#include <boost/optional.hpp>
#include <boost/scope_exit.hpp>

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/http/UriHandler.hpp>
#include <core/http/Util.hpp>

#include <r/RExec.hpp>
#include <r/RSexp.hpp>

#include "../../SessionUriHandlers.hpp"

#include "DataViewer.hpp"

namespace rstudio {
namespace session {
namespace modules {
namespace data {
namespace viewer {
namespace {

// isSearchSubset: the global search is a bare literal substring query, so a
// new search's rows are a subset of the working copy's whenever the working
// search occurs within the new one.

TEST(DataViewerTest, SearchSubset_IdenticalSearch)
{
   EXPECT_TRUE(detail::isSearchSubset("abc", "abc"));
   EXPECT_TRUE(detail::isSearchSubset("", ""));
}

TEST(DataViewerTest, SearchSubset_ExtendedSearchIsSubset)
{
   // typing more characters can only narrow the matches
   EXPECT_TRUE(detail::isSearchSubset("abc", "abcd"));
   EXPECT_TRUE(detail::isSearchSubset("walnut", "walnuts"));
}

TEST(DataViewerTest, SearchSubset_ContainedSearchIsSubset)
{
   // any row containing "xabcy" contains "abc", wherever it was typed
   EXPECT_TRUE(detail::isSearchSubset("abc", "xabcy"));
}

TEST(DataViewerTest, SearchSubset_ContainmentIsCaseInsensitive)
{
   // the search itself matches case-insensitively, so a re-cased refinement
   // is still a subset: rows matching "ABc" all match a search for "ab"
   EXPECT_TRUE(detail::isSearchSubset("ab", "ABc"));
   EXPECT_TRUE(detail::isSearchSubset("WAL", "walnuts"));
   EXPECT_TRUE(detail::isSearchSubset("abc", "xAbCy"));

   // case-insensitivity must not manufacture subsets that are not there
   EXPECT_FALSE(detail::isSearchSubset("ABCD", "abc"));
}

TEST(DataViewerTest, SearchSubset_EmptySearchIsSupersetOfAll)
{
   // a working copy built with no search holds every (filtered) row
   EXPECT_TRUE(detail::isSearchSubset("", "anything"));
}

TEST(DataViewerTest, SearchSubset_BackspacedSearchIsNotSubset)
{
   EXPECT_FALSE(detail::isSearchSubset("abcd", "abc"));
   EXPECT_FALSE(detail::isSearchSubset("abc", ""));
}

TEST(DataViewerTest, SearchSubset_FilterLookalikeIsLiteralText)
{
   // a search that merely looks like a "type|value" filter must be compared
   // as text: rows containing "numeric|12_18" are unrelated to rows
   // containing "numeric|10_20", even though 12-18 is inside 10-20
   EXPECT_FALSE(detail::isSearchSubset("numeric|10_20", "numeric|12_18"));
   EXPECT_TRUE(detail::isSearchSubset("numeric|1", "numeric|12_18"));
}

// isFilterSubset: column filters are structured "type|value" strings.

TEST(DataViewerTest, FilterSubset_IdenticalFilter)
{
   EXPECT_TRUE(detail::isFilterSubset("character|abc", "character|abc"));
   EXPECT_TRUE(detail::isFilterSubset("", ""));
}

TEST(DataViewerTest, FilterSubset_CharacterExtensionIsSubset)
{
   EXPECT_TRUE(detail::isFilterSubset("character|walnut", "character|walnuts"));
   EXPECT_FALSE(detail::isFilterSubset("character|walnuts", "character|walnut"));
}

TEST(DataViewerTest, FilterSubset_NumericRangeInclusion)
{
   EXPECT_TRUE(detail::isFilterSubset("numeric|2_30", "numeric|5_10"));
   EXPECT_FALSE(detail::isFilterSubset("numeric|5_10", "numeric|2_30"));
}

TEST(DataViewerTest, FilterSubset_FactorMustBeIdentical)
{
   EXPECT_TRUE(detail::isFilterSubset("factor|2", "factor|2"));
   EXPECT_FALSE(detail::isFilterSubset("factor|2", "factor|3"));
}

TEST(DataViewerTest, FilterSubset_UnparseableFilterIsNotSubset)
{
   // bare strings (no "type|value" separator) can't be proven subsets
   EXPECT_FALSE(detail::isFilterSubset("abc", "abcd"));
}

// shapeChanged: binding a previously unbound object to NULL must change the
// shape, since an unbound object's observed SEXP may itself read as NULL.
// NULL has no names or row count, and NCOL(NULL) is 0 (1 before R 4.4), so
// the unknown shape's -1 column count is what tells them apart.
TEST(DataViewerTest, ShapeChanged_UnboundDiffersFromNull)
{
   detail::FrameShape unbound = detail::frameShape(nullptr);
   detail::FrameShape null = detail::frameShape(R_NilValue);
   EXPECT_TRUE(detail::shapeChanged(unbound, null));
   EXPECT_FALSE(detail::shapeChanged(null, detail::frameShape(R_NilValue)));
}

// with no object of the requested name in the viewed environment and no
// cached copy, the /grid_data handler evaluates the name, which can find
// anything. a function or an atomic vector was then read as a list of
// columns, and R's error for that longjmped past the handler, leaving the
// request unanswered. so did a lookup that failed, since the handler then
// used the lookup function itself as the data (#19929)
TEST(DataViewerTest, GridData_AnswersWhenNameFindsNonFrame)
{
   // '.rs.test.gridDataShadow' is a data frame in the global environment, and
   // a binding that can't be read in an attached one
   core::Error error = r::exec::executeString(R"EOF(
      assign(
         ".rs.test.gridData",
         list(
            frame  = data.frame(x = 1:3),
            tibble = structure(data.frame(x = 1:3), class = c("tbl_df", "tbl", "data.frame")),
            chr    = c("a", "b"),
            fn     = function() NULL
         ),
         envir = globalenv()
      )
      assign(".rs.test.gridDataShadow", data.frame(x = 1:3), envir = globalenv())
      makeActiveBinding(
         ".rs.test.gridDataShadow",
         function() stop("no value"),
         attach(NULL, name = ".rs.test.gridDataEnv")
      )
   )EOF");
   ASSERT_FALSE(error) << error.asString();

   BOOST_SCOPE_EXIT(void)
   {
      r::exec::executeString(R"EOF(
         detach(".rs.test.gridDataEnv", character.only = TRUE)
         rm(".rs.test.gridData", ".rs.test.gridDataShadow", envir = globalenv())
      )EOF");
   }
   BOOST_SCOPE_EXIT_END

   boost::optional<core::http::UriAsyncHandlerFunctionVariant> handler =
         uri_handlers::handlers().handlerFor("/grid_data");
   ASSERT_TRUE(handler);

   struct Case
   {
      std::string env;
      std::string obj;
      int status;
   };

   std::vector<Case> cases = {
      // an expression that finds a data frame, as the help preview sends
      { "", ".rs.test.gridData$frame", core::http::status::Ok },
      { "", ".rs.test.gridData$tibble", core::http::status::Ok },

      { "", ".rs.test.gridData$chr", core::http::status::NotFound },
      { "", ".rs.test.gridData$fn", core::http::status::NotFound },
      { "", ".rs.test.gridData$missing", core::http::status::NotFound },

      // a function on the search path, as 'df' finds stats::df
      { "", "Sys.time", core::http::status::NotFound },

      // an object whose value can't be read is not looked for elsewhere, where
      // the name finds a different object
      { "", ".rs.test.gridDataShadow", core::http::status::Ok },
      { ".rs.test.gridDataEnv", ".rs.test.gridDataShadow", core::http::status::NotFound },
   };

   for (const Case& testCase : cases)
   {
      std::string label = "env '" + testCase.env + "', obj '" + testCase.obj + "'";

      core::http::Request request;
      request.setBody(
            "env=" + core::http::util::urlEncode(testCase.env, true) +
            "&obj=" + core::http::util::urlEncode(testCase.obj, true) +
            "&draw=1&start=0&length=50");

      // run protected, so that an R error escaping the handler fails this
      // test instead of ending the test run
      int status = 0;
      error = r::exec::executeSafely([&]() {
         core::http::visitHandler(*handler, request, [&](core::http::Response* pResponse) {
            status = pResponse->statusCode();
         });
      });
      EXPECT_FALSE(error) << label << ": " << error.asString();
      EXPECT_EQ(testCase.status, status) << label;
   }
}

} // anonymous namespace
} // namespace viewer
} // namespace data
} // namespace modules
} // namespace session
} // namespace rstudio
