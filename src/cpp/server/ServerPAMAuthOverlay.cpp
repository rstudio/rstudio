/*
 * ServerPAMAuthOverlay.cpp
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
 * OVERLAY: rstudio ships a stub and Posit Workbench ships the implementation.
 * Signatures must match <ServerPAMAuthOverlay.hpp>.
 *
 */

#include "ServerPAMAuth.hpp"

#include <shared_core/Error.hpp>

namespace rstudio {
namespace server {
namespace pam_auth {

namespace overlay {

bool canSetSignInCookies()
{
   return true;
}

void onUserPasswordAvailable(const std::string& username,
                             const std::string& password)
{
}

void onUserPasswordUnavailable(const std::string& username,
                               bool signedOut)
{
}

core::Error initialize()
{
   return core::Success();
}

} // namespace overlay
} // namespace pam_auth
} // namespace server
} // namespace rstudio
