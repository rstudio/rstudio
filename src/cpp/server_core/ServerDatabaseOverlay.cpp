/*
 * ServerDatabaseOverlay.cpp
 *
 * Copyright (C) 2025 by Posit Software, PBC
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
 * Signatures must match <server_core/ServerDatabaseOverlay.hpp>.
 *
 */

#include <server_core/ServerDatabaseOverlay.hpp>

namespace rstudio {
namespace server_core {
namespace database {
namespace overlay {

using namespace core;
using namespace core::database;

core::Error execute(const std::string& databaseConfigFile,
                    const boost::optional<core::system::User>& databaseFileUser,
                    std::string_view command)
{
   return Success();
}

std::string getDefaultDatabaseName()
{
   return kDefaultOpenSourceDatabaseName;
}

} // namespace overlay
} // namespace database
} // namespace server_core
} // namespace rstudio
