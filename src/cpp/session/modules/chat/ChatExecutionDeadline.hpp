/*
 * ChatExecutionDeadline.hpp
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

#ifndef SESSION_CHAT_EXECUTION_DEADLINE_HPP
#define SESSION_CHAT_EXECUTION_DEADLINE_HPP

#include <chrono>

#include <boost/optional.hpp>

namespace rstudio {
namespace session {
namespace modules {
namespace chat {
namespace execution {

using Clock = std::chrono::steady_clock;

// The time limit a runtime/executeCode request sets with its timeout option,
// in milliseconds. It covers the whole request, queue wait included, since
// that is how long the backend waits for the response. It counts from when
// RStudio reads the request, which can be after the backend sent it: the
// backend's messages are read only while R polls for events, so not while R
// is blocked in native code. A non-positive timeout sets no limit.
class ExecutionDeadline
{
public:
   // Starts enforcing timeoutMs from queuedTime, forgetting any earlier pass
   void arm(Clock::time_point queuedTime, int timeoutMs);

   // Whether the deadline has passed by now; a pass is remembered
   bool expired(Clock::time_point now);

   // True for every call at or after the deadline while the agent's code
   // runs, so the caller interrupts R again if that code caught the last
   // interrupt; false before the deadline, outside the agent's code, and
   // when disarmed
   bool takeInterrupt(Clock::time_point now);

   // Marks when the agent's code starts and stops running, so interrupts
   // don't land in RStudio's own R calls around it. arm() starts with it
   // stopped.
   void setAgentCodeRunning(bool running);

   // Whether the deadline was found passed since the last arm
   bool passed() const;

   // Whether takeInterrupt asked for an interrupt since the last arm
   bool interrupted() const;

   // Stops enforcing the deadline; returns passed()
   bool disarm();

private:
   boost::optional<Clock::time_point> deadline_;
   bool passed_ = false;
   bool interrupted_ = false;
   bool agentCodeRunning_ = false;
};

// Whether a request queued at queuedTime used up its whole timeout before it
// could start, so it should not start at all
bool expiredInQueue(Clock::time_point queuedTime, int timeoutMs, Clock::time_point now);

// Whether a request waiting on the user's code should be answered now, before
// the backend's timer (which started earlier) gives up on it: a fifth of the
// timeout it sent, at most 5 s, before that timeout. Never without a timeout.
bool busyAnswerDue(Clock::time_point queuedTime, int timeoutMs, Clock::time_point now);

// A request queued behind the user's code, as blockedRequestAction() sees it
struct BlockedRequest
{
   bool backendGone = false;
   bool canceled = false;
   // Answered not run by an earlier AnswerBusyKeep
   bool answered = false;
   bool silent = false;
   int responseTimeout = 0;
   Clock::time_point queuedTime;
};

enum class BlockedRequestAction
{
   Wait,           // leave it queued
   Drop,           // remove it unanswered: no backend is left to answer
   AnswerCanceled, // answer it as canceled, and remove it
   AnswerBusy,     // answer it as not run, and remove it
   AnswerBusyKeep  // answer it as not run, but keep it to run, unanswered, later
};

// What to do with a request queued behind the user's code. Once one request
// has been answered not run during that code (busyAnswerSent), later ones are
// answered at once. Silent requests (the setup and teardown around the
// agent's code) are kept, so a teardown never misses the setup it undoes.
BlockedRequestAction blockedRequestAction(const BlockedRequest& request,
                                          bool busyAnswerSent,
                                          Clock::time_point now);

// A request taken from the queue to run, as drainAction() sees it
struct DrainedRequest
{
   // Answered not run by an earlier BlockedRequestAction::AnswerBusyKeep
   bool answered = false;
   bool canceled = false;
   bool silent = false;
   bool waitedOnUserCode = false;
   // The run limit (see requestTimeout) and the timeout the request sent
   int timeout = 0;
   int responseTimeout = 0;
   Clock::time_point queuedTime;
};

enum class DrainAction
{
   Run,
   RunUnanswered,  // run it without a response: it was answered already
   AnswerCanceled,
   AnswerTimedOut, // its timeout ran out in the queue (see queueTimeout)
   RejectQueueCap  // it waited past the queue cap
};

// How long a request may wait in the queue. Behind the user's code it is the
// timeout it sent, except for a silent setup or teardown, which must run in
// pairs; behind the agent's code only the agent's code is limited.
int queueTimeout(const DrainedRequest& request);

// What to do with a request taken from the queue. The queue cap (maxWaitMs)
// doesn't apply to waits on the user's code, where a request with a timeout
// is answered before it runs out and one without may wait for the console.
DrainAction drainAction(const DrainedRequest& request, int maxWaitMs, Clock::time_point now);

// Whether a request queued at queuedTime has waited on the user's code long
// enough to tell the user, so a short wait doesn't flash a notice
bool waitNoticeDue(Clock::time_point queuedTime, Clock::time_point now);

// Decides when queued requests release the console's busy state. A request
// that runs marks the console busy, and while more requests wait it is
// handed from one to the next rather than released in between. A request
// that expires without running releases it only when such a handoff left it
// busy: the expiry may happen in idle work inside something else that holds
// the console (a user command in file.choose(), or a chat request in
// readline()), which must keep it.
class BusyHandoff
{
public:
   // A queued request starts running, and owns the busy state it sets
   void started();

   // A queued request ran, or expired without running; returns whether to
   // release the console's busy state
   bool finished(bool ran, bool queueEmpty);

private:
   bool held_ = false;
};

// The timeout option's value, read as a JSON number, in whole milliseconds:
// a fraction rounds up rather than down to "no limit", and a value past
// int's range is clamped. Non-positive means no limit (0).
int timeoutFromOption(double timeoutMs);

// The time limit for a request with these options, as timeoutFromOption()
// reads it, or 0 for none. Only the agent's code is limited: interactive
// requests that capture output. Every 11.x Assistant also sends a timeout
// with the chat pane's Run in Console action (captureOutput false), whose
// code the user chose to run and expects to finish, and with the silent
// setup and teardown around the agent's code, whose teardown must still run
// after code that outlived its own limit.
int requestTimeout(double timeoutMs, bool captureOutput, bool silent);

} // namespace execution
} // namespace chat
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_CHAT_EXECUTION_DEADLINE_HPP
