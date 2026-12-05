/*
 * SessionRProtectStackTests.cpp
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

#include <gtest/gtest.h>

#include <r/RSexp.hpp>

namespace rstudio {
namespace session {
namespace tests {

namespace {

// how deep R's protect stack is, which is the index the next entry gets
int protectStackDepth()
{
   PROTECT_INDEX index;
   PROTECT_WITH_INDEX(R_NilValue, &index);
   UNPROTECT(1);
   return index;
}

// fails a test that leaves R's protect stack deeper or shallower than it found
// it. the tests run inside R's initialization, with no top-level prompt to
// reset the stack between them, so one test's imbalance would be every later
// test's: too shallow, and their PROTECT()s land on entries someone else still
// relies on (or, below zero, outside the stack)
class ProtectStackListener : public testing::EmptyTestEventListener
{
public:
   void OnTestStart(const testing::TestInfo&) override
   {
      depth_ = protectStackDepth();
   }

   void OnTestEnd(const testing::TestInfo&) override
   {
      int depth = protectStackDepth();
      if (depth == depth_)
         return;

      ADD_FAILURE()
            << "R's protect stack was " << depth_ << " deep before this test and " << depth << " after it. "
            << "Shallower: an R error unwound through a C++ frame that held a non-empty r::sexp::Protect; "
            << "R resets its stack before the jump, and where the jump runs C++ destructors (Windows), "
            << "the Protect then unprotects a second time. Deeper: a PROTECT() without its UNPROTECT().";
   }

private:
   int depth_ = 0;
};

// registered as the tests are, before main() runs them. gtest calls the
// listeners in reverse order as a test ends, so this one's failure is
// recorded before the printer reports the test's result
const bool s_listenerRegistered = []()
{
   testing::UnitTest::GetInstance()->listeners().Append(new ProtectStackListener());
   return true;
}();

} // anonymous namespace

} // namespace tests
} // namespace session
} // namespace rstudio
