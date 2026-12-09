/*
 * ChatComposerText.hpp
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

#ifndef SESSION_CHAT_COMPOSER_TEXT_HPP
#define SESSION_CHAT_COMPOSER_TEXT_HPP

#include <chrono>
#include <deque>
#include <string>
#include <vector>

#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace session {
namespace modules {
namespace chat {
namespace composer_text {

// The notification that hands Posit Assistant text for its chat input. Posit
// Assistant advertises this name in the handshake when it accepts the
// notification; no release up to 1.15.1 does.
extern const char* const kQueueComposerTextMethod;

// How long text waits for a backend. Text the user asked for longer ago than
// this would arrive in the chat input with nothing on screen to explain it.
constexpr std::chrono::minutes kPendingLifetime{10};

// Most text held at once; the oldest is dropped to make room.
constexpr std::size_t kMaxPending = 8;

// What became of text handed to the chat module.
enum class Delivery
{
   // Written to the running backend.
   Sent,

   // Held until a backend finishes its handshake.
   Pending,

   // The running backend does not accept the notification, so the client was
   // asked to put the text in the chat input itself.
   Client
};

// The value reported to the client for a Delivery.
std::string deliveryName(Delivery delivery);

// The notification's JSON-RPC body.
core::json::Object queueComposerTextNotification(const std::string& text);

// Text waiting for a backend that can take it.
class PendingComposerText
{
public:
   using Clock = std::chrono::steady_clock;

   void add(const std::string& text, Clock::time_point now);

   // Removes all text, returning what is still young enough to deliver,
   // oldest first.
   std::vector<std::string> take(Clock::time_point now);

   std::size_t size() const;

private:
   struct Entry
   {
      std::string text;
      Clock::time_point queuedAt;
   };

   std::deque<Entry> entries_;
};

} // namespace composer_text
} // namespace chat
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_CHAT_COMPOSER_TEXT_HPP
