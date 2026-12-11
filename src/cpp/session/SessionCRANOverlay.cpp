/*
 * SessionCRANOverlay.cpp
 *
 * Copyright (C) 2024 by Posit Software, PBC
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
 * Signatures must match <SessionCRANOverlay.hpp>.
 *
 */

#include "SessionCRANOverlay.hpp"

namespace rstudio {
namespace session {
namespace overlay {

static constexpr const char* kDefaultCRANMirror = "https://cran.rstudio.com/";

std::string getDefaultCRANMirror()
{
   return kDefaultCRANMirror;
}

std::string mapCRANMirrorUrl(const std::string& cranMirror)
{
   // No mapping required
   return cranMirror;
}

} // namespace overlay
} // namespace session
} // namespace rstudio
