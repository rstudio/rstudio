/*
 * ScratchDir.hpp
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

#ifndef CORE_TESTS_SCRATCH_DIR_HPP
#define CORE_TESTS_SCRATCH_DIR_HPP

// Helpers for tests only; this header pulls in gtest.

#include <gtest/gtest.h>

#include <shared_core/FilePath.hpp>

namespace rstudio {
namespace core {
namespace tests {

// A new, empty directory to write test files into. The test removes it.
inline FilePath scratchDir()
{
   FilePath dir;
   EXPECT_FALSE(FilePath::tempFilePath(dir));
   EXPECT_FALSE(dir.ensureDirectory());
   return dir;
}

#ifdef _WIN32
// dir as reached through this machine's administrative share (C:/dir becomes
// //localhost/C$/dir). That is a network path served over SMB, so it behaves
// as a file server's share does without needing one. Empty when the share
// can't be reached (the process isn't an administrator, or the machine shares
// nothing); a test that needs it should skip then.
inline FilePath loopbackSharePath(const FilePath& dir)
{
   std::string path = dir.getAbsolutePath();
   if (path.size() < 3 || path[1] != ':' || path[2] != '/')
      return FilePath();

   FilePath sharePath("//localhost/" + path.substr(0, 1) + "$" + path.substr(2));
   if (!sharePath.isDirectory())
      return FilePath();

   return sharePath;
}
#endif

} // namespace tests
} // namespace core
} // namespace rstudio

#endif // CORE_TESTS_SCRATCH_DIR_HPP
