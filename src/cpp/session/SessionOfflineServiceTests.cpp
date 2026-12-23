/*
 * SessionOfflineServiceTests.cpp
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

#include "SessionOfflineService.hpp"

#include <chrono>
#include <string>

#include <boost/make_shared.hpp>

#include <gtest/gtest.h>

#include <core/http/CSRFToken.hpp>
#include <core/http/Request.hpp>
#include <core/http/Response.hpp>

#include <shared_core/json/Json.hpp>

#include <session/SessionConstants.hpp>
#include <session/SessionHttpConnection.hpp>
#include <session/SessionOptions.hpp>
#include <session/SessionPersistentState.hpp>

#include "SessionRpc.hpp"

namespace rstudio {
namespace session {
namespace tests {

namespace {

// a request that has been waiting in the main connection queue for a while;
// counts the responses sent on it, and keeps the last json-rpc one
class QueuedConnection : public HttpConnection
{
public:
   QueuedConnection(const std::string& method, const std::string& clientId)
      : received_(std::chrono::steady_clock::now() - std::chrono::seconds(5))
   {
      core::json::Object body;
      body["method"] = method;
      body["params"] = core::json::Array();
      if (!clientId.empty())
         body["clientId"] = clientId;
      body["clientVersion"] = "";

      request_.setMethod("POST");
      request_.setUri("/rpc/" + method);
      request_.setBody(body.write());

      // a session in server mode validates these for every rpc
      request_.setHeader(kCSRFTokenHeader, "token");
      request_.setHeader("Cookie", std::string(kCSRFTokenCookie) + "=token");
   }

   const core::http::Request& request() override { return request_; }
   void sendResponse(const core::http::Response&) override { ++responses; }
   void sendJsonRpcResponse(core::json::JsonRpcResponse& response) override
   {
      ++responses;
      lastResponse = response.getRawResponse();
   }
   void close() override {}
   std::string requestId() const override { return std::string(); }
   void setUploadHandler(const core::http::UriAsyncUploadHandlerFunction&) override {}
   bool isAsyncRpc() const override { return false; }
   std::chrono::steady_clock::time_point receivedTime() const override { return received_; }

   int responses = 0;
   core::json::Object lastResponse;

private:
   core::http::Request request_;
   std::chrono::steady_clock::time_point received_;
};

} // anonymous namespace

TEST(SessionOfflineServiceTest, StaleRpcIsAnsweredWithAnAsyncHandle)
{
   auto pConnection = boost::make_shared<QueuedConnection>(
            "ping", persistentState().activeClientId());

   boost::shared_ptr<HttpConnection> pConverted =
         asyncConnectionConverter(pConnection, std::chrono::steady_clock::now());

   ASSERT_TRUE(pConverted);
   EXPECT_TRUE(pConverted->isAsyncRpc());
   EXPECT_EQ(1, pConnection->responses);
}

TEST(SessionOfflineServiceTest, AnAsyncHandleNamesTheSessionProcess)
{
   // the result is sent later, as an event of this process: a client that
   // finds another process answering knows not to wait for it
   auto pConnection = boost::make_shared<QueuedConnection>(
            "ping", persistentState().activeClientId());

   ASSERT_TRUE(asyncConnectionConverter(pConnection, std::chrono::steady_clock::now()));

   std::string sessionProcess;
   core::Error error = core::json::readObject(
            pConnection->lastResponse, kSessionProcess, sessionProcess);
   ASSERT_FALSE(error) << error.asString();
   EXPECT_FALSE(sessionProcess.empty());
   EXPECT_EQ(rpc::sessionProcessId(), sessionProcess);
}

TEST(SessionOfflineServiceTest, StaleClientInitIsLeftForTheMainThread)
{
   // client_init comes from a client that has no id yet (it is what issues
   // one), and is answered only by the main thread: converted like any other
   // rpc it would fail validation for its missing client id, and the page
   // that sent it would never finish loading
   auto pConnection = boost::make_shared<QueuedConnection>("client_init", "");

   boost::shared_ptr<HttpConnection> pConverted =
         asyncConnectionConverter(pConnection, std::chrono::steady_clock::now());

   EXPECT_FALSE(pConverted);
   EXPECT_EQ(0, pConnection->responses);
}

TEST(SessionOfflineServiceTest, StaleRequestsThatEndTheSessionAreHeldOnlyInDesktopMode)
{
   // the result of a converted rpc is sent as a client event, and a desktop
   // session exits without waiting for the client to collect its events: the
   // client would never learn that a suspend for a restart went through (and
   // would wait on the restart forever), or that a quit is under way. a server
   // session waits for them, and must not hold the request: a proxy in front
   // of the server could time it out
   bool desktop = options().programMode() == kSessionProgramModeDesktop;

   for (const char* method : { "suspend_for_restart", "quit_session", "suspend_session" })
   {
      SCOPED_TRACE(method);
      auto pConnection = boost::make_shared<QueuedConnection>(
               method, persistentState().activeClientId());

      boost::shared_ptr<HttpConnection> pConverted =
            asyncConnectionConverter(pConnection, std::chrono::steady_clock::now());

      EXPECT_EQ(desktop, !pConverted);
      EXPECT_EQ(desktop ? 0 : 1, pConnection->responses);
   }
}

} // namespace tests
} // namespace session
} // namespace rstudio
