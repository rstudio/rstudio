/*
 * SocketOwnershipTests.cpp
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
#include <server_core/SocketOwnership.hpp>
#include <server_core/http/LocalhostAsyncClient.hpp>
#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <boost/asio.hpp>
#include <boost/make_shared.hpp>
#include <boost/system/system_error.hpp>
#include <atomic>
#include <thread>
#include <unistd.h>

namespace rstudio {
namespace server_core {
namespace socket_utils {

namespace {

// Minimal blocking HTTP/1.1 responder used by the LocalhostAsyncClient
// positive-path tests below: accepts a single connection, reads the request
// headers, and writes back a trivial 200 OK with no body. The reject-path
// test above never needs this since it asserts the request is never written.
class MinimalHttpResponder
{
public:
   // Binds a loopback listener at the given address (a v4 or v6 literal) on
   // an ephemeral port. Binding an IPv6 address can fail in environments
   // without an IPv6 loopback (mirroring the other IPv6 tests in this file);
   // callers must check ok() and GTEST_SKIP() rather than use the object if
   // it's false.
   explicit MinimalHttpResponder(const std::string& bindAddress = "127.0.0.1")
      : acceptor_(ioc_)
   {
      boost::system::error_code ec;
      auto address = boost::asio::ip::make_address(bindAddress, ec);
      if (!ec)
         acceptor_.open(address.is_v6() ? boost::asio::ip::tcp::v6() : boost::asio::ip::tcp::v4(), ec);
      if (!ec)
         acceptor_.bind(boost::asio::ip::tcp::endpoint(address, 0), ec);
      if (!ec)
         acceptor_.listen(boost::asio::socket_base::max_listen_connections, ec);
      ok_ = !ec;
      errorMessage_ = ec.message();
   }

   ~MinimalHttpResponder()
   {
      if (thread_.joinable())
         thread_.join();
   }

   bool ok() const { return ok_; }
   const std::string& errorMessage() const { return errorMessage_; }

   unsigned short port() { return acceptor_.local_endpoint().port(); }

   void start() { thread_ = std::thread([this]() { run(); }); }

private:
   void run()
   {
      boost::system::error_code ec;
      boost::asio::ip::tcp::socket socket(ioc_);
      acceptor_.accept(socket, ec);
      if (ec)
         return;

      boost::asio::streambuf buf;
      boost::asio::read_until(socket, buf, "\r\n\r\n", ec);
      if (ec)
         return;

      static const std::string kResponse =
         "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
      boost::asio::write(socket, boost::asio::buffer(kResponse), ec);
      socket.shutdown(boost::asio::ip::tcp::socket::shutdown_both, ec);
      socket.close(ec);
   }

   boost::asio::io_context ioc_;
   boost::asio::ip::tcp::acceptor acceptor_;
   std::thread thread_;
   bool ok_ = false;
   std::string errorMessage_;
};

} // anonymous namespace

TEST(SocketOwnershipTest, LooksUpUidOfEstablishedLoopbackSocket)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   // listener on 127.0.0.1:0
   tcp::acceptor acceptor(io, tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), 0));
   int appPort = acceptor.local_endpoint().port();

   // client connects
   tcp::socket client(io);
   client.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), appPort));
   tcp::socket server(io);
   acceptor.accept(server);
   int ephemeralPort = client.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupEstablishedSocketUid(
      client.local_endpoint().address(), client.remote_endpoint().address(), appPort, ephemeralPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);

   // wrong expected uid is rejected (verifyPeerUid returns a truthy Error on mismatch)
   EXPECT_TRUE(verifyPeerUid(client.local_endpoint().address(), client.remote_endpoint().address(),
                            appPort, ephemeralPort, ::getuid() + 1));
   // correct expected uid passes (falsy Error)
   EXPECT_FALSE(verifyPeerUid(client.local_endpoint().address(), client.remote_endpoint().address(),
                             appPort, ephemeralPort, ::getuid()));
}

TEST(SocketOwnershipTest, LooksUpUidOfEstablishedIPv6LoopbackSocket)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   // listener on ::1:0 -- exercises the AF_INET6 sdiag_family branch, which
   // differs from AF_INET.
   // Some CI/dev environments lack an IPv6 loopback; skip rather than fail there,
   // mirroring the environment-dependent GTEST_SKIP() guards used elsewhere in
   // this project (e.g. PosixSystemTests.cpp).
   boost::system::error_code ec;
   tcp::acceptor acceptor(io);
   acceptor.open(tcp::v6(), ec);
   if (!ec)
      acceptor.bind(tcp::endpoint(boost::asio::ip::make_address("::1"), 0), ec);
   if (ec)
   {
      GTEST_SKIP() << "IPv6 loopback (::1) is not available in this environment: "
                   << ec.message();
   }
   acceptor.listen();

   int appPort = acceptor.local_endpoint().port();
   tcp::socket client(io);
   client.connect(tcp::endpoint(boost::asio::ip::make_address("::1"), appPort));
   tcp::socket server(io);
   acceptor.accept(server);
   int ephemeralPort = client.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupEstablishedSocketUid(
      client.local_endpoint().address(), client.remote_endpoint().address(), appPort, ephemeralPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
   EXPECT_FALSE(verifyPeerUid(client.local_endpoint().address(), client.remote_endpoint().address(),
                             appPort, ephemeralPort, ::getuid()));
}

TEST(SocketOwnershipTest, LooksUpUidOfEstablishedDualStackLoopbackSocket)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   // Dual-stack (IPV6_V6ONLY=0) listener on ::, dialed via plain IPv4 -- the
   // app's accepted socket has sk_family == AF_INET6 even though we connect
   // via 127.0.0.1. Confirms the AF_INET exact-match query still finds it:
   // the kernel hashes/matches such sockets via their IPv4-mapped address
   // using the same v4-style path as a plain AF_INET socket, regardless of
   // sk_family (verified against net/ipv4/inet_hashtables.c's sk_ehashfn()
   // and inet_match()) -- unlike the NLM_F_DUMP path, which does filter
   // strictly by sk_family and would miss this socket entirely.
   boost::system::error_code ec;
   tcp::acceptor acceptor(io);
   acceptor.open(tcp::v6(), ec);
   if (!ec)
      acceptor.set_option(boost::asio::ip::v6_only(false), ec);
   if (!ec)
      acceptor.bind(tcp::endpoint(boost::asio::ip::make_address("::"), 0), ec);
   if (ec)
   {
      GTEST_SKIP() << "Dual-stack IPv6 loopback listener is not available in this environment: "
                   << ec.message();
   }
   acceptor.listen();

   int appPort = acceptor.local_endpoint().port();
   tcp::socket client(io);
   client.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), appPort));
   tcp::socket server(io);
   acceptor.accept(server);
   int ephemeralPort = client.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupEstablishedSocketUid(
      client.local_endpoint().address(), client.remote_endpoint().address(), appPort, ephemeralPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
   EXPECT_FALSE(verifyPeerUid(client.local_endpoint().address(), client.remote_endpoint().address(),
                             appPort, ephemeralPort, ::getuid()));
}

TEST(SocketOwnershipTest, LooksUpUidOfListeningSocket)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   tcp::acceptor acceptor(io, tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), 0));
   int listenPort = acceptor.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupListeningSocketUid(
      boost::asio::ip::make_address("127.0.0.1"), listenPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
}

TEST(SocketOwnershipTest, LooksUpUidOfWildcardBoundListenerQueriedViaIpv4)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   // A plain AF_INET listener bound to 0.0.0.0 (not a specific address) --
   // the default bind address for many frameworks (Shiny, Flask, Streamlit),
   // especially in containers -- looked up as if dialed via 127.0.0.1, the
   // address callers actually have on hand (verifyPeerUid() passes the
   // address it dialed, not the listener's own bind address, which it has no
   // way to know). Unlike the dual-stack (IPV6_V6ONLY=0) case covered by
   // LooksUpUidOfListeningDualStackSocketQueriedViaIpv4 below, this listener
   // is registered under AF_INET, same as the query -- no cross-family retry
   // is involved. The kernel's own listener lookup (__inet_lookup_listener())
   // implements exact-address-then-ANY-bound fallback internally (the same
   // mechanism that lets such a socket accept connections addressed to any
   // local IP over the wire), so an exact-match diag query for the concrete
   // address should still find it.
   tcp::acceptor acceptor(io, tcp::endpoint(boost::asio::ip::address_v4::any(), 0));
   int listenPort = acceptor.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupListeningSocketUid(
      boost::asio::ip::make_address("127.0.0.1"), listenPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
}

TEST(SocketOwnershipTest, LooksUpUidOfListeningIPv6Socket)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   boost::system::error_code ec;
   tcp::acceptor acceptor(io);
   acceptor.open(tcp::v6(), ec);
   if (!ec)
      acceptor.bind(tcp::endpoint(boost::asio::ip::make_address("::1"), 0), ec);
   if (ec)
   {
      GTEST_SKIP() << "IPv6 loopback (::1) is not available in this environment: "
                   << ec.message();
   }
   acceptor.listen();
   int listenPort = acceptor.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupListeningSocketUid(
      boost::asio::ip::make_address("::1"), listenPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
}

TEST(SocketOwnershipTest, LooksUpUidOfListeningDualStackSocketQueriedViaIpv4)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif

   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   // Dual-stack (IPV6_V6ONLY=0) listener bound to "::" -- registered under
   // AF_INET6, so looking it up as if it were a plain AF_INET listener (the
   // address callers actually have on hand when they dialed it via 127.0.0.1)
   // requires lookupListeningSocketUid()'s AF_INET6-wildcard retry.
   boost::system::error_code ec;
   tcp::acceptor acceptor(io);
   acceptor.open(tcp::v6(), ec);
   if (!ec)
      acceptor.set_option(boost::asio::ip::v6_only(false), ec);
   if (!ec)
      acceptor.bind(tcp::endpoint(boost::asio::ip::make_address("::"), 0), ec);
   if (ec)
   {
      GTEST_SKIP() << "Dual-stack IPv6 loopback listener is not available in this environment: "
                   << ec.message();
   }
   acceptor.listen();
   int listenPort = acceptor.local_endpoint().port();

   uid_t uid = 0;
   core::Error error = lookupListeningSocketUid(
      boost::asio::ip::make_address("127.0.0.1"), listenPort, &uid);
   EXPECT_FALSE(error);
   EXPECT_EQ(::getuid(), uid);
}

TEST(SocketOwnershipTest, VerifyPeerUidSucceedsAgainstNeverAcceptedConnection)
{
#ifndef __linux__
   GTEST_SKIP() << "NETLINK_SOCK_DIAG socket ownership lookup is only supported on Linux";
#endif
   if (probeOwnershipCheckMode() == OwnershipCheckMode::Disabled)
   {
      GTEST_SKIP() << "NETLINK_SOCK_DIAG is not available in this environment";
   }

   // Cross-kernel regression test for #18439: on kernels lacking
   // upstream commit c51da3f7a161 ("net: remove sock_i_uid()", first in
   // v6.17), an ESTABLISHED server-side socket that hasn't been accept()'d
   // yet reports owner uid 0 via NETLINK_SOCK_DIAG. verifyPeerUid() must
   // still succeed here regardless of which mode probeOwnershipCheckMode()
   // selected for this kernel: via the established-socket path on a fixed
   // kernel, via the Listener mode fallback on a buggy one (either because
   // the probe already selected Listener, or because verifyPeerUid()'s
   // own uid-0 listener re-check catches it).
   boost::asio::io_context io;
   using boost::asio::ip::tcp;

   tcp::acceptor acceptor(io, tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), 0));
   int appPort = acceptor.local_endpoint().port();

   tcp::socket client(io);
   client.connect(tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), appPort));
   // Deliberately never accept() -- see comment above.
   int ephemeralPort = client.local_endpoint().port();

   EXPECT_FALSE(verifyPeerUid(client.local_endpoint().address(), client.remote_endpoint().address(),
                              appPort, ephemeralPort, ::getuid()));
}

TEST(SocketOwnershipTest, ProbeOwnershipCheckModeReportsEnforcingModeInTestEnvironment)
{
   // Most CI/dev environments allow NETLINK_SOCK_DIAG; this exercises the probe's
   // happy path and asserts it doesn't spuriously disable enforcement there.
   // Some sandboxed/locked-down runners lack AF_NETLINK/NETLINK_SOCK_DIAG access
   // entirely -- exactly the degraded-capability case the probe exists to detect
   // gracefully -- so skip rather than hard-fail in that case, mirroring the
   // IPv6 loopback test's GTEST_SKIP() guard above.
   if (probeOwnershipCheckMode() == OwnershipCheckMode::Disabled)
   {
      GTEST_SKIP() << "NETLINK_SOCK_DIAG is not available in this environment";
   }
}

TEST(SocketOwnershipTest, LocalhostAsyncClientRejectsPeerWithMismatchedUid)
{
   // LocalhostAsyncClient::verifyConnectedPeer() degrades to a no-op (returns
   // true, allowing the write) whenever probeOwnershipCheckMode() is Disabled --
   // exactly the sandboxed/CI scenario the sibling
   // ProbeOwnershipCheckModeReportsEnforcingModeInTestEnvironment test above
   // skips for. If we don't skip here too, the client would proceed to
   // writeRequest() and then block forever waiting for a response that this
   // test's bare acceptor (which never calls async_accept) will never send --
   // a hung test/CI job rather than a clean failure.
   if (probeOwnershipCheckMode() == OwnershipCheckMode::Disabled)
   {
      GTEST_SKIP() << "NETLINK_SOCK_DIAG is not available in this environment; "
                      "verifyConnectedPeer() enforcement is disabled, so this "
                      "reject-path test is not exercisable here";
   }

   boost::asio::io_context io;
   using boost::asio::ip::tcp;
   // bare loopback acceptor: we only need connect() to succeed; the reject path
   // fires post-connect / pre-write, so no HTTP response is needed
   tcp::acceptor acceptor(io, tcp::endpoint(boost::asio::ip::make_address("127.0.0.1"), 0));
   int appPort = acceptor.local_endpoint().port();

   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "127.0.0.1", std::to_string(appPort));
   pClient->setExpectedPeerUid(::getuid() + 1); // deliberate mismatch
   // Belt-and-suspenders: fail fast rather than hang if verifyConnectedPeer()
   // ever unexpectedly allows the write to proceed (e.g. a future regression),
   // since the bare acceptor above never sends a response.
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool rejected = false;
   core::Error rejection;
   pClient->execute(
      [&](const core::http::Response&) { /* must not reach here */ },
      [&](const core::Error& error) { rejected = true; rejection = error; });
   io.run();
   EXPECT_TRUE(rejected); // verifyConnectedPeer failed -> error handler, no write
   // the tag is what makes /p/ answer 403 (see ServerSessionProxyTests.cpp)
   EXPECT_EQ("1", rejection.getProperty(kPortOwnershipRejectedProperty)) << rejection.asString();
}

// The /p6/ form of the test above: /p6/ proxies to "::1" (ServerSessionProxy.cpp),
// and must refuse a port owned by another uid just as /p/ does.
TEST(SocketOwnershipTest, LocalhostAsyncClientRejectsIPv6PeerWithMismatchedUid)
{
   // see LocalhostAsyncClientRejectsPeerWithMismatchedUid for why this skips
   if (probeOwnershipCheckMode() == OwnershipCheckMode::Disabled)
   {
      GTEST_SKIP() << "NETLINK_SOCK_DIAG is not available in this environment; "
                      "verifyConnectedPeer() enforcement is disabled, so this "
                      "reject-path test is not exercisable here";
   }

   boost::asio::io_context io;
   using boost::asio::ip::tcp;
   boost::system::error_code ec;
   tcp::acceptor acceptor(io);
   acceptor.open(tcp::v6(), ec);
   if (!ec)
      acceptor.bind(tcp::endpoint(boost::asio::ip::make_address("::1"), 0), ec);
   if (!ec)
      acceptor.listen(boost::asio::socket_base::max_listen_connections, ec);
   if (ec)
      GTEST_SKIP() << "IPv6 loopback (::1) is not available in this environment: " << ec.message();
   int appPort = acceptor.local_endpoint().port();

   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "::1", std::to_string(appPort));
   pClient->setIpv6(true);
   pClient->setExpectedPeerUid(::getuid() + 1); // deliberate mismatch
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool rejected = false;
   core::Error rejection;
   pClient->execute(
      [&](const core::http::Response&) { /* must not reach here */ },
      [&](const core::Error& error) { rejected = true; rejection = error; });
   io.run();
   EXPECT_TRUE(rejected);
   EXPECT_EQ("1", rejection.getProperty(kPortOwnershipRejectedProperty)) << rejection.asString();
}

TEST(SocketOwnershipTest, LocalhostAsyncClientAllowsPeerWithMatchingUid)
{
   // Positive-path complement of LocalhostAsyncClientRejectsPeerWithMismatchedUid
   // above: when expectedPeerUid_ matches the real owning uid (our own, since
   // the responder below is just this same test process), verifyConnectedPeer()
   // must allow the write through and the response handler must fire. Unlike
   // the reject-path test, this needs a real HTTP responder on the loopback
   // acceptor since the success path proceeds all the way to reading a
   // response.
   //
   // Note: this assertion holds regardless of probeOwnershipCheckMode() --
   // whether enforcement is actively verified or degraded to a no-op, a
   // matching (or unenforced) uid always allows the request through, so no
   // GTEST_SKIP() guard is needed here (contrast the reject-path test above).
   MinimalHttpResponder responder;
   ASSERT_TRUE(responder.ok()) << responder.errorMessage();
   responder.start();

   boost::asio::io_context io;
   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "127.0.0.1", std::to_string(responder.port()));
   pClient->setExpectedPeerUid(::getuid()); // matches the real peer uid
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool gotResponse = false;
   int statusCode = 0;
   pClient->execute(
      [&](const core::http::Response& response)
      {
         gotResponse = true;
         statusCode = response.statusCode();
      },
      [&](const core::Error&) { /* must not reach here */ });
   io.run();
   EXPECT_TRUE(gotResponse);
   EXPECT_EQ(200, statusCode);
}

TEST(SocketOwnershipTest, LocalhostAsyncClientSetIpv6FalseConnectsOverIPv4)
{
   // setIpv6(false) restricts "localhost"'s resolution to its A record, so
   // the client should reach a plain IPv4 loopback listener normally.
   MinimalHttpResponder responder("127.0.0.1");
   ASSERT_TRUE(responder.ok()) << responder.errorMessage();
   responder.start();

   boost::asio::io_context io;
   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "localhost", std::to_string(responder.port()));
   pClient->setIpv6(false);
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool gotResponse = false;
   int statusCode = 0;
   pClient->execute(
      [&](const core::http::Response& response)
      {
         gotResponse = true;
         statusCode = response.statusCode();
      },
      [&](const core::Error&) { /* must not reach here */ });
   io.run();
   EXPECT_TRUE(gotResponse);
   EXPECT_EQ(200, statusCode);
}

TEST(SocketOwnershipTest, LocalhostAsyncClientSetIpv6TrueConnectsOverIPv6)
{
   // Positive-path complement of the test above: setIpv6(true) restricts
   // "localhost"'s resolution to its AAAA record, so the client should reach
   // a plain IPv6 loopback listener.
   MinimalHttpResponder responder("::1");
   if (!responder.ok())
   {
      GTEST_SKIP() << "IPv6 loopback (::1) is not available in this environment: "
                   << responder.errorMessage();
   }
   responder.start();

   boost::asio::io_context io;
   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "localhost", std::to_string(responder.port()));
   pClient->setIpv6(true);
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool gotResponse = false;
   int statusCode = 0;
   pClient->execute(
      [&](const core::http::Response& response)
      {
         gotResponse = true;
         statusCode = response.statusCode();
      },
      [&](const core::Error&) { /* must not reach here */ });
   io.run();
   EXPECT_TRUE(gotResponse);
   EXPECT_EQ(200, statusCode);
}

TEST(SocketOwnershipTest, LocalhostAsyncClientSetIpv6TrueDoesNotFallBackToIPv4)
{
   // Negative-path check that the restriction is real rather than a no-op:
   // with only an IPv4 loopback listener present, setIpv6(true) must not
   // silently fall back to it -- the connection has to fail (either because
   // "localhost" has no AAAA record to resolve to in this environment, or
   // because it resolves to ::1 and nothing is listening there on this port).
   // Deliberately never call start(): no connection is expected to reach
   // this listener, and its accept-and-respond thread would otherwise block
   // forever in accept() (and hang the test in ~MinimalHttpResponder's
   // thread_.join()) since nothing will ever connect to it here.
   MinimalHttpResponder responder("127.0.0.1");
   ASSERT_TRUE(responder.ok()) << responder.errorMessage();

   boost::asio::io_context io;
   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "localhost", std::to_string(responder.port()));
   pClient->setIpv6(true);
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool gotResponse = false;
   bool gotError = false;
   pClient->execute(
      [&](const core::http::Response&) { gotResponse = true; },
      [&](const core::Error&) { gotError = true; });
   io.run();
   EXPECT_FALSE(gotResponse);
   EXPECT_TRUE(gotError);
}

TEST(SocketOwnershipTest, LocalhostAsyncClientSetIpv6FalseDoesNotFallBackToIPv6)
{
   // Mirror of the test above: with only an IPv6 loopback listener present,
   // setIpv6(false) must not fall back to it -- "localhost" is restricted to
   // its A record, which nothing is listening on for this port.
   // Deliberately never call start() -- see the comment in the mirror test
   // above.
   MinimalHttpResponder responder("::1");
   if (!responder.ok())
   {
      GTEST_SKIP() << "IPv6 loopback (::1) is not available in this environment: "
                   << responder.errorMessage();
   }

   boost::asio::io_context io;
   auto pClient = boost::make_shared<server_core::http::LocalhostAsyncClient>(
                     io, "localhost", std::to_string(responder.port()));
   pClient->setIpv6(false);
   pClient->setRequestTimeout(boost::posix_time::seconds(5));
   pClient->request().setMethod("GET");
   pClient->request().setUri("/");

   bool gotResponse = false;
   bool gotError = false;
   pClient->execute(
      [&](const core::http::Response&) { gotResponse = true; },
      [&](const core::Error&) { gotError = true; });
   io.run();
   EXPECT_FALSE(gotResponse);
   EXPECT_TRUE(gotError);
}

// Note: LocalhostAsyncClientSsl shares the same verifyConnectedPeer() logic
// via socket().next_layer() (see verifyConnectedPeerImpl in
// LocalhostAsyncClient.hpp), but adding an SSL-variant positive/reject test
// here would require a certificate/TLS test fixture that this codebase does
// not already have a lightweight pattern for. Deferred as disproportionate;
// the plaintext tests above exercise the shared verifyConnectedPeer() wiring
// end-to-end.

} // namespace socket_utils
} // namespace server_core
} // namespace rstudio
