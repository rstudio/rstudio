/*
 * SessionFilesTests.cpp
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

#include <string>

#include <gtest/gtest.h>

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>

#include <session/SessionConstants.hpp>
#include <session/SessionOptions.hpp>

#include "SessionFiles.hpp"

namespace rstudio {
namespace session {
namespace tests {

using namespace rstudio::core;
using modules::files::handleFileExportRequestForTesting;
using modules::files::handleFilesRequestForTesting;

namespace {

const char* const kHost = "rstudio.example.com";

// GET uri, with the given header (if any), through the /files/ handler
void requestFiles(const std::string& uri,
                  const std::string& headerName,
                  const std::string& headerValue,
                  http::Response* pResponse)
{
   http::Request request;
   request.setMethod("GET");
   request.setUri(uri);
   request.setHeader("Host", kHost);
   if (!headerName.empty())
      request.setHeader(headerName, headerValue);
   handleFilesRequestForTesting(request, pResponse);
}

} // anonymous namespace

// rstudio-pro#10980: /files/ serves the user's own HTML as text/html, so a
// page on another site that loads one runs it in the session's origin. The
// handler refuses requests the browser marks as cross-site, and, from browsers
// that don't send Sec-Fetch-Site, a Referer from another origin.
//
// A refused request gets 400. To check that a request gets through, these ask
// for a path with "..", which the handler refuses with 404 just after this
// check, before it touches the file system.
class FilesRequestCrossSiteTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      // /files/ is only served in server mode (desktop builds run these tests
      // in desktop mode)
      if (session::options().programMode() != kSessionProgramModeServer)
         GTEST_SKIP() << "/files/ is only served in server mode";
   }
};

TEST_F(FilesRequestCrossSiteTest, RefusesARequestTheBrowserMarksCrossSite)
{
   for (const char* fetchSite : {"cross-site", "Cross-Site", "something-new"})
   {
      SCOPED_TRACE(fetchSite);
      http::Response response;
      requestFiles("/files/poc.html", "Sec-Fetch-Site", fetchSite, &response);
      EXPECT_EQ(http::status::BadRequest, response.statusCode());
      EXPECT_EQ("Cross-site request not allowed", response.body());
   }
}

TEST_F(FilesRequestCrossSiteTest, LetsThroughSameOriginSameSiteAndTypedRequests)
{
   for (const char* fetchSite : {"same-origin", "same-site", "none"})
   {
      SCOPED_TRACE(fetchSite);
      http::Response response;
      requestFiles("/files/../poc.html", "Sec-Fetch-Site", fetchSite, &response);
      EXPECT_EQ(http::status::NotFound, response.statusCode());
   }
}

TEST_F(FilesRequestCrossSiteTest, RefusesARefererFromAnotherOriginWithoutSecFetchSite)
{
   for (const char* referer : {"http://attacker.example.com/redirect",
                               "https://rstudio.example.com/s/abc/",   // other scheme
                               "http://rstudio.example.com:8787/",     // other port
                               "javascript:alert(1)"})
   {
      SCOPED_TRACE(referer);
      http::Response response;
      requestFiles("/files/poc.html", "Referer", referer, &response);
      EXPECT_EQ(http::status::BadRequest, response.statusCode());
      EXPECT_EQ("Cross-origin request not allowed", response.body());
   }
}

TEST_F(FilesRequestCrossSiteTest, LetsThroughASameOriginRefererOrNoHeaders)
{
   http::Response sameOrigin;
   requestFiles("/files/../poc.html", "Referer", std::string("http://") + kHost + "/s/abc/", &sameOrigin);
   EXPECT_EQ(http::status::NotFound, sameOrigin.statusCode());

   // older browsers send neither header for a typed URL
   http::Response noHeaders;
   requestFiles("/files/../poc.html", std::string(), std::string(), &noHeaders);
   EXPECT_EQ(http::status::NotFound, noHeaders.statusCode());
}

// rstudio-pro#6377: /export only answers a POST (with the CSRF token), so a
// link or a navigation can't start a download.
TEST(FileExportRequestTest, RefusesAGetWithMethodNotAllowed)
{
   http::Request request;
   request.setMethod("GET");
   request.setUri("/export/rstudio-export.zip?name=rstudio-export.zip&parent=~&file0=export.R");

   http::Response response;
   handleFileExportRequestForTesting(request, &response);

   EXPECT_EQ(http::status::MethodNotAllowed, response.statusCode());
   EXPECT_EQ("POST", response.headerValue("Allow"));
}

} // namespace tests
} // namespace session
} // namespace rstudio
