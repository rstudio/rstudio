/*
 * ChatComposerText.cpp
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

#include "ChatComposerText.hpp"

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace modules {
namespace chat {
namespace composer_text {

const char* const kQueueComposerTextMethod = "chat/queueComposerText";

std::string deliveryName(Delivery delivery)
{
   switch (delivery)
   {
      case Delivery::Sent:
         return "sent";
      case Delivery::Pending:
         return "pending";
      case Delivery::Unsupported:
         return "unsupported";
   }

   return "unsupported";
}

json::Object queueComposerTextNotification(const std::string& text)
{
   json::Object params;
   params["text"] = text;

   json::Object notification;
   notification["jsonrpc"] = "2.0";
   notification["method"] = kQueueComposerTextMethod;
   notification["params"] = params;

   return notification;
}

void PendingComposerText::add(const std::string& text, Clock::time_point now)
{
   while (entries_.size() >= kMaxPending)
      entries_.pop_front();

   entries_.push_back({ text, now });
}

std::vector<std::string> PendingComposerText::take(Clock::time_point now)
{
   std::vector<std::string> texts;
   for (const Entry& entry : entries_)
   {
      if (now - entry.queuedAt <= kPendingLifetime)
         texts.push_back(entry.text);
   }

   entries_.clear();
   return texts;
}

std::size_t PendingComposerText::size() const
{
   return entries_.size();
}

} // namespace composer_text
} // namespace chat
} // namespace modules
} // namespace session
} // namespace rstudio
