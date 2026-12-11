/*
 * SessionTrustOverlay.cpp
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
 * OVERLAY: rstudio ships a stub and Posit Workbench ships the implementation.
 * Signatures must match <SessionTrust.hpp>.
 *
 */

namespace rstudio {
namespace session {
namespace modules {
namespace trust {
namespace overlay {

bool trustDialogsEnabledByDefault()
{
   return false;
}

} // namespace overlay
} // namespace trust
} // namespace modules
} // namespace session
} // namespace rstudio
