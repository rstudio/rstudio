/*
 * RSessionState.hpp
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

#ifndef R_R_SESSION_STATE_HPP
#define R_R_SESSION_STATE_HPP

#include <string>

#include <boost/function.hpp>

#include <shared_core/Error.hpp>
#include <core/Version.hpp>

namespace rstudio {
namespace core {
   class FilePath;
}
}

namespace rstudio {
namespace r {
namespace session {
namespace state {

struct SessionStateInfo
{
   core::Version suspendedRVersion;
   core::Version activeRVersion;
};

struct SessionStateCallbacks
{
   boost::function<void(const std::string&)> consoleWriteInput;
};

void initialize(SessionStateCallbacks callbacks);

bool save(const core::FilePath& statePath,
          const std::string& afterRestartCommand,
          const std::string& builtPackagePath,
          bool serverMode,
          bool excludePackages,
          bool disableSaveCompression,
          bool saveGlobalEnvironment,
          const std::string& ephemeralEnvVars);

bool saveMinimal(const core::FilePath& statePath,
                 const std::string& afterRestartCommand,
                 const std::string& builtPackagePath,
                 bool saveGlobalEnvironment);
   
bool rProfileOnRestore(const core::FilePath& statePath);

bool packratModeEnabled(const core::FilePath& statePath);

bool restore(const core::FilePath& statePath, 
             bool serverMode,
             boost::function<core::Error()>* pDeferredRestoreAction,
             std::string* pErrorMessages);
   
bool destroy(const core::FilePath& statePath);

// Mark the state at statePath as being restored, until restoreFinished() is
// called. If the process ends in between (e.g. R crashes or runs out of memory
// while loading the state, or the session is closed first),
// setAsideUnfinishedRestore() finds the mark on the next start.
void restoreStarted(const core::FilePath& statePath);
void restoreFinished(const core::FilePath& statePath);

// The functions below set state aside where it outlives the session: next to
// statePath, or for a suspended session, whose state is in a directory that is
// removed with the session, in utils::unrestoredSessionsPath(). If it can't be
// moved there it is set aside next to statePath all the same, as restoring it
// again could crash R again; setAsideRetention() tells the two apart.

// If an earlier restore of the state at statePath never finished, moves the
// state aside so it isn't restored again (restoring it would likely fail the
// same way), and returns where it was moved to. Returns an empty path
// otherwise.
core::FilePath setAsideUnfinishedRestore(const core::FilePath& statePath);

// Moves one file of the state at statePath aside, so that it outlives the
// state. Returns where it was moved to, or an empty path if it couldn't be.
core::FilePath setAsideFile(const core::FilePath& statePath,
                            const std::string& filename);

// If the state at statePath holds an environment saved with rws that a version
// of RStudio which can't read it has since saved over (and so left where it
// was), moves it aside. Returns where it was moved to, or an empty path.
core::FilePath setAsideSupersededEnvironment(const core::FilePath& statePath);

// State set aside by the functions above is kept this long, so that what it
// holds (e.g. the environment) can be recovered by hand.
const int kSetAsideStateMaxAgeDays = 30;

// A sentence that tells the user how long state set aside at setAsidePath is
// kept.
std::string setAsideRetention(const core::FilePath& setAsidePath);

// Removes state that was set aside under parentPath more than
// kSetAsideStateMaxAgeDays ago. Only entries named after state with the given
// prefix are considered, since the directory may hold other things.
void removeExpiredSetAsideState(const core::FilePath& parentPath,
                                const std::string& statePrefix);

SessionStateInfo getSessionStateInfo();
     
} // namespace state
} // namespace session
} // namespace r
} // namespace rstudio

#endif // R_R_SESSION_STATE_HPP

