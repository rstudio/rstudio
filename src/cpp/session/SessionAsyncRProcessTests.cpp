/*
 * SessionAsyncRProcessTests.cpp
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

#include <session/SessionAsyncRProcess.hpp>

#include <string>

#include <gtest/gtest.h>

#include <boost/algorithm/string/erase.hpp>
#include <boost/date_time/posix_time/posix_time.hpp>
#include <boost/make_shared.hpp>
#include <boost/thread.hpp>

#include <shared_core/FilePath.hpp>

#include <core/system/Types.hpp>

#include <session/SessionModuleContext.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace async_r {
namespace tests {

namespace {

class CollectingRProcess : public AsyncRProcess
{
public:
   std::string all;
   std::string stdOut;
   std::string stdErr;
   bool completed = false;

protected:
   void onStdout(const std::string& output) override
   {
      all.append(output);
      stdOut.append(output);
   }

   void onStderr(const std::string& output) override
   {
      all.append(output);
      stdErr.append(output);
   }

   void onCompleted(int) override
   {
      completed = true;
   }
};

// R ends its lines with \r\n on Windows
std::string withoutCarriageReturns(std::string text)
{
   boost::algorithm::erase_all(text, "\r");
   return text;
}

} // anonymous namespace

// The R processes behind the Render pane and background jobs pass
// R_PROCESS_ORDERED_OUTPUT; this checks the flag reaches the child process.
TEST(AsyncRProcessTest, OrderedOutputKeepsStreamsInterleaved)
{
   FilePath doneFile = module_context::tempFile("async-r-order-", "done");

   core::system::Options environment;
   environment.push_back(std::make_pair("RS_TEST_DONE_FILE", doneFile.getAbsolutePath()));

   // R buffers stdout on a pipe, hence the flush. One line, since it reaches R
   // as a command-line argument (-e).
   const char* rCommand = R"(for (i in 1:3) { message('err', i); Sys.sleep(0.1); cat('out', i, '\n', sep = ''); flush(stdout()); Sys.sleep(0.1) }; invisible(file.create(Sys.getenv('RS_TEST_DONE_FILE'))))";

   auto pProcess = boost::make_shared<CollectingRProcess>();
   pProcess->start(
      rCommand,
      environment,
      FilePath(),
      R_PROCESS_VANILLA | R_PROCESS_NO_RDATA | R_PROCESS_ORDERED_OUTPUT);

   // Don't poll until R is done writing: a poll() that read the pipes itself
   // would then get all of stdout before any of stderr.
   boost::posix_time::ptime deadline =
      boost::get_system_time() + boost::posix_time::seconds(30);
   while (!doneFile.exists() && boost::get_system_time() < deadline)
      boost::this_thread::sleep(boost::posix_time::milliseconds(10));
   ASSERT_TRUE(doneFile.exists()) << "R did not finish writing within 30s";

   for (int i = 0; i < 600 && !pProcess->completed; i++)
   {
      module_context::processSupervisor().poll();
      boost::this_thread::sleep(boost::posix_time::milliseconds(50));
   }
   ASSERT_TRUE(pProcess->completed) << "R did not exit within 30s";

   EXPECT_EQ("err1\nout1\nerr2\nout2\nerr3\nout3\n", withoutCarriageReturns(pProcess->all));
   EXPECT_EQ("out1\nout2\nout3\n", withoutCarriageReturns(pProcess->stdOut));
   EXPECT_EQ("err1\nerr2\nerr3\n", withoutCarriageReturns(pProcess->stdErr));

   EXPECT_FALSE(doneFile.remove());
}

} // namespace tests
} // namespace async_r
} // namespace session
} // namespace rstudio
