/*
 * RMakefileTargets.hpp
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

#ifndef CORE_R_UTIL_R_MAKEFILE_TARGETS_HPP
#define CORE_R_UTIL_R_MAKEFILE_TARGETS_HPP

#include <string>
#include <vector>

namespace rstudio {
namespace core {
namespace r_util {

// The targets in the text of a makefile which are worth offering to build,
// in the order they first appear: the explicit targets of its rules and the
// targets it declares phony, without the files, patterns and special targets
// among them.
//
// The text is scanned, not evaluated: asking make itself (make -p) can take
// most of a minute in a large tree. So targets which come from a variable,
// an included makefile or a generated rule are not found.
//
// Each name is made only of letters, digits and "_.+-", so it can be given
// to a shell as it is.
std::vector<std::string> makefileTargets(const std::string& contents);

} // namespace r_util
} // namespace core
} // namespace rstudio

#endif // CORE_R_UTIL_R_MAKEFILE_TARGETS_HPP
