/*
 * SessionFiles.hpp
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

#ifndef SESSION_SESSION_FILES_HPP
#define SESSION_SESSION_FILES_HPP

#include <cstdint>
#include <string>

#include <core/http/UriHandler.hpp>

namespace rstudio {
namespace core {
   class Error;
   class FilePath;
namespace http {
   class Response;
}
namespace json {
   class JsonRpcResponse;
}
}
}
 
namespace rstudio {
namespace session {
namespace modules {      
namespace files {
   
bool isMonitoringDirectory(const core::FilePath& directory);

// the /upload handler, for driving it chunk by chunk from tests
bool handleFileUploadRequestForTesting(const core::http::Request& request,
                                       const std::string& formData,
                                       bool complete,
                                       const core::http::UriHandlerFunctionContinuation& cont);

// the /files/ and /export handlers, exposed for tests
void handleFilesRequestForTesting(const core::http::Request& request,
                                  core::http::Response* pResponse);
void handleFileExportRequestForTesting(const core::http::Request& request,
                                       core::http::Response* pResponse);

// write an /upload response (result or error) in the form FileUploadDialog
// can read; exposed for tests
core::Error setUploadJsonRpcResponse(const core::json::JsonRpcResponse& jsonRpcResponse,
                                     core::http::Response* pResponse);

// reject an upload of `fileSize` bytes over `byteLimit` (0 for no limit),
// writing the error to pResponse; exposed for tests
bool validateUploadedFileSize(uintmax_t fileSize,
                              uintmax_t byteLimit,
                              core::http::Response* pResponse);

core::Error initialize();
                       
} // namespace files
} // namespace handlers
} // namespace session
} // namespace rstudio

#endif // SESSION_SESSION_FILES_HPP
