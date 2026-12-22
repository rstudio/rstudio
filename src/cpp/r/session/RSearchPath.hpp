/*
 * RSearchPath.hpp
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

#ifndef R_SESSION_SEARCH_PATH_HPP
#define R_SESSION_SEARCH_PATH_HPP

#include <vector>
#include <string>

// The saved global environment. Each format has a name of its own, so that a
// version of RStudio which can't read rws leaves that file alone instead of
// replacing it. We keep only the one saved last: if both exist, such a version
// has saved since (see state::setAsideSupersededEnvironment).
#define kEnvironmentFile "environment"
#define kRwsEnvironmentFile "environment.rws"

namespace rstudio {
namespace core {
   class Error;
   class FilePath;
}
}

namespace rstudio {
namespace r {
namespace session {
namespace search_path {

core::Error save(const core::FilePath& statePath);
core::Error saveGlobalEnvironment(const core::FilePath& statePath);
core::Error restore(
      const core::FilePath& statePath,
      const std::vector<std::string>& currentSearchPathList,
      bool isCompatibleSessionState = true);
   
} // namespace search_path
} // namespace session
} // namespace r
} // namespace rstudio

#endif // R_SESSION_SEARCH_PATH_HPP 

