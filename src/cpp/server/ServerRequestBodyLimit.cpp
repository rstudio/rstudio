/*
 * ServerRequestBodyLimit.cpp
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
 */

#include "ServerRequestBodyLimit.hpp"

#include <boost/make_shared.hpp>

#include <core/Log.hpp>
#include <core/http/Request.hpp>
#include <core/http/Response.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace server {

boost::shared_ptr<http::Response> unauthenticatedBodyRefusal(
   const http::Request& request,
   uintmax_t maxBytes,
   const SignedInCheck& isSignedIn)
{
   if (maxBytes == 0)
      return boost::shared_ptr<http::Response>();

   uintmax_t contentLength = request.contentLength();
   if (contentLength <= maxBytes)
      return boost::shared_ptr<http::Response>();

   if (isSignedIn(request))
      return boost::shared_ptr<http::Response>();

   WLOGF(
      "Refusing request with uri {}: its body of {} bytes is larger than the {} bytes allowed without signing in",
      request.uri(),
      contentLength,
      maxBytes);

   boost::shared_ptr<http::Response> pResponse = boost::make_shared<http::Response>();
   pResponse->setStatusCode(http::status::ContentTooLarge);
   return pResponse;
}

} // namespace server
} // namespace rstudio
