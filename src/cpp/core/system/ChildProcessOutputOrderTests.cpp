/*
 * ChildProcessOutputOrderTests.cpp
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

// Tests for ProcessOptions::preserveOutputOrder.

#include <string>
#include <vector>

#include <boost/thread.hpp>

#include <shared_core/FilePath.hpp>

#include <core/FileSerializer.hpp>
#include <core/system/Process.hpp>

#include <gtest/gtest.h>

namespace rstudio {
namespace core {
namespace system {
namespace tests {

namespace {

#ifdef _WIN32
const std::string kEol = "\r\n";
#else
const std::string kEol = "\n";
#endif

struct CollectedOutput
{
   std::string all;
   std::string stdOut;
   std::string stdErr;
   bool exited = false;
};

ProcessCallbacks collectOutput(CollectedOutput* pOutput)
{
   ProcessCallbacks callbacks;
   callbacks.onStdout = [pOutput](ProcessOperations&, const std::string& data)
   {
      pOutput->all.append(data);
      pOutput->stdOut.append(data);
   };
   callbacks.onStderr = [pOutput](ProcessOperations&, const std::string& data)
   {
      pOutput->all.append(data);
      pOutput->stdErr.append(data);
   };
   callbacks.onExit = [pOutput](int)
   {
      pOutput->exited = true;
   };
   return callbacks;
}

#ifdef _WIN32
Error writeScript(const std::string& extension,
                  const std::string& script,
                  FilePath* pScriptFile)
{
   Error error = FilePath::tempFilePath(extension, *pScriptFile);
   if (error)
      return error;

   return writeStringToFile(*pScriptFile, script);
}
#endif

} // anonymous namespace

TEST(ChildProcessOutputOrderTest, KeepsStreamsInterleaved)
{
   FilePath doneFile;
   ASSERT_FALSE(FilePath::tempFilePath(doneFile));

   ProcessSupervisor supervisor;

   ProcessOptions options;
   options.preserveOutputOrder = true;

   CollectedOutput output;

#ifdef _WIN32
   FilePath scriptFile;
   ASSERT_FALSE(writeScript(".ps1", R"(
param($done)
foreach ($i in 1..3) {
   [Console]::Error.WriteLine("err$i"); Start-Sleep -Milliseconds 100
   [Console]::Out.WriteLine("out$i"); Start-Sleep -Milliseconds 100
}
New-Item -ItemType File -Path $done | Out-Null
)", &scriptFile));

   Error error = supervisor.runProgram(
      "powershell.exe",
      { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", scriptFile.getAbsolutePath(), doneFile.getAbsolutePath() },
      options,
      collectOutput(&output));
#else
   Error error = supervisor.runProgram(
      "/bin/sh",
      { "-c", R"(
for i in 1 2 3; do
   echo "err$i" >&2; sleep 0.1
   echo "out$i"; sleep 0.1
done
touch "$1"
)", "sh", doneFile.getAbsolutePath() },
      options,
      collectOutput(&output));
#endif
   ASSERT_FALSE(error);

   // Don't poll until the child is done: a poll() that read the pipes itself
   // would then get all of stdout before any of stderr.
   boost::posix_time::ptime deadline =
      boost::get_system_time() + boost::posix_time::seconds(30);
   while (!doneFile.exists() && boost::get_system_time() < deadline)
      boost::this_thread::sleep(boost::posix_time::milliseconds(10));
   ASSERT_TRUE(doneFile.exists());

   EXPECT_TRUE(supervisor.wait(boost::posix_time::milliseconds(10),
                               boost::posix_time::seconds(30)));

   std::string expected;
   for (const char* index : { "1", "2", "3" })
      expected += "err" + std::string(index) + kEol + "out" + index + kEol;
   EXPECT_EQ(expected, output.all);
   EXPECT_EQ("out1" + kEol + "out2" + kEol + "out3" + kEol, output.stdOut);
   EXPECT_EQ("err1" + kEol + "err2" + kEol + "err3" + kEol, output.stdErr);

   EXPECT_FALSE(doneFile.remove());
#ifdef _WIN32
   EXPECT_FALSE(scriptFile.remove());
#endif
}

TEST(ChildProcessOutputOrderTest, ExitsWhileGrandchildHoldsPipes)
{
   ProcessSupervisor supervisor;

   ProcessOptions options;
   options.preserveOutputOrder = true;

   CollectedOutput output;

   // The background process inherits stdout and stderr, so neither pipe
   // reaches EOF until it ends, well after the child exits.
#ifdef _WIN32
   FilePath scriptFile;
   ASSERT_FALSE(writeScript(".cmd", R"(@echo off
start /b powershell.exe -NoProfile -NonInteractive -Command Start-Sleep 5
echo out
1>&2 echo err
)", &scriptFile));

   Error error = supervisor.runProgram(
      "cmd.exe",
      { "/c", scriptFile.getAbsolutePath() },
      options,
      collectOutput(&output));
#else
   Error error = supervisor.runProgram(
      "/bin/sh",
      { "-c", "sleep 5 & echo out; echo err >&2" },
      options,
      collectOutput(&output));
#endif
   ASSERT_FALSE(error);

   EXPECT_TRUE(supervisor.wait(boost::posix_time::milliseconds(10),
                               boost::posix_time::seconds(3)));
   EXPECT_TRUE(output.exited);
   EXPECT_EQ("out" + kEol, output.stdOut);
   EXPECT_EQ("err" + kEol, output.stdErr);

#ifdef _WIN32
   EXPECT_FALSE(scriptFile.remove());
#endif
}

} // namespace tests
} // namespace system
} // namespace core
} // namespace rstudio
