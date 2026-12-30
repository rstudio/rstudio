/*
 * SessionPch.hpp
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

// The precompiled header for the session, used when RSTUDIO_USE_PCH is on (see
// cmake/globals.cmake). Don't include this file: the build adds it to each
// source file itself.
//
// Source files must still include everything they use, as most builds (CI and
// packages, and every build on macOS and Linux) don't use this header.
//
// Changing any header included here, directly or not, recompiles the whole
// session. Only add headers that most of the session's source files already
// include, that are slow to compile, and that rarely change.
//
// Including a Boost header can make MSVC link that Boost library, so don't add
// headers which the session avoids on Windows (e.g. boost/iostreams/filter/gzip.hpp).
//
// Macros a source file defines before its includes have no effect on the
// headers here, so don't add headers which are customized that way. The debug
// macros in core/Macros.hpp are fine, as they read their settings where used.

#ifndef SESSION_PCH_HPP
#define SESSION_PCH_HPP

#ifdef _WIN32
# include <windows.h>
#endif

#include <algorithm>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include <boost/algorithm/string.hpp>
#include <boost/any.hpp>
#include <boost/bind/bind.hpp>
#include <boost/date_time.hpp>
#include <boost/date_time/posix_time/posix_time.hpp>
#include <boost/function.hpp>
#include <boost/iostreams/copy.hpp>
#include <boost/iostreams/filtering_stream.hpp>
#include <boost/iostreams/restrict.hpp>
#include <boost/lexical_cast.hpp>
#include <boost/optional.hpp>
#include <boost/regex.hpp>
#include <boost/shared_ptr.hpp>
#include <boost/signals2.hpp>
#include <boost/system/error_code.hpp>
#include <boost/thread.hpp>
#include <boost/type_traits.hpp>
#include <boost/unordered_map.hpp>

#include <fmt/format.h>

#include <core/json/JsonRpc.hpp>

#include <r/RSexp.hpp>

#include <session/SessionModuleContext.hpp>

#endif // SESSION_PCH_HPP
