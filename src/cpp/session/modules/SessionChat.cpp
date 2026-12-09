/*
 * SessionChat.cpp
 *
 * Copyright (C) 2025 by Posit Software, PBC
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

#include "SessionChat.hpp"
#include "SessionAssistant.hpp"
#include "SessionNodeTools.hpp"
#include "SessionShinyViewer.hpp"

#include "chat/ChatConstants.hpp"
#include "chat/ChatTypes.hpp"
#include "chat/ChatLogging.hpp"
#include "chat/ChatInstallation.hpp"
#include "chat/ChatIntegrity.hpp"
#include "chat/ChatSelector.hpp"
#include "chat/ChatSlots.hpp"
#include "chat/ChatStaticFiles.hpp"
#include "chat/ChatBackendStdout.hpp"
#include "chat/ChatComposerText.hpp"
#include "chat/ChatExecutionDeadline.hpp"
#include "chat/ChatUpdateThrottle.hpp"

#ifndef _WIN32
# include <cerrno>
# include <signal.h>
#endif

#include <algorithm>
#include <atomic>
#include <chrono>
#include <ctime>
#include <deque>
#include <map>
#include <queue>
#include <set>
#include <vector>
#include <functional>

#include <boost/algorithm/string.hpp>
#include <boost/asio.hpp>
#include <boost/date_time/posix_time/posix_time.hpp>
#include <boost/lexical_cast.hpp>
#include <boost/make_shared.hpp>
#include <boost/optional.hpp>
#include <boost/thread/mutex.hpp>
#include <boost/weak_ptr.hpp>

#include <shared_core/Memory.hpp>

#include <core/AnsiEscapes.hpp>
#include <core/Exec.hpp>
#include <core/FileInfo.hpp>
#include <core/FileSerializer.hpp>
#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/http/URL.hpp>
#include <core/http/Util.hpp>
#include <core/system/Process.hpp>
#include <core/system/System.hpp>
#include <core/system/Xdg.hpp>

#include <r/RExec.hpp>
#include <r/ROptions.hpp>
#include <r/RRoutines.hpp>
#include <r/RSexp.hpp>
#include <r/RUtil.hpp>
#include <r/session/RBusy.hpp>
#include <r/session/RSession.hpp>
#include <r/session/RConsoleActions.hpp>
#include <r/session/RConsoleHistory.hpp>
#include <r/session/REventLoop.hpp>

#include <session/SessionConsoleOutput.hpp>
#include <session/SessionModuleContext.hpp>
#include <session/SessionOptions.hpp>
#include <session/SessionPersistentState.hpp>
#include <session/SessionSourceDatabase.hpp>
#include <session/SessionUrlPorts.hpp>
#include <session/SessionAsyncRProcess.hpp>
#include <session/prefs/UserPrefs.hpp>
#include <session/prefs/UserState.hpp>
#include <session/projects/SessionProjects.hpp>

#include "../SessionConsoleInput.hpp"
#include "../SessionDirs.hpp"
#include "SessionConsole.hpp"
#include "SessionLSP.hpp"
#include "environment/EnvironmentUtils.hpp"

#include "session-config.h"

using namespace rstudio::core;
using namespace rstudio::core::system;
using namespace rstudio::session::module_context;

namespace rstudio {
namespace session {
namespace modules {
namespace chat {

namespace {

// ============================================================================
// Process management
// ============================================================================
PidType s_chatBackendPid = -1;
int s_chatBackendPort = constants::kChatBackendPortNone;
int s_chatBackendRestartCount = 0;
boost::shared_ptr<core::system::ProcessOperations> s_chatBackendOps;

// Incremented on every backend start so a late exit callback from a
// terminated previous process can be told apart from the current one
uint64_t s_chatBackendGeneration = 0;

// Per-session auth token for WebSocket connections (defense-in-depth)
std::string s_chatBackendAuthToken;

// Track expected shutdown to distinguish from crashes
bool s_expectedShutdown = false;

// Clear the backend port (in both SessionChat and ChatStaticFiles) and auth token
void clearChatBackendPort()
{
   s_chatBackendPort = constants::kChatBackendPortNone;
   staticfiles::setChatBackendPort(constants::kChatBackendPortNone);
   s_chatBackendAuthToken.clear();
   staticfiles::setChatBackendAuthToken(std::string());
}

// Track whether session is closing (vs suspending/restarting)
static bool s_sessionClosing = false;

// ============================================================================
// Suspension blocking
// ============================================================================
static bool s_chatBusy = false;

// ============================================================================
// Resume tracking for chat UI
// ============================================================================
// Tracks whether the chat UI should receive a "resume" hint when it loads.
// Set to the resume-conversation flag on session resume, and unconditionally
// set to true once the UI has loaded (via chatNotifyUILoaded RPC). Resets
// naturally when the rsession process restarts (e.g., project switch).
static bool s_resumeChat = false;

// ============================================================================
// Focused document tracking for insertAtCursor
// ============================================================================
static std::string s_focusedDocumentId;
static json::Array s_focusedDocumentSelections;

// ============================================================================
// Posit Assistant version tracking for About dialog
// ============================================================================
static std::string s_positAssistantVersion;

// ============================================================================
// Peer capability negotiation
// ============================================================================
// Whether the peer sent a capabilities field during the handshake.
// If false, we assume full compatibility (return true for all methods).
static bool s_peerSentCapabilities = false;

// The set of JSON-RPC methods the peer advertised it can handle.
static std::set<std::string> s_peerCapabilities;

// Whether the running backend has completed protocol/getVersion, so that
// s_peerCapabilities describes it.
static bool s_handshakeComplete = false;

// ============================================================================
// Project-specific assistant options (assistant and chat provider)
// ============================================================================
static projects::RProjectAssistantOptions s_chatProjectOptions;

// ============================================================================
// Error Messages
// ============================================================================
// NOTE: This must match EXECUTION_CANCELED_ERROR constant in
// @databot/core/errors/constants.ts: "Execution canceled by user"
static const char* const kExecutionCanceledError = "Execution canceled by user";

// ============================================================================
// Code Execution Queue Limits
// ============================================================================
// Limit queued execution requests to prevent unbounded growth when R is busy
static const size_t kMaxQueuedExecutions = 10;

// Maximum time (milliseconds) an execution can wait in queue before timing out
static const int kMaxQueueWaitMs = 60000;  // 60 seconds

// ============================================================================
// Peer capability query
// ============================================================================
// Returns true if the peer can handle the given JSON-RPC method.
// If the peer did not send capabilities, assumes full compatibility.
bool peerHasCapability(const std::string& method)
{
   if (!s_peerSentCapabilities)
      return true;
   return s_peerCapabilities.count(method) > 0;
}

// Returns true only if the peer named the method in its handshake. For methods
// added after peers began sending capabilities: a peer that sends none
// predates them, so the "assume full compatibility" rule above would be wrong.
bool peerAdvertisesCapability(const std::string& method)
{
   return s_peerSentCapabilities && s_peerCapabilities.count(method) > 0;
}

// ============================================================================
// Feature availability helper
// ============================================================================
bool isPositAssistantEnabledByAdmin()
{
   return module_context::isPositAssistantEnabledByAdmin();
}

// Returns true when the administrator has taken installation away from the
// user: the session runs only an administrator-managed or bundled copy, makes
// no manifest requests, and refuses install and update.
bool isInstallationManaged()
{
   return !module_context::isPositAssistantInstallationEnabledByAdmin();
}

// Refusal shown for every install and update path in managed mode.
// Delivered via client_info on the JSON-RPC error so the frontend can show it
// verbatim (Error::getSummary() would otherwise wrap the system errno text and
// obscure the description).
const char* const kInstallationManagedMessage =
   "Posit Assistant installation is managed by your administrator and cannot "
   "be changed from RStudio.";

// Returns true if Posit AI is the selected assistant (for code completions).
// Checks project-level setting first, then falls back to global preference
bool isPaiSelected()
{
   std::string assistant = s_chatProjectOptions.assistant;
   if (assistant.empty() || assistant == "default")
      assistant = prefs::userPrefs().assistant();

   return assistant == kAssistantPosit;
}

// Returns the configured chat provider, checking:
// 1. Project-level chat provider setting (if set and not "default")
// 2. Global user preference
std::string getConfiguredChatProvider()
{
   // Check for project-level override
   std::string projectChatProvider = s_chatProjectOptions.chatProvider;
   if (!projectChatProvider.empty() && projectChatProvider != "default")
      return projectChatProvider;

   // Fall back to global preference
   return prefs::userPrefs().chatProvider();
}

// Returns true if chat provider is set to Posit Assistant (for Chat pane)
// Checks project-level setting first, then falls back to global preference
bool isChatProviderPosit()
{
   return getConfiguredChatProvider() == kChatProviderPosit;
}

// Returns true if the user wants Posit Assistant for either chat or completions
// Used to determine if install/update operations should be allowed.
// A project's settings can select Posit Assistant where the administrator has
// disabled it; startup resets only the global preferences, so that is checked here.
bool isPositAssistantWanted()
{
   return isPositAssistantEnabledByAdmin() && (isChatProviderPosit() || isPaiSelected());
}

// Selective imports from chat modules to avoid namespace pollution
namespace chat_constants = rstudio::session::modules::chat::constants;
namespace chat_types = rstudio::session::modules::chat::types;
namespace chat_logging = rstudio::session::modules::chat::logging;
namespace chat_installation = rstudio::session::modules::chat::installation;
namespace chat_selector = rstudio::session::modules::chat::selector;
namespace chat_slots = rstudio::session::modules::chat::slots;
namespace chat_staticfiles = rstudio::session::modules::chat::staticfiles;
namespace chat_execution = rstudio::session::modules::chat::execution;
namespace chat_composer = rstudio::session::modules::chat::composer_text;

// Constants used throughout
using chat_constants::kProtocolVersion;
using chat_constants::kMaxQueueSize;
using chat_constants::kMaxBufferSize;
using chat_constants::kMaxDelay;
using chat_constants::kMaxRestartAttempts;
using chat_constants::kServerScriptPath;

// Types used throughout
using chat_types::SemanticVersion;

// Logging functions used throughout
using chat_logging::chatLogLevel;
using chat_logging::setChatLogLevel;
using chat_logging::setBackendMinLogLevel;
using chat_logging::getBackendMinLogLevel;
using chat_logging::getLogLevelPriority;
using chat_logging::shouldLogBackendMessage;
using chat_logging::rs_chatSetLogLevel;

// Installation functions used throughout
using chat_installation::locatePositAssistantInstallation;
using chat_installation::clearPinnedInstallation;
using chat_installation::positAiStorageDir;
using chat_installation::systemStorageDir;
using chat_installation::runsUserSlot;
using chat_installation::userInstallWouldBeSelected;
using chat_installation::verifyDeclaredIdentity;
using chat_installation::getInstalledVersion;
using chat_installation::getInstalledProtocolVersion;

// Update throttle types used throughout
using throttle::ManifestCheckRecord;
using throttle::ResolvedBlock;
using throttle::SuccessOutcome;
using throttle::PendingUpdate;

// Static file handler (used once for URI registration)
using chat_staticfiles::handleAIChatRequest;

// Logging functions are now in chat/ChatLogging.hpp/.cpp

// ============================================================================
// R interface
// ============================================================================


SEXP rs_chatNormalizePath(SEXP pathSEXP)
{
   std::vector<std::string> paths;
   Error error = r::sexp::extract(pathSEXP, &paths);
   if (error)
   {
      LOG_ERROR(error);
      int n = r::sexp::length(pathSEXP);
      r::sexp::Protect protect;
      SEXP resultSEXP = Rf_allocVector(STRSXP, n);
      protect.add(resultSEXP);
      for (int i = 0; i < n; i++)
         SET_STRING_ELT(resultSEXP, i, R_BlankString);
      return resultSEXP;
   }

   for (auto& path : paths)
   {
      if (!path.empty())
      {
         FilePath filePath(path);
         path = filePath.getWeaklyCanonicalPath();
      }
   }

   r::sexp::Protect protect;
   return r::sexp::create(paths, &protect);
}

// ============================================================================
// Execution Tracking (for cancellation support)
// ============================================================================
// R is single-threaded, so only one execution can be active at a time,
// but we need to track canceled IDs to handle pre-cancellation of queued requests
//
// this state (and the other mutex-guarded chat state below) is intentionally
// leaked. current callers stay on the main thread (the backend process sets
// callbacksRequireMainThread, and the manifest completion marshals through
// executeOnMainThread), but the mutex-guarded design anticipates cross-thread
// access; leaking is free and guarantees a late-running background thread can
// never find these statics destroyed during static teardown (#18318)
boost::mutex& s_executionTrackingMutex = make_leaked<boost::mutex>();
std::string& s_currentTrackingId = make_leaked<std::string>();  // Empty string when not executing
std::set<std::string>& s_canceledTrackingIds = make_leaked<std::set<std::string>>();  // TrackingIds that have been canceled

// The current execution's time limit, from its timeout option
chat_execution::ExecutionDeadline& s_currentDeadline =
   make_leaked<chat_execution::ExecutionDeadline>();

std::string timedOutMessage(int timeoutMs)
{
   return fmt::format("Execution timed out after {} ms", timeoutMs);
}

bool currentDeadlinePassed()
{
   boost::mutex::scoped_lock lock(s_executionTrackingMutex);
   return s_currentDeadline.passed();
}

// Interrupts R once the current execution's deadline passes, and again on
// each later poll while the agent's code runs (see AgentCodeScope), in case
// it caught the last interrupt. Runs during background processing, which R's
// event polling reaches while agent code evaluates, so the interrupt lands
// where a runtime/cancelExecution one would.
void checkExecutionDeadline()
{
   boost::mutex::scoped_lock lock(s_executionTrackingMutex);

   // Not gated on s_currentTrackingId: an execution may have an empty one
   bool firstInterrupt = !s_currentDeadline.interrupted();
   if (!s_currentDeadline.takeInterrupt(std::chrono::steady_clock::now()))
      return;

   r::exec::setInterruptsPending(true);
   if (firstInterrupt)
      DLOG("Execution deadline passed for trackingId: {}", s_currentTrackingId);
}

// Stops enforcing the current execution's deadline; returns whether it
// passed, and whether it interrupted R in pInterrupted
bool disarmExecutionDeadline(bool* pInterrupted)
{
   boost::mutex::scoped_lock lock(s_executionTrackingMutex);
   *pInterrupted = s_currentDeadline.interrupted();
   return s_currentDeadline.disarm();
}

// Lets the current execution's deadline interrupt R while the agent's code
// runs: its expression, or the print method for its result. RStudio's own R
// calls between them (conditionMessage(), the warning formatter, the
// expression boundary hook) run outside it, and an interrupt the deadline
// raised that R hasn't consumed is dropped on exit so it can't land there.
class AgentCodeScope
{
public:
   AgentCodeScope()
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      s_currentDeadline.setAgentCodeRunning(true);
   }

   ~AgentCodeScope()
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      s_currentDeadline.setAgentCodeRunning(false);
      if (s_currentDeadline.interrupted())
         r::exec::setInterruptsPending(false);
   }

   // non-copyable
   AgentCodeScope(const AgentCodeScope&) = delete;
   AgentCodeScope& operator=(const AgentCodeScope&) = delete;
};

// ============================================================================
// Streaming Output Notification Queue with Lifecycle Management
// ============================================================================
// Notifications are queued from onConsoleOutput (any thread) and drained
// from onBackgroundProcessing (main thread only) to ensure thread safety
//
// Lifecycle management prevents unbounded growth and stale notifications:
// - Track active executions to filter notifications for completed/canceled requests
// - Queue size limit prevents memory exhaustion from noisy executions
// - Automatic cleanup when weak_ptr expires (backend died)

struct PendingNotification
{
   std::string trackingId;
   std::string type;  // "stdout" or "stderr"
   std::string content;
   boost::weak_ptr<core::system::ProcessOperations> weakOps;

   PendingNotification(const std::string& id,
                       const std::string& t,
                       const std::string& c,
                       boost::weak_ptr<core::system::ProcessOperations> ops)
      : trackingId(id), type(t), content(c), weakOps(ops)
   {
   }
};

// Global state (all protected by mutex); intentionally leaked (see above)
static boost::mutex& s_notificationQueueMutex = make_leaked<boost::mutex>();
static std::queue<PendingNotification>& s_notificationQueue = make_leaked<std::queue<PendingNotification>>();
static std::set<std::string>& s_activeTrackingIds = make_leaked<std::set<std::string>>();  // Active executions

// ============================================================================
// Deferred Code Execution Queue
// ============================================================================
// Code execution requests are queued and processed outside the poll() callback
// context. This allows the poll() callback to return quickly, enabling
// subsequent poll() calls to read cancellation messages from the pipe while
// R code is executing.

struct PendingExecutionRequest
{
   boost::weak_ptr<core::system::ProcessOperations> weakOps;
   json::Value requestId;
   std::string code;
   std::string trackingId;
   bool captureOutput = true;
   bool capturePlot = false;
   bool silentExecution = false;
   std::string expressionBoundaryHook;
   int timeout = 0;
   // How long the backend waits for the response, from the timeout option.
   // Unlike timeout, which limits only the agent's code, it is set for every
   // request that sends one: the backend's timer runs either way.
   int responseTimeout = 0;
   // Whether it has waited on the user's code, which it may not outwait
   // unless it is silent (see queueTimeout)
   bool waitedOnUserCode = false;
   // Answered not run while it waited, but kept to run (see
   // blockedRequestAction), so it runs without a response
   bool answered = false;
   std::chrono::steady_clock::time_point queuedTime = std::chrono::steady_clock::now();
};

// intentionally leaked (see above)
static boost::mutex& s_pendingExecutionMutex = make_leaked<boost::mutex>();
static std::deque<PendingExecutionRequest>& s_pendingExecutionQueue =
   make_leaked<std::deque<PendingExecutionRequest>>();
static bool s_executionScheduled = false;

// When queued chat executions release the console's busy state
static chat_execution::BusyHandoff s_busyHandoff;

// Agent executions (those capturing output) now running, nested ones
// included. While none is, R running console input or an idle-loop handler
// is running the user's code (see checkRequestsBlockedByUserCode). Main
// thread only.
static int s_agentExecutionsRunning = 0;

// Counts an agent execution as running for its lifetime
class AgentExecutionCount
{
public:
   explicit AgentExecutionCount(bool counted) : counted_(counted)
   {
      if (counted_)
         ++s_agentExecutionsRunning;
   }

   ~AgentExecutionCount()
   {
      if (counted_)
         --s_agentExecutionsRunning;
   }

   AgentExecutionCount(const AgentExecutionCount&) = delete;
   AgentExecutionCount& operator=(const AgentExecutionCount&) = delete;

private:
   bool counted_;
};

// The chat pane's notice that a queued request waits on the user's code, as
// last sent to the client. Main thread only.
static bool s_consoleWaitShown = false;
static bool s_consoleWaitShinyApp = false;

// Whether a request has been answered unrun while the user's code still
// holds the console. Later requests are answered at once rather than waiting
// out their own timeouts, since a request answered so is followed by others
// (an Assistant's teardown, then a retry without its setup). Main thread only.
static bool s_busyAnswerSent = false;

// Forward declaration
void processPendingExecution();
void continuePendingExecutions(bool ran);

// ============================================================================
// Code Execution Context (for console output capture)
// ============================================================================
class ChatExecContext
{
public:
   ChatExecContext(bool captureOutput,
                   const std::string& trackingId,
                   boost::shared_ptr<core::system::ProcessOperations> ops)
      : captureOutput_(captureOutput),
        trackingId_(trackingId),
        weakOps_(ops),
        lastStdoutFlush_(std::chrono::steady_clock::now()),
        lastStderrFlush_(std::chrono::steady_clock::now())
   {
   }

   ~ChatExecContext()
   {
      // Flush any remaining buffered output
      flushBuffers();
      disconnect();
   }

   void connect()
   {
      connection_ = module_context::events().onConsoleOutput.connect(
          boost::bind(&ChatExecContext::onConsoleOutput, this, _1, _2));
   }

   void disconnect()
   {
      connection_.disconnect();
   }

   void flushBuffers()
   {
      boost::mutex::scoped_lock lock(bufferMutex_);
      flushStdoutLocked();
      flushStderrLocked();
   }

   std::string getOutput() const
   {
      boost::mutex::scoped_lock lock(bufferMutex_);
      return outputBuffer_;
   }

   std::string getError() const
   {
      boost::mutex::scoped_lock lock(bufferMutex_);
      return errorBuffer_;
   }

private:
   void onConsoleOutput(module_context::ConsoleOutputType type,
                        const std::string& output)
   {
      if (!captureOutput_)
         return;

      boost::mutex::scoped_lock lock(bufferMutex_);

      if (type == module_context::ConsoleOutputNormal)
      {
         outputBuffer_ += output;
         stdoutBuffer_ += output;

         auto now = std::chrono::steady_clock::now();
         bool sizeThreshold = stdoutBuffer_.size() >= kMaxBufferSize;
         bool timeThreshold = (now - lastStdoutFlush_) >= kMaxDelay;

         if (sizeThreshold || timeThreshold)
            flushStdoutLocked();
      }
      else
      {
         errorBuffer_ += output;
         stderrBuffer_ += output;

         auto now = std::chrono::steady_clock::now();
         bool sizeThreshold = stderrBuffer_.size() >= kMaxBufferSize;
         bool timeThreshold = (now - lastStderrFlush_) >= kMaxDelay;

         if (sizeThreshold || timeThreshold)
            flushStderrLocked();
      }
   }

   void flushStdoutLocked()
   {
      if (!stdoutBuffer_.empty())
      {
         queueNotification(trackingId_, "stdout", stdoutBuffer_, weakOps_);
         stdoutBuffer_.clear();
         lastStdoutFlush_ = std::chrono::steady_clock::now();
      }
   }

   void flushStderrLocked()
   {
      if (!stderrBuffer_.empty())
      {
         queueNotification(trackingId_, "stderr", stderrBuffer_, weakOps_);
         stderrBuffer_.clear();
         lastStderrFlush_ = std::chrono::steady_clock::now();
      }
   }

   void queueNotification(const std::string& trackingId,
                          const std::string& type,
                          const std::string& content,
                          boost::weak_ptr<core::system::ProcessOperations> weakOps)
   {
      boost::mutex::scoped_lock lock(s_notificationQueueMutex);

      // Enforce queue size limit to prevent unbounded growth
      if (s_notificationQueue.size() >= kMaxQueueSize)
      {
         WLOG("Notification queue full (size={}), dropping oldest notification",
              s_notificationQueue.size());
         s_notificationQueue.pop();
      }

      s_notificationQueue.push(PendingNotification(trackingId, type, content, weakOps));
   }

   bool captureOutput_;
   std::string trackingId_;
   boost::weak_ptr<core::system::ProcessOperations> weakOps_;

   mutable boost::mutex bufferMutex_;
   std::string outputBuffer_;  // Complete accumulated output
   std::string errorBuffer_;   // Complete accumulated error
   std::string stdoutBuffer_;  // Pending stdout to flush
   std::string stderrBuffer_;  // Pending stderr to flush
   std::chrono::steady_clock::time_point lastStdoutFlush_;
   std::chrono::steady_clock::time_point lastStderrFlush_;

   RSTUDIO_BOOST_CONNECTION connection_;
};

// RAII guard that sets the agent-executing flag on construction and clears it
// on destruction. Ensures the flag is always cleared even if an exception
// occurs during agent code execution.
class ScopedAgentExecution
{
public:
   explicit ScopedAgentExecution(bool enabled = true)
      : enabled_(enabled)
   {
      if (enabled_)
         module_context::setAgentExecuting(true);
   }

   ~ScopedAgentExecution()
   {
      if (enabled_)
         module_context::setAgentExecuting(false);
   }

   // non-copyable
   ScopedAgentExecution(const ScopedAgentExecution&) = delete;
   ScopedAgentExecution& operator=(const ScopedAgentExecution&) = delete;

private:
   bool enabled_;
};

class ScopedConsoleOutputSuppression
{
public:
   explicit ScopedConsoleOutputSuppression(bool enabled = true)
      : enabled_(enabled), previous_(false)
   {
      if (enabled_)
      {
         previous_ = module_context::isConsoleOutputSuppressed();
         module_context::setConsoleOutputSuppressed(true);
      }
   }

   ~ScopedConsoleOutputSuppression()
   {
      if (enabled_)
         module_context::setConsoleOutputSuppressed(previous_);
   }

   // non-copyable
   ScopedConsoleOutputSuppression(const ScopedConsoleOutputSuppression&) = delete;
   ScopedConsoleOutputSuppression& operator=(const ScopedConsoleOutputSuppression&) = delete;

private:
   bool enabled_;
   bool previous_;
};

// Echo source code with prompts (like evaluate does)
void echoSourceCode(const std::string& code)
{
   std::vector<std::string> lines;
   boost::split(lines, code, boost::is_any_of("\n"));

   for (size_t i = 0; i < lines.size(); i++)
   {
      // Skip trailing empty line from trailing newline
      if (i == lines.size() - 1 && lines[i].empty())
         continue;

      // Use the same event types as the regular console REPL so that
      // prompts and input are colored / themed consistently.
      // The 'agent' flag allows the frontend to further distinguish
      // agent-generated code execution from user input.
      //
      // The first prompt is prefixed with a group-start ANSI escape so that
      // VirtualConsole wraps all agent output (prompt, input, R output,
      // errors) in a styled group container (purple left border).
      std::string prompt = (i == 0)
         ? kAnsiEscapeGroupStartAgent + r::options::getOption<std::string>("prompt")
         : r::options::getOption<std::string>("continue");

      // Record in console actions so the history survives session reload.
      // Note: the first prompt includes a raw ANSI group-start escape, which
      // VirtualConsole will re-process on session restore to recreate the
      // styled group container.
      r::session::consoleActions().add(kConsoleActionPrompt, prompt);
      r::session::consoleActions().add(kConsoleActionInput, lines[i]);

      json::Object promptData;
      promptData[kConsoleText]  = prompt;
      promptData[kConsoleId]    = std::string();
      promptData[kConsoleAgent] = true;
      ClientEvent promptEvent(client_events::kConsoleWritePrompt, promptData);
      module_context::enqueClientEvent(promptEvent);

      json::Object inputData;
      inputData[kConsoleText]  = lines[i] + "\n";
      inputData[kConsoleId]    = std::string();
      inputData[kConsoleFlags] = 0;
      inputData[kConsoleAgent] = true;
      ClientEvent inputEvent(client_events::kConsoleWriteInput, inputData);
      module_context::enqueClientEvent(inputEvent);
   }
}

// Print warnings recorded by .rs.chat.safeEval for an expression, mimicking
// the REPL's deferred warning output (safeEval muffles warnings during
// evaluation, so they are only surfaced here). Called after each successful
// expression and on the error path before execution stops.
void writeWarningMessages(SEXP conditionsSEXP)
{
   if (conditionsSEXP == R_NilValue)
      return;

   std::string warningOutput;
   Error error = r::exec::RFunction(".rs.chat.formatWarningMessages")
      .addParam(conditionsSEXP)
      .call(&warningOutput);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   if (warningOutput.empty())
      return;

   // Fire signal first so callback captures it, then write to console UI
   module_context::events().onConsoleOutput(
      module_context::ConsoleOutputError, warningOutput);
   module_context::consoleWriteError(warningOutput);
}

void callExpressionBoundaryHook(const std::string& hookName,
                                SEXP exprSEXP,
                                SEXP valueSEXP,
                                bool ok,
                                bool visible,
                                SEXP errorSEXP,
                                SEXP conditionsSEXP)
{
   if (hookName.empty())
      return;

   // Quote expr and value so language objects are not re-evaluated during
   // argument passing (see the deparse call in executeCodeImpl)
   Error hookError = r::exec::RFunction(".rs.chat.callExpressionBoundaryHook")
      .addParam("name", hookName)
      .addQuotedParam("expr", exprSEXP)
      .addQuotedParam("value", valueSEXP)
      .addParam("ok", ok)
      .addParam("visible", visible)
      .addParam("error", errorSEXP)
      .addParam("conditions", conditionsSEXP)
      .call();

   // The R wrapper swallows hook-author errors, so a failure here means the
   // dispatch itself broke (helper not sourced, marshalling error) -- log at
   // error level like the sibling writeWarningMessages.
   if (hookError)
   {
      LOG_ERROR(hookError);
   }
}

// ============================================================================
// JSON-RPC Message Handling
// ============================================================================

// Splits the running backend's stdout into its Content-Length framed messages.
chat::backend::StdoutReader s_backendStdout;

// Map of notification method names to handler functions
using NotificationHandler = std::function<void(const json::Object&)>;
std::map<std::string, NotificationHandler> s_notificationHandlers;

// ============================================================================
// Forward Declarations
// ============================================================================
Error startChatBackend(bool resumeConversation = false);

// ============================================================================
// JSON-RPC Notification Handling
// ============================================================================

void registerNotificationHandler(const std::string& method, NotificationHandler handler)
{
   s_notificationHandlers[method] = handler;
}

void handleNotification(const std::string& method, const json::Object& params)
{
   auto it = s_notificationHandlers.find(method);
   if (it != s_notificationHandlers.end())
   {
      it->second(params);
   }
   else
   {
      WLOG("Unhandled notification method: {}", method);
   }
}

// ============================================================================
// JSON-RPC Request Handling
// ============================================================================

void sendJsonRpcResponse(core::system::ProcessOperations& ops,
                         const json::Value& id,
                         const json::Value& result)
{
   json::Object response;
   response["jsonrpc"] = "2.0";
   response["id"] = id;
   response["result"] = result;

   std::string body = response.write();
   std::string message = fmt::format(
       "Content-Length: {}\r\n\r\n{}",
       body.size(),
       body
   );

   if (chatLogLevel() >= 2)
   {
      DLOG("Sending JSON-RPC response: {}", body);
   }

   Error error = ops.writeToStdin(message, false);
   if (error)
   {
      ELOG("Failed to write JSON-RPC response to backend stdin: {}", error.getMessage());
   }
}

// JSON-RPC 2.0 standard error codes
// https://www.jsonrpc.org/specification#error_object
constexpr int kJsonRpcServerError    = -32000;
constexpr int kJsonRpcMethodNotFound = -32601;
constexpr int kJsonRpcInvalidParams  = -32602;
constexpr int kJsonRpcInternalError  = -32603;

// The error for a file that another program holds open (Windows only; see
// core::isFileInUseError). It is reported apart from "Permission denied",
// which it would otherwise match, since the remedy is to close the file in
// the other program rather than to change its permissions.
constexpr const char* kFileInUseMessage = "File is in use by another program: ";

void sendJsonRpcError(core::system::ProcessOperations& ops,
                      const json::Value& id,
                      int code,
                      const std::string& message)
{
   json::Object errorObj;
   errorObj["code"] = code;
   errorObj["message"] = message;

   json::Object response;
   response["jsonrpc"] = "2.0";
   response["id"] = id;
   response["error"] = errorObj;

   std::string body = response.write();
   std::string frameMessage = fmt::format(
       "Content-Length: {}\r\n\r\n{}",
       body.size(),
       body
   );

   if (chatLogLevel() >= 2)
   {
      DLOG("Sending JSON-RPC error response: {}", body);
   }

   Error error = ops.writeToStdin(frameMessage, false);
   if (error)
   {
      ELOG("Failed to write JSON-RPC error response to backend stdin: {}", error.getMessage());
   }
}

void sendStreamingOutput(core::system::ProcessOperations& ops,
                         const std::string& trackingId,
                         const std::string& type,
                         const std::string& content)
{
   if (!peerHasCapability("runtime/executionOutput"))
   {
      DLOG("Peer does not support runtime/executionOutput, skipping");
      return;
   }

   json::Object notification;
   notification["jsonrpc"] = "2.0";
   notification["method"] = "runtime/executionOutput";

   json::Object params;
   params["trackingId"] = trackingId;
   params["type"] = type;
   params["content"] = content;
   params["isIncremental"] = true;

   notification["params"] = params;

   std::string body = notification.write();
   std::string message = fmt::format(
       "Content-Length: {}\r\n\r\n{}",
       body.size(),
       body
   );

   if (chatLogLevel() >= 2)
   {
      DLOG("Sending streaming output: trackingId={}, type={}, length={}",
           trackingId, type, content.size());
   }

   // Best-effort send - don't abort execution on failure
   Error error = ops.writeToStdin(message, false);
   if (error)
   {
      ELOG("[sendStreamingOutput]: Failed to send streaming output: {} (error code: {})",
           error.getMessage(), error.getCode());
   }
}

// Returns true if the shutdown request was actually sent; callers that wait
// for a graceful exit should skip the wait when it was not.
bool requestBackendShutdown(core::system::ProcessOperations& ops,
                            const std::string& reason,
                            int gracePeriodMs = 5000)
{
   if (!peerHasCapability("lifecycle/requestShutdown"))
   {
      DLOG("Peer does not support lifecycle/requestShutdown, skipping");
      return false;
   }

   json::Object notification;
   notification["jsonrpc"] = "2.0";
   notification["method"] = "lifecycle/requestShutdown";

   json::Object params;
   params["reason"] = reason;
   params["gracePeriodMs"] = gracePeriodMs;

   notification["params"] = params;

   std::string body = notification.write();
   std::string message = fmt::format(
       "Content-Length: {}\r\n\r\n{}",
       body.size(),
       body
   );

   DLOG("Requesting graceful backend shutdown: reason={}, gracePeriodMs={}",
        reason, gracePeriodMs);

   // Best-effort send - don't block if it fails
   Error error = ops.writeToStdin(message, false);
   if (error)
   {
      WLOG("Failed to send shutdown request: {}", error.getMessage());
   }

   return true;
}

// ============================================================================
// Composer text
// ============================================================================
// Text for Posit Assistant's chat input that was asked for before a backend
// could take it; see onHandshakeComplete().
static chat_composer::PendingComposerText s_pendingComposerText;

void sendComposerText(core::system::ProcessOperations& ops,
                      const std::string& text)
{
   std::string body = chat_composer::queueComposerTextNotification(text).write();
   std::string message = fmt::format(
       "Content-Length: {}\r\n\r\n{}",
       body.size(),
       body
   );

   DLOG("Sending composer text: length={}", text.size());

   Error error = ops.writeToStdin(message, false);
   if (error)
   {
      ELOG("Failed to send composer text: {}", error.getMessage());
   }
}

// For a backend that doesn't accept the notification: the client puts the
// text in the chat input of the page it shows (ChatComposerTextEvent).
void handComposerTextToClient(const std::string& text)
{
   DLOG("Posit Assistant {} does not accept {}; handing text to the client: length={}",
        s_positAssistantVersion,
        chat_composer::kQueueComposerTextMethod,
        text.size());

   json::Object data;
   data["text"] = text;
   module_context::enqueClientEvent(ClientEvent(client_events::kChatComposerText, data));
}

// Hands text to the backend's chat input, or holds it until a backend is
// ready. A backend that can't take it leaves the job to the client.
chat_composer::Delivery deliverComposerText(const std::string& text)
{
   boost::shared_ptr<core::system::ProcessOperations> ops = s_chatBackendOps;
   if (s_chatBackendPid == -1 || !ops || !s_handshakeComplete)
   {
      s_pendingComposerText.add(
         text,
         chat_composer::PendingComposerText::Clock::now());
      return chat_composer::Delivery::Pending;
   }

   if (!peerAdvertisesCapability(chat_composer::kQueueComposerTextMethod))
   {
      handComposerTextToClient(text);
      return chat_composer::Delivery::Client;
   }

   sendComposerText(*ops, text);
   return chat_composer::Delivery::Sent;
}

// The peer's capabilities are now known, so text that was waiting for them
// can go out. Posit Assistant holds the text until a chat input is ready for
// it, so this does not wait for the chat UI to load.
void onHandshakeComplete(core::system::ProcessOperations& ops)
{
   s_handshakeComplete = true;

   std::vector<std::string> texts = s_pendingComposerText.take(
      chat_composer::PendingComposerText::Clock::now());
   if (texts.empty())
      return;

   bool accepted = peerAdvertisesCapability(chat_composer::kQueueComposerTextMethod);
   for (const std::string& text : texts)
   {
      if (accepted)
         sendComposerText(ops, text);
      else
         handComposerTextToClient(text);
   }
}

void drainNotificationQueueForExecution(core::system::ProcessOperations& ops,
                                         const std::string& trackingId)
{
   std::vector<PendingNotification> toProcess;

   // Phase 1: Extract notifications to process (hold lock briefly)
   {
      boost::mutex::scoped_lock lock(s_notificationQueueMutex);

      std::queue<PendingNotification> remaining;
      while (!s_notificationQueue.empty())
      {
         PendingNotification notif = s_notificationQueue.front();
         s_notificationQueue.pop();

         if (notif.trackingId == trackingId)
         {
            toProcess.push_back(notif);
         }
         else
         {
            // Preserve notifications from concurrent executions
            remaining.push(notif);
         }
      }

      s_notificationQueue = remaining;
   }

   // Phase 2: Send notifications (no lock held, no race condition)
   for (const auto& notif : toProcess)
   {
      sendStreamingOutput(ops, notif.trackingId, notif.type, notif.content);
   }
}

void registerActiveExecution(const std::string& trackingId)
{
   boost::mutex::scoped_lock lock(s_notificationQueueMutex);
   s_activeTrackingIds.insert(trackingId);
}

void unregisterActiveExecution(const std::string& trackingId)
{
   boost::mutex::scoped_lock lock(s_notificationQueueMutex);
   s_activeTrackingIds.erase(trackingId);
}

void clearNotificationsForExecution(const std::string& trackingId)
{
   boost::mutex::scoped_lock lock(s_notificationQueueMutex);

   std::queue<PendingNotification> remaining;
   while (!s_notificationQueue.empty())
   {
      PendingNotification notif = s_notificationQueue.front();
      s_notificationQueue.pop();

      if (notif.trackingId != trackingId)
      {
         remaining.push(notif);
      }
      // Drop notifications for canceled trackingId
   }

   s_notificationQueue = remaining;
}

void handleGetActiveSession(core::system::ProcessOperations& ops,
                            const json::Value& requestId)
{
   json::Object result;
   result["language"] = "R";
   result["version"] = module_context::rVersion();
   result["sessionId"] = module_context::activeSession().id();
   result["mode"] = "console";

   DLOG("Handling runtime/getActiveSession request");
   sendJsonRpcResponse(ops, requestId, result);
}

void handleGetDetailedContext(core::system::ProcessOperations& ops,
                               const json::Value& requestId)
{
   DLOG("Handling runtime/getDetailedContext request");

   // Get current time in human-readable format
   // Format: "Friday, October 3, 2025 at 10:32:34 PM CDT"
   std::time_t now = std::time(nullptr);
   std::tm* localTime = std::localtime(&now);
   char dateBuffer[128];
   std::strftime(dateBuffer, sizeof(dateBuffer), "%A, %B %d, %Y at %I:%M:%S %p %Z", localTime);
   std::string currentDate(dateBuffer);

   // Session object
   // TODO: Future work - detect and support Python sessions
   json::Object session;
   session["language"] = "R";
   session["version"] = module_context::rVersion();
   session["mode"] = "console";
   session["sessionId"] = module_context::activeSession().id();

   // Get R workspace variables with smart filtering
   json::Array variablesArray;
   size_t totalVariableCount = 0;
   {
      using namespace rstudio::r::sexp;

      // Note: R_GlobalEnv objects don't need explicit protection as they're
      // already protected by the environment itself. rProtect is available
      // for any intermediate R operations.
      Protect rProtect;
      std::vector<std::string> names;

      // List ALL variables (including hidden) to get accurate total count
      listEnvironment(R_GlobalEnv,
                      true,   // includeAll - get everything first
                      false,  // includeLastDotValue - we'll filter manually
                      &names);

      totalVariableCount = names.size();

      // Smart filtering: exclude functions and hidden variables
      std::vector<std::string> filteredNames;
      filteredNames.reserve(names.size());

      for (const std::string& name : names)
      {
         // Skip hidden variables (starting with '.'), as ls() does; the
         // environment monitor's incremental updates skip the same names
         if (environment::isHiddenName(name))
            continue;

         // Skip promises, active bindings, and functions; use getBindingType
         // to avoid forcing promises or triggering active bindings
         BindingType bt = getBindingType(name, R_GlobalEnv);
         if (bt == BindingType::Promise ||
             bt == BindingType::ActiveBinding ||
             bt == BindingType::Missing ||
             bt == BindingType::Unbound)
         {
            continue;
         }

         // For normal bindings, skip functions
         SEXP varSEXP = getBindingIdentity(name, R_GlobalEnv, bt);
         int objType = TYPEOF(varSEXP);
         if (objType == CLOSXP || objType == SPECIALSXP || objType == BUILTINSXP)
            continue;

         filteredNames.push_back(name);
      }

      // OPTIMIZATION: Extract sizes WITHOUT full JSON conversion
      // This is much faster than calling varToJson() on all variables
      struct VarWithSize {
         std::string name;
         int64_t size;
      };

      std::vector<VarWithSize> varsWithSize;
      varsWithSize.reserve(filteredNames.size());

      for (const std::string& name : filteredNames)
      {
         // Use .rs.estimatedObjectSize() which is optimized for:
         // - ALTREP objects (doesn't materialize)
         // - Large objects (returns estimate quickly)
         // - Edge cases (null pointers, etc.)
         // filteredNames only contains Normal bindings, so this is safe
         SEXP varSEXP = getBindingIdentity(name, R_GlobalEnv, BindingType::Normal);

         SEXP sizeSEXP;
         Error error = r::exec::RFunction(".rs.estimatedObjectSize")
            .addParam(varSEXP)
            .call(&sizeSEXP, &rProtect);

         int64_t size = 0;
         if (!error && sizeSEXP != R_NilValue)
         {
            if (Rf_isInteger(sizeSEXP) && Rf_length(sizeSEXP) > 0)
            {
               int rSize = INTEGER(sizeSEXP)[0];
               // Check for NA and negative values
               if (rSize != NA_INTEGER && rSize >= 0)
                  size = static_cast<int64_t>(rSize);
            }
            else if (Rf_isReal(sizeSEXP) && Rf_length(sizeSEXP) > 0)
            {
               double rSize = REAL(sizeSEXP)[0];
               // Check for NA/NaN, negative values, and overflow
               if (!ISNA(rSize) && !ISNAN(rSize) && rSize >= 0.0 &&
                   rSize <= static_cast<double>(INT64_MAX))
                  size = static_cast<int64_t>(rSize);
            }
         }

         varsWithSize.push_back(VarWithSize{name, size});
      }

      // Sort by size (largest first)
      std::sort(varsWithSize.begin(),
                varsWithSize.end(),
                [](const VarWithSize& a, const VarWithSize& b)
                {
                   return a.size > b.size;
                });

      // Take top MAX_VARIABLES and convert to JSON
      // Limit to 100 to balance context richness with performance.
      // Most workspaces have <100 data objects; for larger workspaces,
      // showing the largest objects provides the most useful context.
      const size_t MAX_VARIABLES = 100;
      size_t numToInclude = std::min(varsWithSize.size(), MAX_VARIABLES);

      for (size_t i = 0; i < numToInclude; i++)
      {
         json::Value jsonVal = environment::varToJson(varsWithSize[i].name, R_GlobalEnv);

         // Skip variables that fail conversion (though this is rare)
         if (jsonVal.isNull() || !jsonVal.isObject())
         {
            DLOG("Failed to convert variable '{}' to JSON, skipping",
                 varsWithSize[i].name);
            continue;
         }

         // Transform to SessionVariable schema (name, type, displayName)
         // The backend expects simplified variables for context, not full details
         json::Object varObj = jsonVal.getObject();
         json::Object simplifiedVar;

         // Extract name (required)
         std::string name;
         if (varObj.hasMember("name") && varObj["name"].isString())
            name = varObj["name"].getString();
         else
            name = varsWithSize[i].name;
         simplifiedVar["name"] = name;

         // Extract type (required) - fallback to "unknown" if missing
         std::string type;
         if (varObj.hasMember("type") && varObj["type"].isString())
            type = varObj["type"].getString();
         else
            type = "unknown";
         simplifiedVar["type"] = type;

         // TODO: Reevaluate providing a richer displayName in the future.
         // For now, displayName is the same as name for simplicity.
         // Previous implementation attempted to extract description/value:
         //
         // // Extract description and use as displayName (required)
         // // Description contains human-readable summary like "data.frame: 32 obs. of 11 variables"
         // std::string displayName;
         // if (varObj.hasMember("description") && varObj["description"].isString())
         // {
         //    displayName = varObj["description"].getString();
         // }
         //
         // if (displayName.empty())
         // {
         //    // Fallback: use "type: value" format if no description
         //    std::string value;
         //    if (varObj.hasMember("value") && varObj["value"].isString())
         //       value = varObj["value"].getString();
         //
         //    if (value.empty())
         //       displayName = type;
         //    else
         //       displayName = type + ": " + value;
         // }
         simplifiedVar["displayName"] = name;

         variablesArray.push_back(std::move(simplifiedVar));
      }

      // Log filtering results
      if (filteredNames.size() > MAX_VARIABLES)
      {
         DLOG("Variable context: showing {} of {} variables (filtered from {} total)",
              variablesArray.getSize(), filteredNames.size(), totalVariableCount);
      }
      else if (filteredNames.size() < totalVariableCount)
      {
         DLOG("Variable context: showing {} variables (filtered from {} total)",
              variablesArray.getSize(), totalVariableCount);
      }
   }

   // Add metadata about filtering
   json::Object variablesMeta;
   variablesMeta["totalCount"] = static_cast<int>(totalVariableCount);
   variablesMeta["shownCount"] = static_cast<int>(variablesArray.getSize());
   variablesMeta["filtered"] = (variablesArray.getSize() < totalVariableCount);

   session["variables"] = variablesArray;
   session["variablesMeta"] = variablesMeta;

   // PlatformInfo object
   json::Object platformInfo;
   // TODO: Future work - check if active plots exist
   platformInfo["hasPlots"] = false;
   platformInfo["platformVersion"] = RSTUDIO_VERSION;
   platformInfo["currentDate"] = currentDate;

   // Main result
   json::Object result;

   // Enumerate open files from source database
   // This includes all documents currently open in the editor, both saved and unsaved
   json::Array openFilesArray;
   {
      std::vector<boost::shared_ptr<source_database::SourceDocument>> docs;
      Error error = source_database::list(&docs);

      if (error)
      {
         WLOG("Failed to enumerate open files for detailed context: {}", error.getSummary());
         // Continue with empty array rather than failing the entire request
      }
      else
      {
         DLOG("Building open files context from {} documents", docs.size());

         for (const auto& pDoc : docs)
         {
            // Defensive null check
            if (!pDoc)
            {
               WLOG("Encountered null document pointer in source database, skipping");
               continue;
            }

            json::Object fileObj;

            // Construct URI and fileName based on document type
            if (pDoc->isUntitled())
            {
               // Use untitled: scheme for unsaved documents (matches Positron/VSCode convention)
               fileObj["uri"] = fmt::format("untitled:{}", pDoc->id());

               // Use tempName property (matches UI display like "Untitled1").
               // This is guaranteed to be set when isUntitled() is true.
               fileObj["tempName"] = pDoc->getProperty("tempName");
            }
            else
            {
               std::string docPath = pDoc->path();
               if (docPath.empty())
               {
                  WLOG("Titled document {} has empty path, skipping", pDoc->id());
                  continue;
               }

               // Use file:/// scheme with absolute path for saved documents (RFC 8089)
               FilePath resolvedPath = module_context::resolveAliasedPath(docPath);
               std::string absPath = resolvedPath.getAbsolutePath();

               // Windows: file:///C:/Users/file.txt
               // Linux/macOS: file:///home/user/file.txt

#ifdef _WIN32
               // Normalize path separators on Windows (C:\path -> C:/path)
               std::replace(absPath.begin(), absPath.end(), '\\', '/');
               fileObj["uri"] = fmt::format("file:///{}", absPath);
#else
               fileObj["uri"] = fmt::format("file://{}", absPath);
#endif
            }

            // Document state flags
            fileObj["isModified"] = pDoc->dirty();
            fileObj["isUntitled"] = pDoc->isUntitled();

            // Visibility: documents with relativeOrder > 0 are visible tabs in the editor
            // relativeOrder == 0 means document is loaded but not visible in a tab
            fileObj["isVisible"] = (pDoc->relativeOrder() > 0);

            // Active: the document currently focused in the editor
            // s_focusedDocumentId is set by chat_doc_focused RPC from GWT client
            fileObj["isActiveEditor"] = (pDoc->id() == s_focusedDocumentId);

            // Selections for active editor
            if (pDoc->id() == s_focusedDocumentId && !s_focusedDocumentSelections.isEmpty())
            {
               fileObj["selections"] = s_focusedDocumentSelections;
            }
            else
            {
               fileObj["selections"] = json::Array();
            }

            openFilesArray.push_back(fileObj);
         }

         DLOG("Open files context: returning {} files", openFilesArray.getSize());
      }
   }
   result["openFiles"] = openFilesArray;
   result["session"] = session;
   result["platformInfo"] = platformInfo;

   sendJsonRpcResponse(ops, requestId, result);
}

// Forward declaration for executeCodeImpl
void executeCodeImpl(boost::shared_ptr<core::system::ProcessOperations> pOps,
                     const json::Value& requestId,
                     const std::string& code,
                     const std::string& trackingId,
                     bool captureOutput,
                     bool capturePlot,
                     bool silentExecution,
                     const std::string& expressionBoundaryHook,
                     int timeout,
                     std::chrono::steady_clock::time_point queuedTime,
                     bool respond);

// Answers a runtime/executeCode request that never ran, in the shape of an
// execution result
void sendNotRunResult(core::system::ProcessOperations& ops,
                      const json::Value& requestId,
                      const std::string& error,
                      bool canceled,
                      bool timedOut)
{
   json::Object result;
   result["output"] = "";
   result["error"] = error;
   result["canceled"] = canceled;
   result["timedOut"] = timedOut;
   result["plots"] = json::Array();
   result["executionTime"] = 0;
   sendJsonRpcResponse(ops, requestId, result);
}

// Process pending execution requests from the queue
void processPendingExecution()
{
   PendingExecutionRequest request;

   {
      boost::mutex::scoped_lock lock(s_pendingExecutionMutex);
      s_executionScheduled = false;

      if (s_pendingExecutionQueue.empty())
         return;

      request = s_pendingExecutionQueue.front();
      s_pendingExecutionQueue.pop_front();
   }

   // A request that doesn't run (see drainAction) is answered here, before the
   // console is marked busy, and its cancellation (if any) retired
   chat_execution::DrainedRequest drained;
   drained.answered = request.answered;
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      drained.canceled = s_canceledTrackingIds.erase(request.trackingId) > 0;
   }
   drained.silent = request.silentExecution;
   drained.waitedOnUserCode = request.waitedOnUserCode;
   drained.timeout = request.timeout;
   drained.responseTimeout = request.responseTimeout;
   drained.queuedTime = request.queuedTime;

   auto now = std::chrono::steady_clock::now();
   chat_execution::DrainAction action = chat_execution::drainAction(drained, kMaxQueueWaitMs, now);
   if (action != chat_execution::DrainAction::Run &&
       action != chat_execution::DrainAction::RunUnanswered)
   {
      auto waitTimeMs = std::chrono::duration_cast<std::chrono::milliseconds>(
         now - request.queuedTime).count();
      if (action != chat_execution::DrainAction::AnswerCanceled)
      {
         WLOG("Execution request timed out after {}ms in queue for trackingId: {}",
              waitTimeMs, request.trackingId);
      }

      // Send the response if backend is still alive
      boost::shared_ptr<core::system::ProcessOperations> pOps = request.weakOps.lock();
      if (pOps && action == chat_execution::DrainAction::AnswerCanceled)
      {
         sendNotRunResult(*pOps, request.requestId, kExecutionCanceledError, true, false);
      }
      else if (pOps && action == chat_execution::DrainAction::AnswerTimedOut)
      {
         std::string message =
            timedOutMessage(chat_execution::queueTimeout(drained)) + " while waiting to run";
         sendNotRunResult(*pOps, request.requestId, message, false, true);
      }
      else if (pOps)
      {
         sendJsonRpcError(*pOps, request.requestId, kJsonRpcServerError,
            "Execution timed out. The R console was busy for too long.");
      }

      continuePendingExecutions(false);
      return;
   }

   // Signal that R is executing chat code
   console_input::setExecuting(true);
   s_busyHandoff.started();
   ClientEvent busyEvent(client_events::kBusy, true);
   module_context::enqueClientEvent(busyEvent);

   // Execute the code (may take a long time - but we're outside poll callback!)
   {
      AgentExecutionCount count(request.captureOutput);
      executeCodeImpl(request.weakOps.lock(), request.requestId, request.code,
                      request.trackingId, request.captureOutput, request.capturePlot,
                      request.silentExecution, request.expressionBoundaryHook,
                      request.timeout, request.queuedTime, !request.answered);
   }

   continuePendingExecutions(true);
}

// After a request runs or expires: schedule the next queued request, or, once
// the queue is empty, release the console's busy state if it is chat
// execution's to release (see BusyHandoff)
void continuePendingExecutions(bool ran)
{
   boost::mutex::scoped_lock lock(s_pendingExecutionMutex);
   bool queueEmpty = s_pendingExecutionQueue.empty();
   bool releaseBusy = s_busyHandoff.finished(ran, queueEmpty);
   if (!queueEmpty)
   {
      if (!s_executionScheduled)
      {
         s_executionScheduled = true;
         module_context::scheduleDelayedWork(
            boost::posix_time::milliseconds(1),
            processPendingExecution,
            true);  // idleOnly=true - wait for R to be idle
      }
   }
   else if (releaseBusy)
   {
      lock.unlock();
      console_input::setExecuting(false);
      console_input::updateSessionExecuting();
      ClientEvent busyEvent(client_events::kBusy, false);
      module_context::enqueClientEvent(busyEvent);

      // Restore the top-level prompt flag before reissuing. Code executed
      // by the chat backend may have called readline(), which sets
      // atTopLevelPrompt to false (hist == 0 in RReadConsole). Without
      // this reset, the reissued prompt carries busy=true and the chat
      // pane's "waiting for input" notification is never dismissed.
      r::session::setAtTopLevelPrompt(true);
      console_input::reissueLastConsolePrompt();
   }
}

// The error for a request answered unrun because the user's code holds the
// console. It is the agent's to act on, so it says what to ask the user.
std::string consoleBusyError(bool shinyApp)
{
   if (shinyApp)
   {
      return "Not run: the R console is busy running a Shiny app the user started. "
             "Ask the user to stop the app, then try again.";
   }

   return "Not run: the R console is busy running code the user started. "
          "Ask the user to wait for it to finish or to interrupt it, then try again.";
}

// While R runs the user's code, answers the queued requests that shouldn't
// wait for it to finish (see blockedRequestAction). Returns whether a request
// still waiting unanswered has waited long enough to tell the user.
bool answerRequestsBlockedByUserCode(bool shinyApp)
{
   using chat_execution::BlockedRequestAction;

   struct Answer
   {
      PendingExecutionRequest request;
      bool canceled;
   };

   std::vector<Answer> answers;
   bool noticeDue = false;
   auto now = std::chrono::steady_clock::now();
   {
      boost::mutex::scoped_lock lock(s_pendingExecutionMutex);
      boost::mutex::scoped_lock trackingLock(s_executionTrackingMutex);

      auto it = s_pendingExecutionQueue.begin();
      while (it != s_pendingExecutionQueue.end())
      {
         chat_execution::BlockedRequest blocked;
         blocked.backendGone = it->weakOps.expired();
         blocked.canceled = s_canceledTrackingIds.erase(it->trackingId) > 0;
         blocked.answered = it->answered;
         blocked.silent = it->silentExecution;
         blocked.responseTimeout = it->responseTimeout;
         blocked.queuedTime = it->queuedTime;

         it->waitedOnUserCode = true;
         switch (chat_execution::blockedRequestAction(blocked, s_busyAnswerSent, now))
         {
         case BlockedRequestAction::Wait:
            if (!it->answered)
               noticeDue = noticeDue || chat_execution::waitNoticeDue(it->queuedTime, now);
            ++it;
            break;
         case BlockedRequestAction::Drop:
            it = s_pendingExecutionQueue.erase(it);
            break;
         case BlockedRequestAction::AnswerCanceled:
         case BlockedRequestAction::AnswerBusy:
            answers.push_back(Answer{*it, blocked.canceled});
            it = s_pendingExecutionQueue.erase(it);
            break;
         case BlockedRequestAction::AnswerBusyKeep:
            answers.push_back(Answer{*it, false});
            it->answered = true;
            ++it;
            break;
         }
      }
   }

   // Answered outside the locks, as processPendingExecution() does
   for (const Answer& answer : answers)
   {
      boost::shared_ptr<core::system::ProcessOperations> pOps = answer.request.weakOps.lock();
      if (!pOps)
         continue;

      if (answer.canceled)
      {
         sendNotRunResult(*pOps, answer.request.requestId, kExecutionCanceledError, true, false);
      }
      else
      {
         DLOG("Console busy with user code; answering request unrun for trackingId: {}",
              answer.request.trackingId);
         sendNotRunResult(*pOps, answer.request.requestId, consoleBusyError(shinyApp),
                          false, false);
         s_busyAnswerSent = true;
      }
   }

   return noticeDue;
}

// Keeps the chat pane's notice that a request waits on the user's code
// current, and answers requests that can't wait (see above). The user's code
// is console input or an idle-loop handler, with no agent code running; R
// at idle drains the queue, and RStudio's own R work isn't the user's code.
void checkRequestsBlockedByUserCode(bool isIdle)
{
   bool waiting = false;
   bool shinyApp = false;
   if (!isIdle && s_agentExecutionsRunning == 0 && console_input::isRunningCode())
   {
      shinyApp = shiny_viewer::foregroundAppRunning();
      waiting = answerRequestsBlockedByUserCode(shinyApp);
   }
   else
   {
      s_busyAnswerSent = false;
   }

   if (waiting == s_consoleWaitShown && (!waiting || shinyApp == s_consoleWaitShinyApp))
      return;

   s_consoleWaitShown = waiting;
   s_consoleWaitShinyApp = shinyApp;

   json::Object data;
   data["waiting"] = waiting;
   data["shiny_app"] = shinyApp;
   module_context::enqueClientEvent(ClientEvent(client_events::kChatConsoleWait, data));
}

// Handle runtime/executeCode request by queueing for deferred execution
void handleExecuteCode(core::system::ProcessOperations& ops,
                       const json::Value& requestId,
                       const json::Object& params)
{
   DLOG("Handling runtime/executeCode request (queueing for deferred execution)");

   // Extract and validate parameters
   std::string language, code, trackingId;
   Error error = json::readObject(params, "language", language, "code", code, "trackingId", trackingId);

   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: " + error.getMessage());
      return;
   }

   if (language != "r")
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
         "Unsupported language: " + language + ". Only 'r' is currently supported.");
      return;
   }

   // Extract optional options
   json::Object options;
   json::readObject(params, "options", options);
   bool captureOutput = true, capturePlot = false;
   std::string executionMode = "interactive";
   std::string expressionBoundaryHook;
   json::readObject(options, "captureOutput", captureOutput);
   json::readObject(options, "capturePlot", capturePlot);
   json::readObject(options, "executionMode", executionMode);
   json::readObject(options, "expressionBoundaryHook", expressionBoundaryHook);

   if (executionMode != "interactive" && executionMode != "silent")
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
         "Invalid executionMode: " + executionMode + ". Expected 'interactive' or 'silent'.");
      return;
   }

   bool silentExecution = executionMode == "silent";

   // Milliseconds the whole request may take, queue wait included. Absent or
   // non-positive means no limit: none was ever enforced, so a peer that
   // omits it may expect long-running code to finish. Read as a number:
   // getInt() would reject a fraction and assert on a value past int's range.
   double timeoutValue = 0;
   json::readObject(options, "timeout", timeoutValue);
   int timeout = chat_execution::requestTimeout(timeoutValue, captureOutput, silentExecution);
   int responseTimeout = chat_execution::timeoutFromOption(timeoutValue);

   // Check if R console is busy and log for debugging
   bool rIsBusy = console_input::executing() || r::session::isBusy();
   if (rIsBusy)
   {
      DLOG("R console is busy, execution will be queued until idle for trackingId: {}", trackingId);
   }

   // Queue the request for deferred execution
   {
      boost::mutex::scoped_lock lock(s_pendingExecutionMutex);

      // Check queue limit to prevent unbounded growth when R is busy. Requests
      // already answered don't count: a setup kept that way must not crowd
      // out the teardown that follows it.
      auto waiting = std::count_if(
         s_pendingExecutionQueue.begin(), s_pendingExecutionQueue.end(),
         [](const PendingExecutionRequest& queued) { return !queued.answered; });
      if (static_cast<size_t>(waiting) >= kMaxQueuedExecutions)
      {
         WLOG("Execution queue full ({} pending), rejecting request for trackingId: {}",
              waiting, trackingId);

         // Release mutex before I/O operation
         lock.unlock();
         sendJsonRpcError(ops, requestId, kJsonRpcServerError,
            "R console is busy. Execution queue is full. Please wait for current operations to complete.");
         return;
      }

      s_pendingExecutionQueue.push_back(PendingExecutionRequest{
         .weakOps = ops.getWeakPtr(),
         .requestId = requestId,
         .code = code,
         .trackingId = trackingId,
         .captureOutput = captureOutput,
         .capturePlot = capturePlot,
         .silentExecution = silentExecution,
         .expressionBoundaryHook = expressionBoundaryHook,
         .timeout = timeout,
         .responseTimeout = responseTimeout});

      if (!s_executionScheduled)
      {
         s_executionScheduled = true;
         module_context::scheduleDelayedWork(
            boost::posix_time::milliseconds(1),
            processPendingExecution,
            true);  // idleOnly=true - wait for R to be idle
      }
   }

   DLOG("Queued execution for trackingId: {}", trackingId);
}

void executeCodeImpl(boost::shared_ptr<core::system::ProcessOperations> pOps,
                     const json::Value& requestId,
                     const std::string& code,
                     const std::string& trackingId,
                     bool captureOutput,
                     bool capturePlot,
                     bool silentExecution,
                     const std::string& expressionBoundaryHook,
                     int timeout,
                     std::chrono::steady_clock::time_point queuedTime,
                     bool respond)
{
   if (!pOps)
   {
      WLOG("Chat backend died before execution could start for trackingId: {}", trackingId);
      return;
   }

   core::system::ProcessOperations& ops = *pOps;

   DLOG("Executing code for trackingId: {}", trackingId);

   // Track if execution was canceled or stopped by its timeout (for response fields)
   bool wasCanceled = false;
   bool timedOut = false;

   // A request can start inside another one's nested console read (e.g. its
   // readline()); that one's deadline is set aside and restored at the end
   chat_execution::ExecutionDeadline enclosingDeadline;

   // Register tracking ID for cancellation support. A request canceled while
   // it was queued is answered before it gets here, unless it was already
   // answered and kept to run (see BlockedRequestAction::AnswerBusyKeep).
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      s_currentTrackingId = trackingId;
      enclosingDeadline = s_currentDeadline;
      s_currentDeadline.arm(queuedTime, timeout);
   }

   // Register this execution as active to enable notification filtering. One
   // already answered streams nothing: the backend has closed it.
   if (respond)
      registerActiveExecution(trackingId);

   // Record start time
   auto startTime = std::chrono::steady_clock::now();

   // Error variable for R execution
   Error error;

   // Create execution context with streaming support
   // Pass shared_ptr for safe access from background thread
   ChatExecContext execContext(captureOutput, trackingId, ops.shared_from_this());
   execContext.connect();

   // Record the current plot before execution so we can detect if
   // plotting actually occurred (to avoid capturing stale plots)
   r::sexp::Protect plotBeforeProtect;
   SEXP plotBeforeSEXP = R_NilValue;
   if (capturePlot)
   {
      Error plotBeforeError = r::exec::RFunction(".rs.chat.getRecordedPlot").call(
         &plotBeforeSEXP, &plotBeforeProtect);
      // If there's an error, plotBeforeSEXP will remain R_NilValue (which is fine)
      if (plotBeforeError)
      {
         LOG_DEBUG_MESSAGE("Failed to record plot before execution: " + plotBeforeError.getMessage());
      }
   }

   // Flag that we're executing agent code so console output/error events
   // emitted by R during evaluation get the agent metadata. Uses RAII to
   // guarantee the flag is cleared even if an exception occurs.
   ScopedAgentExecution agentScope(!silentExecution);
   ScopedConsoleOutputSuppression consoleOutputScope(silentExecution);
   // Silent executions are setup/teardown helpers that never need boundary
   // notifications, so the hook is intentionally disabled (conditions they
   // record are dropped along with the rest of their output).
   std::string activeExpressionBoundaryHook =
      silentExecution ? std::string() : expressionBoundaryHook;

   // Echo source code with prompts (like evaluate does)
   if (!silentExecution)
      echoSourceCode(code);

   // Evaluate the code. For multi-line code, we parse it into separate expressions
   // and evaluate each one, mimicking REPL behavior where each line is evaluated
   // and visible results are auto-printed. This is necessary because wrapping
   // multi-statement code in withVisible({...}) causes only the last statement's
   // result to be captured, losing intermediate htmlwidgets or other visible results.
   //
   // IMPORTANT ASSUMPTIONS:
   // 1. This assumes complete, well-formed expressions. Incomplete expressions
   //    (e.g., multi-line function definitions without braces on first line) will
   //    fail to parse.
   // 2. Expression-by-expression evaluation matches R REPL behavior but differs
   //    from evaluate::evaluate() for some edge cases.
   // 3. Each expression is evaluated independently in the global environment.
   //
   // Examples:
   //   Supported:     x <- 1; y <- 2; x + y
   //   Supported:     f <- function() { x <- 1; x + 1 }
   //   NOT supported: f <- function()\n{\n  x <- 1\n}  (parse error)
   r::sexp::Protect protect;

   // Parse the code into expressions
   SEXP parsedSEXP = R_NilValue;
   error = r::exec::RFunction("parse")
      .addParam("text", code)
      .addParam("keep.source", false)
      .call(&parsedSEXP, &protect);

   if (error)
   {
      LOG_ERROR_MESSAGE("Failed to parse code: " + error.getMessage());
   }

   // Evaluate each expression with withVisible() to capture visibility
   // Declare these outside the block so they're available for error reporting
   int numExpressions = 0;
   int currentExpressionIndex = 0;
   std::string currentExpressionText;

   if (!error && parsedSEXP != R_NilValue && TYPEOF(parsedSEXP) == EXPRSXP)
   {
      // Add code to console history so it appears in History tab
      if (!silentExecution)
         r::session::consoleHistory().add(code, false);

      // Fire events to notify modules that code is about to execute
      // (matches behavior of normal console input in SessionConsoleInput.cpp)
      if (!silentExecution)
      {
         module_context::events().onBeforeExecute();
         module_context::events().onConsoleInput(code);
      }

      numExpressions = Rf_length(parsedSEXP);

      // Evaluate each expression
      for (int i = 0; i < numExpressions && !error; i++)
      {
         // Reset pending output type before each expression so that a warning
         // from expression N doesn't cause all output from expression N+1 to
         // be grouped as warning text. In the normal REPL this reset happens
         // via the onBusy signal between top-level evaluations.
         console_output::setPendingOutputType(console_output::PendingOutputTypeUnknown);

         // Check for cancellation before each expression
         {
            boost::mutex::scoped_lock lock(s_executionTrackingMutex);
            if (s_canceledTrackingIds.count(trackingId) > 0)
            {
               wasCanceled = true;
               s_canceledTrackingIds.erase(trackingId);
               error = Error(boost::system::errc::operation_canceled,
                            kExecutionCanceledError, ERROR_LOCATION);
               break;
            }

            // Stop if the deadline has passed, whether or not background
            // processing has noticed yet; it doesn't interrupt outside the
            // agent's code (e.g. during the boundary hook)
            if (s_currentDeadline.expired(std::chrono::steady_clock::now()))
            {
               error = Error(boost::system::errc::timed_out, timedOutMessage(timeout), ERROR_LOCATION);
               break;
            }
         }

         SEXP exprSEXP = VECTOR_ELT(parsedSEXP, i);
         SEXP evalResultSEXP = R_NilValue;

         // Store current expression index for error reporting
         currentExpressionIndex = i;

         // Evaluate this expression using our safe wrapper that catches errors and interrupts.
         // The result will be either:
         //   - A condition object (inherits "interrupt" or "error")
         //   - A list with $value and $visible (successful evaluation)
         //
         // IMPORTANT: Use addQuotedParam to prevent R from evaluating the
         // expression during argument passing. Without this, R evaluates exprSEXP
         // before passing it to the function, which breaks visibility detection
         // (all results become visible).
         // https://github.com/rstudio/rstudio/issues/17044
         Error callError;
         {
            AgentCodeScope agentCode;
            callError = r::exec::RFunction(".rs.chat.safeEval")
               .addQuotedParam(exprSEXP)
               .call(&evalResultSEXP, &protect);
         }

         // This should only fail if there's a problem calling the wrapper itself
         if (callError)
         {
            LOG_ERROR_MESSAGE("Failed to call .rs.chat.safeEval: " + callError.getMessage());
            error = callError;
            break;
         }

         if (evalResultSEXP == R_NilValue)
         {
            std::string errorMsg = ".rs.chat.safeEval returned NULL for expression " +
               std::to_string(i + 1) + " of " + std::to_string(numExpressions);
            LOG_ERROR_MESSAGE(errorMsg);
            error = Error(boost::system::errc::state_not_recoverable, errorMsg, ERROR_LOCATION);
            break;
         }

         // Check if the result is an interrupt or error condition
         // Treat both as regular errors: display them and stop executing further expressions,
         // but do not cancel the overall LLM/chat response.
         if (Rf_inherits(evalResultSEXP, "interrupt") || Rf_inherits(evalResultSEXP, "error"))
         {
            // Extract the error message using conditionMessage()
            std::string errorMsg = Rf_inherits(evalResultSEXP, "interrupt") 
               ? "Execution interrupted" 
               : "Error during evaluation";
            SEXP messageSEXP = R_NilValue;
            Error msgError = r::exec::RFunction("base:::conditionMessage")
               .addParam(evalResultSEXP)
               .call(&messageSEXP, &protect);

            if (!msgError && messageSEXP != R_NilValue &&
                TYPEOF(messageSEXP) == STRSXP && Rf_length(messageSEXP) > 0)
            {
               errorMsg = CHAR(STRING_ELT(messageSEXP, 0));
            }

            if (Rf_inherits(evalResultSEXP, "interrupt") && currentDeadlinePassed())
               errorMsg = timedOutMessage(timeout);

            SEXP conditionsSEXP = Rf_getAttrib(
               evalResultSEXP,
               Rf_install("assistant_conditions"));

            // NOTE: this prints warnings before the error text (which is
            // emitted after the loop), whereas the REPL prints the error
            // first and then "In addition: Warning messages:".
            if (!silentExecution)
               writeWarningMessages(conditionsSEXP);

            callExpressionBoundaryHook(activeExpressionBoundaryHook, exprSEXP, R_NilValue,
                                       false, false, evalResultSEXP, conditionsSEXP);

            error = Error(boost::system::errc::state_not_recoverable, errorMsg, ERROR_LOCATION);
            break;
         }

         // Successful evaluation - result should be a list with $value and $visible
         if (TYPEOF(evalResultSEXP) != VECSXP || Rf_length(evalResultSEXP) < 2)
         {
            std::string errorMsg = ".rs.chat.safeEval returned unexpected result type for expression " +
               std::to_string(i + 1) + " of " + std::to_string(numExpressions);
            LOG_ERROR_MESSAGE(errorMsg);
            error = Error(boost::system::errc::state_not_recoverable, errorMsg, ERROR_LOCATION);
            break;
         }

         // Extract result and visibility
         SEXP exprResult = VECTOR_ELT(evalResultSEXP, 0);
         SEXP visibleSEXP = VECTOR_ELT(evalResultSEXP, 1);
         SEXP conditionsSEXP = Rf_length(evalResultSEXP) >= 3
            ? VECTOR_ELT(evalResultSEXP, 2)
            : R_NilValue;

         // Validate visibility flag
         if (visibleSEXP == R_NilValue || TYPEOF(visibleSEXP) != LGLSXP ||
             Rf_length(visibleSEXP) == 0)
         {
            std::string visibilityErrorMsg = ".rs.chat.safeEval returned invalid visibility flag for expression " +
               std::to_string(i + 1) + " of " + std::to_string(numExpressions);
            LOG_ERROR_MESSAGE(visibilityErrorMsg);
            error = Error(boost::system::errc::state_not_recoverable, visibilityErrorMsg, ERROR_LOCATION);
            break;
         }

         int visibleValue = Rf_asLogical(visibleSEXP);
         if (visibleValue == NA_LOGICAL)
         {
            LOG_ERROR_MESSAGE(".rs.chat.safeEval returned NA for visibility flag, treating as FALSE for expression " +
               std::to_string(i + 1) + " of " + std::to_string(numExpressions));
            visibleValue = FALSE;
         }

         bool exprVisible = (visibleValue == TRUE);

         // Print visible results immediately (mimics REPL)
         if (exprVisible && !silentExecution)
         {
            Error printError;
            {
               AgentCodeScope agentCode;
               printError = r::exec::RFunction("print")
                  .addParam(exprResult)
                  .call();
            }

            if (printError && currentDeadlinePassed())
            {
               // The deadline interrupted the result's print method, which
               // is the agent's code too. Setting error ends the loop once
               // this expression's warnings and boundary hook are done.
               error = Error(boost::system::errc::timed_out, timedOutMessage(timeout), ERROR_LOCATION);
            }
            else if (printError)
            {
               // Print errors should be visible to users, not just logged
               std::string printErrorMsg = "Error printing result: " + printError.getMessage();
               LOG_ERROR_MESSAGE(printErrorMsg);

               // Also show to user via console (similar to how R handles print errors)
               std::string userMsg = "Warning: " + printErrorMsg + "\n";
               module_context::events().onConsoleOutput(
                  module_context::ConsoleOutputError, userMsg);
               module_context::consoleWriteError(userMsg);
            }
         }

         // Print deferred warnings after the expression's result (mimics REPL)
         if (!silentExecution)
            writeWarningMessages(conditionsSEXP);

         callExpressionBoundaryHook(activeExpressionBoundaryHook, exprSEXP, exprResult,
                                    true, exprVisible, R_NilValue, conditionsSEXP);
      }
   }

   // The deadline bounds the agent's code, not the reporting below. Once it
   // has raised an interrupt, drop whatever interrupt is still pending, which
   // would otherwise land on whatever R runs next, such as the user's next
   // command. AgentCodeScope has dropped any the deadline raised, so this is
   // an Escape or a cancel that came after the code stopped, which has
   // nothing left to stop.
   bool deadlineInterrupted = false;
   if (disarmExecutionDeadline(&deadlineInterrupted))
   {
      if (deadlineInterrupted)
         r::exec::setInterruptsPending(false);

      // timedOut tells the peer the code didn't finish, so code that did
      // finish before the deadline stopped anything isn't reported as timed
      // out (e.g. when the last expression caught the interrupt and went on
      // to finish). An error the agent's code turned the interrupt
      // into keeps its message. An error without a message is the interrupt
      // landing outside safeEval's handlers (e.g. right as a system() call
      // returns).
      if (error)
      {
         timedOut = true;

         // A cancel takes precedence over the deadline (see the response's
         // timedOut), so the error names the cancel, as it does for a
         // request canceled in the queue
         bool canceled = false;
         {
            boost::mutex::scoped_lock lock(s_executionTrackingMutex);
            canceled = s_canceledTrackingIds.count(trackingId) > 0;
         }

         if (canceled)
            error = Error(boost::system::errc::operation_canceled, kExecutionCanceledError, ERROR_LOCATION);
         else if (error.getMessage().empty())
            error = Error(boost::system::errc::timed_out, timedOutMessage(timeout), ERROR_LOCATION);
      }
   }

   // Handle parse/runtime errors
   // We need to both:
   // 1. Fire the onConsoleOutput signal so our callback can capture it
   // 2. Write to console UI via consoleWriteError for user visibility
   if (error)
   {
      std::string errorMsg = error.getMessage();

      // Add expression context for multi-statement code
      if (numExpressions > 1)
      {
         std::string contextPrefix = "Error in expression " +
            std::to_string(currentExpressionIndex + 1) + " of " +
            std::to_string(numExpressions);

         // Try to deparse the failing expression (only on error, avoids S4 issues for successful code)
         // If deparse fails (e.g., S4 objects like ggplot2), we just show expression number without text
         if (currentExpressionIndex >= 0 && parsedSEXP != R_NilValue &&
             TYPEOF(parsedSEXP) == EXPRSXP && currentExpressionIndex < Rf_length(parsedSEXP))
         {
            SEXP failedExprSEXP = VECTOR_ELT(parsedSEXP, currentExpressionIndex);
            SEXP deparsedSEXP = R_NilValue;

            // Try to deparse - if it fails, that's okay, we'll just skip the text.
            // IMPORTANT: Use addQuotedParam so the failing expression is not
            // re-evaluated during argument passing (see safeEval call above).
            Error deparseError = r::exec::RFunction("deparse")
               .addQuotedParam(failedExprSEXP)
               .addParam("width.cutoff", 80)
               .call(&deparsedSEXP, &protect);

            // Only include expression text if deparse succeeded
            if (!deparseError && deparsedSEXP != R_NilValue &&
                TYPEOF(deparsedSEXP) == STRSXP && Rf_length(deparsedSEXP) > 0)
            {
               std::string exprText = r::sexp::asString(deparsedSEXP);
               // Truncate if multi-line
               size_t newlinePos = exprText.find('\n');
               if (newlinePos != std::string::npos)
                  exprText = exprText.substr(0, newlinePos) + " ...";

               if (!exprText.empty())
                  contextPrefix += " (" + exprText + ")";
            }
         }

         contextPrefix += ": ";

         // Strip existing "Error: " or "Error in " prefix to avoid duplication
         if (errorMsg.find("Error: ") == 0)
            errorMsg = errorMsg.substr(7);
         else if (errorMsg.find("Error in ") == 0)
            errorMsg = errorMsg.substr(9);

         errorMsg = contextPrefix + errorMsg;
      }
      else
      {
         // Single expression - ensure consistent "Error: " prefix
         if (errorMsg.find("Error: ") != 0 && errorMsg.find("Error in ") != 0)
            errorMsg = "Error: " + errorMsg;
      }

      std::string errorOutput = errorMsg + "\n";

      // Fire signal first so callback captures it
      module_context::events().onConsoleOutput(
         module_context::ConsoleOutputError, errorOutput);

      if (!silentExecution)
      {
         // Send as kConsoleWritePendingError so the event queue's
         // annotateOutput() adds ANSI error highlighting (e.g. coloring the
         // "Error" prefix). Clear the agent flag so the event goes through the
         // plain string buffering path where annotation happens.
         module_context::setAgentExecuting(false);
         console_output::setPendingOutputType(console_output::PendingOutputTypeError);
         ClientEvent errorEvent(client_events::kConsoleWritePendingError, errorOutput);
         module_context::enqueClientEvent(errorEvent);
      }
   }

   // Close the agent output group started in echoSourceCode().
   // Clear the agent flag first so the group-end escape goes through the
   // plain string buffering path in the event queue, where it will also be
   // recorded in console actions (so the group close survives session reload).
   if (!silentExecution)
   {
      module_context::setAgentExecuting(false);
      module_context::consoleWriteOutput(kAnsiEscapeGroupEnd);
   }

   // NOTE: We no longer need to print results here because we print each visible
   // expression immediately as we evaluate them in the loop above. This mimics
   // REPL behavior where each line's visible result is printed before the next
   // line is evaluated.

   // Handle plots if requested
   // NOTE: This only captures the final plot state. If code creates multiple plots
   // (e.g., plot(1); plot(2)), only the last one is captured. This is a known
   // limitation compared to the previous evaluate-based approach which used new_device.
   json::Array plotsArray;

   // Replaying a plot takes time the request no longer has
   if (capturePlot && !timedOut)
   {
      // Use R helper for plot capture, passing the recorded plot from before
      // execution so it can detect if a NEW plot was created (vs. stale plot)
      r::sexp::Protect plotProtect;
      SEXP plotSEXP = R_NilValue;

      r::exec::RFunction captureFunc(".rs.chat.captureCurrentPlot");
      captureFunc.addParam("plotBefore", plotBeforeSEXP);
      Error plotError = captureFunc.call(&plotSEXP, &plotProtect);

      if (!plotError && plotSEXP != R_NilValue && r::sexp::isList(plotSEXP))
      {
         // Extract plot data from R list
         SEXP plotNames = Rf_getAttrib(plotSEXP, R_NamesSymbol);
         if (plotNames != R_NilValue)
         {
            json::Object plotObj;
            int plotLen = Rf_length(plotSEXP);

            for (int j = 0; j < plotLen; j++)
            {
               if (j < Rf_length(plotNames))
               {
                  std::string name = CHAR(STRING_ELT(plotNames, j));
                  SEXP valueSEXP = VECTOR_ELT(plotSEXP, j);

                  if (name == "data" && Rf_isString(valueSEXP) && Rf_length(valueSEXP) > 0)
                  {
                     plotObj["data"] = std::string(CHAR(STRING_ELT(valueSEXP, 0)));
                  }
                  else if (name == "mimeType" && Rf_isString(valueSEXP) && Rf_length(valueSEXP) > 0)
                  {
                     plotObj["mimeType"] = std::string(CHAR(STRING_ELT(valueSEXP, 0)));
                  }
                  else if (name == "width" && Rf_isInteger(valueSEXP) && Rf_length(valueSEXP) > 0)
                  {
                     plotObj["width"] = INTEGER(valueSEXP)[0];
                  }
                  else if (name == "height" && Rf_isInteger(valueSEXP) && Rf_length(valueSEXP) > 0)
                  {
                     plotObj["height"] = INTEGER(valueSEXP)[0];
                  }
               }
            }

            if (plotObj.hasMember("data"))
               plotsArray.push_back(plotObj);
         }
      }
      // Don't fail on plot errors - just continue without plots
   }

   // Flush any remaining buffered output
   // This queues final notifications to the global queue
   execContext.flushBuffers();

   // Synchronously drain THIS execution's notifications before final response
   // This guarantees correct ordering without sleeping or waiting for background processing
   // Handles concurrent executions correctly by only draining matching trackingId
   if (respond)
      drainNotificationQueueForExecution(ops, trackingId);
   else
      clearNotificationsForExecution(trackingId);

   // Disconnect context
   execContext.disconnect();

   // Check if this execution was canceled (handles R interrupts that don't go through C++ checks)
   // Do this BEFORE clearing the tracking ID
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      if (s_canceledTrackingIds.count(trackingId) > 0)
      {
         wasCanceled = true;
      }
   }

   // Clear tracking ID - execution complete
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);
      s_currentTrackingId.clear();
      s_currentDeadline = enclosingDeadline;
      // Also clean up from canceled set in case cancel arrived during execution
      s_canceledTrackingIds.erase(trackingId);
   }

   // Calculate execution time in milliseconds
   auto endTime = std::chrono::steady_clock::now();
   int executionTime = static_cast<int>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
         endTime - startTime).count());

   // Build response (same format as before)
   json::Object result;
   result["output"] = execContext.getOutput();
   result["error"] = execContext.getError();
   result["canceled"] = wasCanceled;

   // A cancel takes precedence over the deadline, as for a request canceled
   // in the queue, so a peer can treat the two flags as exclusive
   result["timedOut"] = timedOut && !wasCanceled;
   result["plots"] = plotsArray;
   result["executionTime"] = executionTime;

   // Unregister this execution - notifications after this point are stale
   unregisterActiveExecution(trackingId);

   // Not for a request already answered (see PendingExecutionRequest::answered)
   if (respond)
      sendJsonRpcResponse(ops, requestId, result);

   // Fire change detection event to trigger environment refresh. Interactive
   // executions mimic the REPL, which always reports ChangeSourceREPL after a
   // console turn (see SessionConsoleInput.cpp); that is what lets the Plots
   // pane activate when R drew a plot. Activation self-gates on actual
   // graphics-device changes (SessionPlots.cpp), so this is a no-op when
   // nothing was plotted. We cannot key off plotsArray here: it is only
   // populated when the caller requests capturePlot, yet an interactive
   // execution may produce a plot with capturePlot disabled (e.g. the Posit
   // Assistant's interleaved path, which captures plots through its own R-side
   // hook). Keying activation off whether this was a console-style turn is
   // correct regardless of how the caller captures plots. Silent setup/teardown
   // helpers are not REPL turns and must not activate the pane.
   module_context::ChangeSource changeSource = silentExecution
      ? module_context::ChangeSourceRPC
      : module_context::ChangeSourceREPL;
   module_context::events().onDetectChanges(changeSource);
}

void handleCancelExecution(const json::Object& params)
{
   DLOG("Handling runtime/cancelExecution notification");

   // Extract trackingId
   std::string trackingId;
   Error error = json::readObject(params, "trackingId", trackingId);

   if (error)
   {
      WLOG("runtime/cancelExecution: missing or invalid trackingId");
      return;
   }

   // Add to canceled set and check if currently executing
   bool shouldInterrupt = false;
   {
      boost::mutex::scoped_lock lock(s_executionTrackingMutex);

      // Always add to canceled set - handles pre-cancellation of queued requests
      s_canceledTrackingIds.insert(trackingId);

      // Check if this is currently executing
      shouldInterrupt = !s_currentTrackingId.empty() &&
                        s_currentTrackingId == trackingId;
   }

   // Clear any queued notifications for this canceled execution
   clearNotificationsForExecution(trackingId);

   if (shouldInterrupt)
   {
      // Set the interrupt flag - this will cause R to throw an interrupt condition
      r::exec::setInterruptsPending(true);
      DLOG("Set interrupt pending for trackingId: {}", trackingId);
   }
   else
   {
      // Not currently executing - pre-cancellation recorded for when it starts
      DLOG("Recorded pre-cancellation for trackingId: {}", trackingId);
   }
}

// ============================================================================
// Workspace File Content Handlers (for databot file operations)
// ============================================================================

// Map databot languageId values to RStudio document types
// Used by workspace/insertIntoNewFile to create documents with correct type
// NOTE: These values must match the constants in NewDocumentWithCodeEvent.java:
//   R_SCRIPT = "r_script", R_NOTEBOOK = "r_notebook", SQL = "sql"
// The GWT client defaults to R Markdown if the type doesn't match these constants.
std::string documentTypeFromLanguageId(const std::string& languageId)
{
   if (languageId == "r")
      return "r_script";  // Must match NewDocumentWithCodeEvent.R_SCRIPT
   else if (languageId == "python")
      return "python";
   else if (languageId == "sql")
      return "sql";
   else if (languageId == "markdown" || languageId == "rmd" || languageId == "rmarkdown")
      return "r_markdown";
   else if (languageId == "quarto" || languageId == "qmd")
      return "quarto_markdown";
   else if (languageId == "cpp" || languageId == "c++")
      return "cpp";
   else if (languageId == "javascript" || languageId == "js")
      return "js";
   else if (languageId == "shell" || languageId == "sh" || languageId == "bash")
      return "sh";
   else
      return "text";  // Default to plain text
}

// Convert file:// URI to file system path (cross-platform)
std::string uriToPath(const std::string& uri)
{
   std::string filePrefix("file://");
   if (uri.find(filePrefix) == 0)
   {
      // Windows uses file:/// for drive letters (e.g., file:///C:/path)
      // Unix/Mac use file:// (e.g., file:///path)
#ifdef _WIN32
      if (uri.find(filePrefix + "/") == 0)
         filePrefix = filePrefix + "/";
#endif

      std::string path = uri.substr(filePrefix.length());
      path = core::http::util::urlDecode(path);
      path = r::util::fixPath(path);  // Clean up double slashes

      return path;
   }

   // If no file:// prefix, assume it's already a path
   return uri;
}

// Find an open document by document ID
// Used for untitled documents which have no file path
boost::shared_ptr<source_database::SourceDocument> findOpenDocumentById(const std::string& docId)
{
   boost::shared_ptr<source_database::SourceDocument> pDoc(
      new source_database::SourceDocument());
   Error error = source_database::get(docId, pDoc);
   if (error)
   {
      WLOG("Failed to get document by ID {}: {}", docId, error.getMessage());
      return nullptr;
   }
   return pDoc;
}

// Find an open document by file path with proper alias/symlink handling
// Note: Untitled documents (never saved) cannot be matched by path
boost::shared_ptr<source_database::SourceDocument> findOpenDocument(const std::string& path)
{
   if (path.empty())
      return nullptr;  // Cannot match untitled documents by path

   // Method 1: Use source_database::getId() - fast, handles aliased paths
   // This converts the path to RStudio's internal aliased format and looks it up
   FilePath inputPath = module_context::resolveAliasedPath(path);
   std::string id;
   Error error = source_database::getId(inputPath, &id);
   if (!error)
   {
      boost::shared_ptr<source_database::SourceDocument> pDoc(
         new source_database::SourceDocument());
      error = source_database::get(id, pDoc);
      if (!error)
         return pDoc;
   }

   // Method 2: Fallback to path comparison
   // Handles: symlinks (when both exist), deleted files, path aliasing differences
   std::vector<boost::shared_ptr<source_database::SourceDocument>> docs;
   error = source_database::list(&docs);
   if (error)
   {
      WLOG("Failed to list source documents: {}", error.getMessage());
      return nullptr;
   }

   for (const auto& doc : docs)
   {
      if (doc->path().empty())
         continue;  // Skip untitled documents

      FilePath docPath = module_context::resolveAliasedPath(doc->path());

      // Try filesystem-aware comparison first (handles symlinks when both exist)
      if (inputPath.exists() && docPath.exists())
      {
         if (docPath.isEquivalentTo(inputPath))
            return doc;
      }
      else
      {
         // Fallback: string comparison of absolute paths
         // This works when file is open but deleted/moved on disk
         if (docPath.getAbsolutePath() == inputPath.getAbsolutePath())
            return doc;
      }
   }

   return nullptr;
}

// Resolve a URI to an open document and/or file path.
// For untitled: URIs, sets *pDoc and leaves *pPath empty.
// For file: URIs, sets *pPath and sets *pDoc if the file is open in the editor.
// Returns true on success; returns false and sends an error response on failure.
bool resolveDocumentUri(
   core::system::ProcessOperations& ops,
   const json::Value& requestId,
   const std::string& uri,
   boost::shared_ptr<source_database::SourceDocument>* pDoc,
   std::string* pPath)
{
   if (boost::starts_with(uri, "untitled:"))
   {
      std::string docId = uri.substr(9);  // Remove "untitled:" prefix
      *pDoc = findOpenDocumentById(docId);
      if (!*pDoc)
      {
         DLOG("Untitled document not found: {}", uri);
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Untitled document not found: " + uri);
         return false;
      }
      DLOG("Found untitled document by ID: {}", docId);
   }
   else
   {
      *pPath = uriToPath(uri);
      if (pPath->empty())
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid URI format: " + uri);
         return false;
      }
      *pDoc = findOpenDocument(*pPath);
   }
   return true;
}

// Send a save_document editor command to trigger a frontend save, which clears
// the dirty indicator and persists the buffer to disk.
void sendSaveDocumentCommand(const std::string& docId)
{
   json::Object eventData;
   eventData["type"] = "save_document";
   json::Object data;
   data["id"] = docId;
   eventData["data"] = data;
   ClientEvent event(client_events::kEditorCommand, eventData);
   module_context::enqueClientEvent(event);
}

// Save a dirty document's buffer contents to disk and update the source
// database, then notify the frontend to clear its dirty indicator via a
// "save_document" editor command. This mirrors the essential subset of
// SessionSource.cpp's saveDocumentCore for same-path saves.
Error saveDocumentToDisk(boost::shared_ptr<source_database::SourceDocument> pDoc)
{
   DLOG("Saving document to disk: {}", pDoc->path());

   std::string path = pDoc->path();
   FilePath fullDocPath = module_context::resolveAliasedPath(path);

   // Convert from UTF-8 to the document's encoding
   std::string encoded;
   Error error = r::util::iconvstr(pDoc->contents(),
                                   "UTF-8",
                                   pDoc->encoding(),
                                   false,
                                   &encoded);
   if (error)
   {
      // Retry with substitution on encoding failure
      error = r::util::iconvstr(pDoc->contents(),
                                "UTF-8",
                                pDoc->encoding(),
                                true,
                                &encoded);
      if (error)
         return error;

      module_context::consoleWriteError(
                       "Not all of the characters in " + path +
                       " could be encoded using " + pDoc->encoding() +
                       ". To save using a different encoding, choose \"File | "
                       "Save with Encoding...\" from the main menu.\n");
   }

   // Note whether the file existed prior to writing
   bool newFile = !fullDocPath.exists();

   // Write the encoded contents to disk
   error = core::writeStringToFile(fullDocPath, encoded,
                                   module_context::lineEndings(fullDocPath));
   if (error)
      return error;

   // Save the original UTF-8 contents before setPathAndContents replaces
   // them with what was read back from disk (which may differ after encoding
   // round-trip, e.g. substitution characters in non-UTF-8 files).
   std::string contents = pDoc->contents();

   // Update the source database entry's hash/timestamps
   error = pDoc->setPathAndContents(path);
   if (error)
      return error;

   // Mark the document as clean in the source database
   pDoc->setDirty(false);

   // Restore the original UTF-8 editor buffer so the source database stays
   // in sync with what the user sees in the editor (mirrors saveDocumentCore).
   pDoc->setContents(contents);

   // Enqueue file changed event if the directory isn't already monitored
   if (!module_context::isDirectoryMonitored(fullDocPath.getParent()))
   {
      using core::system::FileChangeEvent;
      FileChangeEvent changeEvent(newFile ? FileChangeEvent::FileAdded :
                                            FileChangeEvent::FileModified,
                                  FileInfo(fullDocPath));
      module_context::enqueFileChangedEvent(changeEvent);
   }

   // Notify other server modules of the file save
   module_context::events().onSourceEditorFileSaved(fullDocPath);

   // Persist to the source database and notify listeners
   error = source_database::put(pDoc);
   if (error)
      return error;

   source_database::events().onDocUpdated(pDoc);

   // Tell the frontend to save the document so it clears its dirty indicator.
   sendSaveDocumentCommand(pDoc->id());

   return Success();
}

// Read file content from editor buffer if open, otherwise from disk
// Handles aliased paths (~/file.R), symlinks, project-relative paths, and untitled documents
void handleReadFileContent(core::system::ProcessOperations& ops,
                           const json::Value& requestId,
                           const json::Object& params)
{
   DLOG("Handling workspace/readFileContent request");

   // Extract URI parameter
   std::string uri;
   Error error = json::readObject(params, "uri", uri);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: uri required");
      return;
   }

   boost::shared_ptr<source_database::SourceDocument> doc;
   std::string path;

   if (!resolveDocumentUri(ops, requestId, uri, &doc, &path))
      return;

   if (!doc)
   {
      // File not open in editor - read from disk
      std::string content;
      error = core::readStringFromFile(FilePath(path), &content);

      if (error)
      {
         if (isNotFoundError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "File not found: " + path);
         }
         else if (core::isFileInUseError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError, kFileInUseMessage + path);
         }
         else if (error.matches(boost::system::errc::permission_denied))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError, "Permission denied: " + path);
         }
         else
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError, "Failed to read file: " + path);
         }
         return;
      }

      json::Object result;
      result["content"] = content;
      result["isModified"] = false;

      DLOG("Read file content from disk: {}", path);
      sendJsonRpcResponse(ops, requestId, result);
      return;
   }

   // For dirty file-backed documents, save to disk so the on-disk file matches
   // the editor buffer before we report the contents to the chat backend.
   if (!doc->isUntitled() && doc->dirty())
   {
      Error saveError = saveDocumentToDisk(doc);
      if (saveError)
      {
         WLOG("Failed to save dirty document '{}' before read: {}",
              doc->path(), saveError.getMessage());
         sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
            "Cannot read file: the document has unsaved changes that "
            "could not be saved first. Error: " + saveError.getMessage());
         return;
      }
   }

   // Common logic for open documents (both untitled and file-based)
   json::Object result;
   result["content"] = doc->contents();
   result["isModified"] = doc->dirty();
   result["languageId"] = lsp::languageIdFromDocument(doc);

   // Set fileName for display purposes
   if (doc->isUntitled())
   {
      // Use tempName property if available (matches UI display like "Untitled1")
      result["tempName"] = doc->getProperty("tempName");
   }

   DLOG("Read file content from editor buffer (modified: {})", doc->dirty());

   sendJsonRpcResponse(ops, requestId, result);
}

// Write content to editor buffer if open, otherwise to disk
// Handles aliased paths (~/file.R), symlinks, project-relative paths, and untitled documents
void handleWriteFileContent(core::system::ProcessOperations& ops,
                            const json::Value& requestId,
                            const json::Object& params)
{
   DLOG("Handling workspace/writeFileContent request");

   // Extract parameters
   std::string uri;
   std::string content;
   Error error = json::readObject(params, "uri", uri);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: uri required");
      return;
   }

   error = json::readObject(params, "content", content);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: content required");
      return;
   }

   boost::shared_ptr<source_database::SourceDocument> doc;
   std::string path;

   if (!resolveDocumentUri(ops, requestId, uri, &doc, &path))
      return;

   json::Object result;

   if (doc)
   {
      // Compute replace range from OLD content (before mutation)
      std::string oldContent = doc->contents();
      std::vector<std::string> oldLines;
      boost::split(oldLines, oldContent, boost::is_any_of("\n"));
      int lastRow = static_cast<int>(oldLines.size()) - 1;
      int lastCol = oldLines.empty()
         ? 0
         : static_cast<int>(oldLines.back().length());

      // Build replace_ranges event (shared by both paths)
      json::Object replaceData;
      replaceData["id"] = doc->id();

      json::Array ranges;
      json::Array range;
      range.push_back(0);
      range.push_back(0);
      range.push_back(lastRow);
      range.push_back(lastCol);
      ranges.push_back(range);
      replaceData["ranges"] = ranges;

      json::Array text;
      text.push_back(content);
      replaceData["text"] = text;

      json::Object replaceEventData;
      replaceEventData["type"] = "replace_ranges";
      replaceEventData["data"] = replaceData;

      ClientEvent replaceEvent(
         client_events::kEditorCommand, replaceEventData);

      if (!doc->isUntitled())
      {
         // File-backed document: update buffer, sync to disk,
         // and clear dirty flag via saveDocumentToDisk.
         doc->setContents(content);

         // Enqueue replace_ranges first so the editor buffer
         // updates before the save_document command arrives.
         module_context::enqueClientEvent(replaceEvent);

         Error saveErr = saveDocumentToDisk(doc);
         if (saveErr)
         {
            // Editor already has new content; persist as dirty
            // so the source database matches what the user sees.
            doc->setDirty(true);
            Error putErr = source_database::put(doc);
            if (putErr)
            {
               LOG_ERROR(putErr);
               sendJsonRpcError(
                  ops, requestId, kJsonRpcInternalError,
                  "Failed to save to disk: " + saveErr.getMessage() +
                     "; failed to update source database: " +
                     putErr.getMessage());
               return;
            }
            source_database::events().onDocUpdated(doc);
            sendJsonRpcError(
               ops, requestId, kJsonRpcInternalError,
               "Failed to save to disk: " +
                  saveErr.getMessage());
            return;
         }
      }
      else
      {
         // Untitled document: no backing file to write.
         doc->setContents(content);
         doc->setDirty(true);

         Error putErr = source_database::put(doc);
         if (putErr)
         {
            LOG_ERROR(putErr);
            sendJsonRpcError(
               ops, requestId, kJsonRpcInternalError,
               "Failed to update source database: " +
                  putErr.getMessage());
            return;
         }

         source_database::events().onDocUpdated(doc);
         module_context::enqueClientEvent(replaceEvent);
      }

      result["success"] = true;
      if (doc->isUntitled())
         result["tempName"] = doc->getProperty("tempName");

      DLOG("Sent editor command to replace document content");
   }
   else
   {
      // File not open - write to disk (only for file:// URIs)
      if (path.empty())
      {
         // This shouldn't happen (untitled docs are always open or error earlier)
         sendJsonRpcError(ops, requestId, kJsonRpcInternalError, "Cannot write to disk: not a file URI");
         return;
      }

      error = core::writeStringToFile(FilePath(path), content);

      if (error)
      {
         if (core::isFileInUseError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             kFileInUseMessage + path);
         }
         else if (error.matches(boost::system::errc::permission_denied))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError, "Permission denied: " + path);
         }
         else if (isNotFoundError(error))
         {
            // Parent directory doesn't exist
            FilePath filePath(path);
            std::string parentDir = filePath.getParent().getAbsolutePath();
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                           "Directory does not exist: " + parentDir);
         }
         else
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError, "Failed to write file: " + path);
         }
         return;
      }

      result["success"] = true;

      DLOG("Wrote file content to disk: {}", path);
   }

   sendJsonRpcResponse(ops, requestId, result);
}

// Find all non-overlapping byte offsets of 'needle' in 'haystack'.
// Returns offsets in ascending order.
std::vector<std::size_t> findAllOccurrences(
   const std::string& haystack,
   const std::string& needle)
{
   std::vector<std::size_t> offsets;
   std::size_t pos = 0;
   while (pos < haystack.size())
   {
      pos = haystack.find(needle, pos);
      if (pos == std::string::npos)
         break;
      offsets.push_back(pos);
      pos += needle.size();
   }
   return offsets;
}

// Convert a byte offset within LF-normalized UTF-8 content to a 0-based
// (row, col) pair. Column is measured in Unicode code points (matching
// Ace editor's character-based positioning) rather than bytes.
std::pair<int, int> offsetToRowCol(
   const std::string& content,
   std::size_t offset)
{
   int row = 0;
   std::size_t lineStart = 0;
   for (std::size_t i = 0; i < offset && i < content.size(); ++i)
   {
      if (content[i] == '\n')
      {
         ++row;
         lineStart = i + 1;
      }
   }
   std::string linePrefix = content.substr(lineStart, offset - lineStart);
   size_t col = 0;
   Error error = string_utils::utf8Distance(
      linePrefix.begin(), linePrefix.end(), &col);
   if (error)
   {
      // Fall back to byte length for invalid UTF-8
      col = linePrefix.size();
   }
   return std::make_pair(row, static_cast<int>(col));
}

// Edit content in editor buffer if open, otherwise on disk.
// Performs targeted search-and-replace with undo support.
void handleEditFileContent(core::system::ProcessOperations& ops,
                           const json::Value& requestId,
                           const json::Object& params)
{
   DLOG("Handling workspace/editFileContent request");

   // Extract required parameters
   std::string uri;
   Error error = json::readObject(params, "uri", uri);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid params: uri required");
      return;
   }

   std::string oldString;
   error = json::readObject(params, "oldString", oldString);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid params: oldString required");
      return;
   }

   std::string newString;
   error = json::readObject(params, "newString", newString);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid params: newString required");
      return;
   }

   if (oldString.empty())
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid params: oldString must not be empty");
      return;
   }

   // Optional replaceAll (default false)
   bool replaceAll = false;
   json::readObject(params, "replaceAll", replaceAll);

   // Resolve the URI to an open document and/or a file path
   boost::shared_ptr<source_database::SourceDocument> doc;
   std::string path;

   if (!resolveDocumentUri(ops, requestId, uri, &doc, &path))
      return;

   // Label used in error messages
   std::string label = path.empty() ? uri : path;

   json::Object result;

   if (doc)
   {
      // Document is open in the editor
      std::string content = doc->contents();

      std::vector<std::size_t> offsets =
         findAllOccurrences(content, oldString);

      if (offsets.empty())
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                          "oldString not found in file: " + label);
         return;
      }

      if (offsets.size() > 1 && !replaceAll)
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
            "oldString is ambiguous: found " +
            std::to_string(offsets.size()) +
            " occurrences. Set replaceAll to true or provide "
            "a more specific string.");
         return;
      }

      int occurrences = static_cast<int>(offsets.size());

      // Build replacement ranges (for the editor event)
      json::Array ranges;
      for (std::size_t i = 0; i < offsets.size(); ++i)
      {
         auto start = offsetToRowCol(content, offsets[i]);
         auto end = offsetToRowCol(
            content, offsets[i] + oldString.size());

         json::Array range;
         range.push_back(start.first);
         range.push_back(start.second);
         range.push_back(end.first);
         range.push_back(end.second);
         ranges.push_back(range);
      }

      // Build new content by replacing in reverse offset order
      // so earlier offsets stay valid
      std::string newContent = content;
      for (int i = static_cast<int>(offsets.size()) - 1; i >= 0; --i)
      {
         newContent.replace(
            offsets[i], oldString.size(), newString);
      }

      // Build the replace_ranges editor event
      json::Object replaceData;
      replaceData["id"] = doc->id();
      replaceData["ranges"] = ranges;

      json::Array text;
      text.push_back(newString);
      replaceData["text"] = text;

      json::Object replaceEventData;
      replaceEventData["type"] = "replace_ranges";
      replaceEventData["data"] = replaceData;

      ClientEvent replaceEvent(
         client_events::kEditorCommand, replaceEventData);

      if (!doc->isUntitled())
      {
         // File-backed document: update buffer, sync to disk,
         // and clear dirty flag via saveDocumentToDisk.
         doc->setContents(newContent);

         // Enqueue replace_ranges first so the editor buffer
         // updates before the save_document command arrives.
         module_context::enqueClientEvent(replaceEvent);

         Error saveErr = saveDocumentToDisk(doc);
         if (saveErr)
         {
            // Editor already has new content; persist as dirty
            // so the source database matches what the user sees.
            doc->setDirty(true);
            Error putErr = source_database::put(doc);
            if (putErr)
            {
               LOG_ERROR(putErr);
               sendJsonRpcError(
                  ops, requestId, kJsonRpcInternalError,
                  "Failed to save to disk: " +
                     saveErr.getMessage() +
                     "; failed to update source database: " +
                     putErr.getMessage());
               return;
            }
            source_database::events().onDocUpdated(doc);
            sendJsonRpcError(
               ops, requestId, kJsonRpcInternalError,
               "Failed to save to disk: " +
                  saveErr.getMessage());
            return;
         }
      }
      else
      {
         // Untitled document: no backing file to write.
         doc->setContents(newContent);
         doc->setDirty(true);

         Error putErr = source_database::put(doc);
         if (putErr)
         {
            LOG_ERROR(putErr);
            sendJsonRpcError(
               ops, requestId, kJsonRpcInternalError,
               "Failed to update source database: " +
                  putErr.getMessage());
            return;
         }

         source_database::events().onDocUpdated(doc);
         module_context::enqueClientEvent(replaceEvent);
      }

      result["success"] = true;
      result["occurrences"] = occurrences;
      if (doc->isUntitled())
         result["tempName"] = doc->getProperty("tempName");

      DLOG("Edited document content ({} occurrences replaced)", occurrences);
   }
   else
   {
      // File not open in editor - edit on disk
      if (path.empty())
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                          "Cannot edit: not a file URI");
         return;
      }

      std::string content;
      error = core::readStringFromFile(
         FilePath(path), &content,
         string_utils::LineEndingPosix);

      if (error)
      {
         if (isNotFoundError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                             "File not found: " + path);
         }
         else if (core::isFileInUseError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             kFileInUseMessage + path);
         }
         else if (error.matches(boost::system::errc::permission_denied))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             "Permission denied: " + path);
         }
         else
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             "Failed to read file: " + path);
         }
         return;
      }

      std::vector<std::size_t> offsets =
         findAllOccurrences(content, oldString);

      if (offsets.empty())
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                          "oldString not found in file: " + path);
         return;
      }

      if (offsets.size() > 1 && !replaceAll)
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
            "oldString is ambiguous: found " +
            std::to_string(offsets.size()) +
            " occurrences. Set replaceAll to true or provide "
            "a more specific string.");
         return;
      }

      int occurrences = static_cast<int>(offsets.size());

      // Build new content by replacing in reverse offset order
      std::string newContent = content;
      for (int i = static_cast<int>(offsets.size()) - 1; i >= 0; --i)
      {
         newContent.replace(
            offsets[i], oldString.size(), newString);
      }

      // Write back with original line ending style
      error = core::writeStringToFile(
         FilePath(path), newContent,
         module_context::lineEndings(FilePath(path)));

      if (error)
      {
         if (core::isFileInUseError(error))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             kFileInUseMessage + path);
         }
         else if (error.matches(boost::system::errc::permission_denied))
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             "Permission denied: " + path);
         }
         else if (isNotFoundError(error))
         {
            FilePath filePath(path);
            std::string parentDir =
               filePath.getParent().getAbsolutePath();
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             "Directory does not exist: " + parentDir);
         }
         else
         {
            sendJsonRpcError(ops, requestId, kJsonRpcInternalError,
                             "Failed to write file: " + path);
         }
         return;
      }

      result["success"] = true;
      result["occurrences"] = occurrences;

      DLOG("Edited file on disk ({} occurrences replaced): {}",
           occurrences, path);
   }

   sendJsonRpcResponse(ops, requestId, result);
}

void handleInsertIntoNewFile(core::system::ProcessOperations& ops,
                             const json::Value& requestId,
                             const json::Object& params)
{
   DLOG("Handling workspace/insertIntoNewFile request");

   // Extract parameters
   std::string languageId;
   std::string content;

   Error error = json::readObject(params, "languageId", languageId);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: languageId required");
      return;
   }

   error = json::readObject(params, "content", content);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: content required");
      return;
   }

   // Map languageId to RStudio document type
   std::string documentType = documentTypeFromLanguageId(languageId);

   // Build event data for kNewDocumentWithCode
   json::Object eventData;
   eventData["type"] = documentType;
   eventData["code"] = content;
   eventData["row"] = 0;      // Position cursor at start
   eventData["column"] = 0;
   eventData["execute"] = false;  // Don't auto-execute

   // Fire client event to create new document
   ClientEvent event(client_events::kNewDocumentWithCode, eventData);
   module_context::enqueClientEvent(event);

   // Return success
   json::Object result;
   result["success"] = true;

   DLOG("Created new {} document with {} bytes of content", documentType, content.size());
   sendJsonRpcResponse(ops, requestId, result);
}

void handleInsertAtCursor(core::system::ProcessOperations& ops,
                          const json::Value& requestId,
                          const json::Object& params)
{
   DLOG("Handling workspace/insertAtCursor request");

   // Extract content parameter
   std::string content;
   Error error = json::readObject(params, "content", content);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: content required");
      return;
   }

   // Check if we have a focused document
   if (s_focusedDocumentId.empty())
   {
      DLOG("No focused document for insertAtCursor");
      json::Object result;
      result["success"] = false;
      sendJsonRpcResponse(ops, requestId, result);
      return;
   }

   // Verify the document still exists in the source database
   auto pDoc = boost::make_shared<source_database::SourceDocument>();
   error = source_database::get(s_focusedDocumentId, pDoc);
   if (error)
   {
      DLOG("Focused document {} no longer exists", s_focusedDocumentId);
      // Clear the stale ID
      s_focusedDocumentId.clear();
      json::Object result;
      result["success"] = false;
      sendJsonRpcResponse(ops, requestId, result);
      return;
   }

   // Validate document is a text-editable type (not a data viewer, profiler, etc.)
   // Non-text document types don't have text editors that support cursor insertion.
   // These types use non-text EditingTargets on the GWT side (e.g., DataEditingTarget,
   // ProfilerEditingTarget) which don't have DocDisplay/insertCode support.
   // The type IDs match the FileType.getTypeId() values from GWT FileType classes.
   std::string docType = pDoc->type();
   if (docType == "r_dataframe" ||     // DataFrameType - data viewer (View())
       docType == "r_prof" ||           // ProfilerType - profiler results
       docType == "object_explorer" ||  // ObjectExplorerFileType - object explorer
       docType == "urlcontent" ||       // UrlContentType - URL content viewer
       docType == "r_code_browser")     // CodeBrowserType - read-only code browser
   {
      DLOG("Document {} is a non-text type ({}), cannot insert at cursor",
           s_focusedDocumentId, docType);
      json::Object result;
      result["success"] = false;
      sendJsonRpcResponse(ops, requestId, result);
      return;
   }

   // Build editor command event data for insert_at_cursor
   json::Object eventData;
   eventData["type"] = "insert_at_cursor";

   json::Object data;
   data["id"] = s_focusedDocumentId;
   data["content"] = content;
   eventData["data"] = data;

   // Fire client event to insert at cursor
   ClientEvent event(client_events::kEditorCommand, eventData);
   module_context::enqueClientEvent(event);

   // Return success
   json::Object result;
   result["success"] = true;

   DLOG("Sent insert_at_cursor command for document {} with {} bytes",
        s_focusedDocumentId, content.size());
   sendJsonRpcResponse(ops, requestId, result);
}

void handleOpenDocument(core::system::ProcessOperations& ops,
                        const json::Value& requestId,
                        const json::Object& params)
{
   DLOG("Handling ui/openDocument request");

   // Extract path parameter
   std::string path;
   Error error = json::readObject(params, "path", path);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: path required");
      return;
   }

   // Convert URI to path if needed (handles file:// URIs)
   std::string filePath = uriToPath(path);

   if (filePath.empty())
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid path: " + path);
      return;
   }

   // Resolve aliased paths (e.g., ~/file.R). We intentionally do not check for
   // existence here -- callers may legitimately ask to open a path that does
   // not yet exist (the editor will create a new buffer).
   FilePath resolvedPath = module_context::resolveAliasedPath(filePath);

   // Optional 1-based line number; default of -1 disables line positioning
   int line = -1;
   auto lineIt = params.find("line");
   if (lineIt != params.end())
   {
      const json::Value& lineValue = (*lineIt).getValue();
      if (!lineValue.isInt() || lineValue.getInt() < 1)
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                          "Invalid params: line must be a positive integer");
         return;
      }
      line = lineValue.getInt();
   }

   // Open the file in the editor (editFile expects a 1-based line number; any
   // negative value skips line positioning)
   module_context::editFile(resolvedPath, line);

   // Return success
   json::Object result;
   result["success"] = true;

   if (line > 0)
      DLOG("Opened document: {} (line={})", resolvedPath.getAbsolutePath(), line);
   else
      DLOG("Opened document: {}", resolvedPath.getAbsolutePath());
   sendJsonRpcResponse(ops, requestId, result);
}

void handleRevealInFilesPane(core::system::ProcessOperations& ops,
                             const json::Value& requestId,
                             const json::Object& params)
{
   DLOG("Handling ui/revealInFilesPane request");

   // Extract path parameter
   std::string path;
   Error error = json::readObject(params, "path", path);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid params: path required");
      return;
   }

   // Convert URI to path if needed (handles file:// URIs)
   std::string filePath = uriToPath(path);

   if (filePath.empty())
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams, "Invalid path: " + path);
      return;
   }

   // Resolve aliased paths (e.g., ~/folder). Unlike ui/openDocument, reveal
   // requires an existing target -- we cannot navigate the Files pane to a
   // path that is not on disk.
   FilePath resolvedPath = module_context::resolveAliasedPath(filePath);

   if (!resolvedPath.exists())
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Path does not exist: " + path);
      return;
   }

   // If the path points to a file, reveal its parent directory in the Files pane
   FilePath dirPath = resolvedPath.isDirectory() ? resolvedPath : resolvedPath.getParent();

   // Fire a directory_navigate client event with activate=true to bring the
   // Files pane to the front
   json::Object eventData;
   eventData["directory"] = module_context::createAliasedPath(dirPath);
   eventData["activate"] = true;
   ClientEvent event(client_events::kDirectoryNavigate, eventData);
   module_context::enqueClientEvent(event);

   // Return success
   json::Object result;
   result["success"] = true;

   DLOG("Revealed in Files pane: {}", dirPath.getAbsolutePath());
   sendJsonRpcResponse(ops, requestId, result);
}

void handlePreviewUrl(core::system::ProcessOperations& ops,
                      const json::Value& requestId,
                      const json::Object& params)
{
   DLOG("Handling ui/previewUrl request");

   // Extract url parameter
   std::string url;
   Error error = json::readObject(params, "url", url);
   if (error)
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid params: url required");
      return;
   }

   if (!chat::constants::isValidPreviewUrlScheme(url))
   {
      sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                       "Invalid url: only http and https schemes are supported");
      return;
   }

   // Optional height parameter: 0 = no change, -1 = maximize, positive = pixels.
   int height = 0;
   auto heightIt = params.find("height");
   if (heightIt != params.end())
   {
      const json::Value& heightValue = (*heightIt).getValue();
      if (!heightValue.isInt())
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                          "Invalid params: height must be an integer");
         return;
      }
      if (!chat::constants::isValidPreviewUrlHeight(heightValue.getInt()))
      {
         sendJsonRpcError(ops, requestId, kJsonRpcInvalidParams,
                          "Invalid params: height must be -1, 0, or a positive integer");
         return;
      }
      height = heightValue.getInt();
   }

   // Navigate the Viewer pane. module_context::viewer() handles server-mode
   // port mapping and fires kViewerNavigate.
   module_context::viewer(url, height);

   // Return success
   json::Object result;
   result["success"] = true;

   // Log the URL with query/fragment redacted -- URLs from assistant tool
   // calls can include access tokens or other secrets in the query string.
   auto queryPos = url.find_first_of("?#");
   std::string urlForLog = (queryPos == std::string::npos)
                              ? url
                              : url.substr(0, queryPos) + "...";
   DLOG("Previewing url in viewer pane: {} (height={})", urlForLog, height);
   sendJsonRpcResponse(ops, requestId, result);
}

void handleCheckForUpdates(core::system::ProcessOperations& ops,
                           const json::Value& requestId)
{
   DLOG("Handling ui/checkForUpdates request");

   // Managed mode drops the capability from the handshake, so a well-behaved
   // peer never sends this. Refuse anyway, and refuse as "method not found" to
   // match what the handshake advertised.
   if (isInstallationManaged())
   {
      WLOG("Refusing ui/checkForUpdates: Posit Assistant installation is "
           "administrator-managed");
      sendJsonRpcError(ops, requestId, kJsonRpcMethodNotFound,
                       "Method not found");
      return;
   }

   // This handler is a thin trigger: it does not perform the check itself. It
   // fires a client event that runs the frontend "Check for Posit Assistant
   // updates" command flow, which drives the check via the chat_check_for_updates
   // RPC (whose manifest download and version comparison run in C++, elsewhere in
   // this file) and shows the result dialogs. Advertised via rstudioCapabilities()
   // so Posit Assistant can decide whether to surface this option.
   ClientEvent event(client_events::kChatCheckForUpdates);
   module_context::enqueClientEvent(event);

   // success here means the request was accepted and the event enqueued, not
   // that the check has run.
   json::Object result;
   result["success"] = true;
   sendJsonRpcResponse(ops, requestId, result);
}

void handleGetProtocolVersion(core::system::ProcessOperations& ops,
                               const json::Value& requestId,
                               const json::Object& params)
{
   DLOG("Handling protocol/getVersion request");

   // Extract client info for debugging (optional fields)
   std::string clientProtocolVersion;
   std::string clientVersion;

   json::readObject(params, "clientProtocolVersion", clientProtocolVersion);
   json::readObject(params, "clientVersion", clientVersion);

   DLOG("Client protocol version: {}, client version: {}",
        clientProtocolVersion.empty() ? "unknown" : clientProtocolVersion,
        clientVersion.empty() ? "unknown" : clientVersion);

   // Store the client version for later retrieval via chat_get_version RPC
   s_positAssistantVersion = clientVersion.empty() ? "unknown" : clientVersion;

   // Read optional capabilities from the peer
   json::Array peerCaps;
   Error error = json::readObject(params, "capabilities", peerCaps);
   if (!error && peerCaps.getSize() > 0)
   {
      s_peerSentCapabilities = true;
      s_peerCapabilities.clear();
      for (const json::Value& cap : peerCaps)
      {
         if (cap.isString())
            s_peerCapabilities.insert(cap.getString());
      }
      DLOG("Peer sent {} capabilities", s_peerCapabilities.size());
   }
   else
   {
      // Peer did not send capabilities -- assume full compatibility
      s_peerSentCapabilities = false;
      s_peerCapabilities.clear();
      DLOG("Peer did not send capabilities, assuming full compatibility");
   }

   // Build response with RStudio's own capabilities
   json::Object result;
   result["protocolVersion"] = kProtocolVersion;
   result["rstudioVersion"] = std::string(RSTUDIO_VERSION);

   // Dropping ui/checkForUpdates in managed mode makes Posit Assistant hide its
   // own update entry, through the capability negotiation that already exists.
   std::vector<std::string> caps =
      chat_constants::negotiatedCapabilities(isInstallationManaged());
   json::Array capsArray;
   for (const std::string& cap : caps)
   {
      capsArray.push_back(cap);
   }
   result["capabilities"] = capsArray;

   sendJsonRpcResponse(ops, requestId, result);

   onHandshakeComplete(ops);
}

void handleGetConsoleContent(core::system::ProcessOperations& ops,
                             const json::Value& requestId,
                             const json::Object& params)
{
   DLOG("Handling runtime/getConsoleContent request");

   // Extract parameters with defaults
   int limit = 50;
   int offset = 0;
   bool fromBottom = true;
   int maxChars = 8000;

   json::readObject(params, "limit", limit);
   json::readObject(params, "offset", offset);
   json::readObject(params, "fromBottom", fromBottom);
   json::readObject(params, "maxChars", maxChars);

   // Get console lines from the console actions buffer
   std::vector<std::string> lines =
       r::session::consoleActions().getConsoleLines(limit, offset, fromBottom, maxChars);

   // Build response
   json::Array linesArray;
   for (const std::string& line : lines)
   {
      linesArray.push_back(line);
   }

   json::Object result;
   result["lines"] = linesArray;

   sendJsonRpcResponse(ops, requestId, result);
}

void handleRequest(core::system::ProcessOperations& ops,
                   const std::string& method,
                   const json::Value& requestId,
                   const json::Object& params)
{
   if (method == "runtime/getActiveSession")
   {
      handleGetActiveSession(ops, requestId);
   }
   else if (method == "runtime/getDetailedContext")
   {
      handleGetDetailedContext(ops, requestId);
   }
   else if (method == "runtime/executeCode")
   {
      handleExecuteCode(ops, requestId, params);
   }
   else if (method == "runtime/getConsoleContent")
   {
      handleGetConsoleContent(ops, requestId, params);
   }
   else if (method == "protocol/getVersion")
   {
      handleGetProtocolVersion(ops, requestId, params);
   }
   else if (method == "workspace/readFileContent")
   {
      handleReadFileContent(ops, requestId, params);
   }
   else if (method == "workspace/writeFileContent")
   {
      handleWriteFileContent(ops, requestId, params);
   }
   else if (method == "workspace/editFileContent")
   {
      handleEditFileContent(ops, requestId, params);
   }
   else if (method == "workspace/insertIntoNewFile")
   {
      handleInsertIntoNewFile(ops, requestId, params);
   }
   else if (method == "workspace/insertAtCursor")
   {
      handleInsertAtCursor(ops, requestId, params);
   }
   else if (method == "ui/openDocument")
   {
      handleOpenDocument(ops, requestId, params);
   }
   else if (method == "ui/revealInFilesPane")
   {
      handleRevealInFilesPane(ops, requestId, params);
   }
   else if (method == "ui/previewUrl")
   {
      handlePreviewUrl(ops, requestId, params);
   }
   else if (method == "ui/checkForUpdates")
   {
      handleCheckForUpdates(ops, requestId);
   }
   else
   {
      // Unknown method - send JSON-RPC error response
      WLOG("Unknown JSON-RPC request method: {}", method);
      sendJsonRpcError(ops, requestId, kJsonRpcMethodNotFound, "Method not found");
   }
}

// ============================================================================
// JSON-RPC Message Processing
// ============================================================================

void processBackendMessage(core::system::ProcessOperations& ops,
                           const json::Value& message)
{
   if (!message.isObject())
   {
      WLOG("Invalid JSON-RPC message: not an object");
      return;
   }

   json::Object messageObj = message.getObject();

   // Check for method field (indicates notification or request)
   std::string method;
   Error error = json::readObject(messageObj, "method", method);
   if (!error)  // Success - method field is present
   {
      // This is a notification or request from backend
      json::Object params;
      json::readObject(messageObj, "params", params);

      // Check for 'id' field to distinguish request from notification
      // Per JSON-RPC 2.0 spec:
      // - Request: has 'id' field (value can be string, number, or null)
      // - Notification: 'id' field is absent entirely
      // The VALUE of id doesn't matter - only its presence/absence
      auto it = messageObj.find("id");
      if (it != messageObj.end())
      {
         // 'id' field EXISTS - this is a REQUEST (even if value is null)
         json::Value requestId = messageObj["id"];
         handleRequest(ops, method, requestId, params);
      }
      else
      {
         // 'id' field ABSENT - this is a NOTIFICATION
         handleNotification(method, params);
      }
   }
   else
   {
      // No method field - this would be a response to a request we sent (future implementation)
      if (chatLogLevel() >= 2)
         DLOG("Received response from backend (not yet handled)");
   }
}

void handleLoggerLog(const json::Object& params)
{
   std::string level;
   std::string message;

   if (json::readObject(params, "level", level))  // Returns error if missing
   {
      WLOG("logger/log notification missing 'level' field");
      return;
   }

   if (json::readObject(params, "message", message))  // Returns error if missing
   {
      WLOG("logger/log notification missing 'message' field");
      return;
   }

   // Filter backend logs based on minimum level setting
   if (getLogLevelPriority(level) < getLogLevelPriority(getBackendMinLogLevel()))
   {
      // This log level is below the threshold, skip it
      return;
   }

   // Map backend log levels to RStudio logging macros
   // Use "ai" prefix and include level to distinguish backend logs
   std::string prefixedMessage = fmt::format("[ai] [{}] {}", level, message);

   if (level == "trace")
   {
      TLOG("{}", prefixedMessage);
   }
   else if (level == "debug")
   {
      DLOG("{}", prefixedMessage);
   }
   else if (level == "info")
   {
      ILOG("{}", prefixedMessage);
   }
   else if (level == "warn")
   {
      WLOG("{}", prefixedMessage);
   }
   else if (level == "error")
   {
      ELOG("{}", prefixedMessage);
   }
   else if (level == "fatal")
   {
      ELOG("{}", prefixedMessage);
   }
   else
   {
      // Unknown levels are treated as high priority (see getLogLevelPriority),
      // so log them as errors to ensure visibility
      ELOG("[ai] [{}] {}", level, message);
   }
}

void handleUIShowMessage(const json::Object& params)
{
   std::string type;
   std::string message;

   if (json::readObject(params, "type", type))
   {
      WLOG("ui/showMessage notification missing 'type' field");
      return;
   }

   if (json::readObject(params, "message", message))
   {
      WLOG("ui/showMessage notification missing 'message' field");
      return;
   }

   // Map type string to MessageDisplay constants (MSG_INFO=1, MSG_WARNING=2, MSG_ERROR=3)
   int messageType;
   if (type == "info")
      messageType = 1;  // MSG_INFO
   else if (type == "warning")
      messageType = 2;  // MSG_WARNING
   else if (type == "error")
      messageType = 3;  // MSG_ERROR
   else
   {
      WLOG("ui/showMessage: unknown type '{}'", type);
      return;
   }

   // Show dialog with hardcoded caption per spec
   module_context::showMessage(messageType, "Posit Assistant", message);
}

void handleSetBusyStatus(const json::Object& params)
{
   bool busy = false;
   Error error = json::readObject(params, "busy", busy);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   // Update our tracking flag
   s_chatBusy = busy;

   // Log for debugging (using chat-specific logging infrastructure)
   DLOG("Chat backend busy status: {}", busy ? "busy" : "idle");
}

void onProjectOptionsUpdated()
{
   // Update internal cache of project options
   if (projects::projectContext().hasProject())
   {
      Error error = projects::projectContext().readAssistantOptions(&s_chatProjectOptions);
      if (error)
         LOG_ERROR(error);
   }
}

void onBackgroundProcessing(bool isIdle)
{
   checkExecutionDeadline();
   checkRequestsBlockedByUserCode(isIdle);

   std::vector<PendingNotification> toProcess;

   // Phase 1: Extract notifications to process (hold lock briefly)
   {
      boost::mutex::scoped_lock lock(s_notificationQueueMutex);

      while (!s_notificationQueue.empty())
      {
         PendingNotification notif = s_notificationQueue.front();
         s_notificationQueue.pop();

         // Only send notifications for active executions
         if (s_activeTrackingIds.find(notif.trackingId) != s_activeTrackingIds.end())
         {
            toProcess.push_back(notif);
         }
         // Notifications for inactive executions are dropped (completed/canceled)
      }
   }

   // Phase 2: Send notifications (no lock held, no race condition)
   for (const auto& notif : toProcess)
   {
      // Check if ops still valid (backend may have died)
      auto ops = notif.weakOps.lock();
      if (ops)
      {
         sendStreamingOutput(*ops, notif.trackingId, notif.type, notif.content);
      }
      // If ops expired, notification is dropped (backend dead)
   }
}

// ============================================================================
// Update Management
// ============================================================================

// Structure to hold update check state.
//
// The pending-update fields (updateAvailable, reinstallAvailable, isDowngrade,
// newVersion, downloadUrl, expectedSha256) mirror throttle::PendingUpdate, which carries
// them across a throttled skip in resolveWithoutManifestFetch(). Keep the two
// field sets in sync: a field added here that isn't carried there would be
// silently dropped on a skip (the regression #18014 fixed).
struct UpdateState
{
   bool updateAvailable;
   // The installed version is the one the manifest offers, and a fresh copy of
   // it would be what this session runs. newVersion, downloadUrl and
   // expectedSha256 then describe the installed version.
   bool reinstallAvailable;
   bool isDowngrade;
   bool noCompatibleVersion;
   bool unsupportedInstalledVersion;
   bool unsupportedProtocol;
   bool manifestUnavailable;
   // Whether the manifest entry for our protocol opts into the bring-your-own-key
   // provider set (its "providers" array contains "byok"), used to vary the
   // not-installed view's copy.
   bool additionalProvidersAvailable;
   std::string currentVersion;
   std::string newVersion;
   std::string downloadUrl;
   std::string expectedSha256;
   std::string errorMessage;

   // Installation status tracking
   enum class Status
   {
      Idle,
      Downloading,
      Installing,
      Complete,
      Error
   };
   Status installStatus;
   std::string installMessage;

   UpdateState()
      : updateAvailable(false),
        reinstallAvailable(false),
        isDowngrade(false),
        noCompatibleVersion(false),
        unsupportedInstalledVersion(false),
        unsupportedProtocol(false),
        manifestUnavailable(false),
        additionalProvidersAvailable(false),
        installStatus(Status::Idle)
   {
   }
};

// Global update state; mutex-guarded for cross-thread reads. Intentionally
// leaked, defensively -- see the note above the execution-tracking state
// (#18318)
UpdateState& s_updateState = make_leaked<UpdateState>();
boost::mutex& s_updateStateMutex = make_leaked<boost::mutex>();

// Posit Assistant manifest endpoints (prod + opt-in test manifest).
const char* const kManifestUrl     = "https://cdn.posit.co/posit-ai/manifest.json";
const char* const kManifestTestUrl = "https://cdn.posit.co/posit-ai/manifest-test.json";

// Whether Posit Assistant is opted into the pre-release (test) manifest, via
// either the command-line/session option or the user preference.
bool isUsingTestManifest()
{
   return options().positAssistantTestManifest() ||
          prefs::userPrefs().positAssistantTestManifest();
}

// Wall-clock bound for a manifest fetch; a stalled child is terminated and the
// check fails (manifestUnavailable) after this long.
const int kManifestDeadlineSeconds = 30;

// Single-flight state for manifest update checks. All access happens on the main
// thread, so no lock is needed here (s_updateState keeps its own mutex for
// cross-thread reads): the two RPC handlers are not offlineable (so they run on
// the main thread), the scheduled startup and deadline work run on the main
// thread, and the async subprocess completion is explicitly marshalled onto the
// main thread by fetchManifestAsync -- its process callbacks can otherwise fire
// on the offline-service background thread while R is busy.
// s_pendingCompletions holds the actions to run once the in-flight check
// finishes (each RPC caller queues one).
bool s_checkInProgress = false;
std::vector<boost::function<void()>> s_pendingCompletions;

// Reset single-flight state and run queued completions. Swap first so a completion
// that kicks a fresh check sees a clean queue. Main-thread only.
void drainPendingCompletions()
{
   s_checkInProgress = false;
   std::vector<boost::function<void()>> completions;
   completions.swap(s_pendingCompletions);
   for (boost::function<void()>& completion : completions)
      completion();
}

// Defined further below (after the manifest parse/check helpers); forward-declared
// here so onDeferredInit's startup kickoff can reference startUpdateCheck.
void startUpdateCheck(bool force, boost::function<void()> onComplete);
void onUpdateCheckComplete(const Error& fetchError, const json::Object& manifest);

// Automation-only override for chatCheckForUpdates. When set (via the
// chat_set_update_check_override RPC), the next chatCheckForUpdates returns
// this object verbatim instead of running an actual manifest fetch + parse,
// then the override is consumed (cleared) so a forgotten clear in a test's
// afterEach doesn't bleed forced results into unrelated subsequent checks.
// Lets Playwright tests deterministically exercise each blocking branch
// (manifest unavailable, unsupported protocol, version-* etc.) without
// faking HTTP responses -- the GWT RPC layer treats Playwright route.fulfill
// responses as status 0 in dev-mode Electron, so an in-rsession override
// is the only path that actually reaches ChatPresenter's blocking-state
// callbacks.
// intentionally leaked (see s_updateState above)
boost::optional<json::Object>& s_updateCheckOverride = make_leaked<boost::optional<json::Object>>();
boost::mutex& s_updateCheckOverrideMutex = make_leaked<boost::mutex>();

// Validate that a URL uses HTTPS protocol
bool isHttpsUrl(const std::string& url)
{
   return boost::starts_with(url, "https://");
}

#ifndef NDEBUG
// DEBUG builds only: read a local manifest file (RSTUDIO_CHAT_DEBUG_MANIFEST)
// for testing. Returns Success() and populates *pManifest, or an error.
Error readDebugManifest(const std::string& debugManifestPath, json::Object* pManifest)
{
   // Validate path ends with manifest.json
   if (!boost::algorithm::ends_with(debugManifestPath, "manifest.json"))
   {
      return systemError(
         boost::system::errc::invalid_argument,
         "RSTUDIO_CHAT_DEBUG_MANIFEST must end with 'manifest.json': " + debugManifestPath,
         ERROR_LOCATION);
   }

   FilePath debugManifestFile(debugManifestPath);
   if (!debugManifestFile.exists())
   {
      return systemError(
         boost::system::errc::no_such_file_or_directory,
         "Debug manifest file not found: " + debugManifestPath,
         ERROR_LOCATION);
   }

   DLOG("DEBUG: Using local manifest file: {}", debugManifestPath);

   std::string manifestContent;
   Error error = core::readStringFromFile(debugManifestFile, &manifestContent);
   if (error)
   {
      WLOG("Failed to read debug manifest file: {}", error.getMessage());
      return error;
   }

   json::Value manifestValue;
   if (manifestValue.parse(manifestContent))
   {
      WLOG("Failed to parse debug manifest JSON");
      return systemError(boost::system::errc::protocol_error,
                         "Invalid JSON in debug manifest", ERROR_LOCATION);
   }

   if (!manifestValue.isObject())
   {
      return systemError(boost::system::errc::protocol_error,
                         "Debug manifest must be a JSON object", ERROR_LOCATION);
   }

   *pManifest = manifestValue.getObject();
   DLOG("Successfully loaded and parsed debug manifest");
   return Success();
}
#endif

// Collects a manifest-download subprocess's stdout/stderr and reports a
// ProcessResult to a completion callback. Mirrors AsyncDownloadFile
// (SessionAsyncDownloadFile.cpp), but is local so the child can run --vanilla
// (clean stdout) with injected download.file.* options for proxy parity
// (see .rs.chat.manifestDownloadCommand).
class ManifestDownload : public async_r::AsyncRProcess
{
public:
   explicit ManifestDownload(
      const boost::function<void(const core::system::ProcessResult&)>& onCompleted)
      : onCompleted_(onCompleted)
   {
   }

   void onStdout(const std::string& output) override { stdOut_ += output; }
   void onStderr(const std::string& output) override { stdErr_ += output; }

   void onCompleted(int exitStatus) override
   {
      core::system::ProcessResult result;
      result.exitStatus = exitStatus;
      result.stdOut = stdOut_;
      result.stdErr = stdErr_;
      onCompleted_(result);
   }

private:
   std::string stdOut_;
   std::string stdErr_;
   boost::function<void(const core::system::ProcessResult&)> onCompleted_;
};

// Fetch the manifest off the main thread via an async R subprocess. onReady runs
// on the main thread with either an error (mapped to manifestUnavailable
// upstream) or the parsed manifest object. Running the download in a child
// process -- so rsession never reads its own temp file -- is what eliminates the
// Windows ERROR_SHARING_VIOLATION (#17891).
void fetchManifestAsync(
   const boost::function<void(const Error&, const json::Object&)>& onReady)
{
#ifndef NDEBUG
   std::string debugManifestPath = core::system::getenv("RSTUDIO_CHAT_DEBUG_MANIFEST");
   if (!debugManifestPath.empty())
   {
      json::Object manifest;
      Error error = readDebugManifest(debugManifestPath, &manifest);
      onReady(error, manifest);
      return;
   }
#endif

   // Get download URI; use test manifest when opted in.
   std::string url = isUsingTestManifest() ? kManifestTestUrl : kManifestUrl;
   DLOG("Fetching manifest from: {}", url);

   // Build the child command in the parent session so the --vanilla child
   // reproduces the parent's resolved download.file.method/extra and timeout.
   // --vanilla implies --no-environ, so the child does not itself re-read
   // .Renviron; proxy config still applies because the child inherits the parent's
   // process environment (the parent read .Renviron at startup) and the
   // method/extra options are injected explicitly into the command.
   std::string command;
   Error error = r::exec::RFunction(".rs.chat.manifestDownloadCommand", url).call(&command);
   if (error)
   {
      onReady(error, json::Object());
      return;
   }

   // Single-completion guard shared by the normal completion and the deadline.
   // The AsyncRProcess completion can fire on the offline-service background
   // thread (processSupervisor().poll() runs there while R occupies the main
   // thread), so pDone is claimed atomically the instant either event occurs.
   // Claiming before we schedule means a subprocess that finishes before the
   // deadline always wins, even if R stays busy and the main thread only drains
   // both scheduled tasks (the deadline and this completion) afterwards -- the
   // deadline's complete() then no-ops instead of overwriting a real result with a
   // timeout. The winner's body is marshalled onto the main thread so onReady ->
   // onUpdateCheckComplete (and any queued completions it runs, e.g. performInstall,
   // which execute R) never touch the single-flight state off-thread.
   // executeOnMainThread runs inline when already on the main thread (the deadline
   // path below), so it adds no latency there.
   boost::shared_ptr<std::atomic<bool>> pDone =
      boost::make_shared<std::atomic<bool>>(false);
   boost::function<void(const core::system::ProcessResult&)> complete =
      [onReady, pDone](const core::system::ProcessResult& result)
      {
         if (pDone->exchange(true))
            return;
         module_context::executeOnMainThread([onReady, result]()
         {
            json::Object manifest;
            Error err = integrity::manifestFromDownloadResult(result, &manifest);
            onReady(err, manifest);
         });
      };

   // Trim the child's startup to the packages the download command actually uses.
   // download.file lives in utils; everything else in the command (options,
   // tempfile, readLines, cat) is base. --vanilla still loads R's full default
   // package set; forcing R_DEFAULT_PACKAGES=utils skips the rest of it
   // (methods/stats/graphics/grDevices/datasets) -- the bulk of cold R
   // startup -- cutting spawn latency
   // (the dominant cost of this fetch -- the manifest itself is tiny).
   core::system::Options childEnv;
   core::system::setenv(&childEnv, "R_DEFAULT_PACKAGES", "utils");

   boost::shared_ptr<ManifestDownload> pProc =
      boost::make_shared<ManifestDownload>(complete);
   pProc->start(command.c_str(), childEnv, FilePath(), async_r::R_PROCESS_VANILLA);

   // Deadline (bounded by main-thread availability: like the completion, it fires
   // when the main thread next services its scheduled-work queue, so a main thread
   // wedged in a long synchronous R computation defers both -- no worse than the
   // old in-process download). terminate() only sends a soft interrupt, so a child
   // wedged in DNS/connect may not die promptly. complete() no-ops if the fetch
   // already finished (pDone claimed); otherwise it resolves the waiting callers
   // with a timeout (bounding how long they wait) and frees the single-flight,
   // then we best-effort terminate the child; its eventual onCompleted re-enters
   // complete() and no-ops.
   //
   // Intentional tradeoff: a wedged child can briefly outlive the deadline, so a
   // retry in that window could spawn a second fetch. This is bounded and
   // acceptable -- the manifest check is infrequent and user-paced (not auto-
   // retried), and a stuck child self-exits when the OS DNS lookup / download
   // timeout gives up (~tens of seconds). Holding the single-flight until the
   // child exited was tried, but created a worse failure mode (callers arriving
   // after the deadline could hang until the child died), so freeing the
   // single-flight at the deadline is preferred.
   boost::weak_ptr<ManifestDownload> wProc(pProc);
   module_context::scheduleDelayedWork(
      boost::posix_time::seconds(kManifestDeadlineSeconds),
      [wProc, complete]()
      {
         core::system::ProcessResult timeout;
         timeout.exitStatus = 1;
         timeout.stdErr = "manifest download timed out";
         complete(timeout);
         if (boost::shared_ptr<ManifestDownload> pClient = wProc.lock())
         {
            if (pClient->isRunning())
               pClient->terminate();
         }
      },
      false);  // not idleOnly: fire even while R is busy (not only when idle)
}

// Show warning bar when Posit Assistant is using the test manifest.
void showTestManifestWarning()
{
   json::Object msgJson;
   msgJson["severe"] = false;
   msgJson["message"] =
      "Posit Assistant is using the pre-release (test) manifest. "
      "Do not use for production work.";
   ClientEvent event(client_events::kShowWarningBar, msgJson);
   module_context::enqueClientEvent(event);
}

// Fire the test-manifest warning bar from onClientInit rather than
// onDeferredInit. onClientInit runs at the tail of every client_init handler,
// past the point where a re-join clears pending startup events
// (SessionClientInit.cpp), so the banner is enqueued after any such clear and
// reliably reaches the client. Enqueuing it from onDeferredInit instead loses
// it to an intermittent startup race: if an unlucky request order flips the
// session-initialized flag before client_init runs, client_init treats itself
// as a re-join and clears the just-enqueued banner (rstudio/rstudio#18166).
void onClientInit()
{
   // Only warn about the test manifest when Posit Assistant is actually
   // available and this session would use a manifest at all; a build without
   // Posit Assistant, one where an administrator disabled it, and one where
   // installation is administrator-managed all never fetch one, so the banner
   // would be misleading.
   if (isPositAssistantEnabledByAdmin() && !isInstallationManaged() &&
       isUsingTestManifest())
   {
      showTestManifestWarning();
   }
}

void onDeferredInit(bool)
{
   // Kick off the startup manifest check, deferred off the critical startup
   // path. The fetch is async, but spawning the --vanilla child R process still
   // has a cost (process creation + R DLL load, often AV-scanned on Windows), so
   // we wait for an idle moment rather than spawning it during session startup.
   // Guarded by isPositAssistantWanted() so non-PAI sessions never spawn the fetch.
   if (isPositAssistantWanted())
   {
      module_context::scheduleDelayedWork(
         boost::posix_time::seconds(1),
         []() { startUpdateCheck(false, boost::function<void()>()); },
         true);  // idleOnly: run after R becomes idle (post client attach)
   }
}

// Constraints from the manifest's "unsupported" object. Versions below
// minimumPackageVersion or listed in packageVersions are blocked, as are
// listed protocol versions.
struct UnsupportedInfo
{
   std::string minimumPackageVersion;
   std::vector<std::string> packageVersions;
   std::vector<std::string> protocols;
};

// Parse the optional "unsupported" object from the manifest.
// Returns Success() if the key is absent (backwards compat) or parsed OK.
// Returns an error if the field is present but malformed in a way that
// would prevent reliable unsupported-version checks.
Error getUnsupportedInfo(
    const json::Object& manifest,
    UnsupportedInfo* pInfo)
{
   json::Object::Iterator it = manifest.find("unsupported");
   if (it == manifest.end())
      return Success();

   if (!(*it).getValue().isObject())
   {
      return systemError(
         boost::system::errc::invalid_argument,
         "Manifest 'unsupported' field is not an object",
         ERROR_LOCATION);
   }

   json::Object obj = (*it).getValue().getObject();

   // minimumPackageVersion (optional string, must be valid semver if present)
   json::Object::Iterator minIt = obj.find("minimumPackageVersion");
   if (minIt != obj.end())
   {
      if (!(*minIt).getValue().isString())
      {
         return systemError(
            boost::system::errc::invalid_argument,
            "Manifest 'unsupported.minimumPackageVersion' is not a string",
            ERROR_LOCATION);
      }

      std::string minVersion = (*minIt).getValue().getString();
      SemanticVersion parsed;
      if (!parsed.parse(minVersion))
      {
         return systemError(
            boost::system::errc::invalid_argument,
            "Manifest 'unsupported.minimumPackageVersion' is not valid semver: " +
               minVersion,
            ERROR_LOCATION);
      }
      pInfo->minimumPackageVersion = minVersion;
   }

   // packageVersions (optional array of strings)
   json::Object::Iterator pvIt = obj.find("packageVersions");
   if (pvIt != obj.end())
   {
      if (!(*pvIt).getValue().isArray())
      {
         return systemError(
            boost::system::errc::invalid_argument,
            "Manifest 'unsupported.packageVersions' is not an array",
            ERROR_LOCATION);
      }

      json::Array arr = (*pvIt).getValue().getArray();
      for (const json::Value& val : arr)
      {
         if (val.isString())
            pInfo->packageVersions.push_back(val.getString());
         else
            WLOG("Skipping non-string entry in unsupported.packageVersions");
      }
   }

   // protocols (optional array of strings)
   json::Object::Iterator prIt = obj.find("protocols");
   if (prIt != obj.end())
   {
      if (!(*prIt).getValue().isArray())
      {
         return systemError(
            boost::system::errc::invalid_argument,
            "Manifest 'unsupported.protocols' is not an array",
            ERROR_LOCATION);
      }

      json::Array arr = (*prIt).getValue().getArray();
      for (const json::Value& val : arr)
      {
         if (val.isString())
            pInfo->protocols.push_back(val.getString());
         else
            WLOG("Skipping non-string entry in unsupported.protocols");
      }
   }

   return Success();
}

// Check if the installed version is unsupported per the manifest.
// Returns false for empty/"0.0.0" (not installed yet).
bool isVersionUnsupported(
    const std::string& version,
    const UnsupportedInfo& info)
{
   if (version.empty() || version == "0.0.0")
      return false;

   // Check explicit blocklist (exact string match, so pre-release suffixes
   // like "1.2.3-beta1" must be listed individually)
   for (const std::string& blocked : info.packageVersions)
   {
      if (version == blocked)
         return true;
   }

   // Check minimum version (minimumPackageVersion is validated as parseable
   // semver by getUnsupportedInfo, so parse failure here means the installed
   // version has an unusual format — fail closed to be safe)
   if (!info.minimumPackageVersion.empty())
   {
      SemanticVersion installed, minimum;
      if (!installed.parse(version))
      {
         WLOG("Failed to parse installed version '{}' for unsupported check, "
              "treating as unsupported", version);
         return true;
      }

      if (!minimum.parse(info.minimumPackageVersion))
      {
         // Should not happen since getUnsupportedInfo validates this
         WLOG("Failed to parse minimumPackageVersion '{}', "
              "treating as unsupported", info.minimumPackageVersion);
         return true;
      }

      if (installed < minimum)
      {
         return true;
      }
   }

   return false;
}

// Check if the current protocol version is unsupported
bool isProtocolUnsupported(const UnsupportedInfo& info)
{
   for (const std::string& protocol : info.protocols)
   {
      if (protocol == kProtocolVersion)
         return true;
   }
   return false;
}

// Check if the installed package's protocol version differs from expected.
// Returns false when nothing is installed (version "0.0.0").
bool hasProtocolMismatch(const std::string& installedVersion)
{
   if (installedVersion == "0.0.0")
      return false;

   std::string installedProto = getInstalledProtocolVersion();
   bool mismatch = installedProto.empty() ||
                   installedProto != kProtocolVersion;
   if (mismatch)
   {
      DLOG("Protocol mismatch: installed='{}', expected='{}'",
           installedProto.empty() ? "(legacy)" : installedProto,
           kProtocolVersion);
   }
   return mismatch;
}

// Compare semantic versions and determine if installation is needed
// Returns true if versions differ, enabling both upgrades (available > installed)
// and downgrades (available < installed) when RStudio version changes
// Returns false if versions are identical or if either version fails to parse
bool shouldInstallVersion(
    const std::string& installedVersion,
    const std::string& availableVersion)
{
   SemanticVersion installed, available;

   if (!installed.parse(installedVersion))
   {
      WLOG("Failed to parse installed version: {}", installedVersion);
      return false;
   }

   if (!available.parse(availableVersion))
   {
      WLOG("Failed to parse available version: {}", availableVersion);
      return false;
   }

   return available != installed;
}

// Returns true if the available version is older than the installed version.
// Callers should only invoke this after shouldInstallVersion() has confirmed
// the versions differ and parse cleanly; on parse failure this returns false
// so the caller falls back to the standard "update available" wording.
bool isVersionDowngrade(
    const std::string& installedVersion,
    const std::string& availableVersion)
{
   SemanticVersion installed, available;
   if (!installed.parse(installedVersion) || !available.parse(availableVersion))
   {
      WLOG("Version parse failed in isVersionDowngrade: {} -> {}",
           installedVersion, availableVersion);
      return false;
   }
   return available < installed;
}

// Calls one of the .rs.chat helpers built on .rs.chat.failureReason, which
// return "" on success or the reason the operation failed.
Error callReportingFailure(r::exec::RFunction& function)
{
   std::string reason;
   Error error = function.call(&reason);
   if (!error && !reason.empty())
      error = systemError(boost::system::errc::io_error, reason, ERROR_LOCATION);
   return error;
}

// Download package to temp directory
Error downloadPackage(const std::string& url, const FilePath& destPath)
{
   if (!isHttpsUrl(url))
   {
      WLOG("Package download URL must use HTTPS, rejecting: {}", url);
      return systemError(boost::system::errc::protocol_error,
                        "Package download URL must use HTTPS protocol",
                        ERROR_LOCATION);
   }

   DLOG("Downloading package from: {} to: {}", url, destPath.getAbsolutePath());

   // Download through .rs.chat.downloadPackage rather than calling
   // download.file() directly: download.file() reports why a transfer failed in a
   // warning rather than in the error, and some methods report a failure only as
   // a non-zero return status, so the helper folds the warnings and the status
   // into the reason it returns ("" when the download succeeded). The helper also
   // owns the transfer timeout and leaves the download method to the user/admin's
   // download.file.* options.
   r::exec::RFunction download(".rs.chat.downloadPackage");
   download.addParam("url", url);
   download.addParam("destfile", destPath);
   Error error = callReportingFailure(download);
   if (error)
   {
      WLOG("Failed to download package: {}", core::errorDescription(error));
      return error;
   }

   // Verify file exists and has content
   if (!destPath.exists() || destPath.getSize() == 0)
   {
      return systemError(boost::system::errc::io_error,
                        "Downloaded file is empty or missing",
                        ERROR_LOCATION);
   }

   DLOG("Successfully downloaded package ({} bytes)", destPath.getSize());
   return Success();
}



// Publish a downloaded package as an install slot and select it for the
// protocol it serves. No existing installation is modified: the package is
// extracted into a staging directory no other session can name, and reaches a
// slot name only once extraction has finished and allocateSlot() has verified
// the result, so a torn install never exists under a resolvable name.
Error installPackage(const FilePath& packagePath,
                     const std::string& expectedVersion,
                     chat_slots::SlotPolicy policy)
{
   FilePath storageDir = positAiStorageDir();
   FilePath slotsDir = chat_slots::versionsDir(storageDir);

   Error error = slotsDir.ensureDirectory();
   if (error)
   {
      WLOG("Failed to create {}: {}", slotsDir.getAbsolutePath(), error.getMessage());
      return error;
   }

   FilePath stagingDir;
   error = chat_slots::prepareStagingDir(
      slotsDir, core::system::getHostname(), &stagingDir);
   if (error)
   {
      WLOG("Failed to create staging directory: {}", error.getMessage());
      return error;
   }

   // The staging directory is this call's own, so a failure below abandons
   // nothing another session could be using; leaving it would add an
   // orphaned tree under pai/versions on every retry of the same update.
   auto discardStaging = [&stagingDir](const Error& cause)
   {
      Error removeError = stagingDir.removeIfExists();
      if (removeError)
      {
         WLOG("Could not remove staging directory {}: {}",
              stagingDir.getAbsolutePath(), removeError.getMessage());
      }
      return cause;
   };

   DLOG("Extracting package {} to {}",
        packagePath.getAbsolutePath(), stagingDir.getAbsolutePath());

   r::exec::RFunction extract(".rs.chat.extractPackage");
   extract.addParam("zipfile", packagePath);
   extract.addParam("exdir", stagingDir);
   error = callReportingFailure(extract);
   if (error)
   {
      WLOG("Failed to extract package: {}", core::errorDescription(error));
      return discardStaging(error);
   }

   // The archive was SHA-256 checked against the manifest entry chosen for
   // this protocol, so a package declaring something else is mis-published
   // rather than corrupt, and would be offered again on every check.
   error = verifyDeclaredIdentity(stagingDir, expectedVersion, kProtocolVersion);
   if (error)
      return discardStaging(error);

   FilePath slotDir;
   error = chat_slots::allocateSlot(stagingDir, policy, &slotDir);
   if (error)
   {
      WLOG("Failed to publish install slot: {}", error.getMessage());
      return discardStaging(error);
   }

   // The published slot declares what the staged package did: on a lost rename
   // race allocateSlot() adopts an existing slot only when its version and
   // protocol match the staged one, and only when the policy allows it.
   error = chat_selector::selectSlot(storageDir, kProtocolVersion, slotDir.getFilename());
   if (error)
   {
      WLOG("Failed to select slot {}: {}",
           slotDir.getFilename(), error.getMessage());
      return error;
   }

   DLOG("Installed Posit Assistant {} (protocol {}) as slot {}",
        expectedVersion, kProtocolVersion, slotDir.getFilename());

   return Success();
}

// Runs on the main thread (fetchManifestAsync marshals the subprocess completion
// there) once a manifest fetch completes (success or failure). Computes the new
// update state from the manifest, writes s_updateState in one atomic locked update
// (no reset-at-start window), stops the agent when the installed version/protocol
// is unsupported or the manifest is unavailable, then drains any queued
// single-flight completions.
void onUpdateCheckComplete(const Error& fetchError, const json::Object& manifest)
{
   std::string installedVersion = getInstalledVersion();
   if (installedVersion.empty())
   {
      DLOG("No installation found, checking for initial install");
      installedVersion = "0.0.0";
   }

   // Check-related fields, computed into locals and written once at the end so a
   // concurrent reader never sees a half-updated (reset) state.
   bool manifestUnavailable = false;
   std::string errorMessage;
   bool unsupportedProtocol = false;
   bool unsupportedInstalledVersion = false;
   bool noCompatibleVersion = false;
   bool additionalProvidersAvailable = false;
   bool updateAvailable = false;
   bool reinstallAvailable = false;
   bool isDowngrade = false;
   std::string newVersion;
   std::string downloadUrl;
   std::string expectedSha256;
   // Staged on the success path (authoritative record from buildSuccessOutcome).
   // Left unset on every other exit, so finish() falls back to preserve-and-bump.
   boost::optional<ManifestCheckRecord> recordToWrite;

   // Apply the computed state + side effects, then drain waiters. Runs on exactly
   // one exit path.
   auto finish = [&]()
   {
      {
         boost::mutex::scoped_lock lock(s_updateStateMutex);
         s_updateState.currentVersion = installedVersion;
         s_updateState.manifestUnavailable = manifestUnavailable;
         s_updateState.errorMessage = errorMessage;
         s_updateState.unsupportedProtocol = unsupportedProtocol;
         s_updateState.unsupportedInstalledVersion = unsupportedInstalledVersion;
         s_updateState.noCompatibleVersion = noCompatibleVersion;
         s_updateState.additionalProvidersAvailable = additionalProvidersAvailable;
         s_updateState.updateAvailable = updateAvailable;
         s_updateState.reinstallAvailable = reinstallAvailable;
         s_updateState.isDowngrade = isDowngrade;
         s_updateState.newVersion = newVersion;
         s_updateState.downloadUrl = downloadUrl;
         s_updateState.expectedSha256 = expectedSha256;
      }

      // Non-blocking: this runs inline within a process-supervisor poll (the
      // manifest fetch completion is delivered on the main thread), so a
      // synchronous stop would block for its full timeout under the poll
      // re-entrancy guard -- stalling the chat_check_for_updates RPC and the
      // "Checking for Posit Assistant installation..." UI for ~10s.
      if (manifestUnavailable || isPositAssistantUnsupported())
         assistant::requestAgentStop();

      // Persist the attempt. The success path stages an authoritative record;
      // every other exit leaves it unset and we preserve-and-bump (only a success
      // may set or clear the persisted block). Every real attempt bumps the
      // timestamp, so a bad manifest cannot bypass the throttle.
      boost::optional<ManifestCheckRecord> prior =
         throttle::readManifestCheckRecord(throttle::manifestCheckStatePath());
      ManifestCheckRecord record = throttle::recordToPersist(
         recordToWrite, prior, std::time(nullptr), RSTUDIO_VERSION);
      Error writeError = throttle::writeManifestCheckRecord(
         throttle::manifestCheckStatePath(), record);
      if (writeError)
         WLOG("Failed to persist manifest-check record: {}", writeError.getMessage());

      drainPendingCompletions();
   };

   if (fetchError)
   {
      WLOG("Failed to download manifest: {}", core::errorDescription(fetchError));

      bool isInstalled = (installedVersion != "0.0.0");
      bool protocolMismatch = hasProtocolMismatch(installedVersion);
      if (isInstalled && !protocolMismatch)
      {
         // Compatible install present: use it, surface no error. Reapply any
         // persisted (manifest-only) unsupported block so a known-bad version
         // stays blocked across the failure.
         boost::optional<ManifestCheckRecord> prior =
            throttle::readManifestCheckRecord(throttle::manifestCheckStatePath());
         if (prior)
         {
            ResolvedBlock block = throttle::resolvePersistedBlock(
               *prior, installedVersion, kProtocolVersion);
            unsupportedInstalledVersion = block.unsupportedInstalledVersion;
            unsupportedProtocol = block.unsupportedProtocol;
         }
      }
      else
      {
         // Not installed, or protocol mismatch: cannot proceed -> block.
         manifestUnavailable = true;
         errorMessage = core::errorDescription(fetchError);
      }

      // recordToWrite stays unset -> finish() preserve-and-bumps the timestamp.
      finish();
      return;
   }

   // Parse the optional "unsupported" constraints; malformed -> fail closed.
   UnsupportedInfo unsupportedInfo;
   Error error = getUnsupportedInfo(manifest, &unsupportedInfo);
   if (error)
   {
      WLOG("Failed to parse unsupported info (blocking Posit Assistant): {}",
           core::errorDescription(error));
      manifestUnavailable = true;
      errorMessage = core::errorDescription(error);
      finish();
      return;
   }

   // Protocol mismatch (file I/O, no lock held).
   bool protocolMismatch = hasProtocolMismatch(installedVersion);
   unsupportedProtocol = isProtocolUnsupported(unsupportedInfo);
   bool versionUnsupported = isVersionUnsupported(installedVersion, unsupportedInfo);

   // Split the live composite (for s_updateState) from the manifest-only record
   // (persisted). The local protocol mismatch contributes to the live flag but is
   // never persisted -- it is recomputed locally, and the reapply paths run only
   // when there is no current mismatch. The manifest fetch succeeded, so this is
   // the authoritative result for every remaining exit (including no-compatible-
   // version): stage it now.
   SuccessOutcome outcome = throttle::buildSuccessOutcome(
      std::time(nullptr), installedVersion, kProtocolVersion,
      versionUnsupported, protocolMismatch, unsupportedProtocol);
   unsupportedInstalledVersion = outcome.liveUnsupportedInstalledVersion;
   recordToWrite = outcome.record;
   DLOG("Unsupported check: protocol={}, installedVersion={}",
        unsupportedProtocol, unsupportedInstalledVersion);

   // Get package info for our protocol version.
   std::string packageVersion;
   std::string pkgDownloadUrl;
   std::string sha256;
   std::vector<std::string> providers;
   error = integrity::getPackageInfoFromManifest(
      manifest, kProtocolVersion, &packageVersion, &pkgDownloadUrl, &sha256,
      &providers);
   if (error)
   {
      WLOG("Failed to get package info from manifest: {}", error.getMessage());

      // Protocol version not in manifest: only block if there's no installed
      // version to fall back on. Other errors leave the installed version
      // running (updateAvailable stays false).
      if (error.matches(boost::system::errc::protocol_not_supported) &&
          installedVersion == "0.0.0")
      {
         noCompatibleVersion = true;
      }
      finish();
      return;
   }

   // When the manifest opts this build into the bring-your-own-key provider set,
   // the not-installed view appends a sentence about it.
   additionalProvidersAvailable = integrity::advertisesByokProvider(providers);

   // Compare versions - offer install if versions differ (upgrade or downgrade).
   if (shouldInstallVersion(installedVersion, packageVersion))
   {
      // Don't offer an update if the available version is also unsupported.
      if (isVersionUnsupported(packageVersion, unsupportedInfo))
      {
         WLOG("Available version {} is also unsupported (minimum: {}), "
              "no compatible version available",
              packageVersion, unsupportedInfo.minimumPackageVersion);
         noCompatibleVersion = true;
      }
      else if (!userInstallWouldBeSelected(packageVersion))
      {
         // The install would land in the user data directory, but a newer
         // administrator-installed or bundled copy would still be selected
         // over it, so the offer could never be satisfied: the prompt would
         // return on every check.
         DLOG("Not offering {}: a read-only installation would still be "
              "selected over it", packageVersion);
      }
      else
      {
         isDowngrade = isVersionDowngrade(installedVersion, packageVersion);
         DLOG("{} available: {} -> {}",
              isDowngrade ? "Downgrade" : "Update", installedVersion, packageVersion);
         updateAvailable = true;
         newVersion = packageVersion;
         downloadUrl = pkgDownloadUrl;
         expectedSha256 = sha256;
      }
   }
   else
   {
      DLOG("No update needed (installed: {}, available: {})",
           installedVersion, packageVersion);

      // Reinstall recovers from corruption verification cannot see, so it is
      // offered only for a usable install of the user's own, and only when
      // the fresh copy would be what runs -- the same gate as the update
      // offer, which a read-only copy installed since this session started
      // can close.
      if (installedVersion == packageVersion &&
          !unsupportedInstalledVersion && !unsupportedProtocol &&
          runsUserSlot() && userInstallWouldBeSelected(packageVersion))
      {
         reinstallAvailable = true;
         newVersion = packageVersion;
         downloadUrl = pkgDownloadUrl;
         expectedSha256 = sha256;
      }
   }

   finish();
}

// Decide whether an automatic check must actually fetch the manifest. Always
// fetches when nothing is installed, the installed protocol mismatches, or the
// persisted record was written by a different RStudio build; otherwise
// throttles to once per the posit_assistant_update_check_interval_hours preference
// (0 hours = always check). The test manifest is opt-in for pre-release testing,
// so throttling is disabled there (every check fetches, as if the interval were 0).
// `force` (Retry / install) always fetches. Main-thread only (reads the filesystem).
bool shouldFetchManifest(bool force)
{
   // Managed mode makes no requests to cdn.posit.co at all. Gating here rather
   // than at the call sites covers every caller of startUpdateCheck() -- the
   // startup kickoff, chat_check_for_updates, and chat_install_update -- and
   // routes them through resolveWithoutManifestFetch() so the client still
   // learns installed/not-installed. It must win over `force`, which
   // chat_install_update passes as true.
   if (isInstallationManaged())
   {
      DLOG("Posit Assistant installation is administrator-managed; "
           "resolving update state without a manifest fetch");
      return false;
   }

   std::string installed = getInstalledVersion();   // "" when not installed
   bool isInstalled = !installed.empty();
   bool mismatch = isInstalled && hasProtocolMismatch(installed);

   boost::optional<ManifestCheckRecord> record =
      throttle::readManifestCheckRecord(throttle::manifestCheckStatePath());
   boost::optional<std::time_t> last;
   if (record)
      last = record->lastCheckTime;

   // A record written by a different RStudio build (or by a build that predates
   // the rstudioVersion field) must not throttle this build: the first check
   // after installing a different build always fetches (#18305).
   bool rstudioVersionChanged =
      throttle::rstudioVersionChanged(record, RSTUDIO_VERSION);
   if (rstudioVersionChanged)
      DLOG("RStudio build changed since last manifest check ('{}' -> '{}'); "
           "update check due", record->rstudioVersion, RSTUDIO_VERSION);

   int throttleSeconds = isUsingTestManifest()
      ? 0
      : throttle::throttleSecondsFromHours(
           prefs::userPrefs().positAssistantUpdateCheckIntervalHours());

   return throttle::manifestCheckDue(
      force, isInstalled, mismatch, rstudioVersionChanged, last,
      std::time(nullptr), throttleSeconds);
}

// Resolve the update state from the installed version without fetching the
// manifest. Two callers reach this: a throttled skip, which runs only when a
// compatible version is installed, and managed mode, which runs whatever the
// administrator provides -- possibly nothing, possibly a copy whose protocol
// does not match this build. So the protocol mismatch is recomputed here
// rather than assumed away; on the throttled path it is false by construction
// and nothing changes. Also reapplies any persisted (manifest-only)
// unsupported block, then drains the single-flight queue. Does NOT write the
// record -- no attempt was made.
void resolveWithoutManifestFetch()
{
   std::string installedVersion = getInstalledVersion();
   if (installedVersion.empty())
      installedVersion = "0.0.0";

   // Mirrors buildSuccessOutcome()'s live composite: a package whose
   // protocol.json is missing or does not match this build is unusable, and in
   // managed mode there is no update to offer that would fix it.
   bool unsupportedInstalledVersion = hasProtocolMismatch(installedVersion);
   bool unsupportedProtocol = false;
   boost::optional<ManifestCheckRecord> record =
      throttle::readManifestCheckRecord(throttle::manifestCheckStatePath());
   if (record)
   {
      ResolvedBlock block = throttle::resolvePersistedBlock(
         *record, installedVersion, kProtocolVersion);
      unsupportedInstalledVersion =
         unsupportedInstalledVersion || block.unsupportedInstalledVersion;
      unsupportedProtocol = block.unsupportedProtocol;
   }

   {
      boost::mutex::scoped_lock lock(s_updateStateMutex);

      // A throttled skip re-fetches no manifest, so the pending update from the
      // last completed check is still authoritative -- carry it through instead of
      // clearing it. Clearing it here would let a later install see no update and
      // fail with "No update available" even though the pane still offered one. The
      // carry is gated on the installed version being unchanged from that check
      // (s_updateState.currentVersion), so an out-of-band install can't leave a
      // stale target or downgrade classification behind.
      PendingUpdate prior;
      prior.updateAvailable = s_updateState.updateAvailable;
      prior.reinstallAvailable = s_updateState.reinstallAvailable;
      prior.isDowngrade = s_updateState.isDowngrade;
      prior.newVersion = s_updateState.newVersion;
      prior.downloadUrl = s_updateState.downloadUrl;
      prior.expectedSha256 = s_updateState.expectedSha256;
      PendingUpdate carried = throttle::carryPendingUpdateThroughSkip(
         prior, s_updateState.currentVersion, installedVersion);

      if (prior.updateAvailable || prior.reinstallAvailable)
         DLOG("Throttled skip: pending {} {} (installed {}, last checked {})",
              prior.updateAvailable ? "update" : "reinstall",
              (carried.updateAvailable || carried.reinstallAvailable) ? "carried" : "cleared",
              installedVersion, s_updateState.currentVersion);

      s_updateState.currentVersion = installedVersion;
      s_updateState.manifestUnavailable = false;
      s_updateState.errorMessage = "";
      s_updateState.unsupportedProtocol = unsupportedProtocol;
      s_updateState.unsupportedInstalledVersion = unsupportedInstalledVersion;
      s_updateState.noCompatibleVersion = false;
      s_updateState.additionalProvidersAvailable = false;
      s_updateState.updateAvailable = carried.updateAvailable;
      s_updateState.reinstallAvailable = carried.reinstallAvailable;
      s_updateState.isDowngrade = carried.isDowngrade;
      s_updateState.newVersion = carried.newVersion;
      s_updateState.downloadUrl = carried.downloadUrl;
      s_updateState.expectedSha256 = carried.expectedSha256;
   }

   // Non-blocking, like onUpdateCheckComplete: this resolves the
   // chat_check_for_updates RPC, so it must not block the main thread waiting
   // for the agent to exit. The terminated agent is reaped by background polling.
   if (isPositAssistantUnsupported())
      assistant::requestAgentStop();

   drainPendingCompletions();
}

// Begin (or join) a manifest update check. onComplete (may be empty) runs once
// the check finishes; overlapping callers (startup + pane-open + Retry) share a
// single fetch. Ordering invariant: enqueue the completion BEFORE starting the
// fetch, so the synchronous DEBUG-manifest path still drains it. Main-thread only.
void startUpdateCheck(bool force, boost::function<void()> onComplete)
{
   if (onComplete)
      s_pendingCompletions.push_back(onComplete);

   // A caller that joins an in-flight check only enqueues its completion above;
   // `force` is not re-evaluated here, so the in-flight check's own fetch-vs-skip
   // decision governs. Benign today: throttled skips resolve synchronously and so
   // never overlap a real fetch already in flight.
   if (s_checkInProgress)
      return;

   s_checkInProgress = true;

   if (!shouldFetchManifest(force))
   {
      DLOG("Manifest check throttled; using installed version without fetching");
      resolveWithoutManifestFetch();
      return;
   }

   fetchManifestAsync(&onUpdateCheckComplete);
}

// ============================================================================
// Port Allocation
// ============================================================================

Error allocatePort(int* pPort)
{
   // Use bind to port 0 and let OS assign
   using boost::asio::ip::tcp;
   boost::asio::io_context ioContext;
   tcp::acceptor acceptor(ioContext);

   tcp::endpoint endpoint(tcp::v4(), 0); // Port 0 = OS assigns
   boost::system::error_code ec;
   acceptor.open(endpoint.protocol(), ec);
   if (ec)
      return systemError(ec, ERROR_LOCATION);

   acceptor.bind(endpoint, ec);
   if (ec)
      return systemError(ec, ERROR_LOCATION);

   *pPort = acceptor.local_endpoint().port();
   acceptor.close();

   return Success();
}

// ============================================================================
// WebSocket URL Construction
// ============================================================================

// Returns either:
// - Server mode: path with optional root path and session prefix
//   (e.g., "/rstudio/s/{id}/p/58fab3e4/ai-chat" or "/p/58fab3e4/ai-chat")
// - Desktop mode: absolute URL (e.g., "ws://127.0.0.1:1234/ai-chat")
std::string buildWebSocketUrl(int port)
{
#ifdef RSTUDIO_SERVER
   if (options().programMode() == kSessionProgramModeServer)
   {
      // Build localhost URL
      std::string localhostUrl = "http://127.0.0.1:" +
                                 boost::lexical_cast<std::string>(port);

      DLOG("Building WebSocket URL for port {}, localhost URL: {}", port, localhostUrl);

      // Transform to portmapped path (returns relative path like "p/58fab3e4" or "/p/58fab3e4")
      std::string portmappedPath = url_ports::mapUrlPorts(localhostUrl);

      // Assemble the full WebSocket path from:
      // - rootPath: subpath prefix from session-root-path option
      //   (set by the server from www-root-path, e.g., "/rstudio")
      // - sessionUrl: Workbench session prefix (e.g., "/s/{id}"), empty in OSS
      // - portmappedPath: scrambled port path (e.g., "/p/58fab3e4")
      // All three prefixes are needed so the browser sends the port-token
      // cookie with the WebSocket upgrade request. The cookie is scoped to
      // the session path; without the correct prefix the browser omits it
      // and port descrambling fails on the server.
      std::string rootPath = options().rootPath();
      std::string sessionUrl = core::system::getenv(kSessionUrlEnvVar);
      std::string wsPath = chat_constants::assembleWebSocketPath(
         rootPath, sessionUrl, portmappedPath);
      DLOG("Server WebSocket path: {}", wsPath);
      return wsPath;
   }
#endif

   // Desktop mode: include /ai-chat base path for AIServer routing
   // The client will append /ws to get ws://127.0.0.1:{port}/ai-chat/ws
   std::string desktopUrl = "ws://127.0.0.1:" + boost::lexical_cast<std::string>(port) + "/ai-chat";
   DLOG("Desktop WebSocket URL: {}", desktopUrl);
   return desktopUrl;
}

// ============================================================================
// Process Management
// ============================================================================

void onBackendStdout(core::system::ProcessOperations& ops,
                     const std::string& output,
                     uint64_t generation)
{
   // NOTE: We process messages immediately here (not deferred) because:
   // 1. callbacksRequireMainThread=true means we're already on the main thread
   // 2. We need the valid 'ops' reference to send responses to requests
   std::vector<std::string> errors;
   for (const std::string& messageBody : s_backendStdout.append(generation, output, &errors))
   {
      // Verbose logging (filtered by backend log level for logger/log notifications)
      if (chatLogLevel() >= 2 && shouldLogBackendMessage(messageBody))
      {
         DLOG("Received message from backend: {}", messageBody);
      }

      json::Value messageValue;
      if (messageValue.parse(messageBody))
         WLOG("Failed to parse JSON from backend: {}", messageBody);
      else
         processBackendMessage(ops, messageValue);
   }

   if (!errors.empty())
      WLOG("Malformed message from chat backend: {}",
           assistant::agentStdoutErrorSummary(errors));
}

void onBackendStderr(core::system::ProcessOperations& ops, const std::string& output)
{
   // The chat backend is a bundled Node.js app: a crash prints the offending
   // source line -- the entire minified bundle -- before the stack trace, so
   // log only the tail, where the error and stack trace appear.
   WLOG("Chat backend stderr: {}",
        assistant::agentStderrTail(output, assistant::kAgentStderrMaxBytes));
}

void onBackendExit(int exitCode, uint64_t generation)
{
   // A late reap callback from a previous backend process (force-terminated,
   // then restarted) must not stomp the state of the current backend.
   if (generation != s_chatBackendGeneration)
   {
      DLOG("Ignoring exit callback from stale chat backend generation");
      return;
   }

   ILOG("Chat backend exited with code: {}", exitCode);

   // Clear chat backend busy state to prevent stuck suspension blocking
   if (s_chatBusy)
   {
      s_chatBusy = false;
      DLOG("Cleared chat backend busy state on process exit");
   }

   // Determine if this was an expected exit based on shutdown state
   bool cleanExit = (exitCode == 0);

   // Classify exit as crash or expected shutdown:
   // - Expected shutdown with exit code 0 = NOT a crash (silent)
   // - Unexpected exit with exit code 0 = IS a crash (backend died unexpectedly)
   // - Any non-zero exit code = IS a crash (error, version mismatch, etc.)
   bool crashed = !s_expectedShutdown || !cleanExit;

   if (s_expectedShutdown)
   {
      DLOG("Backend exited as expected: exitCode={}", exitCode);
   }
   else
   {
      WLOG("Backend exited unexpectedly: exitCode={}", exitCode);
   }

   // Clear expected shutdown state for next exit
   s_expectedShutdown = false;

   // Clear state
   s_chatBackendPid = -1;
   clearChatBackendPort();
   s_backendStdout.stop();
   s_chatBackendOps.reset();
   s_peerSentCapabilities = false;
   s_peerCapabilities.clear();
   s_handshakeComplete = false;
   s_chatBackendRestartCount = kMaxRestartAttempts;

   // Notify client of backend exit (with correct crashed flag)
   json::Object exitData;
   exitData["exit_code"] = exitCode;
   exitData["crashed"] = crashed;
   module_context::enqueClientEvent(ClientEvent(
      client_events::kChatBackendExit,
      exitData
   ));
}

// Why nothing resolved, for a session about to start the backend. Naming the
// user directory would point at a location only an in-product install can
// populate -- and, when installation is managed, one the session ignores and
// refuses to install into -- so only the administrator's directory is named,
// and only when installation is theirs to provide.
std::string installationNotFoundMessage()
{
   if (isInstallationManaged())
   {
      FilePath storageDir = systemStorageDir();
      return fmt::format(
         "Posit Assistant installation not found. Installation is managed by "
         "your administrator; expected a version under {} selected in {}",
         chat_slots::versionsDir(storageDir).getAbsolutePath(),
         storageDir.completeChildPath(chat_constants::kSelectorFileName).getAbsolutePath());
   }

   return "Posit Assistant installation not found. Install it from the "
          "Posit Assistant pane.";
}

Error startChatBackend(bool resumeConversation)
{
   // Check if already running
   if (s_chatBackendPid != -1)
      return Success();

   // Locate installation
   FilePath positAiPath = locatePositAssistantInstallation();
   if (positAiPath.isEmpty())
   {
      return systemError(boost::system::errc::no_such_file_or_directory,
                        installationNotFoundMessage(),
                        ERROR_LOCATION);
   }

   // Find Node.js
   FilePath nodePath;
   Error error = node_tools::findNode(&nodePath, "rstudio.positAi.nodeBinaryPath");
   if (error)
      return error;

   // Locate backend script
   FilePath serverScript = positAiPath.completeChildPath(kServerScriptPath);
   if (!serverScript.exists())
      return systemError(boost::system::errc::no_such_file_or_directory,
                        "Backend script not found: " + serverScript.getAbsolutePath(),
                        ERROR_LOCATION);

   // Allocate a free port
   error = allocatePort(&s_chatBackendPort);
   if (error)
      return error;

   // Generate per-session auth token for WebSocket authentication.
   // This is defense-in-depth against local non-browser attackers that
   // bypass origin checks (malware, browser extensions, local processes).
   // Handed to the static file handler below, once the backend is running.
   s_chatBackendAuthToken = core::system::generateUuid(false);

   DLOG("Allocated port {} for chat backend", s_chatBackendPort);

   // Build command arguments
   // Use relative path so Node.js resolves modules from working directory
   std::vector<std::string> args;
   args.push_back(kServerScriptPath);
   args.push_back("-h");
   args.push_back("127.0.0.1");  // Explicitly bind to IPv4 to match client connection
   args.push_back("-p");
   args.push_back(boost::lexical_cast<std::string>(s_chatBackendPort));
   args.push_back("--json"); // Enable JSON-RPC mode
   args.push_back("--logger-type=file"); // Log to file instead of using rstudio logging
   // Use rsession's own log directory; in Workbench the server default log
   // directory is owned by rstudio-server and isn't writable by the session user.
   args.push_back("--log-dir=" + core::system::xdg::userLogDir().getAbsolutePath());

   // Add workspace path argument
   FilePath workspacePath = dirs::getInitialWorkingDirectory();
   args.push_back("--workspace");
   args.push_back(workspacePath.getAbsolutePath());

   // RStudio's own state (manifest-check.json, version slots) lives in pai/.
   // The assistant keeps its storage and settings under ~/.posit/assistant.
   error = positAiStorageDir().ensureDirectory();
   if (error)
      return error;

   // In server mode, disable embedded origin lockdown since rserver's
   // proxy authentication and port-token cookies prevent CSWSH.
   // Desktop mode (the default) locks down CORS and WebSocket origins
   // to localhost to prevent cross-site WebSocket hijacking.
   if (options().programMode() == kSessionProgramModeServer)
   {
      args.push_back("--server-mode");
   }

   // In desktop mode, allow the chat UI (served by rsession on a different
   // port) to connect to the databot WebSocket through the origin check.
   // Not needed in server mode where embedded origin lockdown is disabled.
   if (options().programMode() == kSessionProgramModeDesktop)
   {
      std::string sessionPort = module_context::sessionPort();
      if (!sessionPort.empty())
      {
         args.push_back("--allowed-origin");
         args.push_back("http://127.0.0.1:" + sessionPort);
      }
   }

   // Add resume-conversation flag if resuming after suspend/restart
   if (resumeConversation)
   {
      args.push_back("--resume-conversation");
      DLOG("Passing --resume-conversation to backend");
   }

   // Set up environment
   core::system::Options environment;
   core::system::environment(&environment);

   // Set NODE_EXTRA_CA_CERTS if a custom certificates file is provided.
   std::string certificatesFile =
      session::options().positAssistantSslCertificatesFile();
   if (!certificatesFile.empty())
      core::system::setenv(&environment, "NODE_EXTRA_CA_CERTS", certificatesFile);

   // Route fetch() through HTTP_PROXY / HTTPS_PROXY (e.g. from ~/.Renviron).
   node_tools::applyEnvProxyOption(&environment);

   node_tools::applySystemCaOption(&environment, nodePath);

   // Pass per-session auth token for WebSocket authentication
   core::system::setenv(&environment, "RSTUDIO_CHAT_AUTH_TOKEN", s_chatBackendAuthToken);

#ifdef _WIN32
   // On Windows, R sets HOME to the user's Documents directory rather than
   // %USERPROFILE%. Correct it so child processes (e.g. git) find their
   // expected config files.
   core::system::setHomeToUserProfile(&environment);
#endif

   uint64_t generation = ++s_chatBackendGeneration;
   s_backendStdout.start(generation);

   // The exit callback of a backend that was force-terminated can arrive
   // after its replacement starts, where it is ignored as stale; reset here
   // too so the replacement is never taken for one that has shaken hands.
   s_handshakeComplete = false;

   // A stale flag from a previous unreaped generation must not classify a
   // later crash of this backend as an expected shutdown.
   s_expectedShutdown = false;

   // Set up callbacks
   core::system::ProcessCallbacks callbacks;
   callbacks.onStarted = [](core::system::ProcessOperations& ops) {
      s_chatBackendPid = ops.getPid();
      s_chatBackendOps = ops.shared_from_this();
      DLOG("Chat backend started with PID: {}", s_chatBackendPid);
   };
   callbacks.onStdout = [generation](core::system::ProcessOperations& ops,
                                     const std::string& output) {
      onBackendStdout(ops, output, generation);
   };
   callbacks.onStderr = onBackendStderr;
   callbacks.onExit = [generation](int exitCode)
   {
      onBackendExit(exitCode, generation);
   };

   // Process options
   core::system::ProcessOptions processOpts;
   processOpts.allowParentSuspend = true;
   processOpts.exitWithParent = true;
   processOpts.callbacksRequireMainThread = true;
   processOpts.reportHasSubprocs = false;
#ifndef _WIN32
   processOpts.detachSession = true;
#else
   processOpts.detachProcess = true;
#endif
   processOpts.workingDir = positAiPath;
   processOpts.environment = environment;

   // Log execution details
   std::string argsStr = boost::algorithm::join(args, " ");
   DLOG("Launching chat backend: nodePath={}, args=[{}], workingDir={}, exitWithParent={}",
        nodePath.getAbsolutePath(),
        argsStr,
        processOpts.workingDir.getAbsolutePath(),
        processOpts.exitWithParent);

   // Launch via ProcessSupervisor
   error = processSupervisor().runProgram(
       nodePath.getAbsolutePath(),
       args,
       processOpts,
       callbacks);

   if (error)
   {
      error.addProperty("description",
         "Failed to launch chat backend: node=" +
         nodePath.getAbsolutePath() + ", workingDir=" +
         processOpts.workingDir.getAbsolutePath());
      clearChatBackendPort();
      return error;
   }

   // Publish only once the backend is running, so a failed start never
   // announces its port and token (the launch failure above resets both,
   // via clearChatBackendPort()). The static file handler serves
   // from the same resolved installation the backend was just launched from.

   // Share the port with the static file handler for CSP connect-src
   staticfiles::setChatBackendPort(s_chatBackendPort);

   // In server mode the handler delivers this to the PA client as an
   // HTTP-only cookie on the index.html response.
   staticfiles::setChatBackendAuthToken(s_chatBackendAuthToken);

   return Success();
}

// ============================================================================
// RPC Methods
// ============================================================================

Error chatDocFocused(const json::JsonRpcRequest& request,
                     json::JsonRpcResponse* pResponse)
{
   std::string documentId;
   json::Array selections;

   // Try new signature with selections first
   Error error = core::json::readParams(request.params, &documentId, &selections);
   if (error)
   {
      // Fall back to old signature without selections
      error = core::json::readParams(request.params, &documentId);
      if (error)
         return error;
      selections = json::Array();
   }

   s_focusedDocumentId = documentId;
   s_focusedDocumentSelections = selections;
   return Success();
}

Error chatVerifyInstalled(const json::JsonRpcRequest& request,
                          json::JsonRpcResponse* pResponse)
{
   FilePath installation = locatePositAssistantInstallation();
   bool installed = !installation.isEmpty();

   json::Object result;
   result["installed"] = installed;
   if (installed)
   {
      result["version"] = getInstalledVersion();
   }
   pResponse->setResult(result);
   return Success();
}

Error chatStartBackend(const json::JsonRpcRequest& request,
                       json::JsonRpcResponse* pResponse)
{
   Error error = startChatBackend(false);

   json::Object result;
   result["success"] = !error;
   if (error)
   {
      LOG_ERROR(error);

      // Prefer the description property (which contains actionable context
      // like file paths) over getMessage() (which is just the bare errno
      // string like "No such file or directory").
      std::string description = error.getProperty("description");
      result["error"] = description.empty() ? error.getMessage() : description;
   }

   pResponse->setResult(result);
   return Success();
}

Error chatStopBackend(const json::JsonRpcRequest& request,
                      json::JsonRpcResponse* pResponse)
{
   json::Object result;

   // Check if backend is running
   if (s_chatBackendPid == -1)
   {
      result["success"] = true;
      result["message"] = "Backend not running";
      pResponse->setResult(result);
      return Success();
   }

   // Capture shared_ptr atomically to avoid race conditions
   auto backendOps = s_chatBackendOps;

   // Request graceful shutdown if we have ProcessOperations
   if (backendOps)
   {
      const int SHUTDOWN_GRACE_PERIOD_MS = 1000;

      // Mark this as an expected shutdown to prevent crash notification
      s_expectedShutdown = true;

      requestBackendShutdown(*backendOps, "preference_change", SHUTDOWN_GRACE_PERIOD_MS);
      DLOG("Sent graceful shutdown request for preference change, waiting up to {}ms", SHUTDOWN_GRACE_PERIOD_MS);

      // Poll for backend exit with short intervals
      const int POLL_INTERVAL_MS = 50;
      int elapsed = 0;

      while (s_chatBackendPid != -1 && elapsed < SHUTDOWN_GRACE_PERIOD_MS)
      {
         module_context::onBackgroundProcessing(false);
         r::session::event_loop::processEvents();
         boost::this_thread::sleep(boost::posix_time::milliseconds(POLL_INTERVAL_MS));
         elapsed += POLL_INTERVAL_MS;
      }

      if (s_chatBackendPid != -1)
      {
         DLOG("Backend did not exit within grace period, force terminating");
      }
      else
      {
         DLOG("Backend exited gracefully after {}ms", elapsed);
      }
   }

   // Whatever the backend writes from here on is not handled.
   s_backendStdout.stop();

   // Release ProcessOperations reference before force termination
   s_chatBackendOps.reset();

   // Force terminate if still running after grace period
   if (s_chatBackendPid != -1)
   {
      Error error = core::system::terminateProcess(s_chatBackendPid);
      if (error)
         LOG_ERROR(error);
   }

   s_chatBackendPid = -1;

   // Clear port
   clearChatBackendPort();

   // Clear busy state
   s_chatBusy = false;

   result["success"] = true;
   result["message"] = "Backend stopped";
   pResponse->setResult(result);
   return Success();
}

Error chatGetBackendUrl(const json::JsonRpcRequest& request,
                        json::JsonRpcResponse* pResponse)
{
   json::Object result;

   // Rebuild URL on-demand to use current port token (which changes on page reload)
   std::string url;
   if (s_chatBackendPid != -1 && s_chatBackendPort != -1)
   {
      url = buildWebSocketUrl(s_chatBackendPort);
   }

   result["url"] = url;
   result["port"] = s_chatBackendPort;
   result["ready"] = (s_chatBackendPid != -1 && !url.empty());
   result["auth_token"] = s_chatBackendAuthToken;

   pResponse->setResult(result);
   return Success();
}

// The console-wait state last sent with chat_console_wait, for a chat pane
// that loads after it was sent (the pane loads on demand, and drops events
// that arrive before it does)
Error chatGetConsoleWait(const json::JsonRpcRequest&,
                         json::JsonRpcResponse* pResponse)
{
   json::Object result;
   result["waiting"] = s_consoleWaitShown;
   result["shiny_app"] = s_consoleWaitShinyApp;
   pResponse->setResult(result);
   return Success();
}

Error chatGetBackendStatus(const json::JsonRpcRequest& request,
                           json::JsonRpcResponse* pResponse)
{
   json::Object result;

   FilePath installation = locatePositAssistantInstallation();
   if (installation.isEmpty())
   {
      result["status"] = "not_installed";
      result["error"] = "Posit Assistant not installed.";
   }
   else if (s_chatBackendPid == -1)
   {
      result["status"] = "stopped";
   }
   else if (s_chatBackendPort == -1)
   {
      result["status"] = "starting";
   }
   else
   {
      // Rebuild URL on-demand to use current port token (which changes on page reload)
      std::string url = buildWebSocketUrl(s_chatBackendPort);
      result["status"] = "ready";
      result["url"] = url;
      result["auth_token"] = s_chatBackendAuthToken;
      result["resume_chat"] = s_resumeChat;
   }

   pResponse->setResult(result);
   return Success();
}

Error chatNotifyUILoaded(const json::JsonRpcRequest& request,
                         json::JsonRpcResponse* pResponse)
{
   DLOG("Chat UI loaded notification received, setting s_resumeChat = true");
   s_resumeChat = true;
   pResponse->setResult(json::Value());
   return Success();
}

// Asks Posit Assistant to explain something the user pointed at: a selection
// in an editor or the console, or an error. The client describes what was
// pointed at and activates the chat pane; the request text is built here.
Error chatExplain(const json::JsonRpcRequest& request,
                  json::JsonRpcResponse* pResponse)
{
   json::Object context;
   Error error = core::json::readParams(request.params, &context);
   if (error)
      return error;

   std::string prompt;
   error = r::exec::RFunction(".rs.chat.explainPrompt", context).call(&prompt);
   if (error)
      return error;

   chat_composer::Delivery delivery = deliverComposerText(prompt);

   json::Object result;
   result["status"] = chat_composer::deliveryName(delivery);
   pResponse->setResult(result);
   return Success();
}

Error chatGetVersion(const json::JsonRpcRequest& request,
                     json::JsonRpcResponse* pResponse)
{
   // Return empty string if version not yet received (backend never started)
   // Return "unknown" if backend started but didn't provide version
   // Otherwise return the actual version string
   pResponse->setResult(s_positAssistantVersion);
   return Success();
}

// Build the client-facing update-state result (under the state lock).
void buildUpdateStateResult(json::Object* pResult)
{
   boost::mutex::scoped_lock lock(s_updateStateMutex);
   (*pResult)["updateAvailable"] = s_updateState.updateAvailable;
   (*pResult)["reinstallAvailable"] = s_updateState.reinstallAvailable;
   (*pResult)["isDowngrade"] = s_updateState.isDowngrade;
   (*pResult)["noCompatibleVersion"] = s_updateState.noCompatibleVersion;
   (*pResult)["unsupportedInstalledVersion"] = s_updateState.unsupportedInstalledVersion;
   (*pResult)["unsupportedProtocol"] = s_updateState.unsupportedProtocol;
   (*pResult)["manifestUnavailable"] = s_updateState.manifestUnavailable;
   (*pResult)["additionalProvidersAvailable"] = s_updateState.additionalProvidersAvailable;
   (*pResult)["errorMessage"] = s_updateState.errorMessage;
   (*pResult)["currentVersion"] = s_updateState.currentVersion;
   (*pResult)["newVersion"] = s_updateState.newVersion;
   (*pResult)["downloadUrl"] = s_updateState.downloadUrl;
   (*pResult)["isInitialInstall"] = (s_updateState.currentVersion == "0.0.0");

   // Session-constant, so read from the option rather than the check state: the
   // client uses it to hide the install and update affordances.
   (*pResult)["installationManaged"] = isInstallationManaged();
}

// Resolve an async chat_check_for_updates continuation with the current state.
void resolveWithUpdateState(const json::JsonRpcFunctionContinuation& cont)
{
   json::Object result;
   buildUpdateStateResult(&result);

   DLOG("chatCheckForUpdates resolving with current update state");

   json::JsonRpcResponse response;
   response.setResult(result);
   cont(Success(), &response);
}

// Async RPC: the manifest fetch is off-thread, so the continuation resolves once
// the (possibly already in-flight) check completes -- preserving the frontend's
// existing per-call callback contract with no client changes.
void chatCheckForUpdates(const json::JsonRpcRequest& request,
                         const json::JsonRpcFunctionContinuation& cont)
{
   // Honor any automation-test override before doing real work. This is set
   // via chat_set_update_check_override and lets Playwright tests force the
   // response to a specific blocking shape without faking HTTP (see comment
   // above s_updateCheckOverride for why route.fulfill isn't viable here).
   // One-shot: consume the override after returning it, so a stale override
   // doesn't influence checks the test didn't intend to drive.
   {
      boost::mutex::scoped_lock lock(s_updateCheckOverrideMutex);
      if (s_updateCheckOverride)
      {
         json::Object override = *s_updateCheckOverride;
         s_updateCheckOverride.reset();
         json::JsonRpcResponse response;
         response.setResult(override);
         cont(Success(), &response);
         return;
      }
   }

   // Check if a forced recheck was requested (e.g. user clicked Retry)
   bool forceRecheck = false;
   if (request.params.getSize() > 0)
   {
      Error error = json::readParam(request.params, 0, &forceRecheck);
      if (error)
      {
         json::JsonRpcResponse response;
         setErrorResponse(error, &response);
         cont(Success(), &response);
         return;
      }
   }

   // Return cached state immediately only when it's populated, no recheck was
   // forced, AND no check is in flight. If a check is running (e.g. a forced
   // Retry from another caller), fall through and join it via startUpdateCheck so
   // we return fresh state rather than a stale snapshot. (s_checkInProgress is
   // main-thread-only, like this handler, so it's safe to read without a lock.)
   // Checking doesn't require isPositAssistantWanted() -- the pref only gates
   // actual installation, and the pane/Preferences may check before it is saved.
   bool haveState = false;
   {
      boost::mutex::scoped_lock lock(s_updateStateMutex);
      haveState = !s_updateState.currentVersion.empty();
   }

   if (haveState && !forceRecheck && !s_checkInProgress)
   {
      resolveWithUpdateState(cont);
      return;
   }

   // Otherwise kick (or join) an async check and resolve once it completes.
   DLOG("Update state not populated or recheck forced, performing async check");
   startUpdateCheck(forceRecheck, boost::bind(resolveWithUpdateState, cont));
}

// Test-only: install (or clear) a one-shot override for chatCheckForUpdates.
// Pass a JSON object (any shape the real response would take) to install it;
// pass JSON null to clear. The next chatCheckForUpdates returns the override
// verbatim, then consumes it. Gated on --automation-agent so production
// sessions (where any authenticated RPC caller could otherwise suppress
// legitimate update checks) reject the call outright.
Error chatSetUpdateCheckOverride(const json::JsonRpcRequest& request,
                                 json::JsonRpcResponse* pResponse)
{
   if (!session::options().isAutomationAgent())
   {
      return systemError(boost::system::errc::operation_not_permitted,
                         "chat_set_update_check_override is only callable "
                         "when rsession is started with --automation-agent",
                         ERROR_LOCATION);
   }

   if (request.params.getSize() == 0)
      return Error(json::errc::ParamMissing, ERROR_LOCATION);

   const json::Value& overrideValue = request.params[0];

   boost::mutex::scoped_lock lock(s_updateCheckOverrideMutex);
   if (overrideValue.isNull())
   {
      s_updateCheckOverride.reset();
   }
   else if (overrideValue.isObject())
   {
      s_updateCheckOverride = overrideValue.getObject();
   }
   else
   {
      return Error(json::errc::ParamTypeMismatch, ERROR_LOCATION);
   }

   pResponse->setResult(true);
   return Success();
}

// Stops the chat backend so it can be restarted on a newly installed version:
// graceful shutdown request, bounded wait, force terminate, then a bounded wait
// for the process to actually exit.
void stopChatBackendForInstall(const std::string& reason)
{
   if (s_chatBackendPid == -1)
      return;

   auto backendOps = s_chatBackendOps;
   if (backendOps)
   {
      s_expectedShutdown = true;
      requestBackendShutdown(*backendOps, reason, 1000);
      const int POLL_INTERVAL_MS = 50;
      int elapsed = 0;
      while (s_chatBackendPid != -1 && elapsed < 1000)
      {
         module_context::onBackgroundProcessing(false);
         r::session::event_loop::processEvents();
         boost::this_thread::sleep(
            boost::posix_time::milliseconds(POLL_INTERVAL_MS));
         elapsed += POLL_INTERVAL_MS;
      }
   }

   // Whatever the backend writes from here on, including during the wait
   // for it to exit, is not handled.
   s_backendStdout.stop();
   s_chatBackendOps.reset();

   // Force-terminate if still running after grace period, then wait for the
   // process to actually exit so file handles are released.
   if (s_chatBackendPid != -1)
   {
      DLOG("Backend did not exit within grace period, force terminating");
      Error error = core::system::terminateProcess(s_chatBackendPid);
      if (error)
         LOG_ERROR(error);

      const int TERM_POLL_MS = 50;
      const int TERM_TIMEOUT_MS = 2000;
      int termElapsed = 0;
      while (s_chatBackendPid != -1 && termElapsed < TERM_TIMEOUT_MS)
      {
         module_context::onBackgroundProcessing(false);
         r::session::event_loop::processEvents();
         boost::this_thread::sleep(
            boost::posix_time::milliseconds(TERM_POLL_MS));
         termElapsed += TERM_POLL_MS;
      }
   }

   s_chatBackendPid = -1;
   clearChatBackendPort();
   s_chatBusy = false;
}

// Record an install failure and resolve the continuation. Every failure path
// below leaves the running assistant exactly as it found it: an install only
// ever creates a directory, so there is nothing to roll back.
void failInstall(const std::string& message,
                 const json::JsonRpcFunctionContinuation& cont)
{
   {
      boost::mutex::scoped_lock lock(s_updateStateMutex);
      s_updateState.installStatus = UpdateState::Status::Error;
      s_updateState.installMessage = message;
   }

   json::JsonRpcResponse response;
   response.setResult(json::Value());
   cont(Success(), &response);
}

// Take this session onto the slot the install just selected, then resolve the
// continuation.
//
// The components are stopped here rather than before the install because
// nothing on disk was mutated -- a slot is created, never modified -- so
// stopping is only about picking up the new version. Stopping afterwards is
// also what keeps a failed install from taking a working assistant down with
// it. The client restarts the backend once this reports Complete.
void finishInstall(const std::string& version,
                   const json::JsonRpcFunctionContinuation& cont)
{
   DLOG("Stopping backend to pick up Posit Assistant {}", version);
   stopChatBackendForInstall("update");

   // An agent still running from the old slot after the backend restarts on
   // the new one would put the two on different installations. The slot is
   // published and selected, so a retry skips the download and only repeats
   // this stop; the held resolution stays so the restart meanwhile is
   // consistent.
   DLOG("Stopping assistant agent to pick up Posit Assistant {}", version);
   if (!assistant::stopAgentForUpdate())
   {
      WLOG("Timeout waiting for assistant agent to stop");
      failInstall("A Posit Assistant process is still shutting down. "
                  "Please try again, or restart RStudio.",
                  cont);
      return;
   }

   // This session's resolution is what it was running; the install just
   // changed the answer, and the components restarting need the new one.
   clearPinnedInstallation();

   // Report what the session now runs, not what was installed: a read-only
   // source can outrank the new slot, and the next throttled check compares
   // against this value.
   std::string currentVersion = getInstalledVersion();
   if (currentVersion.empty())
   {
      WLOG("No Posit Assistant installation resolves after installing {}", version);
      currentVersion = version;
   }
   else if (currentVersion != version)
   {
      DLOG("Installed Posit Assistant {} but the session resolves {}",
           version, currentVersion);
   }

   {
      boost::mutex::scoped_lock lock(s_updateStateMutex);
      s_updateState.installStatus = UpdateState::Status::Complete;
      s_updateState.installMessage = "Update complete";
      s_updateState.updateAvailable = false;
      s_updateState.unsupportedInstalledVersion = false;
      s_updateState.currentVersion = currentVersion;
   }

   json::JsonRpcResponse response;
   response.setResult(json::Value());
   cont(Success(), &response);
}

// Download + install the available update using the current state, then resolve
// the continuation. The download/install is synchronous (the client polls
// chat_get_update_status for progress); only the preceding update check is
// async, so this is unchanged from the previous behavior apart from resolving a
// continuation instead of returning a response.
//
// A reinstall installs the version this session already runs, as a new slot
// even when an intact-looking one exists: it is the recovery for corruption
// verification cannot see, so it never skips the download or adopts a slot it
// did not write. The slot it replaces as the selection is left in place, since
// another session may be running from it.
void performInstall(bool reinstall, const json::JsonRpcFunctionContinuation& cont)
{
   json::JsonRpcResponse response;

   boost::mutex::scoped_lock lock(s_updateStateMutex);

   bool available = reinstall ? s_updateState.reinstallAvailable
                              : s_updateState.updateAvailable;
   if (!available)
   {
      setErrorResponse(systemError(boost::system::errc::operation_not_permitted,
                                   reinstall ? "No reinstall available"
                                             : "No update available",
                                   ERROR_LOCATION),
                       &response);
      lock.unlock();  // don't hold the state lock across the continuation
      cont(Success(), &response);
      return;
   }

   // Check if already in progress
   if (s_updateState.installStatus != UpdateState::Status::Idle &&
       s_updateState.installStatus != UpdateState::Status::Complete &&
       s_updateState.installStatus != UpdateState::Status::Error)
   {
      setErrorResponse(systemError(boost::system::errc::operation_in_progress,
                                   "Update already in progress", ERROR_LOCATION),
                       &response);
      lock.unlock();  // don't hold the state lock across the continuation
      cont(Success(), &response);
      return;
   }

   // Start update process (the download/install below is synchronous)
   s_updateState.installStatus = UpdateState::Status::Downloading;
   s_updateState.installMessage = "Downloading update...";

   // Capture values before unlocking — a concurrent update check could
   // reset s_updateState while we're downloading
   std::string downloadUrl = s_updateState.downloadUrl;
   std::string newVersion = s_updateState.newVersion;
   std::string expectedSha256 = s_updateState.expectedSha256;

   // Unlock mutex during download/install to allow status queries
   lock.unlock();

   // A version already on disk in a verifying slot needs no download: the
   // install is a selector update. This is what makes the manifest-driven
   // downgrade case (isVersionDowngrade) cheap, since the version being
   // returned to is normally still installed, and what lets a session still
   // running an older slot after another session installed the offered one
   // just re-select it.
   if (!reinstall &&
       chat_selector::selectInstalledVersion(
          positAiStorageDir(), kProtocolVersion, newVersion))
   {
      DLOG("Posit Assistant {} is already installed; selected it without downloading",
           newVersion);
      finishInstall(newVersion, cont);
      return;
   }

   // Download package
   FilePath tempPackage = module_context::tempFile("pai-update", "zip");
   Error error = downloadPackage(downloadUrl, tempPackage);

   if (error)
   {
      // errorDescription, not getMessage: downloadPackage reports the reason R
      // gave for the failure in the error's description, and getMessage() would
      // show only the bare errno string ("Input/output error").
      std::string message = "Download failed: " + core::errorDescription(error);

      // Clean up temp file
      Error cleanupError = tempPackage.removeIfExists();
      if (cleanupError)
         WLOG("Failed to remove temp package after download failure: {}", cleanupError.getMessage());

      failInstall(message, cont);
      return;
   }

   // Verify SHA-256 integrity of the downloaded package
   if (expectedSha256.empty())
   {
      ELOG("Manifest does not include a SHA-256 hash for this package; "
           "refusing to install unverified package");

      Error cleanupError = tempPackage.removeIfExists();
      if (cleanupError)
         WLOG("Failed to remove temp package after missing hash: {}",
              cleanupError.getMessage());

      failInstall("Package integrity check failed (no SHA-256 hash in manifest).",
                  cont);
      return;
   }

   error = integrity::verifyPackageSha256(tempPackage, expectedSha256);
   if (error)
   {
      Error cleanupError = tempPackage.removeIfExists();
      if (cleanupError)
         WLOG("Failed to remove temp package after integrity failure: {}",
              cleanupError.getMessage());

      failInstall("Package integrity check failed (SHA-256 mismatch). "
                  "The download may be corrupted or tampered with.",
                  cont);
      return;
   }

   // Install package
   {
      boost::mutex::scoped_lock lock2(s_updateStateMutex);
      s_updateState.installStatus = UpdateState::Status::Installing;
      s_updateState.installMessage = "Installing update...";
   }

   error = installPackage(tempPackage, newVersion,
                          reinstall ? chat_slots::SlotPolicy::AlwaysFresh
                                    : chat_slots::SlotPolicy::AdoptExisting);

   // Always clean up temp file (do this before error handling)
   Error cleanupError = tempPackage.removeIfExists();
   if (cleanupError)
   {
      WLOG("Failed to remove temp package: {}", cleanupError.getMessage());
   }

   if (error)
   {
      // errorDescription, not getMessage: installPackage() and the slot
      // machinery report what went wrong in the error's description, and
      // getMessage() would show only the bare errno string.
      failInstall("Installation failed: " + core::errorDescription(error), cont);
      return;
   }

   finishInstall(newVersion, cont);
}

// Runs the install from the scheduler rather than from the update check's
// completion. When the main thread's own process-supervisor poll reaps the
// manifest fetch, that completion runs inside the poll, and the agent stop in
// finishInstall() waits on the same poll, which is a no-op when re-entered:
// the agent would never be reaped within the wait and the install would fail
// for nothing. Scheduled work runs after the poll has returned.
void performInstallAfterPoll(bool reinstall,
                             const json::JsonRpcFunctionContinuation& cont)
{
   module_context::scheduleDelayedWork(boost::posix_time::milliseconds(1),
                                       boost::bind(performInstall, reinstall, cont),
                                       false);
}

// Async RPC. Installs the available update, or with the optional reinstall
// flag reinstalls the current version; if the update state hasn't been
// populated yet (e.g. user selected Posit Assistant after startup), run an async
// check first, then install. The install body itself is unchanged and the
// client still polls chat_get_update_status for progress.
void chatInstallUpdate(const json::JsonRpcRequest& request,
                       const json::JsonRpcFunctionContinuation& cont)
{
   bool reinstall = false;
   if (request.params.getSize() > 0)
   {
      Error error = json::readParam(request.params, 0, &reinstall);
      if (error)
      {
         json::JsonRpcResponse response;
         setErrorResponse(error, &response);
         cont(Success(), &response);
         return;
      }
   }

   if (isInstallationManaged())
   {
      json::JsonRpcResponse response;
      response.setError(
         systemError(boost::system::errc::operation_not_permitted, ERROR_LOCATION),
         json::Value(kInstallationManagedMessage));
      cont(Success(), &response);
      return;
   }

   if (!isPositAssistantEnabledByAdmin())
   {
      json::JsonRpcResponse response;
      response.setError(
         systemError(boost::system::errc::operation_not_permitted, ERROR_LOCATION),
         json::Value("Posit Assistant is disabled by your administrator."));
      cont(Success(), &response);
      return;
   }

   if (!isPositAssistantWanted())
   {
      json::JsonRpcResponse response;
      setErrorResponse(systemError(boost::system::errc::operation_not_permitted,
                                   "Posit not selected for chat or assistant",
                                   ERROR_LOCATION),
                       &response);
      cont(Success(), &response);
      return;
   }

   // Install from current state only when it's populated and no check is in
   // flight; if a check is running, wait for it (join the single-flight queue)
   // so we install against fresh state rather than a stale snapshot.
   bool haveState = false;
   {
      boost::mutex::scoped_lock lock(s_updateStateMutex);
      haveState = !s_updateState.currentVersion.empty();
   }

   if (haveState && !s_checkInProgress)
   {
      performInstall(reinstall, cont);
   }
   else
   {
      DLOG("Update state not populated, performing async check before install");
      startUpdateCheck(true, boost::bind(performInstallAfterPoll, reinstall, cont));
   }
}

Error chatGetUpdateStatus(const json::JsonRpcRequest& request,
                          json::JsonRpcResponse* pResponse)
{
   boost::mutex::scoped_lock lock(s_updateStateMutex);

   if (!isPositAssistantWanted())
   {
      // Return idle status - posit not selected for chat or assistant
      json::Object result;
      result["status"] = "idle";
      pResponse->setResult(result);
      return Success();
   }

   json::Object result;

   // Map status enum to string
   switch (s_updateState.installStatus)
   {
      case UpdateState::Status::Idle:
         result["status"] = "idle";
         break;
      case UpdateState::Status::Downloading:
         result["status"] = "downloading";
         break;
      case UpdateState::Status::Installing:
         result["status"] = "installing";
         break;
      case UpdateState::Status::Complete:
         result["status"] = "complete";
         break;
      case UpdateState::Status::Error:
         result["status"] = "error";
         break;
   }

   result["message"] = s_updateState.installMessage;
   if (s_updateState.installStatus == UpdateState::Status::Error)
   {
      result["error"] = s_updateState.errorMessage;
   }

   pResponse->setResult(result);
   return Success();
}

// ============================================================================
// Module Lifecycle
// ============================================================================

// Stop the chat backend on a session-exit path. Both legs that reach this --
// shutdown (rCleanup) and suspend (which runs the suspend handlers and then
// rCleanup, so this process exits either way) -- must use the same bounded
// sequence: request a graceful shutdown, wait for the exit pumping ONLY the
// process supervisor, then escalate to SIGTERM and, if even that is ignored,
// SIGKILL to the backend's detached process group.
//
// The supervisor-only pump matters: the full background-processing pass runs
// every module's background handlers plus scheduled commands, and
// processEvents() runs arbitrary R callbacks; any one of them blocking
// mid-teardown wedges the session's exit permanently -- and with it the
// desktop/server relaunch waiting on it (#18394). The supervisor poll alone
// reaps the backend and fires onBackendExit, which is all these waits need.
// (This assumes we are not already inside a supervisor poll: poll() is a
// no-op when re-entered -- see its re-entrancy guard -- in which case these
// waits degrade to bounded sleeps and the WARN below can fire spuriously.)
void stopChatBackendForSessionExit(const std::string& reason, int gracePeriodMs)
{
   if (s_chatBackendPid == -1)
      return;

   // Mark this as an expected shutdown so onBackendExit() treats the exit as
   // an expected shutdown (not a crash), however it lands.
   s_expectedShutdown = true;

   // Capture shared_ptr atomically to avoid race conditions
   auto backendOps = s_chatBackendOps;

   // Request graceful shutdown if we have ProcessOperations; the wait is only
   // worthwhile when the request was actually sent (an older backend without
   // lifecycle/requestShutdown goes straight to SIGTERM below).
   if (backendOps && requestBackendShutdown(*backendOps, reason, gracePeriodMs))
   {
      DLOG("Sent graceful shutdown request, waiting up to {}ms", gracePeriodMs);

      const int POLL_INTERVAL_MS = 50;
      int elapsed = 0;

      while (s_chatBackendPid != -1 && elapsed < gracePeriodMs)
      {
         module_context::processSupervisor().poll();
         boost::this_thread::sleep(boost::posix_time::milliseconds(POLL_INTERVAL_MS));
         elapsed += POLL_INTERVAL_MS;
      }

      if (s_chatBackendPid != -1)
      {
         WLOG("Chat backend did not exit within its {}ms shutdown grace period; force terminating",
              gracePeriodMs);
      }
      else
      {
         DLOG("Backend exited gracefully after {}ms", elapsed);
      }
   }

   // Whatever the backend writes from here on, including during the wait
   // for it to exit, is not handled.
   s_backendStdout.stop();

   // Release ProcessOperations reference before force termination
   s_chatBackendOps.reset();

   // Force terminate if still running after the grace period. Prefer
   // terminate() through the retained process handle: the backend is a
   // detached child, so that signals its whole process group and any
   // children it spawned get the SIGTERM too, where terminateProcess()
   // reaches only the single pid. On Windows both are TerminateProcess(),
   // and the session's kill-on-close job object kills stragglers, so no
   // escalation is needed there.
   if (s_chatBackendPid != -1)
   {
      Error error = backendOps
            ? backendOps->terminate()
            : core::system::terminateProcess(s_chatBackendPid);
      if (error)
         LOG_ERROR(error);

#ifndef _WIN32
      // terminateProcess() is SIGTERM to the single pid; give the backend a
      // brief window to honor it, then SIGKILL its process group. It runs
      // detached (its own session and process group), and the only
      // parent-death guard it has is exitWithParent -- PR_SET_PDEATHSIG with
      // SIGTERM, the same signal it would be ignoring here, and compiled out
      // on macOS -- so without this escalation a surviving backend would
      // outlive the session forever (#18394).
      for (int i = 0; i < 10 && s_chatBackendPid != -1; i++)
      {
         module_context::processSupervisor().poll();
         boost::this_thread::sleep(boost::posix_time::milliseconds(50));
      }

      // Snapshot the pid before deciding to escalate: the reap can land on
      // the loop's final poll, and negating the -1 sentinel would aim the
      // SIGKILL at pid 1.
      PidType backendPid = s_chatBackendPid;
      if (backendPid > 1)
      {
         WLOG("Chat backend process {} did not exit at session exit; sending SIGKILL.",
              backendPid);

         // ESRCH means the group is already gone; anything else (e.g. EPERM,
         // a live process we could not signal) leaves an orphan behind, and
         // this log is the only artifact of that.
         if (::kill(-backendPid, SIGKILL) == -1 && errno != ESRCH)
            LOG_ERROR(systemError(errno, ERROR_LOCATION));
      }
#endif
   }

   s_chatBackendPid = -1;
   clearChatBackendPort();
}

void onSuspend(const r::session::RSuspendOptions& options, Settings* pSettings)
{
   DLOG("Session suspension starting - requesting graceful backend shutdown");

   // Persist whether backend was running before suspension
   bool wasRunning = (s_chatBackendPid != -1);
   pSettings->set("chat_suspended", wasRunning);

   // Persist whether to resume conversation
   // Resume if backend was running AND not closing (i.e., suspend or restart)
   bool shouldResumeConversation = wasRunning && !s_sessionClosing;
   pSettings->set("chat_resume_conversation", shouldResumeConversation);

   DLOG("Chat resume on next start: {}", shouldResumeConversation);

   // Reset flag for next cycle
   s_sessionClosing = false;

   // Stop the backend with the same bounded, supervisor-only sequence as
   // shutdown -- the suspend leg exits this process too (RCleanUp runs right
   // after the suspend handlers), and it must not wedge or orphan either.
   // Use a shorter grace period (0.5s instead of 1s) to be more responsive
   // while still allowing cleanup.
   stopChatBackendForSessionExit("suspend", 500);

   // Clear busy state
   s_chatBusy = false;
}

void onResume(const Settings& settings)
{
   DLOG("Session resuming");

   // Check if we were suspended with chat backend running
   bool wasSuspended = settings.getBool("chat_suspended", false);
   bool resumeConversation = settings.getBool("chat_resume_conversation", false);

   if (wasSuspended)
   {
      s_resumeChat = resumeConversation;
      DLOG("Restarting chat backend (resume conversation: {})", resumeConversation);

      Error error = startChatBackend(resumeConversation);
      if (error)
         LOG_ERROR(error);
   }
}

void onShutdown(bool terminatedNormally)
{
   // Clear busy state early
   s_chatBusy = false;

   // Request graceful shutdown, wait, and escalate as needed. On the suspend
   // leg the suspend handler has already run this and the call is a no-op.
   stopChatBackendForSessionExit("close", 1000);

   // Clear port
   clearChatBackendPort();

   // Clear notification queue
   {
      boost::mutex::scoped_lock lock(s_notificationQueueMutex);
      while (!s_notificationQueue.empty())
         s_notificationQueue.pop();
      s_activeTrackingIds.clear();
   }
}

} // end anonymous namespace

// ============================================================================
// Public API
// ============================================================================

bool isSuspendable()
{
   // Session can suspend if chat backend is NOT busy
   return !s_chatBusy;
}

bool isPositAssistantUnsupported()
{
   boost::mutex::scoped_lock lock(s_updateStateMutex);
   return s_updateState.unsupportedInstalledVersion ||
          s_updateState.unsupportedProtocol ||
          s_updateState.manifestUnavailable;
}

// ============================================================================
// Module Initialization
// ============================================================================

Error initialize()
{
   using boost::bind;
   using namespace module_context;

   // Read default log level
   std::string chatLogLevelStr = core::system::getenv("CHAT_LOG_LEVEL");
   if (!chatLogLevelStr.empty())
      setChatLogLevel(safe_convert::stringTo<int>(chatLogLevelStr, 0));

   // Read backend minimum log level filter
   std::string backendMinLevel = core::system::getenv("CHAT_BACKEND_MIN_LEVEL");
   if (!backendMinLevel.empty())
   {
      // Convert to lowercase for case-insensitive matching
      boost::algorithm::to_lower(backendMinLevel);

      // Validate it's a known level, otherwise keep default
      if (backendMinLevel == "trace" || backendMinLevel == "debug" ||
          backendMinLevel == "info" || backendMinLevel == "warn" ||
          backendMinLevel == "error" || backendMinLevel == "fatal")
      {
         setBackendMinLogLevel(backendMinLevel);
      }
      else
      {
         WLOG("Invalid CHAT_BACKEND_MIN_LEVEL value '{}', using default 'error'", backendMinLevel);
      }
   }

   // Read project options. isPaiSelected() and getConfiguredChatProvider() answer from
   // them first, so the install gate and the deferred startup update check depend on this.
   if (projects::projectContext().hasProject())
   {
      Error error = projects::projectContext().readAssistantOptions(&s_chatProjectOptions);
      if (error)
         LOG_ERROR(error);
   }

   // Validate assistant preference consistency
   // If user has Posit AI selected but Posit Assistant is no longer available, reset to "none".
   // This resets the global preference, so it reads that rather than isPaiSelected(),
   // which a project's setting can answer.
   if (prefs::userPrefs().assistant() == kAssistantPosit && !isPositAssistantEnabledByAdmin())
   {
      prefs::userPrefs().setAssistant(kAssistantNone);
   }

   // Validate chat provider preference consistency
   // If user has Posit selected as chat provider but PAI is no longer available, reset to "none".
   // Reads the global preference for the same reason as the assistant check above.
   if (prefs::userPrefs().chatProvider() == kChatProviderPosit && !isPositAssistantEnabledByAdmin())
   {
      prefs::userPrefs().setChatProvider(kChatProviderNone);
   }

   RS_REGISTER_CALL_METHOD(rs_chatSetLogLevel);
   RS_REGISTER_CALL_METHOD(rs_chatNormalizePath);

   // Register JSON-RPC notification handlers
   registerNotificationHandler("logger/log", handleLoggerLog);
   registerNotificationHandler("ui/showMessage", handleUIShowMessage);
   registerNotificationHandler("chat/setBusyStatus", handleSetBusyStatus);
   registerNotificationHandler("runtime/cancelExecution", handleCancelExecution);

   // Register event handlers
   events().onBackgroundProcessing.connect(onBackgroundProcessing);
   events().onShutdown.connect(onShutdown);
   events().onProjectOptionsUpdated.connect(onProjectOptionsUpdated);
   events().onClientInit.connect(onClientInit);
   events().onDeferredInit.connect(onDeferredInit);

   // Register handler to detect session close (vs suspend/restart)
   events().onQuit.connect([]() {
      s_sessionClosing = true;
      DLOG("Session closing - backend will NOT resume conversation on next start");
   });

   // Register suspend/resume handlers
   addSuspendHandler(SuspendHandler(
      boost::bind(onSuspend, _1, _2),
      onResume
   ));

   // Register RPC methods
   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(registerRpcMethod, "chat_verify_installed", chatVerifyInstalled))
      (bind(registerRpcMethod, "chat_start_backend", chatStartBackend))
      (bind(registerRpcMethod, "chat_stop_backend", chatStopBackend))
      (bind(registerRpcMethod, "chat_get_backend_url", chatGetBackendUrl))
      (bind(registerRpcMethod, "chat_get_backend_status", chatGetBackendStatus))
      (bind(registerRpcMethod, "chat_get_console_wait", chatGetConsoleWait))
      (bind(registerRpcMethod, "chat_get_version", chatGetVersion))
      (bind(registerAsyncRpcMethod, "chat_check_for_updates", chatCheckForUpdates))
      (bind(registerRpcMethod, "chat_set_update_check_override", chatSetUpdateCheckOverride))
      (bind(registerAsyncRpcMethod, "chat_install_update", chatInstallUpdate))
      (bind(registerRpcMethod, "chat_get_update_status", chatGetUpdateStatus))
      (bind(registerRpcMethod, "chat_doc_focused", chatDocFocused))
      (bind(registerRpcMethod, "chat_notify_ui_loaded", chatNotifyUILoaded))
      (bind(registerRpcMethod, "chat_explain", chatExplain))
      (bind(registerUriHandler, "/ai-chat", handleAIChatRequest))
      (bind(sourceModuleRFile, "SessionChat.R"))
      ;

   Error error = initBlock.execute();
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   // The startup manifest check is kicked from onDeferredInit now. The fetch is
   // async (subprocess), so it no longer needs the scheduleDelayedWork(idleOnly)
   // workaround that previously kept the blocking download.file() off the
   // critical startup path (see rstudio/rstudio#14202).

   DLOG("SessionChat module initialized successfully, URI handler registered for /ai-chat");
   return Success();
}

} // end namespace chat
} // end namespace modules
} // end namespace session
} // end namespace rstudio
