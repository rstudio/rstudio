/*
 * ReloadableCertificate.hpp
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

#ifndef CORE_HTTP_RELOADABLE_CERTIFICATE_HPP
#define CORE_HTTP_RELOADABLE_CERTIFICATE_HPP

#include <memory>
#include <mutex>
#include <string>

#include <boost/noncopyable.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>

#include "BoostAsioSsl.hpp"

namespace rstudio::core::http::ssl {

struct CertificateInfo
{
   // One-line RFC 2253 form.
   std::string subject;
   // notBefore and notAfter are ISO 8601, UTC.
   std::string notBefore;
   std::string notAfter;
   // True when notBefore <= now < notAfter, the same bounds OpenSSL certificate verification uses.
   bool currentlyValid = false;
};

// Holds a certificate and private key that can be replaced while a server is running.
class ReloadableCertificate : boost::noncopyable
{
public:
   ReloadableCertificate();

   // Validates the pair in a scratch context; on success it becomes the current pair. On failure
   // the current pair is unchanged and the Error names the file and the OpenSSL reason.
   Error load(const FilePath& certFile, const FilePath& keyFile);

   // Installs a callback that serves the current pair on each new handshake; requires a prior
   // successful load(). The shared state outlives this object for as long as the context exists,
   // so later load() calls still reach it. Re-attaching this object is a no-op; attaching a
   // different one fails. attach() is not thread-safe: call before I/O threads use the context.
   Error attach(boost::asio::ssl::context& context);

   // Details of the current pair. Before the first successful load() this is a default
   // CertificateInfo (empty strings, currentlyValid false); a time that fails to parse is an
   // empty string. Safe to call from any thread, as is load().
   CertificateInfo info() const;

private:
   // Shared with every context this object is attached to.
   struct State
   {
      std::mutex mutex;
      // Scratch context holding the validated certificate, key and chain.
      std::shared_ptr<const boost::asio::ssl::context> current;
   };

   // SSL_CTX ex_data slot holding a heap-allocated std::shared_ptr<State>; freeSlot deletes it
   // when the SSL_CTX is freed.
   static int slotIndex();
   static void freeSlot(void* pParent, void* pPtr, CRYPTO_EX_DATA* pData, int index, long argl, void* pArgp);

   static int handshakeCallback(SSL* pSsl, void* pArg);

   std::shared_ptr<State> state_;
};

} // namespace rstudio::core::http::ssl

#endif // CORE_HTTP_RELOADABLE_CERTIFICATE_HPP
