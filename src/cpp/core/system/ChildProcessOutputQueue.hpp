/*
 * ChildProcessOutputQueue.hpp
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

#ifndef CORE_SYSTEM_CHILD_PROCESS_OUTPUT_QUEUE_HPP
#define CORE_SYSTEM_CHILD_PROCESS_OUTPUT_QUEUE_HPP

#include <cstddef>
#include <string>
#include <vector>

#include <boost/noncopyable.hpp>
#include <boost/thread/condition_variable.hpp>
#include <boost/thread/mutex.hpp>

#include <shared_core/Error.hpp>

namespace rstudio {
namespace core {
namespace system {

// Carries a child's stdout and stderr from the threads that read its pipes to
// the thread that polls it, in the order the readers read it (see
// ProcessOptions::preserveOutputOrder).
//
// A reader that finds the queue full waits until the poller takes the output.
// The child then blocks on its full pipe, as it would with no reader, instead
// of the queue growing for as long as nobody polls.
class ChildProcessOutputQueue : boost::noncopyable
{
public:
   struct Chunk
   {
      bool isStderr;
      std::string data;
   };

   explicit ChildProcessOutputQueue(std::size_t capacity = 1024 * 1024);

   // Reader side. Waits while the queue is full, unless stopping. Returns
   // false, dropping the data, once the queue is full after stop(): a reader
   // draining the pipes at exit must give up rather than wait for a poller
   // that is waiting for it.
   bool push(bool isStderr, const char* data, std::size_t size);

   // Reader side. Keeps only the first error.
   void pushError(const Error& error);

   // Poller side. Takes everything queued so far.
   void take(std::vector<Chunk>* pChunks, Error* pError);

   // Wakes waiting readers; from here on push() never waits.
   void stop();
   bool stopping() const;

private:
   const std::size_t capacity_;

   mutable boost::mutex mutex_;
   boost::condition_variable roomAvailable_;
   std::vector<Chunk> chunks_;
   std::size_t size_;
   bool stopping_;
   Error error_;
};

} // namespace system
} // namespace core
} // namespace rstudio

#endif // CORE_SYSTEM_CHILD_PROCESS_OUTPUT_QUEUE_HPP
