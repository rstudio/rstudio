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

#include <boost/shared_ptr.hpp>

#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace core {
   class Error;
   class FilePath;
   namespace r_util {
      class RSourceIndex;
   }
}
}
 
namespace rstudio {
namespace session {
namespace modules { 
namespace source {
   
core::Error clientInitDocuments(core::json::Array* pJsonDocs);

// the source document type for a file's extension, or an empty string when
// the extension does not map to a type the session defines
std::string documentTypeFromExtension(const core::FilePath& documentPath);

core::Error initialize();
                       
} // namespace source
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_SOURCE_HPP
