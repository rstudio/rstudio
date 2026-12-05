/*
 * SessionSignature.hpp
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

#ifndef SERVER_CORE_SESSION_SIGNATURE_HPP
#define SERVER_CORE_SESSION_SIGNATURE_HPP

#include <shared_core/Error.hpp>
#include <core/http/Request.hpp>

#define kRStudioMessageSignature          "X-RS-Message-Signature"

namespace rstudio {
namespace server_core {
namespace sessions {

// Signs a request to a session that username owns, and names that user in the
// X-RStudioSystemUserIdentity header. Neither the username nor the date is
// read from the request: one forwarded for a client still carries that
// client's headers (rstudio-pro#13876).
core::Error signRequest(const std::string& rsaPrivateKey,
                        const std::string& username,
                        core::http::Request& request);

// Signs a request that names no user, such as one to the Job Launcher.
core::Error signRequestWithoutUser(const std::string& rsaPrivateKey,
                                   core::http::Request& request);

core::Error verifyRequestSignature(const std::string& rsaPublicKey,
                                   const core::http::Request& request,
                                   bool includeUsername = true);

core::Error verifyRequestSignature(const std::string& rsaPublicKey,
                                   const std::string& expectedUser,
                                   const core::http::Request& request,
                                   bool includeUsername = true);

// The same signature, made and checked with one secret that both ends hold
// (HMAC-SHA256) in place of a key pair. For a sender that could read the
// receiver's private key anyway, as a session's own child processes can. The
// username is named as signRequest names it. An empty expectedUser accepts
// either username header, and an empty secret signs and verifies nothing.
core::Error signRequestWithSecret(const std::string& secret,
                                  const std::string& username,
                                  core::http::Request& request);

core::Error verifyRequestSignatureWithSecret(const std::string& secret,
                                             const std::string& expectedUser,
                                             const core::http::Request& request);

// Verifies a request that reached a session: one marked as the session's own
// (kSessionPostbackHeader set to "1", as sendSessionRequest does) against the
// session's postback secret, and any other against rserver's public key. The marker is the sender's claim, so
// neither credential is ever tried in place of the other.
core::Error verifySessionRequestSignature(const std::string& rsaPublicKey,
                                          const std::string& postbackSecret,
                                          const std::string& expectedUser,
                                          const core::http::Request& request);

// Signs the X-RS-CSRF-Bypass header value and sets X-RS-CSRF-Bypass-Sig on the request.
// No-op if X-RS-CSRF-Bypass is not present.
core::Error signCSRFBypass(const std::string& rsaPrivateKey,
                           core::http::Request& request);

// Verifies the X-RS-CSRF-Bypass signature. Returns Success and sets pBypassInfo
// if valid. Returns an error if the header is missing or the signature is invalid.
core::Error verifyCSRFBypass(const std::string& rsaPublicKey,
                             const core::http::Request& request,
                             std::string* pBypassInfo);

} // namespace sessions
} // namespace server_core
} // namespace rstudio

#endif // SERVER_CORE_SESSION_SIGNATURE_HPP
