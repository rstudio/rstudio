/*
 * SessionRequest.hpp
 *
 * Copyright (C) 2022 by Posit Software, PBC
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

#ifndef SESSION_REQUEST_HPP
#define SESSION_REQUEST_HPP

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <core/system/Environment.hpp>

#include <core/http/TcpIpBlockingClient.hpp>
#include <core/http/TcpIpBlockingClientSsl.hpp>
#include <core/http/ConnectionRetryProfile.hpp>
#include <core/http/CSRFToken.hpp>
#include <core/http/HeaderCookieConstants.hpp>

#ifndef _WIN32
#include <core/http/LocalStreamBlockingClient.hpp>
#include <session/SessionLocalStreams.hpp>
#endif

#include "session-config.h"

#ifdef RSTUDIO_SERVER
#include <server_core/sessions/SessionSignature.hpp>
#endif

#include <session/SessionConstants.hpp>

namespace rstudio {
namespace session {
namespace http {
   
// builds the request that sendSessionRequest sends, with the credential the
// session checks on the route the request takes, both read from the
// environment. *pTcpipPort is the session's port on 127.0.0.1, or is empty
// when the request goes over the local stream *pStreamPath instead (never on
// Windows, where a request with no port has nowhere to go)
inline core::Error prepareSessionRequest(const std::string& uri,
                                         const std::string& body,
                                         core::http::Request* pRequest,
                                         std::string* pTcpipPort,
                                         core::FilePath* pStreamPath)
{
   // build request
   core::http::Request& request = *pRequest;
   request.setMethod("POST");
   request.setUri(uri);
   request.setHeader("Accept", "*/*");
   request.setHeader("Connection", "close");
   request.setHeader(kSessionPostbackHeader, "1");
   const std::string username = core::system::username();
   request.setHeader(kRStudioUserIdentityDisplay, username);

   // generate random CSRF token for request
   std::string token = core::system::generateUuid();
   request.setHeader(kCSRFTokenHeader, token);
   request.addCookie(kCSRFTokenCookie, token);

   // NOTE: Remove block when Ghost Orchid 2021.09 is not supported ======================================
   // Set the old cookie and header as well, for backward compatibility
   request.setHeader(kOldCSRFTokenHeader, token);
   request.addCookie(kOldCSRFTokenCookie, token);
   // ====================================================================================================
   
   request.setBody(body);

   // prefer the session's port, when it listens on one
   std::string tcpipPort = core::system::getenv(kRSessionStandalonePortNumber);
   if (tcpipPort.empty())
   {
      // if no standalone port, grab regular port number (desktop mode)
      tcpipPort = core::system::getenv(kRSessionPortNumber);
   }

   if (!tcpipPort.empty())
   {
      std::string sharedSecret = core::system::getenv("RS_SHARED_SECRET");
      if (!sharedSecret.empty())
      {
         // if we have a shared secret to use (like in desktop mode), simply stamp it on the request
         request.setHeader("X-Shared-Secret", sharedSecret);
      }
#ifdef RSTUDIO_SERVER
      else
      {
         // otherwise, we need to authenticate by signing the message with the
         // secret that the session generated for its own requests
         core::Error error = server_core::sessions::signRequestWithSecret(
            core::system::getenv(kRSessionPostbackSecret),
            username,
            request);
         if (error)
            return error;
      }
#endif

      *pTcpipPort = tcpipPort;
      return core::Success();
   }

#ifndef _WIN32
   // otherwise, attempt communicating over a local stream (unix domain socket)
   // determine stream path -- check server environment variable first
   std::string stream = core::system::getenv(kRStudioSessionStream);
   if (stream.empty())
   {
      // if no server environment variable, check desktop variant
      *pStreamPath = core::FilePath(core::system::getenv("RS_LOCAL_PEER"));
      request.setHeader("X-Shared-Secret",
                        core::system::getenv("RS_SHARED_SECRET"));
   }
   else
   {
      *pStreamPath = local_streams::streamPath(stream);
   }
#endif

   return core::Success();
}

// this function sends an request directly to the session; it's inlined so that
// it can be used both from the postback executable (which does not link with
// rsession) and the session itself
inline core::Error sendSessionRequest(const std::string& uri,
                                      const std::string& body,
                                      const bool ssl,
                                      core::http::Response* pResponse)
{
   core::http::Request request;
   std::string tcpipPort;
   core::FilePath streamPath;
   core::Error error = prepareSessionRequest(uri, body, &request, &tcpipPort, &streamPath);
   if (error)
      return error;

   // first, attempt to send a plain old http request
   if (!tcpipPort.empty())
   {
      // Need to turn verify off here because we don't know the address used in the cert. Because we are listening on 127.0.0.1,
      // and the tcp stack forces that to be a local connection, there's no ambiguity about who we are connecting to so I don't
      // think verification adds anything here.
      if (ssl)
         return core::http::sendSslRequest("127.0.0.1", tcpipPort, false /* verify cert */, request,  pResponse);
      else
         return core::http::sendRequest("127.0.0.1", tcpipPort, request,  pResponse);
   }

#ifndef _WIN32
   return core::http::sendRequest(streamPath, request, pResponse);
#endif

   return core::Success();
}

} // namespace http
} // namespace session
} // namespace rstudio

#endif
