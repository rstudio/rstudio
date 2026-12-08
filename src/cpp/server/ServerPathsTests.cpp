/*
 * ServerPathsTests.cpp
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

#include <core/http/LocalStreamSocketUtils.hpp>
#include <server/ServerPaths.hpp>

namespace rstudio {
namespace server {
namespace tests {

TEST(ServerPathsTest, OwnershipPassPreservesSessionClaimLock)
{
   FilePath serverData;
   ASSERT_FALSE(FilePath::tempFilePath(serverData));
   ASSERT_FALSE(serverData.removeIfExists());
   ASSERT_FALSE(serverData.ensureDirectory());
   BOOST_SCOPE_EXIT(&serverData)
   {
      serverData.removeIfExists();
   }
   BOOST_SCOPE_EXIT_END

   FilePath streamDir = serverData.completeChildPath(kSessionTmpDir);
   ASSERT_FALSE(streamDir.ensureDirectory());
   FilePath streamPath = streamDir.completeChildPath("user-d");
   FilePath lockPath(streamPath.getAbsolutePath() + ".lock");
   using boost::asio::local::stream_protocol;
   core::http::LocalStreamIdentity identity;
   {
      core::http::SocketAcceptorService<stream_protocol> service;
      ASSERT_FALSE(core::http::claimLocalStream(
         service,
         streamPath,
         FileMode::USER_READ_WRITE,
         &identity));
   }

   core::system::User user;
   ASSERT_FALSE(core::system::User::getCurrentUser(user));
   bool sawLock = false;
   bool chownLock = false;
   ASSERT_FALSE(serverData.changeOwnership(
      user,
      true,
      [&](int depth, const FilePath& file)
      {
         bool shouldChown = shouldChownServerDataFile(depth, file);
         if (file == lockPath)
         {
            sawLock = true;
            chownLock = shouldChown;
         }
         return shouldChown;
      }));
   EXPECT_TRUE(sawLock);
   EXPECT_FALSE(chownLock);

   // The ownership pass used on restart must leave the persistent lock
   // available to the next launch of the same user's session.
   core::http::SocketAcceptorService<stream_protocol> next;
   EXPECT_FALSE(core::http::claimLocalStream(
      next,
      streamPath,
      FileMode::USER_READ_WRITE,
      &identity));
}

TEST(ServerPathsTest, StreamDirsAreCreatedWritableByAllWithStickyBit)
{
   FilePath serverData;
   ASSERT_FALSE(FilePath::tempFilePath(serverData));
   ASSERT_FALSE(serverData.ensureDirectory());
   BOOST_SCOPE_EXIT(&serverData)
   {
      serverData.removeIfExists();
   }
   BOOST_SCOPE_EXIT_END

   // as rserver's umask leaves a new data directory: not for others to write
   mode_t readableByAll = S_IRWXU | S_IRGRP | S_IXGRP | S_IROTH | S_IXOTH;
   ASSERT_EQ(::chmod(serverData.getAbsolutePath().c_str(), readableByAll), 0);
   struct stat before;
   ASSERT_EQ(::stat(serverData.getAbsolutePath().c_str(), &before), 0);

   ASSERT_FALSE(initializeStreamDirs(serverData, boost::none));

   for (const char* streamDir : { kServerTmpDir, kSessionTmpDir })
   {
      struct stat info;
      std::string path = serverData.completeChildPath(streamDir).getAbsolutePath();
      ASSERT_EQ(::lstat(path.c_str(), &info), 0) << path;
      EXPECT_TRUE(S_ISDIR(info.st_mode)) << path;

      mode_t writableByAll = S_IRWXU | S_IRWXG | S_IRWXO;
      EXPECT_EQ(info.st_mode & (writableByAll | S_ISVTX), writableByAll | S_ISVTX) << path;
   }

   // opening serverDataDir to other users is left to the caller, afterwards
   struct stat after;
   ASSERT_EQ(::stat(serverData.getAbsolutePath().c_str(), &after), 0);
   EXPECT_EQ(after.st_mode, before.st_mode);
}

TEST(ServerPathsTest, DataDirWritableByAllGetsStickyBit)
{
   FilePath serverData;
   ASSERT_FALSE(FilePath::tempFilePath(serverData));
   ASSERT_FALSE(serverData.ensureDirectory());
   BOOST_SCOPE_EXIT(&serverData)
   {
      serverData.removeIfExists();
   }
   BOOST_SCOPE_EXIT_END

   mode_t writableByAll = S_IRWXU | S_IRWXG | S_IRWXO;
   ASSERT_EQ(::chmod(serverData.getAbsolutePath().c_str(), writableByAll), 0);

   ASSERT_FALSE(initializeStreamDirs(serverData, boost::none));

   struct stat info;
   ASSERT_EQ(::stat(serverData.getAbsolutePath().c_str(), &info), 0);
   EXPECT_EQ(info.st_mode & (writableByAll | S_ISVTX), writableByAll | S_ISVTX);
}

TEST(ServerPathsTest, StreamDirThatIsASymlinkIsRefused)
{
   FilePath serverData;
   ASSERT_FALSE(FilePath::tempFilePath(serverData));
   ASSERT_FALSE(serverData.ensureDirectory());
   BOOST_SCOPE_EXIT(&serverData)
   {
      serverData.removeIfExists();
   }
   BOOST_SCOPE_EXIT_END

   FilePath elsewhere = serverData.completeChildPath("elsewhere");
   ASSERT_FALSE(elsewhere.ensureDirectory());

   for (const char* streamDir : { kServerTmpDir, kSessionTmpDir })
   {
      std::string path = serverData.completeChildPath(streamDir).getAbsolutePath();
      ASSERT_EQ(::symlink(elsewhere.getAbsolutePath().c_str(), path.c_str()), 0) << path;

      EXPECT_TRUE(initializeStreamDirs(serverData, boost::none)) << path;

      ASSERT_EQ(::unlink(path.c_str()), 0) << path;
   }
}

} // namespace tests
} // namespace server
} // namespace rstudio
