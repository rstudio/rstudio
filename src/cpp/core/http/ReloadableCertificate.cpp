/*
 * ReloadableCertificate.cpp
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

#include <core/http/ReloadableCertificate.hpp>

#include <cstdio>
#include <ctime>

#include <openssl/bio.h>
#include <openssl/err.h>
#include <openssl/opensslv.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>

#if OPENSSL_VERSION_NUMBER < 0x10101000L
#error "ReloadableCertificate requires OpenSSL 1.1.1 or later"
#endif

namespace rstudio::core::http::ssl {

namespace {

std::string formatAsn1Time(const ASN1_TIME* pTime)
{
   struct tm tmValue;
   if (pTime == nullptr || ASN1_TIME_to_tm(pTime, &tmValue) != 1)
   {
      ERR_clear_error();
      return std::string();
   }

   char buffer[32];
   if (std::strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &tmValue) == 0)
      return std::string();

   return buffer;
}

std::string formatSubject(X509* pCert)
{
   BIO* pBio = BIO_new(BIO_s_mem());
   if (pBio == nullptr)
   {
      ERR_clear_error();
      return std::string();
   }

   std::string result;
   if (X509_NAME_print_ex(pBio, X509_get_subject_name(pCert), 0, XN_FLAG_RFC2253) >= 0)
   {
      char* pData = nullptr;
      long length = BIO_get_mem_data(pBio, &pData);
      if (pData != nullptr && length > 0)
         result.assign(pData, static_cast<size_t>(length));
   }
   else
   {
      ERR_clear_error();
   }

   BIO_free(pBio);
   return result;
}

// Builds an Error from the oldest OpenSSL error on this thread and clears the queue. An empty
// queue yields protocol_error, so a failed call never reads as Success.
Error opensslError(const std::string& message, const ErrorLocation& location)
{
   unsigned long code = ERR_get_error();
   ERR_clear_error();

   if (code == 0)
      return systemError(boost::system::errc::protocol_error, message, location);

   boost::system::error_code ec;
#if OPENSSL_VERSION_NUMBER >= 0x30000000L
   bool isSystemError = ERR_SYSTEM_ERROR(code);
#else
   bool isSystemError = ERR_GET_LIB(code) == ERR_LIB_SYS;
#endif
   if (isSystemError)
      ec = boost::system::error_code(ERR_GET_REASON(code), boost::system::system_category());
   else
      ec = boost::system::error_code(static_cast<int>(code), boost::asio::error::get_ssl_category());

   return Error(ec, message + ": " + ec.message(), location);
}

Error loadError(const std::string& message, const FilePath& file, const ErrorLocation& location)
{
   Error error = opensslError(message, location);
   error.addProperty("path", file);
   return error;
}

// Copies the certificate, key and chain of pSource into pTarget.
Error installPair(SSL_CTX* pSource, SSL_CTX* pTarget)
{
   STACK_OF(X509)* pChain = nullptr;
   if (SSL_CTX_use_certificate(pTarget, SSL_CTX_get0_certificate(pSource)) != 1 ||
       SSL_CTX_use_PrivateKey(pTarget, SSL_CTX_get0_privatekey(pSource)) != 1 ||
       SSL_CTX_get0_chain_certs(pSource, &pChain) != 1 ||
       SSL_CTX_set1_chain(pTarget, pChain) != 1)
   {
      return opensslError("Failed to install TLS certificate", ERROR_LOCATION);
   }
   return Success();
}

} // anonymous namespace

ReloadableCertificate::ReloadableCertificate()
   : state_(std::make_shared<State>())
{
}

int ReloadableCertificate::slotIndex()
{
   static const int s_index = SSL_CTX_get_ex_new_index(0, nullptr, nullptr, nullptr, freeSlot);
   return s_index;
}

void ReloadableCertificate::freeSlot(void*, void* pPtr, CRYPTO_EX_DATA*, int, long, void*)
{
   delete static_cast<std::shared_ptr<State>*>(pPtr);
}

Error ReloadableCertificate::load(const FilePath& certFile, const FilePath& keyFile)
{
   auto scratch = std::make_shared<boost::asio::ssl::context>(boost::asio::ssl::context::sslv23);
   scratch->set_options(boost::asio::ssl::context::default_workarounds |
                        boost::asio::ssl::context::no_sslv2 |
                        boost::asio::ssl::context::single_dh_use);

   // An encrypted key fails immediately instead of OpenSSL prompting on the terminal.
   scratch->set_password_callback(
      [](std::size_t, boost::asio::ssl::context::password_purpose) { return std::string(); });

   ERR_clear_error();
   SSL_CTX* pScratch = scratch->native_handle();
   const std::string certPath = certFile.getAbsolutePath();
   const std::string keyPath = keyFile.getAbsolutePath();

   if (SSL_CTX_use_certificate_chain_file(pScratch, certPath.c_str()) != 1)
      return loadError("Failed to load TLS certificate '" + certPath + "'", certFile, ERROR_LOCATION);

   if (SSL_CTX_use_PrivateKey_file(pScratch, keyPath.c_str(), SSL_FILETYPE_PEM) != 1)
      return loadError("Failed to load TLS private key '" + keyPath + "'", keyFile, ERROR_LOCATION);

   if (SSL_CTX_check_private_key(pScratch) != 1)
   {
      return loadError("TLS private key '" + keyPath + "' does not match certificate '" + certPath + "'",
                       keyFile,
                       ERROR_LOCATION);
   }

   std::shared_ptr<const boost::asio::ssl::context> validated = scratch;
   {
      std::lock_guard<std::mutex> lock(state_->mutex);
      state_->current = std::move(validated);
   }

   return Success();
}

Error ReloadableCertificate::attach(boost::asio::ssl::context& context)
{
   ERR_clear_error();

   std::shared_ptr<const boost::asio::ssl::context> current;
   {
      std::lock_guard<std::mutex> lock(state_->mutex);
      current = state_->current;
   }

   if (!current)
      return systemError(boost::system::errc::invalid_argument,
                         "No TLS certificate has been loaded",
                         ERROR_LOCATION);

   int index = slotIndex();
   if (index < 0)
      return opensslError("Failed to allocate TLS context data index", ERROR_LOCATION);

   SSL_CTX* pContext = context.native_handle();
   auto* pExisting = static_cast<std::shared_ptr<State>*>(SSL_CTX_get_ex_data(pContext, index));
   if (pExisting != nullptr)
   {
      if (*pExisting == state_)
         return Success();

      return systemError(boost::system::errc::invalid_argument,
                         "TLS context already serves a different reloadable certificate",
                         ERROR_LOCATION);
   }

   // native_handle() has no const overload; the validated SSL_CTX is only ever read.
   Error error = installPair(const_cast<boost::asio::ssl::context&>(*current).native_handle(), pContext);
   if (error)
      return error;

   auto* pSlot = new std::shared_ptr<State>(state_);
   if (SSL_CTX_set_ex_data(pContext, index, pSlot) != 1)
   {
      delete pSlot;
      return opensslError("Failed to attach TLS certificate state", ERROR_LOCATION);
   }

   SSL_CTX_set_cert_cb(pContext, handshakeCallback, pSlot);
   return Success();
}

int ReloadableCertificate::handshakeCallback(SSL* pSsl, void* pArg)
{
   // pArg is the ex_data slot of this SSL's SSL_CTX, which the SSL keeps alive for this call.
   State& state = **static_cast<std::shared_ptr<State>*>(pArg);

   std::shared_ptr<const boost::asio::ssl::context> current;
   {
      std::lock_guard<std::mutex> lock(state.mutex);
      current = state.current;
   }

   // Unreachable after attach(), which requires a loaded pair; would leave the SSL_CTX's own
   // certificate in place.
   if (!current)
      return 1;

   SSL_CTX* pSource = const_cast<boost::asio::ssl::context&>(*current).native_handle();

   // The SSL starts with the SSL_CTX's pairs, one per key type; clear them so an older pair of
   // another key type can't be selected.
   SSL_certs_clear(pSsl);

   STACK_OF(X509)* pChain = nullptr;
   if (SSL_use_certificate(pSsl, SSL_CTX_get0_certificate(pSource)) != 1 ||
       SSL_use_PrivateKey(pSsl, SSL_CTX_get0_privatekey(pSource)) != 1 ||
       SSL_CTX_get0_chain_certs(pSource, &pChain) != 1 ||
       SSL_set1_chain(pSsl, pChain) != 1)
   {
      return 0;
   }

   return 1;
}

CertificateInfo ReloadableCertificate::info() const
{
   std::shared_ptr<const boost::asio::ssl::context> current;
   {
      std::lock_guard<std::mutex> lock(state_->mutex);
      current = state_->current;
   }

   CertificateInfo result;
   if (!current)
      return result;

   auto* pContext = const_cast<boost::asio::ssl::context&>(*current).native_handle();
   X509* pCert = SSL_CTX_get0_certificate(pContext);
   if (pCert == nullptr)
      return result;

   result.subject = formatSubject(pCert);
   result.notBefore = formatAsn1Time(X509_get0_notBefore(pCert));
   result.notAfter = formatAsn1Time(X509_get0_notAfter(pCert));
   // X509_cmp_time returns 0 when the time cannot be parsed, which counts as not valid.
   result.currentlyValid = X509_cmp_time(X509_get0_notBefore(pCert), nullptr) < 0 &&
                           X509_cmp_time(X509_get0_notAfter(pCert), nullptr) > 0;
   return result;
}

} // namespace rstudio::core::http::ssl
