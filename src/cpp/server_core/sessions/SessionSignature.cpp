/*
 * SessionSignature.cpp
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

#include <functional>

#include <shared_core/Error.hpp>
#include <core/http/HeaderCookieConstants.hpp>
#include <core/http/Util.hpp>
#include <core/system/Crypto.hpp>

#include <server_core/sessions/SessionSignature.hpp>

namespace rstudio {
namespace server_core {
namespace sessions {

using namespace core;
using namespace core::system;

// redefinition here so we do not have to include session constants
#define kRStudioSystemUserIdentity      "X-RStudioSystemUserIdentity"
#define kRStudioUserIdentityDisplay     "X-RStudioUserIdentity"

namespace {

typedef std::function<Error(const std::string& payload, std::string* pSignature)> SignFunction;
typedef std::function<Error(const std::string& payload, const std::string& signature)> VerifyFunction;

Error hmacSign(const std::string& secret,
               const std::string& payload,
               std::string* pSignature)
{
   // anyone can compute a MAC under an empty key, so it authenticates nobody
   if (secret.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                         "No secret available for request signature",
                         ERROR_LOCATION);
   }

   std::vector<unsigned char> hmac;
   Error error = crypto::HMAC_SHA2(payload, secret, &hmac);
   if (error)
      return error;

   pSignature->assign(hmac.begin(), hmac.end());
   return Success();
}

Error hmacVerify(const std::string& secret,
                 const std::string& payload,
                 const std::string& signature)
{
   std::string expected;
   Error error = hmacSign(secret, payload, &expected);
   if (error)
      return error;

   if (!crypto::constantTimeEquals(signature, expected))
   {
      return systemError(boost::system::errc::permission_denied,
                         "Request signature does not match",
                         ERROR_LOCATION);
   }

   return Success();
}

// payloadPrefix is what the signature covers ahead of the date and the body
Error signRequestPayload(const SignFunction& sign,
                         const std::string& payloadPrefix,
                         http::Request& request)
{
   // including the date in message signatures prevents replay attacks, so it
   // has to be the time of signing
   std::string date = http::util::httpDate();
   request.setHeader("Date", date);

   std::string payload = payloadPrefix + date + "\n" + request.body();

   // calculate message signature
   std::string signature;
   Error error = sign(payload, &signature);
   if (error)
      return error;

   // base-64 encode the signature so it can be put on the HTTP request
   std::vector<unsigned char> signatureData;
   std::copy(signature.begin(), signature.end(), std::back_inserter(signatureData));

   std::string signatureHeader;
   error = crypto::base64Encode(signatureData, signatureHeader);
   if (error)
      return error;

   // stamp signature on the request
   request.setHeader(kRStudioMessageSignature, signatureHeader);
   return Success();
}

Error signRequestForUser(const SignFunction& sign,
                         const std::string& username,
                         http::Request& request)
{
   if (username.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                         "No user specified",
                         ERROR_LOCATION);
   }

   // a session looks for the signed name in the identity headers, and the
   // display identity can be a different name under proxied authentication
   request.setHeader(kRStudioSystemUserIdentity, username);

   return signRequestPayload(sign, username + "\n", request);
}

Error verifyRequestSignatureWith(const VerifyFunction& verify,
                                 const std::string& expectedUser,
                                 const http::Request& request,
                                 bool includeUsername)
{
   // get signature from request
   std::string signature = request.headerValue(kRStudioMessageSignature);
   if (signature.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                        "No signature specified on request",
                         ERROR_LOCATION);
   }

   // base-64 decode the signature included on the request
   // it is encoded to allow transmission of the binary payload over HTTP
   std::vector<unsigned char> decoded;
   Error error = core::system::crypto::base64Decode(signature, decoded);
   if (error)
      return error;

   // construct a string representation of the decoded data
   std::string decodedSignature(decoded.begin(), decoded.end());

   // get date from signature - used in signature calculation
   // to prevent replay attacks
   std::string date = request.headerValue("Date");
   if (date.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                        "No date specified on request",
                         ERROR_LOCATION);
   }

   // ensure that the date is actually valid - ensures attacker doesn't supply a phoney date that
   // wraps to the desired value or somehow exploits the system
   if (!core::http::util::isValidDate(date))
   {
      return systemError(boost::system::errc::permission_denied,
                        "Invalid date specified on request",
                         ERROR_LOCATION);
   }

   // ensure that the request is not stale - if it is, fail out as it could be a replay attack
   boost::posix_time::ptime now = boost::posix_time::second_clock::universal_time();
   boost::posix_time::time_duration timeDelta = now - http::util::parseHttpDate(date);
   if (abs(timeDelta.total_seconds()) > 60)
   {
      return systemError(boost::system::errc::permission_denied,
                        "Received stale message with date " + date,
                         ERROR_LOCATION);
   }

   // get username from request -
   // we allow either of the display username or the system username to match for signing requests
   // which is handy when proxied auth is in use as the two identifiers are used in different circumstances
   std::string username;
   std::string systemUsername = request.headerValue(kRStudioSystemUserIdentity);
   std::string displayUsername = request.headerValue(kRStudioUserIdentityDisplay);
   if (includeUsername && systemUsername.empty() && displayUsername.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                        "No username specified on request",
                         ERROR_LOCATION);
   }

   // ensure the user matches who we expect it to
   if (!expectedUser.empty())
   {
      if (systemUsername == expectedUser)
      {
         username = systemUsername;
      }
      else if (displayUsername == expectedUser)
      {
         username = displayUsername;
      }
      else
      {
         std::string username;
         if (!systemUsername.empty())
         {
            username += systemUsername;
            if (displayUsername != systemUsername && !displayUsername.empty())
               username += "/" + displayUsername;
         }
         else if (!displayUsername.empty())
            username = displayUsername;

         return systemError(boost::system::errc::permission_denied,
                           "Request from invalid user " + username +
                               ", expected " + expectedUser,
                            ERROR_LOCATION);
      }
   }

   // calculate expected signature
   if (!expectedUser.empty() || !includeUsername)
   {
      // we have a specific user we are expecting or usernames are not present on the signature
      // thus, we only need to validate 0 or 1 usernames
      std::string payload = includeUsername ? username + "\n" : std::string();
      payload += (date + "\n" + request.body());

      error = verify(payload, decodedSignature);
      if (error)
         return error;
   }
   else
   {
      // we don't have a specific user to validate the signature against - it could be
      // either the system username or the display username, so try both
      std::string payload1 = systemUsername + "\n" + date + "\n" + request.body();
      std::string payload2 = displayUsername + "\n" + date + "\n" + request.body();

      error = verify(payload1, decodedSignature);
      if (error)
      {
         error = verify(payload2, decodedSignature);
         if (error)
            return error;
      }
   }

   return Success();
}

} // anonymous namespace

Error signRequest(const std::string& rsaPrivateKey,
                  const std::string& username,
                  http::Request& request)
{
   return signRequestForUser(
      [&](const std::string& payload, std::string* pSignature) {
         return crypto::rsaSign(payload, rsaPrivateKey, pSignature);
      },
      username,
      request);
}

Error signRequestWithoutUser(const std::string& rsaPrivateKey,
                             http::Request& request)
{
   return signRequestPayload(
      [&](const std::string& payload, std::string* pSignature) {
         return crypto::rsaSign(payload, rsaPrivateKey, pSignature);
      },
      std::string(),
      request);
}

Error verifyRequestSignature(const std::string& rsaPublicKey,
                             const http::Request& request,
                             bool includeUsername)
{
   return verifyRequestSignature(rsaPublicKey, std::string(), request, includeUsername);
}

Error verifyRequestSignature(const std::string& rsaPublicKey,
                             const std::string& expectedUser,
                             const http::Request& request,
                             bool includeUsername)
{
   return verifyRequestSignatureWith(
      [&](const std::string& payload, const std::string& signature) {
         return crypto::rsaVerify(payload, signature, rsaPublicKey);
      },
      expectedUser,
      request,
      includeUsername);
}

Error signRequestWithSecret(const std::string& secret,
                            const std::string& username,
                            http::Request& request)
{
   return signRequestForUser(
      [&](const std::string& payload, std::string* pSignature) {
         return hmacSign(secret, payload, pSignature);
      },
      username,
      request);
}

Error verifyRequestSignatureWithSecret(const std::string& secret,
                                       const std::string& expectedUser,
                                       const http::Request& request)
{
   return verifyRequestSignatureWith(
      [&](const std::string& payload, const std::string& signature) {
         return hmacVerify(secret, payload, signature);
      },
      expectedUser,
      request,
      true);
}

Error verifySessionRequestSignature(const std::string& rsaPublicKey,
                                    const std::string& postbackSecret,
                                    const std::string& expectedUser,
                                    const http::Request& request)
{
   if (request.headerValue(kSessionPostbackHeader) == "1")
      return verifyRequestSignatureWithSecret(postbackSecret, expectedUser, request);

   return verifyRequestSignature(rsaPublicKey, expectedUser, request);
}

Error signCSRFBypass(const std::string& rsaPrivateKey,
                     http::Request& request)
{
   std::string bypassInfo = request.headerValue(kCSRFBypassHeader);
   if (bypassInfo.empty())
      return Success();

   std::string signature;
   Error error = crypto::rsaSign(bypassInfo, rsaPrivateKey, &signature);
   if (error)
      return error;

   std::vector<unsigned char> signatureData(signature.begin(), signature.end());
   std::string signatureHeader;
   error = crypto::base64Encode(signatureData, signatureHeader);
   if (error)
      return error;

   request.setHeader(kCSRFBypassSigHeader, signatureHeader);
   return Success();
}

Error verifyCSRFBypass(const std::string& rsaPublicKey,
                       const http::Request& request,
                       std::string* pBypassInfo)
{
   std::string bypassInfo = request.headerValue(kCSRFBypassHeader);
   std::string bypassSig = request.headerValue(kCSRFBypassSigHeader);
   if (bypassInfo.empty() || bypassSig.empty())
   {
      return systemError(boost::system::errc::permission_denied,
                         "Missing CSRF bypass headers",
                         ERROR_LOCATION);
   }

   std::vector<unsigned char> decoded;
   Error error = crypto::base64Decode(bypassSig, decoded);
   if (error)
      return error;

   std::string decodedSignature(decoded.begin(), decoded.end());
   error = crypto::rsaVerify(bypassInfo, decodedSignature, rsaPublicKey);
   if (error)
      return error;

   *pBypassInfo = bypassInfo;
   return Success();
}

} // namespace sessions
} // namespace server_core
} // namespace rstudio

