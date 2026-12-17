/*
 * SessionFilesUploadTests.cpp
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

#include "SessionFilesUpload.hpp"

#include <fstream>
#include <iterator>
#include <random>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>

#include <core/http/Request.hpp>
#include <core/http/Response.hpp>
#include <core/json/JsonRpc.hpp>

#include <monitor/MonitorClient.hpp>
#include <monitor/events/Event.hpp>

#include <session/SessionModuleContext.hpp>

#include "SessionFiles.hpp"

namespace rstudio {
namespace session {
namespace tests {

using core::Error;
using core::FilePath;
using core::Success;
using modules::files::handleFileUploadRequestForTesting;
using modules::files::setUploadJsonRpcResponse;
using modules::files::validateUploadedFileSize;
using modules::files::UploadFormParser;

namespace {

const std::string kBoundary = "----formBoundary7MA4YWxkTrZu0gW";
const std::string kTargetDirectory = "/home/user/project";

// awkward but legal file contents: CRLFs, quotes, and a delimiter that stops
// one byte short of the boundary
const std::string kPayload =
      "hello\r\nworld\n\"quoted\" --not-a-boundary\r\n" +
      std::string("\r\n--") + kBoundary.substr(0, kBoundary.size() - 1) + "\r\n";

struct Parsed
{
   Error error;
   bool hasFile = false;
   std::string fileName;
   std::string targetDirectory;
   std::string payload;
};

std::string part(const std::string& disposition,
                 const std::string& value,
                 const std::string& extraHeaders = std::string())
{
   return "Content-Disposition: " + disposition + "\r\n" + extraHeaders + "\r\n" + value;
}

std::string filePart(const std::string& payload, const std::string& fileName = "hello.txt")
{
   return part("form-data; name=\"File\"; filename=\"" + fileName + "\"",
               payload,
               "Content-Type: text/plain\r\n");
}

std::string targetDirectoryPart(const std::string& directory = kTargetDirectory)
{
   return part("form-data; name=\"targetDirectory\"", directory);
}

std::string formBody(const std::vector<std::string>& parts,
                     const std::string& afterClose = "\r\n",
                     const std::string& padding = std::string())
{
   std::string body;
   for (std::size_t i = 0; i < parts.size(); i++)
   {
      if (i > 0)
         body += "\r\n";

      body += "--" + kBoundary + padding + "\r\n" + parts[i];
   }

   body += "\r\n--" + kBoundary + "--" + afterClose;
   return body;
}

// what the Files pane sends: the file input, then the hidden field
std::string browserBody(const std::string& payload = kPayload)
{
   return formBody({ filePart(payload), targetDirectoryPart() });
}

// parse `body` in chunks that end at each offset in `splits`
Parsed parseChunks(const std::string& body, const std::vector<std::size_t>& splits)
{
   Parsed parsed;
   UploadFormParser parser(kBoundary, [&](const char* data, std::size_t size)
   {
      parsed.payload.append(data, size);
      return Success();
   });

   std::size_t start = 0;
   for (std::size_t i = 0; i <= splits.size(); i++)
   {
      std::size_t end = (i < splits.size()) ? splits[i] : body.size();
      bool complete = (i == splits.size());
      parsed.error = parser.consume(std::string_view(body).substr(start, end - start), complete);
      if (parsed.error)
         break;

      start = end;
   }

   parsed.hasFile = parser.hasFile();
   parsed.fileName = parser.fileName();
   parsed.targetDirectory = parser.targetDirectory();
   return parsed;
}

Parsed parse(const std::string& body)
{
   return parseChunks(body, {});
}

bool sameResult(const Parsed& expected, const Parsed& actual)
{
   // a failing body may stream some file data before it fails
   if (expected.error)
      return static_cast<bool>(actual.error);

   return !actual.error &&
          actual.hasFile == expected.hasFile &&
          actual.fileName == expected.fileName &&
          actual.targetDirectory == expected.targetDirectory &&
          actual.payload == expected.payload;
}

// Parse `body` split into two chunks at every offset, then one byte at a
// time, and describe the first result that differs from parsing it whole.
// The upload handler gets chunks cut wherever the socket reads happened to
// land, so a delimiter can straddle any two chunks.
std::string firstSplitMismatch(const std::string& body)
{
   Parsed whole = parse(body);

   for (std::size_t split = 0; split <= body.size(); split++)
   {
      if (!sameResult(whole, parseChunks(body, { split })))
         return "split at offset " + std::to_string(split);
   }

   std::vector<std::size_t> everyByte;
   for (std::size_t offset = 1; offset < body.size(); offset++)
      everyByte.push_back(offset);

   if (!sameResult(whole, parseChunks(body, everyByte)))
      return "one byte at a time";

   return std::string();
}

struct UploadResult
{
   std::vector<bool> keepGoing;
   int responses = 0;
   int errorCode = 0;
   core::json::Object token;
};

void setUploadHeaders(const std::string& body, core::http::Request* pRequest)
{
   pRequest->setHeader("Content-Type", "multipart/form-data; boundary=" + kBoundary);
   pRequest->setHeader("Content-Length", static_cast<uintmax_t>(body.size()));
}

// drive the /upload handler with `body` split at `splits`, as the session's
// request parser would, stopping once the handler gives up
UploadResult upload(const core::http::Request& request,
                    const std::string& body,
                    const std::vector<std::size_t>& splits)
{
   UploadResult result;
   std::string responseBody;
   auto cont = [&](core::http::Response* pResponse)
   {
      ++result.responses;
      responseBody = pResponse->body();

      // FileUploadDialog reads every response, result or error, from an
      // iframe, and can only parse it when it is text/html
      EXPECT_EQ("text/html", pResponse->contentType());
   };

   std::size_t start = 0;
   for (std::size_t i = 0; i <= splits.size(); i++)
   {
      std::size_t end = (i < splits.size()) ? splits[i] : body.size();
      bool complete = (i == splits.size());
      bool keepGoing = handleFileUploadRequestForTesting(request, body.substr(start, end - start), complete, cont);
      result.keepGoing.push_back(keepGoing);
      if (!keepGoing)
         break;

      start = end;
   }

   core::json::Value value;
   if (result.responses == 0 || value.parse(responseBody) || !value.isObject())
      return result;

   core::json::Object responseJson = value.getObject();
   core::json::Object errorJson;
   if (!core::json::readObject(responseJson, "error", errorJson))
   {
      core::json::readObject(errorJson, "code", result.errorCode);
      return result;
   }

   core::json::Object resultJson;
   if (!core::json::readObject(responseJson, "result", resultJson))
      core::json::readObject(resultJson, "token", result.token);

   return result;
}

UploadResult upload(const std::string& body, const std::vector<std::size_t>& splits)
{
   core::http::Request request;
   setUploadHeaders(body, &request);
   return upload(request, body, splits);
}

std::string fileContents(const FilePath& file)
{
   std::ifstream stream(file.getAbsolutePath(), std::ios::binary);
   return std::string((std::istreambuf_iterator<char>(stream)), std::istreambuf_iterator<char>());
}

std::size_t uploadedFileCount()
{
   std::vector<FilePath> children;
   module_context::userUploadedFilesScratchPath().getChildren(children);
   return children.size();
}

std::string randomBytes(std::size_t size)
{
   std::mt19937 generator(18861);
   std::uniform_int_distribution<int> byte(0, 255);

   std::string bytes(size, '\0');
   for (char& ch : bytes)
      ch = static_cast<char>(byte(generator));

   return bytes;
}

} // anonymous namespace

TEST(SessionFilesUploadTest, ParsesTheBrowserForm)
{
   std::string body = browserBody();

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_TRUE(parsed.hasFile);
   EXPECT_EQ("hello.txt", parsed.fileName);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
   EXPECT_EQ(kPayload, parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, ParsesTheTargetDirectoryFirst)
{
   std::string body = formBody({ targetDirectoryPart(), filePart(kPayload) });

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ("hello.txt", parsed.fileName);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
   EXPECT_EQ(kPayload, parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, ParsesAnEmptyFile)
{
   std::string body = browserBody("");

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_TRUE(parsed.hasFile);
   EXPECT_EQ("hello.txt", parsed.fileName);
   EXPECT_EQ("", parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, ReportsNoFileChosenAsAnEmptyName)
{
   // a browser sends an empty filename when the file input was left empty
   Parsed parsed = parse(formBody({ filePart("", ""), targetDirectoryPart() }));
   ASSERT_FALSE(parsed.error);
   EXPECT_TRUE(parsed.hasFile);
   EXPECT_EQ("", parsed.fileName);
}

TEST(SessionFilesUploadTest, StreamsLargeFilesAcrossChunks)
{
   // mirror the upload handler: chunks of at least 1 MiB, then a final one
   // too short to hold the whole targetDirectory trailer
   std::string payload = randomBytes(3 * 1024 * 1024 + 12345);
   std::string body = browserBody(payload);
   std::size_t mib = 1024 * 1024;

   std::vector<std::vector<std::size_t>> chunkings = {
      { mib + 4321, 2 * mib + 9000, 3 * mib + 9000 },
      { mib, 2 * mib, 3 * mib, body.size() - 7 },
      { mib + 77, body.size() - 100, body.size() - 1 }
   };

   for (const std::vector<std::size_t>& splits : chunkings)
   {
      Parsed parsed = parseChunks(body, splits);
      ASSERT_FALSE(parsed.error);
      EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
      EXPECT_TRUE(parsed.payload == payload);
   }
}

TEST(SessionFilesUploadTest, AcceptsAnyEndingAfterTheCloseDelimiter)
{
   std::vector<std::string> endings = {
      "",
      "\r\n",
      "\r\nepilogue\r\n",
      "\r\n--" + kBoundary + "\r\nepilogue that looks like a part\r\n"
   };

   for (const std::string& ending : endings)
   {
      std::string body = formBody({ filePart(kPayload), targetDirectoryPart() }, ending);

      Parsed parsed = parse(body);
      ASSERT_FALSE(parsed.error);
      EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
      EXPECT_EQ(kPayload, parsed.payload);

      EXPECT_EQ("", firstSplitMismatch(body));
   }
}

TEST(SessionFilesUploadTest, IgnoresAFilePartAfterTheCloseDelimiter)
{
   // the close delimiter ends the body, so a part after it is epilogue
   std::string body = formBody({ targetDirectoryPart() }, "\r\n" + filePart(kPayload));

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_FALSE(parsed.hasFile);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
   EXPECT_EQ("", parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, IgnoresThePreamble)
{
   std::string body = "preamble\r\n\r\nwith blank lines\r\n" + browserBody();

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ(kPayload, parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, AcceptsTransportPadding)
{
   std::string body = formBody({ filePart(kPayload), targetDirectoryPart() }, "\r\n", " \t ");

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
   EXPECT_EQ(kPayload, parsed.payload);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, IgnoresOtherFields)
{
   std::string extra = part("form-data; name=\"extra\"", "zzz");
   std::vector<std::string> bodies = {
      formBody({ extra, filePart(kPayload), targetDirectoryPart() }),
      formBody({ filePart(kPayload), extra, targetDirectoryPart() }),
      formBody({ filePart(kPayload), targetDirectoryPart(), extra })
   };

   for (const std::string& body : bodies)
   {
      Parsed parsed = parse(body);
      ASSERT_FALSE(parsed.error);
      EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
      EXPECT_EQ(kPayload, parsed.payload);
   }
}

TEST(SessionFilesUploadTest, KeepsTheFirstTargetDirectory)
{
   Parsed parsed = parse(formBody({
      targetDirectoryPart("/first"),
      filePart(kPayload),
      targetDirectoryPart("/second")
   }));

   ASSERT_FALSE(parsed.error);
   EXPECT_EQ("/first", parsed.targetDirectory);
}

TEST(SessionFilesUploadTest, KeepsTheFirstFile)
{
   Parsed parsed = parse(formBody({ filePart("one"), filePart("two", "other.txt"), targetDirectoryPart() }));
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ("hello.txt", parsed.fileName);
   EXPECT_EQ("one", parsed.payload);
}

TEST(SessionFilesUploadTest, ParsesDispositionParametersPerRfc7578)
{
   std::vector<std::string> dispositions = {
      "Form-Data; Name=\"File\"; FileName=\"hello.txt\"",
      "form-data;name=\"File\";filename=\"hello.txt\"",
      "form-data; filename=\"hello.txt\"; name=\"File\"",
      "form-data;  name=File;  filename=hello.txt"
   };

   for (const std::string& disposition : dispositions)
   {
      Parsed parsed = parse(formBody({ part(disposition, kPayload), targetDirectoryPart() }));
      ASSERT_FALSE(parsed.error) << disposition;
      EXPECT_EQ("hello.txt", parsed.fileName) << disposition;
      EXPECT_EQ(kPayload, parsed.payload) << disposition;
   }

   // header names are case-insensitive too
   std::string lowercase = "content-disposition: form-data; name=\"targetDirectory\"\r\n\r\n" + kTargetDirectory;
   Parsed parsed = parse(formBody({ filePart(kPayload), lowercase }));
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);
}

TEST(SessionFilesUploadTest, KeepsBackslashesInFileNames)
{
   // browsers percent-encode only CR, LF and '"' in a file name (#18854), so
   // a backslash is part of the name, not an escape
   std::vector<std::string> fileNames = { "a\\b.txt", "trailing\\", "a%22b%22.txt" };
   for (const std::string& fileName : fileNames)
   {
      Parsed parsed = parse(formBody({ filePart(kPayload, fileName), targetDirectoryPart() }));
      ASSERT_FALSE(parsed.error) << fileName;
      EXPECT_EQ(fileName, parsed.fileName);
   }
}

TEST(SessionFilesUploadTest, KeepsQuotesInTheTargetDirectory)
{
   // browsers percent-encode quotes in file names, but send field values as-is
   std::string directory = "/home/user/x\"y";
   Parsed parsed = parse(formBody({ filePart(kPayload), targetDirectoryPart(directory) }));
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ(directory, parsed.targetDirectory);
}

TEST(SessionFilesUploadTest, RejectsPartsThatAreNotNamedFormData)
{
   std::vector<std::string> parts = {
      "Content-Type: text/plain\r\n\r\nno disposition",
      "\r\nno headers at all",
      part("attachment; name=\"File\"; filename=\"hello.txt\"", kPayload),
      part("form-data; filename=\"hello.txt\"", kPayload)
   };

   for (const std::string& badPart : parts)
      EXPECT_TRUE(parse(formBody({ badPart, targetDirectoryPart() })).error) << badPart;
}

TEST(SessionFilesUploadTest, RejectsABodyWithoutTheCloseDelimiter)
{
   std::string body = browserBody();
   std::size_t closeEnd = body.size() - 2;

   for (std::size_t size = 0; size < closeEnd; size++)
      EXPECT_TRUE(parse(body.substr(0, size)).error) << "truncated to " << size;

   EXPECT_FALSE(parse(body.substr(0, closeEnd)).error);
}

TEST(SessionFilesUploadTest, KeepsLinesThatOnlyStartLikeADelimiter)
{
   // a delimiter is the boundary then "--", or transport padding and a CRLF;
   // anything else after the boundary is file data
   std::string delimiter = "\r\n--" + kBoundary;
   std::string payload = "a" + delimiter + "x\r\n" + delimiter + " x" + delimiter + "-x" + delimiter + " \t\rx" + delimiter + "\n";
   std::string body = browserBody(payload);

   Parsed parsed = parse(body);
   ASSERT_FALSE(parsed.error);
   EXPECT_EQ(payload, parsed.payload);
   EXPECT_EQ(kTargetDirectory, parsed.targetDirectory);

   EXPECT_EQ("", firstSplitMismatch(body));
}

TEST(SessionFilesUploadTest, LimitsHeaderAndFieldSizes)
{
   // part headers that never end
   UploadFormParser parser(kBoundary, [](const char*, std::size_t) { return Success(); });
   std::string unterminated = "--" + kBoundary + "\r\nX-Padding: " + std::string(70 * 1024, 'x');
   EXPECT_TRUE(parser.consume(unterminated, false));

   std::string longDirectory = "/" + std::string(70 * 1024, 'd');
   EXPECT_TRUE(parse(formBody({ filePart(kPayload), targetDirectoryPart(longDirectory) })).error);
}

TEST(SessionFilesUploadTest, StopsWhenTheSinkFails)
{
   int calls = 0;
   UploadFormParser parser(kBoundary, [&](const char*, std::size_t)
   {
      ++calls;
      return core::systemError(boost::system::errc::io_error, ERROR_LOCATION);
   });

   EXPECT_TRUE(parser.consume(browserBody(), true));
   EXPECT_EQ(1, calls);
}

TEST(SessionFilesUploadTest, HandlerStoresAChunkedUpload)
{
   FilePath targetDirectory = module_context::tempFile("upload-target", "");
   ASSERT_FALSE(targetDirectory.ensureDirectory());

   std::string payload = randomBytes(64 * 1024);
   std::string body = formBody({ filePart(payload), targetDirectoryPart(targetDirectory.getAbsolutePath()) });

   // the final chunk is too short to hold the targetDirectory trailer
   UploadResult result = upload(body, { 1000, body.size() - 7 });
   EXPECT_EQ(std::vector<bool>({ true, true, true }), result.keepGoing);
   EXPECT_EQ(1, result.responses);
   EXPECT_EQ(0, result.errorCode);

   std::string fileName;
   std::string tmpFilePath;
   std::string uploadedTargetDirectory;
   EXPECT_FALSE(core::json::readObject(result.token, "filename", fileName));
   EXPECT_FALSE(core::json::readObject(result.token, "uploadedTempFile", tmpFilePath));
   EXPECT_FALSE(core::json::readObject(result.token, "targetDirectory", uploadedTargetDirectory));
   EXPECT_EQ("hello.txt", fileName);
   EXPECT_EQ(targetDirectory.getAbsolutePath(), uploadedTargetDirectory);

   FilePath tmpFile(tmpFilePath);
   EXPECT_TRUE(fileContents(tmpFile) == payload);

   tmpFile.removeIfExists();
   targetDirectory.removeIfExists();
}

TEST(SessionFilesUploadTest, HandlerStoresAnEmptyFile)
{
   UploadResult result = upload(browserBody(""), {});
   EXPECT_EQ(0, result.errorCode);

   std::string tmpFilePath;
   ASSERT_FALSE(core::json::readObject(result.token, "uploadedTempFile", tmpFilePath));

   FilePath tmpFile(tmpFilePath);
   EXPECT_TRUE(tmpFile.exists());
   EXPECT_EQ(0u, tmpFile.getSize());

   tmpFile.removeIfExists();
}

TEST(SessionFilesUploadTest, HandlerRejectsAnUploadWithNoFileChosen)
{
   std::size_t filesBefore = uploadedFileCount();

   UploadResult result = upload(formBody({ filePart("", ""), targetDirectoryPart() }), {});
   EXPECT_EQ(std::vector<bool>({ false }), result.keepGoing);
   EXPECT_EQ(1, result.responses);
   EXPECT_EQ(static_cast<int>(core::json::errc::ParamInvalid), result.errorCode);
   EXPECT_TRUE(result.token.isEmpty());

   EXPECT_EQ(filesBefore, uploadedFileCount());
}

TEST(SessionFilesUploadTest, HandlerRejectsADelimiterLineInThePartHeaders)
{
   std::size_t filesBefore = uploadedFileCount();

   // the old driver ended the file data at the last delimiter, which here
   // comes before the data starts, and computed a negative length
   std::string fileHeader = "Content-Disposition: form-data; name=\"File\"; filename=\"hello.txt\"\r\n";
   std::string body = formBody({ fileHeader + "--" + kBoundary + "\r\n" + targetDirectoryPart() });

   UploadResult result = upload(body, {});
   EXPECT_EQ(std::vector<bool>({ false }), result.keepGoing);
   EXPECT_EQ(1, result.responses);
   EXPECT_EQ(static_cast<int>(core::json::errc::ParamInvalid), result.errorCode);
   EXPECT_TRUE(result.token.isEmpty());

   EXPECT_EQ(filesBefore, uploadedFileCount());
}

TEST(SessionFilesUploadTest, HandlerRejectsAMalformedBodyAndRemovesTheTempFile)
{
   std::size_t filesBefore = uploadedFileCount();

   // no close delimiter
   std::string body = browserBody();
   body.resize(body.size() - 4);

   UploadResult result = upload(body, { 50 });
   EXPECT_EQ(std::vector<bool>({ true, false }), result.keepGoing);
   EXPECT_EQ(1, result.responses);
   EXPECT_NE(0, result.errorCode);
   EXPECT_TRUE(result.token.isEmpty());

   EXPECT_EQ(filesBefore, uploadedFileCount());
}

TEST(SessionFilesUploadTest, HandlerDropsAnUploadItsClientAbandoned)
{
   std::size_t filesBefore = uploadedFileCount();

   std::string body = browserBody();
   core::http::Request request;
   setUploadHeaders(body, &request);

   int responses = 0;
   auto cont = [&](core::http::Response*) { ++responses; };

   // the session connection ends an upload whose client went away with an
   // empty call marked complete, short of the Content-Length
   EXPECT_TRUE(handleFileUploadRequestForTesting(request, body.substr(0, 150), false, cont));
   EXPECT_FALSE(handleFileUploadRequestForTesting(request, std::string(), true, cont));
   EXPECT_EQ(0, responses);
   EXPECT_EQ(filesBefore, uploadedFileCount());

   // nothing is left over for a later request at the same address
   UploadResult result = upload(request, body, {});
   EXPECT_EQ(0, result.errorCode);

   std::string tmpFilePath;
   ASSERT_FALSE(core::json::readObject(result.token, "uploadedTempFile", tmpFilePath));

   FilePath tmpFile(tmpFilePath);
   EXPECT_TRUE(fileContents(tmpFile) == kPayload);

   tmpFile.removeIfExists();
}

TEST(SessionFilesUploadTest, HandlerIgnoresAnUploadAbandonedBeforeItsFirstChunk)
{
   std::size_t filesBefore = uploadedFileCount();

   core::http::Request request;
   setUploadHeaders(browserBody(), &request);

   int responses = 0;
   auto cont = [&](core::http::Response*) { ++responses; };

   EXPECT_FALSE(handleFileUploadRequestForTesting(request, std::string(), true, cont));
   EXPECT_EQ(0, responses);
   EXPECT_EQ(filesBefore, uploadedFileCount());
}

TEST(SessionFilesUploadTest, ResponsesEscapeMarkupForTheBrowser)
{
   // the browser parses the response as HTML before FileUploadDialog reads it
   // back, so markup in an error message must not survive literally; the
   // markup goes in the error's own message, which is what reaches the body
   // (a description is an error property, and is not part of the summary)
   const std::string message = "unzip: <b>a.txt</b> & b.txt";
   Error error(boost::system::errc::make_error_code(boost::system::errc::io_error),
               message,
               ERROR_LOCATION);
   core::json::JsonRpcResponse jsonRpcResponse;
   jsonRpcResponse.setError(error);

   core::http::Response response;
   EXPECT_FALSE(setUploadJsonRpcResponse(jsonRpcResponse, &response));
   EXPECT_EQ("text/html", response.contentType());

   const std::string& body = response.body();
   EXPECT_EQ(std::string::npos, body.find_first_of("<>&"));

   core::json::Value value;
   ASSERT_FALSE(value.parse(body));
   ASSERT_TRUE(value.isObject());
   core::json::Object errorJson, executionErrorJson;
   ASSERT_FALSE(core::json::readObject(value.getObject(), "error", errorJson));
   ASSERT_FALSE(core::json::readObject(errorJson, "error", executionErrorJson));
   std::string parsedMessage;
   ASSERT_FALSE(core::json::readObject(executionErrorJson, "message", parsedMessage));
   EXPECT_NE(std::string::npos, parsedMessage.find(message));
}

TEST(SessionFilesUploadTest, RejectsAFileOverTheSizeLimit)
{
   core::http::Response withinLimit;
   EXPECT_TRUE(validateUploadedFileSize(1024, 1024, &withinLimit));
   EXPECT_TRUE(withinLimit.body().empty());

   core::http::Response noLimit;
   EXPECT_TRUE(validateUploadedFileSize(1024 * 1024, 0, &noLimit));
   EXPECT_TRUE(noLimit.body().empty());

   core::http::Response overLimit;
   EXPECT_FALSE(validateUploadedFileSize(1025, 1024, &overLimit));
   EXPECT_EQ("text/html", overLimit.contentType());

   core::json::Value value;
   ASSERT_FALSE(value.parse(overLimit.body()));
   ASSERT_TRUE(value.isObject());
   core::json::Object errorJson;
   EXPECT_FALSE(core::json::readObject(value.getObject(), "error", errorJson));
}

namespace {

// Stands in for the session's monitor client while it is in scope and keeps
// the events sent to it, so a test can check what an upload reports for the
// audit log. Puts the session's own client back when it goes out of scope.
class RecordingMonitorClient : public monitor::Client
{
public:
   RecordingMonitorClient()
      : monitor::Client(std::string(), std::string(), false),
        pPrevious_(monitor::setClientForTests(this))
   {
   }

   ~RecordingMonitorClient() override
   {
      monitor::setClientForTests(pPrevious_);
   }

   void logMessage(const std::string&, core::log::LogLevel, const std::string&) override {}
   void sendMetrics(const std::vector<monitor::metrics::Metric>&) override {}
   void sendMultiMetrics(const std::vector<monitor::metrics::MultiMetric>&) override {}
   void logConsoleAction(const monitor::audit::ConsoleAction&) override {}

   void logEvent(const monitor::Event& event) override
   {
      events.push_back(event);
   }

   std::vector<monitor::Event> events;

private:
   monitor::Client* pPrevious_;
};

} // anonymous namespace

// A completed upload reports a session_file_upload event with the file name,
// which the monitor writes to the r-sessions audit log. The name is longer
// than the 32 characters events were once cut to.
TEST(SessionFilesUploadTest, HandlerReportsAnUploadEventWithTheFullFileName)
{
   const std::string fileName = "audit_upload_path_well_over_thirty_two_characters.bin";
   RecordingMonitorClient monitorClient;

   UploadResult result = upload(formBody({ filePart(kPayload, fileName), targetDirectoryPart() }), {});
   ASSERT_EQ(0, result.errorCode);

   ASSERT_EQ(1u, monitorClient.events.size());
   const monitor::Event& event = monitorClient.events.front();
   EXPECT_EQ(monitor::kSessionScope, event.scope());
   EXPECT_EQ(kSessionUploadEvent, event.id());
   EXPECT_EQ(fileName, event.data());

   std::string tmpFilePath;
   if (!core::json::readObject(result.token, "uploadedTempFile", tmpFilePath))
      FilePath(tmpFilePath).removeIfExists();
}

// A rejected upload stores nothing, so it reports no upload event.
TEST(SessionFilesUploadTest, HandlerReportsNoEventForARejectedUpload)
{
   RecordingMonitorClient monitorClient;

   UploadResult result = upload(formBody({ filePart("", ""), targetDirectoryPart() }), {});
   EXPECT_EQ(static_cast<int>(core::json::errc::ParamInvalid), result.errorCode);

   EXPECT_TRUE(monitorClient.events.empty());
}

} // namespace tests
} // namespace session
} // namespace rstudio
