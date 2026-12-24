/*
 * AsyncServerTests.cpp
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

// Coverage for AsyncServerImpl's accept loop.
//
// The resource-exhaustion backoff (handleAccept -> scheduleAcceptRetry) can't
// be triggered deterministically without exhausting file descriptors, so it is
// covered in two narrower ways: a direct unit test of the classification
// predicate (isResourceExhaustionError) that selects the backoff path, and a
// normal accept/serve round-trip that forces the server template -- including
// the backoff branch -- to compile and confirms ordinary request handling was
// not broken by the refactor.

#include <array>
#include <atomic>
#include <chrono>
#include <functional>
#include <future>
#include <string>
#include <thread>
#include <vector>

#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/read.hpp>
#include <boost/asio/system_timer.hpp>
#include <boost/asio/write.hpp>
#include <boost/make_shared.hpp>

#include <core/http/AsyncConnection.hpp>

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/http/TcpIpAsyncClient.hpp>
#include <core/http/TcpIpAsyncServer.hpp>

#include <gtest/gtest.h>

namespace rstudio {
namespace core {
namespace http {
namespace tests {

namespace {

void handlePing(const http::Request& request, http::Response* pResponse)
{
   pResponse->setStatusCode(http::status::Ok);
   pResponse->setContentType("text/plain");
   pResponse->setBody("pong");
}

const char* const kRefuseHeader = "X-Test-Refuse";

// Set by the test's response filter to the kRefuseHeader value of the request
// it was shown.
const char* const kSeenByResponseFilterHeader = "X-Test-Seen-By-Response-Filter";

const char* const kMultipartContentType = "multipart/form-data; boundary=boundary";

const std::string kMultipartBody =
   "--boundary\r\n"
   "Content-Disposition: form-data; name=\"file\"; filename=\"hello.txt\"\r\n"
   "\r\n"
   "hello\r\n"
   "--boundary--\r\n";

// Refuses any request that carries kRefuseHeader.
class AdmissionTestServer : public TcpIpAsyncServer
{
public:
   using TcpIpAsyncServer::TcpIpAsyncServer;

protected:
   boost::shared_ptr<http::Response> validateRequest(
      boost::asio::ip::tcp::socket* pSocket,
      const http::Request& request) override
   {
      if (!request.containsHeader(kRefuseHeader))
         return boost::shared_ptr<http::Response>();

      boost::shared_ptr<http::Response> pResponse = boost::make_shared<http::Response>();
      pResponse->setStatusCode(http::status::Forbidden);
      return pResponse;
   }
};

struct RawResponse
{
   std::string text;
   bool timedOut = false;
};

// Polls until the condition holds, and returns whether it did in time.
bool waitFor(const std::function<bool()>& condition, std::chrono::milliseconds timeout)
{
   auto deadline = std::chrono::steady_clock::now() + timeout;
   while (!condition())
   {
      if (std::chrono::steady_clock::now() >= deadline)
         return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
   }
   return true;
}

} // anonymous namespace

// The predicate that decides whether an accept error triggers the backoff path:
// out of descriptors or memory, and nothing else.
TEST(AsyncServerResourceExhaustion, ClassifiesResourceErrors)
{
   using boost::system::error_code;
   namespace error = boost::asio::error;

   // the two resource-exhaustion errors we back off on, as asio reports them:
   // native codes, so WSAEMFILE and ERROR_OUTOFMEMORY on Windows
   EXPECT_TRUE(isResourceExhaustionError(error::make_error_code(error::no_descriptors)));
   EXPECT_TRUE(isResourceExhaustionError(error::make_error_code(error::no_memory)));

   // and as portable codes, in the generic category
   namespace errc = boost::system::errc;
   EXPECT_TRUE(isResourceExhaustionError(errc::make_error_code(errc::too_many_files_open)));
   EXPECT_TRUE(isResourceExhaustionError(errc::make_error_code(errc::not_enough_memory)));

   // unrelated errors are not resource exhaustion
   EXPECT_FALSE(isResourceExhaustionError(error::make_error_code(error::connection_reset)));
   EXPECT_FALSE(isResourceExhaustionError(error::make_error_code(error::operation_aborted)));

   // a success code (no error) is not resource exhaustion
   EXPECT_FALSE(isResourceExhaustionError(error_code()));

   // EMFILE's number in another category is not the condition
   EXPECT_FALSE(isResourceExhaustionError(error_code(EMFILE, error::get_misc_category())));
}

TEST(AsyncServerSmoke, ServesABasicRequest)
{
   TcpIpAsyncServer server("test-server");

   Error error = server.init("127.0.0.1", "0"); // 0 => ephemeral port
   ASSERT_FALSE(error) << error.getSummary();

   server.addBlockingHandler("/", handlePing);

   error = server.run(1);
   ASSERT_FALSE(error) << error.getSummary();

   unsigned short port = server.localEndpoint().port();

   boost::asio::io_context ioc;
   boost::shared_ptr<TcpIpAsyncClient> pClient =
      boost::make_shared<TcpIpAsyncClient>(
         ioc, "127.0.0.1", std::to_string(port),
         boost::posix_time::seconds(5));

   http::Request& request = pClient->request();
   request.setMethod("GET");
   request.setUri("/");

   bool gotResponse = false;
   bool gotError = false;
   int statusCode = 0;
   std::string body;

   // backstop so a failure can't hang the suite
   boost::asio::system_timer deadline(ioc, std::chrono::seconds(5));
   deadline.async_wait([&](const boost::system::error_code& ec) {
      if (ec == boost::asio::error::operation_aborted)
         return;
      pClient->close();
   });

   pClient->execute(
      [&](const http::Response& response) {
         gotResponse = true;
         statusCode = response.statusCode();
         body = response.body();
         deadline.cancel();
      },
      [&](const core::Error&) {
         gotError = true;
         deadline.cancel();
      });

   ioc.run();

   server.stop();
   server.waitUntilStopped();

   EXPECT_TRUE(gotResponse);
   EXPECT_FALSE(gotError);
   EXPECT_EQ(statusCode, 200);
   EXPECT_EQ(body, "pong");
}

// A server whose "/block" handler keeps its connection, and one of the server's
// two service threads, until release() is called. "/stop" stops the server.
class AsyncServerStop : public ::testing::Test
{
protected:
   typedef boost::asio::ip::tcp tcp;
   typedef AsyncConnectionImpl<tcp::socket> ConnectionImpl;

   void SetUp() override
   {
      Error error = server_.init("127.0.0.1", "0");
      ASSERT_FALSE(error) << error.getSummary();
      endpoint_ = server_.localEndpoint();

      server_.addHandler(
         "/block",
         [this](boost::shared_ptr<AsyncConnection> pConnection)
         {
            pBlocked_ = pConnection;
            blocked_.set_value();
            released_.wait();
         });

      server_.addHandler(
         "/stop",
         [this](boost::shared_ptr<AsyncConnection> pConnection)
         {
            server_.stop();
            closedOwnConnection_ =
               boost::static_pointer_cast<ConnectionImpl>(pConnection)->closed();
            stopReturned_ = true;
         });
   }

   void TearDown() override
   {
      release();
      if (server_.isRunning())
         server_.stop();
      server_.waitUntilStopped();
   }

   // Starts the server, and returns once "/block" is being handled.
   void startAndBlock()
   {
      Error error = server_.run(2);
      ASSERT_FALSE(error) << error.getSummary();

      sendRequest("/block");
      ASSERT_EQ(std::future_status::ready,
                blocked_.get_future().wait_for(std::chrono::seconds(5)));
   }

   void release()
   {
      if (!releaseCalled_)
         release_.set_value();
      releaseCalled_ = true;
   }

   // Sends a request without reading the response.
   void sendRequest(const std::string& uri)
   {
      clients_.emplace_back(ioc_);
      boost::system::error_code ec;
      clients_.back().connect(endpoint_, ec);
      ASSERT_FALSE(ec) << ec.message();

      std::string request = "GET " + uri + " HTTP/1.1\r\nHost: localhost\r\n\r\n";
      boost::asio::write(clients_.back(), boost::asio::buffer(request), ec);
      ASSERT_FALSE(ec) << ec.message();
   }

   bool waitForStopToBegin()
   {
      return waitFor([this]() { return server_.ioContext().stopped(); },
                     std::chrono::seconds(5));
   }

   bool refusesConnections()
   {
      tcp::socket socket(ioc_);
      boost::system::error_code ec;
      socket.connect(endpoint_, ec);
      return ec == boost::asio::error::connection_refused;
   }

   // Whether the server closes the connection of the "/block" request. Checked
   // from the client's end, as the server forgets its connections when it stops
   // whether or not it closed them.
   bool closesBlockedConnection(std::chrono::milliseconds timeout)
   {
      tcp::socket& client = clients_.front();
      client.non_blocking(true);
      return waitFor(
         [&]()
         {
            char byte;
            boost::system::error_code ec;
            client.read_some(boost::asio::buffer(&byte, 1), ec);
            return ec == boost::asio::error::eof ||
                   ec == boost::asio::error::connection_reset;
         },
         timeout);
   }

   std::promise<void> blocked_;
   std::promise<void> release_;
   std::shared_future<void> released_{release_.get_future()};
   bool releaseCalled_ = false;
   std::atomic<bool> stopReturned_{false};
   std::atomic<bool> closedOwnConnection_{false};

   boost::asio::io_context ioc_;
   std::vector<tcp::socket> clients_;
   tcp::endpoint endpoint_;

   // after the server, whose io_context the connection's socket uses
   TcpIpAsyncServer server_{"test-server"};
   boost::shared_ptr<AsyncConnection> pBlocked_;
};

// asio sockets can't be used from two threads at once, so a stop() that closed
// a connection while a service thread was still in one of its handlers could
// crash (seen as a null dereference in epoll_reactor::start_op).
TEST_F(AsyncServerStop, ClosesThePortAtOnceButConnectionsOnlyAfterTheirHandlers)
{
   startAndBlock();
   ASSERT_FALSE(HasFatalFailure());

   std::future<void> stopped = std::async(std::launch::async, [this]() { server_.stop(); });
   EXPECT_TRUE(waitForStopToBegin());
   EXPECT_TRUE(waitFor([this]() { return refusesConnections(); }, std::chrono::seconds(2)));
   EXPECT_FALSE(closesBlockedConnection(std::chrono::milliseconds(250)));
   EXPECT_EQ(std::future_status::timeout, stopped.wait_for(std::chrono::seconds(0)));

   release();
   stopped.get();
   EXPECT_TRUE(closesBlockedConnection(std::chrono::seconds(2)));
}

// rserver doesn't call waitUntilStopped(), and can take a while to exit
TEST_F(AsyncServerStop, ClosesConnectionsOnceABlockedHandlerReturns)
{
   server_.setStopTimeout(std::chrono::milliseconds(50));
   startAndBlock();
   ASSERT_FALSE(HasFatalFailure());

   server_.stop();
   EXPECT_TRUE(refusesConnections());
   EXPECT_FALSE(closesBlockedConnection(std::chrono::milliseconds(250)));

   release();
   EXPECT_TRUE(closesBlockedConnection(std::chrono::seconds(2)));
}

TEST_F(AsyncServerStop, WaitsForOtherHandlersWhenCalledFromAHandler)
{
   startAndBlock();
   ASSERT_FALSE(HasFatalFailure());

   sendRequest("/stop");
   ASSERT_FALSE(HasFatalFailure());
   ASSERT_TRUE(waitForStopToBegin());
   EXPECT_FALSE(closesBlockedConnection(std::chrono::milliseconds(250)));
   EXPECT_FALSE(stopReturned_);

   // well within the stop timeout, so this fails if stop() waits for itself
   release();
   EXPECT_TRUE(waitFor([this]() { return stopReturned_.load(); }, std::chrono::seconds(2)));
   EXPECT_FALSE(closedOwnConnection_);
   EXPECT_TRUE(closesBlockedConnection(std::chrono::seconds(2)));
}

class AsyncServerAdmission : public ::testing::Test
{
protected:
   void SetUp() override
   {
      Error error = server_.init("127.0.0.1", "0");
      ASSERT_FALSE(error) << error.getSummary();

      server_.setRequestFilter(
         [this](boost::asio::io_context&,
                http::Request*,
                http::RequestFilterContinuation next)
         {
            ++filterCalls_;
            next(boost::shared_ptr<http::Response>());
         });

      server_.setBlockingDefaultHandler(
         [this](const http::Request& request, http::Response* pResponse)
         {
            ++handlerCalls_;
            pResponse->setStatusCode(http::status::Ok);
            pResponse->setBody("served " + request.body());
         });

      server_.addUploadHandler(
         "/upload",
         [this](boost::shared_ptr<http::AsyncConnection> pConnection,
                const std::string&,
                bool)
         {
            ++uploadCalls_;
            pConnection->response().setStatusCode(http::status::Ok);
            pConnection->writeResponse();

            // false would pause the parser with this callback, and the
            // connection it holds, still set
            return true;
         });

      server_.setResponseFilter(
         [](const http::Request& originalRequest, http::Response* pResponse)
         {
            pResponse->setHeader(
               kSeenByResponseFilterHeader,
               originalRequest.headerValue(kRefuseHeader));
         });

      error = server_.run(1);
      ASSERT_FALSE(error) << error.getSummary();
   }

   void TearDown() override
   {
      // stop() assumes run() got as far as accepting connections
      if (!server_.isRunning())
         return;

      server_.stop();
      server_.waitUntilStopped();
   }

   // Sends a POST that declares declaredLength bytes of body but sends only
   // `body`, then reads until the server closes the connection.
   RawResponse post(const std::string& uri,
                    const std::string& extraHeaders,
                    const std::string& body,
                    std::size_t declaredLength,
                    const std::string& contentType = "text/plain")
   {
      using boost::asio::ip::tcp;

      boost::asio::io_context ioc;
      tcp::socket socket(ioc);
      boost::system::error_code ec;
      socket.connect(
         tcp::endpoint(
            boost::asio::ip::make_address("127.0.0.1"),
            server_.localEndpoint().port()),
         ec);
      EXPECT_FALSE(ec) << ec.message();
      if (ec)
         return RawResponse();

      std::string request =
         "POST " + uri + " HTTP/1.1\r\n"
         "Host: localhost\r\n"
         "Content-Type: " + contentType + "\r\n"
         "Content-Length: " + std::to_string(declaredLength) + "\r\n" +
         extraHeaders +
         "\r\n" +
         body;
      boost::asio::write(socket, boost::asio::buffer(request), ec);
      EXPECT_FALSE(ec) << ec.message();

      RawResponse response;
      std::array<char, 8192> buffer;

      // backstop so a server still waiting for the body can't hang the suite
      boost::asio::system_timer deadline(ioc, std::chrono::seconds(5));
      deadline.async_wait([&](const boost::system::error_code& timerEc) {
         if (timerEc == boost::asio::error::operation_aborted)
            return;
         response.timedOut = true;
         boost::system::error_code ignored;
         socket.close(ignored);
      });

      boost::asio::async_read(
         socket,
         boost::asio::buffer(buffer),
         [&](const boost::system::error_code&, std::size_t size) {
            response.text.assign(buffer.data(), size);
            deadline.cancel();
         });

      ioc.run();
      return response;
   }

   void expectRefused(const RawResponse& response)
   {
      EXPECT_FALSE(response.timedOut);
      EXPECT_EQ(0u, response.text.find("HTTP/1.1 403 ")) << response.text;
      EXPECT_NE(
         std::string::npos,
         response.text.find(std::string(kSeenByResponseFilterHeader) + ": 1\r\n"))
         << response.text;
      EXPECT_EQ(0, filterCalls_.load());
      EXPECT_EQ(0, handlerCalls_.load());
      EXPECT_EQ(0, uploadCalls_.load());
   }

   static std::string refuseHeader()
   {
      return std::string(kRefuseHeader) + ": 1\r\n";
   }

   AdmissionTestServer server_{"test-server"};
   std::atomic<int> filterCalls_{0};
   std::atomic<int> handlerCalls_{0};
   std::atomic<int> uploadCalls_{0};
};

TEST_F(AsyncServerAdmission, AdmittedRequestReachesFilterAndHandler)
{
   RawResponse response = post("/", "", "hello", 5);

   EXPECT_FALSE(response.timedOut);
   EXPECT_EQ(0u, response.text.find("HTTP/1.1 200 ")) << response.text;
   EXPECT_NE(std::string::npos, response.text.find("served hello")) << response.text;
   EXPECT_EQ(1, filterCalls_.load());
   EXPECT_EQ(1, handlerCalls_.load());
}

TEST_F(AsyncServerAdmission, RefusedRequestSkipsFilterAndHandler)
{
   expectRefused(post("/", refuseHeader(), "", 0));
}

// The declared megabyte never arrives. A server that buffered the body before
// deciding would wait for it until the deadline.
TEST_F(AsyncServerAdmission, RefusedRequestIsAnsweredBeforeItsBodyArrives)
{
   expectRefused(post("/", refuseHeader(), "", 1024 * 1024));
}

// Only a multipart body is streamed to an upload handler, and only once it has
// arrived, so the upload tests send theirs in full.
TEST_F(AsyncServerAdmission, AdmittedUploadReachesUploadHandler)
{
   RawResponse response = post(
      "/upload",
      "",
      kMultipartBody,
      kMultipartBody.size(),
      kMultipartContentType);

   EXPECT_FALSE(response.timedOut);
   EXPECT_EQ(0u, response.text.find("HTTP/1.1 200 ")) << response.text;
   EXPECT_EQ(1, uploadCalls_.load());
   EXPECT_EQ(0, handlerCalls_.load());
}

TEST_F(AsyncServerAdmission, RefusedRequestSkipsUploadHandler)
{
   expectRefused(
      post(
         "/upload",
         refuseHeader(),
         kMultipartBody,
         kMultipartBody.size(),
         kMultipartContentType));
}

} // namespace tests
} // namespace http
} // namespace core
} // namespace rstudio
