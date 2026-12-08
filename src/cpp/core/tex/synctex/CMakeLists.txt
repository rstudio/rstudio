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

project (SYNCTEX)

# include files
file(GLOB_RECURSE SYNCTEX_HEADER_FILES "*.h*")

if(MSVC)
  # disable noisy warnings; third-party code we try to avoid changing

  # C4267: assigning size_t to int
  set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} /wd4267")

  # C4244: possible loss of data such as assigning double to float
  set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} /wd4244")

  # C4018: comparing signed and unsigned integers
  set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} /wd4018")
endif()

# source files
set(SYNCTEX_SOURCE_FILES
   synctex_parser.c
   synctex_parser_utils.c
)

# include directories
set(SYNCTEX_INCLUDE_DIRS ${CMAKE_CURRENT_SOURCE_DIR})
include_directories(${SYNCTEX_INCLUDE_DIRS})

# define library
add_library(rstudio-core-synctex STATIC
   ${SYNCTEX_SOURCE_FILES}
   ${SYNCTEX_HEADER_FILES})
define_source_file_names(rstudio-core-synctex)

if(NOT MSVC)
  # the GCC / Clang counterpart of C4018, for the same reason; set on the target
  # so that it lands after the -Wall added for src/cpp as a whole
  target_compile_options(rstudio-core-synctex PRIVATE -Wno-sign-compare)

  # likewise for the null checks GCC asks for under the -Wnull-dereference we
  # enable for it in src/cpp
  target_compile_options(rstudio-core-synctex PRIVATE -Wno-null-dereference)
endif()

if(CMAKE_C_COMPILER_ID STREQUAL "GNU")
  # GCC only, and so guarded: clang warns about a -Wno- flag it doesn't know
  target_compile_options(rstudio-core-synctex PRIVATE -Wno-stringop-truncation)
endif()

if(WIN32)
   target_link_libraries(rstudio-core-synctex rstudio-zlib)
endif()
