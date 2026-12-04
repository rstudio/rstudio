/*
 * SessionSource.hpp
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

#ifndef SESSION_SOURCE_HPP
#define SESSION_SOURCE_HPP

#include <string>
#include <vector>

#include <boost/function.hpp>
#include <boost/shared_ptr.hpp>

#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace core {
   class Error;
   namespace r_util {
      class RSourceIndex;
   }
}
namespace session {
   class ClientEvent;
}
}
 
namespace rstudio {
namespace session {
namespace modules { 
namespace source {
   
core::Error clientInitDocuments(core::json::Array* pJsonDocs);

// Passes one file_edit event to emit for each path in openFiles (a comma-separated
// list, as in --open-files) that names a text file the user can view. The event
// lets the client choose the file type from the file name, as it does for a file
// opened from the Files pane. Other paths are skipped with a log warning.
void emitStartupFileEdits(const std::string& openFiles,
                          const boost::function<void(const ClientEvent&)>& emit);

core::Error initialize();
                       
} // namespace source
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_SOURCE_HPP
