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

project (R)

# include files
file(GLOB_RECURSE R_HEADER_FILES "*.h*")

# source files
set (R_SOURCE_FILES
   RErrorCategory.cpp
   RExec.cpp
   RFunctionHook.cpp
   RJson.cpp
   RJsonRpc.cpp
   ROptions.cpp
   RRoutines.cpp
   RRuntime.cpp
   RSerialization.cpp
   RSexp.cpp
   RSourceManager.cpp
   RUtil.cpp
   RVersion.cpp
   RVersionInfo.cpp
   session/RBusy.cpp
   session/RClientMetrics.cpp
   session/RClientState.cpp
   session/RConsoleActions.cpp
   session/RConsoleHistory.cpp
   session/RDiscovery.cpp
   session/RInit.cpp
   session/RQuit.cpp
   session/RRestartContext.cpp
   session/RScriptCallbacks.cpp
   session/RSearchPath.cpp
   session/RSessionState.cpp
   session/RSession.cpp
   session/RStdCallbacks.cpp
   session/RSuspend.cpp
   session/graphics/RGraphicsDevice.cpp
   session/graphics/RGraphicsErrorCategory.cpp
   session/graphics/RGraphicsPlot.cpp
   session/graphics/RGraphicsPlotManipulator.cpp
   session/graphics/RGraphicsPlotManipulatorManager.cpp
   session/graphics/RGraphicsPlotManager.cpp
   session/graphics/RGraphicsUtils.cpp
   session/graphics/RGraphicsDevDesc.cpp
   session/graphics/RGraphicsHandler.cpp
   session/graphics/RGraphicsQuartzImage.cpp
   session/graphics/RShadowPngGraphicsHandler.cpp
)

# UNIX specific
if (UNIX)

   set(R_SOURCE_FILES ${R_SOURCE_FILES}
      session/REmbeddedPosix.cpp
   )

# Win32 specific
else()

   set(R_SOURCE_FILES ${R_SOURCE_FILES}
      session/REmbeddedWin32.cpp
   )

endif()

# create a config file
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/config.h.in
               ${CMAKE_CURRENT_BINARY_DIR}/config.h)

# include directories
include_directories(
   include
   ${CMAKE_CURRENT_BINARY_DIR}
   ${CORE_SOURCE_DIR}/include
   ${EXT_SOURCE_DIR}
   ${LIBR_INCLUDE_DIRS}
   ${SHARED_CORE_SOURCE_DIR}/include
)

# define library
add_library(rstudio-r STATIC ${R_SOURCE_FILES} ${R_HEADER_FILES})
define_source_file_names(rstudio-r)

# rws finds R on its own unless it is handed an R::R target. Hand it the R
# that the rest of the build uses, with only the headers on macOS, where
# rstudio-r itself is not linked against R (see below).
if(NOT TARGET R::R)
   add_library(R::R INTERFACE IMPORTED)
   target_include_directories(R::R INTERFACE ${LIBR_INCLUDE_DIRS})
   if(NOT APPLE)
      target_link_libraries(R::R INTERFACE ${LIBR_LIBRARIES})
   endif()
endif()

add_subdirectory("${RWS_SOURCE_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/rws" EXCLUDE_FROM_ALL)

# rsession exports its symbols on ELF platforms (--export-dynamic), where the
# rws package, if a user loads it, would otherwise be bound to this copy of the
# library in place of its own.
set_target_properties(rws PROPERTIES C_VISIBILITY_PRESET hidden)

# link dependencies
target_link_libraries(rstudio-r rstudio-core rws::rws)

if(APPLE)
   target_link_libraries(rstudio-r "-undefined dynamic_lookup" ${APPLICATION_SERVICES_LIBRARY})
else()
   target_link_libraries(rstudio-r ${LIBR_LIBRARIES} ${YAML_CPP_LIBRARIES})
endif()

# install rules
if (NOT RSTUDIO_SESSION_WIN32)
   file(GLOB R_SRC_FILES "R/*.R")
   install(FILES ${R_SRC_FILES} DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/R)
endif()

