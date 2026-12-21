/*
 * SessionHttpConnectionUtils.cpp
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


#include "SessionHttpConnectionUtils.hpp"

#include "session-config.h"

#include <boost/algorithm/string/predicate.hpp>

#include <shared_core/FilePath.hpp>
#include <core/Log.hpp>
#include <shared_core/Error.hpp>
#include <core/FileSerializer.hpp>


#include <core/http/CSRFToken.hpp>
#include <core/http/Response.hpp>
#include <core/http/Request.hpp>

#include <core/json/JsonRpc.hpp>

#include <core/r_util/RSessionContext.hpp>

#include <core/system/Interrupts.hpp>

#include <r/RExec.hpp>

#include <session/SessionConstants.hpp>
#include <session/SessionMain.hpp>
#include <session/SessionOptions.hpp>
#include <session/SessionSuspend.hpp>
#include <session/projects/ProjectsSettings.hpp>
#include "../SessionRpc.hpp"
#include "../SessionAsyncRpcConnection.hpp"

#ifdef RSTUDIO_SERVER
#include <server_core/sessions/SessionSignature.hpp>
#endif

namespace rstudio {
namespace session {
namespace console_input {

bool executing();

}
}
}

namespace rstudio {
namespace session {

void HttpConnection::sendJsonRpcError(const core::Error& error)
{
   core::json::JsonRpcResponse jsonRpcResponse;
   jsonRpcResponse.setError(error);
   sendJsonRpcResponse(jsonRpcResponse);
}

void HttpConnection::sendJsonRpcResponse()
{
   core::json::JsonRpcResponse jsonRpcResponse;
   sendJsonRpcResponse(jsonRpcResponse);
}




namespace connection {

std::string rstudioRequestIdFromRequest(const core::http::Request& request)
{
   return request.headerValue("X-RS-RID");
}

bool isMethod(boost::shared_ptr<HttpConnection> ptrConnection,
                     const std::string& method)
{
   return boost::algorithm::ends_with(ptrConnection->request().uri(),
                                      "rpc/" + method);
}

bool isGetEvents(boost::shared_ptr<HttpConnection> ptrConnection)
{
   return boost::algorithm::ends_with(ptrConnection->request().uri(),
                                      "events/get_events");
}

// Validates CSRF for requests handled in the background listener thread.
// Returns true if CSRF is valid or bypassed by a signed server header.
bool validateCSRFOrBypass(boost::shared_ptr<HttpConnection> ptrConnection)
{
   if (session::options().programMode() != kSessionProgramModeServer)
      return true;

   if (core::http::validateCSRFHeaders(ptrConnection->request()))
      return true;

#ifdef RSTUDIO_SERVER
   if (session::options().verifySignatures() && !session::options().signingKey().empty())
   {
      std::string bypassInfo;
      core::Error error = server_core::sessions::verifyCSRFBypass(
          session::options().signingKey(), ptrConnection->request(), &bypassInfo);
      if (!error)
      {
         LOG_DEBUG_MESSAGE("CSRF bypassed for '" + ptrConnection->request().uri() +
                           "' by signed server request (" + bypassInfo + ")");
         return true;
      }
   }
#endif
   if (session::options().disableNewCSRFChecks())
   {
      LOG_DEBUG_MESSAGE("CSRF validation disabled via disable-new-csrf-checks=1 for '" + ptrConnection->request().uri() + "'");
      return true;
   }
   else
   {
      LOG_WARNING_MESSAGE("CSRF validation failed for '" + ptrConnection->request().uri() + "' - use disable-new-csrf-checks=1 in rsession.conf to override this new check.");
   }
   return false;
}

void handleAbortNextProjParam(
               boost::shared_ptr<HttpConnection> ptrConnection)
{
   std::string nextProj;
   core::json::JsonRpcRequest jsonRpcRequest;
   core::Error error = core::json::parseJsonRpcRequest(
                                         ptrConnection->request().body(),
                                         &jsonRpcRequest);
   if (!error)
   {
      error = core::json::readParam(jsonRpcRequest.params, 0, &nextProj);
      if (error)
         LOG_ERROR(error);

      if (!nextProj.empty())
      {
         core::FilePath userScratch = session::options().userScratchPath();
         projects::ProjectsSettings settings(userScratch);
         settings.setNextSessionProject(nextProj);
      }
   }
   else
   {
      LOG_ERROR(error);
   }
}

bool checkForAbort(boost::shared_ptr<HttpConnection> ptrConnection,
                   const boost::function<void()> cleanupHandler)
{
   if (isMethod(ptrConnection, "abort"))
   {
      if (!validateCSRFOrBypass(ptrConnection))
      {
         ptrConnection->sendJsonRpcError(
             core::Error(core::json::errc::Unauthorized, ERROR_LOCATION));
         return true;
      }

      // respond and log (try/catch so we are ALWAYS guaranteed to abort)
      try
      {
         // handle the nextProj param if it's specified
         handleAbortNextProjParam(ptrConnection);

         // respond
         ptrConnection->sendJsonRpcResponse();

         // log
         LOG_WARNING_MESSAGE("Abort requested");
      }
      catch(...)
      {
      }

      // cleanup (if we don't do this then the user may be locked out of
      // future requests). note that this should occur in the normal
      // course of a graceful shutdown but we do it here anyway just
      // to be paranoid
      try
      {
         if (cleanupHandler)
            cleanupHandler();
      }
      catch(...)
      {
      }

      // kill child processes before going down
      terminateAllChildProcesses();

      // abort the process without running destructors, releasing its file
      // locks first so that a reloaded session can take them at once
      exitFromBackgroundThread(EXIT_SUCCESS);
   }
   else
   {
      return false;
   }
}

// on windows we allow suspend_session to be handled on the foreground
// thread since we don't have a way to ::kill on that that platform
#ifdef _WIN32

bool checkForSuspend(boost::shared_ptr<HttpConnection> ptrConnection)
{
   return false;
}

#else

bool checkForSuspend(boost::shared_ptr<HttpConnection> ptrConnection)
{
   using namespace rstudio::core::json;
   if (isMethod(ptrConnection, "suspend_session"))
   {
      if (!validateCSRFOrBypass(ptrConnection))
      {
         ptrConnection->sendJsonRpcError(
             core::Error(core::json::errc::Unauthorized, ERROR_LOCATION));
         return true;
      }

      bool force = false;
      JsonRpcRequest jsonRpcRequest;
      core::Error error = parseJsonRpcRequest(ptrConnection->request().body(),
                                              &jsonRpcRequest);
      if (error)
      {
         ptrConnection->sendJsonRpcError(error);
      }
      else if ((error = readParam(jsonRpcRequest.params, 0, &force)))
      {
         ptrConnection->sendJsonRpcError(error);
      }
      else
      {
         if (http_methods::protocolDebugEnabled())
         {
            LOG_DEBUG_MESSAGE("handle session suspend");
         }
         // signal this process to suspend. the signal is handled on the main
         // thread (the listener threads block signals), where it also
         // interrupts a blocking system call such as select() in R's
         // socketSelect(). an LSM can refuse a self-signal, though (e.g.
         // AppArmor under a stacked container profile), so check the result
         // and fall back to calling the handler directly from this thread.
         // the handler sets the (atomic) suspend flags and, for a forced
         // suspend while R is busy, R's interrupt flag, as checkForInterrupt()
         // does from this thread. as with the signals, which are only handled
         // in server mode (registerSignalHandlers), other modes don't act on
         // the request
         if (session::options().programMode() == kSessionProgramModeServer)
         {
            using namespace rstudio::core::system;
            core::Error signalError = sendSignalToSelf(force ? SigUsr2 : SigUsr1);
            if (signalError)
            {
               LOG_WARNING_MESSAGE("Unable to signal this session to suspend, "
                                   "requesting it directly");
               LOG_ERROR(signalError);

               if (force)
                  suspend::handleUSR2(0);
               else
                  suspend::handleUSR1(0);
            }
         }

         // send response
         ptrConnection->sendJsonRpcResponse();
      }

      return true;
   }
   else
   {
      return false;
   }
}
#endif

bool checkForInterrupt(boost::shared_ptr<HttpConnection> ptrConnection)
{
   using namespace rstudio::core;
   using namespace rstudio::core::json;

   if (!isMethod(ptrConnection, "interrupt"))
      return false;

   if (!validateCSRFOrBypass(ptrConnection))
   {
      ptrConnection->sendJsonRpcError(
          core::Error(core::json::errc::Unauthorized, ERROR_LOCATION));
      return true;
   }

   JsonRpcRequest request;
   Error error = parseJsonRpcRequest(
            ptrConnection->request().body(),
            &request);
   
   if (error)
   {
      ptrConnection->sendJsonRpcError(error);
   }
   else
   {
      // interrupt the session. note that we call core::system::interrupt()
      // as this will signal the interrupt to all processes in the same
      // process group, which implies that processes launched through e.g.
      // system() in R can be successfully interrupted. however, in some
      // cases, a running application in R might install their own interrupt
      // handler, thereby preventing us from receiving the signal we're now
      // broadcasting. (was observed with Shiny applications on Windows)
      //
      // to ensure that the R session always receives an interrupt, we explicitly
      // set the interrupt flag even though the normal interrupt handler would do
      // the same.
      //
      // NOTE: if the R session is currently waiting for input via stdin, then
      // a plain interrupt will not be sufficient to stop the read. it's not
      // immediately clear why this is the case, but if we detect this case then
      // we avoid sending an interrupt, and instead tell the client that R is not
      // busy and it should instead send an explicit request to canncel the current
      // console read request.
      //
      // R is also busy, with the console at its prompt, while it runs an input
      // handler dispatched from the idle loop (a later callback); the interrupt
      // is what ends a long-running one (#19236). the dispatch itself does not
      // count: an interrupt landing in it would be swallowed, and one at an
      // interactive read must cancel it. so a dispatch is first waited out
      // (see http_methods::idleEventsPastDispatch) -- during which the handlers
      // may have returned to a read that took queued input and started a
      // command, hence the second look at executing().
      bool busy = session::console_input::executing() ||
                  http_methods::idleEventsPastDispatch() ||
                  session::console_input::executing();
      if (http_methods::protocolDebugEnabled())
      {
         if (busy)
         {
            LOG_DEBUG_MESSAGE("handle busy interrupt");
         }
         else
         {
            LOG_DEBUG_MESSAGE("handle idle interrupt");
         }
      }
      if (busy)
      {
         r::exec::setInterruptsPending(true);
         core::system::interrupt();
      }

      // send response
      json::JsonRpcResponse response;
      response.setResult(busy);
      ptrConnection->sendJsonRpcResponse(response);
   }

   return true;
}

bool authenticate(boost::shared_ptr<HttpConnection> ptrConnection,
                  const std::string& secret)
{
   // allow all requests if no secret
   if (secret.empty())
      return true;

   // validate against shared secret
   return secret == ptrConnection->request().headerValue("X-Shared-Secret");
}

} // namespace connection
} // namespace session
} // namespace rstudio


