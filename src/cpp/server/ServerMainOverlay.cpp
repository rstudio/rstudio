/*
 * ServerMainOverlay.cpp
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
 * Signatures must match the overlay namespace in ServerMain.cpp.
 *
 */

#include <shared_core/Error.hpp>
#include <set>
#include <ostream>

#include <boost/shared_ptr.hpp>

#include <core/Database.hpp>
#include <core/system/System.hpp>

#include <server/ServerOptions.hpp>
#include <server/ServerSetupDbOverlay.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace server {
namespace overlay {

Error initialize(const boost::optional<system::User>& serverUser)
{
   return Success();
}

Error startup()
{
   return Success();
}

Error reloadConfiguration()
{
   return Success();
}

void startShutdown()
{
}

std::set<std::string> interruptProcs()
{
   return std::set<std::string>();
}

void addProcsToShutdown(std::vector<core::system::ProcessInfo> *pChildren)
{
}

void shutdown()
{
}

bool requireLocalR()
{
   return true;
}

bool isLoadBalanced()
{
   return false;
}

// OSS no-op stub for the extended --check-config overlay hook.
// Pro builds override this to run database-connectivity and license checks.
Error checkConfig(const Options& /*options*/, std::ostream& /*out*/, bool* pPassed)
{
   *pPassed = true;
   return Success();
}

// OSS no-op stub for the extended --setup-db overlay hook.
// Pro builds override this to set up the audit database, reusing the master
// connection ServerMain's --setup-db dispatch already opened. flags is ignored
// here since the stub provisions nothing; a real override applies it the way
// server::setupDb() does and must write a [FAIL] line before reporting
// *pPassed = false. See the declaration in ServerMain.cpp for the full
// contract.
Error setupDb(const SetupDbOverlayFlags& /*flags*/,
              boost::shared_ptr<core::database::IConnection> /*pMasterConnection*/,
              const core::database::PostgresqlConnectionOptions& /*masterConnectionOptions*/,
              std::ostream& /*out*/,
              bool* pPassed)
{
   *pPassed = true;
   return Success();
}

} // namespace overlay
} // namespace server
} // namespace rstudio
