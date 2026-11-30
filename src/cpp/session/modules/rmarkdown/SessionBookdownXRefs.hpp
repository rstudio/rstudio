/*
 * SessionBookdownXRefs.hpp
 *
 * Copyright (C) 2022 by Posit Software, PBC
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
#ifndef SESSION_SESSION_BOOKDOWN_XREFS_HPP
#define SESSION_SESSION_BOOKDOWN_XREFS_HPP

#include <deque>
#include <string>
#include <vector>

#include <boost/function.hpp>
#include <boost/noncopyable.hpp>

namespace rstudio {
   namespace core {
      class Error;
      namespace system {
      struct ProcessResult;
      }
   }
}

namespace rstudio {
namespace session {
namespace modules {
namespace rmarkdown {
namespace bookdown {
namespace xrefs {

core::Error initialize();

// Indexes the cross references of documents in the background.
//
// Indexing a document means running pandoc over it. That must never happen
// synchronously on the main thread on behalf of background work: a pandoc
// that is slow, or never returns, would freeze the whole session
// (https://github.com/rstudio/rstudio/issues/19837). Requests are instead
// queued here, and pandoc is run for one document at a time through a Runner
// that returns immediately and reports the result later.
//
// Not thread safe: use from the main thread, and have the Runner complete
// there too.
class XRefAsyncIndexer : boost::noncopyable
{
public:
   typedef boost::function<void(const core::system::ProcessResult&)> RunCompleted;

   // Starts pandoc over the (already prepared) markdown, returning without
   // waiting for it. Calls the RunCompleted exactly once when pandoc is
   // done, unless it returns an error, in which case it never calls it.
   typedef boost::function<core::Error(const std::string& markdown,
                                       const RunCompleted& onCompleted)>
      Runner;

   // Receives the index entries for a document, one per cross reference
   typedef boost::function<void(const std::vector<std::string>& entries)> Indexed;

   explicit XRefAsyncIndexer(const Runner& runner);

   // Interactive requests, for what the user is editing, run before
   // Background ones, which catch the index up with files on disk.
   enum Priority
   {
      Background,
      Interactive
   };

   // Queue a document for indexing. 'key' identifies the index being
   // updated: a newer request for a key replaces one still waiting, whose
   // 'onIndexed' is then never called. A run already in flight for the key
   // finishes and calls its 'onIndexed' first. A request with the same
   // contents as one waiting or in flight is ignored. 'onIndexed' is not
   // called if indexing fails, which leaves whatever the caller indexed
   // before in place.
   void enqueue(const std::string& key,
                const std::string& contents,
                Priority priority,
                const Indexed& onIndexed);

   // Drop the requests whose key matches; their 'onIndexed' is never called
   void cancel(const boost::function<bool(const std::string& key)>& matches);

   // Drop every request and accept no more, for good. Used at shutdown, so
   // that a pandoc run being reaped does not start another.
   void stop();

   // Requests that have not completed, including one pandoc is running for
   std::size_t pending() const;

private:
   struct Request
   {
      std::string key;
      std::string contents;
      Priority priority;
      Indexed onIndexed;
   };

   void runNext();
   void onRunCompleted(int runId,
                       const Indexed& onIndexed,
                       const core::system::ProcessResult& result);

   Runner runner_;
   std::deque<Request> queue_;
   bool stopped_;

   // the run in flight, if any; 'runAbandoned_' when its request was
   // cancelled after pandoc had started
   bool running_;
   int runId_;
   std::string runKey_;
   std::string runContents_;
   bool runAbandoned_;
};

// The Runner used by the session: runs the bundled pandoc as a child process
// polled by the session, and gives up on it after a time limit.
core::Error runXRefIndexPandoc(const std::string& markdown,
                               const XRefAsyncIndexer::RunCompleted& onCompleted);

} // namespace xrefs
} // namespace bookdown
} // namespace rmarkdown
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_SESSION_BOOKDOWN_XREFS_HPP
