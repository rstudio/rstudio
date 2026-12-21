/*
 * ChildProcessOutputQueue.cpp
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

#include <utility>

namespace rstudio {
namespace core {
namespace system {

ChildProcessOutputQueue::ChildProcessOutputQueue(std::size_t capacity)
   : capacity_(capacity),
     size_(0),
     stopping_(false)
{
}

bool ChildProcessOutputQueue::push(bool isStderr, const char* data, std::size_t size)
{
   boost::unique_lock<boost::mutex> lock(mutex_);
   while (size_ >= capacity_ && !stopping_)
      roomAvailable_.wait(lock);

   if (size_ >= capacity_)
      return false;

   if (!chunks_.empty() && chunks_.back().isStderr == isStderr)
      chunks_.back().data.append(data, size);
   else
      chunks_.push_back({ isStderr, std::string(data, size) });

   size_ += size;
   return true;
}

void ChildProcessOutputQueue::pushError(const Error& error)
{
   boost::lock_guard<boost::mutex> lock(mutex_);
   if (!error_)
      error_ = error;
}

void ChildProcessOutputQueue::take(std::vector<Chunk>* pChunks, Error* pError)
{
   {
      boost::lock_guard<boost::mutex> lock(mutex_);

      *pChunks = std::move(chunks_);
      chunks_.clear();
      size_ = 0;

      *pError = error_;
      error_ = Success();
   }

   roomAvailable_.notify_all();
}

void ChildProcessOutputQueue::stop()
{
   {
      boost::lock_guard<boost::mutex> lock(mutex_);
      stopping_ = true;
   }

   roomAvailable_.notify_all();
}

bool ChildProcessOutputQueue::stopping() const
{
   boost::lock_guard<boost::mutex> lock(mutex_);
   return stopping_;
}

} // namespace system
} // namespace core
} // namespace rstudio
