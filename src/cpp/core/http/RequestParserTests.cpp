/*
 * RequestParserTests.cpp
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

#include <cstdlib>
#include <algorithm>
#include <iterator>
#include <random>
#include <string>
#include <vector>

#include <boost/make_shared.hpp>
#include <boost/algorithm/string/replace.hpp>

#include <core/http/RequestParser.hpp>
#include <shared_core/SafeConvert.hpp>
#include <core/system/Crypto.hpp>
#include <shared_core/Error.hpp>
#include <core/Result.hpp>

#include <gtest/gtest.h>

#include "RequestParserTestUtils.hpp"

namespace rstudio {
namespace core {
namespace http {
namespace tests {

core::Result<std::string> generateRandomBytes()
{
   // generate a large random payload
   uint32_t payloadSize = 1024*1024*2; // 2 MB
   std::vector<unsigned char> fileVector;
   if (core::system::crypto::random(payloadSize, fileVector))
   {
      return tl::unexpected(systemError(boost::system::errc::io_error,
                                        "Failed to generate random bytes",
                                        ERROR_LOCATION));
   }

   std::string fileBytes;
   std::copy(fileVector.begin(), fileVector.end(), std::back_inserter(fileBytes));

   return fileBytes;
}

struct FormTester
{
   FormTester(const std::string& boundary = "boundary") : boundary(boundary)
   {
      parser.setFormHandler(
         [this](const std::string& formData, bool complete) -> bool
         {
            return handle(formData, complete);
         }
      );
   }
   FormTester(const FormTester&) = delete;

   bool handle(const std::string& formData, bool complete)
   {
      if (pauseCount > 0)
      {
         // FormProxy rejects data it has no room for and expects it redelivered
         // once it drains, so a paused call must not consume anything.
         --pauseCount;
         return false;
      }

      buffer += formData;
      if (complete)
      {
         request.setBody(buffer);
         if (buffer != expectedData)
         {
            validationError = systemError(
               boost::system::errc::invalid_argument,
               "Form handler validation failed",
               ERROR_LOCATION
            );
            return false;
         }
         buffer.clear();
      }
      return true;
   }

   std::string multipart(
      const std::string& name,
      const std::string& data,
      const std::string& contentType = std::string(),
      const std::string& filename = std::string(),
      bool quoteName = true
   )
   {
      std::ostringstream ss;
      ss << "\r\n--" << boundary << "\r\n";
      ss << "Content-Disposition: form-data; name=";
      if (quoteName)
        ss << "\"" << name << '"';
      else
        ss << name;
      if (!filename.empty())
         ss << "; filename=\"" << filename << '"';
      ss << "\r\n";
      if (!contentType.empty())
         ss << "Content-Type: " << contentType << "\r\n";
      ss << "\r\n";
      ss << data;
      return ss.str();
   }

   void simpleRequest()
   {
      complexRequest("This is a simple text file", "text/plain");
   }

   void complexRequest(const std::string& data, const std::string& contentType)
   {
      expectedData = multipart("field1", "value1") +
         multipart("field2", data, contentType, "example.txt") +
         "\r\n--" + boundary + "--";

      requestStr = "POST /test HTTP/1.1\r\n"
         "Host: example.com\r\n"
         "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
         "Content-Length: " + std::to_string(expectedData.size()) +
         "\r\n\r\n" + expectedData;
   }

   RequestParser::status parse()
   {
      const char* begin = requestStr.c_str();
      const char* end = begin + requestStr.size();
      return parser.parse(request, begin, end);
   }

   RequestParser::status parseBytes(int count)
   {
      if (!parseIter)
      {
         parseIter = requestStr.c_str();
         endIter = parseIter + requestStr.size();
      }

      // When the parser returns headers_parsed or pause it records an offset
      // into the chunk it was handed and expects to be re-invoked with the
      // exact same buffer, as AsyncConnectionImpl::handleRead does. Hold onto
      // the chunk end until the parser has actually consumed it -- handing it
      // a shorter chunk on the retry would leave it pointing past the end.
      if (!chunkEnd)
      {
         chunkEnd = parseIter + count;
         if (chunkEnd > endIter)
            chunkEnd = endIter;
      }

      RequestParser::status status = parser.parse(request, parseIter, chunkEnd);
      if (status == RequestParser::headers_parsed || status == RequestParser::pause)
         return status;

      parseIter = chunkEnd;
      chunkEnd = nullptr;

      return status;
   }

   bool eof() const
   {
      return !parseIter || parseIter >= endIter;
   }

   std::string boundary;
   std::string expectedData;
   std::string requestStr;
   std::string buffer;
   int pauseCount = 0;
   Error validationError;
   Request request;
   RequestParser parser;
   const char* parseIter = nullptr;
   const char* endIter = nullptr;
   const char* chunkEnd = nullptr;
};

TEST(HttpTest, SimpleFormParsingWorks)
{
   FormTester form;
   form.simpleRequest();

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "text/plain");
   EXPECT_EQ(file.contents, "This is a simple text file");
}

TEST(HttpTest, FormParsingIgnoresTheMediaTypeCase)
{
   // media types are case-insensitive (RFC 9110 8.3.1), so this is streamed
   // to the form handler like a lowercase one
   FormTester form;
   form.simpleRequest();
   boost::algorithm::replace_first(form.requestStr, "multipart/form-data", "Multipart/Form-Data");

   ASSERT_EQ(RequestParser::headers_parsed, form.parse());
   ASSERT_EQ(RequestParser::form_complete, form.parse());
   EXPECT_FALSE(form.validationError) << form.validationError;
}

TEST(HttpTest, AbortingAFormMidBodyEndsItWithAnEmptyCompleteCall)
{
   std::vector<std::pair<std::size_t, bool>> calls;
   RequestParser parser;
   parser.setFormHandler([&](const std::string& formData, bool complete)
   {
      calls.emplace_back(formData.size(), complete);
      return true;
   });

   // half of a body large enough to be handed over before it ends
   std::string sent(3 * 1024 * 1024 / 2, 'x');
   std::string requestStr =
         "POST /upload HTTP/1.1\r\n"
         "Content-Type: multipart/form-data; boundary=b\r\n"
         "Content-Length: " + std::to_string(2 * sent.size()) + "\r\n"
         "\r\n" + sent;

   Request request;
   const char* begin = requestStr.c_str();
   const char* end = begin + requestStr.size();
   ASSERT_EQ(RequestParser::headers_parsed, parser.parse(request, begin, end));
   ASSERT_EQ(RequestParser::incomplete, parser.parse(request, begin, end));
   EXPECT_EQ(sent.size(), parser.formBytesRemaining());

   parser.abortForm();
   EXPECT_EQ(0u, parser.formBytesRemaining());
   ASSERT_EQ(2u, calls.size());
   EXPECT_EQ(std::make_pair(sent.size(), false), calls[0]);
   EXPECT_EQ(std::make_pair(std::size_t(0), true), calls[1]);

   // the handler is gone, so a second abort tells no one
   parser.abortForm();
   EXPECT_EQ(2u, calls.size());
}

TEST(HttpTest, SimpleFormParsingWorksOneByteAtATime)
{
   FormTester form;
   form.simpleRequest();

   RequestParser::status status;
   do
   {
      status = form.parseBytes(1);
      if (status == RequestParser::form_complete)
         break;
      ASSERT_TRUE(status == RequestParser::headers_parsed || status == RequestParser::incomplete);
   }
   while (!form.eof());
   ASSERT_EQ(status, RequestParser::form_complete);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "text/plain");
   EXPECT_EQ(file.contents, "This is a simple text file");
}

TEST(HttpTest, ComplicatedFormParsingWorks)
{
   auto result = generateRandomBytes();
   ASSERT_TRUE(result.has_value()) << result.error().getSummary();
   const std::string& fileBytes = *result;

   FormTester form;
   form.complexRequest(fileBytes, "application/octet-stream");

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "application/octet-stream");
   EXPECT_TRUE(file.contents == fileBytes) << "uploaded file contents mismatch";
}

TEST(HttpTest, ComplicatedFormParsingWorksOneByteAtATime)
{
   auto result = generateRandomBytes();
   ASSERT_TRUE(result.has_value()) << result.error().getSummary();
   const std::string& fileBytes = *result;

   FormTester form;
   form.complexRequest(fileBytes, "application/octet-stream");

   RequestParser::status status;
   do
   {
      status = form.parseBytes(1);
      if (status == RequestParser::form_complete)
         break;
      ASSERT_TRUE(status == RequestParser::headers_parsed || status == RequestParser::incomplete);
   }
   while (!form.eof());
   ASSERT_EQ(status, RequestParser::form_complete);

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "application/octet-stream");
   EXPECT_TRUE(file.contents == fileBytes) << "uploaded file contents mismatch";
}

TEST(HttpTest, ComplicatedFormParsingWorksRandomByteBoundaries)
{
   auto result = generateRandomBytes();
   ASSERT_TRUE(result.has_value()) << result.error().getSummary();
   const std::string& fileBytes = *result;
   FormTester form;
   form.complexRequest(fileBytes, "application/octet-stream");

   // Use a self-contained generator rather than ::rand(), whose state is shared
   // with every other test in this binary (Base64Tests calls ::srand), which
   // would make the block sizes depend on which tests ran before this one.
   // Override the seed to explore other block boundaries locally.
   unsigned seed = 20260821;
   if (const char* seedStr = ::getenv("RSTUDIO_TEST_SEED"))
      seed = static_cast<unsigned>(::strtoul(seedStr, nullptr, 10));
   SCOPED_TRACE("block size seed: " + std::to_string(seed));

   std::mt19937 rng(seed);
   std::uniform_int_distribution<int> blockDist(1, 8192);

   RequestParser::status status;
   do
   {
      status = form.parseBytes(blockDist(rng));
      if (status == RequestParser::form_complete)
         break;
      ASSERT_TRUE(status == RequestParser::headers_parsed || status == RequestParser::incomplete);
   }
   while (!form.eof());
   ASSERT_EQ(status, RequestParser::form_complete);

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "application/octet-stream");
   EXPECT_TRUE(file.contents == fileBytes) << "uploaded file contents mismatch";
}

TEST(HttpTest, FormParsingRejectsShrinkingResumeBuffer)
{
   FormTester form;
   form.simpleRequest();

   // headers_parsed leaves an offset into the chunk we just handed the parser,
   // so it must be re-invoked with that identical chunk
   const char* begin = form.requestStr.c_str();
   const char* end = begin + form.requestStr.size();
   ASSERT_EQ(RequestParser::headers_parsed, form.parser.parse(form.request, begin, end));

   // resuming with a buffer shorter than the saved offset is a caller error,
   // and must be reported rather than running the parser past the end
   const char* shortEnd = begin + 8;
   EXPECT_EQ(RequestParser::error, form.parser.parse(form.request, begin, shortEnd));
}

TEST(HttpTest, FormParsingRejectsMalformedMultipart)
{
   FormTester form("");
   form.simpleRequest();

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_EQ(form.request.formFields().size(), 0);

   File file = form.request.uploadedFile("field2");
   EXPECT_TRUE(file.empty());
}

TEST(HttpTest, FormParsingToleratesMissingPreamble)
{
   FormTester form;
   form.simpleRequest();
   boost::algorithm::replace_first(form.requestStr, "\r\n\r\n\r\n", "\r\n\r\n");
   boost::algorithm::replace_first(form.requestStr,
      "Content-Length: " + std::to_string(form.expectedData.size()),
      "Content-Length: " + std::to_string(form.expectedData.size() - 2)
   );
   form.expectedData.erase(form.expectedData.begin(), form.expectedData.begin() + 2);

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   EXPECT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_EQ(file.contentType, "text/plain");
   EXPECT_EQ(file.contents, "This is a simple text file");
}

TEST(HttpTest, FormParsingIgnoresEpilogue)
{
   FormTester form;
   form.simpleRequest();
   std::string extra = form.multipart("field3", "value3");
   extra = extra.substr(extra.find("Content-Disposition"));
   boost::algorithm::replace_first(form.requestStr,
      "Content-Length: " + std::to_string(form.expectedData.size()),
      "Content-Length: " + std::to_string(form.expectedData.size() + extra.size())
   );
   form.requestStr += extra;
   form.expectedData += extra;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   EXPECT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");
   EXPECT_EQ(form.request.formFieldValue("field3"), std::string());
}

TEST(HttpTest, FormParsingEdgeCases)
{
   FormTester form;
   form.expectedData = form.multipart("field1", "value1") +
      form.multipart("field2", "test", "text/plain", "semicolon;and\\\"quote.txt") +
      "\r\n--boundary--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; Boundary=\"boundary\" \r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   EXPECT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   File file = form.request.uploadedFile("field2");
   EXPECT_EQ(file.name, "semicolon;and\"quote.txt");
}

TEST(HttpTest, FormParsingEdgeCases2)
{
   FormTester form;
   form.expectedData = form.multipart("field1", "value1") +
      "\r\n--boundary --" +
      form.multipart("fie\"ld2", "test", "text/plain", "filename.txt") +
      "\r\n--boundary--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; Boundary=\"boundary\" \r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   EXPECT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1\r\n--boundary --");

   File file = form.request.uploadedFile("fie\"ld2");
   EXPECT_EQ(file.name, "filename.txt");
   EXPECT_TRUE(file.contents == "test") << "uploaded file contents mismatch";
}

TEST(HttpTest, FormParsingBoundaryTrailingSpaces)
{
   FormTester form("boundary \t ");
   form.expectedData = form.multipart("field1", "value1") +
      form.multipart("field2", "test", "text/plain", "semi\\\\colon;and\\\"quote\\.txt") +
      "\r\n--boundary--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; Boundary=\"boundary\" \r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   EXPECT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   File file = form.request.uploadedFile("field2");
   EXPECT_EQ(file.name, "semi\\colon;and\"quote.txt");
}

TEST(HttpTest, FormParsingResumesWithSmallerChunksAfterHeaders)
{
   // The chunk that finishes the headers is replayed to start the body, and
   // every chunk after it is far smaller than that header block.
   const std::string fileBytes(64 * 1024, 'z');
   FormTester form;
   form.complexRequest(fileBytes, "application/octet-stream");

   RequestParser::status status = form.parseBytes(424);
   ASSERT_EQ(RequestParser::headers_parsed, status);

   do
   {
      status = form.parseBytes(7);
      if (status == RequestParser::form_complete)
         break;
      ASSERT_EQ(RequestParser::incomplete, status);
   }
   while (!form.eof());
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "example.txt");
   EXPECT_TRUE(file.contents == fileBytes) << "uploaded file contents mismatch";
}

TEST(HttpTest, FormParsingRejectsTruncatedBufferOnResume)
{
   // A replay long enough to hold the saved offset but missing the tail would
   // silently drop those body bytes rather than blowing up.
   FormTester form;
   form.complexRequest(std::string(4096, 'q'), "application/octet-stream");

   const char* begin = form.requestStr.c_str();
   RequestParser::status status = form.parser.parse(form.request, begin, begin + 1024);
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parser.parse(form.request, begin, begin + 200);
   EXPECT_EQ(RequestParser::error, status);
}

TEST(HttpTest, FormParsingResumesAfterPause)
{
   const std::string fileBytes(4096, 'p');
   FormTester form;
   form.complexRequest(fileBytes, "application/octet-stream");

   // reject the first delivery, the way a full proxy write buffer does
   form.pauseCount = 1;

   RequestParser::status status;
   bool sawPause = false;
   do
   {
      status = form.parseBytes(1024);
      if (status == RequestParser::pause)
      {
         sawPause = true;
         continue;
      }
      if (status == RequestParser::form_complete)
         break;
      ASSERT_TRUE(status == RequestParser::headers_parsed || status == RequestParser::incomplete);
   }
   while (!form.eof());

   EXPECT_TRUE(sawPause) << "the form handler was never asked to pause";
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_TRUE(file.contents == fileBytes) << "uploaded file contents mismatch";
}

TEST(HttpTest, FormParsingKeepsFirstFileForDuplicateFieldName)
{
   FormTester form;
   form.expectedData =
      form.multipart("upload", "first contents", "text/plain", "first.txt") +
      form.multipart("upload", "second contents", "text/csv", "second.txt") +
      "\r\n--boundary--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; boundary=boundary\r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   // the first upload for a given field name wins, and the rest are discarded
   File file = form.request.uploadedFile("upload");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "first.txt");
   EXPECT_EQ(file.contentType, "text/plain");
   EXPECT_EQ(file.contents, "first contents");
}

TEST(HttpTest, FormParsingNestedBoundaryIsPrefixOfOuter)
{
   // A nested multipart whose boundary starts with the outer boundary: every
   // inner delimiter begins with what the outer parser is scanning for, so it
   // must keep reading past the boundary to reject the match.
   FormTester form("outer");
   std::string nested =
      "\r\n--outerinner\r\n"
      "Content-Disposition: form-data; name=\"nested1\"\r\n"
      "\r\n"
      "nested value 1"
      "\r\n--outerinner\r\n"
      "Content-Disposition: form-data; name=\"nested2\"\r\n"
      "\r\n"
      "nested value 2"
      "\r\n--outerinner--";

   form.expectedData = form.multipart("field1", "value1") +
      form.multipart("field2", nested, "multipart/mixed; boundary=outerinner", "nested.dat") +
      "\r\n--outer--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; boundary=outer\r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");
   EXPECT_EQ(form.request.formFieldValue("nested1"), std::string());

   // the nested multipart is opaque to the outer parser, delimiters and all
   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "nested.dat");
   EXPECT_TRUE(file.contents == nested) << "nested multipart was split by the outer parser";
}

TEST(HttpTest, FormParsingOuterBoundaryIsPrefixOfNested)
{
   // The mirror case: the outer boundary starts with the nested one, so the
   // inner delimiters are a truncated form of what the outer parser wants.
   FormTester form("outerlong");
   std::string nested =
      "\r\n--outer\r\n"
      "Content-Disposition: form-data; name=\"nested1\"\r\n"
      "\r\n"
      "nested value 1"
      "\r\n--outer--";

   form.expectedData = form.multipart("field1", "value1") +
      form.multipart("field2", nested, "multipart/mixed; boundary=outer", "nested.dat") +
      "\r\n--outerlong--";

   form.requestStr = "POST /test HTTP/1.1\r\n"
      "Host: example.com\r\n"
      "Content-Type: multipart/form-data; boundary=outerlong\r\n"
      "Content-Length: " + std::to_string(form.expectedData.size()) +
      "\r\n\r\n" + form.expectedData;

   RequestParser::status status = form.parse();
   ASSERT_EQ(RequestParser::headers_parsed, status);

   status = form.parse();
   ASSERT_EQ(RequestParser::form_complete, status);

   EXPECT_FALSE(form.validationError) << form.validationError;

   EXPECT_EQ(form.request.formFieldValue("field1"), "value1");
   EXPECT_EQ(form.request.formFieldValue("nested1"), std::string());

   File file = form.request.uploadedFile("field2");
   EXPECT_FALSE(file.empty());
   EXPECT_EQ(file.name, "nested.dat");
   EXPECT_TRUE(file.contents == nested) << "nested multipart was split by the outer parser";
}

namespace {

std::string postRequest(const std::string& contentType, std::size_t contentLength, std::size_t bodySent)
{
   return "POST /test HTTP/1.1\r\n"
          "Host: example.com\r\n"
          "Content-Type: " + contentType + "\r\n"
          "Content-Length: " + std::to_string(contentLength) + "\r\n"
          "\r\n" + std::string(bodySent, 'x');
}

RequestParser::status parseAfterHeaders(RequestParser& parser, Request& request, const std::string& requestStr)
{
   const char* begin = requestStr.c_str();
   const char* end = begin + requestStr.size();
   RequestParser::status status = parser.parse(request, begin, end);
   if (status != RequestParser::headers_parsed)
      return status;

   return parser.parse(request, begin, end);
}

} // anonymous namespace

TEST(HttpTest, BufferedBodiesAreUnlimitedByDefault)
{
   EXPECT_EQ(0u, RequestParser::maxBufferedBodySize());
}

TEST(HttpTest, BufferedBodyOverTheLimitIsRefusedBeforeItIsRead)
{
   ScopedMaxBufferedBodySize limit(1000);

   // only the first bytes of a body declared too large have arrived
   RequestParser parser;
   Request request;
   EXPECT_EQ(RequestParser::error, parseAfterHeaders(parser, request, postRequest("text/plain", 1001, 10)));
   EXPECT_TRUE(parser.bodyTooLarge());
   EXPECT_TRUE(request.body().empty());
}

TEST(HttpTest, BufferedBodyOverTheLimitIsRefusedBeforeAnyOfItArrives)
{
   // a client sending "Expect: 100-continue" holds its body back until it
   // hears from us, so the refusal cannot wait for a body byte
   ScopedMaxBufferedBodySize limit(1000);

   RequestParser parser;
   Request request;
   EXPECT_EQ(RequestParser::error, parseAfterHeaders(parser, request, postRequest("text/plain", 1001, 0)));
   EXPECT_TRUE(parser.bodyTooLarge());
}

TEST(HttpTest, BufferedBodyWithinTheLimitIsRead)
{
   ScopedMaxBufferedBodySize limit(1000);

   RequestParser parser;
   Request request;
   EXPECT_EQ(RequestParser::complete, parseAfterHeaders(parser, request, postRequest("text/plain", 1000, 1000)));
   EXPECT_FALSE(parser.bodyTooLarge());
   EXPECT_EQ(1000u, request.body().size());
}

TEST(HttpTest, BodyNotStreamedToTheFormHandlerIsLimited)
{
   // an upload handler only streams multipart/form-data; any other body
   // sent to it is buffered like a request with no form handler
   ScopedMaxBufferedBodySize limit(1000);

   int handlerCalls = 0;
   RequestParser parser;
   parser.setFormHandler([&](const std::string&, bool)
   {
      ++handlerCalls;
      return true;
   });

   Request request;
   EXPECT_EQ(RequestParser::error, parseAfterHeaders(parser, request, postRequest("text/plain", 5000, 10)));
   EXPECT_TRUE(parser.bodyTooLarge());
   EXPECT_EQ(0, handlerCalls);
}

TEST(HttpTest, StreamedFormIsNotLimited)
{
   FormTester form;
   form.complexRequest(std::string(5000, 'x'), "application/octet-stream");
   ScopedMaxBufferedBodySize limit(1000);

   ASSERT_EQ(RequestParser::headers_parsed, form.parse());
   ASSERT_EQ(RequestParser::form_complete, form.parse());
   EXPECT_FALSE(form.validationError) << form.validationError;
   EXPECT_FALSE(form.parser.bodyTooLarge());
}

namespace {

// headerLines are the lines stating the length, each ending in CRLF
std::string requestStatingItsLength(const std::string& headerLines)
{
   return "POST /test HTTP/1.1\r\n"
          "Host: example.com\r\n" +
          headerLines +
          "\r\n" + std::string(10, 'x');
}

void expectLengthIsRefused(const std::string& headerLines)
{
   RequestParser parser;
   Request request;
   EXPECT_EQ(RequestParser::error, parseAfterHeaders(parser, request, requestStatingItsLength(headerLines)))
      << headerLines;
   EXPECT_FALSE(parser.bodyTooLarge()) << headerLines;
   EXPECT_TRUE(request.body().empty()) << headerLines;
}

} // anonymous namespace

// In each request refused below, Request::contentLength() would report a
// length other than the one the parser went on to read.

TEST(HttpTest, ConflictingContentLengthsAreRefused)
{
   expectLengthIsRefused("Content-Length: 10\r\ncontent-length: 5000\r\n");
   expectLengthIsRefused("Content-Length: 5000\r\ncontent-length: 10\r\n");
}

TEST(HttpTest, FoldedContentLengthIsReadWhole)
{
   // the continuation line adds to the value after its first line has ended
   expectLengthIsRefused("Content-Length: 10\r\n x\r\n");

   RequestParser parser;
   Request request;
   EXPECT_EQ(
      RequestParser::complete,
      parseAfterHeaders(parser, request, requestStatingItsLength("Content-Length: 1\r\n 0\r\n")));
   EXPECT_EQ(10u, request.contentLength());
   EXPECT_EQ(10u, request.body().size());
}

TEST(HttpTest, ContentLengthThatIsNotAllDigitsIsRefused)
{
   expectLengthIsRefused("Content-Length: \r\n");
   expectLengthIsRefused("Content-Length: +10\r\n");
   expectLengthIsRefused("Content-Length: -1\r\n");
   expectLengthIsRefused("Content-Length: 10 \r\n");
   expectLengthIsRefused("Content-Length: ten\r\n");
   expectLengthIsRefused("Content-Length: 99999999999999999999999999\r\n");
}

TEST(HttpTest, RepeatedContentLengthIsAccepted)
{
   RequestParser parser;
   Request request;
   EXPECT_EQ(
      RequestParser::complete,
      parseAfterHeaders(
         parser,
         request,
         requestStatingItsLength("Content-Length: 10\r\ncontent-length: 10\r\n")));
   EXPECT_EQ(10u, request.contentLength());
   EXPECT_EQ(10u, request.body().size());
}

namespace {

// a request with no body, whose request line and headers take `size` bytes
std::string requestWithHeadersOf(std::size_t size)
{
   const std::string start = "GET /test HTTP/1.1\r\nHost: example.com\r\nX-Padding: ";
   const std::string end = "\r\n\r\n";
   return start + std::string(size - start.size() - end.size(), 'x') + end;
}

} // anonymous namespace

TEST(HttpTest, HeadersAtTheLimitAreRead)
{
   std::string requestStr = requestWithHeadersOf(RequestParser::maxHeaderSize);
   ASSERT_EQ(RequestParser::maxHeaderSize, requestStr.size());

   RequestParser parser;
   Request request;
   EXPECT_EQ(RequestParser::complete, parseAfterHeaders(parser, request, requestStr));
   EXPECT_FALSE(parser.headersTooLarge());
}

TEST(HttpTest, HeadersOverTheLimitAreRefused)
{
   RequestParser parser;
   Request request;
   EXPECT_EQ(
      RequestParser::error,
      parseAfterHeaders(parser, request, requestWithHeadersOf(RequestParser::maxHeaderSize + 1)));
   EXPECT_TRUE(parser.headersTooLarge());
   EXPECT_FALSE(parser.bodyTooLarge());
}

TEST(HttpTest, RequestLineThatNeverEndsIsRefusedAtTheHeaderLimit)
{
   RequestParser parser;
   Request request;

   const std::string start = "GET /";
   ASSERT_EQ(
      RequestParser::incomplete,
      parser.parse(request, start.c_str(), start.c_str() + start.size()));

   // the uri arrives in pieces, as it would from a socket, and never ends
   const std::string chunk(64 * 1024, 'x');
   uintmax_t sent = start.size();
   RequestParser::status status = RequestParser::incomplete;
   while (status == RequestParser::incomplete && sent <= 2 * RequestParser::maxHeaderSize)
   {
      status = parser.parse(request, chunk.c_str(), chunk.c_str() + chunk.size());
      sent += chunk.size();
   }

   EXPECT_EQ(RequestParser::error, status);
   EXPECT_TRUE(parser.headersTooLarge());
   EXPECT_GT(sent, RequestParser::maxHeaderSize);
   EXPECT_LE(sent, RequestParser::maxHeaderSize + chunk.size());
   EXPECT_LE(request.uri().size(), RequestParser::maxHeaderSize);
}

TEST(HttpTest, BodyDoesNotCountTowardsTheHeaderLimit)
{
   const std::size_t bodySize = RequestParser::maxHeaderSize + 1;

   RequestParser parser;
   Request request;
   EXPECT_EQ(
      RequestParser::complete,
      parseAfterHeaders(parser, request, postRequest("text/plain", bodySize, bodySize)));
   EXPECT_FALSE(parser.headersTooLarge());
   EXPECT_EQ(bodySize, request.body().size());
}

} // namespace tests
} // namespace http
} // namespace core
} // namespace rstudio
