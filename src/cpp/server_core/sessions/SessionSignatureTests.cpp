/*
 * SessionSignatureTests.cpp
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

#include <boost/date_time/posix_time/posix_time.hpp>

#include <shared_core/Error.hpp>

#include <core/http/Request.hpp>
#include <core/http/Util.hpp>
#include <core/system/Crypto.hpp>

#include <server_core/sessions/SessionSignature.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace server_core {
namespace sessions {

namespace {

const char* const kSystemIdentityHeader = "X-RStudioSystemUserIdentity";
const char* const kDisplayIdentityHeader = "X-RStudioUserIdentity";

class SessionSignatureTest : public ::testing::Test
{
protected:
   static void SetUpTestSuite()
   {
      Error error = core::system::crypto::generateRsaKeyPair(&s_publicKey, &s_privateKey);
      ASSERT_FALSE(error) << error.asString();
   }

   // The display identity is not always the session owner's user name:
   // proxied authentication can put a display name there.
   static void initRequest(const std::string& displayIdentity, http::Request& request)
   {
      request.setMethod("POST");
      request.setUri("/rpc/some_method");
      request.setBody("{\"method\":\"some_method\"}");
      request.setHeader(kDisplayIdentityHeader, displayIdentity);
   }

   // A date a client could send that a session would still accept, which is
   // the case that matters: a signer that kept it would produce a signature
   // that verifies.
   static std::string clientDateInsideWindow()
   {
      return http::util::httpDate(
            boost::posix_time::second_clock::universal_time() +
            boost::posix_time::minutes(5));
   }

   static void expectDateStampedBetween(const http::Request& request,
                                        const boost::posix_time::ptime& before,
                                        const boost::posix_time::ptime& after)
   {
      boost::posix_time::ptime stamped =
            http::util::parseHttpDate(request.headerValue("Date"));
      EXPECT_GE(stamped, before);
      EXPECT_LE(stamped, after);
   }

   static std::string s_publicKey;
   static std::string s_privateKey;
};

std::string SessionSignatureTest::s_publicKey;
std::string SessionSignatureTest::s_privateKey;

} // anonymous namespace

TEST_F(SessionSignatureTest, SignatureVerifiesForTheSessionOwner)
{
   http::Request request;
   initRequest("Alice Smith", request);

   Error error = signRequest(s_privateKey, "alice", request);
   ASSERT_FALSE(error) << error.asString();

   EXPECT_EQ(request.headerValue(kSystemIdentityHeader), "alice");
   EXPECT_FALSE(verifyRequestSignature(s_publicKey, "alice", request));
   EXPECT_TRUE(verifyRequestSignature(s_publicKey, "Alice Smith", request));
}

// A session running as root has no user of its own to expect, and accepts a
// signature that names either identity header's user.
TEST_F(SessionSignatureTest, SignatureVerifiesWithoutAnExpectedUser)
{
   http::Request request;
   initRequest("Alice Smith", request);

   Error error = signRequest(s_privateKey, "alice", request);
   ASSERT_FALSE(error) << error.asString();

   EXPECT_FALSE(verifyRequestSignature(s_publicKey, request));
}

// rstudio-pro#13876: the user a signature names has to be the one the caller
// decided on, whatever identity header the request arrived with.
TEST_F(SessionSignatureTest, SignatureReplacesSystemIdentityHeaderOnRequest)
{
   http::Request request;
   initRequest("alice", request);
   request.setHeader(kSystemIdentityHeader, "bob");

   Error error = signRequest(s_privateKey, "alice", request);
   ASSERT_FALSE(error) << error.asString();

   EXPECT_EQ(request.headerValue(kSystemIdentityHeader), "alice");
   EXPECT_TRUE(verifyRequestSignature(s_publicKey, "bob", request));
   EXPECT_FALSE(verifyRequestSignature(s_publicKey, "alice", request));
}

// rstudio-pro#13876: the signed date is what limits how long a signature is
// good for, so it cannot be one the request arrived with.
TEST_F(SessionSignatureTest, SignatureReplacesDateHeaderOnRequest)
{
   http::Request request;
   initRequest("alice", request);
   request.setHeader("Date", clientDateInsideWindow());

   boost::posix_time::ptime before = boost::posix_time::second_clock::universal_time();
   Error error = signRequest(s_privateKey, "alice", request);
   boost::posix_time::ptime after = boost::posix_time::second_clock::universal_time();
   ASSERT_FALSE(error) << error.asString();

   expectDateStampedBetween(request, before, after);
   EXPECT_FALSE(verifyRequestSignature(s_publicKey, "alice", request));
}

TEST_F(SessionSignatureTest, SigningForNoUserIsAnError)
{
   http::Request request;
   initRequest("alice", request);

   EXPECT_TRUE(signRequest(s_privateKey, std::string(), request));
   EXPECT_FALSE(request.containsHeader(kRStudioMessageSignature));
   EXPECT_FALSE(request.containsHeader(kSystemIdentityHeader));
}

TEST_F(SessionSignatureTest, SignatureWithoutUserVerifiesAndReplacesDate)
{
   http::Request request;
   request.setMethod("GET");
   request.setUri("/v1/jobs");
   request.setHeader("Date", clientDateInsideWindow());

   boost::posix_time::ptime before = boost::posix_time::second_clock::universal_time();
   Error error = signRequestWithoutUser(s_privateKey, request);
   boost::posix_time::ptime after = boost::posix_time::second_clock::universal_time();
   ASSERT_FALSE(error) << error.asString();

   expectDateStampedBetween(request, before, after);
   EXPECT_FALSE(request.containsHeader(kSystemIdentityHeader));
   EXPECT_FALSE(verifyRequestSignature(s_publicKey, request, false));
}

} // namespace sessions
} // namespace server_core
} // namespace rstudio
