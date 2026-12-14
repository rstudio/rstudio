/*
 * SslAsyncServer.hpp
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

#ifndef CORE_HTTP_SSL_ASYNC_SERVER_HPP
#define CORE_HTTP_SSL_ASYNC_SERVER_HPP

#include <boost/asio/io_context.hpp>
#include <boost/asio/ssl.hpp>
#include <boost/shared_ptr.hpp>

#include <shared_core/FilePath.hpp>
#include <core/http/AsyncServerImpl.hpp>
#include <core/http/ReloadableCertificate.hpp>
#include <core/http/TcpIpSocketUtils.hpp>

namespace rstudio {
namespace core {
namespace http {

class SslAsyncServer : public AsyncServerImpl<boost::asio::ip::tcp>
{
public:

   SslAsyncServer(const std::string& serverName,
                  const std::string& baseUri = std::string(),
                  bool disableOriginCheck = true,
                  const std::vector<boost::regex>& allowedOrigins = std::vector<boost::regex>(),
                  const Headers& additionalHeaders = Headers(),
                  int statsMonitorSeconds = 0,
                  const boost::shared_ptr<AsyncServerStatsProvider> statsProvider = boost::shared_ptr<AsyncServerStatsProvider>())
      : AsyncServerImpl(serverName, baseUri, disableOriginCheck, allowedOrigins, additionalHeaders, statsMonitorSeconds, statsProvider)
   {
   }
   
   Error init(const std::string& address,
              const std::string& port,
              const FilePath& certFile,
              const FilePath& keyFile)
   {
      if (!certFile.exists())
      {
         return systemError(boost::system::errc::no_such_file_or_directory,
                            "Certificate file does not exist",
                            ERROR_LOCATION);
      }

      if (!keyFile.exists())
      {
         return systemError(boost::system::errc::no_such_file_or_directory,
                            "Key file does not exist",
                            ERROR_LOCATION);
      }

      boost::shared_ptr<boost::asio::ssl::context> context(
               new boost::asio::ssl::context(boost::asio::ssl::context::sslv23));
      context->set_options(boost::asio::ssl::context::default_workarounds |
                           boost::asio::ssl::context::no_sslv2 |
                           boost::asio::ssl::context::single_dh_use);

      boost::shared_ptr<ssl::ReloadableCertificate> certificate(new ssl::ReloadableCertificate());
      Error error = certificate->load(certFile, keyFile);
      if (error)
         return error;

      error = certificate->attach(*context);
      if (error)
         return error;

      setSslContext(context);

      error = initTcpIpAcceptor(acceptorService(), address, port);
      if (error)
         return error;

      certificate_ = certificate;
      certFile_ = certFile;
      keyFile_ = keyFile;
      return Success();
   }

   // Re-reads the certificate and key paths given to init(). New connections use the new pair,
   // except clients that resume an earlier session; open connections keep the pair they
   // negotiated. On failure the current pair stays in use.
   Error reloadCertificate()
   {
      if (!certificate_)
      {
         return systemError(boost::system::errc::operation_not_permitted,
                            "TLS certificate cannot be reloaded before the server is initialized",
                            ERROR_LOCATION);
      }

      return certificate_->load(certFile_, keyFile_);
   }

   // Details of the pair currently served; empty before init().
   ssl::CertificateInfo certificateInfo() const
   {
      if (!certificate_)
         return ssl::CertificateInfo();

      return certificate_->info();
   }

private:
   boost::shared_ptr<ssl::ReloadableCertificate> certificate_;
   FilePath certFile_;
   FilePath keyFile_;
};

} // namespace http
} // namespace core
} // namespace rstudio

#endif // CORE_HTTP_SSL_ASYNC_SERVER_HPP



