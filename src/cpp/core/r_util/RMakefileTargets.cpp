/*
 * RMakefileTargets.cpp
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

#include <set>

#include <boost/algorithm/string/classification.hpp>
#include <boost/algorithm/string/predicate.hpp>
#include <boost/algorithm/string/split.hpp>
#include <boost/algorithm/string/trim.hpp>
#include <boost/regex.hpp>

namespace rstudio {
namespace core {
namespace r_util {

namespace {

// The lines of a makefile as make reads them: a line ending in a backslash
// continues on the next one.
std::vector<std::string> logicalLines(const std::string& contents)
{
   std::vector<std::string> physicalLines;
   boost::algorithm::split(physicalLines, contents, boost::algorithm::is_any_of("\n"));

   std::vector<std::string> lines;
   bool continued = false;
   for (std::string line : physicalLines)
   {
      if (boost::algorithm::ends_with(line, "\r"))
         line.pop_back();

      bool continues = boost::algorithm::ends_with(line, "\\");
      if (continues)
         line.pop_back();

      if (continued)
         lines.back() += " " + line;
      else
         lines.push_back(line);

      continued = continues;
   }

   return lines;
}

std::string withoutComment(const std::string& line)
{
   for (std::size_t i = 0; i < line.size(); i++)
   {
      if (line[i] == '#' && (i == 0 || line[i - 1] != '\\'))
         return line.substr(0, i);
   }

   return line;
}

// A directive whose arguments hold a colon would otherwise read as a rule,
// e.g. "include $(dir)/a:b" or "ifeq ($(x),a:b)".
bool isDirective(const std::string& line)
{
   static const boost::regex reDirective(
      "(?:-include|include|sinclude|ifeq|ifneq|ifdef|ifndef|else|endif|"
      "define|endef|export|unexport|override|undefine|private|vpath)"
      "(?:\\s.*)?");

   return boost::regex_match(line, reDirective);
}

// Find the colon which separates the targets of a rule from its
// prerequisites; std::string::npos if the line is not a rule. A colon
// inside a variable reference, e.g. $(patsubst %.c,%.o,$(x:a=b)), is not
// one, and nor is the colon of an assignment (x := y, x = a:b).
std::size_t ruleSeparator(const std::string& line)
{
   int depth = 0;
   for (std::size_t i = 0; i < line.size(); i++)
   {
      char ch = line[i];
      if (ch == '(' || ch == '{')
      {
         depth++;
      }
      else if (ch == ')' || ch == '}')
      {
         depth--;
      }
      else if (depth == 0 && ch == '=')
      {
         return std::string::npos;
      }
      else if (depth == 0 && ch == ':')
      {
         std::size_t next = line.find_first_not_of(':', i);
         if (next != std::string::npos && line[next] == '=')
            return std::string::npos;

         return i;
      }
   }

   return std::string::npos;
}

// Whether the text after a rule's colon sets a variable for the targets
// (all: CFLAGS = -g), which names targets without saying how to make them.
bool isTargetVariable(const std::string& prerequisites)
{
   static const boost::regex reAssignment(
      "\\s*(?:(?:export|override|private)\\s+)*[A-Za-z0-9_.]+\\s*(?:[+?!]|:{1,3})?=.*");

   return boost::regex_match(prerequisites, reAssignment);
}

std::vector<std::string> words(const std::string& text)
{
   std::string trimmed = boost::algorithm::trim_copy(text);
   if (trimmed.empty())
      return {};

   std::vector<std::string> result;
   boost::algorithm::split(
      result,
      trimmed,
      boost::algorithm::is_space(),
      boost::algorithm::token_compress_on);
   return result;
}

// Leaves out patterns (%.o), variable references, paths and the special
// targets, which begin with a dot.
bool isPlainName(const std::string& target)
{
   static const boost::regex rePlainName("[A-Za-z0-9_][A-Za-z0-9_.+-]*");
   return boost::regex_match(target, rePlainName);
}

// Whether a target which is not declared phony is likely the name of a file
// the makefile builds, going by its name alone.
bool looksLikeFile(const std::string& target)
{
   return target.find('.') != std::string::npos ||
          target == "Makefile" ||
          target == "makefile" ||
          target == "GNUmakefile";
}

} // anonymous namespace

std::vector<std::string> makefileTargets(const std::string& contents)
{
   std::vector<std::string> candidates;
   std::set<std::string> phony;
   bool inDefine = false;

   for (const std::string& logicalLine : logicalLines(contents))
   {
      // a recipe line
      if (boost::algorithm::starts_with(logicalLine, "\t"))
         continue;

      std::string line = boost::algorithm::trim_copy(withoutComment(logicalLine));
      if (line.empty())
         continue;

      // the body of a multi-line variable is text, whatever it looks like
      static const boost::regex reDefine("(?:override\\s+)?define\\s.*");
      static const boost::regex reEndef("endef(?:\\s.*)?");
      if (inDefine)
      {
         inDefine = !boost::regex_match(line, reEndef);
         continue;
      }

      if (boost::regex_match(line, reDefine))
      {
         inDefine = true;
         continue;
      }

      if (isDirective(line))
         continue;

      std::size_t separator = ruleSeparator(line);
      if (separator == std::string::npos)
         continue;

      std::size_t prerequisitesStart = line.find_first_not_of(':', separator);
      std::string prerequisites = (prerequisitesStart == std::string::npos)
            ? std::string()
            : line.substr(prerequisitesStart);
      if (isTargetVariable(prerequisites))
         continue;

      for (const std::string& target : words(line.substr(0, separator)))
      {
         if (target == ".PHONY")
         {
            std::string names = prerequisites.substr(0, prerequisites.find(';'));
            for (const std::string& name : words(names))
            {
               if (isPlainName(name))
               {
                  phony.insert(name);
                  candidates.push_back(name);
               }
            }
         }
         else if (isPlainName(target))
         {
            candidates.push_back(target);
         }
      }
   }

   std::vector<std::string> targets;
   std::set<std::string> seen;
   for (const std::string& target : candidates)
   {
      // an empty target which other rules depend on to force a rebuild
      if (target == "FORCE")
         continue;

      if (looksLikeFile(target) && phony.count(target) == 0)
         continue;

      if (seen.insert(target).second)
         targets.push_back(target);
   }

   return targets;
}

} // namespace r_util
} // namespace core
} // namespace rstudio
