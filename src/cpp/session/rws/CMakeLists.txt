#
# CMakeLists.txt
#
# Copyright (C) 2026 by Posit Software, PBC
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

# rws finds R on its own unless it is handed an R::R target. Hand it the R
# that the rest of the build uses, with only the headers on macOS, where the
# module gets R from the process that loads it (see below).
if(NOT TARGET R::R)
   add_library(R::R INTERFACE IMPORTED)
   target_include_directories(R::R INTERFACE ${LIBR_INCLUDE_DIRS})
   if(NOT APPLE)
      target_link_libraries(R::R INTERFACE ${LIBR_LIBRARIES})
   endif()
endif()

add_subdirectory("${RWS_SOURCE_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/rws" EXCLUDE_FROM_ALL)

# rsession exports its symbols on ELF platforms (--export-dynamic). Keep the
# module's calls into rws, and the zstd that it bundles, bound to its own copy.
set_target_properties(rws PROPERTIES C_VISIBILITY_PRESET hidden)

add_library(rstudio-rws MODULE RwsModule.cpp)
target_link_libraries(rstudio-rws PRIVATE rws::rws)
if(APPLE)
   target_link_options(rstudio-rws PRIVATE "-undefined" "dynamic_lookup")
endif()

# rsession looks for the module beside itself (see loadRwsModule in RInit.cpp),
# in the build tree as in an installed application
set_target_properties(
   rstudio-rws
   PROPERTIES
      PREFIX ""
      SKIP_BUILD_RPATH TRUE
      LIBRARY_OUTPUT_DIRECTORY "${SESSION_BINARY_DIR}")

install(TARGETS rstudio-rws LIBRARY DESTINATION "${RSTUDIO_INSTALL_BIN}")
