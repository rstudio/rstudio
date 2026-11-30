/*
 * ChatExecutionDeadline.cpp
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

#include "ChatExecutionDeadline.hpp"

#include <algorithm>
#include <climits>
#include <cmath>

namespace rstudio {
namespace session {
namespace modules {
namespace chat {
namespace execution {

void ExecutionDeadline::arm(Clock::time_point queuedTime, int timeoutMs)
{
   passed_ = false;
   interrupted_ = false;
   agentCodeRunning_ = false;
   if (timeoutMs > 0)
      deadline_ = queuedTime + std::chrono::milliseconds(timeoutMs);
   else
      deadline_ = boost::none;
}

bool ExecutionDeadline::expired(Clock::time_point now)
{
   if (deadline_ && now >= *deadline_)
      passed_ = true;

   return passed_;
}

bool ExecutionDeadline::takeInterrupt(Clock::time_point now)
{
   if (!deadline_ || !agentCodeRunning_ || !expired(now))
      return false;

   interrupted_ = true;
   return true;
}

void ExecutionDeadline::setAgentCodeRunning(bool running)
{
   agentCodeRunning_ = running;
}

bool ExecutionDeadline::passed() const
{
   return passed_;
}

bool ExecutionDeadline::interrupted() const
{
   return interrupted_;
}

bool ExecutionDeadline::disarm()
{
   deadline_ = boost::none;
   return passed_;
}

bool expiredInQueue(Clock::time_point queuedTime, int timeoutMs, Clock::time_point now)
{
   return timeoutMs > 0 && now - queuedTime >= std::chrono::milliseconds(timeoutMs);
}

bool busyAnswerDue(Clock::time_point queuedTime, int timeoutMs, Clock::time_point now)
{
   if (timeoutMs <= 0)
      return false;

   int marginMs = std::min(5000, timeoutMs / 5);
   return now - queuedTime >= std::chrono::milliseconds(timeoutMs - marginMs);
}

BlockedRequestAction blockedRequestAction(const BlockedRequest& request,
                                          bool busyAnswerSent,
                                          Clock::time_point now)
{
   if (request.backendGone)
      return BlockedRequestAction::Drop;
   if (request.answered)
      return BlockedRequestAction::Wait;
   if (request.canceled)
      return BlockedRequestAction::AnswerCanceled;

   bool due = request.responseTimeout > 0 &&
      (busyAnswerSent || busyAnswerDue(request.queuedTime, request.responseTimeout, now));
   if (!due)
      return BlockedRequestAction::Wait;

   return request.silent ? BlockedRequestAction::AnswerBusyKeep : BlockedRequestAction::AnswerBusy;
}

int queueTimeout(const DrainedRequest& request)
{
   if (request.waitedOnUserCode && !request.silent)
      return request.responseTimeout;
   return request.timeout;
}

DrainAction drainAction(const DrainedRequest& request, int maxWaitMs, Clock::time_point now)
{
   if (request.answered)
      return DrainAction::RunUnanswered;
   if (request.canceled)
      return DrainAction::AnswerCanceled;
   if (expiredInQueue(request.queuedTime, queueTimeout(request), now))
      return DrainAction::AnswerTimedOut;

   bool pastCap = now - request.queuedTime > std::chrono::milliseconds(maxWaitMs);
   if (!request.waitedOnUserCode && pastCap)
      return DrainAction::RejectQueueCap;
   return DrainAction::Run;
}

bool waitNoticeDue(Clock::time_point queuedTime, Clock::time_point now)
{
   return now - queuedTime >= std::chrono::milliseconds(3000);
}

void BusyHandoff::started()
{
   held_ = false;
}

bool BusyHandoff::finished(bool ran, bool queueEmpty)
{
   bool owned = ran || held_;
   held_ = owned && !queueEmpty;
   return owned && queueEmpty;
}

int timeoutFromOption(double timeoutMs)
{
   // Written as a negation so NaN also reads as no limit
   if (!(timeoutMs > 0))
      return 0;

   return static_cast<int>(std::min(std::ceil(timeoutMs), static_cast<double>(INT_MAX)));
}

int requestTimeout(double timeoutMs, bool captureOutput, bool silent)
{
   if (!captureOutput || silent)
      return 0;

   return timeoutFromOption(timeoutMs);
}

} // namespace execution
} // namespace chat
} // namespace modules
} // namespace session
} // namespace rstudio
