/*
 * Win32SystemTests.cpp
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

#ifdef _WIN32

#include <algorithm>
#include <limits>
#include <sstream>
#include <vector>

#include <core/FileUtils.hpp>
#include <core/system/Environment.hpp>
#include <core/system/Process.hpp>
#include <core/system/RegistryKey.hpp>
#include <core/system/System.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/system/Win32StringUtils.hpp>
#include <boost/algorithm/string/predicate.hpp>
#include <boost/scope_exit.hpp>

#include "Win32SystemDetail.hpp"

#include <gtest/gtest.h>

namespace rstudio {
namespace core {
namespace system {
namespace tests {

// Test fixture for process creation and cleanup.
//
// The process runs inside a job object that kills everything in it when the
// job handle closes, so a test tears down its whole process tree. Terminating
// only the process we created is not enough: the tests that run cmd.exe leave
// its ping.exe grandchild alive, and an orphan goes on reporting the pid of
// its terminated parent as th32ParentProcessID. Windows recycles pids, so a
// later test that creates a process and asks getSubprocesses() for its
// children can be handed one of those orphans.
class Win32ProcessTest : public ::testing::Test
{
protected:
   STARTUPINFOW si;
   PROCESS_INFORMATION pi;
   HANDLE hJob;

   void SetUp() override
   {
      ZeroMemory(&si, sizeof(si));
      si.cb = sizeof(si);
      ZeroMemory(&pi, sizeof(pi));
      hJob = nullptr;
   }

   // Runs command, leaving the process running on success. Started suspended
   // so that nothing can be spawned before the job is in place.
   bool StartProcess(const std::string& command)
   {
      return StartProcess(std::wstring(command.begin(), command.end()));
   }

   bool StartProcess(const std::wstring& command)
   {
      std::vector<wchar_t> cmdBuf(command.begin(), command.end());
      cmdBuf.push_back(L'\0');

      hJob = ::CreateJobObject(nullptr, nullptr);
      if (hJob == nullptr)
         return false;

      JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
      ZeroMemory(&limits, sizeof(limits));
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      if (!::SetInformationJobObject(hJob,
                                     JobObjectExtendedLimitInformation,
                                     &limits,
                                     sizeof(limits)))
      {
         return false;
      }

      if (!::CreateProcessW(
             nullptr,          // No module name (use command line)
             &(cmdBuf[0]),     // Command
             nullptr,          // Process handle not inheritable
             nullptr,          // Thread handle not inheritable
             FALSE,            // Set handle inheritance to FALSE
             CREATE_SUSPENDED, // Resumed once it is in the job
             nullptr,          // Use parent's environment block
             nullptr,          // Use parent's starting directory
             &si,              // Pointer to STARTUPINFO structure
             &pi))             // Pointer to PROCESS_INFORMATION structure
      {
         return false;
      }

      if (!::AssignProcessToJobObject(hJob, pi.hProcess))
         return false;

      return ::ResumeThread(pi.hThread) != static_cast<DWORD>(-1);
   }

   void CleanupProcess()
   {
      // takes the process and everything it spawned with it
      if (hJob != nullptr)
      {
         ::CloseHandle(hJob);
         hJob = nullptr;
      }

      if (pi.hProcess)
      {
         // the process is outside the job, and so still running, if it was
         // created but never assigned; without this the wait below hangs
         ::TerminateProcess(pi.hProcess, 1);
         ::WaitForSingleObject(pi.hProcess, INFINITE);
         ::CloseHandle(pi.hProcess);
         ::CloseHandle(pi.hThread);
         ZeroMemory(&pi, sizeof(pi));
      }
   }

   ~Win32ProcessTest()
   {
      CleanupProcess();
   }
};

// "Actual: false" says nothing about which process was mistaken for a child,
// and these failures are rare enough that a rerun will not show you.
static std::string Describe(const std::vector<SubprocInfo>& subprocs)
{
   std::ostringstream os;
   for (const SubprocInfo& info : subprocs)
      os << " " << info.exe << "(" << info.pid << ")";
   return os.str();
}

static bool ContainsProcess(const std::vector<SubprocInfo>& subprocs, PidType pid)
{
   return std::any_of(subprocs.begin(), subprocs.end(),
                     [pid](const SubprocInfo& info) { return info.pid == pid; });
}

TEST(Win32SystemTest, TestWin7OrLater)
{
   ASSERT_TRUE(isWin7OrLater());
}

TEST(Win32SystemTest, ExpandEmptyEnvironmentVariable)
{
   std::string orig;
   std::string result;
   Error err = expandEnvironmentVariables(orig, &result);
   ASSERT_FALSE(err);
   ASSERT_TRUE(result.empty());
}

TEST(Win32SystemTest, ExpandBogusEnvVariable)
{
   std::string orig = "%oncetherewasafakevariable374732%";
   std::string result;
   Error err = expandEnvironmentVariables(orig, &result);
   ASSERT_FALSE(err);
   ASSERT_EQ(orig, result);
}

TEST(Win32SystemTest, ExpandRealEnvironmentVariable)
{
   std::string first = "RoadOftenTravelled=";
   std::string orig = first + "%path%";
   std::string result;
   Error err = expandEnvironmentVariables(orig, &result);
   ASSERT_FALSE(err);
   ASSERT_TRUE(boost::algorithm::starts_with(result, first));
   // assume non-empty path, seems safe
   ASSERT_TRUE(result.length() > first.length());
}

TEST(Win32SystemTest, ExpandEnvironmentVariablesIsUtf8)
{
   // the accented letters are in code page 1252; the last two characters of
   // the name and of the value are in no single-byte code page
   const wchar_t* wideName = L"RSTUDIO_TESTS_ÉTÉ_日本";
   ASSERT_TRUE(::SetEnvironmentVariableW(wideName, L"Café-日本"));

   BOOST_SCOPE_EXIT(wideName)
   {
      ::SetEnvironmentVariableW(wideName, nullptr);
   }
   BOOST_SCOPE_EXIT_END

   std::string orig = "Z\xC3\xBCrich\\%RSTUDIO_TESTS_\xC3\x89T\xC3\x89_\xE6\x97\xA5\xE6\x9C\xAC%\\bin";
   std::string result;
   Error err = expandEnvironmentVariables(orig, &result);
   ASSERT_FALSE(err) << err.asString();
   EXPECT_EQ("Z\xC3\xBCrich\\Caf\xC3\xA9-\xE6\x97\xA5\xE6\x9C\xAC\\bin", result);
}

TEST(Win32SystemTest, ComSpec)
{
   FilePath command = expandComSpec();
   ASSERT_FALSE(command.isEmpty());
   ASSERT_TRUE(command.exists());
}

TEST(Win32SystemTest, ExecutablePathIsResolved)
{
   // a smoke test only: the test binary's own path is far short of MAX_PATH, so
   // the grow-and-retry loop never iterates here
   FilePath exePath;
   Error err = executablePath(nullptr, &exePath);
   ASSERT_FALSE(err);
   ASSERT_FALSE(exePath.isEmpty());
   ASSERT_TRUE(exePath.isRegularFile());
}

TEST(Win32SystemTest, FindProgramOnPath)
{
   FilePath cmdPath;
   Error err = findProgramOnPath("cmd.exe", &cmdPath);
   ASSERT_FALSE(err);
   ASSERT_TRUE(cmdPath.isRegularFile());
   ASSERT_TRUE(boost::algorithm::iequals(cmdPath.getFilename(), "cmd.exe"));
}

TEST(Win32SystemTest, FindProgramOnPathProbesExtensions)
{
   // no extension supplied, so .exe should be probed
   FilePath cmdPath;
   Error err = findProgramOnPath("cmd", &cmdPath);
   ASSERT_FALSE(err);
   ASSERT_TRUE(boost::algorithm::iequals(cmdPath.getFilename(), "cmd.exe"));
}

TEST(Win32SystemTest, FindProgramOnPathMissing)
{
   FilePath programPath;
   ASSERT_TRUE(findProgramOnPath("oncetherewasafakeprogram374732.exe", &programPath));
   ASSERT_TRUE(findProgramOnPath("", &programPath));
}

TEST(Win32SystemTest, FindProgramOnPathQualified)
{
   FilePath cmdPath;
   ASSERT_FALSE(findProgramOnPath("cmd.exe", &cmdPath));

   // an already-qualified program isn't a PATH search, but should still resolve
   FilePath qualified;
   ASSERT_FALSE(findProgramOnPath(cmdPath.getAbsolutePath(), &qualified));
   ASSERT_TRUE(qualified == cmdPath);

   ASSERT_TRUE(findProgramOnPath(cmdPath.getAbsolutePath() + "-nope", &qualified));

   // a drive-relative name is rooted as far as FilePath is concerned; it must not
   // be joined onto each PATH entry
   ASSERT_TRUE(findProgramOnPath("C:oncetherewasafakeprogram374732.exe", &qualified));
}

TEST(Win32SystemTest, FindProgramOnPathQualifiedProbesExtensions)
{
   FilePath cmdPath;
   ASSERT_FALSE(findProgramOnPath("cmd.exe", &cmdPath));

   // a qualified name without an extension gets the same probing a bare name does,
   // so dropping the ".exe" here should still resolve
   std::string withoutExt = cmdPath.getParent().completeChildPath("cmd").getAbsolutePath();

   FilePath qualified;
   ASSERT_FALSE(findProgramOnPath(withoutExt, &qualified));
   ASSERT_TRUE(boost::algorithm::iequals(qualified.getFilename(), "cmd.exe"));
}

TEST(Win32SystemTest, FindProgramOnPathProbesExtensionsUnderDottedDirectories)
{
   // The extension of a qualified name has to be read from its last component. Taken over
   // the whole path, a dotted *directory* reads as an extension and suppresses the probing
   // above for a name that has none -- and dotted directories are the norm on Windows
   // ("C:/R/R-4.4.1/bin", "C:/Users/first.last"). The System32 case cannot catch this,
   // because none of its components contain a dot.
   const std::string kProbeProgram = "rs-probe-374732";

   FilePath probeDir;
   ASSERT_FALSE(FilePath::tempFilePath(probeDir));

   FilePath dottedDir = probeDir.completeChildPath("R-4.4.1").completeChildPath("bin");
   ASSERT_FALSE(dottedDir.ensureDirectory());
   ASSERT_FALSE(dottedDir.completeChildPath(kProbeProgram + ".exe").ensureFile());

   FilePath qualified;
   Error err = findProgramOnPath(
      dottedDir.completeChildPath(kProbeProgram).getAbsolutePath(),
      &qualified);

   // evaluate before cleanup, so a failure doesn't leave the temp directory behind
   bool foundProbe = !err &&
                     qualified.isRegularFile() &&
                     qualified.getFilename() == kProbeProgram + ".exe";

   probeDir.remove();

   ASSERT_FALSE(err);
   ASSERT_TRUE(foundProbe);
}

TEST(Win32SystemTest, FindProgramOnPathSearchesSystemDirectories)
{
   // clear PATH so the system directories are the only place cmd.exe can come from
   std::string savedPath = getenv("PATH");
   setenv("PATH", "");

   FilePath cmdPath;
   Error err = findProgramOnPath("cmd.exe", &cmdPath);

   setenv("PATH", savedPath);

   ASSERT_FALSE(err);
   ASSERT_TRUE(cmdPath.isRegularFile());
}

TEST(Win32SystemTest, FindProgramOnPathPrefersSystemDirectories)
{
   FilePath cmdPath;
   ASSERT_FALSE(findProgramOnPath("cmd.exe", &cmdPath));

   // A decoy cmd.exe at the front of PATH must not shadow the one in System32.
   // PathFindOnPath, which this replaced, searched the system directories before
   // PATH, and resolving cmd.exe is how we launch batch files.
   FilePath decoyDir;
   ASSERT_FALSE(FilePath::tempFilePath(decoyDir));
   ASSERT_FALSE(decoyDir.ensureDirectory());
   ASSERT_FALSE(decoyDir.completeChildPath("cmd.exe").ensureFile());

   std::string savedPath = getenv("PATH");
   setenv("PATH", decoyDir.getAbsolutePathNative() + ";" + savedPath);

   FilePath resolved;
   Error err = findProgramOnPath("cmd.exe", &resolved);

   setenv("PATH", savedPath);
   decoyDir.remove();

   ASSERT_FALSE(err);
   ASSERT_TRUE(resolved == cmdPath);
}

TEST(Win32SystemTest, FindProgramOnPathTrimsQuotedEntries)
{
   // The program has to be one the system directories cannot supply. Those are searched
   // ahead of PATH, so probing for something like cmd.exe would resolve from System32
   // and return before the quoted PATH entry was ever examined -- leaving the trimming
   // this test exists to cover unexercised.
   const std::string kProbeProgram = "rs-probe-374732.exe";

   FilePath probeDir;
   ASSERT_FALSE(FilePath::tempFilePath(probeDir));
   ASSERT_FALSE(probeDir.ensureDirectory());
   ASSERT_FALSE(probeDir.completeChildPath(kProbeProgram).ensureFile());

   std::string savedPath = getenv("PATH");
   setenv("PATH", "  \"" + probeDir.getAbsolutePathNative() + "\"  ");

   FilePath quotedPath;
   Error err = findProgramOnPath(kProbeProgram, &quotedPath);

   // evaluate before cleanup, so a failure doesn't leave the environment or temp dir behind
   bool foundProbe = !err &&
                     quotedPath.isRegularFile() &&
                     quotedPath.getFilename() == kProbeProgram;

   setenv("PATH", savedPath);
   probeDir.remove();

   ASSERT_FALSE(err);
   ASSERT_TRUE(foundProbe);
}

TEST(Win32SystemTest, RunCommandReachesTheShell)
{
   // runCommand() resolves cmd.exe through findProgramOnPath() and then builds the
   // CreateProcessW command line by hand. cmd parses that line itself and stops
   // scanning an unquoted program name at the first '/', so a forward-slash path to
   // cmd.exe leaves it reading "/Windows/..." as switches: the shell starts, prints a
   // usage complaint and exits, and the command never runs. That failure is silent at
   // every layer above -- runCommand() succeeds, only the exit status says otherwise.
   ProcessResult result;
   Error err = runCommand("echo rstudio-shell-probe", ProcessOptions(), &result);
   ASSERT_FALSE(err);
   ASSERT_EQ(0, result.exitStatus);
   ASSERT_TRUE(boost::algorithm::contains(result.stdOut, "rstudio-shell-probe"));
}

TEST(Win32SystemTest, LongPathNameRoundTrip)
{
   FilePath tempDir;
   Error err = FilePath::tempFilePath(tempDir);
   ASSERT_FALSE(err);

   err = tempDir.ensureDirectory();
   ASSERT_FALSE(err);
   RemoveOnExitScope removeTempDir(tempDir, ERROR_LOCATION);

   // The temp directory can itself be spelled with short names (GitHub's Windows
   // runners use C:\Users\RUNNER~1\...), and GetLongPathNameW expands every component,
   // not just the ones shortPathName() shortened, so start from the fully long form.
   // This still fails if longPathName() expands nothing: the unique leaf name is longer
   // than 8.3, so its short form differs from it.
   std::string longPath = file_utils::longPathName(tempDir.getAbsolutePath());

   // longPathName() is also the function under test, so confirm it named the same
   // directory: after a mangled expansion shortPathName() would hand back its input,
   // and the test would skip below instead of failing
   FilePath longDir(longPath);
   ASSERT_TRUE(longDir.isDirectory());
   ASSERT_EQ(tempDir.getFilename(), longDir.getFilename());

   std::string shortPath = file_utils::shortPathName(longPath);
   if (shortPath == longPath)
   {
      // 8.3 name generation can be disabled per-volume, in which case there's no
      // short name to expand back
      GTEST_SKIP() << "no 8.3 short name available for the temporary directory";
   }

   // expanding the short form should recover the long form
   ASSERT_TRUE(boost::algorithm::iequals(file_utils::longPathName(shortPath), longPath));
}

TEST(Win32SystemTest, LongPathNamePassesThroughMissingPaths)
{
   // GetLongPathNameW returns 0 for a path that doesn't exist, and we hand back the
   // input. Note this does not cover the buffer-too-small case (a non-zero return with
   // the buffer left unwritten), which is what the old fixed-size code misread as
   // success; reproducing that needs a path longer than its 520-byte buffer.
   std::string missing = "C:\\oncetherewasafakedirectory374732\\nope.txt";
   ASSERT_EQ(missing, file_utils::longPathName(missing));
}

// A UNC path is classified from its text alone, so the server need not exist.
// FilePath normally holds the forward-slash form, which is what a project's
// directory arrives as.
TEST(Win32SystemTest, IsRemotePathRecognizesUncPathsWithEitherSeparator)
{
   EXPECT_TRUE(isRemotePath(FilePath("\\\\server\\share\\project")));
   EXPECT_TRUE(isRemotePath(FilePath("//server/share/project")));
   EXPECT_TRUE(isRemotePath(FilePath("//server/share$/project/sub dir")));
   EXPECT_TRUE(isRemotePath(FilePath(L"//server/share/project")));
}

TEST(Win32SystemTest, IsRemotePathIsFalseForLocalPaths)
{
   std::string windir;
   ASSERT_FALSE(expandEnvironmentVariables("%windir%", &windir));

   FilePath windirPath(windir);
   EXPECT_FALSE(isRemotePath(windirPath));
   EXPECT_FALSE(isRemotePath(FilePath(windirPath.getAbsolutePath())));
   EXPECT_FALSE(isRemotePath(FilePath()));
}

TEST(Win32SystemTest, WindowsArchitectureBitnessAssumptions)
{
   std::string windir;
   Error err = expandEnvironmentVariables("%windir%", &windir);
   FilePath windirPath(windir);
   ASSERT_TRUE(windirPath.exists());

   core::FilePath sysWowPath(windir + "\\" + "syswow64");
   core::FilePath sys32Path(windir + "\\" + "system32");

   ASSERT_TRUE(sys32Path.exists());
   ASSERT_TRUE(sysWowPath.exists());
}

TEST_F(Win32ProcessTest, CorrectDetectionOfNoChildProcesses)
{
   ASSERT_TRUE(StartProcess("ping -n 8 posit.co"));

   std::vector<SubprocInfo> children = getSubprocesses(pi.dwProcessId);
   ASSERT_TRUE(children.empty()) << "unexpected children:" << Describe(children);
}

TEST_F(Win32ProcessTest, CorrectDetectionOfChildProcesses)
{
   ASSERT_TRUE(StartProcess("cmd.exe /S /C \"ping -n 8 posit.co\" 1> nul"));

   ::Sleep(100); // give child time to start

   std::string exe = "PING.EXE";
   std::vector<SubprocInfo> children = getSubprocesses(pi.dwProcessId);
   ASSERT_TRUE(children.size() >= 1);
   if (children.size() >= 1)
   {
      bool found = false;
      for (SubprocInfo info : children)
      {
         if (info.exe.compare(exe) == 0)
         {
            found = true;
            break;
         }
      }
      ASSERT_TRUE(found);
   }
}

TEST_F(Win32ProcessTest, DetermineCurrentWorkingDirectoryOfAnotherProcess)
{
   FilePath emptyPath;
   FilePath startingDir = FilePath::safeCurrentPath(emptyPath);

   ASSERT_TRUE(StartProcess("cmd.exe /S /C \"ping -n 8 posit.co\" 1> nul"));

   ::Sleep(100); // give child time to start

   FilePath cwd = currentWorkingDir(pi.dwProcessId);

   // API is not implemented on Windows and should always return an empty
   // FilePath. See currentWorkingDir in Win32System.cpp for more info.
   ASSERT_TRUE(cwd.isEmpty());
}

TEST_F(Win32ProcessTest, EmptySubprocListWhenNoChildProcesses)
{
   ASSERT_TRUE(StartProcess("ping -n 8 posit.co"));

   std::vector<SubprocInfo> children = getSubprocesses(pi.dwProcessId);
   ASSERT_TRUE(children.empty()) << "unexpected children:" << Describe(children);
}

TEST_F(Win32ProcessTest, RejectsChildCreatedBeforeParent)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));
   ASSERT_TRUE(ContainsProcess(getSubprocesses(currentProcessId()), pi.dwProcessId));

   // Simulate our pid having been reused by a process created after the child.
   // The snapshot still names us as its parent, just as it does for an orphan.
   FILETIME parentCreationTime = {MAXDWORD, MAXLONG};
   auto children = detail::getSubprocesses(currentProcessId(), &parentCreationTime);
   EXPECT_FALSE(ContainsProcess(children, pi.dwProcessId));
}

TEST_F(Win32ProcessTest, KeepsChildCreatedAfterParent)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   FILETIME parentCreationTime = {0, 0};
   auto children = detail::getSubprocesses(currentProcessId(), &parentCreationTime);
   EXPECT_TRUE(ContainsProcess(children, pi.dwProcessId));
}

TEST_F(Win32ProcessTest, KeepsChildWithSameCreationTimeAsParent)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   FILETIME creationTime, exitTime, kernelTime, userTime;
   ASSERT_TRUE(::GetProcessTimes(pi.hProcess, &creationTime,
                                &exitTime, &kernelTime, &userTime));
   auto children = detail::getSubprocesses(currentProcessId(), &creationTime);
   EXPECT_TRUE(ContainsProcess(children, pi.dwProcessId));
}

TEST_F(Win32ProcessTest, KeepsChildWhenParentCreationTimeIsUnavailable)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   auto children = detail::getSubprocesses(currentProcessId(), nullptr);
   EXPECT_TRUE(ContainsProcess(children, pi.dwProcessId));
}

TEST_F(Win32ProcessTest, KeepsChildWhenCreationTimeCannotBeQueried)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   // Deny new handles to this test process. The fixture's existing process
   // and job handles still permit cleanup, including after an assertion fails.
   ACL emptyAcl;
   ASSERT_TRUE(::InitializeAcl(&emptyAcl, sizeof(emptyAcl), ACL_REVISION));
   SECURITY_DESCRIPTOR securityDescriptor;
   ASSERT_TRUE(::InitializeSecurityDescriptor(&securityDescriptor,
                                              SECURITY_DESCRIPTOR_REVISION));
   ASSERT_TRUE(::SetSecurityDescriptorDacl(&securityDescriptor, TRUE, &emptyAcl, FALSE));
   ASSERT_TRUE(::SetKernelObjectSecurity(pi.hProcess, DACL_SECURITY_INFORMATION,
                                        &securityDescriptor));

   HANDLE child = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pi.dwProcessId);
   DWORD error = ::GetLastError();
   CloseHandleOnExitScope closeChild(&child, ERROR_LOCATION);
   if (child)
      GTEST_SKIP() << "process query access bypasses the test process DACL";
   ASSERT_EQ(ERROR_ACCESS_DENIED, error);

   // This child would be rejected if its timestamp were available, but a
   // failed query must preserve the existing pid match.
   FILETIME parentCreationTime = {MAXDWORD, MAXLONG};
   auto children = detail::getSubprocesses(currentProcessId(), &parentCreationTime);
   EXPECT_TRUE(ContainsProcess(children, pi.dwProcessId));
}

TEST(Win32SystemTest, ListedProcessIdentity)
{
   FILETIME before = {25, 0};
   FILETIME parent = {50, 0};
   FILETIME after = {75, 0};
   PidType parentPid = 1000;
   PidType otherPid = 2000;

   // the listed process: same image, spawned by the held parent after it
   EXPECT_TRUE(detail::isListedProcess(L"ping.exe", parentPid, L"PING.EXE", &parentPid, &after, &parent));

   // its pid recycled by a process of the same image from another parent,
   // whatever the clock said when
   EXPECT_FALSE(detail::isListedProcess(L"ping.exe", parentPid, L"ping.exe", &otherPid, &after, &parent));
   EXPECT_FALSE(detail::isListedProcess(L"ping.exe", parentPid, L"ping.exe", &otherPid, &before, &parent));

   // its pid recycled onto another image
   EXPECT_FALSE(detail::isListedProcess(L"ping.exe", parentPid, L"cmd.exe", &parentPid, &after, &parent));

   // an orphan predating the process whose pid it reports as its parent
   EXPECT_FALSE(detail::isListedProcess(L"ping.exe", parentPid, L"ping.exe", &parentPid, &before, &parent));

   // what cannot be queried is not held against it
   EXPECT_TRUE(detail::isListedProcess(L"ping.exe", parentPid, L"", nullptr, nullptr, nullptr));
   EXPECT_TRUE(detail::isListedProcess(L"ping.exe", parentPid, L"ping.exe", &parentPid, &before, nullptr));
   EXPECT_TRUE(detail::isListedProcess(L"ping.exe", parentPid, L"ping.exe", &parentPid, nullptr, &parent));
}

TEST_F(Win32ProcessTest, ParentPidOfChildIsQueryableWithLimitedAccess)
{
   // the walk opens descendants with this access alone, so the parent pid
   // check it relies on must work through such a handle
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   HANDLE hChild = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pi.dwProcessId);
   ASSERT_NE(nullptr, hChild);
   CloseHandleOnExitScope closeChild(&hChild, ERROR_LOCATION);

   PidType parentPid = 0;
   ASSERT_TRUE(detail::getProcessParentPid(hChild, &parentPid));
   EXPECT_EQ(currentProcessId(), parentPid);
}

// A child takes a moment to show up after its parent starts; poll for it
// rather than sleeping a fixed time.
static std::vector<SubprocInfo> WaitForSubprocesses(PidType pid)
{
   std::vector<SubprocInfo> children;
   for (int i = 0; i < 100 && children.empty(); i++)
   {
      ::Sleep(50);
      children = getSubprocesses(pid);
   }
   return children;
}

TEST_F(Win32ProcessTest, TerminateProcessTreeTakesDescendants)
{
   // cmd.exe -> ping.exe, a two-level tree
   ASSERT_TRUE(StartProcess("cmd.exe /S /C \"ping -n 30 127.0.0.1\" 1> nul"));

   std::vector<SubprocInfo> children = WaitForSubprocesses(pi.dwProcessId);
   ASSERT_EQ(1u, children.size()) << "children:" << Describe(children);

   // keep the grandchild's pid from being recycled before it is checked
   HANDLE hGrandchild = ::OpenProcess(SYNCHRONIZE, FALSE, children[0].pid);
   ASSERT_NE(nullptr, hGrandchild);
   CloseHandleOnExitScope closeGrandchild(&hGrandchild, ERROR_LOCATION);

   Error error = terminateProcessTree(pi.dwProcessId);
   EXPECT_FALSE(error) << error.asString();

   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));
   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(hGrandchild, 5000));
}

TEST_F(Win32ProcessTest, TerminateProcessTreeTakesDescendantWithNonAsciiName)
{
   // a copy of ping.exe under a name outside the ASCII range: in CP932 its
   // last character ends in the byte that is a backslash, which once cut the
   // name wrongly and left the process running. Only a CP932 system sees
   // that; elsewhere this checks that such a name goes through the wide
   // enumeration and image query intact.
   FilePath tempDir;
   ASSERT_FALSE(FilePath::tempFilePath(tempDir));
   ASSERT_FALSE(tempDir.ensureDirectory());

   // declared before the grandchild's handle so it runs after that closes,
   // and on every early return; a failure to remove is logged
   RemoveOnExitScope removeTempDir(tempDir, ERROR_LOCATION);
   std::wstring exe = tempDir.getAbsolutePathW() + L"\\\u30bd.exe";

   std::string windir;
   ASSERT_FALSE(expandEnvironmentVariables("%windir%", &windir));
   std::wstring ping = FilePath(windir).completePath("system32/ping.exe").getAbsolutePathW();
   ASSERT_TRUE(::CopyFileW(ping.c_str(), exe.c_str(), FALSE));

   ASSERT_TRUE(StartProcess(L"cmd.exe /S /C \"\"" + exe + L"\" -n 30 127.0.0.1\" 1> nul"));

   std::vector<SubprocInfo> children = WaitForSubprocesses(pi.dwProcessId);
   ASSERT_EQ(1u, children.size()) << "children:" << Describe(children);

   HANDLE hGrandchild = ::OpenProcess(SYNCHRONIZE, FALSE, children[0].pid);
   ASSERT_NE(nullptr, hGrandchild);
   CloseHandleOnExitScope closeGrandchild(&hGrandchild, ERROR_LOCATION);

   Error error = terminateProcessTree(pi.dwProcessId);
   EXPECT_FALSE(error) << error.asString();

   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));
   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(hGrandchild, 5000));
}

TEST_F(Win32ProcessTest, TerminateProcessTreeReachesPastUnterminableProcess)
{
   // cmd.exe -> cmd.exe -> ping.exe; the middle one refuses termination
   ASSERT_TRUE(StartProcess("cmd.exe /S /C \"cmd.exe /S /C \"ping -n 30 127.0.0.1\"\" 1> nul"));

   std::vector<SubprocInfo> children = WaitForSubprocesses(pi.dwProcessId);
   ASSERT_EQ(1u, children.size()) << "children:" << Describe(children);
   PidType middle = children[0].pid;

   std::vector<SubprocInfo> grandchildren = WaitForSubprocesses(middle);
   ASSERT_EQ(1u, grandchildren.size()) << "grandchildren:" << Describe(grandchildren);

   HANDLE hGrandchild = ::OpenProcess(SYNCHRONIZE, FALSE, grandchildren[0].pid);
   ASSERT_NE(nullptr, hGrandchild);
   CloseHandleOnExitScope closeGrandchild(&hGrandchild, ERROR_LOCATION);

   // deny PROCESS_TERMINATE on the middle process to everyone, allowing the
   // rest; the fixture's job still takes it down with the others
   PSID everyone = nullptr;
   SID_IDENTIFIER_AUTHORITY worldAuthority = SECURITY_WORLD_SID_AUTHORITY;
   ASSERT_TRUE(::AllocateAndInitializeSid(&worldAuthority, 1, SECURITY_WORLD_RID,
                                          0, 0, 0, 0, 0, 0, 0, &everyone));
   BYTE aclBuffer[256];
   PACL acl = reinterpret_cast<PACL>(aclBuffer);
   ASSERT_TRUE(::InitializeAcl(acl, sizeof(aclBuffer), ACL_REVISION));
   ASSERT_TRUE(::AddAccessDeniedAce(acl, ACL_REVISION, PROCESS_TERMINATE, everyone));
   ASSERT_TRUE(::AddAccessAllowedAce(acl, ACL_REVISION, PROCESS_ALL_ACCESS, everyone));
   SECURITY_DESCRIPTOR securityDescriptor;
   ASSERT_TRUE(::InitializeSecurityDescriptor(&securityDescriptor,
                                              SECURITY_DESCRIPTOR_REVISION));
   ASSERT_TRUE(::SetSecurityDescriptorDacl(&securityDescriptor, TRUE, acl, FALSE));

   HANDLE hMiddle = ::OpenProcess(WRITE_DAC, FALSE, middle);
   ASSERT_NE(nullptr, hMiddle);
   CloseHandleOnExitScope closeMiddle(&hMiddle, ERROR_LOCATION);
   ASSERT_TRUE(::SetKernelObjectSecurity(hMiddle, DACL_SECURITY_INFORMATION,
                                        &securityDescriptor));
   ::FreeSid(everyone);

   HANDLE hTerminate = ::OpenProcess(PROCESS_TERMINATE, FALSE, middle);
   DWORD error = ::GetLastError();
   CloseHandleOnExitScope closeTerminate(&hTerminate, ERROR_LOCATION);
   if (hTerminate)
      GTEST_SKIP() << "terminate access bypasses the process DACL";
   ASSERT_EQ(ERROR_ACCESS_DENIED, error);

   // the middle process cannot be terminated (logged), but ping.exe behind
   // it must be; the middle cmd.exe then exits on its own
   Error treeError = terminateProcessTree(pi.dwProcessId);
   EXPECT_FALSE(treeError) << treeError.asString();

   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));
   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(hGrandchild, 5000));
}

TEST_F(Win32ProcessTest, OpenProcessTreeStopsAtExitedIntermediate)
{
   // cmd.exe -> cmd.exe -> ping.exe, listed before the middle one goes.
   // Its orphan is out of reach afterwards, by design (see openProcessTree):
   // nothing can establish that it belongs to the tree, and the walk must
   // not guess (#19287 is the deterministic answer). The listed pid is
   // skipped quietly.
   ASSERT_TRUE(StartProcess("cmd.exe /S /C \"cmd.exe /S /C \"ping -n 30 127.0.0.1\"\" 1> nul"));

   std::vector<SubprocInfo> children = WaitForSubprocesses(pi.dwProcessId);
   ASSERT_EQ(1u, children.size()) << "children:" << Describe(children);
   PidType middle = children[0].pid;

   std::vector<SubprocInfo> grandchildren = WaitForSubprocesses(middle);
   ASSERT_EQ(1u, grandchildren.size()) << "grandchildren:" << Describe(grandchildren);
   PidType grandchild = grandchildren[0].pid;

   detail::ProcessListing listing;
   ASSERT_TRUE(detail::listProcesses(&listing));

   HANDLE hMiddle = ::OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, middle);
   ASSERT_NE(nullptr, hMiddle);
   ASSERT_TRUE(::TerminateProcess(hMiddle, 1));
   ASSERT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(hMiddle, 5000));
   ASSERT_TRUE(::CloseHandle(hMiddle));

   // the root cmd.exe was waiting on the middle one, and held its handle;
   // once it has exited too, nothing keeps the middle process openable
   ASSERT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));
   HANDLE hGone = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, middle);
   DWORD error = ::GetLastError();
   CloseHandleOnExitScope closeGone(&hGone, ERROR_LOCATION);
   ASSERT_EQ(nullptr, hGone) << "the exited middle process can still be opened";
   ASSERT_EQ(ERROR_INVALID_PARAMETER, error);

   std::vector<detail::OpenedProcess> opened;
   detail::openProcessTree(pi.hProcess, pi.dwProcessId, listing, &opened);

   bool found = false;
   for (detail::OpenedProcess& process : opened)
   {
      if (process.pid == grandchild)
         found = true;
      ::CloseHandle(process.handle);
   }
   EXPECT_FALSE(found);
}

TEST_F(Win32ProcessTest, TerminateProcessTreeWithoutDescendants)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   Error error = terminateProcessTree(pi.dwProcessId);
   EXPECT_FALSE(error) << error.asString();
   EXPECT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));
}

TEST_F(Win32ProcessTest, TerminateProcessTreeOfExitedProcessIsNotAnError)
{
   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));

   // a handle of our own keeps the pid valid after the process has exited
   ASSERT_TRUE(::TerminateProcess(pi.hProcess, 1));
   ASSERT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 5000));

   Error error = terminateProcessTree(pi.dwProcessId);
   EXPECT_FALSE(error) << error.asString();
}

TEST_F(Win32ProcessTest, IsProcessRunningDetectsLiveAndDeadProcesses)
{
   // own process is trivially running
   EXPECT_TRUE(isProcessRunning(currentProcessId()));

   ASSERT_TRUE(StartProcess("ping -n 30 127.0.0.1"));
   PidType pid = pi.dwProcessId;
   EXPECT_TRUE(isProcessRunning(pid));

   // the fixture's handles keep the exited process openable (and its pid
   // from being reused); it must still read as gone
   ASSERT_TRUE(::TerminateProcess(pi.hProcess, 1));
   ASSERT_EQ(WAIT_OBJECT_0, ::WaitForSingleObject(pi.hProcess, 10000));
   EXPECT_FALSE(isProcessRunning(pid));

   // a pid no process can have reports not running
   EXPECT_FALSE(isProcessRunning(std::numeric_limits<PidType>::max()));
}

TEST(Win32SystemTest, RegistryKeyRoundTripsStringValuesAsStored)
{
   // directly under Software, which always exists: create() would also make
   // any missing parent keys, and leave them behind
   std::string subKey = "Software\\RStudio-Tests-" + generateUuid(false);

   {
      RegistryKey key;
      Error error = key.create(HKEY_CURRENT_USER, subKey, KEY_READ | KEY_WRITE);
      ASSERT_FALSE(error) << error.asString();

      // UTF-8 in and out, %VARS% left unexpanded, and the kind reported
      std::string path = "%USERPROFILE%\\Caf\xC3\xA9;C:\\Tools\\O\xE2\x80\x99" "Brien";
      error = key.setValue("Path", path, REG_EXPAND_SZ);
      ASSERT_FALSE(error) << error.asString();

      std::string data;
      DWORD type = REG_NONE;
      error = key.getValue("Path", &data, &type);
      ASSERT_FALSE(error) << error.asString();
      EXPECT_EQ(path, data);
      EXPECT_EQ(static_cast<DWORD>(REG_EXPAND_SZ), type);

      error = key.setValue("Current Version", "4.6.1", REG_SZ);
      ASSERT_FALSE(error) << error.asString();
      error = key.getValue("Current Version", &data, &type);
      ASSERT_FALSE(error) << error.asString();
      EXPECT_EQ("4.6.1", data);
      EXPECT_EQ(static_cast<DWORD>(REG_SZ), type);

      // a value that was never there, or was deleted, is a not-found error
      error = key.getValue("InstallPath", &data, &type);
      EXPECT_TRUE(isNotFoundError(error)) << error.asString();
      error = key.deleteValue("Current Version");
      ASSERT_FALSE(error) << error.asString();
      error = key.getValue("Current Version", &data, &type);
      EXPECT_TRUE(isNotFoundError(error)) << error.asString();
      error = key.deleteValue("Current Version");
      EXPECT_TRUE(isNotFoundError(error)) << error.asString();

      // only string kinds are read
      DWORD number = 1;
      ASSERT_EQ(ERROR_SUCCESS, ::RegSetValueExA(key.handle(), "Number", 0, REG_DWORD,
                                                reinterpret_cast<const BYTE*>(&number), sizeof(number)));
      error = key.getValue("Number", &data, &type);
      EXPECT_TRUE(error);
      EXPECT_FALSE(isNotFoundError(error));
   }

   EXPECT_EQ(ERROR_SUCCESS, ::RegDeleteKeyA(HKEY_CURRENT_USER, subKey.c_str()));
}

// The other side of each check goes through the wide API directly. A key made
// and then reopened through the ANSI API round-trips under the same wrong
// name, so RegistryKey checked against itself would pass either way.
TEST(Win32SystemTest, RegistryKeyPathsAndNamesAreUtf8)
{
   std::string subKey = "Software\\RStudio-Tests-" + generateUuid(false);
   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);

   BOOST_SCOPE_EXIT(&wideSubKey)
   {
      ::RegDeleteTreeW(HKEY_CURRENT_USER, wideSubKey.c_str());
   }
   BOOST_SCOPE_EXIT_END

   RegistryKey parent;
   Error error = parent.create(HKEY_CURRENT_USER, subKey, KEY_READ | KEY_WRITE);
   ASSERT_FALSE(error) << error.asString();

   // the accented letter is in code page 1252; the last two characters are in
   // no single-byte code page
   std::string name = "Caf\xC3\xA9-\xE6\x97\xA5\xE6\x9C\xAC";
   const wchar_t* wideName = L"Caf\u00E9-\u65E5\u672C";
   const wchar_t marker[] = L"marker";

   HKEY hChild = nullptr;
   LONG result = ::RegCreateKeyExW(
         parent.handle(),
         wideName,
         0,
         nullptr,
         REG_OPTION_NON_VOLATILE,
         KEY_READ | KEY_WRITE,
         nullptr,
         &hChild,
         nullptr);
   ASSERT_EQ(ERROR_SUCCESS, result);

   result = ::RegSetValueExW(
         hChild,
         L"Marker",
         0,
         REG_SZ,
         reinterpret_cast<const BYTE*>(marker),
         sizeof(marker));
   ::RegCloseKey(hChild);
   ASSERT_EQ(ERROR_SUCCESS, result);

   std::vector<std::string> names = parent.keyNames();
   ASSERT_EQ(1u, names.size());
   EXPECT_EQ(name, names[0]);

   std::string data;
   DWORD type = REG_NONE;

   {
      RegistryKey child;
      error = child.open(HKEY_CURRENT_USER, subKey + "\\" + name, KEY_READ);
      ASSERT_FALSE(error) << error.asString();
      error = child.getValue("Marker", &data, &type);
      ASSERT_FALSE(error) << error.asString();
      EXPECT_EQ("marker", data);
   }

   // a name from keyNames() opens its key, which is how the Rtools scan uses it
   {
      RegistryKey child;
      error = child.open(parent.handle(), names[0], KEY_READ);
      ASSERT_FALSE(error) << error.asString();
      error = child.getValue("Marker", &data, &type);
      ASSERT_FALSE(error) << error.asString();
      EXPECT_EQ("marker", data);
   }

   {
      RegistryKey created;
      error = created.create(HKEY_CURRENT_USER, subKey + "\\Z\xC3\xBCrich", KEY_READ | KEY_WRITE);
      ASSERT_FALSE(error) << error.asString();
   }

   HKEY hCreated = nullptr;
   result = ::RegOpenKeyExW(parent.handle(), L"Z\u00FCrich", 0, KEY_READ, &hCreated);
   if (result == ERROR_SUCCESS)
      ::RegCloseKey(hCreated);
   EXPECT_EQ(ERROR_SUCCESS, result);
}

// The values are written through the wide API directly, as above.
TEST(Win32SystemTest, RegistryKeyGetStringValueIsUtf8)
{
   std::string subKey = "Software\\RStudio-Tests-" + generateUuid(false);
   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);

   BOOST_SCOPE_EXIT(&wideSubKey)
   {
      ::RegDeleteTreeW(HKEY_CURRENT_USER, wideSubKey.c_str());
   }
   BOOST_SCOPE_EXIT_END

   RegistryKey key;
   Error error = key.create(HKEY_CURRENT_USER, subKey, KEY_READ | KEY_WRITE);
   ASSERT_FALSE(error) << error.asString();

   // the Rtools scan reads an install path this way
   const wchar_t installPath[] = L"C:\\Caf\u00E9-\u65E5\u672C\\Rtools";
   LONG result = ::RegSetValueExW(
         key.handle(),
         L"InstallPath",
         0,
         REG_SZ,
         reinterpret_cast<const BYTE*>(installPath),
         sizeof(installPath));
   ASSERT_EQ(ERROR_SUCCESS, result);

   std::string value;
   error = key.getStringValue("InstallPath", &value);
   ASSERT_FALSE(error) << error.asString();
   EXPECT_EQ("C:\\Caf\xC3\xA9-\xE6\x97\xA5\xE6\x9C\xAC\\Rtools", value);

   const wchar_t named[] = L"named";
   result = ::RegSetValueExW(
         key.handle(),
         L"Caf\u00E9-\u65E5\u672C",
         0,
         REG_SZ,
         reinterpret_cast<const BYTE*>(named),
         sizeof(named));
   ASSERT_EQ(ERROR_SUCCESS, result);
   EXPECT_EQ("named", key.getStringValue("Caf\xC3\xA9-\xE6\x97\xA5\xE6\x9C\xAC", "missing"));

   // REG_EXPAND_SZ data comes back expanded, the variable's value included
   const wchar_t* wideVariable = L"RSTUDIO_TESTS_REGISTRY_EXPAND";
   ASSERT_TRUE(::SetEnvironmentVariableW(wideVariable, L"C:\\Z\u00FCrich-\u65E5\u672C"));

   BOOST_SCOPE_EXIT(wideVariable)
   {
      ::SetEnvironmentVariableW(wideVariable, nullptr);
   }
   BOOST_SCOPE_EXIT_END

   const wchar_t expandable[] = L"%RSTUDIO_TESTS_REGISTRY_EXPAND%\\Caf\u00E9";
   result = ::RegSetValueExW(
         key.handle(),
         L"Expandable",
         0,
         REG_EXPAND_SZ,
         reinterpret_cast<const BYTE*>(expandable),
         sizeof(expandable));
   ASSERT_EQ(ERROR_SUCCESS, result);

   error = key.getStringValue("Expandable", &value);
   ASSERT_FALSE(error) << error.asString();
   EXPECT_EQ("C:\\Z\xC3\xBCrich-\xE6\x97\xA5\xE6\x9C\xAC\\Caf\xC3\xA9", value);

   EXPECT_EQ("missing", key.getStringValue("Missing", "missing"));

   // longer than the buffer the read starts with, and stored with no terminator
   std::wstring longData(1000, L'x');
   longData += L"日";
   result = ::RegSetValueExW(
         key.handle(),
         L"Long",
         0,
         REG_SZ,
         reinterpret_cast<const BYTE*>(longData.data()),
         static_cast<DWORD>(longData.size() * sizeof(wchar_t)));
   ASSERT_EQ(ERROR_SUCCESS, result);

   error = key.getStringValue("Long", &value);
   ASSERT_FALSE(error) << error.asString();
   EXPECT_EQ(std::string(1000, 'x') + "\xE6\x97\xA5", value);
}

// The documented limit on a key name is 255 characters, but Windows 11 makes
// a key with 256; keyNames() must not lose a name to either figure.
TEST(Win32SystemTest, RegistryKeyNamesOfAnyLength)
{
   std::string subKey = "Software\\RStudio-Tests-" + generateUuid(false);
   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);

   BOOST_SCOPE_EXIT(&wideSubKey)
   {
      ::RegDeleteTreeW(HKEY_CURRENT_USER, wideSubKey.c_str());
   }
   BOOST_SCOPE_EXIT_END

   RegistryKey parent;
   Error error = parent.create(HKEY_CURRENT_USER, subKey, KEY_READ | KEY_WRITE);
   ASSERT_FALSE(error) << error.asString();

   std::vector<std::wstring> wideNames = {
      std::wstring(255, L'日'),
      std::wstring(256, L'x'),
      L"short",
   };

   // a name Windows turns down is not one keyNames() has to return
   std::vector<std::string> expected;
   for (const std::wstring& wideName : wideNames)
   {
      HKEY hChild = nullptr;
      LONG result = ::RegCreateKeyExW(
            parent.handle(),
            wideName.c_str(),
            0,
            nullptr,
            REG_OPTION_NON_VOLATILE,
            KEY_READ,
            nullptr,
            &hChild,
            nullptr);
      if (result != ERROR_SUCCESS)
         continue;

      ::RegCloseKey(hChild);
      expected.push_back(string_utils::wideToUtf8(wideName));
   }
   ASSERT_LE(2u, expected.size());

   std::vector<std::string> names = parent.keyNames();
   std::sort(expected.begin(), expected.end());
   std::sort(names.begin(), names.end());
   EXPECT_EQ(expected, names);
}

// Without the right to enumerate, RegEnumKeyExW fails the same way at every
// index: keyNames() has to give up, not carry on to the next one.
TEST(Win32SystemTest, RegistryKeyNamesStopOnError)
{
   std::string subKey = "Software\\RStudio-Tests-" + generateUuid(false);
   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);

   BOOST_SCOPE_EXIT(&wideSubKey)
   {
      ::RegDeleteTreeW(HKEY_CURRENT_USER, wideSubKey.c_str());
   }
   BOOST_SCOPE_EXIT_END

   {
      RegistryKey child;
      Error error = child.create(HKEY_CURRENT_USER, subKey + "\\Child", KEY_READ);
      ASSERT_FALSE(error) << error.asString();
   }

   RegistryKey key;
   Error error = key.open(HKEY_CURRENT_USER, subKey, KEY_SET_VALUE);
   ASSERT_FALSE(error) << error.asString();
   EXPECT_TRUE(key.keyNames().empty());
}

} // end namespace tests
} // end namespace system
} // end namespace core
} // end namespace rstudio

#endif // _WIN32
