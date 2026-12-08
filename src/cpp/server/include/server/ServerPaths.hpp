/*
 * ServerPaths.hpp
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

#ifndef SERVER_PATHS_HPP
#define SERVER_PATHS_HPP

#include <cerrno>
#include <vector>

#include <sys/stat.h>
#include <unistd.h>

#include <boost/algorithm/string/predicate.hpp>
#include <boost/optional.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/system/User.hpp>

#include <core/http/LocalStreamSocketUtils.hpp>

#include <monitor/MonitorConstants.hpp>

#include <server/ServerConstants.hpp>
#include <server/ServerOptions.hpp>

#include <server/session/ServerSessionRpc.hpp>

#include <session/SessionConstants.hpp>

namespace rstudio {
namespace server {

using namespace core;

inline FilePath serverTmpDir() { return options().serverDataDir().completeChildPath(kServerTmpDir); }
inline FilePath serverRpcSocketPath() { return serverTmpDir().completeChildPath(kSessionServerRpcSocket); }
inline FilePath serverLocalSocketPath() { return serverTmpDir().completeChildPath(kServerLocalSocket); }
inline FilePath monitorSocketPath() { return serverTmpDir().completeChildPath(kMonitorSocket); }
inline FilePath sessionTmpDir() { return options().serverDataDir().completeChildPath(kSessionTmpDir); }

inline bool shouldChownServerDataFile(int depth, const FilePath& file)
{
   // Session sockets and their metadata belong to the session user. This
   // includes the persistent claim lock, which must remain user-writable
   // after rserver restarts.
   if (depth == 3 &&
       boost::ends_with(file.getParent().getParent().getFilename(), "-ds"))
      return false;

   if (depth == 1 &&
       (boost::ends_with(file.getFilename(), "-d") ||
        boost::ends_with(file.getFilename(), "-d.pid") ||
        boost::ends_with(file.getFilename(), "-d.ctx") ||
        boost::ends_with(file.getFilename(), "-d.lock")))
      return false;

   return true;
}

// Creates the directories under serverDataDir in which rserver and sessions
// bind their streams, or checks the ones an earlier start left there. Call
// this before serverDataDir is made writable by all users: from then on, any
// of them can create these directories first, and own them.
inline Error initializeStreamDirs(const FilePath& serverDataDir,
                                  const boost::optional<system::User>& serverUser)
{
   struct stat info;
   if (::stat(serverDataDir.getAbsolutePath().c_str(), &info) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", serverDataDir);
      return error;
   }

   // serverDataDir's owner is trusted along with root and the server user,
   // because where root is squashed (as on some network filesystems), what
   // rserver creates belongs to neither, and the ownership pass cannot change
   // that. Only an administrator decides who owns serverDataDir.
   std::vector<uid_t> trustedOwners = { 0, ::geteuid(), info.st_uid };
   if (serverUser)
      trustedOwners.push_back(serverUser->getUserId());

   for (const char* streamDir : { kServerTmpDir, kSessionTmpDir })
   {
      Error error = core::http::initializeSharedStreamDir(
         serverDataDir.completeChildPath(streamDir),
         trustedOwners);
      if (error)
         return error;
   }

   return Success();
}

} // namespace server
} // namespace rstudio


#endif // SERVER_PATHS_HPP

