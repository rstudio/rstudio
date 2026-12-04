/*
 * SessionPlumber.hpp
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

#ifndef SESSION_PLUMBER_HPP
#define SESSION_PLUMBER_HPP

#include <string>

#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace core {
   class Error;
   class FilePath;
}
}

namespace rstudio {
namespace session {
namespace modules {
namespace plumber {

enum class PlumberFileType
{
   PlumberNone,

   // a route file plumber can run (plumber2 shares most of its annotations,
   // so this includes plumber2 route files that use them)
   PlumberApi,

   // a plumber2 _server.yml, or a route file with annotations only plumber2
   // has: publishable as an API, but not something plumber can run
   Plumber2Api
};

// Classifies a document from its path and contents alone, so it also works
// for unsaved edits.
PlumberFileType getPlumberFileType(const core::FilePath& filePath,
                                   const std::string& contents);

// The directory to deploy when publishing the API that 'path' (a route file,
// a _server.yml, or a directory) belongs to: the file's own directory if it
// is publishable (see below), else the nearest directory above that has a
// _server.yml, else the file's own directory all the same. An error means
// that couldn't be determined.
core::Error plumberApiDir(const core::FilePath& path, core::FilePath* pApiDir);

// Whether 'apiDir' holds one of the files rsconnect needs to deploy a
// directory as an API. An error means that couldn't be determined.
core::Error isPublishablePlumberApiDir(const core::FilePath& apiDir, bool* pPublishable);

core::Error initialize();

} // namespace plumber
} // namespace modules
} // namespace session
} // namespace rstudio

#endif // SESSION_PLUMBER_HPP
