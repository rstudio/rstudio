/*
 * ChatComposerTextTests.cpp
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

#include <chrono>
#include <string>
#include <vector>

#include <gtest/gtest.h>

using namespace rstudio::core;
using namespace rstudio::session::modules::chat::composer_text;

namespace {

const PendingComposerText::Clock::time_point kStart{};

} // anonymous namespace

TEST(ChatComposerText, NotificationCarriesTheText)
{
   json::Object notification = queueComposerTextNotification("Explain `x`\n");

   EXPECT_EQ("2.0", notification["jsonrpc"].getString());
   EXPECT_EQ("chat/queueComposerText", notification["method"].getString());
   EXPECT_EQ("Explain `x`\n", notification["params"].getObject()["text"].getString());

   // a notification, not a request: no reply is expected
   EXPECT_FALSE(notification.hasMember("id"));
}

TEST(ChatComposerText, TakeReturnsTextOldestFirstAndEmptiesTheQueue)
{
   PendingComposerText pending;
   pending.add("first", kStart);
   pending.add("second", kStart + std::chrono::seconds(1));

   std::vector<std::string> expected = { "first", "second" };
   EXPECT_EQ(expected, pending.take(kStart + std::chrono::seconds(2)));
   EXPECT_EQ(0u, pending.size());
   EXPECT_TRUE(pending.take(kStart + std::chrono::seconds(3)).empty());
}

TEST(ChatComposerText, TakeDropsTextOlderThanTheLifetime)
{
   PendingComposerText pending;
   pending.add("stale", kStart);
   pending.add("fresh", kStart + std::chrono::minutes(5));

   auto now = kStart + kPendingLifetime + std::chrono::seconds(1);
   std::vector<std::string> expected = { "fresh" };
   EXPECT_EQ(expected, pending.take(now));

   // the stale text is gone, not kept for a later take
   EXPECT_EQ(0u, pending.size());
}

TEST(ChatComposerText, TextExactlyAtTheLifetimeIsStillDelivered)
{
   PendingComposerText pending;
   pending.add("text", kStart);

   EXPECT_EQ(1u, pending.take(kStart + kPendingLifetime).size());
}

TEST(ChatComposerText, AddDropsTheOldestTextWhenFull)
{
   PendingComposerText pending;
   for (std::size_t i = 0; i < kMaxPending + 2; i++)
      pending.add(std::to_string(i), kStart);

   EXPECT_EQ(kMaxPending, pending.size());

   std::vector<std::string> texts = pending.take(kStart);
   EXPECT_EQ("2", texts.front());
   EXPECT_EQ(std::to_string(kMaxPending + 1), texts.back());
}

TEST(ChatComposerText, DeliveryNames)
{
   EXPECT_EQ("sent", deliveryName(Delivery::Sent));
   EXPECT_EQ("pending", deliveryName(Delivery::Pending));
   EXPECT_EQ("unsupported", deliveryName(Delivery::Unsupported));
}
