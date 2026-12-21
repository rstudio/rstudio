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

# define package suffix
set(RSTUDIO_PACKAGE_SUFFIX "-")

# include overlay if it exists
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/CMakeOverlay.txt")
   include(CMakeOverlay.txt)
endif()

# help install script find arm64 components
set(
   RSESSION_ARM64_PATH
   "${CMAKE_CURRENT_SOURCE_DIR}/build-arm64/src/cpp/session/rsession"
   CACHE INTERNAL "")

# help the install script find the arm64 slices of universal binaries
set(
   RSTUDIO_RWS_ARM64_PATH
   "${CMAKE_CURRENT_SOURCE_DIR}/build-arm64/src/cpp/session/rstudio-rws.so"
   CACHE INTERNAL "")

set(
   DIAGNOSTICS_ARM64_PATH
   "${CMAKE_CURRENT_SOURCE_DIR}/build-arm64/src/cpp/diagnostics/diagnostics"
   CACHE INTERNAL "")

set(
   RPOSTBACK_ARM64_PATH
   "${CMAKE_CURRENT_SOURCE_DIR}/build-arm64/src/cpp/session/postback/rpostback"
   CACHE INTERNAL "")

# developer-id code signing
if(RSTUDIO_PACKAGE_BUILD AND NOT RSESSION_ALTERNATE_BUILD)

   configure_and_install("cmake/merge-electron.cmake")
   configure_and_install("cmake/prepare-package.cmake")
   configure_and_install("cmake/codesign-package.cmake")

endif()

# package attributes
set(CPACK_PACKAGE_FILE_NAME "${CPACK_PACKAGE_NAME}${RSTUDIO_PACKAGE_SUFFIX}${CPACK_PACKAGE_VERSION}")
string(REPLACE "+" "-" CPACK_PACKAGE_FILE_NAME "${CPACK_PACKAGE_FILE_NAME}")

# create drag and drop installer
set(CPACK_BINARY_DRAGNDROP ON)

include(CPack)
