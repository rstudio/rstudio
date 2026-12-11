/*
 * SessionOptionsOverlay.cpp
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
 * Signatures must match <session/SessionOptions.hpp>.
 *
 */

#include <session/SessionOptions.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {

void Options::addOverlayOptions(
                           boost::program_options::options_description* pOpt)
{
}

bool Options::validateOverlayOptions(std::string* pErrMsg, std::ostream& osWarnings)
{
   return true;
}

void Options::resolveOverlayOptions()
{
}

bool Options::allowOverlay() const
{
   return true;
}

bool Options::supportsDriversLicensing() const
{
   return !allowOverlay();
}

} // namespace session
} // namespace rstudio
