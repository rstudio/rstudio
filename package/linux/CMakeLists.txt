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

# configure cpack install location
set(CPACK_SET_DESTDIR "ON")
set(CPACK_INSTALL_PREFIX "${CMAKE_INSTALL_PREFIX}")
message(STATUS "Packaging RStudio for ${OS_RELEASE_PRETTY_NAME}")

# detect architecture (packaging platform specific)
find_program(DPKG_EXECUTABLE dpkg)
find_program(RPM_EXECUTABLE rpm)
if (NOT PACKAGE_ARCHITECTURE)
   if(DPKG_EXECUTABLE)
      execute_process(
        COMMAND dpkg --print-architecture
        OUTPUT_VARIABLE PACKAGE_ARCHITECTURE
        OUTPUT_STRIP_TRAILING_WHITESPACE)
   elseif(RPM_EXECUTABLE)
      execute_process(
        COMMAND arch
        OUTPUT_VARIABLE PACKAGE_ARCHITECTURE
        OUTPUT_STRIP_TRAILING_WHITESPACE)
   endif()
endif()

# detect RedHat 5
set(IS_RHEL "OFF")
set(IS_RHEL_5 "OFF")
if(EXISTS "/etc/redhat-release")
   set(IS_RHEL "ON")
   file(READ "/etc/redhat-release" RHEL_RELEASE)
   string(FIND "${RHEL_RELEASE}" "release 5" RHEL_RELEASE_POS)
   if(RHEL_RELEASE_POS GREATER 0)
     set(IS_RHEL_5 "ON")
   endif()
endif()

# set libssl dependency
if(OS_RELEASE_ID STREQUAL "ubuntu")
  if(OS_RELEASE_VERSION_ID VERSION_GREATER_EQUAL "22.04")
    set(RSTUDIO_DEBIAN_DEPENDS_SSL "libssl-dev")
  else()
    set(RSTUDIO_DEBIAN_DEPENDS_SSL "libssl1.0.0 | libssl1.0.2 | libssl1.1")
  endif()
else()
  set(RSTUDIO_DEBIAN_DEPENDS_SSL "libssl-dev")
endif()

# detect SuSE based systems
string(FIND "${RSTUDIO_PACKAGE_OS}" "SUSE" SUSE_POS)

#
# Package configuration.
# The settings an overlay may override or extend are set in this section, and
# the overlay is included at the end of it. Two inputs are set elsewhere:
#   - RSTUDIO_PACKAGE_FILE_NAME_OVERRIDE is never set here; an overlay may set
#     it to change the package file name (it defaults to CPACK_PACKAGE_NAME).
#   - the Desktop CPACK_PACKAGE_NAME comes from package/CMakeLists.txt.
#

# PACKAGE_LONG_DESCRIPTION is based on the description in docs/user/rstudio/index.qmd
set(PACKAGE_LONG_DESCRIPTION "RStudio is an integrated development environment (IDE) designed to support multiple languages, including both R and Python. It includes a console, syntax-highlighting editor that supports direct code execution, and a variety of robust tools for plotting, viewing history, debugging and managing your workspace.")

set(RSTUDIO_PACKAGE_SUFFIX "-")

if(RSTUDIO_SERVER)

  # package name and description
  set(CPACK_PACKAGE_NAME "rstudio-server")
  set(CPACK_PACKAGE_DESCRIPTION "RStudio Server")

  # debian control files (preinst is optional)
  set(DEBIAN_PREINST preinst.in)
  set(DEBIAN_POSTINST postinst.in)
  set(DEBIAN_POSTRM postrm.in)

  # rpm scripts (preinst and posttrans are optional)
  set(RPM_PREINST preinst.sh.in)
  set(RPM_POSTINST postinst.sh.in)
  set(RPM_POSTRM postrm.sh.in)
  set(RPM_POSTTRANS posttrans.sh.in)

  # rpm dependencies
  if(SUSE_POS GREATER 0)
     # SuSE based systems
     list(APPEND RSTUDIO_RPM_DEPENDS "libacl1")
     list(APPEND RSTUDIO_RPM_DEPENDS "libsqlite3-0")
     if(RSTUDIO_PRO_BUILD)
       list(APPEND RSTUDIO_RPM_DEPENDS "libpq5")
     endif()
  else()
    list(APPEND RSTUDIO_RPM_DEPENDS "libacl")
    list(APPEND RSTUDIO_RPM_DEPENDS "sqlite")
    if(RSTUDIO_PRO_BUILD)
      list(APPEND RSTUDIO_RPM_DEPENDS "postgresql-libs")
    endif()
  endif()
  list(APPEND RSTUDIO_RPM_DEPENDS "psmisc")

  # debian dependencies -- to install the .deb from the command line with
  # automatic dependency resolution use e.g.
  #   sudo apt-get install gdebi-core
  #   sudo gdebi rstudio-server-0.97.151-amd64.deb
  list(APPEND RSTUDIO_DEBIAN_DEPENDS
    "${RSTUDIO_DEBIAN_DEPENDS_SSL}"
    "libacl1"
    "psmisc"
    "libclang-dev"
    "libsqlite3-0"
    "lsb-release"
    "sudo")

  if(RSTUDIO_PRO_BUILD)
    list(APPEND RSTUDIO_DEBIAN_DEPENDS "libpq5")
  endif()

  # add rhel to package name for redhat enterprise linux builds
  if(IS_RHEL)
    set(RSTUDIO_PACKAGE_SUFFIX "${RSTUDIO_PACKAGE_SUFFIX}rhel-")
  endif()

elseif(RSTUDIO_ELECTRON)

  # package description
  set(CPACK_PACKAGE_DESCRIPTION "RStudio Desktop")

  # debian control files (Electron; preinst is optional)
  set(DEBIAN_PREINST preinst-electron.in)
  set(DEBIAN_POSTINST postinst-electron.in)
  set(DEBIAN_POSTRM postrm-electron.in)

  # rpm scripts (Electron; preinst and posttrans are optional)
  set(RPM_PREINST preinst-electron.sh.in)
  set(RPM_POSTINST postinst-electron.sh.in)
  set(RPM_POSTRM postrm-electron.sh.in)
  set(RPM_POSTTRANS posttrans-electron.sh.in)

  # rpm dependencies
  if(SUSE_POS GREATER 0)
    # SuSE based systems
    list(
      APPEND RSTUDIO_RPM_DEPENDS
      "libacl1"
      "libxkbcommon-x11-0"
      "libsqlite3-0")
  else()
    list(APPEND RSTUDIO_RPM_DEPENDS
      "libacl"
      "libxkbcommon-x11"
      "sqlite")
  endif()

  # deb dependencies
  list(APPEND RSTUDIO_DEBIAN_DEPENDS
    "${RSTUDIO_DEBIAN_DEPENDS_SSL}"
    "libacl1"
    "libclang-dev"
    "libsqlite3-0"
    "libxkbcommon-x11-0")

endif()

# CPACK_RPM_PACKAGE_AUTOREQPROV is off, so require the OpenSSL libraries we
# link by soname. A distribution that has moved to a newer OpenSSL can then
# satisfy them from its compat package (e.g. openssl3-libs on Fedora 45).
set(RPM_SONAME_SUFFIX "")
if(CMAKE_SIZEOF_VOID_P EQUAL 8)
  set(RPM_SONAME_SUFFIX "()(64bit)")
endif()

# An RPM without these Requires brings back #19647, so a package build fails
# where it could produce an RPM. The configure step can't tell DEB from RPM;
# rpm being installed stands in for it. Developer builds only warn.
set(OPENSSL_SONAME_MESSAGE_MODE WARNING)
if(RSTUDIO_PACKAGE_BUILD AND RPM_EXECUTABLE)
  set(OPENSSL_SONAME_MESSAGE_MODE FATAL_ERROR)
endif()

set(OPENSSL_LINKED_LIBRARIES ${OPENSSL_SSL_LIBRARY} ${OPENSSL_CRYPTO_LIBRARY})
if(NOT OPENSSL_LINKED_LIBRARIES)
  message(${OPENSSL_SONAME_MESSAGE_MODE}
    "OPENSSL_SSL_LIBRARY and OPENSSL_CRYPTO_LIBRARY are empty here; "
    "an RPM built from this configuration would not require OpenSSL.")
endif()

foreach(OPENSSL_LIBRARY ${OPENSSL_LINKED_LIBRARIES})

  # a static library adds no runtime dependency
  if(OPENSSL_LIBRARY MATCHES "\\.a$")
    continue()
  endif()

  execute_process(
    COMMAND "${CMAKE_OBJDUMP}" -p "${OPENSSL_LIBRARY}"
    RESULT_VARIABLE OPENSSL_OBJDUMP_RESULT
    OUTPUT_VARIABLE OPENSSL_OBJDUMP_OUTPUT
    ERROR_VARIABLE OPENSSL_OBJDUMP_ERROR
    ERROR_STRIP_TRAILING_WHITESPACE)

  if(OPENSSL_OBJDUMP_OUTPUT MATCHES "SONAME[ \t]+([^ \t\r\n]+)")
    list(APPEND RSTUDIO_RPM_DEPENDS "${CMAKE_MATCH_1}${RPM_SONAME_SUFFIX}")
  else()
    message(${OPENSSL_SONAME_MESSAGE_MODE}
      "Could not read the SONAME of '${OPENSSL_LIBRARY}' with '${CMAKE_OBJDUMP} -p' "
      "(exit status: '${OPENSSL_OBJDUMP_RESULT}', stderr: '${OPENSSL_OBJDUMP_ERROR}'); "
      "an RPM built from this configuration would not require it.")
  endif()

endforeach()

# depend on a recent libc
list(APPEND RSTUDIO_DEBIAN_DEPENDS "libc6 (>= 2.7)")

# use all available cores for compression
include(ProcessorCount)
ProcessorCount(N)
if(NOT N EQUAL 0)
  set(CPACK_THREADS ${N})
endif()

# debian-specific
set(CPACK_DEBIAN_PACKAGE_SUGGESTS "r-base (>= ${RSTUDIO_R_MAJOR_VERSION_REQUIRED}.${RSTUDIO_R_MINOR_VERSION_REQUIRED}.${RSTUDIO_R_PATCH_VERSION_REQUIRED})")
set(CPACK_DEBIAN_PACKAGE_CONTROL_STRICT_PERMISSION TRUE)
# zstd is faster, but dpkg-sig produces invalid signatures for zstd-compressed
# .deb files, so it is only used when RSTUDIO_FAST_COMPRESSION is set (unsigned
# branch builds)
if(RSTUDIO_FAST_COMPRESSION)
  set(CPACK_DEBIAN_COMPRESSION_TYPE "zstd")
else()
  set(CPACK_DEBIAN_COMPRESSION_TYPE "xz")
endif()

# rpm-specific
set(CPACK_RPM_PACKAGE_LICENSE "AGPL v.3.0")
set(CPACK_RPM_PACKAGE_GROUP "Development/Tools")
set(CPACK_RPM_PACKAGE_AUTOREQPROV " no")
set(CPACK_RPM_SPEC_INSTALL_POST "/bin/true")

# /usr and /usr/lib are already present in CPACK_RPM_EXCLUDE_FROM_AUTO_FILELIST,
# but some Linux distributions complain without this explicit suppression
# set _build_id_links none to avoid conflicts with other packages providing Electron bits
set(CPACK_RPM_SPEC_MORE_DEFINE [=[
%define ignore \#
%define _build_id_links none
%define _binary_payload w3.zstdio
]=])

set(CPACK_RPM_USER_FILELIST
  "%ignore /usr"
  "%ignore /usr/lib")

set(CPACK_RPM_EXCLUDE_FROM_AUTO_FILELIST_ADDITION
  "/usr/share/applications"
  "/usr/share/icons"
  "/usr/share/pixmaps"
  "/usr/share/mime/packages"
  "/usr/share/mime"
  "/usr/share/icons/hicolor"
  "/usr/share/icons/hicolor/16x16"
  "/usr/share/icons/hicolor/16x16/apps"
  "/usr/share/icons/hicolor/24x24/apps"
  "/usr/share/icons/hicolor/256x256/apps"
  "/usr/share/icons/hicolor/32x32/apps"
  "/usr/share/icons/hicolor/48x48/apps"
  "/usr/share/icons/hicolor/24x24"
  "/usr/share/icons/hicolor/256x256"
  "/usr/share/icons/hicolor/32x32"
  "/usr/share/icons/hicolor/48x48"
  "/usr/share/icons/hicolor"
  "/usr/share/icons/hicolor/16x16"
  "/usr/share/icons/hicolor/16x16/apps"
  "/usr/share/icons/hicolor/24x24/apps"
  "/usr/share/icons/hicolor/256x256/apps"
  "/usr/share/icons/hicolor/32x32/apps"
  "/usr/share/icons/hicolor/48x48/apps"
  "/usr/share/icons/hicolor/16x16/mimetypes"
  "/usr/share/icons/hicolor/24x24/mimetypes"
  "/usr/share/icons/hicolor/256x256/mimetypes"
  "/usr/share/icons/hicolor/32x32/mimetypes"
  "/usr/share/icons/hicolor/48x48/mimetypes"
  "/usr/share/icons/hicolor/24x24"
  "/usr/share/icons/hicolor/256x256"
  "/usr/share/icons/hicolor/32x32"
  "/usr/share/icons/hicolor/48x48")

# include overlay if it exists
if(RSTUDIO_SERVER)
  include("${CMAKE_CURRENT_SOURCE_DIR}/CMakeOverlay.txt" OPTIONAL)
elseif(RSTUDIO_ELECTRON)
  include("${CMAKE_CURRENT_SOURCE_DIR}/CMakeOverlayDesktop.txt" OPTIONAL)
endif()

#
# Derived package settings.
# The overlay cannot override anything below this point.
#

# dynamically configured debian control scripts--process to temporary files
# the optional scripts are included only if their templates exist
set(DEBIAN_CONTROL_SCRIPTS postinst postrm)
if(DEBIAN_PREINST AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/debian-control/${DEBIAN_PREINST}")
  list(PREPEND DEBIAN_CONTROL_SCRIPTS preinst)
endif()

set(DEBIAN_CONTROL_SCRIPT_FILES)
set(CPACK_DEBIAN_PACKAGE_CONTROL_EXTRA)
foreach(SCRIPT ${DEBIAN_CONTROL_SCRIPTS})
  string(TOUPPER "${SCRIPT}" SCRIPT_VAR)
  configure_file(${CMAKE_CURRENT_SOURCE_DIR}/debian-control/${DEBIAN_${SCRIPT_VAR}}
                 ${CMAKE_CURRENT_BINARY_DIR}${CMAKE_FILES_DIRECTORY}/${SCRIPT})
  list(APPEND DEBIAN_CONTROL_SCRIPT_FILES "${CMAKE_CURRENT_BINARY_DIR}${CMAKE_FILES_DIRECTORY}/${SCRIPT}")
  list(APPEND CPACK_DEBIAN_PACKAGE_CONTROL_EXTRA "${CMAKE_CURRENT_BINARY_DIR}/debian-control/${SCRIPT}")
endforeach()

# Lintian insists on 0755 permissions on maintainer scripts, but by default
# CMake just copies the permissions set on the original (*.in) files, which
# can change when those files are created/altered by source control. We set
# 0755 manually on these files to avoid any dependencies on particular
# permissions bits on the source files.
file(COPY ${DEBIAN_CONTROL_SCRIPT_FILES}
          DESTINATION ${CMAKE_CURRENT_BINARY_DIR}/debian-control
          FILE_PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE GROUP_READ
          GROUP_EXECUTE WORLD_READ WORLD_EXECUTE)

# dynamically configured rpm scripts
if(RPM_PREINST AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_PREINST}")
  configure_file(${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_PREINST}
                 ${CMAKE_CURRENT_BINARY_DIR}/rpm-script/preinst.sh)
  set(CPACK_RPM_PRE_INSTALL_SCRIPT_FILE "${CMAKE_CURRENT_BINARY_DIR}/rpm-script/preinst.sh")
endif()
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_POSTINST}
               ${CMAKE_CURRENT_BINARY_DIR}/rpm-script/postinst.sh)
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_POSTRM}
               ${CMAKE_CURRENT_BINARY_DIR}/rpm-script/postrm.sh)
set(CPACK_RPM_POST_INSTALL_SCRIPT_FILE "${CMAKE_CURRENT_BINARY_DIR}/rpm-script/postinst.sh")
set(CPACK_RPM_POST_UNINSTALL_SCRIPT_FILE "${CMAKE_CURRENT_BINARY_DIR}/rpm-script/postrm.sh")
if(RPM_POSTTRANS AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_POSTTRANS}")
  configure_file(${CMAKE_CURRENT_SOURCE_DIR}/rpm-script/${RPM_POSTTRANS}
                 ${CMAKE_CURRENT_BINARY_DIR}/rpm-script/posttrans.sh)
  set(CPACK_RPM_POST_TRANS_SCRIPT_FILE "${CMAKE_CURRENT_BINARY_DIR}/rpm-script/posttrans.sh")
endif()

# package file name
if(DEFINED RSTUDIO_PACKAGE_FILE_NAME_OVERRIDE)
  set(RSTUDIO_PACKAGE_FILE_NAME "${RSTUDIO_PACKAGE_FILE_NAME_OVERRIDE}")
else()
  set(RSTUDIO_PACKAGE_FILE_NAME "${CPACK_PACKAGE_NAME}")
endif()

set(CPACK_PACKAGE_FILE_NAME "${RSTUDIO_PACKAGE_FILE_NAME}${RSTUDIO_PACKAGE_SUFFIX}${CPACK_PACKAGE_VERSION}-${PACKAGE_ARCHITECTURE}")
if(NOT ${CMAKE_BUILD_TYPE} STREQUAL "Release")
   set(CPACK_PACKAGE_FILE_NAME "${CPACK_PACKAGE_FILE_NAME}-${CMAKE_BUILD_TYPE}")
endif()

string(REPLACE "+" "-" CPACK_PACKAGE_FILE_NAME "${CPACK_PACKAGE_FILE_NAME}")
string(TOLOWER "${CPACK_PACKAGE_FILE_NAME}" CPACK_PACKAGE_FILE_NAME)

# debian-specific
list(JOIN RSTUDIO_DEBIAN_DEPENDS ", " RSTUDIO_DEBIAN_DEPENDS)
set(CPACK_DEBIAN_PACKAGE_DESCRIPTION "${CPACK_PACKAGE_DESCRIPTION}\n ${PACKAGE_LONG_DESCRIPTION}")
set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "${PACKAGE_ARCHITECTURE}")
set(CPACK_DEBIAN_PACKAGE_DEPENDS "${RSTUDIO_DEBIAN_DEPENDS}")

# rpm-specific
list(JOIN RSTUDIO_RPM_DEPENDS ", " RSTUDIO_RPM_DEPENDS)
set(CPACK_RPM_PACKAGE_SUMMARY "${CPACK_PACKAGE_DESCRIPTION}")
set(CPACK_RPM_PACKAGE_DESCRIPTION "${PACKAGE_LONG_DESCRIPTION}")
set(CPACK_RPM_PACKAGE_ARCHITECTURE "${PACKAGE_ARCHITECTURE}")
set(CPACK_RPM_PACKAGE_REQUIRES "${RSTUDIO_RPM_DEPENDS}")

# build package
include(CPack)
