/*
 * SessionAssistantTests.cpp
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

#include "SessionAssistant.hpp"

#include <memory>
#include <vector>

#include <gtest/gtest.h>

#include <core/FileSerializer.hpp>
#include <core/system/Process.hpp>

#include <session/SessionModuleContext.hpp>
#include <session/SessionSourceDatabase.hpp>
#include <session/prefs/UserPrefValues.hpp>

#include "SessionLSP.hpp"

namespace rstudio {
namespace session {
namespace tests {

using core::FilePath;
using modules::assistant::addPendingAgentRequestForTesting;
using modules::assistant::agentPathOverrideApplies;
using modules::assistant::AgentStderrTail;
using modules::assistant::AgentStdoutReader;
using modules::assistant::focusDocumentForTesting;
using modules::assistant::forwardDocChangeForTesting;
using modules::assistant::agentRequestTimeout;
using modules::assistant::agentStderrTail;
using modules::assistant::agentStdoutErrorSummary;
using modules::assistant::effectiveAssistantType;
using modules::assistant::isNesMissing;
using modules::assistant::nesLanguageServerPath;
using modules::assistant::queueAgentNotificationForTesting;
using modules::assistant::queueAgentReplyForTesting;
using modules::assistant::resetForNewAgentForTesting;
using modules::assistant::runBackgroundProcessingForTesting;
using modules::assistant::resendFocusForTesting;
using modules::assistant::ServicedClock;
using modules::assistant::syncOpenDocumentsForTesting;
using modules::assistant::writeQueuedAgentRequestsForTesting;
using std::chrono::milliseconds;
using std::chrono::seconds;
using std::chrono::steady_clock;

namespace {

std::string frame(const std::string& body)
{
   return "Content-Length: " + std::to_string(body.length()) + "\r\n\r\n" + body;
}

} // anonymous namespace

TEST(SessionAssistant, StdoutReaderReturnsAWholeResponse)
{
   AgentStdoutReader reader;
   EXPECT_EQ(reader.append(frame("{\"id\":1}")), std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderSplitsResponsesInOneRead)
{
   AgentStdoutReader reader;
   std::vector<std::string> expected{"{\"id\":1}", "{\"id\":2}"};
   EXPECT_EQ(reader.append(frame("{\"id\":1}") + frame("{\"id\":2}")), expected);
}

TEST(SessionAssistant, StdoutReaderJoinsAHeaderAndBodyReadSeparately)
{
   // The language server writes a header and its body separately, and a read
   // can return between the two.
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_TRUE(reader.append("Content-Length: 8\r\n\r\n", &errors).empty());
   EXPECT_EQ(reader.append("{\"id\":1}" + frame("{\"id\":2}"), &errors),
             (std::vector<std::string>{"{\"id\":1}", "{\"id\":2}"}));
   EXPECT_TRUE(errors.empty());
}

TEST(SessionAssistant, StdoutReaderKeepsAPartialBody)
{
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append("Content-Length: 8\r\n\r\n{\"id\"").empty());
   EXPECT_EQ(reader.append(":1}"), std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderKeepsAPartialHeader)
{
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append("Content-Len").empty());
   EXPECT_TRUE(reader.append("gth: 8\r\n").empty());
   EXPECT_EQ(reader.append("\r\n{\"id\":1}"), std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderSkipsBlankLinesAndMatchesTheHeaderWithoutCase)
{
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append("\r\n\n  ").empty());
   EXPECT_EQ(reader.append("content-length:  2\r\nContent-Type: x\r\n\r\n{}"),
             std::vector<std::string>{"{}"});
}

TEST(SessionAssistant, StdoutReaderSkipsAHeaderWithoutContentLength)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_EQ(reader.append("Content-Type: x\r\n\r\n{\"bad\":1}" + frame("{}"), &errors),
             std::vector<std::string>{"{}"});
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderSkipsAnInvalidContentLength)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   std::vector<std::string> expected{"{\"id\":1}", "{\"id\":2}"};
   EXPECT_EQ(reader.append("Content-Length: x\r\n\r\n{\"bad\":1}" + frame("{\"id\":1}") + frame("{\"id\":2}"), &errors),
             expected);
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderSkipsAnInvalidContentLengthWhoseNextHeaderComesLater)
{
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append("Content-Length: -5\r\n\r\n{\"bad\":1}").empty());
   EXPECT_EQ(reader.append(frame("{\"id\":1}")), std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderSkipsAnOversizedContentLength)
{
   AgentStdoutReader reader;
   EXPECT_EQ(reader.append("Content-Length: 999999999\r\n\r\n{}" + frame("{\"id\":1}")),
             std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderRecoversFromAContentLengthThatIsTooShort)
{
   AgentStdoutReader reader;
   std::vector<std::string> responses = reader.append("Content-Length: 1\r\n\r\n{}" + frame("{\"id\":1}"));
   ASSERT_FALSE(responses.empty());
   EXPECT_EQ(responses.back(), "{\"id\":1}");
}

TEST(SessionAssistant, StdoutReaderFillsAContentLengthThatIsTooLongWithTheNextMessage)
{
   // The excess can't be told apart from a body, so the next message is lost.
   AgentStdoutReader reader;
   std::string next = frame("{\"id\":1}");
   std::string body = "{}" + next;
   EXPECT_EQ(reader.append("Content-Length: " + std::to_string(body.length()) + "\r\n\r\n{}" + next),
             std::vector<std::string>{body});
}

TEST(SessionAssistant, StdoutReaderSkipsStrayOutputBeforeAHeader)
{
   AgentStdoutReader reader;
   std::vector<std::string> expected{"{}", "{\"id\":1}"};
   EXPECT_EQ(reader.append("warning\nContent-Length: 2\r\n\r\n{}" + frame("{\"id\":1}")), expected);
}

TEST(SessionAssistant, StdoutReaderCountsBytesNotCharacters)
{
   AgentStdoutReader reader;
   std::string body = "{\"s\":\"h\xc3\xa9llo\"}";
   std::vector<std::string> expected{body, "{}"};
   EXPECT_EQ(reader.append(frame(body) + frame("{}")), expected);
}

TEST(SessionAssistant, StdoutReaderKeepsAHeaderSplitAcrossReadsAfterAResponse)
{
   AgentStdoutReader reader;
   EXPECT_EQ(reader.append(frame("{}") + "Content-Le"), std::vector<std::string>{"{}"});
   EXPECT_EQ(reader.append("ngth: 8\r\n\r\n{\"id\":1}"), std::vector<std::string>{"{\"id\":1}"});
}

TEST(SessionAssistant, StdoutReaderClearDropsAPartialResponse)
{
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append("Content-Length: 8\r\n\r\n{\"id\"").empty());
   reader.clear();
   EXPECT_EQ(reader.append(frame("{}")), std::vector<std::string>{"{}"});
}

TEST(SessionAssistant, StdoutReaderSkipsAContentLengthWithSpaceBeforeTheColon)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   std::vector<std::string> expected{"{\"id\":1}", "{\"id\":2}"};
   EXPECT_EQ(reader.append("Content-Length : x\r\n\r\n" + frame("{\"id\":1}") + frame("{\"id\":2}"), &errors),
             expected);
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderResumesAtAHeaderBehindStrayOutput)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   std::vector<std::string> expected{"{}", "{\"id\":1}"};
   EXPECT_EQ(reader.append("warningContent-Length: 2\r\n\r\n{}" + frame("{\"id\":1}"), &errors), expected);
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderSkipsTwoInvalidHeadersInARow)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_EQ(reader.append("Content-Length: x\r\n\r\nContent-Length: 0\r\n\r\n" + frame("{\"id\":1}"), &errors),
             std::vector<std::string>{"{\"id\":1}"});
   EXPECT_EQ(errors.size(), 2u);
}

TEST(SessionAssistant, StdoutReaderUsesALaterContentLengthAfterAnInvalidOne)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_EQ(reader.append("Content-Length: x\r\nContent-Length: 2\r\n\r\n{}", &errors),
             std::vector<std::string>{"{}"});
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderKeepsABodyThatLooksLikeAHeader)
{
   AgentStdoutReader reader;
   std::string body = "{\"s\":\"Content-Length: 3\\r\\n\r\n\r\nxyz\"}";
   std::vector<std::string> expected{body, "{}"};
   EXPECT_EQ(reader.append(frame(body) + frame("{}")), expected);
}

TEST(SessionAssistant, StdoutReaderReadsABodyOneByteAtATime)
{
   AgentStdoutReader reader;
   std::string body = "{\"id\":1}";
   EXPECT_TRUE(reader.append("Content-Length: 8\r\n\r\n").empty());
   for (std::size_t i = 0; i + 1 < body.length(); i++)
      EXPECT_TRUE(reader.append(body.substr(i, 1)).empty());
   EXPECT_EQ(reader.append(body.substr(body.length() - 1)), std::vector<std::string>{body});
}

TEST(SessionAssistant, StdoutReaderDropsAHeaderThatDoesNotEnd)
{
   // Longer than the reader's 64 KiB limit for a header block.
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_TRUE(reader.append(std::string(64 * 1024 + 1, 'x'), &errors).empty());
   EXPECT_EQ(errors.size(), 1u);

   // None of the junk is kept, so the next header reads cleanly.
   EXPECT_EQ(reader.append(frame("{}"), &errors), std::vector<std::string>{"{}"});
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderKeepsAHeaderCutOffAfterAHeaderThatDoesNotEnd)
{
   // The body of an invalid header is junk, over the 64 KiB limit, and the
   // read ends partway into the next header's name.
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   std::string junk = "Content-Length: x\r\n\r\n" + std::string(100 * 1024, 'a');
   EXPECT_TRUE(reader.append(junk + "content-Len", &errors).empty());
   EXPECT_EQ(errors.size(), 2u);
   EXPECT_EQ(reader.append("gth: 8\r\n\r\n{\"id\":1}", &errors), std::vector<std::string>{"{\"id\":1}"});
   EXPECT_EQ(errors.size(), 2u);
}

TEST(SessionAssistant, StdoutReaderKeepsAHeaderCutOffAfterItsColon)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_TRUE(reader.append("Content-Length: x\r\n\r\n", &errors).empty());
   EXPECT_TRUE(reader.append(std::string(64 * 1024, 'a') + "Content-Length: 8\r\n", &errors).empty());
   EXPECT_EQ(errors.size(), 2u);
   EXPECT_EQ(reader.append("\r\n{\"id\":1}", &errors), std::vector<std::string>{"{\"id\":1}"});
   EXPECT_EQ(errors.size(), 2u);
}

TEST(SessionAssistant, StdoutReaderKeepsAWholeHeaderBlockCutOffInALaterHeader)
{
   // The read ends in "Content-", which also starts "Content-Length". Keeping
   // only that would drop the block's real Content-Length.
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   EXPECT_TRUE(reader.append(std::string(64 * 1024, 'a') + "Content-Length: 8\r\nContent-", &errors).empty());
   EXPECT_EQ(errors.size(), 1u);
   EXPECT_EQ(reader.append("Type: x\r\n\r\n{\"id\":1}", &errors), std::vector<std::string>{"{\"id\":1}"});
   EXPECT_EQ(errors.size(), 1u);
}

TEST(SessionAssistant, StdoutReaderResumesAtAHeaderWithSpaceBeforeTheColonBehindStrayOutput)
{
   // Junk that ends like the start of a header name is kept, and glues onto
   // the header that follows.
   AgentStdoutReader reader;
   EXPECT_TRUE(reader.append(std::string(64 * 1024 + 1, 'x') + "c").empty());
   EXPECT_EQ(reader.append("Content-Length : 2\r\n\r\n{}"), std::vector<std::string>{"{}"});
}

TEST(SessionAssistant, StdoutReaderShortensAnInvalidValueInItsError)
{
   AgentStdoutReader reader;
   std::vector<std::string> errors;
   reader.append("Content-Length: " + std::string(10000, '9') + "\r\n\r\n", &errors);
   ASSERT_EQ(errors.size(), 1u);
   EXPECT_LT(errors.front().length(), 100u);
}

TEST(SessionAssistant, StdoutErrorSummaryOfNoErrorsIsEmpty)
{
   EXPECT_EQ(agentStdoutErrorSummary({}), "");
}

TEST(SessionAssistant, StdoutErrorSummaryOfOneErrorIsThatError)
{
   EXPECT_EQ(agentStdoutErrorSummary({"bad header"}), "bad header");
}

TEST(SessionAssistant, StdoutErrorSummaryCountsTheErrorsAfterTheFirst)
{
   EXPECT_EQ(agentStdoutErrorSummary({"first", "second", "third"}),
             "first (and 2 more in this read)");
}

TEST(SessionAssistant, StderrTailKeepsShortTextUnchanged)
{
   EXPECT_EQ(agentStderrTail("Error: boom", 100), "Error: boom");
}

TEST(SessionAssistant, StderrTailAtLimitUnchanged)
{
   std::string text(10, 'x');
   EXPECT_EQ(agentStderrTail(text, 10), text);
}

TEST(SessionAssistant, StderrTailKeepsTailAndNotesDroppedByteCount)
{
   // Node.js prints the (minified, huge) offending source line before the
   // error and stack trace, so the tail is the part worth keeping.
   std::string text = std::string(90, 'x') + "Error: boom";
   EXPECT_EQ(agentStderrTail(text, 11),
             "[... 90 bytes truncated ...] Error: boom");
}

TEST(SessionAssistant, StderrTailDoesNotStartMidUtf8Character)
{
   // U+00E9 is 0xC3 0xA9 in UTF-8. A limit of 3 would start the tail on the
   // continuation byte 0xA9; the tail must skip forward past it so the
   // result stays valid UTF-8 (it is later embedded in JSON).
   std::string text = "aa\xC3\xA9zz";
   EXPECT_EQ(agentStderrTail(text, 3), "[... 4 bytes truncated ...] zz");
}

TEST(SessionAssistant, StderrAccumulatorUnderLimitHasNoMarker)
{
   AgentStderrTail acc(10);
   acc.append("abc");
   acc.append("def");
   EXPECT_EQ(acc.text(), "abcdef");
}

TEST(SessionAssistant, StderrAccumulatorCountsDroppedBytesCumulatively)
{
   // The marker's count must track raw bytes dropped across appends -- it
   // must not count previously-added marker text as stderr, nor reset when a
   // later chunk arrives.
   AgentStderrTail acc(10);
   acc.append(std::string(25, 'x') + "END");
   EXPECT_EQ(acc.text(), "[... 18 bytes truncated ...] xxxxxxxEND");
   acc.append("12345");
   EXPECT_EQ(acc.text(), "[... 23 bytes truncated ...] xxEND12345");
}

TEST(SessionAssistant, StderrAccumulatorSetReplacesAndResetsCount)
{
   AgentStderrTail acc(10);
   acc.append(std::string(20, 'x'));
   acc.set("boom");
   EXPECT_EQ(acc.text(), "boom");
}

TEST(SessionAssistant, StderrAccumulatorClearEmpties)
{
   AgentStderrTail acc(10);
   acc.append(std::string(20, 'x'));
   acc.clear();
   EXPECT_EQ(acc.text(), "");
   acc.append("ok");
   EXPECT_EQ(acc.text(), "ok");
}

TEST(SessionAssistant, StderrAccumulatorSkipsUtf8ContinuationAtCut)
{
   // U+00E9 is 0xC3 0xA9 in UTF-8; the cut lands on the continuation byte
   // and must move past it, counting it as dropped.
   AgentStderrTail acc(3);
   acc.append("aa\xC3\xA9zz");
   EXPECT_EQ(acc.text(), "[... 4 bytes truncated ...] zz");
}

namespace {

// Creates a NES language server script named `fileName` under a fresh
// temporary installation directory, and returns that directory.
FilePath createNesInstallation(const std::string& fileName)
{
   FilePath installDir;
   FilePath::tempFilePath(installDir);

   FilePath script = installDir.completeChildPath("dist/nes").completeChildPath(fileName);
   script.getParent().ensureDirectory();
   core::writeStringToFile(script, "// mock language server");

   return installDir;
}

} // anonymous namespace

TEST(SessionAssistant, NesLanguageServerPathEmptyWhenNoInstallationLocated)
{
   EXPECT_TRUE(nesLanguageServerPath(FilePath()).isEmpty());
}

TEST(SessionAssistant, NesLanguageServerPathEmptyWhenInstallationHasNoNesScript)
{
   FilePath installDir;
   FilePath::tempFilePath(installDir);
   installDir.ensureDirectory();

   EXPECT_TRUE(nesLanguageServerPath(installDir).isEmpty());

   installDir.removeIfExists();
}

TEST(SessionAssistant, NesLanguageServerPathResolvesWithinGivenInstallation)
{
   // The script must be found under the installation that was passed in --
   // e.g. a system-wide or bundled install -- rather than under a fixed
   // location.
   FilePath installDir = createNesInstallation("language-server.cjs");

   EXPECT_EQ(nesLanguageServerPath(installDir).getAbsolutePath(),
             installDir.completeChildPath("dist/nes/language-server.cjs").getAbsolutePath());

   installDir.removeIfExists();
}

TEST(SessionAssistant, NesLanguageServerPathFallsBackToJsScript)
{
   FilePath installDir = createNesInstallation("language-server.js");

   EXPECT_EQ(nesLanguageServerPath(installDir).getAbsolutePath(),
             installDir.completeChildPath("dist/nes/language-server.js").getAbsolutePath());

   installDir.removeIfExists();
}

TEST(SessionAssistant, NesLanguageServerPathPrefersCjsScript)
{
   FilePath installDir = createNesInstallation("language-server.cjs");
   core::writeStringToFile(
      installDir.completeChildPath("dist/nes/language-server.js"), "// mock");

   EXPECT_EQ(nesLanguageServerPath(installDir).getAbsolutePath(),
             installDir.completeChildPath("dist/nes/language-server.cjs").getAbsolutePath());

   installDir.removeIfExists();
}

TEST(SessionAssistant, NesNotMissingWhenNoInstallationLocated)
{
   // With nothing installed yet, an install may still bring NES, so Posit AI
   // stays selectable.
   EXPECT_FALSE(isNesMissing(FilePath()));
}

TEST(SessionAssistant, NesMissingWhenInstallationHasNoNesScript)
{
   FilePath installDir;
   FilePath::tempFilePath(installDir);
   installDir.ensureDirectory();

   EXPECT_TRUE(isNesMissing(installDir));

   installDir.removeIfExists();
}

TEST(SessionAssistant, NesNotMissingWhenInstallationHasNesScript)
{
   FilePath installDir = createNesInstallation("language-server.cjs");

   EXPECT_FALSE(isNesMissing(installDir));

   installDir.removeIfExists();
}

TEST(SessionAssistant, EffectiveAssistantTypeIsNoneForPositWithoutNes)
{
   EXPECT_EQ(effectiveAssistantType(kAssistantPosit, true), kAssistantNone);
}

TEST(SessionAssistant, EffectiveAssistantTypeKeepsPositWithNes)
{
   EXPECT_EQ(effectiveAssistantType(kAssistantPosit, false), kAssistantPosit);
}

TEST(SessionAssistant, EffectiveAssistantTypeKeepsOtherAssistantsWithoutNes)
{
   EXPECT_EQ(effectiveAssistantType(kAssistantCopilot, true), kAssistantCopilot);
   EXPECT_EQ(effectiveAssistantType(kAssistantNone, true), kAssistantNone);
}

TEST(SessionAssistant, AgentPathOverrideDoesNotApplyWhenAbsent)
{
   EXPECT_FALSE(agentPathOverrideApplies(kAssistantPosit, false, false, false));
   EXPECT_FALSE(agentPathOverrideApplies(kAssistantCopilot, false, false, false));
}

TEST(SessionAssistant, AgentPathOverrideAppliesWithoutHelpers)
{
   EXPECT_TRUE(agentPathOverrideApplies(kAssistantPosit, true, false, false));
   EXPECT_TRUE(agentPathOverrideApplies(kAssistantCopilot, true, false, false));
}

TEST(SessionAssistant, AgentPathOverrideIgnoredByPositHelper)
{
   // A Posit Assistant helper launches the installation's own language
   // server, so the override can't supply NES for Posit AI.
   EXPECT_FALSE(agentPathOverrideApplies(kAssistantPosit, true, true, false));
   EXPECT_TRUE(agentPathOverrideApplies(kAssistantCopilot, true, true, false));
}

TEST(SessionAssistant, AgentPathOverrideIgnoredByCopilotHelper)
{
   EXPECT_FALSE(agentPathOverrideApplies(kAssistantCopilot, true, false, true));
   EXPECT_TRUE(agentPathOverrideApplies(kAssistantPosit, true, false, true));
}

TEST(SessionAssistant, ServicedClockCountsShortGaps)
{
   auto start = steady_clock::now();
   ServicedClock clock(seconds(1));
   clock.tick(start);
   EXPECT_EQ(clock.elapsed(), steady_clock::duration::zero());

   clock.tick(start + milliseconds(500));
   clock.tick(start + milliseconds(1500));
   EXPECT_EQ(clock.elapsed(), milliseconds(1500));
}

TEST(SessionAssistant, ServicedClockCapsLongGaps)
{
   auto start = steady_clock::now();
   ServicedClock clock(seconds(1));
   clock.tick(start);
   clock.tick(start + seconds(30));
   EXPECT_EQ(clock.elapsed(), seconds(1));
}

TEST(SessionAssistant, ServicedClockIgnoresTimeGoingBackwards)
{
   auto start = steady_clock::now();
   ServicedClock clock(seconds(1));
   clock.tick(start);
   clock.tick(start - milliseconds(500));
   EXPECT_EQ(clock.elapsed(), steady_clock::duration::zero());

   clock.tick(start);
   EXPECT_EQ(clock.elapsed(), milliseconds(500));
}

TEST(SessionAssistant, InitializeGetsLongerTimeoutThanOtherRequests)
{
   EXPECT_EQ(agentRequestTimeout("initialize"), seconds(60));
   EXPECT_EQ(agentRequestTimeout("textDocument/inlineCompletion"), seconds(10));
}

namespace {

const char* const kCompletion = "textDocument/inlineCompletion";

// Simulated time for the background-processing passes below. It runs ahead of
// the real clock so each test's passes follow the previous test's.
steady_clock::time_point s_now = steady_clock::now();

// Run busy passes 100ms apart, as while R runs code that services events.
void serviceEventsFor(steady_clock::duration span)
{
   for (auto end = s_now + span; s_now < end; )
   {
      s_now += milliseconds(100);
      runBackgroundProcessingForTesting(false, s_now);
   }
}

void runIdlePass()
{
   runBackgroundProcessingForTesting(true, s_now);
}

// Register a pending request and collect its results. The results are shared
// with the request so that one a failed test leaves pending can still be
// resolved safely by a later test's sweep.
std::shared_ptr<std::vector<bool>> addRequest(const std::string& requestId,
                                              const std::string& method,
                                              bool written)
{
   auto results = std::make_shared<std::vector<bool>>();
   addPendingAgentRequestForTesting(requestId, method, written, s_now,
                                    [results](bool cancelled) { results->push_back(cancelled); });
   return results;
}

void queueReply(const std::string& requestId)
{
   queueAgentReplyForTesting(
      R"({"jsonrpc":"2.0","id":")" + requestId + R"(","result":{}})");
}

} // anonymous namespace

TEST(SessionAssistant, IdlePassKeepsRequestWithinTimeout)
{
   auto results = addRequest("within-timeout", kCompletion, true);

   serviceEventsFor(seconds(9));
   runIdlePass();
   EXPECT_TRUE(results->empty());

   queueReply("within-timeout");
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ false }));
}

TEST(SessionAssistant, IdlePassCancelsRequestJustPastTimeout)
{
   auto results = addRequest("at-timeout", kCompletion, true);

   serviceEventsFor(seconds(10));
   runIdlePass();
   EXPECT_TRUE(results->empty());

   serviceEventsFor(milliseconds(100));
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ true }));
}

TEST(SessionAssistant, IdlePassDeliversQueuedReplyToExpiredRequest)
{
   // A reply that arrived while R was busy must reach its request even
   // though the request is past its timeout by the time R is idle.
   auto results = addRequest("expired-with-reply", kCompletion, true);

   serviceEventsFor(seconds(11));
   queueReply("expired-with-reply");
   runIdlePass();

   EXPECT_EQ(*results, std::vector<bool>({ false }));
}

TEST(SessionAssistant, IdlePassCancelsExpiredRequestWithoutReply)
{
   auto results = addRequest("expired-without-reply", kCompletion, true);

   serviceEventsFor(seconds(11));
   runIdlePass();

   EXPECT_EQ(*results, std::vector<bool>({ true }));
}

TEST(SessionAssistant, BusyPassLeavesExpiredRequestPending)
{
   auto results = addRequest("expired-while-busy", kCompletion, true);

   serviceEventsFor(seconds(11));
   EXPECT_TRUE(results->empty());

   // An idle pass then cancels it, which also removes it from the pending map.
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ true }));
}

TEST(SessionAssistant, TimeBlockedWithoutServicingEventsIsNotChargedToRequest)
{
   // While R is blocked the agent's output isn't drained, so a large reply
   // can stall the agent until the first pass afterwards; the request must
   // still be pending when the reply follows on the next pass.
   auto results = addRequest("blocked", kCompletion, true);

   s_now += seconds(30);
   runIdlePass();
   EXPECT_TRUE(results->empty());

   queueReply("blocked");
   serviceEventsFor(milliseconds(100));
   EXPECT_EQ(*results, std::vector<bool>({ false }));
}

TEST(SessionAssistant, RequestWrittenAfterBlockGetsFullTimeout)
{
   // The first pass after R was blocked writes queued requests before the
   // background handler runs; the gap before the write mustn't count.
   runBackgroundProcessingForTesting(false, s_now);
   s_now += seconds(30);
   auto results = addRequest("written-after-block", kCompletion, true);

   serviceEventsFor(milliseconds(9900));
   runIdlePass();
   EXPECT_TRUE(results->empty());

   queueReply("written-after-block");
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ false }));
}

TEST(SessionAssistant, NewAgentCancelsPreviousAgentsRequests)
{
   auto held = addRequest("previous-agent-held", kCompletion, false);
   auto written = addRequest("previous-agent-written", kCompletion, true);

   resetForNewAgentForTesting();
   EXPECT_EQ(*held, std::vector<bool>({ true }));
   EXPECT_EQ(*written, std::vector<bool>({ true }));

   // A late reply for a cancelled request isn't delivered a second time.
   queueReply("previous-agent-written");
   runIdlePass();
   EXPECT_EQ(*written, std::vector<bool>({ true }));
}

// Records what would be written to the agent's stdin.
class RecordingAgentOperations : public core::system::ProcessOperations
{
public:
   core::Error writeToStdin(const std::string& input, bool) override
   {
      writes.push_back(input);
      return core::Success();
   }
   core::Error ptySetSize(int, int) override { return core::Success(); }
   core::Error ptyInterrupt() override { return core::Success(); }
   core::Error terminate() override { return core::Success(); }
   PidType getPid() override { return 0; }

   std::vector<std::string> writes;
};

TEST(SessionAssistant, NewAgentIsNotSentPreviousAgentsQueue)
{
   // The previous agent answered 'initialize' but exited before its
   // 'initialized' was written; the new agent must not receive it.
   queueAgentNotificationForTesting("initialized");
   resetForNewAgentForTesting();

   RecordingAgentOperations operations;
   writeQueuedAgentRequestsForTesting(operations);
   EXPECT_TRUE(operations.writes.empty());
}

// Write what a new agent is sent once it's initialized.
std::vector<std::string> writesAfterInitialization()
{
   // The second poll writes what was held until 'initialized' was written.
   queueAgentNotificationForTesting("initialized");
   RecordingAgentOperations operations;
   writeQueuedAgentRequestsForTesting(operations);
   writeQueuedAgentRequestsForTesting(operations);
   return operations.writes;
}

// Whether the writes include a focus notification for uri, or for any
// document when uri is empty.
bool containsFocus(const std::vector<std::string>& writes, const std::string& uri)
{
   for (const std::string& write : writes)
   {
      if (write.find("textDocument/didFocus") != std::string::npos &&
          write.find(uri) != std::string::npos)
         return true;
   }
   return false;
}

// The didOpen notification among the writes for uri, or "" if there is none.
std::string didOpenFor(const std::vector<std::string>& writes, const std::string& uri)
{
   for (const std::string& write : writes)
   {
      if (write.find("textDocument/didOpen") != std::string::npos &&
          write.find(uri) != std::string::npos)
         return write;
   }
   return std::string();
}

// Documents (R, unless another type is given) in the source database, as the
// editor has them open.
class FocusedDocumentTest : public ::testing::Test
{
protected:
   void SetUp() override
   {
      FilePath::tempFilePath(dir_);
      dir_.ensureDirectory();
      resetForNewAgentForTesting();
   }

   void TearDown() override
   {
      // As closing a document does; the event clears the database's record
      // of the document's path, which remove() leaves.
      for (const std::string& id : ids_)
      {
         std::string path;
         source_database::getPath(id, &path);
         source_database::remove(id);
         source_database::events().onDocRemoved(id, path);
      }
      dir_.removeIfExists();
   }

   std::string openDocument(const std::string& fileName,
                            const std::string& type = kSourceDocumentTypeRSource)
   {
      auto pDoc = boost::make_shared<source_database::SourceDocument>(type);
      moveTo(pDoc, fileName);
      ids_.push_back(pDoc->id());
      return pDoc->id();
   }

   // As saving the document under a new name does.
   void rename(const std::string& id, const std::string& fileName)
   {
      auto pDoc = boost::make_shared<source_database::SourceDocument>();
      EXPECT_FALSE(source_database::get(id, pDoc));
      moveTo(pDoc, fileName);
   }

   // As a Save As does before the document is written to the source
   // database: the new name leads to the document, which still has the old
   // one. Returns the URI of the new name.
   std::string startSaveAs(const std::string& id, const std::string& fileName)
   {
      auto pDoc = boost::make_shared<source_database::SourceDocument>();
      EXPECT_FALSE(source_database::get(id, pDoc));
      std::string oldPath = pDoc->path();

      FilePath path = dir_.completeChildPath(fileName);
      EXPECT_FALSE(path.getParent().ensureDirectory());
      core::writeStringToFile(path, "x <- 1\n");
      EXPECT_FALSE(pDoc->setPathAndContents(module_context::createAliasedPath(path)));
      source_database::events().onDocRenamed(oldPath, pDoc);
      return modules::lsp::uriFromDocument(pDoc);
   }

   std::string uri(const std::string& id)
   {
      auto pDoc = boost::make_shared<source_database::SourceDocument>();
      EXPECT_FALSE(source_database::get(id, pDoc));
      return modules::lsp::uriFromDocument(pDoc);
   }

private:
   // Document paths are aliased to the home directory, as the session stores
   // them; source_database::getId() looks documents up by that form.
   void moveTo(boost::shared_ptr<source_database::SourceDocument> pDoc,
               const std::string& fileName)
   {
      FilePath path = dir_.completeChildPath(fileName);
      EXPECT_FALSE(path.getParent().ensureDirectory());
      core::writeStringToFile(path, "x <- 1\n");
      EXPECT_FALSE(pDoc->setPathAndContents(module_context::createAliasedPath(path)));
      EXPECT_FALSE(source_database::put(pDoc));
   }

   FilePath dir_;
   std::vector<std::string> ids_;
};

TEST_F(FocusedDocumentTest, NewAgentIsSentFocusFromBeforeItStarted)
{
   // Focus changes while no agent runs (as here) are recorded, not sent.
   std::string id = openDocument("focused.R");
   focusDocumentForTesting(id);

   resetForNewAgentForTesting();
   resendFocusForTesting();
   EXPECT_TRUE(containsFocus(writesAfterInitialization(), uri(id)));
}

TEST_F(FocusedDocumentTest, NewAgentIsSentFocusedDocumentsNewName)
{
   std::string id = openDocument("before.R");
   std::string before = uri(id);
   focusDocumentForTesting(id);
   rename(id, "after.R");

   resetForNewAgentForTesting();
   resendFocusForTesting();
   std::vector<std::string> writes = writesAfterInitialization();
   EXPECT_TRUE(containsFocus(writes, uri(id)));
   EXPECT_FALSE(containsFocus(writes, before));
}

TEST_F(FocusedDocumentTest, NewAgentIsNotSentFocusOfClosedDocument)
{
   std::string id = openDocument("closed.R");
   focusDocumentForTesting(id);
   source_database::remove(id);

   resetForNewAgentForTesting();
   resendFocusForTesting();
   EXPECT_FALSE(containsFocus(writesAfterInitialization(), ""));
}

TEST_F(FocusedDocumentTest, NewAgentIsSentOpenContainerfileAsDockerfile)
{
   std::string id = openDocument("Containerfile", "dockerfile");

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   std::string didOpen = didOpenFor(writesAfterInitialization(), uri(id));
   EXPECT_NE(didOpen.find("\"languageId\":\"dockerfile\""), std::string::npos) << didOpen;
}

TEST_F(FocusedDocumentTest, NewAgentIsSentOpenCMakeFilesAsCMake)
{
   // A script by its extension, and a listfile by its name
   std::string script = openDocument("helpers.cmake", "cmake");
   std::string listfile = openDocument("CMakeLists.txt", "cmake_lists");

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   std::vector<std::string> writes = writesAfterInitialization();
   for (const std::string& id : { script, listfile })
   {
      std::string didOpen = didOpenFor(writes, uri(id));
      EXPECT_NE(didOpen.find("\"languageId\":\"cmake\""), std::string::npos) << didOpen;
   }
}

TEST_F(FocusedDocumentTest, NewAgentIsSentDockerfileByNameAheadOfExtension)
{
   // As didOpen sends it when the document opens while the agent runs
   std::string id = openDocument("Containerfile.py", kSourceDocumentTypePython);

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   std::string didOpen = didOpenFor(writesAfterInitialization(), uri(id));
   EXPECT_NE(didOpen.find("\"languageId\":\"dockerfile\""), std::string::npos) << didOpen;
}

TEST_F(FocusedDocumentTest, NewAgentIsSentRDocumentWithDockerfileNameAsR)
{
   // As didOpen sends it when the document opens while the agent runs
   std::string id = openDocument("Dockerfile.R");

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   std::string didOpen = didOpenFor(writesAfterInitialization(), uri(id));
   EXPECT_NE(didOpen.find("\"languageId\":\"r\""), std::string::npos) << didOpen;
}

// R documents that are not sent while open: hidden ones, such as .Rprofile,
// often hold tokens, as other hidden files do.
class UnsentRDocumentTest : public FocusedDocumentTest,
                            public ::testing::WithParamInterface<const char*>
{
};

INSTANTIATE_TEST_SUITE_P(SessionAssistant,
                         UnsentRDocumentTest,
                         ::testing::Values(".Rprofile",
                                           ".secrets.R",
                                           ".config/setup.R",
                                           ".config/nested/setup.R",
                                           "Rprofile.site"));

TEST_P(UnsentRDocumentTest, NewAgentIsNotSentOpenDocument)
{
   std::string id = openDocument(GetParam());

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   EXPECT_EQ(didOpenFor(writesAfterInitialization(), uri(id)), "");
}

TEST_P(UnsentRDocumentTest, NewAgentIsNotSentFocus)
{
   std::string id = openDocument(GetParam());
   focusDocumentForTesting(id);

   resetForNewAgentForTesting();
   resendFocusForTesting();
   EXPECT_FALSE(containsFocus(writesAfterInitialization(), uri(id)));
}

TEST_F(FocusedDocumentTest, NewAgentIsNotSentOpenQuartoDocumentInHiddenFolder)
{
   std::string id = openDocument(".config/notes.qmd", kSourceDocumentTypeQuartoMarkdown);

   resetForNewAgentForTesting();
   syncOpenDocumentsForTesting();
   EXPECT_EQ(didOpenFor(writesAfterInitialization(), uri(id)), "");
}

TEST_F(FocusedDocumentTest, NewAgentIsSentFocusOfRDocumentReachedThroughDotFolders)
{
   // As file.edit("./sub/../analysis.R") opens it
   std::string id = openDocument("./sub/../analysis.R");
   focusDocumentForTesting(id);

   resetForNewAgentForTesting();
   resendFocusForTesting();
   EXPECT_TRUE(containsFocus(writesAfterInitialization(), uri(id)));
}

TEST_F(FocusedDocumentTest, NewAgentIsSentFocusOfRDocumentWithoutExtension)
{
   std::string id = openDocument("Rprofile");
   focusDocumentForTesting(id);

   resetForNewAgentForTesting();
   resendFocusForTesting();
   EXPECT_TRUE(containsFocus(writesAfterInitialization(), uri(id)));
}

// Whether the writes include a change notification for uri.
bool containsChange(const std::vector<std::string>& writes, const std::string& uri)
{
   for (const std::string& write : writes)
   {
      if (write.find("textDocument/didChange") != std::string::npos &&
          write.find(uri) != std::string::npos)
         return true;
   }
   return false;
}

TEST_F(FocusedDocumentTest, AgentIsSentChangeSavedUnderANewName)
{
   std::string id = openDocument("analysis.R");
   resetForNewAgentForTesting();

   std::string newUri = startSaveAs(id, "renamed.R");
   forwardDocChangeForTesting(newUri, "y <- 2");
   EXPECT_TRUE(containsChange(writesAfterInitialization(), newUri));
}

TEST_F(FocusedDocumentTest, AgentIsNotSentChangeSavedUnderAHiddenName)
{
   std::string id = openDocument("analysis.R");
   resetForNewAgentForTesting();

   std::string newUri = startSaveAs(id, ".config/setup.R");
   forwardDocChangeForTesting(newUri, "token <- 'secret'");
   EXPECT_FALSE(containsChange(writesAfterInitialization(), newUri));
}

TEST(SessionAssistant, InitializeOutlastsRequestTimeout)
{
   auto results = addRequest("initialize", "initialize", true);

   serviceEventsFor(seconds(30));
   runIdlePass();
   EXPECT_TRUE(results->empty());

   serviceEventsFor(seconds(31));
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ true }));
}

TEST(SessionAssistant, HeldRequestOutlastsRequestTimeout)
{
   // A request held unwritten while the agent initializes is timed as
   // generously as 'initialize' itself.
   auto results = addRequest("held", kCompletion, false);

   serviceEventsFor(seconds(30));
   runIdlePass();
   EXPECT_TRUE(results->empty());

   serviceEventsFor(seconds(31));
   runIdlePass();
   EXPECT_EQ(*results, std::vector<bool>({ true }));
}

} // end namespace tests
} // end namespace session
} // end namespace rstudio
