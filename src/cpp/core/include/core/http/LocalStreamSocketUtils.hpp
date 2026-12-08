/*
 * LocalStreamSocketUtils.hpp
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

#ifndef CORE_HTTP_LOCAL_STREAM_SOCKET_UTILS_HPP
#define CORE_HTTP_LOCAL_STREAM_SOCKET_UTILS_HPP

#include <algorithm>
#include <cerrno>
#include <string>
#include <vector>

#include <fcntl.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <boost/asio/local/stream_protocol.hpp>
#include <boost/function.hpp>
#include <boost/optional.hpp>
#include <boost/scope_exit.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/system/User.hpp>
#include <core/Log.hpp>
#include <core/system/System.hpp>

#include <core/http/SocketAcceptorService.hpp>

namespace rstudio {
namespace core {
namespace http {  

inline Error initializeStreamDir(const FilePath& streamDir)
{
   if (!streamDir.exists())
   {
      Error error = streamDir.ensureDirectory();
      if (error)
         return error;
      
      return streamDir.changeFileMode(FileMode::ALL_READ_WRITE_EXECUTE, true);
   }
   else
   {
      return Success();
   }
}

// Creates a directory in which several users bind streams, or checks the one
// that is already at streamDir. Its parent must exist.
//
// Whoever owns the directory can remove or replace every stream in it, and
// where the parent is writable by all users, any of them may have created it.
// So a symlink is refused wherever it leads, and a directory does not stay
// with an owner who is not trusted:
//
// - With newOwner, which needs root, the directory is given to that user.
//   Where the filesystem does not let root do that, the failure is logged
//   and the directory is used as it is.
// - Without it, the directory is refused unless it belongs to one of
//   trustedOwners.
//
// On success the directory is writable by all users and has the sticky bit
// set.
inline Error initializeSharedStreamDir(
   const FilePath& streamDir,
   const std::vector<uid_t>& trustedOwners,
   const boost::optional<system::User>& newOwner = boost::none)
{
   const std::string path = streamDir.getAbsolutePath();

   if (::mkdir(path.c_str(), S_IRWXU) == -1 && errno != EEXIST)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      return error;
   }

   // Check and change the directory through a descriptor: the path could be
   // made to lead somewhere else between a check of it and a change to it.
   int fd = ::open(path.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
   if (fd == -1)
   {
      // which of the two a symlink gets depends on the system
      bool notADirectory = errno == ELOOP || errno == ENOTDIR;

      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      if (notADirectory)
      {
         error.addProperty("description",
                           "The stream directory must be a directory, and not a "
                           "symlink to one; remove it and start again");
      }
      return error;
   }

   BOOST_SCOPE_EXIT(fd)
   {
      ::close(fd);
   }
   BOOST_SCOPE_EXIT_END

   struct stat info;
   if (::fstat(fd, &info) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      return error;
   }

   if (newOwner)
   {
      if (info.st_uid != newOwner->getUserId() &&
          ::fchown(fd, newOwner->getUserId(), newOwner->getGroupId()) == -1)
      {
         // Not an error, as it is not one in rserver's ownership pass: where
         // root is squashed (as on some network filesystems), root cannot
         // change the owner of anything, this directory when new included.
         Error error = systemError(errno, ERROR_LOCATION);
         error.addProperty("path", streamDir);
         error.addProperty("owner-user-id", info.st_uid);
         error.addProperty("description",
                           "Could not change the owner of the stream directory. "
                           "Is root squash enabled?");
         LOG_ERROR(error);
      }
   }
   else if (std::find(trustedOwners.begin(), trustedOwners.end(), info.st_uid) == trustedOwners.end())
   {
      Error error = systemError(EACCES, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      error.addProperty("owner-user-id", info.st_uid);
      error.addProperty("description",
                        "The stream directory belongs to a user who is not "
                        "trusted with other users' streams. Find out who "
                        "created it, then change its owner or remove it");
      return error;
   }

   // An owner the directory has just been taken from could, until then, still
   // move it and put another directory at the path, or change its mode. So
   // confirm where the path leads before opening the directory to all users,
   // and read its mode only now.
   struct stat pathInfo;
   if (::lstat(path.c_str(), &pathInfo) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      return error;
   }

   if (pathInfo.st_dev != info.st_dev || pathInfo.st_ino != info.st_ino)
   {
      Error error = systemError(ESTALE, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      error.addProperty("description",
                        "The stream directory was replaced while it was being "
                        "checked; start again");
      return error;
   }

   if (::fstat(fd, &info) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      return error;
   }

   // keeps setgid, which an administrator may rely on for the group of what
   // is created here
   const mode_t sharedMode = S_ISVTX | S_IRWXU | S_IRWXG | S_IRWXO;
   if ((info.st_mode & sharedMode) != sharedMode &&
       ::fchmod(fd, (info.st_mode & S_ISGID) | sharedMode) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", streamDir);
      return error;
   }

   return Success();
}

inline Error initLocalStreamAcceptor(
   SocketAcceptorService<boost::asio::local::stream_protocol>& acceptorService,
   const core::FilePath& localStreamPath,
   core::FileMode fileMode)
{
   // initialize endpoint
   using boost::asio::local::stream_protocol;
   stream_protocol::endpoint endpoint(localStreamPath.getAbsolutePath());
   
   // get acceptor
   stream_protocol::acceptor& acceptor = acceptorService.acceptor();
   
   // open
   boost::system::error_code ec;
   acceptor.open(endpoint.protocol(), ec);
   if (ec)
   {
      Error error(ec, ERROR_LOCATION);
      error.addProperty("stream", localStreamPath);
      return error;
   }
   
   // bind
   acceptor.bind(endpoint, ec);
   if (ec)
   {
      Error error(ec, ERROR_LOCATION);
      error.addProperty("stream", localStreamPath);
      return error;
   }
   
   // chmod on the stream file
   Error error = localStreamPath.changeFileMode(fileMode);
   if (error)
      return error;
   
   // listen
   acceptor.listen(boost::asio::socket_base::max_listen_connections, ec);
   if (ec)
      return Error(ec, ERROR_LOCATION);
   
   return Success();
}

// Whether some process is accepting connections on the local stream at
// localStreamPath. A missing path is not listening, and neither is a socket
// left behind by a process that exited without removing it.
inline Error isLocalStreamListening(const FilePath& localStreamPath, bool* pListening)
{
   *pListening = false;

   boost::asio::local::stream_protocol::endpoint endpoint(localStreamPath.getAbsolutePath());

   int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
   if (fd == -1)
      return systemError(errno, ERROR_LOCATION);

   // a listener whose backlog is full is still listening; find that out
   // without waiting for it to accept
   int flags = ::fcntl(fd, F_GETFL, 0);
   if (flags == -1 || ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      ::close(fd);
      return error;
   }

   int result = ::connect(fd, endpoint.data(), static_cast<socklen_t>(endpoint.size()));
   int connectErrno = errno;
   ::close(fd);

   *pListening = result == 0 ||
                 connectErrno == EAGAIN ||
                 connectErrno == EWOULDBLOCK ||
                 connectErrno == EINPROGRESS;

   return Success();
}

// Identifies the file a local stream was bound to, so that its process can
// later tell whether the path still leads to its own socket, or to one that
// another process has bound there since.
struct LocalStreamIdentity
{
   dev_t device = 0;
   ino_t inode = 0;

   bool operator==(const LocalStreamIdentity& other) const
   {
      return device == other.device && inode == other.inode;
   }

   bool operator!=(const LocalStreamIdentity& other) const
   {
      return !(*this == other);
   }
};

inline Error getLocalStreamIdentity(const FilePath& localStreamPath,
                                    LocalStreamIdentity* pIdentity)
{
   struct stat info;
   if (::lstat(localStreamPath.getAbsolutePath().c_str(), &info) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("stream", localStreamPath);
      return error;
   }

   pIdentity->device = info.st_dev;
   pIdentity->inode = info.st_ino;
   return Success();
}

// Binds and listens on the local stream at localStreamPath, unless another
// process is already listening there: binding over its socket would leave
// that process listening on a path that no longer leads to it. In that case
// this fails with address_in_use and leaves the path alone. A socket that
// nobody listens on any more is replaced. On success, *pIdentity identifies
// the socket bound here.
//
// onClaimed, if given, runs once the socket is listening and before the
// claim is released, so that whatever it puts in place (e.g. a pid file)
// is there by the time a competing claimant learns that it lost. Its error,
// if any, is returned, with the socket left bound.
inline Error claimLocalStream(
   SocketAcceptorService<boost::asio::local::stream_protocol>& acceptorService,
   const core::FilePath& localStreamPath,
   core::FileMode fileMode,
   LocalStreamIdentity* pIdentity,
   const boost::function<Error()>& onClaimed = boost::function<Error()>())
{
   // Serialize the entire claim, including the first bind: a socket that
   // has been bound but is not listening yet also looks stale to a probe.
   // Keep this file after closing it. Unlinking it would let a new claimant
   // lock a different inode while another is still waiting on this one.
   FilePath lockPath(localStreamPath.getAbsolutePath() + ".lock");
   int lockFd = ::open(
      lockPath.getAbsolutePath().c_str(),
      O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK,
      S_IRUSR | S_IWUSR);
   if (lockFd == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("lock-file", lockPath);
      return error;
   }

   BOOST_SCOPE_EXIT(lockFd)
   {
      ::close(lockFd);
   }
   BOOST_SCOPE_EXIT_END

   // The stream directory may be shared by users. Do not follow symlinks
   // or lock a special file or a file belonging to another user.
   struct stat lockInfo;
   if (::fstat(lockFd, &lockInfo) == -1)
   {
      Error error = systemError(errno, ERROR_LOCATION);
      error.addProperty("lock-file", lockPath);
      return error;
   }
   if (!S_ISREG(lockInfo.st_mode) || lockInfo.st_uid != ::geteuid())
   {
      Error error = systemError(EACCES, ERROR_LOCATION);
      error.addProperty("lock-file", lockPath);
      error.addProperty("description",
                        "The session's lock file is not a regular file owned by "
                        "the current user; remove it and start the session again");
      return error;
   }

   while (::flock(lockFd, LOCK_EX) == -1)
   {
      if (errno != EINTR)
      {
         Error error = systemError(errno, ERROR_LOCATION);
         error.addProperty("lock-file", lockPath);
         return error;
      }
   }

   using boost::asio::local::stream_protocol;
   stream_protocol::endpoint endpoint(localStreamPath.getAbsolutePath());
   stream_protocol::acceptor& acceptor = acceptorService.acceptor();

   // bind without removing the path first, so that of two processes racing
   // to claim a missing path, one fails rather than replacing the other
   boost::system::error_code ec;
   acceptor.open(endpoint.protocol(), ec);
   if (!ec)
   {
      // a child that inherited the socket (e.g. one R started with system())
      // would keep it listening after we exit, so that the next process to
      // claim the path would take this dead session for a running one
      ::fcntl(acceptor.native_handle(), F_SETFD, FD_CLOEXEC);
      acceptor.bind(endpoint, ec);
   }

   if (ec == boost::asio::error::address_in_use)
   {
      bool listening = false;
      Error error = isLocalStreamListening(localStreamPath, &listening);
      if (error)
         return error;

      if (listening)
      {
         error = Error(ec, ERROR_LOCATION);
         error.addProperty("description", "Another process is already listening on this stream");
         error.addProperty("stream", localStreamPath);
         return error;
      }

      error = localStreamPath.removeIfExists();
      if (error)
         return error;

      // no other claimant can replace the path between the probe and bind
      acceptor.bind(endpoint, ec);
   }

   if (ec)
   {
      Error error(ec, ERROR_LOCATION);
      error.addProperty("stream", localStreamPath);
      return error;
   }

   // Record the identity and start listening before releasing the claim
   // lock, so the next claimant sees this socket as live.
   Error error = getLocalStreamIdentity(localStreamPath, pIdentity);
   if (error)
      return error;

   acceptor.listen(boost::asio::socket_base::max_listen_connections, ec);
   if (ec)
      return Error(ec, ERROR_LOCATION);

   error = localStreamPath.changeFileMode(fileMode);
   if (error)
      return error;

   if (onClaimed)
      return onClaimed();

   return Success();
}

} // namespace http
} // namespace core
} // namespace rstudio

#endif // CORE_HTTP_LOCAL_STREAM_SOCKET_UTILS_HPP
