/*
 * ServerRequestBodyLimit.hpp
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

#ifndef SERVER_REQUEST_BODY_LIMIT_HPP
#define SERVER_REQUEST_BODY_LIMIT_HPP

#include <cstdint>

#include <boost/function.hpp>
#include <boost/shared_ptr.hpp>

namespace rstudio {
namespace core {
namespace http {

class Request;
class Response;

} // namespace http
} // namespace core
} // namespace rstudio

namespace rstudio {
namespace server {

typedef boost::function<bool(const core::http::Request&)> SignedInCheck;

// The largest body, in bytes, accepted from a client that is not signed in.
// Deliberately not an option: a client that has to send more must present a
// credential that auth::handler::overlay::isRequestAuthenticated() accepts.
constexpr uintmax_t kMaxUnauthenticatedBodySize = 1024 * 1024;

// The response to send in place of reading the request's body, or null when
// the body may be read. A request is refused when it declares a body larger
// than kMaxUnauthenticatedBodySize and isSignedIn does not accept it. Only
// the request's headers are consulted, so this can be asked before any of the
// body has arrived.
//
// isSignedIn is called only for a body over the limit, so that the common
// small request does not pay for a second sign-in check.
boost::shared_ptr<core::http::Response> unauthenticatedBodyRefusal(
   const core::http::Request& request,
   const SignedInCheck& isSignedIn);

} // namespace server
} // namespace rstudio

#endif // SERVER_REQUEST_BODY_LIMIT_HPP
