/*
 * ServerRequestBodyLimitTests.cpp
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

#include "ServerRequestBodyLimit.hpp"

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>

#include <gtest/gtest.h>

using namespace rstudio::core;

namespace rstudio {
namespace server {
namespace tests {

namespace {

const uintmax_t kLimit = 1000;

// http::Request cannot be copied, so it cannot be returned from a helper
class RequestWithBodyOf : public http::Request
{
public:
   explicit RequestWithBodyOf(uintmax_t contentLength)
   {
      setContentLength(contentLength);
   }
};

// answers every request the same way, and counts how often it is asked
class SignIn
{
public:
   explicit SignIn(bool signedIn)
      : signedIn_(signedIn)
   {
   }

   SignedInCheck check()
   {
      return [this](const http::Request&)
      {
         ++calls;
         return signedIn_;
      };
   }

   int calls = 0;

private:
   bool signedIn_;
};

} // anonymous namespace

TEST(ServerRequestBodyLimitTest, BodyOverTheLimitIsRefusedWithoutASignIn)
{
   SignIn signIn(false);
   boost::shared_ptr<http::Response> pResponse =
      unauthenticatedBodyRefusal(RequestWithBodyOf(kLimit + 1), kLimit, signIn.check());

   ASSERT_TRUE(pResponse);
   EXPECT_EQ(http::status::ContentTooLarge, pResponse->statusCode());
}

TEST(ServerRequestBodyLimitTest, BodyOverTheLimitIsReadWithASignIn)
{
   SignIn signIn(true);
   EXPECT_FALSE(unauthenticatedBodyRefusal(RequestWithBodyOf(kLimit + 1), kLimit, signIn.check()));
   EXPECT_EQ(1, signIn.calls);
}

TEST(ServerRequestBodyLimitTest, BodyAtTheLimitIsReadWithoutCheckingTheSignIn)
{
   SignIn signIn(false);
   EXPECT_FALSE(unauthenticatedBodyRefusal(RequestWithBodyOf(kLimit), kLimit, signIn.check()));
   EXPECT_EQ(0, signIn.calls);
}

TEST(ServerRequestBodyLimitTest, RequestWithNoBodyIsNotRefused)
{
   SignIn signIn(false);
   EXPECT_FALSE(unauthenticatedBodyRefusal(http::Request(), kLimit, signIn.check()));
   EXPECT_EQ(0, signIn.calls);
}

TEST(ServerRequestBodyLimitTest, ZeroRemovesTheLimit)
{
   SignIn signIn(false);
   EXPECT_FALSE(unauthenticatedBodyRefusal(RequestWithBodyOf(kLimit + 1), 0, signIn.check()));
   EXPECT_EQ(0, signIn.calls);
}

} // namespace tests
} // namespace server
} // namespace rstudio
