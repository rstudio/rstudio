/*
 * SessionBookdownXRefsTests.cpp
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

#include <gtest/gtest.h>

#include "SessionBookdownXRefs.hpp"

#include <algorithm>

#include <boost/algorithm/string.hpp>
#include <boost/make_shared.hpp>
#include <boost/thread.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

#include <core/system/Process.hpp>

#include <session/SessionModuleContext.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace modules {
namespace rmarkdown {
namespace bookdown {
namespace xrefs {

namespace {

typedef std::vector<std::string> Entries;

// Stands in for pandoc: records each run it is asked to start, and completes
// one only when the test says so.
struct FakePandoc
{
   struct Run
   {
      std::string markdown;
      XRefAsyncIndexer::RunCompleted onCompleted;
   };

   XRefAsyncIndexer::Runner runner()
   {
      return [this](const std::string& markdown,
                    const XRefAsyncIndexer::RunCompleted& onCompleted) -> Error {
         if (startsToFail > 0)
         {
            startsToFail--;
            return systemError(boost::system::errc::no_such_file_or_directory, ERROR_LOCATION);
         }

         Run run;
         run.markdown = markdown;
         run.onCompleted = onCompleted;
         runs.push_back(run);
         return Success();
      };
   }

   void complete(std::size_t run, const std::string& output, int exitStatus = EXIT_SUCCESS)
   {
      core::system::ProcessResult result;
      result.exitStatus = exitStatus;
      result.stdOut = output;
      runs.at(run).onCompleted(result);
   }

   std::vector<Run> runs;

   // how many of the next runs fail to start
   int startsToFail = 0;
};

// Collects what a request was indexed with
struct Indexed
{
   XRefAsyncIndexer::Indexed callback()
   {
      return [this](const Entries& indexed) {
         calls++;
         entries = indexed;
      };
   }

   int calls = 0;
   Entries entries;
};

} // anonymous namespace

// The regression test for #19837: queueing a document must not wait for
// pandoc. With the fake, a wait would never end.
TEST(XRefAsyncIndexerTest, EnqueueReturnsBeforePandocCompletes)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed indexed;

   indexer.enqueue("saved:intro.Rmd", "# Introduction {#intro}", XRefAsyncIndexer::Background, indexed.callback());

   ASSERT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ(0, indexed.calls);
   EXPECT_EQ(1u, indexer.pending());

   pandoc.complete(0, "h1:intro Introduction\n");

   EXPECT_EQ(1, indexed.calls);
   EXPECT_EQ(Entries({"h1:intro Introduction", ""}), indexed.entries);
   EXPECT_EQ(0u, indexer.pending());
}

TEST(XRefAsyncIndexerTest, RunsPandocForOneDocumentAtATime)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed first, second;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, first.callback());
   indexer.enqueue("saved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, second.callback());

   ASSERT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ("# One {#one}", pandoc.runs[0].markdown);
   EXPECT_EQ(2u, indexer.pending());

   pandoc.complete(0, "h1:one One");

   ASSERT_EQ(2u, pandoc.runs.size());
   EXPECT_EQ("# Two {#two}", pandoc.runs[1].markdown);
   EXPECT_EQ(1, first.calls);
   EXPECT_EQ(0, second.calls);

   pandoc.complete(1, "h1:two Two");

   EXPECT_EQ(Entries({"h1:two Two"}), second.entries);
   EXPECT_EQ(0u, indexer.pending());
}

TEST(XRefAsyncIndexerTest, NewerRequestReplacesQueuedOne)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed first, stale, fresh;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, first.callback());
   indexer.enqueue("unsaved:02.Rmd", "# Old {#old}", XRefAsyncIndexer::Background, stale.callback());
   indexer.enqueue("unsaved:02.Rmd", "# New {#new}", XRefAsyncIndexer::Background, fresh.callback());

   EXPECT_EQ(2u, indexer.pending());

   pandoc.complete(0, "h1:one One");

   ASSERT_EQ(2u, pandoc.runs.size());
   EXPECT_EQ("# New {#new}", pandoc.runs[1].markdown);

   pandoc.complete(1, "h1:new New");

   EXPECT_EQ(0, stale.calls);
   EXPECT_EQ(Entries({"h1:new New"}), fresh.entries);
}

// A run in flight is not thrown away for a newer request: a document that
// keeps changing faster than pandoc runs would otherwise never be indexed.
TEST(XRefAsyncIndexerTest, RunInFlightPublishesBeforeNewerRequestRuns)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed older, newer;

   indexer.enqueue("unsaved:01.Rmd", "# Old {#old}", XRefAsyncIndexer::Interactive, older.callback());
   indexer.enqueue("unsaved:01.Rmd", "# New {#new}", XRefAsyncIndexer::Interactive, newer.callback());

   // pandoc is still running for the old contents, so the new ones wait
   ASSERT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ(2u, indexer.pending());

   pandoc.complete(0, "h1:old Old");

   EXPECT_EQ(Entries({"h1:old Old"}), older.entries);
   ASSERT_EQ(2u, pandoc.runs.size());
   EXPECT_EQ("# New {#new}", pandoc.runs[1].markdown);

   pandoc.complete(1, "h1:new New");

   EXPECT_EQ(Entries({"h1:new New"}), newer.entries);
}

TEST(XRefAsyncIndexerTest, RequestMatchingRunInFlightDropsNewerQueuedOne)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed original, edited, reverted;

   // an edit that is undone while the original contents are being indexed
   indexer.enqueue("unsaved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Interactive, original.callback());
   indexer.enqueue("unsaved:01.Rmd", "# Edited {#edited}", XRefAsyncIndexer::Interactive, edited.callback());
   indexer.enqueue("unsaved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Interactive, reverted.callback());

   EXPECT_EQ(1u, indexer.pending());

   pandoc.complete(0, "h1:one One");

   EXPECT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ(1, original.calls);
   EXPECT_EQ(0, edited.calls);
   EXPECT_EQ(0, reverted.calls);
}

// An edit must not wait behind the chapters queued when a book is opened.
TEST(XRefAsyncIndexerTest, InteractiveRequestsRunBeforeBackgroundOnes)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed ignored;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, ignored.callback());
   indexer.enqueue("saved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, ignored.callback());
   indexer.enqueue("saved:03.Rmd", "# Three {#three}", XRefAsyncIndexer::Background, ignored.callback());
   indexer.enqueue("unsaved:07.Rmd", "# Seven {#seven}", XRefAsyncIndexer::Interactive, ignored.callback());
   indexer.enqueue("unsaved:08.Rmd", "# Eight {#eight}", XRefAsyncIndexer::Interactive, ignored.callback());

   // the run in flight finishes; then the edits, in the order they were
   // made; then the rest of the backlog
   std::vector<std::string> expected = {
      "# One {#one}",
      "# Seven {#seven}",
      "# Eight {#eight}",
      "# Two {#two}",
      "# Three {#three}"};
   for (std::size_t i = 0; i < expected.size(); i++)
   {
      ASSERT_EQ(i + 1, pandoc.runs.size());
      EXPECT_EQ(expected[i], pandoc.runs[i].markdown);
      pandoc.complete(i, "");
   }

   EXPECT_EQ(0u, indexer.pending());
}

TEST(XRefAsyncIndexerTest, RequestWithUnchangedContentsDoesNotStartOver)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed running, repeated, queued, repeatedQueued;

   indexer.enqueue("unsaved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, running.callback());
   indexer.enqueue("unsaved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, queued.callback());

   // e.g. autosaves that changed nothing
   indexer.enqueue("unsaved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, repeated.callback());
   indexer.enqueue("unsaved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, repeatedQueued.callback());

   EXPECT_EQ(2u, indexer.pending());

   pandoc.complete(0, "h1:one One");

   EXPECT_EQ(1, running.calls);
   ASSERT_EQ(2u, pandoc.runs.size());

   pandoc.complete(1, "h1:two Two");

   EXPECT_EQ(1, queued.calls);
   EXPECT_EQ(0, repeated.calls);
   EXPECT_EQ(0, repeatedQueued.calls);
   EXPECT_EQ(2u, pandoc.runs.size());
}

TEST(XRefAsyncIndexerTest, CancelDropsQueuedAndRunningRequests)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed running, queued, kept;

   indexer.enqueue("unsaved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, running.callback());
   indexer.enqueue("unsaved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, queued.callback());
   indexer.enqueue("saved:03.Rmd", "# Three {#three}", XRefAsyncIndexer::Background, kept.callback());

   indexer.cancel([](const std::string& key) { return key.rfind("unsaved:", 0) == 0; });

   EXPECT_EQ(1u, indexer.pending());

   pandoc.complete(0, "h1:one One");

   ASSERT_EQ(2u, pandoc.runs.size());
   EXPECT_EQ("# Three {#three}", pandoc.runs[1].markdown);

   pandoc.complete(1, "h1:three Three");

   EXPECT_EQ(0, running.calls);
   EXPECT_EQ(0, queued.calls);
   EXPECT_EQ(1, kept.calls);
}

TEST(XRefAsyncIndexerTest, FailedRunLeavesIndexAloneAndQueueMoving)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed failed, next;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, failed.callback());
   indexer.enqueue("saved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, next.callback());

   // e.g. a pandoc that was terminated for running too long
   pandoc.complete(0, "", 143);

   EXPECT_EQ(0, failed.calls);
   ASSERT_EQ(2u, pandoc.runs.size());

   pandoc.complete(1, "h1:two Two");

   EXPECT_EQ(1, next.calls);
}

TEST(XRefAsyncIndexerTest, PandocThatCannotStartDoesNotStallTheQueue)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed first, failed, next;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, first.callback());
   indexer.enqueue("saved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, failed.callback());
   indexer.enqueue("saved:03.Rmd", "# Three {#three}", XRefAsyncIndexer::Background, next.callback());

   // the run for 02 fails to start; 03 must start without a further enqueue
   pandoc.startsToFail = 1;
   pandoc.complete(0, "h1:one One");

   ASSERT_EQ(2u, pandoc.runs.size());
   EXPECT_EQ("# Three {#three}", pandoc.runs[1].markdown);
   EXPECT_EQ(0, failed.calls);
   EXPECT_EQ(1u, indexer.pending());

   pandoc.complete(1, "h1:three Three");

   EXPECT_EQ(1, next.calls);
   EXPECT_EQ(0u, indexer.pending());
}

TEST(XRefAsyncIndexerTest, StopDropsRequestsAndAcceptsNoMore)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed running, queued, late;

   indexer.enqueue("saved:01.Rmd", "# One {#one}", XRefAsyncIndexer::Background, running.callback());
   indexer.enqueue("saved:02.Rmd", "# Two {#two}", XRefAsyncIndexer::Background, queued.callback());

   indexer.stop();
   indexer.enqueue("unsaved:03.Rmd", "# Three {#three}", XRefAsyncIndexer::Background, late.callback());

   EXPECT_EQ(0u, indexer.pending());

   // reaping the run that was in flight starts nothing
   pandoc.complete(0, "h1:one One");

   EXPECT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ(0, running.calls);
   EXPECT_EQ(0, queued.calls);
   EXPECT_EQ(0, late.calls);
}

TEST(XRefAsyncIndexerTest, EmptyDocumentIsIndexedWithoutPandoc)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed indexed;

   indexer.enqueue("saved:empty.Rmd", "", XRefAsyncIndexer::Background, indexed.callback());

   EXPECT_EQ(0u, pandoc.runs.size());
   EXPECT_EQ(1, indexed.calls);
   EXPECT_TRUE(indexed.entries.empty());
}

TEST(XRefAsyncIndexerTest, ChunkHeaderIsMovedIntoItsChunk)
{
   FakePandoc pandoc;
   XRefAsyncIndexer indexer(pandoc.runner());
   Indexed indexed;

   indexer.enqueue(
      "saved:plot.Rmd",
      "```{r cars, fig.cap='Cars'}\nplot(cars)\n```",
      XRefAsyncIndexer::Background,
      indexed.callback());

   ASSERT_EQ(1u, pandoc.runs.size());
   EXPECT_EQ("```\n{r cars, fig.cap='Cars'}\nplot(cars)\n```", pandoc.runs[0].markdown);
}

// The production runner, against the real pandoc and xref.lua.
TEST(XRefAsyncIndexerTest, IndexesDocumentWithPandoc)
{
   if (!FilePath(module_context::pandocPath()).exists())
      GTEST_SKIP() << "pandoc is not available";

   // shared, so that a completion arriving after a failed test has returned
   // does not write through dangling references
   auto pIndexer = boost::make_shared<XRefAsyncIndexer>(runXRefIndexPandoc);
   auto pIndexed = boost::make_shared<Indexed>();
   XRefAsyncIndexer::Indexed onIndexed = pIndexed->callback();

   pIndexer->enqueue(
      "saved:intro.Rmd",
      "# Introduction {#intro}\n\n```{r cars, fig.cap='Cars'}\nplot(cars)\n```\n",
      XRefAsyncIndexer::Background,
      [pIndexer, pIndexed, onIndexed](const Entries& entries) { onIndexed(entries); });

   // enqueue() returned with pandoc still to run; the session's poll of its
   // child processes delivers the result
   EXPECT_EQ(0, pIndexed->calls);
   for (int i = 0; i < 400 && pIndexed->calls == 0; i++)
   {
      module_context::processSupervisor().poll();
      boost::this_thread::sleep(boost::posix_time::milliseconds(50));
   }

   ASSERT_EQ(1, pIndexed->calls) << "pandoc did not complete within 20s";

   // pandoc ends its lines the platform's way
   Entries entries;
   for (const std::string& entry : pIndexed->entries)
      entries.push_back(boost::algorithm::trim_copy(entry));

   EXPECT_NE(entries.end(), std::find(entries.begin(), entries.end(), "h1:intro Introduction"));
   EXPECT_NE(entries.end(), std::find(entries.begin(), entries.end(), "fig:cars Cars"));
}

} // namespace xrefs
} // namespace bookdown
} // namespace rmarkdown
} // namespace modules
} // namespace session
} // namespace rstudio
