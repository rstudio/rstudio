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

#include <server_core/sessions/SessionSignature.hpp>

#include <shared_core/Error.hpp>
#include <core/http/HeaderCookieConstants.hpp>
#include <core/http/Request.hpp>
#include <core/http/Util.hpp>
#include <core/system/Crypto.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace server_core {
namespace sessions {

namespace {

const char* const kUser = "alice";
const char* const kSecret = "the postback secret of this session";
const char* const kOtherSecret = "the postback secret of another session";

const char* const kSystemUserHeader = "X-RStudioSystemUserIdentity";
const char* const kDisplayUserHeader = "X-RStudioUserIdentity";

// a request as rserver sends one to a session
void initServerRequest(http::Request* pRequest)
{
   pRequest->setMethod("POST");
   pRequest->setUri("/rpc/askpass_completed");
   pRequest->setHeader(kDisplayUserHeader, kUser);
   pRequest->setBody(R"({"method":"askpass_completed","params":["hunter2"]})");
}

// a request as a session sends one to itself (see sendSessionRequest)
void initPostbackRequest(http::Request* pRequest)
{
   initServerRequest(pRequest);
   pRequest->setHeader(kSessionPostbackHeader, "1");
}

std::string httpDateFromNow(int seconds)
{
   return http::util::httpDate(
      boost::posix_time::second_clock::universal_time() + boost::posix_time::seconds(seconds));
}

} // anonymous namespace

TEST(SessionSignatureTest, SecretSignatureVerifies)
{
   http::Request request;
   initPostbackRequest(&request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, request));

   EXPECT_FALSE(request.headerValue(kRStudioMessageSignature).empty());
   EXPECT_FALSE(request.headerValue("Date").empty());
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, kUser, request));

   // no expected user: a session running as root takes the request's word
   EXPECT_FALSE(verifyRequestSignatureWithSecret(kSecret, std::string(), request));
}

TEST(SessionSignatureTest, SecretSignatureRejectsAnotherSecret)
{
   http::Request request;
   initPostbackRequest(&request);
   ASSERT_FALSE(signRequestWithSecret(kOtherSecret, request));

   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST(SessionSignatureTest, SecretSignatureRejectsChangedBody)
{
   http::Request request;
   initPostbackRequest(&request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, request));

   request.setBody(R"({"method":"askpass_completed","params":["hunter3"]})");
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST(SessionSignatureTest, SecretSignatureRejectsChangedUser)
{
   http::Request request;
   initPostbackRequest(&request);
   ASSERT_FALSE(signRequestWithSecret(kSecret, request));

   // signed by alice, but the session belongs to bob
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "bob", request));

   // and a request relabelled as bob's no longer matches what alice signed
   request.setHeader(kDisplayUserHeader, "bob");
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "bob", request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, std::string(), request));
}

TEST(SessionSignatureTest, SecretSignatureRejectsChangedDate)
{
   http::Request request;
   initPostbackRequest(&request);
   request.setHeader("Date", httpDateFromNow(0));
   ASSERT_FALSE(signRequestWithSecret(kSecret, request));

   // still fresh, but not the date that was signed
   request.setHeader("Date", httpDateFromNow(10));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST(SessionSignatureTest, SecretSignatureRejectsStaleRequest)
{
   http::Request request;
   initPostbackRequest(&request);
   request.setHeader("Date", httpDateFromNow(-300));
   ASSERT_FALSE(signRequestWithSecret(kSecret, request));

   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, request));
}

TEST(SessionSignatureTest, SecretSignatureRequiresSignatureAndUser)
{
   http::Request unsignedRequest;
   initPostbackRequest(&unsignedRequest);
   unsignedRequest.setHeader("Date", httpDateFromNow(0));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, unsignedRequest));

   http::Request anonymousRequest;
   anonymousRequest.setBody("{}");
   EXPECT_TRUE(signRequestWithSecret(kSecret, anonymousRequest));
}

// A session that failed to generate its secret holds an empty one, and so
// does a process that was not started by the session.
TEST(SessionSignatureTest, EmptySecretSignsAndVerifiesNothing)
{
   http::Request request;
   initPostbackRequest(&request);
   EXPECT_TRUE(signRequestWithSecret(std::string(), request));
   EXPECT_TRUE(request.headerValue(kRStudioMessageSignature).empty());

   ASSERT_FALSE(signRequestWithSecret(kSecret, request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(std::string(), kUser, request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(std::string(), std::string(), request));
}

// rserver's requests keep their key pair, and each kind of signature is
// rejected where the other is expected.
TEST(SessionSignatureTest, KeyPairSignatureVerifiesAndIsNotInterchangeable)
{
   std::string publicKey, privateKey;
   ASSERT_FALSE(core::system::crypto::generateRsaKeyPair(&publicKey, &privateKey));

   http::Request request;
   initServerRequest(&request);
   request.setHeader(kSystemUserHeader, "alice-system");
   ASSERT_FALSE(signRequest(privateKey, request));

   EXPECT_FALSE(verifyRequestSignature(publicKey, "alice-system", request));
   EXPECT_FALSE(verifyRequestSignature(publicKey, request));
   EXPECT_TRUE(verifyRequestSignature(publicKey, "bob", request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, "alice-system", request));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(publicKey, "alice-system", request));

   http::Request postback;
   initPostbackRequest(&postback);
   ASSERT_FALSE(signRequestWithSecret(kSecret, postback));
   EXPECT_TRUE(verifyRequestSignature(publicKey, kUser, postback));

   // a sender that knows only the public key cannot pass it off as the secret
   http::Request forged;
   initPostbackRequest(&forged);
   ASSERT_FALSE(signRequestWithSecret(publicKey, forged));
   EXPECT_TRUE(verifyRequestSignature(publicKey, kUser, forged));
   EXPECT_TRUE(verifyRequestSignatureWithSecret(kSecret, kUser, forged));
}

// What a session does with a request: the marker picks the credential, and a
// request passes only when signed with the one its marker names.
TEST(SessionSignatureTest, SessionRequestIsVerifiedWithTheCredentialItsMarkerNames)
{
   std::string publicKey, privateKey;
   ASSERT_FALSE(core::system::crypto::generateRsaKeyPair(&publicKey, &privateKey));

   http::Request fromServer;
   initServerRequest(&fromServer);
   ASSERT_FALSE(signRequest(privateKey, fromServer));
   EXPECT_FALSE(verifySessionRequestSignature(publicKey, kSecret, kUser, fromServer));

   http::Request postback;
   initPostbackRequest(&postback);
   ASSERT_FALSE(signRequestWithSecret(kSecret, postback));
   EXPECT_FALSE(verifySessionRequestSignature(publicKey, kSecret, kUser, postback));

   // the same signatures under the other marker
   fromServer.setHeader(kSessionPostbackHeader, "1");
   EXPECT_TRUE(verifySessionRequestSignature(publicKey, kSecret, kUser, fromServer));
   postback.setHeader(kSessionPostbackHeader, "0");
   EXPECT_TRUE(verifySessionRequestSignature(publicKey, kSecret, kUser, postback));

   // the public key is no secret: a postback signed with it as one is refused
   http::Request forged;
   initPostbackRequest(&forged);
   ASSERT_FALSE(signRequestWithSecret(publicKey, forged));
   EXPECT_TRUE(verifySessionRequestSignature(publicKey, kSecret, kUser, forged));

   // and a session with no secret takes no postbacks at all
   postback.setHeader(kSessionPostbackHeader, "1");
   EXPECT_TRUE(verifySessionRequestSignature(publicKey, std::string(), kUser, postback));
   EXPECT_FALSE(verifySessionRequestSignature(publicKey, kSecret, kUser, postback));
}

} // namespace sessions
} // namespace server_core
} // namespace rstudio
