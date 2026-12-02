/*
 * SessionAssistant.hpp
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

#ifndef RSTUDIO_SESSION_MODULES_ASSISTANT_HPP
#define RSTUDIO_SESSION_MODULES_ASSISTANT_HPP

#include <chrono>
#include <cstddef>
#include <functional>
#include <string>
#include <vector>

#include <shared_core/FilePath.hpp>

namespace rstudio {
namespace core {
class Error;
namespace system {
class ProcessOperations;
} // namespace system
} // namespace core
} // namespace rstudio

namespace rstudio {
namespace session {
namespace modules {
namespace assistant {

int assistantRuntimeStatus();

// Default bound applied to agent stderr before logging or accumulating it. A
// crashing Node.js agent prints the offending source line before the stack
// trace, and for a bundled agent that "line" is the entire minified bundle --
// tens of kilobytes per chunk with the useful text (error and stack trace) at
// the end.
constexpr std::size_t kAgentStderrMaxBytes = 4096;

// Bounded tail of agent stderr: keeps at most the last maxLength bytes
// appended, plus a cumulative count of the bytes dropped. text() prefixes a
// truncated tail with a marker noting that count (so the result can slightly
// exceed maxLength). The cut never lands mid-way through a UTF-8 character,
// since the text is embedded in JSON. Exposed for testing.
class AgentStderrTail
{
public:
   explicit AgentStderrTail(std::size_t maxLength)
      : maxLength_(maxLength)
   {
   }

   void append(const std::string& text);
   void set(const std::string& text);
   void clear();
   std::string text() const;

private:
   std::size_t maxLength_;
   std::size_t droppedBytes_ = 0;
   std::string tail_;
};

// One-shot convenience over AgentStderrTail, for bounding a single chunk.
std::string agentStderrTail(const std::string& text, std::size_t maxLength);

// Splits the stdout of the agent, or of the chat backend, into the bodies of
// its Content-Length framed messages, keeping a message split across reads
// until the rest arrives. A header block without a valid Content-Length is
// skipped to the next Content-Length header, and described in errors. A
// Content-Length that doesn't match its body can't be detected.
class AgentStdoutReader
{
public:
   std::vector<std::string> append(const std::string& chunk,
                                   std::vector<std::string>* pErrors = nullptr);
   void clear();

private:
   std::string buffer_;

   // The length of the body after a header already read from buffer_, or 0.
   std::size_t bodyLength_ = 0;
};

// The errors from one AgentStdoutReader::append() as one line, since junk can
// hold an error every few bytes: the first, and how many more. Empty if none.
std::string agentStdoutErrorSummary(const std::vector<std::string>& errors);

// Resolve the next-edit-suggestion (NES) language server script within a Posit
// Assistant installation directory. Returns an empty path when installPath is
// empty (no installation was located) or holds no language server script.
// Exposed for testing.
core::FilePath nesLanguageServerPath(const core::FilePath& installPath);

// Whether a located Posit Assistant installation lacks the NES language
// server. False when installPath is empty: with nothing installed yet, a later
// install may include NES. Exposed for testing.
bool isNesMissing(const core::FilePath& installPath);

// The assistant to run for the selected one: Posit AI is run as (None) when
// the installation lacks NES, so the selection is kept rather than rewritten.
// Exposed for testing.
std::string effectiveAssistantType(const std::string& selectedAssistant,
                                   bool nesMissing);

// Whether an RSTUDIO_AGENT_PATH override naming an existing file is used to
// launch the given assistant. A helper configured for that assistant launches
// the assistant's own language server instead. Exposed for testing.
bool agentPathOverrideApplies(const std::string& assistant,
                              bool overrideExists,
                              bool positHelperConfigured,
                              bool copilotHelperConfigured);

// Whether the Posit Assistant installation lacked NES at the last
// synchronize(), which is what the client is told.
bool isPositAssistantNesMissing();

// Accumulates the time the session spends servicing events, which is the only
// time agent requests can be written and agent replies read. Each gap between
// ticks counts for at most maxGap, so time R spends blocked in code that
// doesn't service events isn't charged to requests waiting on the agent.
class ServicedClock
{
public:
   explicit ServicedClock(std::chrono::steady_clock::duration maxGap);

   void tick(std::chrono::steady_clock::time_point now);
   std::chrono::steady_clock::duration elapsed() const;

private:
   std::chrono::steady_clock::duration maxGap_;
   std::chrono::steady_clock::duration elapsed_;
   std::chrono::steady_clock::time_point lastTick_;
   bool ticked_ = false;
};

// How long the agent has to answer a request with the given method, in
// serviced time, before the idle sweep cancels it as dropped. Exposed for testing.
std::chrono::steady_clock::duration agentRequestTimeout(const std::string& method);

// Hooks that drive the agent request and reply handling without a running
// agent, each standing in for the production step its name describes.
// onResult receives whether the request was cancelled. Exposed for testing.
void addPendingAgentRequestForTesting(const std::string& requestId,
                                      const std::string& method,
                                      bool written,
                                      std::chrono::steady_clock::time_point now,
                                      const std::function<void(bool)>& onResult);
void queueAgentReplyForTesting(const std::string& reply);
void queueAgentNotificationForTesting(const std::string& method);
void focusDocumentForTesting(const std::string& documentId);
void forwardDocChangeForTesting(const std::string& uri, const std::string& text);
void resendFocusForTesting();
void syncOpenDocumentsForTesting();
void resetForNewAgentForTesting();
void writeQueuedAgentRequestsForTesting(core::system::ProcessOperations& operations);
void runBackgroundProcessingForTesting(bool isIdle,
                                       std::chrono::steady_clock::time_point now);

// Synchronously stop the assistant agent, waiting for the process to exit so
// its file handles are released. Returns true if the agent stopped (or was not
// running), false on timeout. Use after an install, so the agent restarts on
// the newly selected installation.
//
// Must NOT be called from within a process-supervisor poll (e.g. a manifest
// fetch completion delivered inline on the main thread): the wait re-enters the
// supervisor poll, whose re-entrancy guard makes the nested poll a no-op, so the
// agent's exit is never observed and the wait runs its full timeout. Use
// requestAgentStop() on those paths instead.
bool stopAgentForUpdate();

// Request that the assistant agent stop, without waiting for it to exit. The
// process is terminated and reaped by normal background polling. Use when the
// running agent has become unsupported and should no longer run; this is safe to
// call from within a supervisor poll, where stopAgentForUpdate() would block for
// its full timeout.
void requestAgentStop();

core::Error initialize();

} // end namespace assistant
} // end namespace modules
} // end namespace session
} // end namespace rstudio

#endif /* RSTUDIO_SESSION_MODULES_ASSISTANT_HPP */
