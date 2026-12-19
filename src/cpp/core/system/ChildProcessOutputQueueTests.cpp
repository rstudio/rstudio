/*
 * ChildProcessOutputQueueTests.cpp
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

#include "ChildProcessOutputQueue.hpp"

#include <atomic>

#include <boost/thread.hpp>

#include <gtest/gtest.h>

namespace rstudio {
namespace core {
namespace system {
namespace tests {

using Chunk = ChildProcessOutputQueue::Chunk;

TEST(ChildProcessOutputQueueTest, KeepsOrderAndJoinsRunsFromOneStream)
{
   ChildProcessOutputQueue queue;
   EXPECT_TRUE(queue.push(true, "e1", 2));
   EXPECT_TRUE(queue.push(false, "o1", 2));
   EXPECT_TRUE(queue.push(false, "o2", 2));
   EXPECT_TRUE(queue.push(true, "e2", 2));

   std::vector<Chunk> chunks;
   Error error;
   queue.take(&chunks, &error);

   ASSERT_EQ(3u, chunks.size());
   EXPECT_TRUE(chunks[0].isStderr);
   EXPECT_EQ("e1", chunks[0].data);
   EXPECT_FALSE(chunks[1].isStderr);
   EXPECT_EQ("o1o2", chunks[1].data);
   EXPECT_TRUE(chunks[2].isStderr);
   EXPECT_EQ("e2", chunks[2].data);
   EXPECT_FALSE(error);

   queue.take(&chunks, &error);
   EXPECT_TRUE(chunks.empty());
}

TEST(ChildProcessOutputQueueTest, ReaderWaitsWhileFull)
{
   ChildProcessOutputQueue queue(4);
   ASSERT_TRUE(queue.push(false, "abcd", 4));

   std::atomic<bool> pushed(false);
   boost::thread reader([&]() { pushed = queue.push(true, "e", 1); });

   // can only pass wrongly, if the reader is slow to start
   bool waited = !reader.timed_join(boost::posix_time::milliseconds(100));

   std::vector<Chunk> chunks;
   Error error;
   queue.take(&chunks, &error);
   bool resumed = reader.timed_join(boost::posix_time::seconds(10));

   queue.stop();
   reader.join();

   EXPECT_TRUE(waited);
   EXPECT_TRUE(resumed);
   EXPECT_TRUE(pushed);

   queue.take(&chunks, &error);
   ASSERT_EQ(1u, chunks.size());
   EXPECT_EQ("e", chunks[0].data);
}

TEST(ChildProcessOutputQueueTest, StopReleasesReaderWaitingWhileFull)
{
   ChildProcessOutputQueue queue(4);
   ASSERT_TRUE(queue.push(false, "abcd", 4));

   std::atomic<bool> pushed(true);
   boost::thread reader([&]() { pushed = queue.push(true, "e", 1); });

   // can only pass wrongly, if the reader is slow to start
   bool waited = !reader.timed_join(boost::posix_time::milliseconds(100));

   queue.stop();
   ASSERT_TRUE(reader.timed_join(boost::posix_time::seconds(10)));
   EXPECT_TRUE(waited);

   // full and stopping: the output is dropped rather than waited on
   EXPECT_FALSE(pushed);
   EXPECT_TRUE(queue.stopping());

   // with room, output is still taken while stopping
   std::vector<Chunk> chunks;
   Error error;
   queue.take(&chunks, &error);
   EXPECT_TRUE(queue.push(true, "e", 1));
}

TEST(ChildProcessOutputQueueTest, KeepsFirstError)
{
   ChildProcessOutputQueue queue;
   queue.pushError(systemError(boost::system::errc::io_error, ERROR_LOCATION));
   queue.pushError(systemError(boost::system::errc::broken_pipe, ERROR_LOCATION));

   std::vector<Chunk> chunks;
   Error error;
   queue.take(&chunks, &error);
   EXPECT_TRUE(error.matches(boost::system::errc::io_error));

   queue.take(&chunks, &error);
   EXPECT_FALSE(error);
}

} // namespace tests
} // namespace system
} // namespace core
} // namespace rstudio
