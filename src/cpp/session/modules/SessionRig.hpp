/*
 * SessionRig.hpp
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

#ifndef SESSION_RIG_HPP
#define SESSION_RIG_HPP

#include <string>
#include <vector>

#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace core {
   class Error;
}
}

namespace rstudio {
namespace session {
namespace modules {
namespace rig {

// The version of R being installed, or "" when no installation is running.
std::string installInProgress();

// Whether the Install R dialog may ask for this version: major.minor or major.minor.patch.
bool isRequestedRVersion(const std::string& version);

// Whether the Install R dialog may ask for this build: "arm64", "x86_64", or "" for rig's default.
bool isRequestedArchitecture(const std::string& architecture);

// The arguments 'rig add' is run with to install R in user mode.
std::vector<std::string> rigAddArgs(const std::string& version, const std::string& architecture);

core::Error initialize();

} // namespace rig
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_RIG_HPP
