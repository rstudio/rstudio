/*
 * SessionPanmirrorPandoc.cpp
 *
 * Copyright (C) 2022 by RStudio, Inc.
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



#include <shared_core/Error.hpp>

#include <chrono>
#include <csignal>

#include <boost/make_shared.hpp>

#include <core/StringUtils.hpp>

#include <core/system/Process.hpp>

#include <r/ROptions.hpp>

#include <session/SessionModuleContext.hpp>

#ifdef _WIN32
# define kPandocExe "pandoc.exe"
#else
# define kPandocExe "pandoc"
#endif

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace module_context {

namespace {

core::system::ProcessOptions withPandocDefaultOptions(core::system::ProcessOptions options)
{
#ifdef _WIN32
   options.createNewConsole = true;
#else
   options.terminateChildren = true;
#endif
   return options;
}

Error runAsync(const std::string& executablePath,
               const std::vector<std::string>& args,
               const std::string&input,
               core::system::ProcessOptions options,
               const boost::function<void(const core::system::ProcessResult&)>& onCompleted)
{
   return module_context::processSupervisor().runProgram(
      executablePath,
      args,
      input,
      withPandocDefaultOptions(options),
      onCompleted
   );
}

std::vector<std::string> prependStackSize(const std::vector<std::string>& args)
{  
   // hard code stack size because this code can *unexpectedly* run on a background thread
   // std::string size = r::options::getOption<std::string>("pandoc.editor.stack.size", "128m", false);
   std::string size = "128m";
   std::vector<std::string> newArgs = { "+RTS", "-K" + size, "-RTS" };
   std::copy(args.begin(), args.end(), std::back_inserter(newArgs));
   return newArgs;
}


} // anonymous namespace

std::string pandocPath()
{
   // if a bundled copy of pandoc is available, use it
   FilePath pandocPath = session::options().pandocPath();
   FilePath pandocBinary = pandocPath.completePath(kPandocExe);
   if (pandocBinary.exists())
      return string_utils::utf8ToSystem(pandocBinary.getAbsolutePath());
   
   // otherwise, try using whatever pandoc exists on the PATH
   Error error = core::system::findProgramOnPath(kPandocExe, &pandocBinary);
   if (error)
   {
      LOG_ERROR(error);
      return kPandocExe;
   }
   
   return string_utils::utf8ToSystem(pandocBinary.getAbsolutePath());
}

Error runPandoc(const std::string& pandocPath,
                const std::vector<std::string>& args,
                const std::string& input,
                core::system::ProcessOptions options,
                core::system::ProcessResult* pResult)
{

   return core::system::runProgram(
      pandocPath,
      prependStackSize(args),
      input,
      withPandocDefaultOptions(options),
      pResult
   );
}


Error runPandoc(const std::vector<std::string>& args, const std::string& input, core::system::ProcessResult* pResult)
{
   return runPandoc(pandocPath(), args, input, core::system::ProcessOptions(), pResult);
}

Error runPandocAsync(const std::string& pandocPath,
                     const std::vector<std::string>& args,
                     const std::string &input,
                     core::system::ProcessOptions options,
                     const boost::function<void(const core::system::ProcessResult&)>& onCompleted)
{
   return runAsync(pandocPath, prependStackSize(args), input, options, onCompleted);
}


Error runPandocAsync(const std::vector<std::string>& args,
                     const std::string&input,
                     const boost::function<void(const core::system::ProcessResult&)>& onCompleted)
{
   return runPandocAsync(pandocPath(), args, input, core::system::ProcessOptions(), onCompleted);
}

namespace {

// how long pandoc gets to exit once it has been sent SIGTERM
const std::chrono::seconds kTerminationGrace(3);

// a gap between polls longer than this means the session was not attending
// to its child processes
const std::chrono::seconds kUnattendedInterval(1);

// A pandoc run with a time limit, shared by its callbacks
struct TimedRun
{
   std::chrono::steady_clock::time_point lastPoll;
   std::chrono::steady_clock::time_point deadline;
   bool timedOut = false;
   bool completed = false;
   boost::function<void(const core::system::ProcessResult&)> onCompleted;
};

// The run completes when pandoc exits or when we give up on it, whichever
// comes first; a pandoc that exits after we gave up must not complete it
// again.
void completeTimedRun(boost::shared_ptr<TimedRun> pRun,
                      const core::system::ProcessResult& result)
{
   if (pRun->completed)
      return;

   pRun->completed = true;
   pRun->onCompleted(result);
}

} // anonymous namespace

Error runPandocAsync(const std::string& pandocPath,
                     const std::vector<std::string>& args,
                     const std::string& input,
                     core::system::ProcessOptions options,
                     const boost::posix_time::time_duration& timeout,
                     const boost::function<void(const core::system::ProcessResult&)>& onCompleted)
{
   boost::shared_ptr<TimedRun> pRun = boost::make_shared<TimedRun>();
   pRun->lastPoll = std::chrono::steady_clock::now();
   pRun->deadline = pRun->lastPoll + std::chrono::milliseconds(timeout.total_milliseconds());
   pRun->onCompleted = onCompleted;

   core::system::ProcessCallbacks callbacks = core::system::createProcessCallbacks(
      input,
      boost::bind(completeTimedRun, pRun, _1));

   // createProcessCallbacks() installs an error callback that forwards to
   // the one it was given, and we gave it none. Without one, the supervisor
   // logs a failure to read pandoc's output and terminates pandoc, which
   // completes the run.
   callbacks.onError.clear();

   // the supervisor terminates the process whenever onContinue returns false
   long timeoutSeconds = timeout.total_seconds();
   callbacks.onContinue = [pRun, timeoutSeconds](core::system::ProcessOperations& operations) {
      std::chrono::steady_clock::time_point now = std::chrono::steady_clock::now();

      // time the session spent not polling does not count against pandoc,
      // which may have been waiting for us to read its output
      std::chrono::steady_clock::duration unattended = now - pRun->lastPoll;
      pRun->lastPoll = now;
      if (unattended > kUnattendedInterval)
         pRun->deadline += unattended;

      if (now < pRun->deadline)
         return true;

      if (!pRun->timedOut)
      {
         pRun->timedOut = true;
         WLOGF(
            "pandoc (pid {}) is still running after {} seconds; terminating it",
            operations.getPid(),
            timeoutSeconds);
      }

      // a process that is stopped, or stuck in the kernel, does not exit on
      // SIGTERM, and would otherwise never complete the run
      if (!pRun->completed && now >= pRun->deadline + kTerminationGrace)
      {
         ELOGF(
            "pandoc (pid {}) did not exit after being terminated; giving up on it",
            operations.getPid());

#ifndef _WIN32
         // withPandocDefaultOptions() gives pandoc its own process group
         ::kill(-operations.getPid(), SIGKILL);
#endif

         core::system::ProcessResult result;
         result.stdErr = "pandoc did not exit after being terminated";
         completeTimedRun(pRun, result);
      }

      return false;
   };

   return module_context::processSupervisor().runProgram(
      pandocPath,
      prependStackSize(args),
      withPandocDefaultOptions(options),
      callbacks);
}


} // end namespace module_context
} // end namespace session
} // end namespace rstudio
