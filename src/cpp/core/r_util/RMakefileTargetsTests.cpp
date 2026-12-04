/*
 * RMakefileTargetsTests.cpp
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

#include <core/r_util/RMakefileTargets.hpp>

#include <gtest/gtest.h>

namespace rstudio {
namespace core {
namespace r_util {
namespace {

typedef std::vector<std::string> Targets;

TEST(RMakefileTargetsTests, FindsRuleTargetsInOrder)
{
   const char* makefile = R"(
all: build

build: main.o
	$(CC) -o app main.o

clean:
	rm -f app *.o
)";

   EXPECT_EQ(Targets({ "all", "build", "clean" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, NothingInAnEmptyMakefile)
{
   EXPECT_TRUE(makefileTargets("").empty());
   EXPECT_TRUE(makefileTargets("# nothing to build\n\n").empty());
}

// As in the makefile at the top of the R sources.
TEST(RMakefileTargetsTests, FindsEachTargetOfAMultiTargetRule)
{
   const char* makefile = R"(
check check-devel check-all check-recommended: FORCE
	@(cd tests && $(MAKE) $@)

install install-strip: installdirs svnonly
	@for d in $(SUBDIRS); do (cd $${d} && $(MAKE) $@) || exit 1; done

FORCE:
)";

   EXPECT_EQ(
      Targets({ "check", "check-devel", "check-all", "check-recommended", "install", "install-strip" }),
      makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, TargetsAreListedOnce)
{
   const char* makefile = R"(
all: one
all: two
one two::
	touch $@
)";

   EXPECT_EQ(Targets({ "all", "one", "two" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, SkipsFilesPatternsAndSpecialTargets)
{
   const char* makefile = R"(
.SUFFIXES: .c .o
.DEFAULT_GOAL := all

all: app
app: main.o util.o
main.o: main.c app.h
%.o: %.c
	$(CC) -c $<
$(OBJECTS): config.h
src/generated.c: src/template
Makefile: Makefile.in config.status
config.status: configure
)";

   EXPECT_EQ(Targets({ "all", "app" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, KeepsPhonyTargetsWhateverTheirName)
{
   const char* makefile = R"(
.PHONY: all docs.pdf $(MORE_PHONY)
.PHONY: lint

all:
docs.pdf:
other.pdf:
)";

   // "lint" has no rule here, but something (an included makefile, say)
   // must make it for it to be declared phony
   EXPECT_EQ(Targets({ "all", "docs.pdf", "lint" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, SkipsAssignments)
{
   const char* makefile = R"(
CC = gcc
PREFIX := /usr/local
SHELL ::= /bin/sh
URL = https://example.org:8080/
FLAGS ?= -O2
OBJECTS = $(SOURCES:.c=.o)
all: CFLAGS = -g
debug: private CFLAGS += -O0
all:
)";

   EXPECT_EQ(Targets({ "all" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, SkipsRecipesCommentsAndDirectives)
{
   const char* makefile = R"(
# usage: make all
include $(top_srcdir)/rules:common.mk
-include local.mk

ifeq ($(MODE),a:b)
fast: all
else
slow: all
endif

define HELP
usage: make all
endef

all: # everything
	@echo done: all
	@case x in y: ;; esac
)";

   EXPECT_EQ(Targets({ "fast", "slow", "all" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, JoinsContinuationLines)
{
   const char* makefile = "all: one \\\n"
                          "     two\n"
                          "\techo first; \\\n"
                          "echo second: third\n"
                          "SOURCES = a.c \\\n"
                          "   extra: b.c\n"
                          "docs:\n";

   EXPECT_EQ(Targets({ "all", "docs" }), makefileTargets(makefile));
}

TEST(RMakefileTargetsTests, ReadsWindowsLineEndings)
{
   EXPECT_EQ(
      Targets({ "all", "clean" }),
      makefileTargets("all: one \\\r\n two\r\n\techo done\r\nclean:\r\n"));
}

TEST(RMakefileTargetsTests, VariableReferencesAreNotRules)
{
   const char* makefile = R"(
$(info building: $(TARGET))
$(BUILD_DIR)/app: main.o
$(foreach dir,$(SUBDIRS),$(eval $(dir): ; $(MAKE) -C $(dir)))
${PROGRAMS:%=install-%}: install
test:
)";

   EXPECT_EQ(Targets({ "test" }), makefileTargets(makefile));
}

// A makefile is not trusted, and a target it names may be given to a shell.
TEST(RMakefileTargetsTests, TargetsNeedNoQuoting)
{
   const char* makefile = R"(
a;b:
a&b:
a|b:
a`b`:
a'b:
a"b:
a>b:
a*:
-n:
fine_1+2-3:
)";

   EXPECT_EQ(Targets({ "fine_1+2-3" }), makefileTargets(makefile));
}

} // anonymous namespace
} // namespace r_util
} // namespace core
} // namespace rstudio
