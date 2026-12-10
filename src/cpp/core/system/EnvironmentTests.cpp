/*
 * EnvironmentTests.cpp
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

#include <gtest/gtest.h>

#include <stdlib.h>

#include <boost/thread.hpp>

#include <shared_core/Error.hpp>

#include <core/system/Environment.hpp>
#include <core/system/Resources.hpp>

#ifdef __linux__
#include <shared_core/system/PosixSystem.hpp>

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <string.h>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/wait.h>
#endif

#define kLatexStyleLineCommentRegex ("^%+\\s*")

namespace rstudio {
namespace core {
namespace system {

TEST(EnvironmentTest, ExpandAllVariableInstances)
{
   // Simple example
   Options env;
   setenv(&env, "VAR1", "foo");
   setenv(&env, "VAR2", "bar");
   setenv(&env, "VAR3", "baz");

   std::string expanded = expandEnvVars(env,
      "Metasyntactic variables include $VAR1, $VAR2, and $VAR3, "
      "but $VAR1 is used most often.");

   ASSERT_EQ(std::string("Metasyntactic variables include foo, bar, and baz, "
               "but foo is used most often."), expanded);
}

TEST(EnvironmentTest, ReplaceOnlyFullyMatchingVars)
{
   Options env;
   setenv(&env, "VAR", "foo");

   std::string expanded = expandEnvVars(env,
       "I think $VAR is a nice name for a $VARIABLE.");

   EXPECT_EQ(std::string("I think foo is a nice name for a $VARIABLE."), expanded);
}

TEST(EnvironmentTest, ExpandVariablesInBraces)
{
   Options env;
   setenv(&env, "VAR", "foo");

   std::string expanded = expandEnvVars(env, "Don't be ${VAR}lish or ${VAR}lhardy.");

   EXPECT_EQ(std::string("Don't be foolish or foolhardy."), expanded);
}

// The cases from here to ExpandLeavesOtherTextAsWritten are mirrored in
// src/node/desktop/test/unit/core/environment.test.ts: the desktop expands the
// same paths, and has to arrive at the same directories.
TEST(EnvironmentTest, ExpandInsertsValuesVerbatim)
{
   // each of these means something to a regex replacement, which is how
   // values were once inserted
   const std::vector<std::string> values = {
      "CORP\\user",
      "/home/pa$1ul",
      "/home/a$$b",
      "/home/a$&b",
      "/home/a$`b",
      "/home/a$'b",
   };

   for (const std::string& value : values)
   {
      Options env;
      setenv(&env, "VAR", value);

      EXPECT_EQ(value + "/cfg", expandEnvVars(env, "$VAR/cfg"));
      EXPECT_EQ(value + "/cfg", expandEnvVars(env, "${VAR}/cfg"));
   }
}

TEST(EnvironmentTest, ExpandDoesNotExpandInsertedValues)
{
   Options env;
   setenv(&env, "HOME", "/home/$USER");
   setenv(&env, "USER", "${HOME}");

   EXPECT_EQ("/home/$USER/cfg", expandEnvVars(env, "$HOME/cfg"));
   EXPECT_EQ("/data/${HOME}", expandEnvVars(env, "/data/${USER}"));
   EXPECT_EQ("/home/$USER:${HOME}", expandEnvVars(env, "$HOME:$USER"));
}

TEST(EnvironmentTest, ExpandHandlesAdjacentAndEmptyValues)
{
   Options env;
   setenv(&env, "VAR", "foo");
   setenv(&env, "EMPTY", "");

   EXPECT_EQ("foofoo", expandEnvVars(env, "$VAR$VAR"));
   EXPECT_EQ("foofoo", expandEnvVars(env, "${VAR}${VAR}"));
   EXPECT_EQ("foo.foo", expandEnvVars(env, "$VAR.${VAR}"));
   EXPECT_EQ("/a//b", expandEnvVars(env, "/a/$EMPTY/b"));
   EXPECT_EQ("/a//b", expandEnvVars(env, "/a/${EMPTY}/b"));
}

TEST(EnvironmentTest, ExpandLeavesOtherTextAsWritten)
{
   Options env;
   setenv(&env, "VAR", "foo");

   const std::vector<std::string> inputs = {
      "",
      "$",
      "a$",
      "$$",
      "${",
      "${}",
      "${VAR",
      "${VAR }",
      "$VAR_",
      "$VAR1",
      "${VARIABLE}",
      "${OTHER}",
      "$5 for $OTHER",
      "$var",
   };

   for (const std::string& input : inputs)
      EXPECT_EQ(input, expandEnvVars(env, input));

   // what follows text that isn't a reference is still expanded
   EXPECT_EQ("$foo", expandEnvVars(env, "$$VAR"));
   EXPECT_EQ("${OTHERfoo}", expandEnvVars(env, "${OTHER${VAR}}"));
}

TEST(EnvironmentTest, EnvironmentScopeRestoresPreviousValue)
{
   setenv("RSTUDIO_ENV_SCOPE_TEST", "original");
   {
      EnvironmentScope scope("RSTUDIO_ENV_SCOPE_TEST", "temporary");
      EXPECT_EQ("temporary", getenv("RSTUDIO_ENV_SCOPE_TEST"));

      // overwrite another variable so the environ array is reshuffled while
      // the scope holds its captured copy of the previous value
      setenv("RSTUDIO_ENV_SCOPE_TEST_OTHER", "other");
   }
   EXPECT_EQ("original", getenv("RSTUDIO_ENV_SCOPE_TEST"));

   unsetenv("RSTUDIO_ENV_SCOPE_TEST");
   unsetenv("RSTUDIO_ENV_SCOPE_TEST_OTHER");
}

TEST(EnvironmentTest, EnvironmentScopeUnsetsAbsentValue)
{
   unsetenv("RSTUDIO_ENV_SCOPE_TEST");
   {
      EnvironmentScope scope("RSTUDIO_ENV_SCOPE_TEST", "temporary");
      EXPECT_EQ("temporary", getenv("RSTUDIO_ENV_SCOPE_TEST"));
   }
   EXPECT_EQ("", getenv("RSTUDIO_ENV_SCOPE_TEST"));
}

TEST(EnvironmentTest, GetenvOverloadDistinguishesUnset)
{
   // the two-argument getenv must observe values written by setenv; on
   // Windows this means reading the process environment block, not the
   // CRT's startup snapshot (which raw ::getenv reads)
   unsetenv("RSTUDIO_ENV_SCOPE_TEST");

   std::string value = "sentinel";
   EXPECT_FALSE(getenv("RSTUDIO_ENV_SCOPE_TEST", &value));
   EXPECT_EQ("sentinel", value);

   setenv("RSTUDIO_ENV_SCOPE_TEST", "value");
   EXPECT_TRUE(getenv("RSTUDIO_ENV_SCOPE_TEST", &value));
   EXPECT_EQ("value", value);

#ifndef _WIN32
   // set-but-empty is distinguishable from unset on POSIX only: on Windows,
   // setting a variable to the empty string deletes it
   setenv("RSTUDIO_ENV_SCOPE_TEST", "");
   value = "sentinel";
   EXPECT_TRUE(getenv("RSTUDIO_ENV_SCOPE_TEST", &value));
   EXPECT_EQ("", value);
#endif

   unsetenv("RSTUDIO_ENV_SCOPE_TEST");
}

TEST(EnvironmentTest, AccessorsAgreeOnNonAsciiNames)
{
   // "\xC3\x84" is UTF-8 for 'A' with umlaut; on Windows the name must be
   // UTF-8 decoded on its way to the wide-character APIs, so an accessor
   // that widens the name byte-by-byte instead would address a different
   // variable than the one setenv wrote
   std::string name = "RSTUDIO_ENV_SCOPE_TEST_\xC3\x84";

   setenv(name, "value");
   EXPECT_EQ("value", getenv(name));

   std::string value;
   EXPECT_TRUE(getenv(name, &value));
   EXPECT_EQ("value", value);

   unsetenv(name);
   EXPECT_FALSE(getenv(name, &value));
}

#ifdef _WIN32

TEST(EnvironmentTest, SetenvIsVisibleToCRuntime)
{
   // core::system::setenv writes the Win32 environment block, but raw
   // ::getenv reads the C runtime's own copy of the environment, which
   // SetEnvironmentVariable does not update; setenv must write through
   // both so that CRT readers (in-process libraries, and R itself when
   // it shares our C runtime) observe the update
   setenv("RSTUDIO_ENV_CRT_TEST", "value");
   const char* value = ::getenv("RSTUDIO_ENV_CRT_TEST");
   ASSERT_NE(nullptr, value);
   EXPECT_EQ(std::string("value"), value);

   // unsetenv must scrub the CRT copy as well: read-then-scrub secret
   // handling relies on the value being gone from every store
   unsetenv("RSTUDIO_ENV_CRT_TEST");
   EXPECT_EQ(nullptr, ::getenv("RSTUDIO_ENV_CRT_TEST"));
}

#endif

TEST(EnvironmentTest, ConcurrentAccessorsAreSerialized)
{
   // getenv walking environ while setenv reallocates it is the crash class
   // behind #10756; with the environment lock this is well-defined. a
   // regression (e.g. recursive locking) shows up here as a deadlock, which
   // the test harness watchdog reports with a stack trace.
   boost::thread reader([]()
   {
      for (int i = 0; i < 5000; i++)
      {
         getenv("RSTUDIO_ENV_HAMMER_" + std::to_string(i % 50));
         Options env;
         if (i % 500 == 0)
            environment(&env);
      }
   });

   for (int i = 0; i < 5000; i++)
      setenv("RSTUDIO_ENV_HAMMER_" + std::to_string(i % 50), std::to_string(i));

   reader.join();

   for (int i = 0; i < 50; i++)
      unsetenv("RSTUDIO_ENV_HAMMER_" + std::to_string(i));
}

#ifdef _WIN32
const std::string kSep = ";";
#else
const std::string kSep = ":";
#endif

TEST(EnvironmentTest, AddToPathSkipsAppendingEntryAlreadyPresent)
{
   // a restored terminal re-appends the git bin dir to its saved PATH, which
   // must not gain another copy on each session restart (#18777)
   std::string path = "/a" + kSep + "/git" + kSep + "/b";
   addToPath(&path, "/git");
   EXPECT_EQ("/a" + kSep + "/git" + kSep + "/b", path);

   // entries match whole, not as substrings
   addToPath(&path, "/gi");
   EXPECT_EQ("/a" + kSep + "/git" + kSep + "/b" + kSep + "/gi", path);

   Options env;
   setenv(&env, "PATH", "/a" + kSep + "/git");
   addToPath(&env, "/git");
   EXPECT_EQ("/a" + kSep + "/git", getenv(env, "PATH"));
}

TEST(EnvironmentTest, AddToPathPrependsUnlessAlreadyFirst)
{
   std::string path = "/a" + kSep + "/b";
   addToPath(&path, "/a", true);
   EXPECT_EQ("/a" + kSep + "/b", path);

   // an entry further down is still prepended, so it takes precedence
   addToPath(&path, "/b", true);
   EXPECT_EQ("/b" + kSep + "/a" + kSep + "/b", path);
}

TEST(EnvironmentTest, AddToPathAlwaysAppendsEmptyEntry)
{
   // TeX needs a trailing separator even when the value already has an empty
   // entry, since the default search path is expanded at each one's position
   std::string path = "/a" + kSep + kSep + "/b";
   addToPath(&path, "");
   EXPECT_EQ("/a" + kSep + kSep + "/b" + kSep, path);
}

TEST(ResourcesTest, NonzeroResourceMetrics)
{
   // Used memory should be nonzero
   long kb = 0;
   MemoryProvider provider = MemoryProviderUnknown;
   Error error = getTotalMemoryUsed(&kb, &provider);
   EXPECT_FALSE(error);
   EXPECT_GT(kb, 0);
   ASSERT_NE(provider, MemoryProviderUnknown);

   // Process used memory should be nonzero
   kb = 0;
   provider = MemoryProviderUnknown;
   error = getProcessMemoryUsed(&kb, &provider);
   EXPECT_FALSE(error);
   EXPECT_GT(kb, 0);
   ASSERT_NE(provider, MemoryProviderUnknown);

   // Total memory should be nonzero
   kb = 0;
   provider = MemoryProviderUnknown;
   error = getTotalMemory(&kb, &provider);
   EXPECT_FALSE(error);
   EXPECT_GT(kb, 0);
   ASSERT_NE(provider, MemoryProviderUnknown);
}

TEST(ResourcesTest, CongruentMemoryMetrics)
{
   long used, process, total;
   MemoryProvider provider;
   getTotalMemoryUsed(&used, &provider);
   getTotalMemory(&total, &provider);
   getProcessMemoryUsed(&process, &provider);

   // It'd be weird if there was more used memory than we had memory in the
   // first place
   EXPECT_GT(total, used);

   // It'd also be weird if the process used more memory than the total
   // amount of used memory -- well, except in the presence of cgroups. See
   // https://github.com/rstudio/rstudio/issues/9353
   if (provider != MemoryProviderLinuxCgroups)
   {
      EXPECT_GT(used, process);
   }
}

#ifdef __linux__

TEST(ResourcesTest, CgroupV2MemoryExcludesPageCache)
{
   // Figures from a cgroup v2 session that had grepped a large NFS tree
   long currentKb = 70922240 / 1024;
   std::string memoryStat =
         "anon 8019968\n"
         "file 61698048\n"
         "kernel 1036288\n"
         "shmem 12288\n"
         "file_mapped 40960\n"
         "inactive_anon 2547712\n"
         "active_anon 5484544\n"
         "inactive_file 52629504\n"
         "active_file 9056256\n"
         "unevictable 0\n";

   long usedKb = 0;
   Error error = computeCgroupMemoryUsedKb(currentKb, memoryStat, true, &usedKb);
   ASSERT_FALSE(error);
   EXPECT_EQ(currentKb - (52629504 + 9056256) / 1024, usedKb);

   // Anon memory is never reclaimable page cache, so it must remain counted
   EXPECT_GE(usedKb, 8019968 / 1024);
   EXPECT_LT(usedKb, currentKb);
}

TEST(ResourcesTest, CgroupV1MemoryUsesHierarchicalTotals)
{
   long currentKb = 100 * 1024;
   std::string memoryStat =
         "cache 1048576\n"
         "active_file 1048576\n"
         "inactive_file 0\n"
         "total_cache 62914560\n"
         "total_active_file 20971520\n"
         "total_inactive_file 41943040\n";

   long usedKb = 0;
   Error error = computeCgroupMemoryUsedKb(currentKb, memoryStat, false, &usedKb);
   ASSERT_FALSE(error);
   EXPECT_EQ(40 * 1024, usedKb);
}

TEST(ResourcesTest, CgroupMemoryClampsAndRejectsIncompleteStats)
{
   // memory.stat read after memory.current may report more cache than usage
   long usedKb = -1;
   Error error = computeCgroupMemoryUsedKb(1024, "active_file 1048576\ninactive_file 1048576\n", true, &usedKb);
   ASSERT_FALSE(error);
   EXPECT_EQ(0, usedKb);

   error = computeCgroupMemoryUsedKb(1024, "anon 1048576\ninactive_file 1048576\n", true, &usedKb);
   EXPECT_TRUE(error);
}

TEST(ResourcesTest, ProcFileReadFailsOnceProcessIsReaped)
{
   // A process can exit between the open and the read of its status file.
   // The read then fails without ever reaching end-of-file, which used to
   // leave the session spinning on the read (#18991).
   pid_t child = ::fork();
   ASSERT_NE(-1, child);
   if (child == 0)
   {
      ::pause();
      ::_exit(0);
   }

   std::string path = "/proc/" + std::to_string(child) + "/status";
   int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);

   int status = 0;
   ::kill(child, SIGKILL);
   pid_t reaped = posix::posixCall<pid_t>([&]() { return ::waitpid(child, &status, 0); });

   // See what the procfs makes of the read before the reader is asked to.
   // Linux fails it with ESRCH, but an emulated procfs (gVisor) needn't.
   char probe = 0;
   ssize_t probed = ::read(fd, &probe, sizeof(probe));
   int probeErrno = (probed == -1) ? errno : 0;

   // Close the descriptor before an assertion can end the test
   std::string contents;
   Error error = readProcFileDescriptor(fd, &contents);
   if (fd != -1)
      ::close(fd);

   ASSERT_NE(-1, fd);
   ASSERT_EQ(child, reaped);
   if (probed != -1)
      GTEST_SKIP() << "This procfs still serves the status of a process that has been reaped";

   ASSERT_TRUE(error);
   EXPECT_EQ(probeErrno, error.getCode());
   EXPECT_TRUE(contents.empty());

   // Nor can the file be opened, now that the process is gone
   error = readProcFile(path, &contents);
   ASSERT_TRUE(error);
   EXPECT_EQ(ENOENT, error.getCode());
}

TEST(ResourcesTest, ProcFileReadReturnsProcessStatus)
{
   std::string contents;
   Error error = readProcFile("/proc/self/status", &contents);
   ASSERT_FALSE(error);

   ProcessStatus status;
   error = parseProcessStatus(contents, &status);
   ASSERT_FALSE(error);
   EXPECT_EQ(::getppid(), status.parentPid);
   EXPECT_GT(status.sizeKb, 0);
}

TEST(ResourcesTest, ProcFileReadIsBounded)
{
   // /dev/zero never reaches end-of-file
   std::string contents;
   Error error = readProcFile("/dev/zero", &contents);
   ASSERT_TRUE(error);
   EXPECT_EQ(EFBIG, error.getCode());
}

TEST(ResourcesTest, ZombieProcessHasNoSize)
{
   pid_t child = ::fork();
   ASSERT_NE(-1, child);
   if (child == 0)
      ::_exit(0);

   // Wait for the child to exit, but leave it unreaped
   siginfo_t info;
   int waited = posix::posixCall<int>([&]() { return ::waitid(P_PID, child, &info, WEXITED | WNOWAIT); });

   std::string contents;
   Error error = readProcFile("/proc/" + std::to_string(child) + "/status", &contents);

   // Reap the child before an assertion can end the test
   int status = 0;
   posix::posixCall<pid_t>([&]() { return ::waitpid(child, &status, 0); });

   ASSERT_EQ(0, waited);
   ASSERT_FALSE(error);

   // Linux gives a zombie's status without the memory lines, but an emulated
   // procfs (gVisor) needn't
   if (contents.find("VmRSS:") != std::string::npos)
      GTEST_SKIP() << "This procfs reports the memory of a zombie";

   ProcessStatus zombie;
   error = parseProcessStatus(contents, &zombie);
   ASSERT_FALSE(error);
   EXPECT_EQ(::getpid(), zombie.parentPid);
   EXPECT_EQ(0, zombie.sizeKb);
}

TEST(ResourcesTest, ProcFileKeysAreParsed)
{
   // The last line has no trailing newline
   std::string contents =
      "MemTotal:        8124360 kB\n"
      "MemFree:          215432 kB\n"
      "MemAvailable:    4210988 kB\n"
      "SwapTotal:       2097148 kB\n"
      "SwapFree:        1048576 kB";

   // The values needn't be sized to match the keys
   std::vector<long> values;
   Error error = parseProcFileKeys(contents, {"SwapFree", "MemTotal", "MemAvailable"}, &values);
   ASSERT_FALSE(error);
   ASSERT_EQ(3u, values.size());
   EXPECT_EQ(1048576, values[0]);
   EXPECT_EQ(8124360, values[1]);
   EXPECT_EQ(4210988, values[2]);

   // A key must match the whole name, not a prefix of it
   values = {0};
   error = parseProcFileKeys(contents, {"Mem"}, &values);
   EXPECT_TRUE(error);

   values = {0, 0};
   error = parseProcFileKeys(contents, {"MemTotal", "Missing"}, &values);
   EXPECT_TRUE(error);

   values = {0};
   error = parseProcFileKeys("MemTotal: lots\n", {"MemTotal"}, &values);
   EXPECT_TRUE(error);

   // A value is never taken from the next line
   error = parseProcFileKeys("MemTotal:\n8124360 kB\n", {"MemTotal"}, &values);
   EXPECT_TRUE(error);

   error = parseProcFileKeys("MemTotal: 99999999999999999999999 kB\n", {"MemTotal"}, &values);
   EXPECT_TRUE(error);

   error = parseProcFileKeys("", {"MemTotal"}, &values);
   EXPECT_TRUE(error);

   // The values are left alone by a failure
   ASSERT_EQ(1u, values.size());
   EXPECT_EQ(0, values[0]);

   // A repeated line can't stand in for a key that is yet to be found
   error = parseProcFileKeys("MemTotal: 1 kB\nMemTotal: 2 kB\nMemFree: 3 kB\n", {"MemTotal", "MemFree"}, &values);
   ASSERT_FALSE(error);
   ASSERT_EQ(2u, values.size());
   EXPECT_EQ(1, values[0]);
   EXPECT_EQ(3, values[1]);

   error = parseProcFileKeys("MemTotal: 1 kB\nMemTotal: 2 kB\n", {"MemTotal", "MemFree"}, &values);
   EXPECT_TRUE(error);
}

TEST(ResourcesTest, ProcessStatusIsParsed)
{
   std::string contents =
      "Name:\tR\n"
      "State:\tS (sleeping)\n"
      "Pid:\t4367\n"
      "PPid:\t4301\n"
      "VmPeak:\t  120000 kB\n"
      "VmRSS:\t   52340 kB\n"
      "VmSwap:\t     128 kB\n";

   ProcessStatus status;
   Error error = parseProcessStatus(contents, &status);
   ASSERT_FALSE(error);
   EXPECT_EQ(4301, status.parentPid);
   EXPECT_EQ(52340 + 128, status.sizeKb);

   // Without a parent the process can't be placed in the process tree
   error = parseProcessStatus("Name:\tR\nVmRSS:\t   52340 kB\nVmSwap:\t     128 kB\n", &status);
   EXPECT_TRUE(error);
   EXPECT_EQ(-1, status.parentPid);

   // A memory line that is missing counts as 0
   error = parseProcessStatus("PPid:\t4301\nVmRSS:\t   52340 kB\n", &status);
   ASSERT_FALSE(error);
   EXPECT_EQ(52340, status.sizeKb);

   // A repeated memory line doesn't keep the other one from being read
   error = parseProcessStatus("PPid:\t4301\nVmRSS:\t10 kB\nVmRSS:\t20 kB\nVmSwap:\t5 kB\n", &status);
   ASSERT_FALSE(error);
   EXPECT_EQ(10 + 5, status.sizeKb);

   // One that can't be read is an error, rather than a size of 0. The parent
   // is still given, wherever its line is, so that the process keeps its
   // place in the process tree.
   error = parseProcessStatus("PPid:\t4301\nVmRSS:\t   lots kB\nVmSwap:\t     128 kB\n", &status);
   EXPECT_TRUE(error);
   EXPECT_EQ(4301, status.parentPid);
   EXPECT_EQ(0, status.sizeKb);

   error = parseProcessStatus("VmRSS:\t   lots kB\nVmSwap:\t     128 kB\nPPid:\t4302\n", &status);
   EXPECT_TRUE(error);
   EXPECT_EQ(4302, status.parentPid);
   EXPECT_EQ(0, status.sizeKb);
}

TEST(ResourcesTest, MemoryCgroupIsParsed)
{
   uid_t uid = 1000;
   std::string userCgroup = "/user.slice/user-1000.slice/user@1000.service";

   // cgroups v1 has a hierarchy for each set of controllers
   std::string contents =
      "11:cpu,cpuacct:/\n"
      "9:memory:" + userCgroup + "\n"
      "1:name=systemd:/user.slice/user-1000.slice/session-3.scope\n";
   EXPECT_EQ(userCgroup, parseMemoryCgroup(contents, uid));

   // cgroups v2 has the one hierarchy
   EXPECT_EQ(userCgroup, parseMemoryCgroup("0::" + userCgroup + "\n", uid));

   // The path can contain colons of its own
   std::string scopeCgroup = "/user.slice/user-1000.slice/app-foo:bar.scope";
   EXPECT_EQ(scopeCgroup, parseMemoryCgroup("0::" + scopeCgroup + "\n", uid));
   EXPECT_EQ(scopeCgroup, parseMemoryCgroup("9:memory:" + scopeCgroup + "\n", uid));

   // A cgroup shared with other users isn't used
   EXPECT_EQ("", parseMemoryCgroup("0::/system.slice/rstudio-server.service\n", uid));
   EXPECT_EQ("", parseMemoryCgroup("0::/user.slice/user-1001.slice/session-3.scope\n", uid));

   EXPECT_EQ("", parseMemoryCgroup("11:cpu,cpuacct:/\n", uid));
   EXPECT_EQ("", parseMemoryCgroup("", uid));
}

TEST(ResourcesTest, ChildProcessSizeIsCounted)
{
   long usedKb = 0;
   MemoryProvider provider = MemoryProviderUnknown;
   Error error = getProcessMemoryUsed(&usedKb, &provider);
   ASSERT_FALSE(error);
   if (provider != MemoryProviderLinuxProcFs)
      GTEST_SKIP() << "Process memory usage is not computed from procfs";

   // The child stops once it has touched its 64MB, which it holds on to
   // until it is killed
   const std::size_t kChildBytes = 64 * 1024 * 1024;
   const long kChildKb = 64 * 1024;

   pid_t child = ::fork();
   ASSERT_NE(-1, child);
   if (child == 0)
   {
      void* pMemory = ::mmap(nullptr, kChildBytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
      if (pMemory == MAP_FAILED)
         ::_exit(1);

      ::memset(pMemory, 1, kChildBytes);
      ::kill(::getpid(), SIGSTOP);
      ::pause();
      ::_exit(0);
   }

   int status = 0;
   pid_t waited = posix::posixCall<pid_t>([&]() { return ::waitpid(child, &status, WUNTRACED); });
   bool isStopped = (waited == child) && WIFSTOPPED(status);
   bool isReaped = (waited == child) && !WIFSTOPPED(status);

   // Measure with the child, and then without it. The test's own size is
   // then much the same in both figures, whatever the child's allocation
   // did to it.
   long withChildKb = 0;
   Error withChildError = getProcessMemoryUsed(&withChildKb, &provider);

   if (!isReaped)
   {
      ::kill(child, SIGKILL);
      posix::posixCall<pid_t>([&]() { return ::waitpid(child, &status, 0); });
   }

   long withoutChildKb = 0;
   Error withoutChildError = getProcessMemoryUsed(&withoutChildKb, &provider);

   ASSERT_TRUE(isStopped);
   ASSERT_FALSE(withChildError);
   ASSERT_FALSE(withoutChildError);

   // Half of the child's allocation is well clear of any change in the
   // test's own size between the two figures
   EXPECT_GE(withChildKb - withoutChildKb, kChildKb / 2);
}

#endif

#ifndef _WIN32

TEST(EnvironmentTest, IsValidEnvironmentVariableName)
{
   // Accepted
   EXPECT_TRUE(isValidEnvironmentVariableName("FOO"));
   EXPECT_TRUE(isValidEnvironmentVariableName("_FOO"));
   EXPECT_TRUE(isValidEnvironmentVariableName("f"));
   EXPECT_TRUE(isValidEnvironmentVariableName("_"));
   EXPECT_TRUE(isValidEnvironmentVariableName("PWB_GLOBAL_OVER_GROUP"));
   EXPECT_TRUE(isValidEnvironmentVariableName("FOO_BAR_BAZ"));
   EXPECT_TRUE(isValidEnvironmentVariableName("A1_b2"));

   // Rejected: outside the portable shell-safe grammar, even though some of
   // these are real, legal POSIX environment variable names (e.g. a
   // Bash-exported function surfaces as BASH_FUNC_foo%%)
   EXPECT_FALSE(isValidEnvironmentVariableName(""));
   EXPECT_FALSE(isValidEnvironmentVariableName("1FOO"));       // leading digit
   EXPECT_FALSE(isValidEnvironmentVariableName("FOO-BAR"));    // dash
   EXPECT_FALSE(isValidEnvironmentVariableName("FOO BAR"));    // space
   EXPECT_FALSE(isValidEnvironmentVariableName("FOO.BAR"));    // dot
   EXPECT_FALSE(isValidEnvironmentVariableName("FOO="));       // stray '='
   EXPECT_FALSE(isValidEnvironmentVariableName("FÖO"));        // non-ASCII
}

#else

TEST(EnvironmentTest, IsValidEnvironmentVariableName)
{
   // Accepted: Windows imposes no character restrictions beyond the ones
   // SetEnvironmentVariable itself enforces, so names the POSIX grammar
   // would reject are still valid here
   EXPECT_TRUE(isValidEnvironmentVariableName("FOO"));
   EXPECT_TRUE(isValidEnvironmentVariableName("1FOO"));
   EXPECT_TRUE(isValidEnvironmentVariableName("ProgramFiles(x86)"));
   EXPECT_TRUE(isValidEnvironmentVariableName("FOO BAR"));

   // Rejected: the only two things SetEnvironmentVariable forbids
   EXPECT_FALSE(isValidEnvironmentVariableName(""));
   EXPECT_FALSE(isValidEnvironmentVariableName("FOO="));
}

#endif

} // namespace system
} // namespace core
} // namespace rstudio
