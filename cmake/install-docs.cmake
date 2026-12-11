#
# install-docs.cmake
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

# globals-overlay.cmake may set its own list
if(NOT DEFINED RSTUDIO_INSTALL_DOC_FILES)
   set(RSTUDIO_INSTALL_DOC_FILES
      README.md
      INSTALL
      COPYING
      NOTICE
      ${CMAKE_CURRENT_BINARY_DIR}/SOURCE)
endif()

install(FILES ${RSTUDIO_INSTALL_DOC_FILES}
              ${CMAKE_CURRENT_BINARY_DIR}/VERSION
        DESTINATION ${RSTUDIO_INSTALL_SUPPORTING})
