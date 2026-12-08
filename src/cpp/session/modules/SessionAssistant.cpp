/*
 * SessionAssistant.cpp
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

#include "SessionAssistant.hpp"
#include "SessionChat.hpp"

#include "chat/ChatInstallation.hpp"

#include "SessionLogging.hpp"
#include "SessionNodeTools.hpp"

#ifndef _WIN32
# include <cerrno>
# include <signal.h>
#endif

#include <algorithm>

#include <boost/algorithm/string/classification.hpp>
#include <boost/algorithm/string/find.hpp>
#include <boost/algorithm/string/split.hpp>
#include <boost/current_function.hpp>
#include <boost/scope_exit.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/json/Json.hpp>

#include <core/collection/Position.hpp>
#include <core/Exec.hpp>
#include <core/FileSerializer.hpp>
#include <core/http/Header.hpp>
#include <core/json/JsonRpc.hpp>
#include <core/StringUtils.hpp>
#include <core/system/Process.hpp>
#include <core/system/System.hpp>
#include <core/Thread.hpp>

#include <r/RExec.hpp>
#include <r/RJson.hpp>
#include <r/ROptions.hpp>
#include <r/RRoutines.hpp>
#include <r/RSexp.hpp>
#include <r/session/REventLoop.hpp>

#include <session/projects/SessionProjects.hpp>
#include <session/prefs/UserPrefs.hpp>
#include <session/SessionModuleContext.hpp>
#include <session/SessionRUtil.hpp>

#include "SessionLSP.hpp"

#include "session-config.h"

#define kAssistantDefaultDocumentVersion (0)
#define kMaxIndexingFileSize (1048576)

// How long to wait after a failed agent launch before automatic triggers
// (e.g. completion requests) may attempt another launch.
#define kAgentLaunchRetrySeconds (30)

// Maximum number of variables to include in session notifications
#define kAssistantMaxVariables (100)

// Maximum number of children to include for recursive objects
#define kAssistantMaxChildren (50)

// completion was triggered explicitly by a user gesture
#define kAssistantCompletionTriggerUserInvoked (1)

// completion was triggered automatically while editing
#define kAssistantCompletionTriggerAutomatic (2)

using namespace rstudio::core;
using namespace rstudio::core::system;

namespace rstudio {
namespace session {
namespace modules {
namespace assistant {

namespace {

class OnceGuard
{
public:
   operator bool() { return value_++ == 0; }
   void reset() { value_ = 0; }
private:
   int value_ = 0;
};

bool isCopilotAllowedByAdmin()
{
#ifdef COPILOT_ENABLED
   return
      session::options().allowCopilot() &&
      session::options().copilotEnabled();
#else
   // RStudio built without GitHub Copilot support
   return false;
#endif
}

bool isPositAssistantAllowedByAdmin()
{
   return module_context::isPositAssistantEnabledByAdmin();
}

struct AssistantRequest
{
   std::string method;
   std::string id;
   json::Value params;
};

// Requests are held, unwritten, until the agent has answered 'initialize', so
// they get as long as 'initialize' does before the sweep gives up on them.
const std::chrono::seconds kAgentInitializeTimeout(60);
const std::chrono::seconds kAgentRequestTimeout(10);
const std::chrono::seconds kHeldAgentRequestTimeout = kAgentInitializeTimeout;

class AssistantContinuation
{
public:

   explicit AssistantContinuation(const json::JsonRpcFunctionContinuation& continuation)
      : continuation_(continuation)
   {
   }
   
   // default ctor needed for compatibility with map
   AssistantContinuation()
      : AssistantContinuation(json::JsonRpcFunctionContinuation())
   {
   }

   // Start (or restart) the clock on this request, in serviced time.
   void startClock(std::chrono::steady_clock::duration now,
                   std::chrono::steady_clock::duration timeout)
   {
      started_ = now;
      timeout_ = timeout;
   }

   bool isExpired(std::chrono::steady_clock::duration now) const
   {
      return now - started_ > timeout_;
   }

   void invoke(json::Object resultJson)
   {
      resultJson["cancelled"] = false;

      json::JsonRpcResponse response;
      response.setResult(resultJson);

      if (continuation_)
         continuation_(Success(), &response);
   }

   void cancel()
   {
      json::Object resultJson;
      resultJson["cancelled"] = true;

      json::JsonRpcResponse response;
      response.setResult(resultJson);

      if (continuation_)
         continuation_(Success(), &response);
   }

private:
   json::JsonRpcFunctionContinuation continuation_;
   std::chrono::steady_clock::duration started_{};
   std::chrono::steady_clock::duration timeout_{};
};

// keep in sync with AssistantResponseTypes.AssistantAgentNotRunningReason
enum class AgentNotRunningReason
{
   Unknown,
   NotInstalled,
   DisabledByAdministrator,
   DisabledViaProjectPreferences,
   DisabledViaGlobalPreferences,
   LaunchError,
   Unsupported,
};

// keep in sync with AssistantRuntimeStatusChangedEvent.java
enum class AgentRuntimeStatus
{
   Unknown,
   Preparing,
   Starting,
   Running,
   Stopping,
   Stopped,
};

// The log level for agent-specific logs. Primarily for developer use and debugging.
int s_assistantLogLevel = 0;

// Whether the AI assistant is enabled.
// Computed and cached from user and project preferences.
bool s_assistantEnabled = false;

// The PID of the active agent process.
PidType s_agentPid = -1;

// Incremented on every agent start so a late exit callback from a
// superseded agent process can be told apart from the current one.
uint64_t s_agentGeneration = 0;

// The type of the currently running agent (e.g., "copilot", "posit").
std::string s_runningAgentType;

// Error output (if any) that was written during startup.
AgentStderrTail s_agentStartupError(kAgentStderrMaxBytes);

// The current status of the agent, mainly around if it's enabled
// (and why or why not).
AgentNotRunningReason s_agentNotRunningReason = AgentNotRunningReason::Unknown;

// The current runtime status of the agent process.
AgentRuntimeStatus s_agentRuntimeStatus = AgentRuntimeStatus::Unknown;

// When the last failed agent launch attempt occurred, if any. Used to avoid
// re-attempting (and re-waiting on) doomed launches on every automatic
// trigger; see kAgentLaunchRetrySeconds in ensureAgentRunning().
boost::posix_time::ptime s_agentLastLaunchFailure(boost::posix_time::not_a_date_time);

// Whether or not we've handled the Assistant 'initialized' notification.
// Primarily done to allow proper sequencing of Assistant callbacks.
bool s_agentInitialized = false;

// Whether the running agent has answered 'initialize'. Notifications queued
// from then on follow 'initialized' in s_pendingRequests, so they may be
// queued before s_agentInitialized is set.
bool s_agentInitializeAnswered = false;

// The ID of the document most recently focused, whether or not an agent was
// running to be told. Nothing else tells a new agent which document has focus.
boost::optional<std::string> s_focusedDocumentId;

// A queue of pending requests, to be sent via the agent's stdin.
std::vector<AssistantRequest> s_pendingRequests;

// Metadata related to pending requests.
// Mainly used to map responses to their expected result types.
std::map<std::string, AssistantContinuation> s_pendingContinuations;

// Clock for timing out agent requests. Background processing runs every 50ms
// or so while R services events, so a longer gap means R was blocked.
ServicedClock s_servicedClock(std::chrono::seconds(1));

// A queue of pending responses, sent via the agent's stdout.
std::queue<std::string> s_pendingResponses;

// The agent's stdout, split into responses across reads.
AgentStdoutReader s_agentStdout;

// Whether we're about to shut down.
bool s_isSessionShuttingDown = false;

// Project-specific assistant options.
projects::RProjectAssistantOptions s_assistantProjectOptions;

// Whether the Posit Assistant installation lacks NES, as of the last
// synchronize(). Cached so the session and the client agree on it between
// installs, and so resolving the assistant type stays off the filesystem.
bool s_positNesMissing = false;

// A queue of pending files to be indexed.
std::vector<FileInfo> s_indexQueue;
std::size_t s_indexBatchSize = 200;

// Session ID for the R session, used in session notifications.
std::string s_sessionId;

void setAgentRuntimeStatus(AgentRuntimeStatus status)
{
   if (s_agentRuntimeStatus != status)
   {
      s_agentRuntimeStatus = status;

      // notify client of agent status change
      json::Object dataJson;
      dataJson["status"] = static_cast<int>(status);
      ClientEvent event(client_events::kAssistantStatusChanged, dataJson);
      module_context::enqueClientEvent(event);
   }
}


std::string agentNotRunningReason()
{
   switch (s_agentNotRunningReason)
   {
      case AgentNotRunningReason::Unknown:
         return "Unknown";
      case AgentNotRunningReason::NotInstalled:
         return "The required assistant agent is not installed.";
      case AgentNotRunningReason::DisabledByAdministrator:
         return "AI assistant use has been disabled by the system administrator.";
      case AgentNotRunningReason::DisabledViaProjectPreferences:
         return "AI assistant has been disabled via project preferences.";
      case AgentNotRunningReason::DisabledViaGlobalPreferences:
         return "AI assistant has been disabled via global preferences.";
      case AgentNotRunningReason::LaunchError:
         return "The AI assistant agent failed to launch: " + s_agentStartupError.text();
      case AgentNotRunningReason::Unsupported:
         return "The installed AI assistant version is no longer supported.";
   }

   return "Unknown";
}

int assistantLogLevel()
{
   return s_assistantLogLevel;
}

std::vector<std::string> extractVariablesInScope(const std::string& contents,
                                                  const std::string& documentType)
{
   std::vector<std::string> result;

   // Extract R code from the document (handles Rmd, Quarto, etc.)
   std::string code;
   Error error = r_utils::extractRCode(contents, documentType, &code);
   if (error)
   {
      LOG_ERROR(error);
      return result;
   }

   // Parse the R code to find variable references
   r::sexp::Protect protect;
   SEXP resultSEXP = R_NilValue;

   error = r::exec::RFunction(".rs.assistant.extractVariablesInScope")
         .addParam(code)
         .addParam(R_GlobalEnv)
         .call(&resultSEXP, &protect);

   if (error)
   {
      LOG_ERROR(error);
      return result;
   }

   error = r::sexp::extract(resultSEXP, &result);
   if (error)
   {
      LOG_ERROR(error);
      return result;
   }

   return result;
}

json::Array getVariablesContext(const std::vector<std::string>& variablesInScope)
{
   json::Array variablesContext;

   // Build the variablesInScope parameter for R
   // TRUE means examine all recursive objects, character vector limits to specific names
   r::sexp::Protect protect;
   SEXP variablesInScopeSEXP = R_NilValue;

   if (variablesInScope.empty())
   {
      // No specific variables in scope - examine all recursive objects
      variablesInScopeSEXP = r::sexp::create(true, &protect);
   }
   else
   {
      // Specific variables in scope
      variablesInScopeSEXP = r::sexp::create(variablesInScope, &protect);
   }

   // Call the R function to get variable descriptions
   SEXP resultSEXP = R_NilValue;
   Error error = r::exec::RFunction(".rs.assistant.variableDescriptions")
         .addParam(R_GlobalEnv)
         .addParam(variablesInScopeSEXP)
         .call(&resultSEXP, &protect);

   if (error)
   {
      LOG_ERROR(error);
      return variablesContext;
   }

   // Convert the R list to JSON
   json::Value variablesJson;
   error = r::json::jsonValueFromList(resultSEXP, &variablesJson);
   if (error)
   {
      LOG_ERROR(error);
      return variablesContext;
   }

   // Wrap in the expected format: [{ languageId: "r", variables: [...] }]
   if (variablesJson.isArray() && !variablesJson.getArray().isEmpty())
   {
      json::Object rContext;
      rContext["languageId"] = "r";
      rContext["variables"] = variablesJson;
      variablesContext.push_back(rContext);
   }

   return variablesContext;
}

// Whether a file's name or location marks it as one that might hold secrets.
bool isSensitivePath(const FilePath& documentPath)
{
   // Hidden files.
   if (documentPath.isHidden())
      return true;

   // R startup files, which might set tokens.
   std::string name = documentPath.getFilename();
   if (name == "Renviron.site" || name == "Rprofile.site")
      return true;

   // Files within hidden folders (like .ssh), but not paths that merely go
   // through "." or ".."
   std::vector<std::string> components;
   boost::algorithm::split(components, documentPath.getAbsolutePath(), boost::is_any_of("/"));
   for (const std::string& component : components)
   {
      if (component.size() > 1 && component[0] == '.' && component != "..")
         return true;
   }

   return false;
}

bool isIndexableFile(const FilePath& documentPath)
{
   if (isSensitivePath(documentPath))
      return false;

   // Don't index .Rproj files
   std::string ext = documentPath.getExtensionLowerCase();
   if (ext == ".rproj")
      return false;

   // Handle Dockerfile (or its Podman name, Containerfile) with any extension
   // (including none, the most common)
   std::string stem = documentPath.getStem();
   if (stem == "Dockerfile" || stem == "Containerfile")
      return true;

   // Handle extensionless Makefile / makefile
   std::string name = documentPath.getFilename();
   if (name == "Makefile" || name == "makefile")
      return true;

   // Handle CMakeLists.txt, which is CMake code despite its extension
   if (name == "CMakeLists.txt")
      return true;

   std::string languageId = lsp::languageIdFromExtension(ext);
   return !languageId.empty();
}

// Note: 'checkContents' should be false for documents loaded without their
// contents (e.g. via source_database::get(id, false, pDoc)); the binary-file
// check is skipped for those, and file type heuristics alone decide.
bool isIndexableDocument(const boost::shared_ptr<source_database::SourceDocument>& pDoc,
                         bool checkContents = true)
{
   // Don't index binary files.
   if (checkContents && pDoc->contents().find('\0') != std::string::npos)
      return false;

   // Our source database uses non-standard names for certain R file types,
   // so explicitly check for those and allow them to be indexed.
   bool isR = pDoc->isRFile() || pDoc->isRMarkdownDocument();

   // Allow indexing of Untitled documents if they have a known type.
   if (pDoc->isUntitled())
   {
      if (isR)
         return true;

      std::string type = pDoc->languageId();
      std::string ext = lsp::extensionFromLanguageId(type);
      return !ext.empty();
   }

   // R documents are indexable whatever their extension, but not hidden ones
   // (like ~/.Rprofile, which often holds tokens).
   FilePath docPath(pDoc->path());
   if (isR)
      return !isSensitivePath(docPath);

   // Otherwise, check for known files / extensions.
   return isIndexableFile(docPath);
}

FilePath paiLanguageServerPath()
{
   // Resolve the installation the same way the chat backend does, so both
   // halves of the assistant run out of the same install -- honoring
   // administrator-managed and bundled installs, not just the user one.
   FilePath installPath = chat::installation::locatePositAssistantInstallation();
   FilePath languageServerPath = nesLanguageServerPath(installPath);

   if (!languageServerPath.isEmpty())
   {
      DLOG("Posit AI Language Server found at '{}'.", languageServerPath.getAbsolutePath());
      return languageServerPath;
   }

   if (RS_ONCE())
   {
      if (installPath.isEmpty())
         DLOG("Posit AI Language Server not found: no Posit Assistant installation.");
      else
         DLOG("Posit AI Language Server not found in installation '{}'.",
              installPath.getAbsolutePath());
   }

   return FilePath();
}

// The RSTUDIO_AGENT_PATH override to launch the given assistant's agent from,
// or an empty path when there is none or it doesn't apply to that assistant.
FilePath agentPathOverrideFor(const std::string& assistant)
{
   std::string value = core::system::getenv("RSTUDIO_AGENT_PATH");
   bool overrideExists = !value.empty() && FilePath::exists(value);
   if (!agentPathOverrideApplies(assistant,
                                 overrideExists,
                                 !session::options().positAssistantHelper().isEmpty(),
                                 !session::options().copilotHelper().isEmpty()))
   {
      return FilePath();
   }

   return FilePath(value);
}

// Refresh s_positNesMissing, telling the client when it changes. An
// RSTUDIO_AGENT_PATH override that Posit AI would launch from supplies its
// own language server, so NES is never missing while one is in effect.
void refreshPositNesMissing()
{
   // Where Posit Assistant can't be used, Posit AI isn't offered regardless,
   // so skip scanning for an installation.
   if (!isPositAssistantAllowedByAdmin())
      return;

   bool overrideInEffect = !agentPathOverrideFor(kAssistantPosit).isEmpty();
   FilePath installPath = chat::installation::locatePositAssistantInstallation();
   bool nesMissing = !overrideInEffect && isNesMissing(installPath);
   if (nesMissing == s_positNesMissing)
      return;

   s_positNesMissing = nesMissing;
   if (nesMissing)
      DLOG("Posit Assistant installation '{}' doesn't include NES; "
           "treating a Posit AI assistant selection as (None).",
           installPath.getAbsolutePath());

   json::Object dataJson;
   dataJson["nes_missing"] = nesMissing;
   ClientEvent event(client_events::kAssistantNesMissingChanged, dataJson);
   module_context::enqueClientEvent(event);
}

FilePath copilotLanguageServerPath()
{
   FilePath copilotPath;
   
   std::string copilotJsFolder = core::system::getenv("RSTUDIO_COPILOT_JS_FOLDER");
   if (!copilotJsFolder.empty())
   {
      if (FilePath::exists(copilotJsFolder) && FilePath(copilotJsFolder).isDirectory())
      {
         DLOG("Using Copilot Language Server path from RSTUDIO_COPILOT_JS_FOLDER: '{}'.", copilotJsFolder);
         copilotPath = FilePath(copilotJsFolder);
      }
   }
   
   if (copilotPath.isEmpty())
   {
      copilotPath = session::options().copilotPath();
      if (copilotPath.exists())
      {
         DLOG("Using Copilot Language Server path from session options: '{}'.", copilotPath.getAbsolutePath());
      }
   }

   // Accept both directories and paths to language-server.js
   if (copilotPath.isDirectory())
   {
      copilotPath = copilotPath.completeChildPath("language-server.js");
   }

   if (!copilotPath.exists())
   {
      ELOG("Copilot Language Server not found at '{}'.", copilotPath.getAbsolutePath());
   }

   DLOG("Copilot Language Server found at '{}'.", copilotPath.getAbsolutePath());
   return copilotPath;
}

FilePath assistantLanguageServerPath(const std::string& assistantType = "");

// Returns the configured assistant type, checking in order:
// 1. Explicit assistantType parameter (if provided)
// 2. Project-level assistant setting (if set and not "default")
// 3. Global user preference
std::string getConfiguredAssistantType(const std::string& assistantType = "")
{
   // If an explicit type was provided, use it
   if (!assistantType.empty())
      return assistantType;

   // Check for project-level override
   std::string selectedAssistant = s_assistantProjectOptions.assistant;
   if (selectedAssistant.empty() || selectedAssistant == "default")
   {
      // Fall back to global preference
      selectedAssistant = prefs::userPrefs().assistant();
   }

   return effectiveAssistantType(selectedAssistant, s_positNesMissing);
}

FilePath assistantLanguageServerPath(const std::string& assistantType)
{
   // Get the configured assistant type
   std::string assistant = getConfiguredAssistantType(assistantType);

   // Allow override via environment variable, as startAgent() launches it
   FilePath agentPathOverride = agentPathOverrideFor(assistant);
   if (!agentPathOverride.isEmpty())
      return agentPathOverride;

   if (assistant == kAssistantPosit)
   {
      return paiLanguageServerPath();
   }
   else if (assistant == kAssistantCopilot)
   {
      return copilotLanguageServerPath();
   }
   else if (assistant == kAssistantNone)
   {
      return FilePath();
   }
   else
   {
      // unknown assistant type
      ELOG("Unknown assistant type '{}'", assistant);
      return FilePath();
   }
}

bool isAgentInstalled(const std::string& assistantType = "")
{
   return assistantLanguageServerPath(assistantType).exists();
}

bool isAssistantEnabled(const std::string& assistantType = "")
{
   // Get the configured assistant type
   std::string assistant = getConfiguredAssistantType(assistantType);

   // If no assistant is selected, we're done.
   if (assistant == kAssistantNone)
   {
      // Determine if disabled via project or global preferences
      std::string projectAssistant = s_assistantProjectOptions.assistant;
      if (!projectAssistant.empty() && projectAssistant != "default")
         s_agentNotRunningReason = AgentNotRunningReason::DisabledViaProjectPreferences;
      else
         s_agentNotRunningReason = AgentNotRunningReason::DisabledViaGlobalPreferences;
      return false;
   }

   // Check whether the selected assistant type is allowed by the administrator.
   if (assistant == kAssistantCopilot)
   {
      if (!isCopilotAllowedByAdmin())
      {
         s_agentNotRunningReason = AgentNotRunningReason::DisabledByAdministrator;
         return false;
      }
   }
   else if (assistant == kAssistantPosit)
   {
      if (!isPositAssistantAllowedByAdmin())
      {
         s_agentNotRunningReason = AgentNotRunningReason::DisabledByAdministrator;
         return false;
      }
   }

   // Finally, check whether the selected assistant type is installed.
   if (!isAgentInstalled(assistant))
   {
      s_agentNotRunningReason = AgentNotRunningReason::NotInstalled;
      return false;
   }

   // For Posit Assistant, block if version/protocol is unsupported or manifest unavailable
   if (assistant == kAssistantPosit && chat::isPositAssistantUnsupported())
   {
      s_agentNotRunningReason = AgentNotRunningReason::Unsupported;
      return false;
   }

   return true;
}

// Wait until the callback reports ready, polling in 100ms steps up to
// maxIterations (so the default bound is 10 seconds).
template <typename F>
bool waitFor(F&& callback, int maxIterations = 100)
{
   for (int i = 0; i < maxIterations; i++)
   {
      bool ready = callback();
      if (ready)
         return true;

      // During session shutdown, pump only the process supervisor. The full
      // background-processing pass runs every module's background handler plus
      // any scheduled commands, and processEvents() runs arbitrary R callbacks;
      // dispatching those mid-teardown means any one of them that blocks wedges
      // the session's exit permanently, which in turn wedges the desktop /
      // server relaunch that is waiting on it (#18394). The supervisor poll
      // alone is enough to reap the agent and fire its exit callback. (This
      // assumes the wait was entered at top level: poll() is a no-op when
      // re-entered from within another supervisor poll -- see
      // requestAgentStop -- in which case this wait degrades to a bounded
      // sleep.)
      if (s_isSessionShuttingDown)
      {
         module_context::processSupervisor().poll();
      }
      else
      {
         module_context::onBackgroundProcessing(false);
         r::session::event_loop::processEvents();
      }

      boost::this_thread::sleep_for(boost::chrono::milliseconds(100));
   }

   return false;
}

void sendNotification(const std::string& method,
                      const json::Value& paramsJson)
{
   s_pendingRequests.push_back({ method, "", paramsJson });
}

std::string formatRequest(const AssistantRequest& request)
{
   // Create the request body
   json::Object requestJson;
   requestJson["jsonrpc"] = "2.0";
   requestJson["method"] = request.method;
   requestJson["params"] = request.params;

   // Set id if available.
   // Requests without an id are 'notifications', and never receive a response.
   std::string id = request.id;
   if (!id.empty())
      requestJson["id"] = id;

   // Convert to a JSON string
   std::string requestBody = requestJson.write();

   // Convert into HTTP request with JSON payload in body
   return fmt::format("Content-Length: {}\r\n\r\n{}", requestBody.size(), requestBody);
}


void addPendingContinuation(const std::string& requestId,
                            const AssistantContinuation& continuation)
{
   AssistantContinuation& pending = s_pendingContinuations[requestId];
   pending = continuation;
   pending.startClock(s_servicedClock.elapsed(), kHeldAgentRequestTimeout);
}

void sendRequest(const std::string& method,
                 const std::string& requestId,
                 const json::Value& paramsJson,
                 const AssistantContinuation& continuation)
{
   DLOG("Enqueuing request '{}' with id '{}'.", method, requestId);
   
   // Add the continuation, which is executed in response to the request.
   addPendingContinuation(requestId, continuation);

   // Create and enqueue the request.
   s_pendingRequests.push_back({ method, requestId, paramsJson });
}

// The agent can't start on a request until it has been written to the agent,
// so restart the request's clock then. Writes happen in the supervisor poll,
// before this pass's background handler ticks the clock, so tick it first;
// otherwise the gap before the write would count against the request.
void onRequestWritten(const AssistantRequest& request,
                      std::chrono::steady_clock::time_point now)
{
   s_servicedClock.tick(now);

   auto it = s_pendingContinuations.find(request.id);
   if (it != s_pendingContinuations.end())
      it->second.startClock(s_servicedClock.elapsed(), agentRequestTimeout(request.method));
}

// Should only be used for debugging, as this will block the R session
// while the request is being serviced.
json::Object sendSynchronousRequest(const std::string& method,
                                   const std::string& requestId,
                                   const json::Value& paramsJson)
{
   json::Object result;
   bool responseReceived = false;
   
   auto continuation = [&](const Error& error, json::JsonRpcResponse* pResponse)
   {
      responseReceived = true;
      if (error == Success() && pResponse->result().isObject())
         result = pResponse->result().getObject();
   };
   
   sendRequest(method, requestId, paramsJson, AssistantContinuation(continuation));
   waitFor([&]() { return responseReceived; });
   
   return result;
}

void setCopilotConfiguration()
{
   json::Object paramsJson;
   json::Object settingsJson;
   
   // network proxy settings 
   r::sexp::Protect protect;
   
   // check strict ssl flag
   bool proxyStrictSsl = session::options().copilotProxyStrictSsl();
   
   // allow override from envvar
   std::string proxyStrictSslOverride = core::system::getenv("COPILOT_PROXY_STRICT_SSL");
   if (!proxyStrictSslOverride.empty())
      proxyStrictSsl = core::string_utils::isTruthy(proxyStrictSslOverride, true);
   
   // check for server-configured proxy URL
   std::string proxyUrl = session::options().copilotProxyUrl();
   
   // allow override from envvar
   std::string proxyUrlOverride = core::system::getenv("COPILOT_PROXY_URL");
   if (!proxyUrlOverride.empty())
      proxyUrl = proxyUrlOverride;
   
   // if the network proxy isn't set, try reading a fallback from R
   if (proxyUrl.empty())
   {
      SEXP networkProxySEXP = R_NilValue;
      Error error = r::exec::RFunction(".rs.copilot.networkProxy").call(&networkProxySEXP, &protect);
      if (error)
         LOG_ERROR(error);
      proxyUrl = networkProxySEXP == R_NilValue ? "" : r::sexp::asString(networkProxySEXP);
   }

   // if we now have a network proxy definition, log it
   if (!proxyUrl.empty())
   {
      SEXP networkProxySEXP = R_NilValue;

      // parse the URL into its associated components for logging
      Error error = r::exec::RFunction(".rs.copilot.parseNetworkProxyUrl")
            .addParam(proxyUrl)
            .call(&networkProxySEXP, &protect);
      if (error)
      {
         proxyUrl.clear();
         LOG_ERROR(error);
      }
      if (networkProxySEXP != R_NilValue)
      {
         json::Value networkProxy;
         Error error = r::json::jsonValueFromObject(networkProxySEXP, &networkProxy);
         if (error)
            LOG_ERROR(error);
         if (networkProxy.isObject())
         {
            json::Object networkProxyJson = networkProxy.getObject();

            if (s_assistantLogLevel > 0)
            {
               json::Object networkProxyClone = networkProxyJson.clone().getObject();
               if (networkProxyClone.hasMember("user"))
                  networkProxyClone["user"] = "<user>";
               if (networkProxyClone.hasMember("pass"))
                  networkProxyClone["pass"] = "<pass>";
               DLOG("Using network proxy: {}", networkProxyClone.writeFormatted());
            }
         }
      }
   }
   
   // if we have a network proxy, add it to the configuration
   if (!proxyUrl.empty())
   {
      // check for proxy Kerberos service principal setting
      std::string kerberosPrincipal = session::options().copilotProxyKerberosPrincipal();

      // allow override from envvar
      std::string kerberosPrincipalOverride = core::system::getenv("COPILOT_PROXY_KERBEROS_SERVICE_PRINCIPAL");
      if (!kerberosPrincipalOverride.empty())
         kerberosPrincipal = kerberosPrincipalOverride;

      // if the principal isn't set, try reading a fallback from R
      if (kerberosPrincipal.empty())
      {
         SEXP kerberosPrincipalSEXP = R_NilValue;
         Error error = r::exec::RFunction(".rs.copilot.proxyKerberosServicePrincipal").call(&kerberosPrincipalSEXP, &protect);
         if (error)
            LOG_ERROR(error);
         kerberosPrincipal = kerberosPrincipalSEXP == R_NilValue ? "" : r::sexp::asString(kerberosPrincipalSEXP);
      }
      
      json::Object httpParamsJson;
      httpParamsJson["proxy"] = proxyUrl;
      httpParamsJson["proxyStrictSSL"] = proxyStrictSsl;
      if (!kerberosPrincipal.empty())
         httpParamsJson["proxyKerberosServicePrincipal"] = kerberosPrincipal;
      settingsJson["http"] = httpParamsJson;
   }
   
   // check for authentication provider
   std::string authProviderUrl = session::options().copilotAuthProvider();
   
   // allow override from envvar
   std::string authProviderUrlOverride = core::system::getenv("COPILOT_AUTH_PROVIDER");
   if (!authProviderUrlOverride.empty())
      authProviderUrl = authProviderUrlOverride;
   
   if (authProviderUrl.empty())
   {
      // check for authentication provider configuration from R
      SEXP authProviderSEXP = R_NilValue;
      Error error = r::exec::RFunction(".rs.copilot.authProvider").call(&authProviderSEXP, &protect); 
      if (error)
         LOG_ERROR(error);
      authProviderUrl = authProviderSEXP == R_NilValue ? "" : r::sexp::asString(authProviderSEXP);
   }
   
   if (!authProviderUrl.empty())
   {
      json::Object githubEnterpriseJson;
      githubEnterpriseJson["uri"] = authProviderUrl;
      
      DLOG("Using github-enterprise authentication provider: {}", githubEnterpriseJson.writeFormatted());
      settingsJson["github-enterprise"] = githubEnterpriseJson;
   }
  
   paramsJson["settings"] = settingsJson;
   std::string requestId = core::system::generateUuid();
   sendNotification("workspace/didChangeConfiguration", paramsJson);
}

void setPositAiConfiguration()
{
   // Stub for Posit AI configuration.
}

bool supportsSessionNotifications()
{
   return s_agentInitializeAnswered &&
          s_runningAgentType == kAssistantPosit;
}

void sendSessionDidCreate()
{
   if (!supportsSessionNotifications())
      return;

   json::Object params;
   params["sessionId"] = s_sessionId;
   params["languageId"] = "r";
   sendNotification("session/didCreate", params);
}

void sendSessionDidDestroy()
{
   if (!supportsSessionNotifications())
      return;

   json::Object params;
   params["sessionId"] = s_sessionId;
   sendNotification("session/didDestroy", params);
}

void sendSessionDidChangeVariables(const json::Array& variables, bool reset = false)
{
   if (!supportsSessionNotifications())
      return;

   json::Object params;
   params["sessionId"] = s_sessionId;
   params["variables"] = variables;
   if (reset)
      params["reset"] = true;
   sendNotification("session/didChangeVariables", params);
}

json::Array getVariablesWithAction(const std::string& action)
{
   json::Array result;

   // Get variable descriptions from R with action field
   r::sexp::Protect protect;
   SEXP resultSEXP = R_NilValue;
   Error error = r::exec::RFunction(".rs.assistant.variableDescriptions")
         .addParam(R_GlobalEnv)              // envir
         .addParam(R_NilValue)               // names (NULL = all variables)
         .addParam(true)                     // variablesInScope
         .addParam(kAssistantMaxVariables)   // maxVariables
         .addParam(kAssistantMaxChildren)    // maxChildren
         .addParam(action)                   // action
         .call(&resultSEXP, &protect);

   if (error)
   {
      LOG_ERROR(error);
      return result;
   }

   // Convert the R list to JSON
   json::Value variablesJson;
   error = r::json::jsonValueFromList(resultSEXP, &variablesJson);
   if (error)
   {
      LOG_ERROR(error);
      return result;
   }

   if (variablesJson.isArray())
      result = variablesJson.getArray();

   return result;
}

void syncEnvironmentVariables()
{
   if (!supportsSessionNotifications())
      return;

   // Get all current variables with action="create" for initial sync
   json::Array variables = getVariablesWithAction("create");
   if (!variables.isEmpty())
      sendSessionDidChangeVariables(variables);
}

// Forward declarations for warmup request
void docOpened(const std::string& uri,
               int64_t version,
               const std::string& languageId,
               const std::string& contents);
void docClosed(const std::string& uri);

void sendWarmupRequest()
{
   // Send a dummy inline completion request to warm up the LLM backend.
   // This helps reduce latency on the first real completion request.
   // We use a proper sequence: didOpen => inlineCompletion => didClose
   DLOG("Sending warmup request to Posit AI.");

   std::string warmupUri = "rstudio-document://00000000";

   // First, register the document with the LLM via didOpen
   docOpened(warmupUri, 0, "r", "# warmup\n");

   // Build the completion request
   json::Object positionJson;
   positionJson["line"] = 0;
   positionJson["character"] = 0;

   json::Object docJson;
   docJson["uri"] = warmupUri;
   docJson["version"] = 0;

   json::Object contextJson;
   contextJson["triggerKind"] = kAssistantCompletionTriggerAutomatic;

   json::Object paramsJson;
   paramsJson["textDocument"] = docJson;
   paramsJson["position"] = positionJson;
   paramsJson["context"] = contextJson;

   // Create a continuation that closes the document and discards the response
   auto warmupContinuation = [warmupUri](const Error& error, json::JsonRpcResponse* pResponse)
   {
      // Close the warmup document
      docClosed(warmupUri);

      if (error)
         DLOG("Warmup request failed: {}", error.getMessage());
      else
         DLOG("Warmup request completed.");
   };

   std::string requestId = core::system::generateUuid();
   sendRequest("textDocument/inlineCompletion", requestId, paramsJson, AssistantContinuation(warmupContinuation));
}

namespace agent {

void onStarted(ProcessOperations& operations, uint64_t generation)
{
   // A late start notification from a superseded agent process must not
   // stomp the replacement's PID or runtime status — the superseded
   // generation's onExit deliberately leaves both alone.
   if (generation != s_agentGeneration)
   {
      DLOG("Ignoring start callback from stale agent generation");
      return;
   }

   // Record the PID of the agent.
   DLOG("Agent has started [PID = {}, type = {}]",
        operations.getPid(),
        s_runningAgentType);
   s_agentPid = operations.getPid();
   setAgentRuntimeStatus(AgentRuntimeStatus::Starting);
}

bool onContinue(ProcessOperations& operations, uint64_t generation)
{
   if (s_isSessionShuttingDown)
      return false;

   // A superseded agent process must not drain the replacement's pending
   // requests (or flip s_agentInitialized on its behalf). Returning false
   // also has the supervisor terminate the leftover process.
   if (generation != s_agentGeneration)
   {
      DLOG("Terminating superseded agent generation from continue callback");
      return false;
   }

   auto debugCallback = [](const std::string& htmlRequest)
   {
      if (assistantLogLevel() >= 2)
      {
         std::cerr << std::endl;
         std::cerr << "REQUEST" << std::endl;
         std::cerr << "----------------" << std::endl;
         std::cerr << htmlRequest << std::endl;
         std::cerr << "----------------" << std::endl;
         std::cerr << std::endl << std::endl;
      }
   };
   
   if (s_agentInitialized)
   {
      for (auto&& request : s_pendingRequests)
      {
         std::string htmlRequest = formatRequest(request);
         debugCallback(htmlRequest);
         operations.writeToStdin(htmlRequest, false);
         onRequestWritten(request, std::chrono::steady_clock::now());
      }
      s_pendingRequests.clear();
   }
   else
   {
      // use expel_if to only process requests related to initialization
      core::algorithm::expel_if(s_pendingRequests, [&](const AssistantRequest& request)
      {
         bool isInitMethod =
               request.method == "initialize" ||
               request.method == "initialized" ||
               request.method == "workspace/didChangeConfiguration";
         
         if (!isInitMethod)
            return false;
         
         if (request.method == "initialized")
            s_agentInitialized = true;
         
         std::string htmlRequest = formatRequest(request);
         debugCallback(htmlRequest);
         operations.writeToStdin(htmlRequest, false);
         onRequestWritten(request, std::chrono::steady_clock::now());
         return true;
      });
   }

   return true;
}

void onStdout(ProcessOperations& operations, const std::string& stdOut, uint64_t generation)
{
   if (s_isSessionShuttingDown)
      return;

   // A superseded agent process's late output must not feed the
   // replacement's response queue or mark it Running.
   if (generation != s_agentGeneration)
   {
      DLOG("Ignoring stdout from stale agent generation");
      return;
   }

   // Responses have the format
   //
   //    Content-Length: xyz
   //
   //    <body>
   //
   // with nothing separating the body from the next response. A read can end
   // anywhere in that, so the reader keeps a partial response until the rest
   // arrives.
   std::vector<std::string> errors;
   for (const std::string& bodyText : s_agentStdout.append(stdOut, &errors))
   {
      s_pendingResponses.push(bodyText);

      if (assistantLogLevel() >= 2)
      {
         std::cerr << std::endl;
         std::cerr << "RESPONSE" << std::endl;
         std::cerr << "------------------" << std::endl;
         std::cerr << bodyText << std::endl;
         std::cerr << "------------------" << std::endl;
         std::cerr << std::endl << std::endl;
      }
   }

   if (!errors.empty())
      ELOG("Internal error: {}.", agentStdoutErrorSummary(errors));

   if (!errors.empty() && assistantLogLevel() >= 2)
   {
      std::cerr << std::endl;
      std::cerr << "RESPONSE" << std::endl;
      std::cerr << "------------------" << std::endl;
      std::cerr << stdOut << std::endl;
      std::cerr << "------------------" << std::endl;
      std::cerr << std::endl << std::endl;
   }

   // Blank output does not show the agent is ready. It is still appended
   // above, since it can be part of a response.
   if (stdOut.find_first_not_of(" \t\r\n") == std::string::npos)
      return;

   // Note that the agent is now ready.
   setAgentRuntimeStatus(AgentRuntimeStatus::Running);
}

void onStderr(ProcessOperations& operations, const std::string& stdErr, uint64_t generation)
{
   if (s_isSessionShuttingDown)
      return;

   // A superseded agent process's dying gasps must not append to the
   // replacement's startup error or push its status to Stopping.
   if (generation != s_agentGeneration)
   {
      DLOG("Ignoring stderr from stale agent generation: {}",
           agentStderrTail(stdErr, kAgentStderrMaxBytes));
      return;
   }

   // A crashing Node.js agent prints the offending source line before the
   // stack trace, and for a bundled agent that "line" is the entire minified
   // bundle -- tens of kilobytes per chunk with the real error at the end.
   // Keep only the tail; the head (minified bundle text) is deliberately
   // discarded.
   LOG_ERROR_MESSAGE(agentStderrTail(stdErr, kAgentStderrMaxBytes));

   // If we get output from stderr while the agent is starting, that means
   // something went wrong and we're about to shut down.
   switch (s_agentRuntimeStatus)
   {

   case AgentRuntimeStatus::Starting:
   case AgentRuntimeStatus::Stopping:
   {
      // s_agentStartupError is user-facing (launch-failure message, agent
      // diagnostics); the accumulator bounds it the same way.
      s_agentStartupError.append(stdErr);
      setAgentRuntimeStatus(AgentRuntimeStatus::Stopping);
      break;
   }
 
   // Nothing to do in other states.
   default: {}
      
   }

}

void onError(ProcessOperations& operations, const Error& error, uint64_t generation)
{
   // A stream IO error does not mean the process exited — the default
   // terminate-the-child behavior applies only when no onError callback is
   // set (see ProcessCallbacks::onError). Treating this as an exit —
   // clearing tracking state — would leave a live agent running untracked.
   // Record the error and terminate: on POSIX operations.terminate()
   // signals the detached process group (we set detachSession), unlike
   // terminateProcess; on Windows it can only terminate the tracked
   // process. onExit then clears state.
   ELOG("Agent process error: {}", error.getMessage());

   // A superseded process's stream error is not the replacement's startup
   // error — but terminating the errored process is right either way.
   if (generation == s_agentGeneration)
      s_agentStartupError.set(error.getMessage());

   Error terminateError = operations.terminate();
   if (terminateError)
      LOG_ERROR(terminateError);
}

void onExit(int status, uint64_t generation)
{
   // A late reap from a superseded agent process (e.g. a replacement start
   // after a startup timeout) must not mark the current agent stopped or
   // clear its tracking.
   if (generation != s_agentGeneration)
   {
      DLOG("Ignoring exit callback from stale agent generation");
      return;
   }

   if (status != 0 && !s_isSessionShuttingDown)
      WLOG("Agent process exited with status {}.", status);
   else
      DLOG("Agent process exited with status {}.", status);

   s_agentPid = -1;
   s_runningAgentType.clear();
   setAgentRuntimeStatus(AgentRuntimeStatus::Stopped);
}

} // end namespace agent


void stopAgent()
{
   if (s_agentPid == -1)
   {
      setAgentRuntimeStatus(AgentRuntimeStatus::Stopped);
      return;
   }

   // Send session destroy notification before stopping the agent
   sendSessionDidDestroy();

   Error error = core::system::terminateProcess(s_agentPid);
   if (error)
      LOG_ERROR(error);
}

bool stopAgentSync(int maxIterations = 100)
{
   if (s_agentPid == -1)
      return true;

   stopAgent();
   return waitFor([]() { return s_agentPid == -1; }, maxIterations);
}

// Forward declarations; defined after docOpened() and didClose()
void syncOpenDocuments();
void resendFocus();

void resetForNewAgent()
{
   // Every agent process, including a restart of the same assistant, must
   // answer 'initialize' before it is sent other requests.
   s_agentInitialized = false;
   s_agentInitializeAnswered = false;

   // Requests still queued or awaiting a reply were meant for the previous
   // process, which can't answer them. Cancel them so callers aren't left
   // waiting, then drop anything still queued, including what they queue.
   std::map<std::string, AssistantContinuation> continuations;
   continuations.swap(s_pendingContinuations);
   for (auto&& entry : continuations)
      entry.second.cancel();

   s_pendingRequests.clear();

   // A partial response from the previous process can never be completed.
   s_agentStdout.clear();
}

Error startAgent(const std::string& assistantType = "")
{
   if (s_agentRuntimeStatus != AgentRuntimeStatus::Unknown &&
       s_agentRuntimeStatus != AgentRuntimeStatus::Stopped)
   {
      return Success();
   }

   setAgentRuntimeStatus(AgentRuntimeStatus::Preparing);

   // The guard above only advances from 'Unknown' or 'Stopped', so any early
   // error return that leaves the status at 'Preparing' would wedge every
   // later start attempt for the rest of the session (issue #18277). Reset to
   // 'Stopped' on any exit that leaves the status stuck at 'Preparing'; exits
   // that set a status deliberately are left untouched (the success path
   // reaches 'Starting'/'Running', the runProgram and startup-timeout failures
   // set 'Unknown').
   BOOST_SCOPE_EXIT(void)
   {
      if (s_agentRuntimeStatus == AgentRuntimeStatus::Preparing)
         setAgentRuntimeStatus(AgentRuntimeStatus::Stopped);
   }
   BOOST_SCOPE_EXIT_END

   Error error;

   // Determine effective assistant type
   std::string assistant = getConfiguredAssistantType(assistantType);

   // Create environment for agent process
   core::system::Options environment;
   core::system::environment(&environment);

   // Set NODE_EXTRA_CA_CERTS if a custom certificates file is provided.
   std::string certificatesFile = session::options().copilotSslCertificatesFile();
   if (!certificatesFile.empty())
      environment.push_back(std::make_pair("NODE_EXTRA_CA_CERTS", certificatesFile));

   // Route fetch() through HTTP_PROXY / HTTPS_PROXY (e.g. from ~/.Renviron).
   node_tools::applyEnvProxyOption(&environment);

#ifdef _WIN32
   // On Windows, R sets HOME to the user's Documents directory rather than
   // %USERPROFILE%. Correct it so child processes (e.g. git) find their
   // expected config files.
   core::system::setHomeToUserProfile(&environment);
#endif

   // Find node.js
   FilePath nodePath;
   error = node_tools::findNode(&nodePath, "rstudio.copilot.nodeBinaryPath");
   if (error)
   {
      ELOG("Failed to find node.js: {}", error.getMessage());
      return error;
   }

   if (!nodePath.exists())
   {
      ELOG("node.js path '{}' does not exist.", nodePath.getAbsolutePath());
      return fileNotFoundError("node", ERROR_LOCATION);
   }

   DLOG("Using node.js at '{}'.", nodePath.getAbsolutePath());

   node_tools::applySystemCaOption(&environment, nodePath);

   uint64_t agentGeneration = ++s_agentGeneration;
   resetForNewAgent();

   // Resolve the agent executable once and reuse it in the launch branches
   // below. The RSTUDIO_AGENT_PATH override is pinned here too: the direct
   // launch branch reuses the pinned path rather than re-reading the
   // environment, so an override that disappears cannot silently fall back
   // to a different source mid-start.
   FilePath resolvedAgentPath = agentPathOverrideFor(assistant);
   if (resolvedAgentPath.isEmpty())
   {
      if (assistant == kAssistantPosit)
         resolvedAgentPath = paiLanguageServerPath();
      else if (assistant == kAssistantCopilot)
         resolvedAgentPath = copilotLanguageServerPath();
   }

   // Set up process callbacks
   core::system::ProcessCallbacks callbacks;
   callbacks.onStarted = [agentGeneration](ProcessOperations& operations)
   {
      agent::onStarted(operations, agentGeneration);
   };
   callbacks.onContinue = [agentGeneration](ProcessOperations& operations)
   {
      return agent::onContinue(operations, agentGeneration);
   };
   callbacks.onStdout = [agentGeneration](ProcessOperations& operations, const std::string& stdOut)
   {
      agent::onStdout(operations, stdOut, agentGeneration);
   };
   callbacks.onStderr = [agentGeneration](ProcessOperations& operations, const std::string& stdErr)
   {
      agent::onStderr(operations, stdErr, agentGeneration);
   };
   callbacks.onError = [agentGeneration](ProcessOperations& operations, const Error& error)
   {
      agent::onError(operations, error, agentGeneration);
   };
   callbacks.onExit = [agentGeneration](int status)
   {
      agent::onExit(status, agentGeneration);
   };

   // Set up process options
   core::system::ProcessOptions options;
   options.allowParentSuspend = true;
   options.exitWithParent = true;
   options.callbacksRequireMainThread = true; // TODO: It'd be nice to drop this requirement!
   options.reportHasSubprocs = false;
   
#ifndef _WIN32
   options.detachSession = true;
#else
   options.detachProcess = true;
#endif

   // Record which assistant type we're starting (before launching so onStarted can use it)
   s_runningAgentType = assistant;

   // Launch the assistant, using a helper script if one is configured.
   FilePath copilotHelper = session::options().copilotHelper();
   FilePath positAssistantHelper = session::options().positAssistantHelper();

   if (assistant == kAssistantCopilot && !copilotHelper.isEmpty())
   {
      // Run Copilot via helper script
      if (!copilotHelper.exists())
      {
         return fileNotFoundError(copilotHelper, ERROR_LOCATION);
      }

      // setenv (not push_back) so an inherited RSTUDIO_AGENT_PATH override
      // is replaced rather than duplicated — with duplicates the helper
      // could observe either value and launch an unintended agent
      core::system::setenv(&environment, "RSTUDIO_NODE_PATH", nodePath.getAbsolutePath());
      core::system::setenv(&environment, "RSTUDIO_AGENT_PATH", resolvedAgentPath.getAbsolutePath());
      core::system::setenv(&environment, "RSTUDIO_COPILOT_PATH", resolvedAgentPath.getAbsolutePath());
      options.environment = environment;

      error = module_context::processSupervisor().runProgram(
               copilotHelper.getAbsolutePath(),
               {},
               options,
               callbacks);
   }
   else if (assistant == kAssistantPosit && !positAssistantHelper.isEmpty())
   {
      // Run Posit AI via helper script
      if (!positAssistantHelper.exists())
      {
         return fileNotFoundError(positAssistantHelper, ERROR_LOCATION);
      }

      // setenv (not push_back) so an inherited RSTUDIO_AGENT_PATH override
      // is replaced rather than duplicated (see the Copilot branch above)
      core::system::setenv(&environment, "RSTUDIO_NODE_PATH", nodePath.getAbsolutePath());
      core::system::setenv(&environment, "RSTUDIO_AGENT_PATH", resolvedAgentPath.getAbsolutePath());
      core::system::setenv(&environment, "RSTUDIO_PAI_PATH", resolvedAgentPath.getAbsolutePath());
      options.environment = environment;

      error = module_context::processSupervisor().runProgram(
               positAssistantHelper.getAbsolutePath(),
               {},
               options,
               callbacks);
   }
   else
   {
      // Run assistant directly (no helper script)
      const FilePath& assistantPath = resolvedAgentPath;
      if (!assistantPath.exists())
      {
         return fileNotFoundError(assistantPath, ERROR_LOCATION);
      }

      options.workingDir = assistantPath.getParent();
      options.environment = environment;

      std::vector<std::string> args;
      args.push_back(assistantPath.getAbsolutePath());
      args.push_back("--stdio");
      error = module_context::processSupervisor().runProgram(
               nodePath.getAbsolutePath(),
               args,
               options,
               callbacks);
   }
   
   if (error)
   {
      ELOG("Failed to launch {} agent: {}", assistant, error.getMessage());
      setAgentRuntimeStatus(AgentRuntimeStatus::Unknown);
      return error;
   }
   

   // Wait for the process to start.
   //
   // We include this because all requests will fail if we haven't yet called
   // initialized, so maybe the right approach is to have some sort of 'ensureInitialized'
   // method?
   s_agentStartupError.clear();
   waitFor([]() { return s_agentPid != -1; });
   if (s_agentPid == -1)
   {
      ELOG("Agent startup timed out [node='{}', stderr='{}'].",
           nodePath.getAbsolutePath(), s_agentStartupError.text());
      setAgentRuntimeStatus(AgentRuntimeStatus::Unknown);
      s_runningAgentType.clear();  // Clear since agent failed to start
      return Error(boost::system::errc::no_such_process, ERROR_LOCATION);
   }

   // Send an initialize request to the agent.
   json::Object clientInfoJson;
   clientInfoJson["name"] = "RStudio";
   clientInfoJson["version"] = RSTUDIO_VERSION;
   
   json::Object initializationOptionsJson;
   initializationOptionsJson["editorInfo"] = clientInfoJson;
   initializationOptionsJson["editorPluginInfo"] = clientInfoJson;
   
   json::Object paramsJson;
   paramsJson["processId"] = ::getpid();
   paramsJson["locale"] = prefs::userPrefs().uiLanguage();
   paramsJson["initializationOptions"] = initializationOptionsJson;

   std::string workspaceFolderURI = lsp::uriFromDocumentPath(projects::projectContext().directory());

   json::Object workspaceJson;
   workspaceJson["workspaceFolders"] = !workspaceFolderURI.empty();

   json::Object capabilitiesJson;
   capabilitiesJson["workspace"] = workspaceJson;
   paramsJson["capabilities"] = capabilitiesJson;

   if (!workspaceFolderURI.empty())
   {
      json::Object workspaceFolderJson;
      workspaceFolderJson["uri"] = workspaceFolderURI;
      json::Array workspaceFoldersJsonArray;
      workspaceFoldersJsonArray.push_back(workspaceFolderJson);
      paramsJson["workspaceFolders"] = workspaceFoldersJsonArray;
   }
   
   // set up continuation after we've finished initializing
   auto initializedCallback = [=](const Error& error, json::JsonRpcResponse* pResponse)
   {
      if (error)
      {
         setAgentRuntimeStatus(AgentRuntimeStatus::Unknown);
         LOG_ERROR(error);
         return;
      }

      // If this continuation was cancelled (e.g. the user switched assistants
      // before 'initialize' completed), bail out now. Otherwise, the messages
      // below would be delivered to the newly-running agent, double-initializing
      // it with the old assistant's configuration.
      if (pResponse != nullptr && pResponse->result().isObject())
      {
         json::Value cancelledJson = pResponse->result().getObject()["cancelled"];
         if (cancelledJson.isBool() && cancelledJson.getBool())
         {
            DLOG("Ignoring cancelled 'initialize' response for '{}' agent.", assistant);
            return;
         }
      }

      s_agentInitializeAnswered = true;

      // newer versions of Assistant require an 'initialized' notification, which is
      // then used as a signal that they should start the agent process
      sendNotification("initialized", json::Object());

      // Send assistant-specific configuration. Use the 'assistant' captured
      // from the enclosing scope so configuration is applied for the agent
      // this initialize was issued against, even if a fast switch changes
      // the running agent before this continuation fires.
      if (assistant == kAssistantCopilot)
         setCopilotConfiguration();
      else if (assistant == kAssistantPosit)
         setPositAiConfiguration();

      // Sync currently open documents, and which of them has focus, with the agent
      syncOpenDocuments();
      resendFocus();

      // For Posit AI, set up session notifications and warmup
      if (assistant == kAssistantPosit)
      {
         // Generate session ID and send session creation notification
         s_sessionId = core::system::generateUuid();
         sendSessionDidCreate();

         // Sync current environment state
         syncEnvironmentVariables();

         // Send warmup request to reduce latency on first real request
         sendWarmupRequest();
      }
   };
   
   std::string requestId = core::system::generateUuid();
   sendRequest("initialize", requestId, paramsJson, AssistantContinuation(initializedCallback));

   // Okay, we're ready to go.
   return Success();
}

// Check whether the agent is already running, without attempting to launch
// it. Passive paths (document lifecycle notifications and the like) use this
// rather than ensureAgentRunning() so they never stall the session waiting
// on an agent launch; the agent is started from synchronize() when enabled,
// and from the user-facing paths that call ensureAgentRunning().
bool checkAgentRunning()
{
   return !s_isSessionShuttingDown && s_agentPid != -1;
}

bool ensureAgentRunning(const std::string& assistantType = "",
                        Error* pAgentLaunchError = nullptr)
{
   // Bail if we're shutting down
   if (s_isSessionShuttingDown)
      return false;

   // Check if we need to switch assistant types
   if (s_agentPid != -1)
   {
      // If a specific assistant type is requested and it differs from
      // the currently running agent, stop the current agent first
      bool switchingAgents =
         !assistantType.empty() &&
         !s_runningAgentType.empty() &&
         assistantType != s_runningAgentType;
      
      if (switchingAgents)
      {
         DLOG("Switching assistant type from '{}' to '{}'",
              s_runningAgentType, assistantType);

         // Stop the current agent synchronously
         if (!stopAgentSync())
         {
            ELOG("Failed to stop current agent for assistant type switch");
            return false;
         }
      }
      else
      {
         // Same type or no specific type requested - agent is already running
         return true;
      }
   }

   // OnceGuard used to ensure we only log a not-running reason once.
   static OnceGuard once;

   // Check if assistant is enabled
   // When assistantType is explicitly provided (e.g., from preferences dialog),
   // check directly rather than relying on cached state
   if (assistantType.empty())
   {
      // Use cached state for normal operation
      if (!s_assistantEnabled)
      {
         if (once)
         {
            std::string reason = agentNotRunningReason();
            DLOG("Assistant is not enabled; not starting agent. Reason: {}", reason);
         }
         return false;
      }
   }
   else
   {
      // Check directly for explicit assistant type
      if (!isAssistantEnabled(assistantType))
      {
         return false;
      }
   }

   // bail if we're not on the main thread; we make use of R when attempting
   // to start R so we cannot safely start on a child thread
   if (!thread::isMainThread())
      return false;

   // If a recent launch attempt failed, don't automatically retry right away:
   // each attempt can block the session for the full launch timeout, and
   // automatic triggers (e.g. completion requests) can arrive many times a
   // minute. Explicit requests (those naming an assistant type, e.g. from the
   // preferences dialog) always retry. Note that pAgentLaunchError is left
   // unset on this path; callers that request the launch error pass an
   // explicit assistantType and so never take this early return.
   if (assistantType.empty() && !s_agentLastLaunchFailure.is_not_a_date_time())
   {
      auto elapsed = boost::posix_time::second_clock::universal_time() - s_agentLastLaunchFailure;
      if (elapsed < boost::posix_time::seconds(kAgentLaunchRetrySeconds))
         return false;
   }

   // preflight checks passed; try to start the agent
   Error error = startAgent(assistantType);
   if (error)
      LOG_ERROR(error);

   s_agentLastLaunchFailure = error
      ? boost::posix_time::second_clock::universal_time()
      : boost::posix_time::ptime(boost::posix_time::not_a_date_time);

   if (pAgentLaunchError)
      *pAgentLaunchError = error;

   once.reset();
   return error == Success();
}

void docOpened(const std::string& uri,
               int64_t version,
               const std::string& languageId,
               const std::string& contents)
{
   lsp::DidOpenTextDocumentParams params = {
      .textDocument = {
         .uri        = uri,
         .languageId = languageId,
         .version    = version,
         .text       = contents
      }
   };

   sendNotification("textDocument/didOpen", lsp::toJson(params));
}

void docClosed(const std::string& uri)
{
   lsp::DidCloseTextDocumentParams params = {
      .textDocument = {
         .uri = uri,
      }
   };

   sendNotification("textDocument/didClose", lsp::toJson(params));
}

// Send a textDocument/didChange notification with diff
void didChangeIncremental(const std::string& uri,
                          int version,
                          const lsp::Range& range,
                          const std::string& text)
{
   lsp::TextDocumentContentChangeEvent event = {
      .range = range,
      .text = text,
   };

   lsp::DidChangeTextDocumentParams params = {
      .textDocument = {
         .uri = uri,
         .version = version,
      },
      .contentChanges = {
         {
            .range = range,
            .text = text,
         }
      }
   };

   sendNotification("textDocument/didChange", lsp::toJson(params));
}

void syncOpenDocuments()
{
   std::vector<boost::shared_ptr<source_database::SourceDocument>> docs;
   Error error = source_database::list(&docs);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   for (auto&& pDoc : docs)
   {
      if (!isIndexableDocument(pDoc))
         continue;

      std::string uri = lsp::uriFromDocument(pDoc);
      int64_t version = lsp::documentVersionFromUri(uri);

      // Derive languageId from document
      std::string languageId;
      if (pDoc->isUntitled())
      {
         languageId = pDoc->languageId();
      }
      else
      {
         // Files known by name, such as Dockerfile, then the extension. R
         // documents only by extension, so a Quarto document is sent as such.
         FilePath docPath(pDoc->path());
         bool isR = pDoc->isRFile() || pDoc->isRMarkdownDocument();
         if (!isR)
            languageId = lsp::languageIdFromFilename(docPath);
         if (languageId.empty())
            languageId = lsp::languageIdFromExtension(docPath.getExtensionLowerCase());
      }

      if (languageId.empty())
         continue;

      docOpened(uri, version, languageId, pDoc->contents());
   }
}

namespace file_monitor {

namespace {

void indexFile(const core::FileInfo& info)
{
   // Don't index overly-large files
   if (info.size() >= kMaxIndexingFileSize)
      return;
   
   // Verify this file has an indexable type
   FilePath documentPath = module_context::resolveAliasedPath(info.absolutePath());
   if (!isIndexableFile(documentPath))
      return;
   
   std::string ext = documentPath.getExtensionLowerCase();
   std::string languageId = lsp::languageIdFromExtension(ext);
   if (languageId.empty())
      return;
      
   std::string contents;
   Error error = core::readStringFromFile(documentPath, &contents);
   if (error)
      return;
   
   DLOG("Indexing document: {}", info.absolutePath());
   
   std::string uri = lsp::uriFromDocumentPath(documentPath);
   auto version = lsp::documentVersionFromUri(uri);
   docOpened(
      uri,
      version,
      languageId,
      contents);
}

} // end anonymous namespace

} // end namespace file_monitor

void didOpen(lsp::DidOpenTextDocumentParams params)
{
   if (!checkAgentRunning())
      return;

   // Skip if agent isn't fully initialized yet; syncOpenDocuments()
   // will handle syncing all open documents after initialization
   if (!s_agentInitialized)
      return;

   boost::shared_ptr<source_database::SourceDocument> pDoc(new source_database::SourceDocument);
   Error error = lsp::sourceDocumentFromUri(params.textDocument.uri, pDoc);
   if (error)
      return;

   if (!isIndexableDocument(pDoc))
      return;

   docOpened(
      params.textDocument.uri,
      params.textDocument.version,
      params.textDocument.languageId,
      params.textDocument.text);
}

// Whether a document's file URI names a path that might hold secrets.
bool isSensitiveUri(const std::string& uri)
{
   const std::string filePrefix = "file://";
   if (!boost::algorithm::starts_with(uri, filePrefix))
      return false;

   // Aliased to the home directory, as the document paths checked by
   // isIndexableDocument() are, so a hidden folder above it doesn't count here
   // either.
   FilePath path(uri.substr(filePrefix.size()));
   return isSensitivePath(FilePath(module_context::createAliasedPath(path)));
}

void forwardDocChange(const lsp::DidChangeTextDocumentParams& params)
{
   // A Save As reports its change under the new path before the source
   // database has the document there, so the document loaded below can still
   // have the old path. Check the new one, which may be hidden.
   if (isSensitiveUri(params.textDocument.uri))
      return;

   boost::shared_ptr<source_database::SourceDocument> pDoc(new source_database::SourceDocument);
   Error error = lsp::sourceDocumentFromUri(params.textDocument.uri, pDoc);
   if (error)
      return;

   if (!isIndexableDocument(pDoc))
      return;

   for (auto&& contentChange : params.contentChanges)
   {
      didChangeIncremental(
         params.textDocument.uri,
         params.textDocument.version,
         contentChange.range,
         contentChange.text);
   }
}

void didChange(lsp::DidChangeTextDocumentParams params)
{
   if (!checkAgentRunning())
      return;

   // Skip if agent isn't fully initialized yet; syncOpenDocuments()
   // will send the current document state after initialization
   if (!s_agentInitialized)
      return;

   forwardDocChange(params);
}

void didClose(lsp::DidCloseTextDocumentParams params)
{
   if (!checkAgentRunning())
      return;

   // Skip if agent isn't fully initialized yet; the agent won't have
   // received a didOpen for this document anyway
   if (!s_agentInitialized)
      return;

   boost::shared_ptr<source_database::SourceDocument> pDoc(new source_database::SourceDocument);
   Error error = lsp::sourceDocumentFromUri(params.textDocument.uri, pDoc);
   if (error)
      return;

   if (!isIndexableDocument(pDoc))
      return;

   docClosed(params.textDocument.uri);
}

void sendFocus(const std::string& uri,
               const boost::shared_ptr<source_database::SourceDocument>& pDoc)
{
   // If document is NOT indexable we tell the agent that no file has focus via an empty request.
   // This is to prevent the agent from attempting to read the contents of the file.
   // (pDoc arrives without contents loaded, so skip the contents-based check.)
   json::Object paramsJson;
   if (isIndexableDocument(pDoc, false))
   {
      lsp::DidFocusTextDocumentParams params = {
         .textDocument = {
            .uri = uri,
         }
      };
      paramsJson = lsp::toJson(params);
   }

   sendNotification("textDocument/didFocus", paramsJson);
}

void resendFocus()
{
   if (!s_focusedDocumentId)
      return;

   // Look the document up again: it may have been saved under a new name,
   // reopened, or closed since it was focused.
   auto pDoc = boost::make_shared<source_database::SourceDocument>();
   Error error = source_database::get(*s_focusedDocumentId, false, pDoc);
   if (error)
   {
      if (isFileNotFoundError(error))
         s_focusedDocumentId = boost::none;
      else
         LOG_ERROR(error);
      return;
   }

   sendFocus(lsp::uriFromDocument(pDoc), pDoc);
}

void didFocus(lsp::DidFocusTextDocumentParams params,
              boost::shared_ptr<source_database::SourceDocument> pDoc)
{
   s_focusedDocumentId = pDoc->id();

   if (!checkAgentRunning())
      return;

   // Note: unlike the handlers above, we intentionally don't skip when the
   // agent hasn't finished initializing: this is held until 'initialized' is
   // written. A focus change after the initialize callback re-sent the focus
   // would otherwise be lost.
   sendFocus(params.textDocument.uri, pDoc);
}

void onBackgroundProcessing(bool isIdle, std::chrono::steady_clock::time_point now)
{
   s_servicedClock.tick(now);

   // process any pending requests
   while (!s_pendingResponses.empty())
   {
      // Try to parse this as JSON, and see if we received the response we expect.
      // The agent might be chatty inbetween a request and a response, so we can
      // drop any output not specifically for us.
      std::string response = s_pendingResponses.front();
      s_pendingResponses.pop();

      json::Object responseJson;
      Error error = responseJson.parse(response);
      if (error)
         continue;

      // Handle various notifications
      json::Value methodJson = responseJson["method"];
      std::string method;
      if (methodJson.isString())
      {
         method = methodJson.getString();
         if (method == "LogMessage" || method == "window/logMessage")
         {
            json::Value paramsJson = responseJson["params"];
            if (paramsJson.isObject())
            {
               json::Object params = paramsJson.getObject();
               json::Value messageJson = params["message"];
               if (messageJson.isString())
               {
                  DLOG("logMessage: {}", messageJson.getString());
               }
            }
            continue;
         }
         else if (method == "window/showMessageRequest")
         {
            std::string message = "undetermined";
            std::string type = "Error"; // assume the worst

            json::Value paramsJson = responseJson["params"];
            if (paramsJson.isObject())
            {
               json::Object params = paramsJson.getObject();
               json::Value messageJson = params["message"];
               json::Value typeJson = params["type"];

               if (messageJson.isString())
               {
                  message = messageJson.getString();
               }
               if (typeJson.isInt())
               {
                  int typeInt = typeJson.getInt();
                  if (typeInt == 1)
                     type = "Error";
                  else if (typeInt == 2)
                     type = "Warning";
                  else if (typeInt == 3)
                     type = "Info";
                  else if (typeInt == 4)
                     type = "Log";
                  else if (typeInt == 5)
                     type = "Debug";
               }
            }

            if (boost::iequals(type, "Error") ||
                boost::iequals(type, "Warning") ||
                boost::iequals(type, "Info"))
            {
               // This handler is shared by the Copilot and Posit completions
               // agents (see s_runningAgentType), but always titles the dialog
               // "Copilot" and gates on the Copilot-specific pref. If the Posit
               // agent emits window/showMessageRequest, its messages surface
               // here mislabeled -- revisit with a per-agent title/pref then.
               if (prefs::userPrefs().copilotShowMessages())
                  module_context::showErrorMessage("Copilot", message);
               else
                  ELOG("showMessageRequest ({}): '{}'", type, message);
            }
            else // Log, Debug, or unknown
            {
               DLOG("showMessageRequest ({}): '{}'", type, message);
            }
            continue;
         }
         else if (method == "didChangeStatus")
         {
            json::Value paramsJson = responseJson["params"];
            if (paramsJson.isObject())
            {
               std::string message;
               std::string kind;

               json::Object params = paramsJson.getObject();
               json::Value messageJson = params["message"];
               if (messageJson.isString())
                  message = messageJson.getString();

               json::Value kindJson = params["kind"];
               if (kindJson.isString())
                  kind = kindJson.getString();

                // Log at debug level to avoid spamming the logs with things such as
                // "You are not signed into GitHub."
                // https://github.com/rstudio/rstudio/issues/15910
                DLOG("didChangeStatus: '{}: {}'", kind, message);
            }
            continue;
         }
      }

      // Check the response id. This will be missing for notifications; we may receive
      // a flurry of progress notifications when requesting completions from Assistant.
      // We might want to handle these somehow. Perhaps hook them up to some status widget?
      json::Value requestIdJson = responseJson["id"];
      if (!requestIdJson.isString())
      {
         if (method.empty())
         {
            DLOG("Ignoring response with missing id.");
            continue;
         }
         else
         {
            DLOG("Ignoring notification, method='{}'.", method);
         }
         continue;
      }

      // Check for a continuation handler, and invoke it if available.
      std::string requestId = requestIdJson.getString();
      if (s_pendingContinuations.count(requestId))
      {
         DLOG("Invoking continuation with id '{}'.", requestId);
         s_pendingContinuations[requestId].invoke(responseJson);
         s_pendingContinuations.erase(requestId);
      }
      else
      {
         WLOG("Received response with id '{}', but no continuation is registered for that response.", requestId);
      }
   }
   
   // extract requests that appear to have been dropped; this runs after the
   // queue above so that a reply which arrived while R was busy is delivered
   // rather than cancelled
   if (isIdle)
   {
      for (auto it = s_pendingContinuations.begin(); it != s_pendingContinuations.end(); )
      {
         if (it->second.isExpired(s_servicedClock.elapsed()))
         {
            DLOG("Cancelling old continuation with id '{}'.", it->first);
            it->second.cancel();
            it = s_pendingContinuations.erase(it);
         }
         else
         {
            ++it;
         }
      }
   }

   // index files in the queue
   if (isIdle && !s_indexQueue.empty())
   {
      auto start = boost::chrono::steady_clock::now();
      while (true)
      {
         // run on batch of files
         auto n = std::min(s_indexQueue.size(), std::size_t(s_indexBatchSize));
         for (std::size_t i = 0; i < n; i++)
            file_monitor::indexFile(s_indexQueue[i]);

         // remove those files
         s_indexQueue.erase(s_indexQueue.begin(), s_indexQueue.begin() + n);
         if (s_indexQueue.empty())
            break;
         
         // check for finished
         auto end = boost::chrono::steady_clock::now();
         auto elapsed = boost::chrono::duration_cast<boost::chrono::milliseconds>(end - start);
         if (elapsed.count() >= 100)
            break;
      }
   }
   
}

void synchronize()
{
   // Bail if we're shutting down.
   if (s_isSessionShuttingDown)
      return;

   // Update cached enabled state.
   refreshPositNesMissing();
   s_assistantEnabled = isAssistantEnabled();

   // Start or stop the agent as appropriate.
   if (s_assistantEnabled)
   {
      // Log a start failure the way ensureAgentRunning() does; otherwise a
      // synchronize triggered by a preference or project-option change would
      // drop the error silently (several startAgent failure paths report
      // nothing on their own and rely on the caller to log).
      Error error = startAgent();
      if (error)
         LOG_ERROR(error);
   }
   else
   {
      DLOG("Assistant is not enabled: {}", agentNotRunningReason());
      stopAgent();
   }
}

void onPreferencesSaved()
{
   synchronize();
}

void onProjectOptionsUpdated()
{
   // Update internal cache of project options
   Error error = projects::projectContext().readAssistantOptions(&s_assistantProjectOptions);
   if (error)
      LOG_ERROR(error);
   
   // Synchronize other flags
   synchronize();
}

void onUserPrefsChanged(const std::string& layer,
                        const std::string& name)
{
   if (name == kAssistant || name == kCopilotEnabled)
   {
      synchronize();
   }
}

void onShutdown(bool)
{
   // Note that we're about to shut down.
   s_isSessionShuttingDown = true;

   // Shut down the agent with a reap wait tightened from the default 10s to
   // 2s: session exit should stay fast even when the agent ignores SIGTERM,
   // and the SIGKILL below is the backstop (#18394). A healthy agent exits
   // well within this; the patient default remains for the non-exit callers
   // (provider changes, updates). Snapshot the pid before deciding to
   // escalate: the reap can land on stopAgentSync's final poll, after its
   // last callback check -- and negating the -1 sentinel would aim the
   // SIGKILL at pid 1.
   bool stopped = stopAgentSync(20);

   PidType agentPid = s_agentPid;
   if (!stopped && agentPid > 1)
   {
#ifndef _WIN32
      // The agent survived SIGTERM plus the reap wait. It must not outlive
      // the session: it runs detached (its own session and process group),
      // and the only parent-death guard it has is exitWithParent --
      // PR_SET_PDEATHSIG with SIGTERM, the same signal it just ignored, and
      // compiled out on macOS -- so without this escalation a surviving
      // agent would outlive the session forever (#18394). Escalate with
      // SIGKILL to its process group. ESRCH means the group is already gone;
      // anything else (e.g. EPERM, a live process we could not signal)
      // leaves an orphan behind, and this log is the only artifact of that.
      WLOG("Agent process {} did not exit at session shutdown; sending SIGKILL.", agentPid);
      if (::kill(-agentPid, SIGKILL) == -1 && errno != ESRCH)
         LOG_ERROR(systemError(errno, ERROR_LOCATION));
#else
      // On Windows, terminateProcess() is already TerminateProcess(), and the
      // session's kill-on-close job object kills stragglers.
      WLOG("Agent process {} did not exit at session shutdown.", agentPid);
#endif
   }
}

// Primarily intended for debugging / exploration.
SEXP rs_assistantSendRequest(SEXP methodSEXP, SEXP paramsSEXP)
{
   std::string method = r::sexp::asString(methodSEXP);
   
   json::Object paramsJson;
   if (r::sexp::length(paramsSEXP) != 0)
   {
      Error error = r::json::jsonValueFromObject(paramsSEXP, &paramsJson);
      if (error)
      {
         LOG_ERROR(error);
         return R_NilValue;
      }
   }
   
   std::string requestId = core::system::generateUuid();
   json::Object responseJson = sendSynchronousRequest(method, requestId, paramsJson);
   
   r::sexp::Protect protect;
   return r::sexp::create(responseJson, &protect);
}

SEXP rs_assistantSetLogLevel(SEXP logLevelSEXP)
{
   int logLevel = r::sexp::asInteger(logLevelSEXP);
   s_assistantLogLevel = logLevel;
   rstudio::session::logging::setStderrLogLevel("assistant", logLevel);
   return logLevelSEXP;
}

std::string assistantVersion()
{
   std::string requestId = core::system::generateUuid();
   json::Object responseJson = sendSynchronousRequest("getVersion", requestId, json::Object());
   
   std::string version;
   if (responseJson.hasMember("result"))
   {
      json::Object resultJson = responseJson["result"].getObject();
      if (resultJson.hasMember("version"))
      {
         json::Value versionJson = resultJson["version"];
         if (versionJson.isString())
         {
            version = versionJson.getString();
         }
      }
   }
   
   return version;
}

SEXP rs_assistantVersion()
{
   if (!isAssistantEnabled())
      return R_NilValue;
   
   std::string version = assistantVersion();
   r::sexp::Protect protect;
   return r::sexp::create(version, &protect);
}

SEXP rs_assistantStopAgent()
{
   // stop the agent
   bool stopped = stopAgentSync();
 
   // return status
   return Rf_ScalarLogical(stopped);
}

Error assistantVerifyInstalled(const json::JsonRpcRequest& request,
                               json::JsonRpcResponse* pResponse)
{
   // Read assistantType parameter
   std::string assistantType;
   Error error = core::json::readParams(request.params, &assistantType);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   pResponse->setResult(isAgentInstalled(assistantType));
   return Success();
}

Error assistantDiagnostics(const json::JsonRpcRequest& request,
                           const json::JsonRpcFunctionContinuation& continuation)
{
   // Read assistantType parameter
   std::string assistantType;
   Error error = core::json::readParams(request.params, &assistantType);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Make sure assistant is running
   if (!ensureAgentRunning(assistantType))
   {
      json::JsonRpcResponse response;
      continuation(Success(), &response);
      return Success();
   }

   std::string requestId = core::system::generateUuid();
   sendRequest("debug/diagnostics", requestId, json::Object(), AssistantContinuation(continuation));

   return Success();
}

Error assistantGenerateCompletions(const json::JsonRpcRequest& request,
                                   const json::JsonRpcFunctionContinuation& continuation)
{
   // Make sure assistant is running
   if (!ensureAgentRunning())
   {
      json::JsonRpcResponse response;
      continuation(Success(), &response);
      return Success();
   }

   // Read params
   std::string documentId;
   std::string documentPath;
   bool isUntitled;
   bool autoInvoked;
   int cursorRow, cursorColumn;

   Error error = core::json::readParams(
            request.params,
            &documentId,
            &documentPath,
            &isUntitled,
            &autoInvoked,
            &cursorRow,
            &cursorColumn);
   
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Resolve source document from id
   auto pDoc = boost::make_shared<source_database::SourceDocument>();

   error = source_database::get(documentId, pDoc);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }
   
   // Disallow completion request in hidden files, since this might trigger
   // the agent to attempt to read the contents of that file
   if (!isIndexableDocument(pDoc))
   {
      json::Object resultJson;
      resultJson["enabled"] = false;
      
      json::JsonRpcResponse response;
      response.setResult(resultJson);
      
      continuation(Success(), &response);
      return Success();
   }

   // Build completion request
   json::Object positionJson;
   positionJson["line"] = cursorRow;
   positionJson["character"] = cursorColumn;

   json::Object docJson;
   auto uri = lsp::uriFromDocument(pDoc);
   docJson["uri"] = uri;
   docJson["version"] = lsp::documentVersionFromUri(uri);

   json::Object contextJson;
   contextJson["triggerKind"] = autoInvoked ? 
         kAssistantCompletionTriggerAutomatic : kAssistantCompletionTriggerUserInvoked;

   json::Object paramsJson;
   paramsJson["textDocument"] = docJson;
   paramsJson["position"] = positionJson;
   paramsJson["context"] = contextJson;

   // Add variable descriptions for R-related files
   if (pDoc->isRFile() || pDoc->isRMarkdownDocument())
   {
      std::vector<std::string> variablesInScope = extractVariablesInScope(pDoc->contents(), pDoc->type());
      json::Array variablesContext = getVariablesContext(variablesInScope);
      if (!variablesContext.isEmpty())
         paramsJson["variables"] = variablesContext;
   }

   // Send the request
   std::string requestId = core::system::generateUuid();
   sendRequest("textDocument/inlineCompletion", requestId, paramsJson, AssistantContinuation(continuation));

   return Success();
}

Error assistantNextEditSuggestions(const json::JsonRpcRequest& request,
                                   const json::JsonRpcFunctionContinuation& continuation)
{
   // Make sure assistant is running
   if (!ensureAgentRunning())
   {
      json::JsonRpcResponse response;
      continuation(Success(), &response);
      return Success();
   }

   // Read params
   std::string documentId;
   std::string documentPath;
   bool isUntitled;
   int cursorRow, cursorColumn;

   Error error = core::json::readParams(
            request.params,
            &documentId,
            &documentPath,
            &isUntitled,
            &cursorRow,
            &cursorColumn);

   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Resolve source document from id
   auto pDoc = boost::make_shared<source_database::SourceDocument>();
   error = source_database::get(documentId, pDoc);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Disallow completion request in hidden files, since this might trigger
   // the agent to attempt to read the contents of that file
   if (!isIndexableDocument(pDoc))
   {
      json::Object resultJson;
      resultJson["enabled"] = false;

      json::JsonRpcResponse response;
      response.setResult(resultJson);

      continuation(Success(), &response);
      return Success();
   }

   // Build the request
   std::string uri = lsp::uriFromDocument(pDoc);
   int documentVersion = lsp::documentVersionFromUri(uri);

   json::Object positionJson;
   positionJson["line"] = cursorRow;
   positionJson["character"] = cursorColumn;

   json::Object docJson;
   docJson["uri"] = uri;
   docJson["version"] = documentVersion;

   json::Object contextJson;
   contextJson["triggerKind"] = kAssistantCompletionTriggerAutomatic;

   json::Object paramsJson;
   paramsJson["textDocument"] = docJson;
   paramsJson["position"] = positionJson;
   paramsJson["context"] = contextJson;

   // Add variable descriptions for R-related files
   if (pDoc->isRFile() || pDoc->isRMarkdownDocument())
   {
      std::vector<std::string> variablesInScope = extractVariablesInScope(pDoc->contents(), pDoc->type());
      json::Array variablesContext = getVariablesContext(variablesInScope);
      if (!variablesContext.isEmpty())
         paramsJson["variables"] = variablesContext;
   }

   // Create the continuation
   auto wrappedContinuation = [continuation](const Error& error, json::JsonRpcResponse* pResponse)
   {
      if (error)
      {
         DLOG("Next edit suggestions request failed: {}", error.getMessage());

         json::Object cancelledResult;
         cancelledResult["cancelled"] = true;

         json::JsonRpcResponse response;
         response.setResult(cancelledResult);

         continuation(Success(), &response);
         return;
      }

      if (pResponse && pResponse->result().isObject())
      {
         json::Object resultJson = pResponse->result().getObject();
         resultJson["cancelled"] = false;

         // Drop the edit history for now, since it can be quite large,
         // and we don't need / use it anywhere currently.
         if (resultJson.hasMember("editHistory"))
            resultJson["editHistory"] = json::Array();

         DLOG("Next edit suggestions request succeeded.");
         DLOG("{}", resultJson.writeFormatted());
         DLOG("\n");

         json::JsonRpcResponse response;
         response.setResult(resultJson);

         continuation(Success(), &response);
      }
      else
      {
         DLOG("Next edit suggestions request returned no result.");
         json::JsonRpcResponse response;
         continuation(Success(), &response);
      }
   };

   // Send the request
   std::string requestId = core::system::generateUuid();
   sendRequest("textDocument/copilotInlineEdit", requestId, paramsJson, AssistantContinuation(wrappedContinuation));

   return Success();
}


Error assistantSignIn(const json::JsonRpcRequest& request,
                      const json::JsonRpcFunctionContinuation& continuation)
{
   // Read assistantType parameter
   std::string assistantType;
   Error error = core::json::readParams(request.params, &assistantType);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Make sure assistant is running
   if (!ensureAgentRunning(assistantType))
   {
      json::JsonRpcResponse response;
      continuation(Success(), &response);
      return Success();
   }

   // Send sign in request
   std::string requestId = core::system::generateUuid();
   sendRequest("signInInitiate", requestId, json::Object(), AssistantContinuation(continuation));

   return Success();
}

Error assistantSignOut(const json::JsonRpcRequest& request,
                       const json::JsonRpcFunctionContinuation& continuation)
{
   // Read assistantType parameter
   std::string assistantType;
   Error error = core::json::readParams(request.params, &assistantType);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Make sure assistant is running
   if (!ensureAgentRunning(assistantType))
   {
      json::JsonRpcResponse response;
      continuation(Success(), &response);
      return Success();
   }

   // Send sign out request
   std::string requestId = core::system::generateUuid();
   sendRequest("signOut", requestId, json::Object(), AssistantContinuation(continuation));
   return Success();
}

Error assistantStatus(const json::JsonRpcRequest& request,
                      const json::JsonRpcFunctionContinuation& continuation)
{
   // Read assistantType parameter
   std::string assistantType;
   Error error = core::json::readParams(request.params, &assistantType);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // Make sure assistant is running
   Error launchError;
   if (!ensureAgentRunning(assistantType, &launchError))
   {
      json::JsonRpcResponse response;
      json::Object resultJson;
      
      if (launchError)
      {
         json::Object errorJson;
         launchError.writeJson(&errorJson);
         resultJson["reason"] = static_cast<int>(AgentNotRunningReason::LaunchError);
         resultJson["error"] = errorJson;
         resultJson["output"] = s_agentStartupError.text();
      }
      else
      {
         resultJson["reason"] = static_cast<int>(s_agentNotRunningReason);
      }
      
      response.setResult(resultJson);
      continuation(Success(), &response);
      return Success();
   }

   // Send status request
   std::string requestId = core::system::generateUuid();
   sendRequest("checkStatus", requestId, json::Object(), AssistantContinuation(continuation));
   return Success();
}

Error assistantDidShowCompletion(const json::JsonRpcRequest& request,
                                 json::JsonRpcResponse* pResponse)
{
   // nothing to do if the agent isn't running
   if (!checkAgentRunning())
      return Success();

   // Read params
   json::Object completionJson;
   Error error = core::json::readParams(request.params, &completionJson);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   json::Object paramsJson;
   paramsJson["item"] = completionJson;
   sendNotification("textDocument/didShowCompletion", paramsJson);
   return Success();
}

Error assistantDidAcceptCompletion(const json::JsonRpcRequest& request,
                                   json::JsonRpcResponse* pResponse)
{
   // nothing to do if the agent isn't running
   if (!checkAgentRunning())
      return Success();

   // Read params
   json::Object completionCommandJson;
   Error error = core::json::readParams(request.params, &completionCommandJson);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   sendNotification("workspace/executeCommand", completionCommandJson);
   return Success();
}

Error assistantDidAcceptPartialCompletion(const json::JsonRpcRequest& request,
                                          json::JsonRpcResponse* pResponse)
{
   // nothing to do if the agent isn't running
   if (!checkAgentRunning())
      return Success();

   // Read params
   json::Object partialCompletionJson;
   int acceptedLength;
   Error error = core::json::readParams(request.params, &partialCompletionJson, &acceptedLength);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   json::Object paramsJson;
   paramsJson["item"] = partialCompletionJson;
   paramsJson["acceptedLength"] = acceptedLength;
   sendNotification("textDocument/didPartiallyAcceptCompletion", paramsJson);
   return Success();
}

Error assistantRegisterOpenFiles(const json::JsonRpcRequest& request,
                                 json::JsonRpcResponse* pResponse)
{
   json::Array paths;
   Error error = json::readParam(request.params, 0, &paths);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   for (const json::Value& val : paths)
      s_indexQueue.push_back(FileInfo(FilePath(val.getString())));

   return Success();
}

Error assistantNotifyInstalled(const json::JsonRpcRequest& request,
                               json::JsonRpcResponse* pResponse)
{
   // Reset the cached state and re-synchronize.
   // This allows the agent to start if it was previously marked as not installed.
   DLOG("Assistant installation notification received; re-synchronizing.");

   // Stop a running agent in case we had one
   stopAgentSync();

   // Reset the runtime status to allow the agent to start fresh
   setAgentRuntimeStatus(AgentRuntimeStatus::Unknown);

   synchronize();
   return Success();
}

void onEnvironmentVariablesChanged(const module_context::EnvironmentVariablesChangedEvent& event)
{
   if (!supportsSessionNotifications())
      return;

   // Handle reset (environment cleared)
   if (event.reset)
   {
      sendSessionDidChangeVariables(json::Array(), true);
      return;
   }

   // Skip if no changes
   if (event.created.empty() && event.modified.empty() && event.deleted.empty())
      return;

   json::Array variables;

   // Get descriptions for created variables
   if (!event.created.empty())
   {
      r::sexp::Protect protect;
      SEXP resultSEXP = R_NilValue;
      SEXP namesSEXP = r::sexp::create(event.created, &protect);

      Error error = r::exec::RFunction(".rs.assistant.variableDescriptions")
            .addParam(R_GlobalEnv)              // envir
            .addParam(namesSEXP)                // names
            .addParam(R_NilValue)               // variablesInScope (ignored when names provided)
            .addParam(R_NilValue)               // maxVariables (ignored when names provided)
            .addParam(kAssistantMaxChildren)    // maxChildren
            .addParam("create")                 // action
            .call(&resultSEXP, &protect);

      if (!error)
      {
         json::Value variablesJson;
         error = r::json::jsonValueFromList(resultSEXP, &variablesJson);
         if (!error && variablesJson.isArray())
         {
            for (const auto& var : variablesJson.getArray())
               variables.push_back(var);
         }
      }
      if (error)
         LOG_ERROR(error);
   }

   // Get descriptions for modified variables
   if (!event.modified.empty())
   {
      r::sexp::Protect protect;
      SEXP resultSEXP = R_NilValue;
      SEXP namesSEXP = r::sexp::create(event.modified, &protect);

      Error error = r::exec::RFunction(".rs.assistant.variableDescriptions")
            .addParam(R_GlobalEnv)              // envir
            .addParam(namesSEXP)                // names
            .addParam(R_NilValue)               // variablesInScope (ignored when names provided)
            .addParam(R_NilValue)               // maxVariables (ignored when names provided)
            .addParam(kAssistantMaxChildren)    // maxChildren
            .addParam("modify")                 // action
            .call(&resultSEXP, &protect);

      if (!error)
      {
         json::Value variablesJson;
         error = r::json::jsonValueFromList(resultSEXP, &variablesJson);
         if (!error && variablesJson.isArray())
         {
            for (const auto& var : variablesJson.getArray())
               variables.push_back(var);
         }
      }
      if (error)
         LOG_ERROR(error);
   }

   // Add deleted variables (no R call needed, just names)
   for (const auto& name : event.deleted)
   {
      json::Object var;
      var["name"] = name;
      var["type"] = "";
      var["action"] = "delete";
      variables.push_back(var);
   }

   // Send the notification
   if (!variables.isEmpty())
      sendSessionDidChangeVariables(variables);
}

} // end anonymous namespace

int assistantRuntimeStatus()
{
   return static_cast<int>(s_agentRuntimeStatus);
}

void AgentStderrTail::append(const std::string& text)
{
   tail_ += text;
   if (tail_.length() <= maxLength_)
      return;

   std::size_t start = tail_.length() - maxLength_;

   // don't cut mid-way through a multi-byte UTF-8 character
   while (start < tail_.length() &&
          (static_cast<unsigned char>(tail_[start]) & 0xC0) == 0x80)
      ++start;

   droppedBytes_ += start;
   tail_.erase(0, start);
}

void AgentStderrTail::set(const std::string& text)
{
   clear();
   append(text);
}

void AgentStderrTail::clear()
{
   droppedBytes_ = 0;
   tail_.clear();
}

std::string AgentStderrTail::text() const
{
   if (droppedBytes_ == 0)
      return tail_;

   return "[... " + std::to_string(droppedBytes_) + " bytes truncated ...] " +
          tail_;
}

std::string agentStderrTail(const std::string& text, std::size_t maxLength)
{
   AgentStderrTail tail(maxLength);
   tail.append(text);
   return tail.text();
}

namespace {

// Agent and chat backend messages are JSON-RPC messages, far smaller than
// this, even those carrying a file the chat writes. A larger Content-Length is
// noise that would otherwise hold back every message after it.
const std::size_t kMaxAgentMessageSize = 64 * 1024 * 1024;

// A header block is a few dozen bytes. One this long that has not ended is
// stray output, and dropping it early bounds the search for its end.
const std::size_t kMaxAgentHeaderSize = 64 * 1024;

// An invalid Content-Length is quoted in the error, so keep it short.
const std::size_t kMaxQuotedHeaderValue = 32;

// A header that a read cut off is a few dozen bytes.
const std::size_t kMaxCutOffHeaderSize = 1024;

const std::string kContentLengthName = "content-length";

// Where the next Content-Length header starts at or after `from`, matched
// without regard to case. Space before the colon is allowed, as
// contentLengthHeader allows it.
std::size_t findContentLength(const std::string& text, std::size_t from)
{
   while (from < text.length())
   {
      auto range = boost::make_iterator_range(text.begin() + from, text.end());
      auto match = boost::algorithm::ifind_first(range, kContentLengthName);
      if (match.empty())
         return std::string::npos;

      std::size_t at = match.begin() - text.begin();
      std::size_t colon = text.find_first_not_of(" \t", at + kContentLengthName.length());
      if (colon != std::string::npos && text[colon] == ':')
         return at;
      from = at + 1;
   }
   return std::string::npos;
}

// Where a header that the read cut off at the end of text starts: the last
// Content-Length name in its final kMaxCutOffHeaderSize bytes, else a partial
// name at the very end, as in "...}Content-Len". text.length() if neither.
std::size_t cutOffHeaderStart(const std::string& text)
{
   std::size_t tailStart = text.length() - std::min(text.length(), kMaxCutOffHeaderSize);
   auto tail = boost::make_iterator_range(text.begin() + tailStart, text.end());
   auto match = boost::algorithm::ifind_last(tail, kContentLengthName);
   if (!match.empty())
      return match.begin() - text.begin();

   for (std::size_t n = std::min(text.length(), kContentLengthName.length() - 1); n > 0; n--)
   {
      if (boost::iequals(text.substr(text.length() - n), kContentLengthName.substr(0, n)))
         return text.length() - n;
   }
   return text.length();
}

// The value of the first Content-Length header in text[0, headerEnd), and
// where its line starts, or npos. Lines are parsed as core::http::parseHeaders
// does, which trims the name, so "Content-Length : 8" counts.
std::string contentLengthHeader(const std::string& text,
                                std::size_t headerEnd,
                                std::size_t* pLineStart)
{
   for (std::size_t lineStart = 0; lineStart < headerEnd; )
   {
      std::size_t lineEnd = std::min(text.find('\n', lineStart), headerEnd);
      core::http::Header header;
      if (core::http::parseHeader(text.substr(lineStart, lineEnd - lineStart), &header) &&
          boost::iequals(header.name, "Content-Length"))
      {
         *pLineStart = lineStart;
         return header.value;
      }
      lineStart = lineEnd + 1;
   }
   *pLineStart = std::string::npos;
   return std::string();
}

} // end anonymous namespace

std::vector<std::string> AgentStdoutReader::append(const std::string& chunk,
                                                   std::vector<std::string>* pErrors)
{
   buffer_ += chunk;

   std::vector<std::string> bodies;
   while (true)
   {
      if (bodyLength_ == 0)
      {
         // Blank lines between messages carry nothing.
         std::size_t start = buffer_.find_first_not_of(" \t\r\n");
         if (start == std::string::npos)
         {
            buffer_.clear();
            break;
         }
         buffer_.erase(0, start);

         std::size_t headerEnd = buffer_.find("\r\n\r\n");
         if (headerEnd == std::string::npos)
         {
            if (buffer_.length() > kMaxAgentHeaderSize)
            {
               if (pErrors)
                  pErrors->push_back("message header did not end");

               // Keep a header that the read cut off after the junk.
               buffer_.erase(0, cutOffHeaderStart(buffer_));
            }
            break; // the rest of the header has not arrived yet
         }

         std::size_t headerAt;
         std::string contentLength = contentLengthHeader(buffer_, headerEnd, &headerAt);
         int bodyLength = safe_convert::stringTo<int>(contentLength, -1);
         if (bodyLength <= 0 || static_cast<std::size_t>(bodyLength) > kMaxAgentMessageSize)
         {
            if (pErrors)
            {
               std::string quoted = contentLength.length() > kMaxQuotedHeaderValue
                                       ? contentLength.substr(0, kMaxQuotedHeaderValue) + "..."
                                       : contentLength;
               pErrors->push_back(headerAt == std::string::npos
                                     ? "message contains no Content-Length header"
                                     : "message has an invalid Content-Length header (" + quoted + ")");
            }

            // Resume at the next Content-Length header, not after this block:
            // what follows the block is its body, and reading that as a header
            // would lose every message after it. Stray output in front of a
            // header hides it from the parser, so without one resume at the
            // first.
            std::size_t next = findContentLength(buffer_, headerAt == std::string::npos ? 0 : headerAt + 1);
            buffer_.erase(0, next == std::string::npos ? headerEnd + 4 : next);
            continue;
         }

         // Parse the header once, however many reads the body takes.
         buffer_.erase(0, headerEnd + 4);
         bodyLength_ = static_cast<std::size_t>(bodyLength);
      }

      if (buffer_.length() < bodyLength_)
         break; // the rest of the body has not arrived yet

      bodies.push_back(buffer_.substr(0, bodyLength_));
      buffer_.erase(0, bodyLength_);
      bodyLength_ = 0;
   }
   return bodies;
}

void AgentStdoutReader::clear()
{
   buffer_.clear();
   bodyLength_ = 0;
}

std::string agentStdoutErrorSummary(const std::vector<std::string>& errors)
{
   if (errors.size() <= 1)
      return errors.empty() ? std::string() : errors.front();

   return errors.front() + " (and " + std::to_string(errors.size() - 1) + " more in this read)";
}

FilePath nesLanguageServerPath(const FilePath& installPath)
{
   if (installPath.isEmpty())
      return FilePath();

   FilePath languageServerDir = installPath.completeChildPath("dist/nes");

   for (auto&& fileName : { "language-server.cjs", "language-server.js" })
   {
      FilePath languageServerPath = languageServerDir.completeChildPath(fileName);
      if (languageServerPath.exists())
         return languageServerPath;
   }

   return FilePath();
}

bool isNesMissing(const FilePath& installPath)
{
   return !installPath.isEmpty() && nesLanguageServerPath(installPath).isEmpty();
}

std::string effectiveAssistantType(const std::string& selectedAssistant,
                                   bool nesMissing)
{
   if (selectedAssistant == kAssistantPosit && nesMissing)
      return kAssistantNone;

   return selectedAssistant;
}

bool agentPathOverrideApplies(const std::string& assistant,
                              bool overrideExists,
                              bool positHelperConfigured,
                              bool copilotHelperConfigured)
{
   if (!overrideExists)
      return false;

   if (assistant == kAssistantPosit)
      return !positHelperConfigured;

   if (assistant == kAssistantCopilot)
      return !copilotHelperConfigured;

   return true;
}

bool isPositAssistantNesMissing()
{
   return s_positNesMissing;
}

ServicedClock::ServicedClock(std::chrono::steady_clock::duration maxGap)
   : maxGap_(maxGap),
     elapsed_(std::chrono::steady_clock::duration::zero())
{
}

void ServicedClock::tick(std::chrono::steady_clock::time_point now)
{
   if (ticked_ && now > lastTick_)
      elapsed_ += std::min(now - lastTick_, maxGap_);

   lastTick_ = now;
   ticked_ = true;
}

std::chrono::steady_clock::duration ServicedClock::elapsed() const
{
   return elapsed_;
}

std::chrono::steady_clock::duration agentRequestTimeout(const std::string& method)
{
   // Cancelling 'initialize' means 'initialized' is never sent, leaving the
   // agent unusable until it restarts, so allow for a slow cold start.
   if (method == "initialize")
      return kAgentInitializeTimeout;

   return kAgentRequestTimeout;
}

void addPendingAgentRequestForTesting(const std::string& requestId,
                                      const std::string& method,
                                      bool written,
                                      std::chrono::steady_clock::time_point now,
                                      const std::function<void(bool)>& onResult)
{
   auto continuation = [=](const Error&, json::JsonRpcResponse* pResponse)
   {
      json::Value cancelledJson = pResponse->result().getObject()["cancelled"];
      onResult(cancelledJson.isBool() && cancelledJson.getBool());
   };
   addPendingContinuation(requestId, AssistantContinuation(continuation));
   if (written)
      onRequestWritten({ method, requestId, json::Value() }, now);
}

void queueAgentNotificationForTesting(const std::string& method)
{
   sendNotification(method, json::Object());
}

void focusDocumentForTesting(const std::string& documentId)
{
   // As lsp::lspDocFocused() reports focus
   auto pDoc = boost::make_shared<source_database::SourceDocument>();
   Error error = source_database::get(documentId, false, pDoc);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   lsp::DidFocusTextDocumentParams params = {
      .textDocument = {
         .uri = lsp::uriFromDocument(pDoc),
      }
   };
   didFocus(params, pDoc);
}

void forwardDocChangeForTesting(const std::string& uri, const std::string& text)
{
   lsp::DidChangeTextDocumentParams params = {
      .textDocument = {
         .uri = uri,
         .version = 1,
      },
      .contentChanges = {
         { .range = {}, .text = text },
      },
   };
   forwardDocChange(params);
}

void resendFocusForTesting()
{
   resendFocus();
}

void syncOpenDocumentsForTesting()
{
   syncOpenDocuments();
}

void resetForNewAgentForTesting()
{
   resetForNewAgent();
}

void writeQueuedAgentRequestsForTesting(core::system::ProcessOperations& operations)
{
   agent::onContinue(operations, s_agentGeneration);
}

void queueAgentReplyForTesting(const std::string& reply)
{
   s_pendingResponses.push(reply);
}

void runBackgroundProcessingForTesting(bool isIdle,
                                       std::chrono::steady_clock::time_point now)
{
   onBackgroundProcessing(isIdle, now);
}

bool stopAgentForUpdate()
{
   return stopAgentSync();
}

void requestAgentStop()
{
   // Non-blocking: terminate the agent and let normal background polling reap
   // it via onExit. Callers on the update-check path may run inline within a
   // process-supervisor poll, where the synchronous stopAgentSync() would block
   // for its full timeout (the nested poll its wait relies on is a no-op under
   // the supervisor's re-entrancy guard).
   stopAgent();
}

Error initialize()
{
   using boost::bind;
   using namespace module_context;

   // Read project options first so the assistant type resolved below
   // picks up any project-level override.
   if (projects::projectContext().hasProject())
   {
      Error error = projects::projectContext().readAssistantOptions(&s_assistantProjectOptions);
      if (error)
         LOG_ERROR(error);
   }

   // Read default log level from environment variable.
   // RSTUDIO_ASSISTANT_LOG_LEVEL applies to all assistant types;
   // COPILOT_LOG_LEVEL and PAI_LOG_LEVEL only apply to their respective types.
   std::string assistantLogLevel;
   {
      std::string assistant = getConfiguredAssistantType();
      if (assistant == kAssistantCopilot)
         assistantLogLevel = core::system::getenv("COPILOT_LOG_LEVEL");
      else if (assistant == kAssistantPosit)
         assistantLogLevel = core::system::getenv("PAI_LOG_LEVEL");
   }
   if (assistantLogLevel.empty())
      assistantLogLevel = core::system::getenv("AI_LOG_LEVEL");

   if (!assistantLogLevel.empty())
   {
      s_assistantLogLevel = safe_convert::stringTo<int>(assistantLogLevel, 0);
      rstudio::session::logging::setStderrLogLevel("assistant", s_assistantLogLevel);
   }

   // Synchronize user + project preferences with internal caches
   synchronize();

   events().onBackgroundProcessing.connect([](bool isIdle)
   {
      onBackgroundProcessing(isIdle, std::chrono::steady_clock::now());
   });
   events().onPreferencesSaved.connect(onPreferencesSaved);
   events().onProjectOptionsUpdated.connect(onProjectOptionsUpdated);
   events().onShutdown.connect(onShutdown);
   events().onEnvironmentVariablesChanged.connect(onEnvironmentVariablesChanged);

   // Connect to LSP events early to ensure we receive document events during
   // session resume (which fires before deferred init)
   lsp::events().didOpen.connect(didOpen);
   lsp::events().didChange.connect(didChange);
   lsp::events().didClose.connect(didClose);
   lsp::events().didFocus.connect(didFocus);

   prefs::userPrefs().onChanged.connect(onUserPrefsChanged);

   RS_REGISTER_CALL_METHOD(rs_assistantSendRequest);
   RS_REGISTER_CALL_METHOD(rs_assistantSetLogLevel);
   RS_REGISTER_CALL_METHOD(rs_assistantVersion);
   RS_REGISTER_CALL_METHOD(rs_assistantStopAgent);

   ExecBlock initBlock;
   initBlock.addFunctions()
         (bind(registerAsyncRpcMethod, "assistant_diagnostics", assistantDiagnostics))
         (bind(registerAsyncRpcMethod, "assistant_generate_completions", assistantGenerateCompletions))
         (bind(registerAsyncRpcMethod, "assistant_next_edit_suggestions", assistantNextEditSuggestions))
         (bind(registerAsyncRpcMethod, "assistant_sign_in", assistantSignIn))
         (bind(registerAsyncRpcMethod, "assistant_sign_out", assistantSignOut))
         (bind(registerAsyncRpcMethod, "assistant_status", assistantStatus))
         (bind(registerRpcMethod, "assistant_verify_installed", assistantVerifyInstalled))
         (bind(registerRpcMethod, "assistant_did_show_completion", assistantDidShowCompletion))
         (bind(registerRpcMethod, "assistant_did_accept_completion", assistantDidAcceptCompletion))
         (bind(registerRpcMethod, "assistant_did_accept_partial_completion", assistantDidAcceptPartialCompletion))
         (bind(registerRpcMethod, "assistant_register_open_files", assistantRegisterOpenFiles))
         (bind(registerRpcMethod, "assistant_notify_installed", assistantNotifyInstalled))
         (bind(sourceModuleRFile, "SessionAssistant.R"))
         (bind(sourceModuleRFile, "SessionCopilot.R"))
         ;
   return initBlock.execute();

}

} // end namespace assistant
} // end namespace modules
} // end namespace session
} // end namespace rstudio
