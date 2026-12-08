/*
 * SessionRSConnect.hpp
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

#ifndef SESSION_RSCONNECT_HPP
#define SESSION_RSCONNECT_HPP

#include <string>

namespace rstudio {
namespace core {
   class Error;
namespace json {
   class Value;
}
}
}
 
namespace rstudio {
namespace session {
namespace modules { 
namespace rsconnect {

// The deployment records of the content at 'sourcePath' (an aliased path),
// as the get_rsconnect_deployments RPC returns them: always an array.
core::Error deployments(const std::string& sourcePath,
                        const std::string& rpubsUploadId,
                        core::json::Value* pDeployments);

core::Error initialize();
                       
} // namespace rsconnect
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_RSCONNECT_HPP
