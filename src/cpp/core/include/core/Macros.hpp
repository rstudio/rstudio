/*
 * Macros.hpp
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

#ifndef CORE_MACROS_HPP
#define CORE_MACROS_HPP

#include <cstring>
#include <iomanip>
#include <iostream>
#include <string>

#ifdef _WIN32
# define RS_IMPORT extern __declspec(dllimport)
# define RS_EXPORT __declspec(dllexport)
#else
# define RS_IMPORT extern
# define RS_EXPORT __attribute__((visibility("default")))
#endif

#define RS_CALL_ONCE()                                                         \
   do                                                                          \
   {                                                                           \
      static bool s_once = false;                                              \
      if (s_once) return;                                                      \
      s_once = true;                                                           \
   } while (0)

// Helper macros for generating unique variable names within macros.
#define RS_CONCAT_IMPL(a, b) a##b
#define RS_CONCAT(a, b) RS_CONCAT_IMPL(a, b)
#define RS_VAR(name) RS_CONCAT(name, __LINE__)

// Evaluates to true on the first call at a given call site, false thereafter.
#define RS_ONCE()                                                              \
   ([]{                                                                        \
      static bool s_once = false;                                              \
      if (s_once) return false;                                                \
      s_once = true;                                                           \
      return true;                                                             \
   }())

/* Work around Xcode indentation rules */
#define RS_BEGIN_NAMESPACE(__X__) namespace __X__ {
#define RS_END_NAMESPACE(__X__) }

/* Compatibility Macros */
#if defined(_MSVC_LANG) && _MSVC_LANG >= 201103L
# define MOVE_THREAD(t) (std::move(t))
#elif __cplusplus < 201103L
# define MOVE_THREAD(t) (t.move())
#else
# define MOVE_THREAD(t) (std::move(t))
#endif

/* Utility Macros */

#if defined(__GNUC__)
# define LIKELY(x)   __builtin_expect(!!(x), 1)
# define UNLIKELY(x) __builtin_expect(!!(x), 0)
#else
# define LIKELY(x)   (x)
# define UNLIKELY(x) (x)
#endif

/* Debug Logging Macros */

// Write debug messages to stderr, from source files that turn them on. A source
// file can set its own label, and turn on its messages, before its includes:
//
//    #undef RSTUDIO_DEBUG_LABEL
//    #define RSTUDIO_DEBUG_LABEL "example"
//
//    #undef RSTUDIO_DEBUG_ENABLED
//    #define RSTUDIO_DEBUG_ENABLED 1
//
// The macros below read these where they're used, not where this header is
// included, so this also works when a precompiled header has already included
// it (see RSTUDIO_USE_PCH). The #undefs are needed for that case.
#ifndef RSTUDIO_DEBUG_LABEL
# define RSTUDIO_DEBUG_LABEL "rstudio"
#endif

#ifndef RSTUDIO_DEBUG_ENABLED
# define RSTUDIO_DEBUG_ENABLED 0
#endif

#define RSTUDIO_DEBUG(x)                                                       \
   do                                                                          \
   {                                                                           \
      if (RSTUDIO_DEBUG_ENABLED)                                               \
         std::cerr << "(" << RSTUDIO_DEBUG_LABEL << ":" << std::setw(4)        \
                   << std::setfill('0') << __LINE__ << "): " << x              \
                   << std::endl;                                               \
   } while (0)

#define RSTUDIO_DEBUG_LINE(x)                                                  \
   do                                                                          \
   {                                                                           \
      if (RSTUDIO_DEBUG_ENABLED)                                               \
      {                                                                        \
         std::string file = std::string(__FILE__);                             \
         std::string shortFile = file.substr(file.rfind("/") + 1);             \
         std::cerr << "(" << RSTUDIO_DEBUG_LABEL << ")"                        \
                   << "[" << shortFile << ":" << __LINE__ << "]: "             \
                   << std::endl << x << std::endl;                             \
      }                                                                        \
   } while (0)

// runs the block that follows it only when debug messages are on
#define RSTUDIO_DEBUG_BLOCK(x)                                                 \
   if (RSTUDIO_DEBUG_ENABLED && std::strlen(x))                                \
      std::cerr << "(" << RSTUDIO_DEBUG_LABEL << ":" << std::setw(4)           \
                << std::setfill('0') << __LINE__ << "): " << x << std::endl;   \
   if (RSTUDIO_DEBUG_ENABLED)

// requires core/Debug.hpp
#define RSTUDIO_LOG_OBJECT(x)                                                  \
   do                                                                          \
   {                                                                           \
      if (RSTUDIO_DEBUG_ENABLED)                                               \
         ::rstudio::core::debug::print(x);                                     \
   } while (0)

// these take arguments so that they leave other uses of the same names alone,
// e.g. LogLevel::DEBUG
#ifndef DEBUG
# define DEBUG(x) RSTUDIO_DEBUG(x)
#endif

#ifndef DEBUG_LINE
# define DEBUG_LINE(x) RSTUDIO_DEBUG_LINE(x)
#endif

#ifndef DEBUG_BLOCK
# define DEBUG_BLOCK(x) RSTUDIO_DEBUG_BLOCK(x)
#endif

#ifndef LOG_OBJECT
# define LOG_OBJECT(x) RSTUDIO_LOG_OBJECT(x)
#endif

#endif
