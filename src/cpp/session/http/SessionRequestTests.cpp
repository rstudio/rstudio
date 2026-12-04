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

// ahead of SessionRequest.hpp: the listener's headers say http:: for
// core::http, which session::http would hide once it is declared
#include "SessionTcpIpHttpConnectionListener.hpp"

#include <session/http/SessionRequest.hpp>

// requests are signed only where sessions verify signatures (see session-config.h)
#ifdef RSTUDIO_SERVER

#include <string>
#include <thread>

#include <boost/date_time/posix_time/posix_time.hpp>

#include <gtest/gtest.h>

#include <shared_core/Error.hpp>

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/system/Environment.hpp>
#include <core/system/System.hpp>

#include <server_core/sessions/SessionSignature.hpp>

#include <session/SessionConstants.hpp>
#include <session/SessionHttpConnection.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace tests {

namespace {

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
   TcpIpHttpConnectionListener listener("127.0.0.1", "0", std::string());
   ASSERT_FALSE(listener.start());

   ScopedEnv port(kRSessionStandalonePortNumber, std::to_string(listener.getLocalEndpoint().port()));
   ScopedEnv secret(kRSessionPostbackSecret, kSecret);
   ScopedEnv noSharedSecret("RS_SHARED_SECRET", std::string());

   Error sendError;
   core::http::Response response;
   std::thread sender([&]() {
      sendError = http::sendSessionRequest(
         kLocalUriLocationPrefix kPostbackUriScope "openfile",
         "file.R",
         false,
         &response);
   });

   boost::shared_ptr<HttpConnection> ptrConnection =
      listener.mainConnectionQueue().dequeConnection(boost::posix_time::seconds(10));
   if (ptrConnection)
   {
      const core::http::Request& request = ptrConnection->request();
      std::string user = core::system::username();

      EXPECT_EQ("file.R", request.body());
      EXPECT_FALSE(server_core::sessions::verifySessionRequestSignature(std::string(), kSecret, user, request));
      EXPECT_TRUE(server_core::sessions::verifySessionRequestSignature(std::string(), kOtherSecret, user, request));

      core::http::Response reply;
      reply.setStatusCode(core::http::status::Ok);
      ptrConnection->sendResponse(reply);
   }

   // with no connection there is nothing to answer, and stopping the listener
   // is what ends the sender's wait
   listener.stop();
   sender.join();

   ASSERT_TRUE(ptrConnection) << "the request never reached the listener";
   EXPECT_FALSE(sendError);
   EXPECT_EQ(core::http::status::Ok, response.statusCode());
}

} // namespace tests
} // namespace session
} // namespace rstudio

#endif // RSTUDIO_SERVER
