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
#include <vector>

#include <boost/date_time/posix_time/posix_time.hpp>

#include <shared_core/Error.hpp>

#include <core/http/HeaderCookieConstants.hpp>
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

const char* const kUser = "alice";
const char* const kSecret = "the postback secret of this session";
const char* const kOtherSecret = "the postback secret of another session";

// a request as a session sends one to itself (see sendSessionRequest)
void initPostbackRequest(http::Request& request)
{
   request.setMethod("POST");
   request.setUri("/rpc/askpass_completed");
   request.setBody(R"({"method":"askpass_completed","params":["hunter2"]})");
   request.setHeader(kDisplayIdentityHeader, kUser);
   request.setHeader(kSessionPostbackHeader, "1");
}

std::string httpDateFromNow(int seconds)
{
   return http::util::httpDate(
         boost::posix_time::second_clock::universal_time() +
         boost::posix_time::seconds(seconds));
}

// Signs for kUser as signRequestWithSecret does, but with a date of the
// test's choosing, which the signer itself takes from nobody.
void signWithSecretAt(const std::string& secret,
                      const std::string& date,
                      http::Request& request)
{
   std::string payload = std::string(kUser) + "\n" + date + "\n" + request.body();

   std::vector<unsigned char> hmac;
   Error error = core::system::crypto::HMAC_SHA2(payload, secret, &hmac);
   ASSERT_FALSE(error) << error.asString();

   std::string signature;
   error = core::system::crypto::base64Encode(hmac, signature);
   ASSERT_FALSE(error) << error.asString();

   request.setHeader(kSystemIdentityHeader, kUser);
   request.setHeader("Date", date);
   request.setHeader(kRStudioMessageSignature, signature);
}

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

TEST_F(SessionSignatureTest, SecretSignatureVerifies)
{
   http::Request request;
   initPostbackRequest(request);

   Error error = signRequestWithSecret(kSecret, kUser, request);
   ASSERT_FALSE(error) << error.asString();

   EXPECT_EQ(request.headerValue(kSystemIdentityHeader), kUser);
   EXPECT_FALSE(request.headerValue(kRStudioMessageSignature).empty());
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, kUser, request));

   // no expected user: a session running as root takes the request's word
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, std::string(), request));
}

// What signRequest does with the headers a request arrives with, a signature
// made with a secret does too.
TEST_F(SessionSignatureTest, SecretSignatureReplacesIdentityAndDateOnRequest)
{
   http::Request request;
   initPostbackRequest(request);
   request.setHeader(kSystemIdentityHeader, "bob");
   request.setHeader("Date", httpDateFromNow(30));

   boost::posix_time::ptime before = boost::posix_time::second_clock::universal_time();
   Error error = signRequestWithSecret(kSecret, kUser, request);
   boost::posix_time::ptime after = boost::posix_time::second_clock::universal_time();
   ASSERT_FALSE(error) << error.asString();

   EXPECT_EQ(request.headerValue(kSystemIdentityHeader), kUser);
   expectDateStampedBetween(request, before, after);
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "bob", request));
}

TEST_F(SessionSignatureTest, SecretSignatureRejectsAnotherSecret)
{
   http::Request request;
   initPostbackRequest(request);
   ASSERT_FALSE(signRequestWithSecret(kOtherSecret, kUser, request));

   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST_F(SessionSignatureTest, SecretSignatureRejectsChangedBody)
{
   http::Request request;
   initPostbackRequest(request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, request));

   request.setBody(R"({"method":"askpass_completed","params":["hunter3"]})");
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST_F(SessionSignatureTest, SecretSignatureRejectsChangedUser)
{
   http::Request request;
   initPostbackRequest(request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, request));

   // signed for alice, but the session belongs to bob
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "bob", request));

   // and a request relabelled as bob's no longer matches what was signed
   request.setHeader(kSystemIdentityHeader, "bob");
   request.setHeader(kDisplayIdentityHeader, "bob");
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "bob", request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, std::string(), request));
}

TEST_F(SessionSignatureTest, SecretSignatureRejectsChangedDate)
{
   http::Request request;
   initPostbackRequest(request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, request));

   // still fresh, but not the date that was signed
   request.setHeader("Date", httpDateFromNow(10));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

// The signer only signs for the present, so a request that is stale and
// still correctly signed has to be made by hand. An hour is past any window a
// session allows.
TEST_F(SessionSignatureTest, SecretSignatureRejectsStaleRequest)
{
   http::Request fresh;
   initPostbackRequest(fresh);
   signWithSecretAt(kSecret, httpDateFromNow(0), fresh);
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, kUser, fresh));

   http::Request stale;
   initPostbackRequest(stale);
   signWithSecretAt(kSecret, httpDateFromNow(-3600), stale);
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, stale));
}

TEST_F(SessionSignatureTest, SecretSignatureRequiresSignatureAndUser)
{
   http::Request unsignedRequest;
   initPostbackRequest(unsignedRequest);
   unsignedRequest.setHeader("Date", httpDateFromNow(0));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, unsignedRequest));

   http::Request request;
   initPostbackRequest(request);
   EXPECT_TRUE(signRequestWithSecret(kSecret, std::string(), request));
   EXPECT_FALSE(request.containsHeader(kRStudioMessageSignature));
   EXPECT_FALSE(request.containsHeader(kSystemIdentityHeader));
}

// A session that failed to generate its secret holds an empty one, and so
// does a process that was not started by the session.
TEST_F(SessionSignatureTest, EmptySecretSignsAndVerifiesNothing)
{
   http::Request request;
   initPostbackRequest(request);
   EXPECT_TRUE(signRequestWithSecret(std::string(), kUser, request));
   EXPECT_FALSE(request.containsHeader(kRStudioMessageSignature));

   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(std::string(), kUser, request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(std::string(), std::string(), request));
}

// rserver's requests keep their key pair, and each kind of signature is
// rejected where the other is expected.
TEST_F(SessionSignatureTest, KeyPairAndSecretSignaturesAreNotInterchangeable)
{
   http::Request fromServer;
   initRequest(kUser, fromServer);
   ASSERT_FALSE(signRequest(s_privateKey, kUser, fromServer));

   EXPECT_FALSE(verifyRequestSignature(s_publicKey, kUser, fromServer));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, fromServer));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(s_publicKey, kUser, fromServer));

   http::Request postback;
   initPostbackRequest(postback);
   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, postback));
   EXPECT_TRUE(verifyRequestSignature(s_publicKey, kUser, postback));

   // a sender that knows only the public key cannot pass it off as the secret
   http::Request forged;
   initPostbackRequest(forged);
   ASSERT_FALSE(signRequestWithSecret(s_publicKey, kUser, forged));
   EXPECT_TRUE(verifyRequestSignature(s_publicKey, kUser, forged));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, forged));
}

// What a session does with a request: the marker picks the credential, and a
// request passes only when signed with the one its marker names.
TEST_F(SessionSignatureTest, SessionRequestIsVerifiedWithTheCredentialItsMarkerNames)
{
   http::Request fromServer;
   initRequest(kUser, fromServer);
   ASSERT_FALSE(signRequest(s_privateKey, kUser, fromServer));
   EXPECT_FALSE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, fromServer));

   http::Request postback;
   initPostbackRequest(postback);
   ASSERT_FALSE(signRequestWithSecret(kSecret, kUser, postback));
   EXPECT_FALSE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, postback));

   // the same signatures under the other marker
   fromServer.setHeader(kSessionPostbackHeader, "1");
   EXPECT_TRUE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, fromServer));
   postback.setHeader(kSessionPostbackHeader, "0");
   EXPECT_TRUE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, postback));

   // the public key is no secret: a postback signed with it as one is refused
   http::Request forged;
   initPostbackRequest(forged);
   ASSERT_FALSE(signRequestWithSecret(s_publicKey, kUser, forged));
   EXPECT_TRUE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, forged));

   // and a session with no secret takes no postbacks at all
   postback.setHeader(kSessionPostbackHeader, "1");
   EXPECT_TRUE(verifySessionRequestSignature(s_publicKey, std::string(), kUser, postback));
   EXPECT_FALSE(verifySessionRequestSignature(s_publicKey, kSecret, kUser, postback));
}

} // namespace sessions
} // namespace server_core
} // namespace rstudio
