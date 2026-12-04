/*
 * SessionRequestTests.cpp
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

#include <session/http/SessionRequest.hpp>

// requests are signed only where sessions verify signatures (see session-config.h)
#ifdef RSTUDIO_SERVER

#include <string>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

#include <core/http/Request.hpp>
#include <core/system/Environment.hpp>
#include <core/system/System.hpp>

#include <server_core/sessions/SessionSignature.hpp>

#include <session/SessionConstants.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace tests {

namespace {

const char* const kUri = kLocalUriLocationPrefix kPostbackUriScope "openfile";
const char* const kSecret = "the postback secret of this session";
const char* const kOtherSecret = "the postback secret of another session";

// Sets an environment variable for a test, or unsets it when given no value,
// and puts back what was there.
class ScopedEnv
{
public:
   ScopedEnv(const std::string& name, const std::string& value)
      : name_(name),
        previous_(core::system::getenv(name))
   {
      set(value);
   }

   ~ScopedEnv()
   {
      set(previous_);
   }

private:
   void set(const std::string& value)
   {
      if (value.empty())
         core::system::unsetenv(name_);
      else
         core::system::setenv(name_, value);
   }

   std::string name_;
   std::string previous_;
};

} // anonymous namespace

// What rpostback does: it is handed the session's port and secret through the
// environment, and the session checks its request as it would any postback.
TEST(SessionRequestTest, TcpRequestIsSignedWithThePostbackSecret)
{
   ScopedEnv port(kRSessionStandalonePortNumber, "4242");
   ScopedEnv secret(kRSessionPostbackSecret, kSecret);
   ScopedEnv noSharedSecret("RS_SHARED_SECRET", std::string());

   core::http::Request request;
   std::string tcpipPort;
   FilePath streamPath;
   ASSERT_FALSE(http::prepareSessionRequest(kUri, "file.R", &request, &tcpipPort, &streamPath));

   EXPECT_EQ("4242", tcpipPort);
   EXPECT_EQ(kUri, request.uri());
   EXPECT_EQ("file.R", request.body());

   std::string user = core::system::username();
   EXPECT_FALSE(server_core::sessions::verifySessionRequestSignature(std::string(), kSecret, user, request));
   EXPECT_TRUE(server_core::sessions::verifySessionRequestSignature(std::string(), kOtherSecret, user, request));
}

// A process that the session didn't start has no secret, and sends nothing.
TEST(SessionRequestTest, TcpRequestIsNotPreparedWithoutACredential)
{
   ScopedEnv port(kRSessionStandalonePortNumber, "4242");
   ScopedEnv noSecret(kRSessionPostbackSecret, std::string());
   ScopedEnv noSharedSecret("RS_SHARED_SECRET", std::string());

   core::http::Request request;
   std::string tcpipPort;
   FilePath streamPath;
   EXPECT_TRUE(http::prepareSessionRequest(kUri, "file.R", &request, &tcpipPort, &streamPath));
   EXPECT_TRUE(tcpipPort.empty());
}

// A desktop session's shared secret takes the signature's place.
TEST(SessionRequestTest, TcpRequestCarriesTheSharedSecretWhenThereIsOne)
{
   ScopedEnv port(kRSessionStandalonePortNumber, "4242");
   ScopedEnv secret(kRSessionPostbackSecret, kSecret);
   ScopedEnv sharedSecret("RS_SHARED_SECRET", "the shared secret");

   core::http::Request request;
   std::string tcpipPort;
   FilePath streamPath;
   ASSERT_FALSE(http::prepareSessionRequest(kUri, "file.R", &request, &tcpipPort, &streamPath));

   EXPECT_EQ("4242", tcpipPort);
   EXPECT_EQ("the shared secret", request.headerValue("X-Shared-Secret"));
   EXPECT_TRUE(request.headerValue(kRStudioMessageSignature).empty());
}

} // namespace tests
} // namespace session
} // namespace rstudio

#endif // RSTUDIO_SERVER
