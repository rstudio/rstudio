#
# CMakeLists.txt
#
# Copyright (C) 2022 by Posit Software, PBC
#
# Unless you have received this program directly from Posit Software pursuant
# to the terms of a commercial license agreement with Posit Software, then
# this program is licensed to you under the terms of version 3 of the
# GNU Affero General Public License. This program is distributed WITHOUT
# ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
# MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
# AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
#
#

# Our dependencies' own cmake_minimum_required() calls are old enough that
# CMake warns about them at every configure. Nothing we can do about that from
# here, so silence deprecation diagnostics for the rest of this directory.
# CMake 4.4 replaced CMAKE_WARN_DEPRECATED with cmake_diagnostic(), and merely
# touching the old variable there trips policy CMP0218.
#
# This must come before include(FetchContent): like policies, the diagnostic
# state is captured when a function is defined, and the dependencies are added
# from inside FetchContent_MakeAvailable().
if(COMMAND cmake_diagnostic)
   cmake_diagnostic(SET CMD_DEPRECATED IGNORE)
else()
   set(CMAKE_WARN_DEPRECATED FALSE)
endif()

include(ExternalProject)
include(FetchContent)

# fetch() downloads dependencies with fetch-git-revision.cmake, which retries
# a failed fetch using FetchContent's git clone retry settings,
# CMAKE_EP_GIT_CLONE_RETRY_COUNT and CMAKE_EP_GIT_CLONE_RETRY_DELAY. Use a
# nonzero delay by default so the retries can outlast brief network outages,
# while still allowing callers to override it with -D.
set(
   CMAKE_EP_GIT_CLONE_RETRY_DELAY
   "5"
   CACHE STRING "Delay in seconds between dependency fetch attempts")

get_filename_component(
   FETCH_GIT_REVISION_SCRIPT
   "${CMAKE_CURRENT_LIST_DIR}/../../../cmake/fetch-git-revision.cmake"
   ABSOLUTE)

if(NOT DEFINED CMAKE_POLICY_VERSION_MINIMUM)
   set(CMAKE_POLICY_VERSION_MINIMUM "3.5" CACHE STRING "" FORCE)
endif()

set(FETCHCONTENT_QUIET TRUE)


#
# Declare an external dependency.
#
# This function accepts the following single-value arguments:
#
# COMMENT:      A one-line description of the dependency, usually from the dependency itself.
# VERSION:      The version of the dependency to be used.
# REPOSITORY:   The (git) repository to be used when retrieving the dependency.
# REVISION:     The (git) revision / commit hash to be used when retrieving the dependency.
#               It need not be a tag or branch tip, as long as the server sends commits by id
#               (GitHub, and any server using git protocol v2, send any reachable commit).
# CUSTOM:       Optional; when TRUE, the project is retrieved but not automatically added to the build.
# ALWAYS_FETCH: Optional; when TRUE, it will always be downloaded instead of using a system package
# PLATFORMS:    Optional; a list of platforms for which this dependency should be retrieved and built.
#
# This function also accepts and ignores these optional single-value arguments, which are used to render
# the third-party license notice files (NOTICE, NOTICE-SUPPLEMENT, docs/server/licenses/index.qmd):
#
# DEPNAME:      The human-readable name of the dependency.
# PATH:         Only for vendored dependencies; the path to the dependency within this repo.
#               **Do not use in CMakeLists.txt, only in dependencies/metadata/*.txt.**
# HOMEPAGE:     The URL to the dependency's homepage.
# LICENSE:      An SPDX identifier for the dependency's license.
# LICENSE_PATH: A comma-separated list of URLs or paths to the text of the dependency's license.
#               Paths are interpreted relative to REPOSITORY or PATH.
# AUTHOR:       The dependency's author, maintainer, or packager.
# ATTRIBUTION:  A line of copyright attribution. If present, AUTHOR is ignored.
#
# Use the CUSTOM argument when you want to fetch an external dependency, but need to manually
# set up a build target based on that package's sources. This is mainly useful for projects which
# don't provide the requisite CMake infrastructure, or for projects which define a CMakeLists.txt
# which we want or need to ignore.
#
# Files in dependencies/metadata/*.txt follow this same format but do not automatically cause
# the dependency to be downloaded or compiled. These files are only used for rendering the third-party
# license notice files.
#
function(dependency)

   set(_NAME "${ARGV0}")
   cmake_parse_arguments(PARSE_ARGV 1 "" "" "COMMENT;CUSTOM;ALWAYS_FETCH;VERSION;REPOSITORY;REVISION;CFLAGS;CXXFLAGS;DEPNAME;HOMEPAGE;LICENSE;LICENSE_PATH;AUTHOR;ATTRIBUTION" "PLATFORMS")

   set(${_NAME}_VERSION      "${_VERSION}"      CACHE INTERNAL "")
   set(${_NAME}_REPOSITORY   "${_REPOSITORY}"   CACHE INTERNAL "")
   set(${_NAME}_REVISION     "${_REVISION}"     CACHE INTERNAL "")
   set(${_NAME}_CUSTOM       "${_CUSTOM}"       CACHE INTERNAL "")
   set(${_NAME}_ALWAYS_FETCH "${_ALWAYS_FETCH}" CACHE INTERNAL "")
   set(${_NAME}_PLATFORMS    "${_PLATFORMS}"    CACHE INTERNAL "")
   set(${_NAME}_CFLAGS       "${_CFLAGS}"       CACHE INTERNAL "")
   set(${_NAME}_CXXFLAGS     "${_CXXFLAGS}"     CACHE INTERNAL "")

   set(${_NAME}_ENABLED FALSE)
   if(_PLATFORMS)
      foreach(_PLATFORM IN LISTS _PLATFORMS)
         if(${_PLATFORM})
            set(${_NAME}_ENABLED TRUE)
            break()
         endif()
      endforeach()
   else()
      set(${_NAME}_ENABLED TRUE)
   endif()

   set(${_NAME}_ENABLED ${${_NAME}_ENABLED} CACHE INTERNAL "")

   string(REPLACE "." ";" _VERSION_LIST "${_VERSION}")
   list(APPEND _VERSION_LIST 0 0 0)
   list(GET _VERSION_LIST 0 _VERSION_MAJOR)
   list(GET _VERSION_LIST 1 _VERSION_MINOR)
   list(GET _VERSION_LIST 2 _VERSION_PATCH)

   set(${_NAME}_VERSION_MAJOR "${_VERSION_MAJOR}" CACHE INTERNAL "")
   set(${_NAME}_VERSION_MINOR "${_VERSION_MINOR}" CACHE INTERNAL "")
   set(${_NAME}_VERSION_PATCH "${_VERSION_PATCH}" CACHE INTERNAL "")

   set(
      ${_NAME}_VERSION_MAJMIN
      "${_VERSION_MAJOR}.${_VERSION_MINOR}"
      CACHE INTERNAL "")

endfunction()


#
# Global settings protection for FetchContent dependencies.
#
# Some dependencies (e.g. libgit2) set global cache variables like
# CMAKE_C_STANDARD, BUILD_SHARED_LIBS, etc. as part of their CMakeLists.txt.
# These leak into the parent project and can break the build.
#
# save_global_settings() / restore_global_settings() snapshot and restore
# the listed variables around the fetch() call to prevent this.
#
set(_PROTECTED_GLOBAL_SETTINGS
   BUILD_SHARED_LIBS
   CMAKE_C_STANDARD
   CMAKE_C_EXTENSIONS
   CMAKE_CXX_STANDARD
   CMAKE_CXX_EXTENSIONS
)

macro(save_global_settings)
   foreach(_VAR IN LISTS _PROTECTED_GLOBAL_SETTINGS)
      if(DEFINED CACHE{${_VAR}})
         set(_SAVED_${_VAR} "${${_VAR}}")
         set(_SAVED_${_VAR}_DEFINED TRUE)
      else()
         set(_SAVED_${_VAR}_DEFINED FALSE)
      endif()
   endforeach()
endmacro()

macro(restore_global_settings)
   foreach(_VAR IN LISTS _PROTECTED_GLOBAL_SETTINGS)
      if(_SAVED_${_VAR}_DEFINED)
         set(${_VAR} "${_SAVED_${_VAR}}" CACHE STRING "" FORCE)
      else()
         unset(${_VAR} CACHE)
      endif()
   endforeach()
endmacro()


function(fetch)

   set(_INDEX 0)
   while(_INDEX LESS ${ARGC})

      math(EXPR _INDEX0 "${_INDEX} + 0")
      math(EXPR _INDEX1 "${_INDEX} + 1")
      math(EXPR _INDEX  "${_INDEX} + 2")

      list(GET ARGV ${_INDEX0} _NAME)
      list(GET ARGV ${_INDEX1} _PREFIX)

      if(${_PREFIX}_CUSTOM)
         set(_SOURCE_SUBDIR "_ignored")
      else()
         set(_SOURCE_SUBDIR ".")
      endif()

      if(${_PREFIX}_ENABLED)
         set(do_fetch TRUE)
         if(DEFINED RSTUDIO_USE_SYSTEM_${_PREFIX})
            if(RSTUDIO_USE_SYSTEM_${_PREFIX})
               if(${_PREFIX}_ALWAYS_FETCH)
                  message(FATAL_ERROR "RSTUDIO_USE_SYSTEM_${_PREFIX} was explicitly enabled but "
                                      "${_NAME} must be fetched and an installed version cannot be used.")
               endif()
               set(do_fetch FALSE)
            endif()
         elseif(RSTUDIO_USE_SYSTEM_DEPENDENCIES)
            if(${_PREFIX}_ALWAYS_FETCH)
               message(STATUS "RSTUDIO_USE_SYSTEM_DEPENDENCIES was enabled but "
                              "${_NAME} will still be fetched instead of using an installed version.")
            else()
               set(do_fetch FALSE)
            endif()
         endif()
         set(${_PREFIX}_FETCHED ${do_fetch})
         set(${_PREFIX}_FETCHED ${do_fetch} PARENT_SCOPE)
         if(do_fetch)
            # Fetch just the pinned commit, instead of using GIT_SHALLOW: its
            # clone can only check out a commit that is still a tag or a
            # branch tip (#19714). Git is optional here, since a
            # FETCHCONTENT_SOURCE_DIR_<NAME> override skips the download.
            find_package(Git QUIET)

            # ExternalProject downloads again whenever the download command
            # changes, so pass the settings that don't change what's checked
            # out through the environment instead.
            set(ENV{RSTUDIO_FETCH_GIT_EXECUTABLE} "${GIT_EXECUTABLE}")
            set(ENV{RSTUDIO_FETCH_RETRY_COUNT} "${CMAKE_EP_GIT_CLONE_RETRY_COUNT}")
            set(ENV{RSTUDIO_FETCH_RETRY_DELAY} "${CMAKE_EP_GIT_CLONE_RETRY_DELAY}")
            set(ENV{RSTUDIO_FETCH_TLS_VERSION} "${CMAKE_TLS_VERSION}")
            set(ENV{RSTUDIO_FETCH_TLS_VERIFY} "${CMAKE_TLS_VERIFY}")

            FetchContent_Declare("${_NAME}"
               DOWNLOAD_COMMAND
                  "${CMAKE_COMMAND}"
                  "-DREPOSITORY=${${_PREFIX}_REPOSITORY}"
                  "-DREVISION=${${_PREFIX}_REVISION}"
                  "-DSOURCE_DIR=<SOURCE_DIR>"
                  -P "${FETCH_GIT_REVISION_SCRIPT}"
               SOURCE_SUBDIR  "${_SOURCE_SUBDIR}"
               EXCLUDE_FROM_ALL)
         else()
            find_package("${_NAME}" "${${_PREFIX}_VERSION}" REQUIRED GLOBAL)

            # GLOBAL only promotes imported targets; variables set by the package's
            # config stay in this function's scope. Pass up the include dirs for
            # packages that export no target (e.g. RapidJSON 1.1.0), under both the
            # prefix and package-name spellings that configs use.
            foreach(_VAR ${_PREFIX}_INCLUDE_DIRS ${_NAME}_INCLUDE_DIRS)
               if(DEFINED ${_VAR})
                  set(${_VAR} "${${_VAR}}" PARENT_SCOPE)
               endif()
            endforeach()
         endif()
      endif()

   endwhile()

   set(_INDEX 0)
   while(_INDEX LESS ${ARGC})

      math(EXPR _INDEX0 "${_INDEX} + 0")
      math(EXPR _INDEX1 "${_INDEX} + 1")
      math(EXPR _INDEX  "${_INDEX} + 2")

      list(GET ARGV ${_INDEX0} _NAME)
      list(GET ARGV ${_INDEX1} _PREFIX)

      if(${_PREFIX}_FETCHED)
         message(STATUS "Fetching dependency ${_NAME} ${${_PREFIX}_VERSION}")
         set(_CMAKE_C_FLAGS "${CMAKE_C_FLAGS}")
         set(_CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS}")
         set(CMAKE_C_FLAGS "${${_PREFIX}_CFLAGS} ${CMAKE_C_FLAGS}")
         set(CMAKE_CXX_FLAGS "${${_PREFIX}_CXXFLAGS} ${CMAKE_CXX_FLAGS}")
         FetchContent_MakeAvailable("${_NAME}")
         set(CMAKE_C_FLAGS "${_CMAKE_C_FLAGS}")
         set(CMAKE_CXX_FLAGS "${_CMAKE_CXX_FLAGS}")
         message(STATUS "Fetching dependency ${_NAME} ${${_PREFIX}_VERSION} - success")
         FetchContent_GetProperties(${_NAME} SOURCE_DIR src BINARY_DIR bin)
         set("${_PREFIX}_SOURCE_DIR" "${src}" CACHE INTERNAL "")
         set("${_PREFIX}_BINARY_DIR" "${bin}" CACHE INTERNAL "")
      endif()

   endwhile()

endfunction()



# cmark-gfm
dependency(CMARK_GFM
   DEPNAME    "cmark-gfm"
   COMMENT    "CommonMark parser with GitHub Flavored Markdown extensions."
   VERSION    "0.29.0.gfm.14"
   REPOSITORY "https://github.com/github/cmark-gfm"
   REVISION   "7fe8904ee31fa24b772ae565c4908b1394850de6" # pragma: allowlist secret
   LICENSE    "BSD-2-Clause AND MIT"
   LICENSE_PATH "COPYING"
   CUSTOM     TRUE
   ALWAYS_FETCH TRUE
)


# dtl
dependency(DTL
   DEPNAME    "dtl"
   COMMENT    "dtl provides the functions for comparing two sequences have arbitrary type."
   VERSION    "1.21"
   REPOSITORY "https://github.com/cubicdaiya/dtl"
   REVISION   "32567bb9ec704f09040fb1ed7431a3d967e3df03" # pragma: allowlist secret
   CUSTOM     TRUE
   ALWAYS_FETCH TRUE
)


# fmt
dependency(FMT
   DEPNAME    "{fmt}"
   COMMENT    "{fmt} is an open-source formatting library providing a fast and safe alternative to C stdio and C++ iostreams."
   VERSION    "11.1.4"
   REPOSITORY "https://github.com/fmtlib/fmt"
   REVISION   "123913715afeb8a437e6388b4473fcc4753e1c9a" # pragma: allowlist secret
)

set(FMT_INSTALL OFF)


# libgit2
dependency(LIBGIT2
   DEPNAME    "libgit2"
   COMMENT    "libgit2 is a portable, pure C implementation of the Git core methods."
   LICENSE    "GPL-2.0 WITH linking-exception"
   VERSION    "1.9.7"
   REPOSITORY "https://github.com/libgit2/libgit2"
   REVISION   "49e408b3208bc3093757a1c2db938d3590f3f412" # pragma: allowlist secret
)

# Snapshot global settings before libgit2 overrides, so restore_global_settings()
# can revert to the original values (e.g. BUILD_SHARED_LIBS may be undefined).
save_global_settings()

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_CLI OFF CACHE BOOL "" FORCE)
set(BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(USE_SSH OFF CACHE BOOL "" FORCE)
set(USE_HTTPS OFF CACHE BOOL "" FORCE)
set(USE_ICONV OFF CACHE BOOL "" FORCE)
set(USE_NTLMCLIENT OFF CACHE BOOL "" FORCE)
set(USE_BUNDLED_ZLIB OFF CACHE BOOL "" FORCE)

# Read repositories whose objects are named by SHA-256, as created by
# 'git init --object-format=sha256'. libgit2 1.x only does so as an
# "experimental" feature; without it such a repository fails to open, and is
# then treated as if it had no ignore rules (rstudio/rstudio#19956). libgit2
# 2.0 reads them unconditionally, and has no such option.
#
# Besides the code that reads these repositories, the option changes libgit2's
# API (git_oid grows, and some functions take an object format), and the names
# of what it builds (libgit2-experimental, git2-experimental.h). So whatever
# includes its headers has to be compiled with GIT_EXPERIMENTAL_SHA256 as
# well; see libgit2package below.
set(EXPERIMENTAL_SHA256 ON CACHE BOOL "" FORCE)

# libgit2 defaults to the static CRT with MSVC, and writes its CRT flag into
# its own compiler flags; use the DLL runtime that the rest of the build uses
# (CMAKE_MSVC_RUNTIME_LIBRARY, see cmake/compiler.cmake), so the two agree
set(STATIC_CRT OFF CACHE BOOL "" FORCE)

# libgit2 builds as strict C90 with _GNU_SOURCE, but only defines _GNU_SOURCE
# after its configure checks have run. Those checks now compile as C90 as well
# (CMP0067: CMake's check functions take the policies of whoever includes them
# first, which is us), and without _GNU_SOURCE glibc then hides what they look
# for (e.g. struct stat's st_mtim), so define it for the checks too
if(NOT MSVC)
   set(LIBGIT2_CFLAGS "-D_GNU_SOURCE")
endif()

# Choose libgit2's regex backend. On Windows we use the bundled PCRE2 ("builtin"),
# matching libgit2's own auto-detected default there. On Unix we use the libc
# POSIX backend ("regcomp"), which avoids statically linking a private PCRE2 into
# rsession.
#
# We deliberately avoid "regcomp_l": although libgit2's docs call it the default
# "where available", its availability check (cmake/SelectRegex.cmake) compiles a
# probe that includes <xlocale.h>. regcomp_l is a BSD/macOS extension that glibc
# never provided, and glibc removed <xlocale.h> in 2.26, so that probe always
# fails on Linux and libgit2 itself never auto-selects regcomp_l there -- it falls
# through to system PCRE or "builtin". Forcing regcomp_l on glibc instead compiles
# the dead #include <xlocale.h> in src/util/regexp.c. Plain "regcomp" is always
# present in glibc (it is also libgit2's own fallback on iOS) and needs no header
# that modern glibc has dropped.
#
# The "builtin" backend compiles a private copy of PCRE2 into rsession. On ELF
# platforms that copy's symbols (pcre2_compile_8, pcre2_match_8, ...) would land
# in rsession's dynamic symbol table (rsession is linked with --export-dynamic so
# libR.so can resolve callbacks against it) and interpose the system PCRE2 that
# R runs perl = TRUE regexes with. See rstudio/rstudio#17841, where the copy was
# the UTF-less PCRE1 that libgit2 bundled before 1.9.5, and broke those regexes
# in UTF mode for an R built --with-pcre1. Selecting regcomp on Unix sidesteps
# this entirely; the visibility guard further below keeps "builtin" safe should
# it ever be used on an ELF platform.
if(WIN32)
   set(REGEX_BACKEND "builtin" CACHE STRING "" FORCE)
else()
   set(REGEX_BACKEND "regcomp" CACHE STRING "" FORCE)
endif()


# gsl-lite
dependency(GSL_LITE
   DEPNAME    "gsl-lite"
   COMMENT    "gsl-lite is an implementation of the C++ Core Guidelines Support Library originally based on Microsoft GSL."
   VERSION    "0.42.0"
   REPOSITORY "https://github.com/gsl-lite/gsl-lite"
   REVISION   "21751fb0473473e27ffb1f280543885ed65447a8" # pragma: allowlist secret
)


# gtest and gmock
dependency(GTEST
   DEPNAME    "GoogleTest"
   COMMENT    "Google Test is a C++ test framework based on the xUnit architecture."
   VERSION    "1.17.0"
   REPOSITORY "https://github.com/google/googletest"
   REVISION   "52eb8108c5bdec04579160ae17225d66034bd723" # pragma: allowlist secret
)

# Disable installation of gtest/gmock - these are test dependencies only
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
set(INSTALL_GMOCK OFF CACHE BOOL "" FORCE)

# Force gtest to use the same runtime library as the rest of the project on Windows
if(WIN32)
   set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
endif()


# hunspell
dependency(HUNSPELL
   DEPNAME    "Hunspell"
   COMMENT    "Hunspell is a free spell checker and morphological analyzer library and command-line tool, licensed under LGPL/GPL/MPL tri-license."
   VERSION    "1.7.2"
   REPOSITORY "https://github.com/hunspell/hunspell"
   REVISION   "2969be996acad84b91ab3875b1816636fe61a40e" # pragma: allowlist secret
   CUSTOM     TRUE
   ALWAYS_FETCH TRUE
)


# rapidjson
dependency(RAPIDJSON
   DEPNAME    "RapidJSON"
   COMMENT    "A fast JSON parser/generator for C++ with both SAX/DOM style API"
   VERSION    "1.1.0"
   REPOSITORY "https://github.com/Tencent/rapidjson"
   REVISION   "24b5e7a8b27f42fa16b96fc70aade9106cf7102f" # pragma: allowlist secret
   CUSTOM     TRUE
)


# rws
# CUSTOM TRUE: rws builds against R, which is located after this directory is
# processed, so its target is added from src/cpp/session/rws.
dependency(RWS
   DEPNAME    "rws"
   COMMENT    "Fast, sharing-preserving serialization of R workspaces."
   VERSION    "0.2.0"
   REPOSITORY "https://github.com/kevinushey/rws"
   REVISION   "53feee91d0786c7a31f5b8d5283e8ba663efceda" # pragma: allowlist secret
   LICENSE    "MIT AND BSD-3-Clause"
   LICENSE_PATH "LICENSE,inst/COPYRIGHTS"
   CUSTOM     TRUE
   ALWAYS_FETCH TRUE
)


# tl-expected
dependency(TL_EXPECTED
   DEPNAME    "tl::expected"
   COMMENT    "Single header implementation of std::expected with functional-style extensions."
   VERSION    "1.1.0"
   REPOSITORY "https://github.com/TartanLlama/expected"
   REVISION   "292eff8bd8ee230a7df1d6a1c00c4ea0eb2f0362" # pragma: allowlist secret
)

set(EXPECTED_BUILD_TESTS OFF)


# utfcpp
dependency(UTFCPP
   DEPNAME    "UTF8-CPP"
   COMMENT    "UTF8-CPP: UTF-8 with C++ in a Portable Way"
   VERSION    "4.0.8"
   REPOSITORY "https://github.com/nemtrif/utfcpp"
   REVISION   "f9319195dfddf369f68f18e7c0039b3f351797fd" # pragma: allowlist secret
   CUSTOM     TRUE
)


# websocketpp
dependency(WEBSOCKETPP
   DEPNAME    "WebSocket++"
   COMMENT    "WebSocket++ is a header only C++ library that implements RFC6455 The WebSocket Protocol."
   VERSION    "0.8.3"
   REPOSITORY "https://github.com/amini-allight/websocketpp"
   REVISION   "ee8cf4257e001d939839cff5b1766a835b749cd6" # pragma: allowlist secret
   CUSTOM     TRUE
   ALWAYS_FETCH TRUE
)


# yaml-cpp
dependency(YAML_CPP
   DEPNAME    "yaml-cpp"
   COMMENT    "yaml-cpp is a YAML parser and emitter in C++ matching the YAML 1.2 spec."
   VERSION    "0.8.0"
   REPOSITORY "https://github.com/jbeder/yaml-cpp"
   REVISION   "f7320141120f720aecc4c32be25586e7da9eb978" # pragma: allowlist secret
)

# help yaml-cpp 0.8.0 find <cstdint> during compilation
if(NOT MSVC AND NOT APPLE)
   file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/yaml-cpp.h" "#include <cstdint>")
   set(YAML_CPP_CXXFLAGS "-include ${CMAKE_CURRENT_BINARY_DIR}/yaml-cpp.h")
endif()


# zlib
# CUSTOM TRUE: we manage the build target manually as 'rstudio-zlib' to avoid
# a target name collision with the 'zlib' OBJECT target that libgit2 creates
# from its own bundled deps/zlib when find_package(ZLIB) fails on Windows.
dependency(ZLIB
   DEPNAME    "zlib"
   COMMENT    "zlib is a general purpose data compression library."
   VERSION    "1.3.1"
   REPOSITORY "https://github.com/madler/zlib"
   REVISION   "51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf" # pragma: allowlist secret
   PLATFORMS  WIN32
   CUSTOM     TRUE
)

# zlib must be fetched before libgit2 so that the ZLIB cache variables point to
# a valid library artifact when libgit2's SelectZlib.cmake calls find_package(ZLIB).
# If zlib is not yet present, FindZLIB fails and libgit2 falls back to its bundled
# deps/zlib, resulting in duplicate zlib symbols in the final binary.
fetch(ZLIB ZLIB)

# Ensure libgit2 resolves zlib to our top-level zlib build on Windows.
# Without this, FindZLIB fails during libgit2 configure and it falls back
# to its bundled deps/zlib, producing mixed zlib linkage in final binaries.
if(WIN32)
   if(NOT ZLIB_FETCHED)
      add_library(rstudio-zlib ALIAS ZLIB::ZLIB)
   else()
      set(_RSTUDIO_ZLIB_INCLUDE_DIR "${ZLIB_SOURCE_DIR}")
      set(_RSTUDIO_ZLIB_LIBRARY "${CMAKE_BINARY_DIR}/src/cpp/ext/rstudio-zlib.lib")
      set(ZLIB_INCLUDE_DIR "${_RSTUDIO_ZLIB_INCLUDE_DIR}" CACHE PATH "" FORCE)
      set(ZLIB_INCLUDE_DIRS "${_RSTUDIO_ZLIB_INCLUDE_DIR}" CACHE STRING "" FORCE)
      set(ZLIB_LIBRARY "${_RSTUDIO_ZLIB_LIBRARY}" CACHE FILEPATH "" FORCE)
      set(ZLIB_LIBRARY_DEBUG "${_RSTUDIO_ZLIB_LIBRARY}" CACHE FILEPATH "" FORCE)
      set(ZLIB_LIBRARY_RELEASE "${_RSTUDIO_ZLIB_LIBRARY}" CACHE FILEPATH "" FORCE)
      set(ZLIB_LIBRARIES "${_RSTUDIO_ZLIB_LIBRARY}" CACHE STRING "" FORCE)
      # Create zlib target (Windows only).
      # Uses a custom target name to avoid colliding with the 'zlib' OBJECT target
      # that libgit2 creates from its bundled deps/zlib.
      # Generate zconf.h from the template (normally done by zlib's CMakeLists.txt).
      # The only two #cmakedefine tokens (Z_PREFIX, Z_HAVE_UNISTD_H) are both
      # undefined on Windows, so configure_file produces the correct defaults.
      configure_file(
         "${ZLIB_SOURCE_DIR}/zconf.h.cmakein"
         "${ZLIB_BINARY_DIR}/zconf.h"
         @ONLY)

      file(GLOB ZLIB_SOURCE_FILES "${ZLIB_SOURCE_DIR}/*.c")
      file(GLOB ZLIB_HEADER_FILES "${ZLIB_SOURCE_DIR}/*.h")
      add_library(rstudio-zlib STATIC ${ZLIB_SOURCE_FILES} ${ZLIB_HEADER_FILES})
      # Source dir for zlib.h et al.; binary dir for the generated zconf.h.
      target_include_directories(rstudio-zlib PUBLIC "${ZLIB_SOURCE_DIR}" "${ZLIB_BINARY_DIR}")

      # Pin the archive output to a flat, config-independent path so the hardcoded
      # _RSTUDIO_ZLIB_LIBRARY above (fed to libgit2's find_package(ZLIB)) resolves
      # under both the Ninja (single-config) and Visual Studio (multi-config)
      # generators; the latter otherwise nests the .lib under a per-config subdir.
      set_target_properties(rstudio-zlib PROPERTIES
         ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/src/cpp/ext")
      foreach(_cfg ${CMAKE_CONFIGURATION_TYPES})
         string(TOUPPER "${_cfg}" _cfg_upper)
         set_target_properties(rstudio-zlib PROPERTIES
            ARCHIVE_OUTPUT_DIRECTORY_${_cfg_upper} "${CMAKE_BINARY_DIR}/src/cpp/ext")
      endforeach()
   endif()
endif()


if(FETCHCONTENT_SOURCE_DIR_UTFCPP AND NOT FETCHCONTENT_SOURCE_DIR_UTF8CPP)
   # The fetch name was changed to the package name recently so catch prior uses
   message(FATAL_ERROR "To set the fetch location of UTF8CPP use -DFETCHCONTENT_SOURCE_DIR_UTF8CPP")
endif()

fetch(
   dtl                   DTL
   fmt                   FMT
   gsl-lite              GSL_LITE
   libgit2               LIBGIT2
   hunspell              HUNSPELL
   RapidJSON             RAPIDJSON
   rws                   RWS
   tl-expected           TL_EXPECTED
   utf8cpp               UTFCPP
   websocketpp           WEBSOCKETPP
   yaml-cpp              YAML_CPP)

if(LIBGIT2_FETCHED)
   target_include_directories(libgit2package INTERFACE
      "$<BUILD_INTERFACE:${LIBGIT2_SOURCE_DIR}/include>")

   # The headers in libgit2's source tree are the ones for a build without
   # experimental features (the header that says otherwise is generated for
   # an installed libgit2), so tell the code that includes them which API the
   # library was built with; see EXPERIMENTAL_SHA256 above
   target_compile_definitions(libgit2package INTERFACE GIT_EXPERIMENTAL_SHA256=1)

   # lets the tests tell this libgit2, which has to read SHA-256 repositories,
   # from a system one, which may not have been built to
   target_compile_definitions(libgit2package INTERFACE RSTUDIO_LIBGIT2_BUNDLED=1)
   add_library(libgit2::libgit2package ALIAS libgit2package)

   # libgit2 inherits the diagnostics we enable for src/cpp as a whole, and
   # reports dozens of warnings under them (and one under its own -Wall) that
   # we cannot act on. Set on the target, so that these land after the options
   # they turn off. Named one by one instead of a blanket -w, which would also
   # hide an implicit function declaration: only a warning in the C90 that
   # libgit2 builds as, and -w wins over -Werror=<warning> too
   if(CMAKE_C_COMPILER_ID STREQUAL "GNU")
      target_compile_options(libgit2 PRIVATE
         -Wno-logical-op
         -Wno-maybe-uninitialized
         -Wno-null-dereference)
   endif()
endif()

if(RSTUDIO_UNIT_TESTS_ENABLED)
   fetch(GTest GTEST)
endif()

if(RSTUDIO_USE_CMARK_GFM)
   fetch(cmark-gfm CMARK_GFM)
endif()

restore_global_settings()


# Regression guard for rstudio/rstudio#17841. When libgit2 uses its "builtin"
# REGEX_BACKEND it creates a 'pcre2' OBJECT target from a private copy of PCRE2
# that gets archived into rsession. On ELF platforms those symbols would
# otherwise be exported from rsession (which is linked --export-dynamic) and
# interpose the system PCRE2 that libR.so uses. We select regcomp on Unix above
# so this target normally does not exist there, but if "builtin" is ever used on
# an ELF platform, compiling it with hidden visibility keeps its symbols out of
# the dynamic symbol table while still resolving libgit2's own (static) calls at
# link time. libgit2 defines PCRE2_EXP_DECL as empty for that copy, so there is
# no visibility attribute and -fvisibility=hidden suffices. libgit2 passes that
# flag to everything it compiles as well; this keeps us from depending on that.
# (No-op on Windows: MSVC ignores -fvisibility, and PE/COFF does not export
# static-lib symbols or interpose.)
if(TARGET pcre2)
   set_target_properties(pcre2 PROPERTIES C_VISIBILITY_PRESET hidden)
endif()


# Create dtl target.
add_library(rstudio-dtl INTERFACE EXCLUDE_FROM_ALL)
target_include_directories(rstudio-dtl INTERFACE "${DTL_SOURCE_DIR}")


# Create hunspell target.
file(GLOB HUNSPELL_HEADER_FILES "${HUNSPELL_SOURCE_DIR}/src/hunspell/*.h*")
file(GLOB HUNSPELL_SOURCE_FILES "${HUNSPELL_SOURCE_DIR}/src/hunspell/*.c*")
add_library(rstudio-hunspell STATIC ${HUNSPELL_SOURCE_FILES} ${HUNSPELL_HEADER_FILES})
set_target_properties(rstudio-hunspell PROPERTIES LINKER_LANGUAGE CXX)
target_include_directories(rstudio-hunspell SYSTEM AFTER INTERFACE "${HUNSPELL_SOURCE_DIR}/src")
target_compile_definitions(rstudio-hunspell PUBLIC HUNSPELL_STATIC=1)

if(WIN32)
   target_include_directories(rstudio-hunspell SYSTEM AFTER PRIVATE "${HUNSPELL_SOURCE_DIR}/msvc")
   target_compile_options(rstudio-hunspell PRIVATE /wd4244 /wd4267)
   target_compile_options(rstudio-hunspell INTERFACE /wd4996)
else()
   target_compile_options(rstudio-hunspell PRIVATE
      -Wno-deprecated-declarations
      -Wno-null-dereference
      -Wno-sign-compare
      -Wno-unused-but-set-variable)
endif()


# Create rapidjson target.
add_library(rstudio-rapidjson INTERFACE EXCLUDE_FROM_ALL)
target_compile_definitions(rstudio-rapidjson INTERFACE "-DRAPIDJSON_NO_SIZETYPEDEFINE")
if(TARGET RapidJSON)
   target_link_libraries(rstudio-rapidjson INTERFACE RapidJSON)
elseif(TARGET rapidjson)  # Alternative spelling also used in some installed packages
   target_link_libraries(rstudio-rapidjson INTERFACE rapidjson)
elseif(RAPIDJSON_INCLUDE_DIRS)
   target_include_directories(rstudio-rapidjson INTERFACE "${RAPIDJSON_INCLUDE_DIRS}")
elseif(RapidJSON_INCLUDE_DIRS)  # Alternative spelling also used in some installed packages
   target_include_directories(rstudio-rapidjson INTERFACE "${RapidJSON_INCLUDE_DIRS}")
elseif(RAPIDJSON_FETCHED)
   target_include_directories(rstudio-rapidjson INTERFACE "${RAPIDJSON_SOURCE_DIR}/include")
else()
   message(FATAL_ERROR "RapidJSON include directory not found")
endif()


# Create utfcpp target.
if(TARGET utf8cpp::utf8cpp)
   add_library(rstudio-utfcpp ALIAS utf8cpp::utf8cpp)
else()
   add_library(rstudio-utfcpp INTERFACE EXCLUDE_FROM_ALL)
   target_include_directories(rstudio-utfcpp INTERFACE "${UTFCPP_SOURCE_DIR}/source")
endif()


# Create websocketpp target.
add_library(rstudio-websocketpp INTERFACE EXCLUDE_FROM_ALL)
target_include_directories(rstudio-websocketpp INTERFACE "${WEBSOCKETPP_SOURCE_DIR}")


# Build the pinned, unmodified cmark-gfm sources as a private static dependency.
# Do not use upstream's top-level CMake project: it installs a CLI and libraries
# and changes flags / cache options belonging to the enclosing RStudio build.
function(add_rstudio_cmark_gfm)
   set(CMARK_SOURCE_DIR "${CMARK_GFM_SOURCE_DIR}")
   set(CMARK_BINARY_DIR "${CMARK_GFM_BINARY_DIR}/cmark-gfm")
   file(MAKE_DIRECTORY "${CMARK_BINARY_DIR}")

   set(CMARK_SOURCES
      arena.c blocks.c buffer.c cmark.c cmark_ctype.c commonmark.c footnotes.c
      houdini_href_e.c houdini_html_e.c houdini_html_u.c html.c inlines.c
      iterator.c latex.c linked_list.c man.c map.c node.c plaintext.c plugin.c
      references.c registry.c render.c scanners.c syntax_extension.c utf8.c xml.c
   )
   list(TRANSFORM CMARK_SOURCES PREPEND "${CMARK_SOURCE_DIR}/src/")
   set(CMARK_EXTENSION_SOURCES
      autolink.c core-extensions.c ext_scanners.c strikethrough.c table.c
      tagfilter.c tasklist.c
   )
   list(TRANSFORM CMARK_EXTENSION_SOURCES PREPEND "${CMARK_SOURCE_DIR}/extensions/")

   add_library(rstudio-cmark-gfm STATIC ${CMARK_SOURCES} ${CMARK_EXTENSION_SOURCES})
   set_target_properties(rstudio-cmark-gfm PROPERTIES
      C_STANDARD 99
      C_STANDARD_REQUIRED ON
      POSITION_INDEPENDENT_CODE ON
   )
   target_compile_definitions(rstudio-cmark-gfm PRIVATE
      CMARK_GFM_STATIC_DEFINE CMARK_GFM_EXTENSIONS_STATIC_DEFINE)
   target_include_directories(rstudio-cmark-gfm BEFORE PRIVATE
      "${CMARK_BINARY_DIR}"
      "${CMARK_SOURCE_DIR}/src"
      "${CMARK_SOURCE_DIR}/extensions"
   )
   include(GenerateExportHeader)
   generate_export_header(rstudio-cmark-gfm
      BASE_NAME cmark-gfm
      EXPORT_FILE_NAME "${CMARK_BINARY_DIR}/cmark-gfm_export.h")

   # Match the version declared in the pinned upstream CMakeLists.txt.
   set(PROJECT_VERSION_MAJOR 0)
   set(PROJECT_VERSION_MINOR 29)
   set(PROJECT_VERSION_PATCH 0)
   set(PROJECT_VERSION_GFM 14)
   configure_file("${CMARK_SOURCE_DIR}/src/cmark-gfm_version.h.in"
      "${CMARK_BINARY_DIR}/cmark-gfm_version.h" @ONLY)

   include(CheckIncludeFile)
   include(CheckCSourceCompiles)
   check_include_file(stdbool.h HAVE_STDBOOL_H)
   check_c_source_compiles("int main(void) { return __builtin_expect(0, 0); }"
      HAVE___BUILTIN_EXPECT)
   check_c_source_compiles("int f(void) __attribute__((unused)); int main(void) { return 0; }"
      HAVE___ATTRIBUTE__)
   configure_file("${CMARK_SOURCE_DIR}/src/config.h.in"
      "${CMARK_BINARY_DIR}/config.h")
endfunction()
if(RSTUDIO_USE_CMARK_GFM)
   add_rstudio_cmark_gfm()
endif()
