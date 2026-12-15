/*
 * ReloadableCertificateTests.cpp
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

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <boost/asio/connect.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/read_until.hpp>
#include <boost/asio/streambuf.hpp>
#include <boost/asio/write.hpp>

#include <openssl/bio.h>
#include <openssl/evp.h>
#include <openssl/opensslv.h>
#include <openssl/pem.h>
#include <openssl/rsa.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>

#include <core/FileSerializer.hpp>
#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/http/SslAsyncServer.hpp>
#include <core/system/Crypto.hpp>

#include <gtest/gtest.h>

namespace rstudio::core::http::ssl::tests {

namespace {

struct PemPair
{
   FilePath cert;
   FilePath key;
};

// RSA 2048 key, or a P-256 key when ec is true.
EVP_PKEY* generateKey(bool ec = false)
{
   EVP_PKEY_CTX* pKeyCtx = EVP_PKEY_CTX_new_id(ec ? EVP_PKEY_EC : EVP_PKEY_RSA, nullptr);
   if (pKeyCtx == nullptr)
      return nullptr;
   EVP_PKEY* pKey = nullptr;
   bool ok = EVP_PKEY_keygen_init(pKeyCtx) == 1;
   if (ok)
   {
      ok = ec ? EVP_PKEY_CTX_set_ec_paramgen_curve_nid(pKeyCtx, NID_X9_62_prime256v1) == 1
              : EVP_PKEY_CTX_set_rsa_keygen_bits(pKeyCtx, 2048) == 1;
   }
   if (!ok || EVP_PKEY_keygen(pKeyCtx, &pKey) != 1)
      pKey = nullptr;
   EVP_PKEY_CTX_free(pKeyCtx);
   return pKey;
}

// Certificate for pKey with the given CN, signed by pIssuer/pIssuerKey (self-signed when pIssuer
// is null). Offsets are seconds from now. The caller frees the result.
X509* makeCert(const std::string& name,
               EVP_PKEY* pKey,
               X509* pIssuer,
               EVP_PKEY* pIssuerKey,
               long notBeforeOffset,
               long notAfterOffset,
               bool isCa)
{
   X509* pCert = X509_new();
   if (pCert == nullptr)
      return nullptr;
   X509_set_version(pCert, 2);
   ASN1_INTEGER_set(X509_get_serialNumber(pCert), 1);
   X509_gmtime_adj(X509_getm_notBefore(pCert), notBeforeOffset);
   X509_gmtime_adj(X509_getm_notAfter(pCert), notAfterOffset);
   X509_set_pubkey(pCert, pKey);
   // OpenSSL 4 returns a const subject name, so build the name and install it.
   X509_NAME* pName = X509_NAME_new();
   X509_NAME_add_entry_by_txt(pName, "CN", MBSTRING_ASC,
                              reinterpret_cast<const unsigned char*>(name.c_str()), -1, -1, 0);
   X509_set_subject_name(pCert, pName);
   X509_set_issuer_name(pCert, pIssuer != nullptr ? X509_get_subject_name(pIssuer) : pName);
   X509_NAME_free(pName);
   if (isCa)
   {
      X509_EXTENSION* pExt = X509V3_EXT_conf_nid(nullptr, nullptr, NID_basic_constraints,
                                                 const_cast<char*>("critical,CA:TRUE"));
      if (pExt != nullptr)
      {
         X509_add_ext(pCert, pExt, -1);
         X509_EXTENSION_free(pExt);
      }
   }
   if (X509_sign(pCert, pIssuerKey != nullptr ? pIssuerKey : pKey, EVP_sha256()) <= 0)
   {
      X509_free(pCert);
      return nullptr;
   }
   return pCert;
}

std::string toPem(X509* pCert, EVP_PKEY* pKey)
{
   BIO* pBio = BIO_new(BIO_s_mem());
   if (pCert != nullptr)
      PEM_write_bio_X509(pBio, pCert);
   else
      PEM_write_bio_PrivateKey(pBio, pKey, nullptr, nullptr, 0, nullptr, nullptr);
   char* pData = nullptr;
   long length = BIO_get_mem_data(pBio, &pData);
   std::string result(pData, static_cast<size_t>(length));
   BIO_free(pBio);
   return result;
}

std::string commonName(X509* pCert)
{
   if (pCert == nullptr)
      return std::string();
   char buffer[256];
   int length = X509_NAME_get_text_by_NID(X509_get_subject_name(pCert), NID_commonName,
                                          buffer, sizeof(buffer));
   return length > 0 ? std::string(buffer, static_cast<size_t>(length)) : std::string();
}

std::string peerCommonName(SSL* pSsl)
{
#if OPENSSL_VERSION_NUMBER >= 0x30000000L
   X509* pPeer = SSL_get1_peer_certificate(pSsl);
#else
   X509* pPeer = SSL_get_peer_certificate(pSsl);
#endif
   std::string result = commonName(pPeer);
   X509_free(pPeer);
   return result;
}

// Runs a TLS handshake between a fresh client and pServerCtx over an in-memory BIO pair and
// returns the CN of the certificate the server presented, or an empty string on failure.
std::string inMemoryHandshake(SSL_CTX* pServerCtx)
{
   SSL_CTX* pClientCtx = SSL_CTX_new(TLS_client_method());
   if (pClientCtx == nullptr)
      return std::string();
   SSL* pClient = SSL_new(pClientCtx);
   SSL* pServer = SSL_new(pServerCtx);
   BIO* pClientBio = nullptr;
   BIO* pServerBio = nullptr;
   std::string result;
   if (pClient != nullptr && pServer != nullptr &&
       BIO_new_bio_pair(&pClientBio, 0, &pServerBio, 0) == 1)
   {
      SSL_set_bio(pClient, pClientBio, pClientBio);
      SSL_set_bio(pServer, pServerBio, pServerBio);
      SSL_set_connect_state(pClient);
      SSL_set_accept_state(pServer);

      auto step = [](SSL* pSsl, bool* pDone) {
         if (*pDone)
            return true;
         int ret = SSL_do_handshake(pSsl);
         if (ret == 1)
         {
            *pDone = true;
            return true;
         }
         int err = SSL_get_error(pSsl, ret);
         return err == SSL_ERROR_WANT_READ || err == SSL_ERROR_WANT_WRITE;
      };

      bool clientDone = false;
      bool serverDone = false;
      for (int i = 0; i < 20 && !(clientDone && serverDone); ++i)
      {
         if (!step(pClient, &clientDone) || !step(pServer, &serverDone))
            break;
      }
      if (clientDone && serverDone)
         result = peerCommonName(pClient);
   }
   SSL_free(pClient);
   SSL_free(pServer);
   SSL_CTX_free(pClientCtx);
   return result;
}

class ReloadableCertificateTest : public ::testing::Test
{
protected:
   // RSA-4096 generation is slow, so cert-a and cert-b are generated once and written into each
   // test's directory.
   static void SetUpTestSuite()
   {
      generatePem("cert-a", &certA_);
      generatePem("cert-b", &certB_);
   }

   static void generatePem(const std::string& name, std::pair<std::string, std::string>* pOut)
   {
      EXPECT_FALSE(core::system::crypto::generateRsaCertAndKeyPair(name, pOut->first, pOut->second));
   }

   void SetUp() override
   {
      ASSERT_FALSE(FilePath::tempFilePath(dir_));
      ASSERT_FALSE(dir_.ensureDirectory());
      a_ = write("cert-a", certA_);
      b_ = write("cert-b", certB_);
   }

   void TearDown() override
   {
      dir_.removeIfExists();
   }

   PemPair write(const std::string& name, const std::pair<std::string, std::string>& pem)
   {
      PemPair pair{dir_.completeChildPath(name + ".crt"), dir_.completeChildPath(name + ".key")};
      EXPECT_FALSE(core::writeStringToFile(pair.cert, pem.first));
      EXPECT_FALSE(core::writeStringToFile(pair.key, pem.second));
      return pair;
   }

   // Self-signed certificate with a P-256 key.
   void writeEc(const std::string& name, PemPair* pOut)
   {
      EVP_PKEY* pKey = generateKey(true);
      ASSERT_NE(nullptr, pKey);
      X509* pCert = makeCert(name, pKey, nullptr, nullptr, -60, 3600, false);
      ASSERT_NE(nullptr, pCert);

      PemPair pair{dir_.completeChildPath(name + ".crt"), dir_.completeChildPath(name + ".key")};
      EXPECT_FALSE(core::writeStringToFile(pair.cert, toPem(pCert, nullptr)));
      EXPECT_FALSE(core::writeStringToFile(pair.key, toPem(nullptr, pKey)));
      X509_free(pCert);
      EVP_PKEY_free(pKey);
      *pOut = pair;
   }

   // Self-signed certificate whose validity window ended a minute ago.
   void writeExpired(const std::string& name, PemPair* pOut)
   {
      writeWindow(name, -3600, -60, pOut);
   }

   // Self-signed certificate whose validity window starts an hour from now.
   void writeNotYetValid(const std::string& name, PemPair* pOut)
   {
      writeWindow(name, 3600, 7200, pOut);
   }

   void writeWindow(const std::string& name, int notBeforeOffset, int notAfterOffset, PemPair* pOut)
   {
      EVP_PKEY* pKey = generateKey();
      ASSERT_NE(nullptr, pKey);
      X509* pCert = makeCert(name, pKey, nullptr, nullptr, notBeforeOffset, notAfterOffset, false);
      ASSERT_NE(nullptr, pCert);

      PemPair pair{dir_.completeChildPath(name + ".crt"), dir_.completeChildPath(name + ".key")};
      EXPECT_FALSE(core::writeStringToFile(pair.cert, toPem(pCert, nullptr)));
      EXPECT_FALSE(core::writeStringToFile(pair.key, toPem(nullptr, pKey)));
      X509_free(pCert);
      EVP_PKEY_free(pKey);
      *pOut = pair;
   }

   // Certificate and key PEM.
   static std::pair<std::string, std::string> certA_;
   static std::pair<std::string, std::string> certB_;

   FilePath dir_;
   PemPair a_;
   PemPair b_;
};

std::pair<std::string, std::string> ReloadableCertificateTest::certA_;
std::pair<std::string, std::string> ReloadableCertificateTest::certB_;

} // anonymous namespace

TEST_F(ReloadableCertificateTest, LoadValidPairSucceeds)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
}

TEST_F(ReloadableCertificateTest, ReplaceWithValidPairSwaps)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   ASSERT_FALSE(cert.load(b_.cert, b_.key));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-b"));
}

TEST_F(ReloadableCertificateTest, MismatchedPairKeepsPrevious)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   EXPECT_TRUE(cert.load(b_.cert, a_.key));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
}

TEST_F(ReloadableCertificateTest, MissingFileKeepsPrevious)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));

   FilePath missingCert = dir_.completeChildPath("missing.crt");
   Error error = cert.load(missingCert, b_.key);
   ASSERT_TRUE(error);
   EXPECT_NE(std::string::npos, error.getMessage().find(missingCert.getAbsolutePath()));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));

   FilePath missingKey = dir_.completeChildPath("missing.key");
   error = cert.load(b_.cert, missingKey);
   ASSERT_TRUE(error);
   EXPECT_NE(std::string::npos, error.getMessage().find(missingKey.getAbsolutePath()));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
}

TEST_F(ReloadableCertificateTest, MalformedPemKeepsPrevious)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));

   FilePath bad = dir_.completeChildPath("bad.crt");
   ASSERT_FALSE(core::writeStringToFile(bad, "not a certificate"));
   EXPECT_TRUE(cert.load(bad, b_.key));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
}

TEST_F(ReloadableCertificateTest, EncryptedKeyFailsWithoutPrompt)
{
   EVP_PKEY* pKey = generateKey();
   ASSERT_NE(nullptr, pKey);
   X509* pCert = makeCert("cert-encrypted", pKey, nullptr, nullptr, -60, 3600, false);
   ASSERT_NE(nullptr, pCert);

   BIO* pBio = BIO_new(BIO_s_mem());
   ASSERT_NE(nullptr, pBio);
   std::string passphrase = "test-passphrase";
   EXPECT_EQ(1, PEM_write_bio_PrivateKey(pBio, pKey, EVP_aes_256_cbc(),
                                         reinterpret_cast<unsigned char*>(&passphrase[0]),
                                         static_cast<int>(passphrase.size()), nullptr, nullptr));
   char* pData = nullptr;
   long length = BIO_get_mem_data(pBio, &pData);
   std::string encryptedKey(pData, static_cast<size_t>(length));
   BIO_free(pBio);

   PemPair encrypted{dir_.completeChildPath("cert-encrypted.crt"),
                     dir_.completeChildPath("cert-encrypted.key")};
   EXPECT_FALSE(core::writeStringToFile(encrypted.cert, toPem(pCert, nullptr)));
   EXPECT_FALSE(core::writeStringToFile(encrypted.key, encryptedKey));
   X509_free(pCert);
   EVP_PKEY_free(pKey);
   ASSERT_NE(std::string::npos, encryptedKey.find("ENCRYPTED"));

   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   Error error = cert.load(encrypted.cert, encrypted.key);
   ASSERT_TRUE(error);
   EXPECT_TRUE(static_cast<bool>(error));
   EXPECT_NE(std::string::npos, error.getMessage().find(encrypted.key.getAbsolutePath()));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
}

// Each failing load returns an Error that tests true, whose code is non-zero, and whose
// message names the offending file.
TEST_F(ReloadableCertificateTest, LoadFailuresAreRealErrors)
{
   FilePath empty = dir_.completeChildPath("empty.pem");
   ASSERT_FALSE(core::writeStringToFile(empty, ""));
   FilePath garbage = dir_.completeChildPath("garbage.pem");
   ASSERT_FALSE(core::writeStringToFile(garbage, "-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----\n"));

   struct Case
   {
      FilePath cert;
      FilePath key;
      FilePath named;
   };
   std::vector<Case> cases = {
      {dir_.completeChildPath("missing.crt"), a_.key, dir_.completeChildPath("missing.crt")},
      {empty, a_.key, empty},
      {garbage, a_.key, garbage},
      {a_.cert, empty, empty},
      {a_.cert, garbage, garbage},
      {a_.cert, b_.key, b_.key},
   };

   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   for (const Case& c : cases)
   {
      Error error = cert.load(c.cert, c.key);
      EXPECT_TRUE(static_cast<bool>(error)) << c.named.getAbsolutePath();
      EXPECT_NE(0, error.getCode()) << c.named.getAbsolutePath();
      EXPECT_NE(std::string::npos, error.getMessage().find(c.named.getAbsolutePath()))
         << error.getMessage();
      EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-a"));
   }
}

TEST_F(ReloadableCertificateTest, AttachBeforeLoadFails)
{
   ReloadableCertificate cert;
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   EXPECT_TRUE(cert.attach(context));
}

TEST_F(ReloadableCertificateTest, AttachedContextServesCurrentPair)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   ASSERT_FALSE(cert.attach(context));
   EXPECT_EQ("cert-a", inMemoryHandshake(context.native_handle()));

   ASSERT_FALSE(cert.load(b_.cert, b_.key));
   EXPECT_EQ("cert-b", inMemoryHandshake(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, AttachedContextServesNewKeyType)
{
   PemPair ec;
   writeEc("cert-ec", &ec);
   ASSERT_FALSE(HasFatalFailure());

   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(ec.cert, ec.key));
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   ASSERT_FALSE(cert.attach(context));
   EXPECT_EQ("cert-ec", inMemoryHandshake(context.native_handle()));

   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   EXPECT_EQ("cert-a", inMemoryHandshake(context.native_handle()));

   ASSERT_FALSE(cert.load(ec.cert, ec.key));
   EXPECT_EQ("cert-ec", inMemoryHandshake(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, AttachInstallsStartupPairInContext)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   ASSERT_FALSE(cert.attach(context));
   EXPECT_EQ("cert-a", commonName(SSL_CTX_get0_certificate(context.native_handle())));
   EXPECT_EQ(1, SSL_CTX_check_private_key(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, AttachTwiceToSameContextIsAccepted)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   ASSERT_FALSE(cert.attach(context));
   ASSERT_FALSE(cert.attach(context));
   ASSERT_FALSE(cert.load(b_.cert, b_.key));
   EXPECT_EQ("cert-b", inMemoryHandshake(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, AttachSecondCertificateToSameContextFails)
{
   ReloadableCertificate first;
   ReloadableCertificate second;
   ASSERT_FALSE(first.load(a_.cert, a_.key));
   ASSERT_FALSE(second.load(b_.cert, b_.key));
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   ASSERT_FALSE(first.attach(context));
   EXPECT_TRUE(second.attach(context));
   EXPECT_EQ("cert-a", inMemoryHandshake(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, ContextOutlivesCertificate)
{
   boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
   {
      ReloadableCertificate cert;
      ASSERT_FALSE(cert.load(a_.cert, a_.key));
      ASSERT_FALSE(cert.attach(context));
      ASSERT_FALSE(cert.load(b_.cert, b_.key));
   }
   EXPECT_EQ("cert-b", inMemoryHandshake(context.native_handle()));
}

TEST_F(ReloadableCertificateTest, CertificateOutlivesContext)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   {
      boost::asio::ssl::context context(boost::asio::ssl::context::sslv23);
      ASSERT_FALSE(cert.attach(context));
   }
   ASSERT_FALSE(cert.load(b_.cert, b_.key));
   EXPECT_NE(std::string::npos, cert.info().subject.find("CN=cert-b"));
}

TEST_F(ReloadableCertificateTest, InfoIsEmptyBeforeLoad)
{
   ReloadableCertificate cert;
   CertificateInfo info = cert.info();
   EXPECT_TRUE(info.subject.empty());
   EXPECT_TRUE(info.notBefore.empty());
   EXPECT_TRUE(info.notAfter.empty());
   EXPECT_FALSE(info.currentlyValid);
}

TEST_F(ReloadableCertificateTest, InfoReportsValidity)
{
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(a_.cert, a_.key));
   CertificateInfo info = cert.info();
   EXPECT_TRUE(info.currentlyValid);
   EXPECT_FALSE(info.notBefore.empty());
   EXPECT_FALSE(info.notAfter.empty());
   EXPECT_EQ('Z', info.notAfter.back());
}

TEST_F(ReloadableCertificateTest, ExpiredCertificateLoadsButIsNotCurrentlyValid)
{
   PemPair expired;
   writeExpired("cert-expired", &expired);
   ASSERT_FALSE(HasFatalFailure());
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(expired.cert, expired.key));
   CertificateInfo info = cert.info();
   EXPECT_NE(std::string::npos, info.subject.find("CN=cert-expired"));
   EXPECT_FALSE(info.currentlyValid);
}

TEST_F(ReloadableCertificateTest, InfoReportsNotYetValid)
{
   PemPair future;
   writeNotYetValid("cert-future", &future);
   ASSERT_FALSE(HasFatalFailure());
   ReloadableCertificate cert;
   ASSERT_FALSE(cert.load(future.cert, future.key));
   CertificateInfo info = cert.info();
   EXPECT_FALSE(info.notBefore.empty());
   EXPECT_FALSE(info.currentlyValid);
}

namespace {

void handlePing(const http::Request&, http::Response* pResponse)
{
   pResponse->setStatusCode(http::status::Ok);
   pResponse->setContentType("text/plain");
   pResponse->setBody("pong");
}

// TLS client that does not verify the server certificate (OpenSSL's default for a client
// context). Every operation is bounded so a broken server fails the test instead of hanging it.
class TlsClient
{
public:
   explicit TlsClient(unsigned short port)
      : port_(port),
        context_(boost::asio::ssl::context::sslv23_client),
        stream_(ioContext_, context_)
   {
   }

   boost::system::error_code connect()
   {
      boost::asio::ip::tcp::endpoint endpoint(boost::asio::ip::make_address("127.0.0.1"), port_);
      boost::system::error_code ec = runBounded([&](Completion done) {
         stream_.lowest_layer().async_connect(endpoint, done);
      });
      if (ec)
         return ec;
      return runBounded([&](Completion done) {
         stream_.async_handshake(boost::asio::ssl::stream_base::client, done);
      });
   }

   // Sends a GET for "/" and waits for the "pong" body.
   boost::system::error_code ping()
   {
      std::string request = "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
      boost::system::error_code ec = runBounded([&](Completion done) {
         boost::asio::async_write(stream_, boost::asio::buffer(request),
                                  [done](const boost::system::error_code& e, std::size_t) { done(e); });
      });
      if (ec)
         return ec;
      boost::asio::streambuf response;
      return runBounded([&](Completion done) {
         boost::asio::async_read_until(stream_, response, "pong",
                                       [done](const boost::system::error_code& e, std::size_t) { done(e); });
      });
   }

   std::string peerCn()
   {
      return peerCommonName(stream_.native_handle());
   }

   // Certificates the server sent, leaf included.
   int peerChainLength()
   {
      STACK_OF(X509)* pChain = SSL_get_peer_cert_chain(stream_.native_handle());
      return pChain == nullptr ? 0 : sk_X509_num(pChain);
   }

   std::string peerChainCn(int index)
   {
      STACK_OF(X509)* pChain = SSL_get_peer_cert_chain(stream_.native_handle());
      if (pChain == nullptr || index >= sk_X509_num(pChain))
         return std::string();
      return commonName(sk_X509_value(pChain, index));
   }

private:
   typedef std::function<void(const boost::system::error_code&)> Completion;

   boost::system::error_code runBounded(const std::function<void(Completion)>& start)
   {
      boost::system::error_code result = boost::asio::error::timed_out;
      bool done = false;
      start([&](const boost::system::error_code& ec) {
         result = ec;
         done = true;
      });
      ioContext_.restart();
      ioContext_.run_for(std::chrono::seconds(5));
      if (!done)
      {
         boost::system::error_code ignored;
         stream_.lowest_layer().close(ignored);
         ioContext_.restart();
         ioContext_.run();
         return boost::asio::error::timed_out;
      }
      return result;
   }

   unsigned short port_;
   boost::asio::io_context ioContext_;
   boost::asio::ssl::context context_;
   boost::asio::ssl::stream<boost::asio::ip::tcp::socket> stream_;
};

class SslAsyncServerReload : public ReloadableCertificateTest
{
protected:
   void SetUp() override
   {
      ReloadableCertificateTest::SetUp();
      live_ = PemPair{dir_.completeChildPath("server.crt"), dir_.completeChildPath("server.key")};
      install(a_);
   }

   void TearDown() override
   {
      // stop() requires a server that ran.
      if (server_ && server_->isRunning())
      {
         server_->stop();
         server_->waitUntilStopped();
      }
      server_.reset();
      ReloadableCertificateTest::TearDown();
   }

   // Copies a pair over the paths the server was started with.
   void install(const PemPair& pair)
   {
      std::string contents;
      EXPECT_FALSE(core::readStringFromFile(pair.cert, &contents));
      EXPECT_FALSE(core::writeStringToFile(live_.cert, contents));
      EXPECT_FALSE(core::readStringFromFile(pair.key, &contents));
      EXPECT_FALSE(core::writeStringToFile(live_.key, contents));
   }

   void startServer(std::size_t threads = 1)
   {
      server_.reset(new SslAsyncServer("reload-test"));
      Error error = server_->init("127.0.0.1", "0", live_.cert, live_.key);
      ASSERT_FALSE(error) << error.getSummary();
      server_->addBlockingHandler("/", handlePing);
      error = server_->run(threads);
      ASSERT_FALSE(error) << error.getSummary();
      port_ = server_->localEndpoint().port();
   }

   // CN of the certificate served on a new connection, or an empty string on failure.
   std::string handshakeCn()
   {
      TlsClient client(port_);
      boost::system::error_code ec = client.connect();
      EXPECT_FALSE(ec) << ec.message();
      return ec ? std::string() : client.peerCn();
   }

   PemPair live_;
   std::unique_ptr<SslAsyncServer> server_;
   unsigned short port_ = 0;
};

} // anonymous namespace

TEST_F(SslAsyncServerReload, ReloadBeforeInitFails)
{
   SslAsyncServer server("reload-test");
   EXPECT_TRUE(server.reloadCertificate());
   EXPECT_TRUE(server.certificateInfo().subject.empty());
}

TEST_F(SslAsyncServerReload, InitReportsMissingFiles)
{
   SslAsyncServer server("reload-test");
   Error error = server.init("127.0.0.1", "0", dir_.completeChildPath("missing.crt"), live_.key);
   ASSERT_TRUE(error);
   EXPECT_EQ("Certificate file does not exist", error.getProperty("description"));

   error = server.init("127.0.0.1", "0", live_.cert, dir_.completeChildPath("missing.key"));
   ASSERT_TRUE(error);
   EXPECT_EQ("Key file does not exist", error.getProperty("description"));
}

TEST_F(SslAsyncServerReload, ReloadAfterFailedInitFails)
{
   SslAsyncServer server("reload-test");
   ASSERT_TRUE(server.init("127.0.0.1", "not-a-port", live_.cert, live_.key));
   EXPECT_TRUE(server.reloadCertificate());
   EXPECT_TRUE(server.certificateInfo().subject.empty());
}

TEST_F(SslAsyncServerReload, ServesInitialCertificate)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());
   EXPECT_EQ("cert-a", handshakeCn());
   EXPECT_NE(std::string::npos, server_->certificateInfo().subject.find("CN=cert-a"));
}

TEST_F(SslAsyncServerReload, ReloadServesNewPair)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());
   install(b_);
   Error error = server_->reloadCertificate();
   ASSERT_FALSE(error) << error.getSummary();
   EXPECT_EQ("cert-b", handshakeCn());
   EXPECT_NE(std::string::npos, server_->certificateInfo().subject.find("CN=cert-b"));
}

TEST_F(SslAsyncServerReload, FailedReloadKeepsServing)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());
   // b's certificate with a's key
   install(PemPair{b_.cert, a_.key});
   EXPECT_TRUE(server_->reloadCertificate());
   EXPECT_EQ("cert-a", handshakeCn());
   EXPECT_NE(std::string::npos, server_->certificateInfo().subject.find("CN=cert-a"));
}

TEST_F(SslAsyncServerReload, ReloadAfterFailedReloadServesNewPair)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());
   install(PemPair{b_.cert, a_.key});
   ASSERT_TRUE(server_->reloadCertificate());
   EXPECT_EQ("cert-a", handshakeCn());

   install(b_);
   Error error = server_->reloadCertificate();
   ASSERT_FALSE(error) << error.getSummary();
   EXPECT_EQ("cert-b", handshakeCn());
}

TEST_F(SslAsyncServerReload, OpenConnectionKeepsSession)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());
   TlsClient open(port_);
   boost::system::error_code ec = open.connect();
   ASSERT_FALSE(ec) << ec.message();
   ASSERT_EQ("cert-a", open.peerCn());

   install(b_);
   Error error = server_->reloadCertificate();
   ASSERT_FALSE(error) << error.getSummary();
   EXPECT_EQ("cert-b", handshakeCn());

   ec = open.ping();
   EXPECT_FALSE(ec) << ec.message();
   EXPECT_EQ("cert-a", open.peerCn());
}

TEST_F(SslAsyncServerReload, ReloadServesFullChain)
{
   startServer();
   ASSERT_FALSE(HasFatalFailure());

   EVP_PKEY* pCaKey = generateKey();
   EVP_PKEY* pIntermediateKey = generateKey();
   EVP_PKEY* pLeafKey = generateKey();
   ASSERT_TRUE(pCaKey != nullptr && pIntermediateKey != nullptr && pLeafKey != nullptr);
   X509* pCa = makeCert("test-ca", pCaKey, nullptr, nullptr, -60, 3600, true);
   X509* pIntermediate = makeCert("test-intermediate", pIntermediateKey, pCa, pCaKey, -60, 3600, true);
   X509* pLeaf = makeCert("cert-leaf", pLeafKey, pIntermediate, pIntermediateKey, -60, 3600, false);
   ASSERT_TRUE(pCa != nullptr && pIntermediate != nullptr && pLeaf != nullptr);

   EXPECT_FALSE(core::writeStringToFile(live_.cert, toPem(pLeaf, nullptr) + toPem(pIntermediate, nullptr)));
   EXPECT_FALSE(core::writeStringToFile(live_.key, toPem(nullptr, pLeafKey)));
   X509_free(pLeaf);
   X509_free(pIntermediate);
   X509_free(pCa);
   EVP_PKEY_free(pLeafKey);
   EVP_PKEY_free(pIntermediateKey);
   EVP_PKEY_free(pCaKey);

   Error error = server_->reloadCertificate();
   ASSERT_FALSE(error) << error.getSummary();

   TlsClient client(port_);
   boost::system::error_code ec = client.connect();
   ASSERT_FALSE(ec) << ec.message();
   EXPECT_EQ("cert-leaf", client.peerCn());
   EXPECT_EQ(2, client.peerChainLength());
   EXPECT_EQ("test-intermediate", client.peerChainCn(1));
}

// The server starts with the chain, so the serving context holds the intermediate; a reload to a
// leaf-only pair must not keep serving it.
TEST_F(SslAsyncServerReload, ReloadChainToLeafDropsIntermediates)
{
   EVP_PKEY* pCaKey = generateKey();
   EVP_PKEY* pIntermediateKey = generateKey();
   EVP_PKEY* pLeafKey = generateKey();
   ASSERT_TRUE(pCaKey != nullptr && pIntermediateKey != nullptr && pLeafKey != nullptr);
   X509* pCa = makeCert("test-ca", pCaKey, nullptr, nullptr, -60, 3600, true);
   X509* pIntermediate = makeCert("test-intermediate", pIntermediateKey, pCa, pCaKey, -60, 3600, true);
   X509* pLeaf = makeCert("cert-leaf", pLeafKey, pIntermediate, pIntermediateKey, -60, 3600, false);
   ASSERT_TRUE(pCa != nullptr && pIntermediate != nullptr && pLeaf != nullptr);

   EXPECT_FALSE(core::writeStringToFile(live_.cert, toPem(pLeaf, nullptr) + toPem(pIntermediate, nullptr)));
   EXPECT_FALSE(core::writeStringToFile(live_.key, toPem(nullptr, pLeafKey)));
   X509_free(pLeaf);
   X509_free(pIntermediate);
   X509_free(pCa);
   EVP_PKEY_free(pLeafKey);
   EVP_PKEY_free(pIntermediateKey);
   EVP_PKEY_free(pCaKey);

   startServer();
   ASSERT_FALSE(HasFatalFailure());
   {
      TlsClient client(port_);
      boost::system::error_code ec = client.connect();
      ASSERT_FALSE(ec) << ec.message();
      ASSERT_EQ(2, client.peerChainLength());
   }

   install(b_);
   Error error = server_->reloadCertificate();
   ASSERT_FALSE(error) << error.getSummary();

   TlsClient client(port_);
   boost::system::error_code ec = client.connect();
   ASSERT_FALSE(ec) << ec.message();
   EXPECT_EQ("cert-b", client.peerCn());
   EXPECT_EQ(1, client.peerChainLength());
}

// Client threads handshake in a loop while the main thread alternates reloads between a and b.
// The generation counter is odd while a reload is in progress and even when stable; generation
// 4k serves a and 4k+2 serves b. A handshake that starts and ends in the same even generation
// must see that generation's certificate.
TEST_F(SslAsyncServerReload, ConcurrentReloadAndHandshakes)
{
   startServer(2);
   ASSERT_FALSE(HasFatalFailure());

   const int kThreads = 4;
   const auto kDuration = std::chrono::seconds(2);

   std::atomic<bool> stop(false);
   std::atomic<unsigned> generation(0);
   std::atomic<int> handshakes(0);
   std::atomic<int> failures(0);
   std::atomic<int> unexpectedCn(0);
   std::atomic<int> stableChecks(0);
   std::atomic<int> stableMismatches(0);
   std::mutex mutex;
   std::condition_variable progress;

   auto expectedCn = [](unsigned gen) { return gen % 4 == 0 ? "cert-a" : "cert-b"; };

   std::vector<std::thread> clients;
   for (int i = 0; i < kThreads; ++i)
   {
      clients.emplace_back([&]() {
         while (!stop.load())
         {
            unsigned before = generation.load();
            TlsClient client(port_);
            boost::system::error_code ec = client.connect();
            std::string cn = ec ? std::string() : client.peerCn();
            unsigned after = generation.load();

            ++handshakes;
            if (ec)
               ++failures;
            else if (cn != "cert-a" && cn != "cert-b")
               ++unexpectedCn;
            else if (before == after && before % 2 == 0)
            {
               ++stableChecks;
               if (cn != expectedCn(before))
                  ++stableMismatches;
            }
            // taking the lock orders this notify after the main thread starts waiting
            {
               std::lock_guard<std::mutex> lock(mutex);
            }
            progress.notify_all();
         }
      });
   }

   int reloads = 0;
   int reloadFailures = 0;
   auto deadline = std::chrono::steady_clock::now() + kDuration;
   while (std::chrono::steady_clock::now() < deadline)
   {
      ++generation;
      install(reloads % 2 == 0 ? b_ : a_);
      if (server_->reloadCertificate())
         ++reloadFailures;
      ++reloads;
      ++generation;

      // wait for more handshakes than there are threads, so at least one of them started after
      // this reload finished
      int seen = handshakes.load();
      std::unique_lock<std::mutex> lock(mutex);
      progress.wait_until(lock, deadline, [&]() { return handshakes.load() > seen + kThreads; });
   }

   stop = true;
   for (auto& thread : clients)
      thread.join();

   EXPECT_EQ(0, reloadFailures);
   EXPECT_GE(reloads, 2);
   EXPECT_GT(handshakes.load(), 0);
   EXPECT_EQ(0, failures.load());
   EXPECT_EQ(0, unexpectedCn.load());
   EXPECT_GT(stableChecks.load(), 0);
   EXPECT_EQ(0, stableMismatches.load());
   RecordProperty("handshakes", handshakes.load());
   RecordProperty("reloads", reloads);
   RecordProperty("stableChecks", stableChecks.load());
}

} // namespace rstudio::core::http::ssl::tests
