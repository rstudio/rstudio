/*
 * RequestTests.cpp
 *
 * Copyright (C) 2024 by Posit Software, PBC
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

#include <core/http/Request.hpp>
#include <core/http/URL.hpp>

namespace rstudio {
namespace core {
namespace http {
namespace tests {

void initForwardedRequest(
    Request* pReq,
    const std::string& host,
    const std::string& uri,
    const std::string& xForwardedHost = "",
    const std::string& xForwardedPort = "",
    const std::string& xForwardedProto = "")
{
   pReq->setHost(host);
   pReq->setUri(uri);
   if (!xForwardedHost.empty())
      pReq->setHeader("X-Forwarded-Host", xForwardedHost);
   if (!xForwardedPort.empty())
      pReq->setHeader("X-Forwarded-Port", xForwardedPort);
   if (!xForwardedProto.empty())
      pReq->setHeader("X-Forwarded-Proto", xForwardedProto);
}

TEST(RequestTest, ProxiedUriIPv4ForwardedHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "example.com", "443", "https");
   EXPECT_EQ("https://example.com:443/path", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriIPv4ForwardedHostReplacesPort)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "example.com:8080", "443", "https");
   EXPECT_EQ("https://example.com:443/path", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriIPv6BracketedForwardedHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "[::1]", "8787", "http");
   EXPECT_EQ("http://[::1]:8787/path", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriIPv6BracketedForwardedHostReplacesPort)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "[::1]:9090", "8787", "http");
   EXPECT_EQ("http://[::1]:8787/path", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriIPv6BracketedFullAddress)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/page",
       "[2001:db8::1]", "443", "https");
   EXPECT_EQ("https://[2001:db8::1]:443/page", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriForwardedHostNoPort)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "example.com", "", "https");
   EXPECT_EQ("https://example.com/path", req.proxiedUri());
}

TEST(RequestTest, ProxiedUriFallsBackToHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path");
   EXPECT_EQ("http://localhost:8787/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedHostWithHyphen)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/auth-sign-in");
   req.setRootPath("/rstudio");
   req.setHeader("Forwarded", "for=192.0.2.60;proto=https;host=my-host.example.com");

   EXPECT_EQ("https://my-host.example.com/rstudio/auth-sign-in", req.proxiedUri());
   EXPECT_EQ("https://my-host.example.com/rstudio/auth-sign-in", req.baseUri());
}

TEST(RequestTest, ForwardedWhitespaceAfterSemicolons)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "for=_hidden; proto=http; by=unused; host=test-test.example.com");

   EXPECT_EQ("http://test-test.example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedQuotedHostWithPort)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "for=192.0.2.60;proto=https;host=\"rstudio.example.com:8443\"");

   EXPECT_EQ("https://rstudio.example.com:8443/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, ForwardedQuotedPairIsUnescaped)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "proto=https;host=\"rstudio.example.com\\:8443\"");

   EXPECT_EQ("https://rstudio.example.com:8443/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedQuotedSeparatorsDoNotSplit)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "for=\"[2001:db8:cafe::17]:4711\";by=\"_a\\\";host=decoy.example,proto=http\";host=example.com;proto=https");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedSkipsEmptyListElements)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", ", ,for=192.0.2.60;host=example.com;proto=https");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedFallsBackToLaterElements)
{
   // the proxy in front of RStudio may append its element to one with only
   // for=, written by an earlier hop or by the client
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "for=203.0.113.5, for=10.0.0.1;host=rstudio.example.com;proto=https");

   EXPECT_EQ("https://rstudio.example.com/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, LaterForwardedElementTakesPrecedenceOverXForwardedHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "example.com");
   req.setHeader("Forwarded", "for=192.0.2.60;proto=https, for=10.0.0.1;host=internal.example.com;proto=http");

   EXPECT_EQ("https://internal.example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedParameterNamesAreCaseInsensitive)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "For=192.0.2.60;Proto=https;HOST=example.com");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedParameterNamesMatchExactly)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "x-host=internal.example;x-proto=http;host=example.com;proto=\"https\"");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, ForwardedUsesFirstElement)
{
   Request req;
   initForwardedRequest(&req, "localhost:8787", "/path");
   req.setHeader("Forwarded", "for=192.0.2.60;host=first.example.com;proto=https, for=10.0.0.1;host=second.example.com;proto=http");

   EXPECT_EQ("https://first.example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedHostTakesPrecedenceOverXForwardedHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "other.example.com", "9999", "http");
   req.setHeader("Forwarded", "host=example.com;proto=https");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
}

TEST(RequestTest, ForwardedWithoutHostFallsBackToXForwardedHost)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "example.com", "8443");
   req.setHeader("Forwarded", "for=192.0.2.60;proto=https");

   EXPECT_EQ("https://example.com:8443/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, ForwardedWithoutHostFallsBackToHost)
{
   Request req;
   initForwardedRequest(&req, "rstudio.example.com", "/path");
   req.setHeader("Forwarded", "for=192.0.2.60;proto=https");

   EXPECT_EQ("https://rstudio.example.com/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, ForwardedWithoutProtoFallsBackToXForwardedProto)
{
   Request req;
   initForwardedRequest(&req,
       "localhost:8787", "/path",
       "", "", "https , http");
   req.setHeader("Forwarded", "for=192.0.2.60;host=example.com");

   EXPECT_EQ("https://example.com/path", req.proxiedUri());
   EXPECT_TRUE(req.isSecure());
}

TEST(RequestTest, ForwardedProtoIsCaseInsensitive)
{
   Request http;
   initForwardedRequest(&http, "localhost:8787", "/path");
   http.setHeader("Forwarded", "host=example.com;proto=\"HTTP\"");
   EXPECT_EQ("http://example.com/path", http.proxiedUri());
   EXPECT_FALSE(http.isSecure());

   Request https;
   initForwardedRequest(&https, "localhost:8787", "/path");
   https.setHeader("Forwarded", ", host=example.com;proto=\"HTTPS\", proto=http");
   EXPECT_EQ("https://example.com/path", https.proxiedUri());
   EXPECT_TRUE(https.isSecure());
}

TEST(RequestTest, MoveAssignTransfersFields)
{
   Request src;
   src.setMethod("POST");
   src.setUri("/some/path");
   src.setHeader("X-Custom-Header", "custom-value");
   src.addCookie("session", "abc123");
   src.setUsername("someuser");
   src.setBody("request body contents");
   src.setContentLength(src.body().size());
   src.setRootPath("/proxy/root");
   src.setHandlerPrefix("/handler/prefix");

   Request dest;
   dest.assign(std::move(src));

   EXPECT_EQ("POST", dest.method());
   EXPECT_EQ("/some/path", dest.uri());
   EXPECT_EQ("custom-value", dest.headerValue("X-Custom-Header"));
   EXPECT_EQ("abc123", dest.cookieValue("session"));
   EXPECT_EQ("someuser", dest.username());
   EXPECT_EQ("request body contents", dest.body());
   EXPECT_EQ("/proxy/root", dest.rootPath());
   EXPECT_EQ("/handler/prefix", dest.handlerPrefix());
}

TEST(RequestTest, CopyAssignTransfersFields)
{
   Request src;
   src.setMethod("POST");
   src.setUri("/some/path");
   src.setHeader("X-Custom-Header", "custom-value");
   src.addCookie("session", "abc123");
   src.setUsername("someuser");
   src.setBody("request body contents");
   src.setContentLength(src.body().size());
   src.setRootPath("/proxy/root");
   src.setHandlerPrefix("/handler/prefix");

   Request dest;
   dest.assign(src);

   EXPECT_EQ("POST", dest.method());
   EXPECT_EQ("/some/path", dest.uri());
   EXPECT_EQ("custom-value", dest.headerValue("X-Custom-Header"));
   EXPECT_EQ("abc123", dest.cookieValue("session"));
   EXPECT_EQ("someuser", dest.username());
   EXPECT_EQ("request body contents", dest.body());
   EXPECT_EQ("/proxy/root", dest.rootPath());
   EXPECT_EQ("/handler/prefix", dest.handlerPrefix());

   // source is untouched by a copy assign
   EXPECT_EQ("POST", src.method());
   EXPECT_EQ("/some/path", src.uri());
   EXPECT_EQ("/proxy/root", src.rootPath());
   EXPECT_EQ("/handler/prefix", src.handlerPrefix());
}

TEST(RequestTest, MoveAssignTransfersFormFields)
{
   Request src;
   src.setContentType("application/x-www-form-urlencoded");
   src.setBody("field1=value1&field2=value2");
   src.setContentLength(src.body().size());

   // force form fields to be parsed and cached on src before the move
   ASSERT_EQ("value1", src.formFieldValue("field1"));

   Request dest;
   dest.assign(std::move(src));

   EXPECT_EQ("value1", dest.formFieldValue("field1"));
   EXPECT_EQ("value2", dest.formFieldValue("field2"));
}

TEST(RequestTest, MoveAssignTransfersFilesAndQueryParams)
{
   Request src;
   src.setUri("/some/path?param1=value1&param2=value2");

   std::string boundary = "TESTBOUNDARY";
   src.setContentType("multipart/form-data; boundary=" + boundary);
   src.setBody(
      "--" + boundary + "\r\n"
      "Content-Disposition: form-data; name=\"upload\"; filename=\"hello.txt\"\r\n"
      "Content-Type: text/plain\r\n"
      "\r\n"
      "hello file contents"
      "\r\n--" + boundary + "--\r\n");
   src.setContentLength(src.body().size());

   // force query params and uploaded files to be parsed and cached on src before the move
   ASSERT_EQ("value1", src.queryParamValue("param1"));
   ASSERT_EQ("hello file contents", src.uploadedFile("upload").contents);

   Request dest;
   dest.assign(std::move(src));

   EXPECT_EQ("value1", dest.queryParamValue("param1"));
   EXPECT_EQ("value2", dest.queryParamValue("param2"));

   const File& uploaded = dest.uploadedFile("upload");
   EXPECT_EQ("hello.txt", uploaded.name);
   EXPECT_EQ("text/plain", uploaded.contentType);
   EXPECT_EQ("hello file contents", uploaded.contents);
}

} // namespace tests
} // namespace http
} // namespace core
} // namespace rstudio
