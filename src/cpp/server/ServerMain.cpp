/*
 * ServerMain.cpp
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


#include <pthread.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>

#include <cstdlib>

#include <boost/assert.hpp>

#include <core/FileLock.hpp>
#include <core/Log.hpp>
#include <core/ProgramStatus.hpp>
#include <core/ProgramOptions.hpp>
#include <core/SocketRpc.hpp>
#include <core/Thread.hpp>
#include <core/json/JsonRpc.hpp>

#include <core/text/TemplateFilter.hpp>

#include <core/system/PosixChildProcess.hpp>
#include <core/system/PosixSystem.hpp>
#include <core/system/Crypto.hpp>
#include <core/system/User.hpp>
#include <core/system/encryption/Encryption.hpp>

#include <core/http/URL.hpp>
#include <core/http/AsyncUriHandler.hpp>
#include <core/http/TcpIpAsyncServer.hpp>
#include <core/http/ProxyUtils.hpp>
#include <core/http/RequestParser.hpp>

#include <core/gwt/GwtLogHandler.hpp>
#include <core/gwt/GwtFileHandler.hpp>

#include <server_core/RVersionsScanner.hpp>
#include <server_core/SecureKeyFile.hpp>
#include <server_core/ServerDatabase.hpp>
#include <server_core/http/SecureCookie.hpp>

#include <monitor/MonitorClient.hpp>

#include <session/SessionConstants.hpp>


#include <server/auth/ServerAuthHandler.hpp>
#include <server/auth/ServerAuthHandlerOverlay.hpp>
#include <server/auth/ServerValidateUser.hpp>
#include <server/auth/ServerSecureUriHandler.hpp>

#include <server/ServerOptions.hpp>
#include <server/ServerUriHandlers.hpp>
#include <server/ServerScheduler.hpp>
#include <server/ServerProcessSupervisor.hpp>
#include <server/ServerPaths.hpp>
#include <server/ServerSetupDbOverlay.hpp>

#include <server/session/ServerSessionProxy.hpp>
#include <server/session/ServerSessionManager.hpp>
#include <server/session/ServerSessionMetadataRpc.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/system/User.hpp>
#include <shared_core/system/encryption/EncryptionConfiguration.hpp>

#include "server-config.h"
#include "ServerAddins.hpp"
#include "ServerBrowser.hpp"
#include "ServerCheckConfig.hpp"
#include "ServerEval.hpp"
#include "ServerEnvVars.hpp"
#include "ServerInit.hpp"
#include "ServerMeta.hpp"
#include "ServerOffline.hpp"
#include "ServerPAMAuth.hpp"
#include "ServerREnvironment.hpp"
#include "ServerRequestBodyLimit.hpp"
#include "ServerSetupDb.hpp"
#include "ServerXdgVars.hpp"
#include "ServerLogVars.hpp"


using namespace rstudio;
using namespace rstudio::core;
using namespace rstudio::server;
using namespace boost::placeholders;

// forward-declare overlay methods
namespace rstudio {
namespace server {
namespace overlay {

Error initialize(const boost::optional<system::User>& serverUser);
Error startup();
bool reloadConfiguration();
void startShutdown();
void addProcsToShutdown(std::vector<core::system::ProcessInfo> *pChildren);
std::set<std::string> interruptProcs();
void shutdown();
bool requireLocalR();

// Extended --check-config hook for pro builds (database connectivity,
// license status, etc.).  The OSS stub sets *pPassed = true and prints
// nothing.  Returns an Error only on a hard failure to run the check
// itself; individual sub-check failures are reported via *pPassed.
Error checkConfig(const Options& options, std::ostream& out, bool* pPassed);

// Extended --setup-db hook for pro builds (audit-database setup). The OSS
// stub sets *pPassed = true and prints nothing. Returns an Error only on a
// hard failure to run the setup itself; individual step failures are
// reported via *pPassed. Reuses the master connection ServerMain's
// --setup-db dispatch already opened (via server::connectAsMaster) so the
// master password is only prompted for once per invocation.
//
// An overlay reporting *pPassed = false MUST first write a "[FAIL] <reason>"
// line to out. ServerMain only folds *pPassed into the exit code and adds no
// message of its own, and unlike the Error path this one is never logged, so
// a silent false leaves the admin a run of [PASS] lines and a bare exit 1.
//
// flags carries --setup-db-show-password and --setup-db-print-only so an
// overlay applies them consistently with the base command. Neither flag
// suppresses provisioning: server::setupDb() creates its database and role
// either way, then printOnly redirects the resulting credentials to a
// standalone file instead of database.conf, and showPassword echoes the
// generated password to out. The base only consults them on the run that
// actually created the service user -- gate on createDatabaseAndUser()'s
// pUserCreated rather than on having decided to generate a password, since
// that decision precedes the CREATE USER attempt while pUserCreated confirms
// it succeeded. An overlay provisioning its own database needs to mirror that
// rather than treat either flag as an unconditional switch.
//
// Everything else an overlay needs is in masterConnectionOptions, which holds
// the resolved values actually used to connect, unlike the raw --setup-db-host
// and --setup-db-port arguments, which are empty when the admin was prompted
// instead. Note its .database is the "postgres" maintenance database, so an
// overlay must copy and override that field the way createDatabaseAndUser()
// does before connecting to anything it creates.
Error setupDb(const SetupDbOverlayFlags& flags,
              boost::shared_ptr<core::database::IConnection> pMasterConnection,
              const core::database::PostgresqlConnectionOptions& masterConnectionOptions,
              std::ostream& out,
              bool* pPassed);

} // namespace overlay
} // namespace server
} // namespace rstudio

namespace {

std::string s_rpcSecret;

const char * const kProgramIdentity = "rserver";

const int kMinDesiredOpenFiles = 4096;
const int kMaxDesiredOpenFiles = 8192;

bool mainPageFilter(const core::http::Request& request,
                    core::http::Response* pResponse)
{
   return server::eval::expirationFilter(request, pResponse) &&
          server::browser::supportedBrowserFilter(request, pResponse) &&
          auth::handler::mainPageFilter(request, pResponse);
}

http::UriHandlerFunction blockingFileHandler()
{
   Options& options = server::options();

   // determine initJs (none for now)
   std::string initJs;

   // return file
   return gwt::fileHandlerFunction(options.wwwLocalPath(),
                                   "/",
                                   mainPageFilter,
                                   initJs,
                                   options.gwtPrefix(),
                                   options.wwwUseEmulatedStack(),
                                   "", // no server homepage in open source
                                   options.wwwFrameOrigin());
}

//
// some fancy footwork is required to take the standand blocking file handler
// and make it work within a secure async context.
//
auth::SecureAsyncUriHandlerFunction secureAsyncFileHandler()
{
   // create a functor which can adapt a synchronous file handler into
   // an asynchronous handler
   class FileRequestHandler {
   public:
      static void handleRequest(
            const http::UriHandlerFunction& fileHandlerFunction,
            boost::shared_ptr<http::AsyncConnection> pConnection)
      {
         fileHandlerFunction(pConnection->request(), &(pConnection->response()));
         pConnection->writeResponse();
      }
   };

   // use this functor to generate an async uri handler function from the
   // stock blockingFileHandler (defined above)
   http::AsyncUriHandlerFunction asyncFileHandler =
      boost::bind(FileRequestHandler::handleRequest, blockingFileHandler(), _1);


   // finally, adapt this to be a secure async uri handler by binding out the
   // first parameter (username, which the gwt file handler knows nothing of)
   return boost::bind(asyncFileHandler, _2);
}

// http server
boost::shared_ptr<http::AsyncServer> s_pHttpServer;

// the filter given to uri_handlers::setRequestFilter(), which runs after ours
http::RequestFilter s_requestFilter;

bool isSignedIn(const http::Request& request)
{
   // offline mode serves requests with no auth handler to ask
   return auth::handler::isRegistered() &&
          auth::handler::overlay::isRequestAuthenticated(request);
}

void requestFilter(
            boost::asio::io_context& ioContext,
            http::Request* pRequest,
            http::RequestFilterContinuation continuation)
{
   // Handlers check for a sign-in only once a request's body has been read,
   // so a body nobody has signed in for is limited here, where the headers
   // have been parsed and none of the body has.
   boost::shared_ptr<http::Response> pRefusal = unauthenticatedBodyRefusal(*pRequest, isSignedIn);
   if (pRefusal)
   {
      continuation(pRefusal);
      return;
   }

   if (s_requestFilter)
      s_requestFilter(ioContext, pRequest, continuation);
   else
      continuation(boost::shared_ptr<http::Response>());
}

Error httpServerInit()
{
   http::Headers additionalHeaders;
   for (const std::string& headerStr : options().serverAddHeaders())
   {
      size_t pos = headerStr.find(':');
      if (pos == std::string::npos)
      {
         LOG_WARNING_MESSAGE("Invalid header " + headerStr +
                             " will be skipped and not be written to outgoing requests");
         continue;
      }

      additionalHeaders.emplace_back(string_utils::trimWhitespace(headerStr.substr(0, pos)),
                                     string_utils::trimWhitespace(headerStr.substr(pos+1)));
   }

   s_pHttpServer.reset(server::httpServerCreate(additionalHeaders));

   s_pHttpServer->addStreamingUriPrefix("/events/get_events");

   // set server options
   s_pHttpServer->setAbortOnResourceError(true);
   s_pHttpServer->setScheduledCommandInterval(
                                    boost::posix_time::milliseconds(500));

   // caps the bodies read into memory; 0, the default, leaves them unlimited
   int maxRequestSizeMb = options().wwwMaxRequestSizeMb();
   BOOST_ASSERT(maxRequestSizeMb >= 0);
   http::RequestParser::setMaxBufferedBodySize(static_cast<uintmax_t>(maxRequestSizeMb) * 1024 * 1024);

   s_pHttpServer->setRequestFilter(requestFilter);

   // initialize
   return rstudio::server::httpServerInit(s_pHttpServer.get());
}

void pageNotFoundHandler(const http::Request& request,
                         http::Response* pResponse)
{
   std::ostringstream os;
   std::map<std::string, std::string> vars;
   vars["request_uri"] = string_utils::jsLiteralEscape(request.uri());
   vars["base_uri"] = string_utils::jsLiteralEscape(request.baseUri(core::http::BaseUriUse::External));

   FilePath notFoundTemplate = FilePath(options().wwwLocalPath()).completeChildPath("404.htm");
   core::Error err = core::text::renderTemplate(notFoundTemplate, vars, os);

   if (err)
   {
      // if we cannot display the 404 page log the error
      // note: this should never happen in a proper deployment
      LOG_ERROR(err);
   }
   else
   {
      std::string body = os.str();
      pResponse->setContentType("text/html");
      pResponse->setBodyUnencoded(body);
   }

   // set 404 status even if there was an error showing the proper not found page
   pResponse->setStatusCode(core::http::status::NotFound);
}

void rootPathRequestFilter(
            boost::asio::io_context& ioContext,
            http::Request* pRequest,
            http::RequestFilterContinuation continuation)
{
   // for all requests, be sure to inject the configured root path
   // this way proxied requests will redirect correctly and cookies
   // will have the correct path
   pRequest->setRootPath(options().wwwRootPath());
   continuation(boost::shared_ptr<http::Response>());
}

void httpServerAddHandlers()
{
   // establish json-rpc handlers
   using namespace server::auth;
   using namespace server::session_proxy;
   uri_handlers::add("/rpc", secureAsyncJsonRpcHandlerEx(proxyRpcRequest));
   uri_handlers::add("/events", secureAsyncJsonRpcHandler(proxyEventsRequest));

   // establish content handlers
   uri_handlers::add("/graphics", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::addUploadHandler("/upload", secureAsyncUploadHandler(proxyUploadRequest));
   uri_handlers::add("/export", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/source", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/content", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/diff", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/file_show", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/view_pdf", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/agreement", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/presentation", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/pdf_js", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/mathjax", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/connections", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/theme", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/fonts", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/python", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/tutorial", secureAsyncHttpHandler(proxyContentRequest));
   uri_handlers::add("/quarto", secureAsyncHttpHandler(proxyContentRequest));

   // content handlers which might be accessed outside the context of the
   // workbench get secure + authentication when required
   uri_handlers::add("/ai-chat", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/help", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/files", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/show", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/custom", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/session", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/docs", secureAsyncHttpHandler(secureAsyncFileHandler(), true));
   uri_handlers::add("/html_preview", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/rmd_output", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/grid_data", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/grid_resource", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/chunk_output", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/profiles", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/rmd_data", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/profiler_resource", secureAsyncHttpHandler(proxyContentRequest, true));
   uri_handlers::add("/dictionaries", secureAsyncHttpHandler(proxyContentRequest, true));

   // proxy localhost if requested
   if (server::options().wwwProxyLocalhost())
   {
      uri_handlers::addProxyHandler("/p/", secureAsyncHttpHandler(
                                       boost::bind(proxyLocalhostRequest, false, _1, _2), true));
      uri_handlers::addProxyHandler("/p6/", secureAsyncHttpHandler(
                                       boost::bind(proxyLocalhostRequest, true, _1, _2), true));
   }

   // establish logging handler
   uri_handlers::addBlocking("/log", secureJsonRpcHandler(gwt::handleLogRequest));

   // establish meta
   uri_handlers::addBlocking("/meta", secureJsonRpcHandler(meta::handleMetaRequest));

   // establish progress handler
   FilePath wwwPath(server::options().wwwLocalPath());
   FilePath progressPagePath = wwwPath.completePath("progress.htm");
   uri_handlers::addBlocking("/progress",
                               secureHttpHandler(boost::bind(
                               core::text::handleSecureTemplateRequest,
                               _1, progressPagePath, _2, _3)));

   // establish browser unsupported handler
   using namespace server::browser;
   uri_handlers::addBlocking(kBrowserUnsupported,
                             handleBrowserUnsupportedRequest);

   // restrct access to templates directory
   uri_handlers::addBlocking("/templates", pageNotFoundHandler);

   // initialize gwt symbol maps
   gwt::initializeSymbolMaps(server::options().wwwSymbolMapsPath());

   // add default handler for gwt app
   uri_handlers::setBlockingDefault(blockingFileHandler());
}

bool reloadLoggingConfiguration()
{
   LOG_INFO_MESSAGE("Reloading logging configuration...");

   Error error = core::system::reinitLog();
   if (error)
   {
      LOG_ERROR_MESSAGE("Failed to reload logging configuration");
      LOG_ERROR(error);
   }
   else
   {
      LOG_INFO_MESSAGE("Successfully reloaded logging configuration");
   }

   return !static_cast<bool>(error);
}

bool reloadEnvConfiguration()
{
   LOG_INFO_MESSAGE("Reloading environment configuration...");
   Error error = env_vars::initialize();
   if (error)
   {
      LOG_ERROR_MESSAGE("Failed to reload environment configuration");
      LOG_ERROR(error);
   }
   else
   {
      LOG_INFO_MESSAGE("Successfully reloaded environment configuration");
   }

   return !static_cast<bool>(error);
}

void reloadConfiguration()
{
   bool success = reloadLoggingConfiguration();
   success = reloadEnvConfiguration() && success;
   success = overlay::reloadConfiguration() && success;

   if (success)
   {
      LOG_INFO_MESSAGE("Successfully reloaded all configuration");
   }
   else
   {
      LOG_ERROR_MESSAGE("Configuration reload unsuccessful");
   }
}

// bogus SIGCHLD handler (never called)
void handleSIGCHLD(int)
{
}

// wait for and handle signals
Error waitForSignals()
{
   // setup bogus handler for SIGCHLD (if we don't do this then
   // we can't successfully block/wait for the signal). This also
   // allows us to specify SA_NOCLDSTOP
   struct sigaction sa;
   ::memset(&sa, 0, sizeof sa);
   sa.sa_handler = handleSIGCHLD;
   sigemptyset(&sa.sa_mask);
   sa.sa_flags = SA_NOCLDSTOP;
   int result = ::sigaction(SIGCHLD, &sa, nullptr);
   if (result != 0)
      return systemError(errno, ERROR_LOCATION);

   // block signals that we want to sigwait on
   sigset_t wait_mask;
   sigemptyset(&wait_mask);
   sigaddset(&wait_mask, SIGCHLD);
   sigaddset(&wait_mask, SIGINT);
   sigaddset(&wait_mask, SIGQUIT);
   sigaddset(&wait_mask, SIGTERM);
   sigaddset(&wait_mask, SIGHUP);

   result = ::pthread_sigmask(SIG_BLOCK, &wait_mask, nullptr);
   if (result != 0)
      return systemError(result, ERROR_LOCATION);

   // wait for child exits
   for (;;)
   {
      // perform wait
      int sig = 0;
      int result = ::sigwait(&wait_mask, &sig);
      if (result != 0)
         return systemError(result, ERROR_LOCATION);

      // SIGCHLD
      if (sig == SIGCHLD)
      {
         sessionManager().notifySIGCHLD();
      }

      // SIGINT, SIGQUIT, SIGTERM
      else if (sig == SIGINT || sig == SIGQUIT || sig == SIGTERM)
      {
         LOG_DEBUG_MESSAGE("Received termination signal: " + std::to_string(sig));

         // don't restart any processMonitor child processes
         overlay::startShutdown();

         Error error;

         // get list of child processes
         std::vector<system::ProcessInfo> procInfos;
         error = core::system::getChildProcesses(&procInfos, false);
         if (error)
         {
            LOG_ERROR(error);
            break;
         }

         overlay::addProcsToShutdown(&procInfos);

         // Stop serving requests first so we aren't trying to do that during shutdown
         s_pHttpServer->stop();

         // send SIGTERM signal to specific Workbench child processes
         // this way user processes will not receive the signal until it traverses the tree
         std::set<std::string> interruptProcs = {
            "rserver-launcher",
            "rserver-monitor",
            "rsession",
            "rstudio-launcher"
         };
         std::set<std::string> overlayProcs = overlay::interruptProcs();
         interruptProcs.insert(overlayProcs.begin(), overlayProcs.end());

         // pull out pids matching our process names
         std::vector<pid_t> pids;
         for (auto&& procInfo : procInfos)
         {
            if (interruptProcs.count(procInfo.exe))
            {
               LOG_DEBUG_MESSAGE("Sending SIGTERM to child: " + procInfo.exe + " (" + std::to_string(procInfo.pid) + ")");
               pids.push_back(procInfo.pid);
            }
            else
               LOG_DEBUG_MESSAGE("Not terminating rserver child process: " + procInfo.exe);
         }

         // signal those processes
         error = core::system::sendSignalToSpecifiedChildProcesses(pids, SIGTERM);
         if (error)
         {
            std::string message = "Error occurred while notifying child processes of ";
            message += strsignal(sig);
            error.addProperty("description", message);
            LOG_ERROR(error);
         }
         else
         {
            std::string message = "Successfully notified children of ";
            message += strsignal(sig);
            LOG_INFO_MESSAGE(message);
         }

         // allow the child processes to try and shut down
         boost::thread waitThread([=]()
         {
            while (true)
            {
               int status = 0;
               if (::waitpid(-1, &status, 0) == -1)
                  break;
            }
         });

         // the reaper blocks in waitpid(), which is not an interruption point;
         // it ends on its own once every child is reaped. bound the wait so a
         // child that refuses to die can't hang shutdown, and abandon it
         // otherwise (the stuck-process check below then reports what remains).
         core::thread::joinOrAbandonThread(
               waitThread,
               "child reaper thread",
               false,
               boost::posix_time::seconds(60));

         // notify user if there seem to still be some processes around
         int status = 0;
         if (::waitpid(-1, &status, WNOHANG) == 0)
         {
            std::vector<system::ProcessInfo> stuckProcs;
            std::string stuckProcInfo;
            error = core::system::getChildProcesses(&stuckProcs, false);
            if (!error)
            {
               for (auto&& stuckProc : stuckProcs)
               {
                  if (!stuckProcInfo.empty())
                     stuckProcInfo = stuckProcInfo + ", ";
                  stuckProcInfo = stuckProcInfo + stuckProc.exe + " (" + std::to_string(stuckProc.pid) + ") - " + stuckProc.state;
               }
            }
            LOG_WARNING_MESSAGE("Continuing with shutdown despite remaining child processes: " + stuckProcInfo);
         }

         // the overlay shuts down monitored processes that failed to stop
         overlay::shutdown();

         // clear the signal mask
         error = core::system::clearSignalMask();
         if (error)
            LOG_ERROR(error);

         // reset the signal to its default
         struct sigaction sa;
         ::memset(&sa, 0, sizeof sa);
         sa.sa_handler = SIG_DFL;
         int result = ::sigaction(sig, &sa, nullptr);
         if (result != 0)
            LOG_ERROR(systemError(result, ERROR_LOCATION));

         // re-raise the signal
         ::kill(::getpid(), sig);
      }

      // SIGHUP
      else if (sig == SIGHUP)
      {
         reloadConfiguration();

         // forward signal to specific child processes
         // this will allow them to also reload their configuration / logging if applicable
         // care is taken not to send errant SIGHUP signals to processes we don't control
         std::set<std::string> reloadableProcs = {
            "rsession",
            "rserver-launcher",
            "rstudio-launcher",
            "rworkspaces",
            "rserver-monitor",
         };

         Error error = core::system::sendSignalToSpecifiedChildProcesses(reloadableProcs, SIGHUP);
         if (error)
         {
            error.addProperty("description", "Error occurred while notifying child processes of SIGHUP");
            LOG_ERROR(error);
         }
         else
            LOG_INFO_MESSAGE("Successfully notified children of SIGHUP");
      }

      // Unexpected signal
      else
      {
         LOG_WARNING_MESSAGE("Unexpected signal returned from sigwait: " +
                             safe_convert::numberToString(sig));
      }
   }

   // keep compiler happy (we never get here)
   return Success();
}

} // anonymous namespace

// provide global access to handlers
namespace rstudio {
namespace server {
namespace uri_handlers {

void add(const std::string& prefix,
         const http::AsyncUriHandlerFunction& handler)
{
   s_pHttpServer->addHandler(prefix, handler);
}

void addUploadHandler(const std::string& prefix,
         const http::AsyncUriUploadHandlerFunction& handler)
{
   s_pHttpServer->addUploadHandler(prefix, handler);
}

void addProxyHandler(const std::string& prefix,
                     const http::AsyncUriHandlerFunction& handler)
{
   s_pHttpServer->addProxyHandler(prefix, handler);
}

void addBlocking(const std::string& prefix,
                 const http::UriHandlerFunction& handler)
{
   s_pHttpServer->addBlockingHandler(prefix, handler);
}

void setDefault(const http::AsyncUriHandlerFunction& handler)
{
   s_pHttpServer->setDefaultHandler(handler);
}

// set blocking default handler
void setBlockingDefault(const http::UriHandlerFunction& handler)
{
  s_pHttpServer->setBlockingDefaultHandler(handler);
}

void setRequestFilter(const core::http::RequestFilter& filter)
{
   s_requestFilter = filter;
}

void setResponseFilter(const core::http::ResponseFilter& filter)
{
   s_pHttpServer->setResponseFilter(filter);
}


} // namespace uri_handlers

boost::shared_ptr<http::AsyncServer> server()
{
   return s_pHttpServer;
}

namespace scheduler {

void addCommand(boost::shared_ptr<ScheduledCommand> pCmd)
{
   s_pHttpServer->addScheduledCommand(pCmd);
}

} // namespace scheduler
} // namespace server
} // namespace rstudio

int main(int argc, char * const argv[])
{
   try
   {
      // read environment variables from config file; we have to do this before initializing logging
      // so that logging environment variables like RS_LOG_LEVEL stored in this file will be
      // respected when logging is initialized (below).
      //
      // note that we can't emit any logs or errors while reading this config file since logging
      // isn't initialized yet, so we suppress logging in this step
      env_vars::readEnvConfigFile(false /* suppress logs */);

      Error error = core::system::initializeLog(kProgramIdentity, core::log::LogLevel::WARN, false);
      if (error)
      {
         core::log::writeError(error, std::cerr);
         return EXIT_FAILURE;
      }

      // ignore SIGPIPE (don't log error because we should never call
      // syslog prior to daemonizing)
      core::system::ignoreSignal(core::system::SigPipe);

#ifdef __APPLE__
      // warn if the rstudio pam profile does not exist
      // (note that this only effects macOS development configurations)
      FilePath pamProfilePath("/etc/pam.d/rstudio");
      if (!pamProfilePath.exists())
      {
         std::cerr << "WARNING: /etc/pam.d/rstudio does not exist; authentication may fail!" << std::endl;
         std::cerr << "Run 'sudo cp /etc/pam.d/cups /etc/pam.d/rstudio' to set a default PAM profile for RStudio." << std::endl;
      }
#endif

      // read program options
      std::ostringstream osWarnings;
      Options& options = server::options();
      ProgramStatus status = options.read(argc, argv, osWarnings);
      std::string optionsWarnings = osWarnings.str();
      if (!optionsWarnings.empty())
         program_options::reportWarnings(optionsWarnings, ERROR_LOCATION);

      if ( status.exit() )
      {
         return status.exitCode();
      }

      // Extended --check-config checks.  At this point options is fully
      // populated and no subsystems have been started.  A clean config-file
      // parse (handled inside program_options::read) has already printed its
      // [PASS] line and returned run() instead of exitSuccess() so we arrive
      // here.  We now run additional checks and collect an overall verdict.
      if (options.checkConfigMode())
      {
         bool allPassed = true;

         // -- File-path checks -----------------------------------------------
         // For each configured path that is non-empty, verify that the path
         // exists on disk and report [PASS] or [FAIL] via checkConfigFilePath.

         // secureCookieKeyFile (FilePath accessor) -- informational: the server
         // auto-generates this key on startup when the file does not exist;
         // under load-balanced setups the key may live in the database instead.
         // A missing file is therefore not a fatal config error.
         checkConfigFilePath("secure-cookie-key-file",
                             options.secureCookieKeyFile(),
                             std::cout,
                             true /* informational */);

         // serverDataDir (FilePath accessor) -- informational: the server
         // creates this directory on startup so a missing dir is not a fatal
         // error; pass informational=true so it is always reported as [PASS].
         checkConfigFilePath("server-data-dir",
                             options.serverDataDir(),
                             std::cout,
                             true /* informational */);

         // rsessionConfigFile (string accessor)
         if (!checkConfigFilePath("rsession-config-file",
                                  options.rsessionConfigFile(),
                                  std::cout,
                                  false /* informational */,
                                  true  /* fileOnly */))
            allPassed = false;

         // databaseConfigFile (string accessor)
         if (!checkConfigFilePath("database-config-file",
                                  options.databaseConfigFile(),
                                  std::cout,
                                  false /* informational */,
                                  true  /* fileOnly */))
            allPassed = false;

         // Note: product binaries resolved relative to the install (rsession,
         // r-ldpath, rserver-pam) are intentionally not checked here. They are
         // install artifacts rather than admin-provided configuration, and
         // their integrity is the domain of --verify-installation.

         // -- R installation check (informational, never fails the check) ----
         {
            core::RVersionsScanner rScanner(true,
                                            options.rsessionWhichR(),
                                            options.rldpathPath(),
                                            options.rsessionLdLibraryPath());
            core::r_util::RVersion rVersion;
            std::string rErrMsg;
            if (rScanner.detectSystemRVersion(&rVersion, &rErrMsg))
               std::cout << "[PASS] R installation: found R " << rVersion.number() << std::endl;
            else
               std::cout << "[PASS] R installation: no R installation detected (informational)" << std::endl;
         }

         // -- Overlay (pro) hook ---------------------------------------------
         {
            bool overlayPassed = true;
            Error overlayError = overlay::checkConfig(options, std::cout, &overlayPassed);
            if (overlayError)
            {
               std::cout << "[FAIL] overlay check-config: " << overlayError.getSummary() << std::endl;
               allPassed = false;
            }
            else if (!overlayPassed)
            {
               allPassed = false;
            }
         }

         return allPassed ? EXIT_SUCCESS : EXIT_FAILURE;
      }

      // --setup-db: create the product database, service user, and grants on
      // a PostgreSQL server. Like --check-config, this never starts the
      // service -- it always exits before daemonize. The master connection
      // is prompted for and opened once here so it can be shared between the
      // base setupDb() call (main database) and the Pro overlay's setupDb()
      // call (audit database) without prompting for the master password twice.
      if (options.setupDbMode())
      {
         SetupDbFlags flags;
         flags.showPassword = program_options::detectShowPassword(argc, argv);
         flags.printOnly = program_options::detectPrintOnly(argc, argv);
         flags.masterPasswordFile = program_options::extractMasterPasswordFile(argc, argv);
         flags.host = program_options::extractHost(argc, argv);
         flags.port = program_options::extractPort(argc, argv);
         flags.masterUsername = program_options::extractMasterUsername(argc, argv);
         flags.databaseName = program_options::extractDatabaseName(argc, argv);
         flags.databaseUser = program_options::extractDatabaseUser(argc, argv);

         boost::shared_ptr<core::database::IConnection> pMasterConnection;
         core::database::PostgresqlConnectionOptions masterOptions;
         bool connectPassed = true;
         // --setup-db returns before daemonize(), so these errors would
         // otherwise reach only the file logger -- an admin at a prompt has no
         // reason to tail the server log to learn why the command they just
         // typed exited non-zero. Report them the way every other failure in
         // this command is reported.
         Error error = server::connectAsMaster(flags, std::cin, std::cout, &pMasterConnection,
                                               &masterOptions, &connectPassed);
         if (error)
         {
            std::cout << "[FAIL] setup-db: " << error.getSummary() << std::endl;
            return core::system::exitFailure(error, ERROR_LOCATION);
         }
         if (!connectPassed)
            return EXIT_FAILURE;

         bool passed = true;
         error = server::setupDb(options, flags, pMasterConnection, masterOptions,
                                 std::cin, std::cout, &passed);
         if (error)
         {
            std::cout << "[FAIL] setup-db: " << error.getSummary() << std::endl;
            return core::system::exitFailure(error, ERROR_LOCATION);
         }

         SetupDbOverlayFlags overlayFlags;
         overlayFlags.showPassword = flags.showPassword;
         overlayFlags.printOnly = flags.printOnly;

         bool overlayPassed = true;
         Error overlayError = overlay::setupDb(overlayFlags, pMasterConnection, masterOptions,
                                               std::cout, &overlayPassed);
         if (overlayError)
         {
            std::cout << "[FAIL] overlay setup-db: " << overlayError.getSummary() << std::endl;
            return core::system::exitFailure(overlayError, ERROR_LOCATION);
         }

         // Overlays are expected to explain their own failures, but this repo
         // cannot verify that a downstream implementation does. Without this
         // the admin would get a run of [PASS] lines and a bare exit 1, since
         // nothing on this path is logged either.
         if (!overlayPassed)
            std::cout << "[FAIL] overlay setup-db reported failure" << std::endl;

         return (passed && overlayPassed) ? EXIT_SUCCESS : EXIT_FAILURE;
      }

      // daemonize if requested
      if (options.serverDaemonize() && options.dbCommand().empty())
      {
         Error error = core::system::daemonize(options.serverPidFile());
         if (error)
            return core::system::exitFailure(error, ERROR_LOCATION);

         error = core::system::ignoreTerminalSignals();
         if (error)
            return core::system::exitFailure(error, ERROR_LOCATION);

         // Refresh the loggers after successful daemonize to clear out old FDs
         core::log::refreshAllLogDestinations();

         // set file creation mask to 022 (might have inherted 0 from init)
         if (options.serverSetUmask())
            setUMask(core::system::OthersNoWriteMask);
      }

      // increase the number of open files allowed (need more files
      // so we can supports lots of concurrent connectins)
      if (core::system::realUserIsRoot())
      {
         RLimitType soft, hard;
         Error error = core::system::getResourceLimit(core::system::FilesLimit, &soft, &hard);
         if (error)
         {
            LOG_WARNING_MESSAGE("Error trying to get system open files limits - using system defaults: " + error.asString());
         }
         else if (soft < kMaxDesiredOpenFiles && hard > kMinDesiredOpenFiles)
         {
            RLimitType newLimit;
            if (hard < kMaxDesiredOpenFiles)
               newLimit = hard;
            else
               newLimit = kMaxDesiredOpenFiles;
            Error error = setResourceLimit(core::system::FilesLimit, newLimit);
            if (error)
               LOG_WARNING_MESSAGE("Unable to increase open files limit to: " + std::to_string(newLimit) +
                                   " error: " + error.asString() + " with system limits soft: " +
                                   std::to_string(soft) + " hard: " + std::to_string(hard));
            else
               LOG_DEBUG_MESSAGE("Increasing soft open files limit from: " + std::to_string(soft) +
                                 " to " + std::to_string(newLimit) + " with hard limit: " + std::to_string(hard));
         }
         else
         {
            LOG_DEBUG_MESSAGE("Using system defined open files limits: " + std::to_string(soft));
         }
      }

      // set working directory
      error = FilePath(options.serverWorkingDir()).makeCurrentPath();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize server data directory
      FilePath serverDataDir = options.serverDataDir();
      error = serverDataDir.ensureDirectory();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      boost::optional<system::User> serverUser;
      if (core::system::effectiveUserIsRoot())
      {
         system::User serverUserObj;
         error = system::getUserFromUsername(options.serverUser(), serverUserObj);
         if (error)
            return core::system::exitFailure(error, ERROR_LOCATION);

         serverUser = serverUserObj;

         error = serverDataDir.changeOwnership(serverUserObj, true, shouldChownServerDataFile);
         if (error)
         {
            error.addProperty("description",
                              "Could not change owner for path " + serverDataDir.getAbsolutePath() +
                                 ". Is root squash enabled?");
            LOG_ERROR(error);
         }
      }

      // Must come before serverDataDir is made writable by all users, below.
      // It comes after the ownership pass so that the pass does not walk a
      // new stream directory that all users can already write to.
      error = initializeStreamDirs(serverDataDir, serverUser);
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // ensure permissions - the folder needs to be readable and writeable
      // by all users of the system, and the sticky bit must be set to ensure
      // that users do not delete each others' sockets
      struct stat st;
      if (::stat(serverDataDir.getAbsolutePath().c_str(), &st) == -1)
      {
         Error error = systemError(errno,
                                   "Could not determine permissions on specified 'server-data-dir' "
                                      "directory (" + serverDataDir.getAbsolutePath() + ")",
                                   ERROR_LOCATION);
         return core::system::exitFailure(error, ERROR_LOCATION);
      }

      unsigned desiredMode = S_IRWXU | S_IRWXG | S_IRWXO | S_ISVTX;
      if ((st.st_mode & desiredMode) != desiredMode)
      {
         // permissions aren't correct - attempt to fix them
         Error error = serverDataDir.changeFileMode(core::FileMode::ALL_READ_WRITE_EXECUTE, true);
         if (error)
         {
            LOG_ERROR_MESSAGE("Could not change permissions for specified 'server-data-dir' - "
                                 "the directory (" + serverDataDir.getAbsolutePath() + ") must be "
                                 "writeable by all users and have the sticky bit set");
            return core::system::exitFailure(error, ERROR_LOCATION);
         }
      }

      // export important environment variables
      core::system::setenv(kServerDataDirEnvVar, serverDataDir.getAbsolutePath());
      core::system::setenv(kSessionTmpDirEnvVar, sessionTmpDir().getAbsolutePath());
      core::system::setenv(kServerRpcSocketPathEnvVar, serverRpcSocketPath().getAbsolutePath());

      // Log HTTP Proxy variables
      const auto httpProxyVar = http::proxyUtils().httpProxyUrl();
      if (httpProxyVar)
         LOG_INFO_MESSAGE("Using HTTP Proxy: " + httpProxyVar.value().absoluteURL());
      const auto httpsProxyVar = http::proxyUtils().httpsProxyUrl();
      if (httpsProxyVar)
         LOG_INFO_MESSAGE("Using HTTPS Proxy: " + httpsProxyVar.value().absoluteURL());
      const auto& noProxyRules = http::proxyUtils().noProxyRules();
      if (!noProxyRules.empty())
      {
         std::string noProxyStr;
         for (const auto& rule : noProxyRules)
            noProxyStr += rule->toString() + ",";
         noProxyStr.pop_back();
         LOG_INFO_MESSAGE("No Proxy Rules: " + noProxyStr);
      }

      // initialize File Lock
      FileLock::initialize();

      // initialize crypto utils
      core::system::crypto::encryption::initialize();
      core::system::crypto::initialize();
      LOG_INFO_MESSAGE("Encryption versions set to max: " + std::to_string(system::crypto::getMaximumEncryptionVersion()) + \
                       ", min: " + std::to_string(system::crypto::getMinimumEncryptionVersion()));

      // initialize secure cookie module
      // In verify-installation mode, skip if the key file exists but is not
      // readable by the caller - the cookie key is not needed for the session
      // launch + exit path that verify-installation follows.
      {
         const FilePath& cookieKeyFile = options.secureCookieKeyFile();
         bool skip = false;
         if (options.verifyInstallation())
         {
            FilePath probePath = cookieKeyFile.isEmpty()
               ? key_file::systemKeyFilePath("secure-cookie-key")
               : cookieKeyFile;
            skip = probePath.exists() &&
                   ::access(probePath.getAbsolutePath().c_str(), R_OK) != 0;
         }
         if (!skip)
         {
            // When no explicit key file is configured, route through the
            // parameterless overload so unprivileged callers get the
            // user-cache fallback in key_file::readSecureKeyFile.
            error = cookieKeyFile.isEmpty()
               ? core::http::secure_cookie::initialize()
               : core::http::secure_cookie::initialize(cookieKeyFile);
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);
         }
      }

      // execute any database commands if passed
      if (!options.dbCommand().empty())
      {
         Error error = server_core::database::execute(options.databaseConfigFile(), serverUser, options.dbCommand());
         if (error)
            return core::system::exitFailure(error, ERROR_LOCATION);

         return EXIT_SUCCESS;
      }

      // initialize database connectivity
      error = server_core::database::initialize(options.databaseConfigFile(), true, serverUser);
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize the session proxy
      error = session_proxy::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize http server
      error = httpServerInit();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize the process supervisor (needs to happen post http server
      // init for access to the scheduled command list)
      error = process_supervisor::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize monitor (needs to happen post http server init for access
      // to the server's io service)
      monitor::initializeMonitorClient(monitorSocketPath().getAbsolutePath(),
                                       server::options().monitorSharedSecret(),
                                       s_pHttpServer->ioContext());

      if (!options.verifyInstallation())
      {
         // add a monitor log writer
         core::log::addLogDestination(
            monitor::client().createLogDestination(core::system::generateShortenedUuid(), core::log::LogLevel::WARN, kProgramIdentity));
      }

      // initialize XDG var insertion
      error = xdg_vars::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize log var insertion
      error = log_vars::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // initialize environment variables
      error = env_vars::initialize();
      if (error)
      {
         // error loading env vars is non-fatal
         LOG_ERROR(error);
      }

      // overlay may replace this
      if (server::options().wwwRootPath() != kRequestDefaultRootPath)
      {
         // inject the path prefix as the root path for all requests
         uri_handlers::setRequestFilter(rootPathRequestFilter);
      }
      // initialize socket rpc so we can send distributed events
      // In verify-installation mode, skip if the key file exists but is not
      // readable - the session RPC is unused for the verify-installation path.
      {
         FilePath rpcKeyPath = key_file::systemKeyFilePath("session-rpc-key");
         bool skip = options.verifyInstallation() &&
                     rpcKeyPath.exists() &&
                     ::access(rpcKeyPath.getAbsolutePath().c_str(), R_OK) != 0;
         if (!skip)
         {
            error = key_file::readSecureKeyFile("session-rpc-key", &s_rpcSecret);
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);

            error = core::socket_rpc::initializeSecret(s_rpcSecret);
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);

            // session_rpc::initialize reads session-rpc-key; must be skipped together with initializeSecret
            error = session_rpc::initialize();
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);
         }
      }

      // call overlay initialize
      error = overlay::initialize(serverUser);
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      error = session_metadata::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // detect R environment variables (calls R (and this forks) so must
      // happen after daemonize so that upstart script can correctly track us
      std::string errMsg;
      bool detected = r_environment::initialize(&errMsg);
      if (!detected && overlay::requireLocalR())
      {
         program_options::reportError(errMsg, ERROR_LOCATION);
         return EXIT_FAILURE;
      }

      // initialize base authorization routines
      error = auth::handler::initialize();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // add handlers and initialize addins (offline has distinct behavior)
      if (server::options().serverOffline())
      {
         offline::httpServerAddHandlers();
      }
      else
      {
         // add handlers
         httpServerAddHandlers();

         // initialize addins
         error = addins::initialize();
         if (error)
            return core::system::exitFailure(error, ERROR_LOCATION);

         // initialize pam auth if we don't already have an auth handler
         if (!auth::handler::isRegistered())
         {
            error = pam_auth::initialize();
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);
         }
      }

      // give up root privilege if requested and running as root
      if (core::system::realUserIsRoot())
      {
         std::string runAsUser = options.serverUser();
         if (!runAsUser.empty())
         {
            // drop root priv
            error = core::system::temporarilyDropPriv(runAsUser, true);
            if (error)
               return core::system::exitFailure(error, ERROR_LOCATION);
         }
      }

      // run special verify installation mode if requested
      if (options.verifyInstallation())
      {
         Error error = session_proxy::runVerifyInstallationSession();
         if (error)
         {
            std::cerr << "Verify Installation Failed: " << error << std::endl;
            return core::system::exitFailure(error, ERROR_LOCATION);
         }

         return EXIT_SUCCESS;
      }

      server::session_rpc::addHandler(
         "/server_version",
         [](const std::string&, boost::shared_ptr<core::http::AsyncConnection> pConnection)
         {
            json::Object obj;
            obj["version"] = RSTUDIO_VERSION;

            json::JsonRpcResponse response;
            response.setResult(obj);

            json::setJsonRpcResponse(response, &(pConnection->response()));
            pConnection->writeResponse();
         });

      // call overlay startup
      error = overlay::startup();
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // Start the session RPC
      error = server::session_rpc::startup();
      if (error)
         LOG_ERROR(error);

      // add http server not found handler
      s_pHttpServer->setNotFoundHandler(pageNotFoundHandler);

      // run http server
      error = s_pHttpServer->run(options.wwwThreadPoolSize());
      if (error)
         return core::system::exitFailure(error, ERROR_LOCATION);

      // wait for signals
      error = waitForSignals();
      if (error)
      {
         LOG_DEBUG_MESSAGE("Wait for signals failed: " + error.asString());

         return core::system::exitFailure(error, ERROR_LOCATION);
      }
      LOG_DEBUG_MESSAGE("Successfully exiting rserver");

      // NOTE: we never get here because waitForSignals waits forever
      return EXIT_SUCCESS;
   }
   CATCH_UNEXPECTED_EXCEPTION

   // if we got this far we had an unexpected exception
   return EXIT_FAILURE;
}
