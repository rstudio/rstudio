/*
 * FileUtils.hpp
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

#ifndef CORE_FILEUTILS_HPP
#define CORE_FILEUTILS_HPP

#include <string>
#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

namespace rstudio {
namespace core {
namespace file_utils {

std::string shortPathName(const std::string& string);

// Expands a path to its long (non-8.3) form. Returns the path unchanged if it
// does not exist or cannot be expanded, and is a no-op off Windows.
std::string longPathName(const std::string& path);

FilePath uniqueFilePath(const core::FilePath& parent,
                        const std::string& prefix = "",
                        const std::string& extension = "");

// Returns path if nothing exists there; otherwise the first of path-2, path-3,
// ... (the number is appended to the file name) where nothing exists.
FilePath firstUnusedPath(const FilePath& path);

std::string readFile(const core::FilePath& filePath);
Error writeFile(const FilePath& filePath, const std::string& content);

#ifdef _WIN32
bool isWindowsReservedName(const std::string& name);
#endif

// The next directory for a search that walks up through parent directories.
// This is dir.getParent(), except that the root of a Windows UNC share
// (//server/share), and the server above it, get an empty path: nothing above
// a share can be stat'ed, and each attempt is a failed round trip to the
// server. Off Windows a path that starts with two slashes is an ordinary
// local one.
FilePath parentForUpwardSearch(const FilePath& dir);

Error copyDirectory(const FilePath& sourceDirectory,
                    const FilePath& targetDirectory);

bool isDirectoryWriteable(const FilePath& directory);

} // namespace file_utils
} // namespace core
} // namespace rstudio

#endif // CORE_FILEUTILS_HPP
