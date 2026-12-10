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

project(SESSION)

add_subdirectory(workers)

if(WIN32 AND NOT RSTUDIO_SESSION_WIN32)
   set(RSTUDIO_WIN32_BUILD_UTF8_SESSION TRUE)
endif()

option(RSTUDIO_DISABLE_CHECK_FOR_UPDATES "Disable the check for updates feature" OFF)
if(RSTUDIO_DISABLE_CHECK_FOR_UPDATES)
   add_definitions(-DDISABLE_UPDATE_CHECK)
   message(STATUS "Configured to remove check for updates feature")
endif()

# Verify the dependency installers have been run as required.
include("${RSTUDIO_PROJECT_ROOT}/dependencies/common/rig.cmake")

if(WIN32)
   set(RSTUDIO_DEPENDENCIES_DICTIONARIES_DIR "${RSTUDIO_DEPENDENCIES_DIR}/common/dictionaries")
   set(RSTUDIO_DEPENDENCIES_MATHJAX_DIR      "${RSTUDIO_DEPENDENCIES_DIR}/common/mathjax-27")
   set(RSTUDIO_DEPENDENCIES_MATHJAX4_DIR     "${RSTUDIO_DEPENDENCIES_DIR}/common/mathjax-4")
   set(RSTUDIO_DEPENDENCIES_QUARTO_DIR       "${RSTUDIO_DEPENDENCIES_DIR}/common/quarto")
   set(RSTUDIO_DEPENDENCIES_COPILOT_DIR      "${RSTUDIO_DEPENDENCIES_DIR}/common/copilot-language-server-js")
   set(RSTUDIO_DEPENDENCIES_RIG_DIR          "${RSTUDIO_DEPENDENCIES_DIR}/common/rig/${RSTUDIO_RIG_VERSION}")
else()

   # indirection to help build machine find these libraries?
   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/dictionaries")
      set(RSTUDIO_DEPENDENCIES_DICTIONARIES_DIR "${RSTUDIO_TOOLS_ROOT}/dictionaries")
   else()
      set(RSTUDIO_DEPENDENCIES_DICTIONARIES_DIR "${RSTUDIO_DEPENDENCIES_DIR}/dictionaries")
   endif()
   
   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/mathjax-27")
      set(RSTUDIO_DEPENDENCIES_MATHJAX_DIR "${RSTUDIO_TOOLS_ROOT}/mathjax-27")
   else()
      set(RSTUDIO_DEPENDENCIES_MATHJAX_DIR "${RSTUDIO_DEPENDENCIES_DIR}/mathjax-27")
   endif()

   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/mathjax-4")
      set(RSTUDIO_DEPENDENCIES_MATHJAX4_DIR "${RSTUDIO_TOOLS_ROOT}/mathjax-4")
   else()
      set(RSTUDIO_DEPENDENCIES_MATHJAX4_DIR "${RSTUDIO_DEPENDENCIES_DIR}/mathjax-4")
   endif()

   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/quarto")
      set(RSTUDIO_DEPENDENCIES_QUARTO_DIR "${RSTUDIO_TOOLS_ROOT}/quarto")
   else()
      set(RSTUDIO_DEPENDENCIES_QUARTO_DIR "${RSTUDIO_DEPENDENCIES_DIR}/quarto")
   endif()

   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/copilot-language-server-js")
      set(RSTUDIO_DEPENDENCIES_COPILOT_DIR "${RSTUDIO_TOOLS_ROOT}/copilot-language-server-js")
   else()
      set(RSTUDIO_DEPENDENCIES_COPILOT_DIR "${RSTUDIO_DEPENDENCIES_DIR}/copilot-language-server-js")
   endif()

   if(EXISTS "${RSTUDIO_TOOLS_ROOT}/rig/${RSTUDIO_RIG_VERSION}")
      set(RSTUDIO_DEPENDENCIES_RIG_DIR "${RSTUDIO_TOOLS_ROOT}/rig/${RSTUDIO_RIG_VERSION}")
   else()
      set(RSTUDIO_DEPENDENCIES_RIG_DIR "${RSTUDIO_DEPENDENCIES_DIR}/rig/${RSTUDIO_RIG_VERSION}")
   endif()
endif()


# install pandoc
# - by default, we use quarto + quarto's bundled pandoc
# - if quarto is not enabled, use pandoc fallback
if(QUARTO_ENABLED)
   set(RSTUDIO_DEPENDENCIES_PANDOC_DIR "${RSTUDIO_DEPENDENCIES_QUARTO_DIR}/bin/tools")
elseif(EXISTS "${RSTUDIO_TOOLS_ROOT}/pandoc/${PANDOC_VERSION}")
   set(RSTUDIO_DEPENDENCIES_PANDOC_DIR "${RSTUDIO_TOOLS_ROOT}/pandoc/${PANDOC_VERSION}")
else()
   set(RSTUDIO_DEPENDENCIES_PANDOC_DIR "${RSTUDIO_DEPENDENCIES_DIR}/pandoc/${PANDOC_VERSION}")
endif()


# validate our dependencies exist
foreach(VAR RSTUDIO_DEPENDENCIES_DICTIONARIES_DIR
            RSTUDIO_DEPENDENCIES_MATHJAX_DIR
            RSTUDIO_DEPENDENCIES_MATHJAX4_DIR
            RSTUDIO_DEPENDENCIES_PANDOC_DIR
            RSTUDIO_DEPENDENCIES_QUARTO_DIR
            RSTUDIO_DEPENDENCIES_COPILOT_DIR
            RSTUDIO_DEPENDENCIES_RIG_DIR)

 
   # skip quarto if not enabled
   if("${VAR}" STREQUAL "RSTUDIO_DEPENDENCIES_QUARTO_DIR" AND NOT QUARTO_ENABLED)
      continue()
   endif()

   # skip Copilot if not enabled
   if("${VAR}" STREQUAL "RSTUDIO_DEPENDENCIES_COPILOT_DIR" AND NOT RSTUDIO_ENABLE_COPILOT)
      continue()
   endif()

   # skip rig unless building the desktop, which alone installs R with it
   if("${VAR}" STREQUAL "RSTUDIO_DEPENDENCIES_RIG_DIR" AND NOT RSTUDIO_ELECTRON)
      continue()
   endif()

   # validate existence
   if(NOT EXISTS "${${VAR}}")
      message(FATAL_ERROR "${${VAR}} not found (re-run install-dependencies script to install")
   endif()

   # cache variables so they can be seen by configure_file
   set("${VAR}" "${${VAR}}" CACHE INTERNAL "")
   
endforeach()

# Fail at configure time if rig was only partially installed.
if(RSTUDIO_ELECTRON AND NOT EXISTS "${RSTUDIO_DEPENDENCIES_RIG_DIR}/bin/rig${CMAKE_EXECUTABLE_SUFFIX}")
   message(FATAL_ERROR "rig executable not found (re-run install-dependencies script to install)")
endif()

# verify embedded packages are available
foreach(PKG ${RSTUDIO_EMBEDDED_PACKAGES})
   file(GLOB PKG_FILES "${RSTUDIO_DEPENDENCIES_DIR}/common/${PKG}*.tar.gz")
   if(NOT PKG_FILES)
      message(FATAL_ERROR "${PKG} package not found (re-run install-dependencies script to install)")
   endif()
endforeach()

# verify libclang is installed (Windows only)
if(WIN32)
   # not x64's 13.0.1: LLVM 13 can't read the ARM64 Rtools headers, and its
   # ARM64 build aborts on failed asserts; keep in step with install-dependencies.cmd
   set(LIBCLANG_ARM64_VERSION "23.1.6")
   set(LIBCLANG_ARM64_DIR "${RSTUDIO_DEPENDENCIES_DIR}/common/libclang/${LIBCLANG_ARM64_VERSION}/arm64")
   if(RSTUDIO_WINDOWS_ARM64)
      set(LIBCLANG_VERSION "${LIBCLANG_ARM64_VERSION}")
   else()
      set(LIBCLANG_VERSION "13.0.1")
   endif()
   set(LIBCLANG_DIR "${RSTUDIO_DEPENDENCIES_DIR}/common/libclang/${LIBCLANG_VERSION}")
   if(NOT EXISTS "${LIBCLANG_DIR}")
      message(FATAL_ERROR "libclang ${LIBCLANG_VERSION} not found  (re-run install-dependencies script to install)")
   endif()
   # the file, not the folder: install-dependencies.cmd makes the folder before extracting into it
   if(RSTUDIO_PACKAGE_ARM64_SESSION AND NOT EXISTS "${LIBCLANG_ARM64_DIR}/libclang.dll")
      message(FATAL_ERROR "ARM64 libclang ${LIBCLANG_ARM64_VERSION} not found: no libclang.dll in ${LIBCLANG_ARM64_DIR} (re-run install-dependencies.cmd arm64)")
   endif()
endif()

# include files
file(GLOB_RECURSE SESSION_HEADER_FILES CONFIGURE_DEPENDS "*.h*")


# source files
set(SESSION_SOURCE_FILES
   SessionActiveSessionsStorage.cpp
   SessionAsyncRProcess.cpp
   SessionAsyncDownloadFile.cpp
   SessionClientEvent.cpp
   SessionClientEventQueue.cpp
   SessionClientEventService.cpp
   SessionClientInit.cpp
   SessionConsoleInput.cpp
   SessionConsoleOutput.cpp
   SessionConsoleProcess.cpp
   SessionConsoleProcessApi.cpp
   SessionConsoleProcessInfo.cpp
   SessionConsoleProcessPersist.cpp
   SessionConsoleProcessSocket.cpp
   SessionConsoleProcessSocketPacket.cpp
   SessionConsoleProcessTable.cpp
   SessionContentUrls.cpp
   SessionCRANOverlay.cpp
   SessionDirs.cpp
   SessionRpc.cpp
   SessionHttpMethods.cpp
   SessionInit.cpp
   SessionMain.cpp
   SessionMainOverlay.cpp
   SessionMainProcess.cpp
   SessionModuleContext.cpp
   SessionOptions.cpp
   SessionOptionsOverlay.cpp
   SessionPandoc.cpp
   SessionPasswordManager.cpp
   SessionPerFilePathStorage.cpp
   SessionPersistentState.cpp
   SessionPostback.cpp
   SessionServerRpc.cpp
   SessionServerRpcOverlay.cpp
   SessionSSH.cpp
   SessionSourceDatabase.cpp
   SessionSourceDatabaseSupervisor.cpp
   SessionSuspend.cpp
   SessionSuspendOverlay.cpp
   SessionSuspendFilter.cpp
   SessionUriHandlers.cpp
   SessionUrlPorts.cpp
   SessionWorkerContext.cpp
   SessionOfflineService.cpp
   http/SessionHttpConnectionQueue.cpp
   http/SessionHttpConnectionUtils.cpp
   modules/RStudioAPI.cpp
   modules/SessionAbout.cpp
   modules/SessionAir.cpp
   modules/SessionApiPrefs.cpp
   modules/SessionAskPass.cpp
   modules/SessionAskSecret.cpp
   modules/SessionAsyncPackageInformation.cpp
   modules/SessionAuthoring.cpp
   modules/SessionBreakpoints.cpp
   modules/SessionChat.cpp
   modules/chat/ChatBackendStdout.cpp
   modules/chat/ChatComposerText.cpp
   modules/chat/ChatExecutionDeadline.cpp
   modules/chat/ChatConstants.cpp
   modules/chat/ChatTypes.cpp
   modules/chat/ChatLogging.cpp
   modules/chat/ChatInstallation.cpp
   modules/chat/ChatIntegrity.cpp
   modules/chat/ChatSlots.cpp
   modules/chat/ChatSelector.cpp
   modules/chat/ChatUpdateThrottle.cpp
   modules/chat/ChatStaticFiles.cpp
   modules/SessionAssistant.cpp
   modules/SessionCodeSearch.cpp
   modules/SessionConfigFile.cpp
   modules/SessionCRANMirrors.cpp
   modules/SessionClipboard.cpp
   modules/SessionConsole.cpp
   modules/SessionCpp.cpp
   modules/SessionDebugging.cpp
   modules/SessionDependencies.cpp
   modules/SessionDependencyList.cpp
   modules/SessionDiagnostics.cpp
   modules/SessionDirty.cpp
   modules/SessionErrors.cpp
   modules/SessionFiles.cpp
   modules/SessionFilesListingMonitor.cpp
   modules/SessionFilesQuotas.cpp
   modules/SessionFilesUpload.cpp
   modules/SessionFind.cpp
   modules/SessionFonts.cpp
   modules/SessionGit.cpp
   modules/SessionGraphics.cpp
   modules/SessionHelp.cpp
   modules/SessionHelpHome.cpp
   modules/SessionHistory.cpp
   modules/SessionHistoryArchive.cpp
   modules/SessionHTMLPreview.cpp
   modules/SessionJulia.cpp
   modules/SessionLibGit2.cpp
   modules/SessionLibPathsIndexer.cpp
   modules/SessionLimits.cpp
   modules/SessionLists.cpp
   modules/SessionLogging.cpp
   modules/SessionLSP.cpp
   modules/SessionMarkers.cpp
   modules/SessionNodeTools.cpp
   modules/SessionObjectExplorer.cpp
   modules/SessionPackageProvidedExtension.cpp
   modules/SessionPackages.cpp
   modules/SessionPackrat.cpp
   modules/SessionPath.cpp
   modules/SessionPlots.cpp
   modules/SessionPlumberViewer.cpp
   modules/SessionPPM.cpp
   modules/SessionProfiler.cpp
   modules/SessionProjectTemplate.cpp
   modules/SessionPythonEnvironments.cpp
   modules/SessionRAddins.cpp
   modules/SessionRCompletions.cpp
   modules/SessionRenv.cpp
   modules/SessionRig.cpp
   modules/SessionReticulate.cpp
   modules/SessionRHooks.cpp
   modules/SessionRParser.cpp
   modules/SessionRPubs.cpp
   modules/SessionRSConnect.cpp
   modules/SessionRUtil.cpp
   modules/SessionRVersions.cpp
   modules/SessionShinyViewer.cpp
   modules/SessionSnippets.cpp
   modules/SessionSource.cpp
   modules/SessionSpelling.cpp
   modules/SessionTerminal.cpp
   modules/SessionTerminalShell.cpp
   modules/SessionTests.cpp
   modules/SessionThemes.cpp
   modules/SessionTutorial.cpp
   modules/SessionSVN.cpp
   modules/SessionSystemResources.cpp
   modules/SessionUpdates.cpp
   modules/SessionUserCommands.cpp
   modules/SessionVCS.cpp
   modules/SessionWorkbench.cpp
   modules/SessionTrust.cpp
   modules/SessionTrustOverlay.cpp
   modules/SessionUserPrefs.cpp
   modules/SessionUserPrefsMigration.cpp
   modules/build/SessionBuild.cpp
   modules/build/SessionBuildEnvironment.cpp
   modules/build/SessionBuildErrors.cpp
   modules/build/SessionSourceCpp.cpp
   modules/clang/CompilationDatabase.cpp
   modules/clang/CodeCompletion.cpp
   modules/clang/DefinitionIndex.cpp
   modules/clang/Diagnostics.cpp
   modules/clang/FindReferences.cpp
   modules/clang/GoToDefinition.cpp
   modules/clang/SessionClang.cpp
   modules/clang/SourceIndex.cpp
   modules/connections/ActiveConnections.cpp
   modules/connections/Connection.cpp
   modules/connections/ConnectionHistory.cpp
   modules/connections/ConnectionsIndexer.cpp
   modules/connections/SessionConnections.cpp
   modules/customsource/SessionCustomSource.cpp
   modules/data/SessionData.cpp
   modules/data/DataViewer.cpp
   modules/environment/EnvironmentMonitor.cpp
   modules/environment/EnvironmentUtils.cpp
   modules/environment/SessionEnvironment.cpp
   modules/jobs/AsyncRJobManager.cpp
   modules/jobs/SessionJobs.cpp
   modules/jobs/ScriptJob.cpp
   modules/jobs/Job.cpp
   modules/jobs/JobsApi.cpp
   modules/mathjax/SessionMathJax.cpp
   modules/panmirror/SessionPanmirror.cpp
   modules/panmirror/SessionPanmirrorBibliography.cpp
   modules/panmirror/SessionPanmirrorCrossref.cpp
   modules/panmirror/SessionPanmirrorDataCite.cpp
   modules/panmirror/SessionPanmirrorDOI.cpp
   modules/panmirror/SessionPanmirrorPandoc.cpp
   modules/panmirror/SessionPanmirrorPubMed.cpp
   modules/panmirror/SessionPanmirrorUtils.cpp
   modules/overlay/SessionOverlay.cpp
   modules/plumber/SessionPlumber.cpp
   modules/presentation/SessionPresentation.cpp
   modules/presentation/PresentationLog.cpp
   modules/presentation/PresentationState.cpp
   modules/presentation/SlideMediaRenderer.cpp
   modules/presentation/SlideNavigationList.cpp
   modules/presentation/SlideParser.cpp
   modules/presentation/SlideQuizRenderer.cpp
   modules/presentation/SlideRenderer.cpp
   modules/presentation/SlideRequestHandler.cpp
   modules/preview/SessionPreview.cpp
   modules/rmarkdown/SessionBlogdown.cpp
   modules/rmarkdown/SessionBookdown.cpp
   modules/rmarkdown/SessionBookdownXRefs.cpp
   modules/rmarkdown/SessionRMarkdown.cpp
   modules/rmarkdown/SessionRmdNotebook.cpp
   modules/rmarkdown/SessionExecuteChunkOperation.cpp
   modules/rmarkdown/NotebookAlternateEngines.cpp
   modules/rmarkdown/NotebookCache.cpp
   modules/rmarkdown/NotebookCacheRenderer.cpp
   modules/rmarkdown/NotebookCapture.cpp
   modules/rmarkdown/NotebookChunkDefs.cpp
   modules/rmarkdown/NotebookChunkOptions.cpp
   modules/rmarkdown/NotebookConditions.cpp
   modules/rmarkdown/NotebookData.cpp
   modules/rmarkdown/NotebookDocQueue.cpp
   modules/rmarkdown/NotebookErrors.cpp
   modules/rmarkdown/NotebookExec.cpp
   modules/rmarkdown/NotebookHtmlWidgets.cpp
   modules/rmarkdown/NotebookOutput.cpp
   modules/rmarkdown/NotebookPaths.cpp
   modules/rmarkdown/NotebookPlotReplay.cpp
   modules/rmarkdown/NotebookPlots.cpp
   modules/rmarkdown/NotebookQueue.cpp
   modules/rmarkdown/NotebookQueueUnit.cpp
   modules/rmarkdown/NotebookWorkingDir.cpp
   modules/rmarkdown/RMarkdownPresentation.cpp
   modules/rmarkdown/RMarkdownTemplates.cpp
   modules/quarto/SessionQuarto.cpp
   modules/quarto/SessionQuartoJob.cpp
   modules/quarto/SessionQuartoPreview.cpp
   modules/quarto/SessionQuartoResources.cpp
   modules/quarto/SessionQuartoXRefs.cpp
   modules/shiny/SessionShiny.cpp
   modules/shiny/SessionPyShiny.cpp
   modules/shiny/ShinyAsyncJob.cpp
   modules/sql/SessionSql.cpp
   modules/stan/SessionStan.cpp
   modules/tex/SessionCompilePdf.cpp
   modules/tex/SessionCompilePdfSupervisor.cpp
   modules/tex/SessionPdfLatex.cpp
   modules/tex/SessionRnwConcordance.cpp
   modules/tex/SessionRnwWeave.cpp
   modules/tex/SessionSynctex.cpp
   modules/tex/SessionTexUtils.cpp
   modules/tex/SessionViewPdf.cpp
   modules/vcs/SessionVCSCore.cpp
   modules/vcs/SessionVCSUtils.cpp
   modules/viewer/SessionViewer.cpp
   modules/viewer/ViewerHistory.cpp
   modules/zotero/ZoteroBetterBibTeX.cpp
   modules/zotero/ZoteroCollections.cpp
   modules/zotero/ZoteroCollectionsWeb.cpp
   modules/zotero/ZoteroCollectionsLocal.cpp
   modules/zotero/ZoteroCSL.cpp
   modules/zotero/ZoteroUtil.cpp
   modules/zotero/SessionZotero.cpp
   prefs/PrefLayer.cpp
   prefs/Preferences.cpp
   prefs/UserPrefValues.cpp
   prefs/UserPrefValuesNative.cpp
   prefs/UserPrefs.cpp
   prefs/UserPrefsComputedLayer.cpp
   prefs/UserPrefsDefaultLayer.cpp
   prefs/UserPrefsLayer.cpp
   prefs/UserPrefsProjectLayer.cpp
   prefs/UserPrefsSystemLayer.cpp
   prefs/UserState.cpp
   prefs/UserStateComputedLayer.cpp
   prefs/UserStateDefaultLayer.cpp
   prefs/UserStateLayer.cpp
   prefs/UserStateValues.cpp
   projects/SessionProjects.cpp
   projects/SessionProjectContext.cpp
   projects/SessionProjectFirstRun.cpp
   projects/SessionProjectsOverlay.cpp
   "${CMAKE_CURRENT_BINARY_DIR}/SessionAddins.cpp"
)

# platform specific source files
if(UNIX)
   set(SESSION_SOURCE_FILES ${SESSION_SOURCE_FILES}
      http/SessionPosixHttpConnectionListener.cpp
   )
   if(RSTUDIO_SERVER)
      set(SESSION_SOURCE_FILES ${SESSION_SOURCE_FILES}
         modules/SessionCrypto.cpp
      )
   endif()
   if(APPLE)
      set(SESSION_SOURCE_FILES ${SESSION_SOURCE_FILES}
         SessionModuleContext.mm
      )
   endif()
else()
   set(SESSION_SOURCE_FILES ${SESSION_SOURCE_FILES}
      http/SessionWin32HttpConnectionListener.cpp
      modules/build/SessionInstallRtools.cpp
      SessionModuleContextWin32.cpp
   )
endif()

# R files
file(GLOB_RECURSE SESSION_R_FILES CONFIGURE_DEPENDS "modules/*.R")

# test files
if (RSTUDIO_UNIT_TESTS_ENABLED)
  file(GLOB_RECURSE SESSION_TEST_FILES "*Tests.cpp")
  list(APPEND SESSION_SOURCE_FILES ${SESSION_TEST_FILES})
endif()

# define core include dirs
set(CORE_INCLUDE_DIRS
    ${CORE_SOURCE_DIR}/include
    ${SERVER_CORE_SOURCE_DIR}/include
    ${SHARED_CORE_SOURCE_DIR}/include
)

# include addins
if(RSTUDIO_ADDINS_PATH)
   # search for addins (then remove special core directory)
   file(GLOB RSTUDIO_ADDINS ${RSTUDIO_ADDINS_PATH}/*)
   list(REMOVE_ITEM RSTUDIO_ADDINS "core")

   # incorporate all addins found
   foreach(RSTUDIO_ADDIN ${RSTUDIO_ADDINS})
      set(SESSION_ADDIN_PATH  ${RSTUDIO_ADDIN}/session)
      if(EXISTS ${SESSION_ADDIN_PATH})
         # glob the hpp, cpp, and R files
         file(GLOB_RECURSE ADDIN_HEADER_FILES "${SESSION_ADDIN_PATH}/*.h*")
         list(APPEND SESSION_HEADER_FILES ${ADDIN_HEADER_FILES})
         file(GLOB_RECURSE ADDIN_SOURCE_FILES "${SESSION_ADDIN_PATH}/*.c*")
         list(APPEND SESSION_SOURCE_FILES ${ADDIN_SOURCE_FILES})
         file(GLOB_RECURSE ADDIN_R_FILES "${SESSION_ADDIN_PATH}/*.R")
         list(APPEND SESSION_R_FILES ${ADDIN_R_FILES})

         # generate an initialize call
         get_filename_component(ADDIN_NAME ${RSTUDIO_ADDIN} NAME)
         set(SESSION_ADDIN_DECLARATIONS
            "${SESSION_ADDIN_DECLARATIONS}namespace ${ADDIN_NAME} { Error initialize(); }\n" )
         set(SESSION_ADDIN_INITIALIZATIONS
            "${SESSION_ADDIN_INITIALIZATIONS}(${ADDIN_NAME}::initialize) ")
      endif()
   endforeach()

   # add to core include dirs if appropriate
   set(CORE_ADDINS_INCLUDE_DIR ${RSTUDIO_ADDINS_PATH}/core/include)
   if(EXISTS ${CORE_ADDINS_INCLUDE_DIR})
      list(APPEND CORE_INCLUDE_DIRS ${CORE_ADDINS_INCLUDE_DIR})
   endif()

endif()

# config file
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/session-config.h.in
               ${CMAKE_CURRENT_BINARY_DIR}/session-config.h)

# always configure the addins bootstrap file
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/SessionAddins.cpp.in
               ${CMAKE_CURRENT_BINARY_DIR}/SessionAddins.cpp)

# configure R files into the binary directory
foreach(SESSION_R_FILE ${SESSION_R_FILES})
   get_filename_component(R_FILE_NAME ${SESSION_R_FILE} NAME)
   configure_file(${SESSION_R_FILE}
                  "${CMAKE_CURRENT_BINARY_DIR}/modules/R/${R_FILE_NAME}"
                  COPYONLY)
endforeach()

# configure the NOTICE file into the resources directory
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/../../../NOTICE
               ${CMAKE_CURRENT_SOURCE_DIR}/resources COPYONLY)

# configure custom panmirror script into the resources directory
#
# On Linux and Windows builders, found in the tools directory, on Mac and dev
# environments found in the source tree.
set(RSTUDIO_PANMIRROR_SCRIPT ${CMAKE_CURRENT_SOURCE_DIR}/../../gwt/lib/quarto/packages/editor-server/src/resources/md-writer.lua)
if(NOT EXISTS "${RSTUDIO_PANMIRROR_SCRIPT}")
   # Windows tools root layout (e.g. C:/rstudio-tools/src/gwt/lib/quarto)
   set(RSTUDIO_PANMIRROR_SCRIPT ${RSTUDIO_TOOLS_ROOT}/src/gwt/lib/quarto/packages/editor-server/src/resources/md-writer.lua)
endif()
if(NOT EXISTS "${RSTUDIO_PANMIRROR_SCRIPT}")
   # posix tools root layout (e.g. /opt/rstudio-tools/src/gwt/lib/quarto,
   # a sibling of the arch-specific tools root)
   set(RSTUDIO_PANMIRROR_SCRIPT ${RSTUDIO_TOOLS_ROOT}/../src/gwt/lib/quarto/packages/editor-server/src/resources/md-writer.lua)
endif()
# quarto is gitignored, so a secondary git worktree won't have it in its source
# tree -- fall back to the primary checkout's copy (see cmake/git-worktree.cmake)
if(NOT EXISTS "${RSTUDIO_PANMIRROR_SCRIPT}")
   include("${CMAKE_SOURCE_DIR}/cmake/git-worktree.cmake")
   if(RSTUDIO_GIT_MAIN_WORKTREE)
      set(RSTUDIO_PANMIRROR_SCRIPT ${RSTUDIO_GIT_MAIN_WORKTREE}/src/gwt/lib/quarto/packages/editor-server/src/resources/md-writer.lua)
   endif()
endif()
file(MAKE_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/resources/panmirror-scripts)
configure_file(${RSTUDIO_PANMIRROR_SCRIPT}
               ${CMAKE_CURRENT_SOURCE_DIR}/resources/panmirror-scripts/ COPYONLY)

# set include directories
include_directories(
   include
   ${LIBR_INCLUDE_DIRS}
   ${CORE_INCLUDE_DIRS}
   ${SERVER_CORE_INCLUDE_DIRS}
   ${EXT_SOURCE_DIR}
   ${MONITOR_SOURCE_DIR}/include
   ${R_SOURCE_DIR}/include
   ${CMAKE_CURRENT_BINARY_DIR}
   ${TESTS_INCLUDE_DIR}
)

# link directories
link_directories(${R_GRAPHICS_HANDLER_SYSTEM_LIBRARY_DIRS})

if(WIN32)

   # configure rsession.rc
   set(RSESSION_EXE_MANIFEST "rsession.exe.manifest")
   configure_file(
      ${CMAKE_CURRENT_SOURCE_DIR}/rsession.rc.in
      ${CMAKE_CURRENT_BINARY_DIR}/rsession.rc)

   # configure manifest
   configure_file(
      ${CMAKE_CURRENT_SOURCE_DIR}/rsession.exe.manifest
      ${CMAKE_CURRENT_BINARY_DIR}/rsession.exe.manifest COPYONLY)

   # similar for UTF-8 session
   if(RSTUDIO_WIN32_BUILD_UTF8_SESSION)

      # configure rsession-utf8.rc
      set(RSESSION_EXE_MANIFEST "rsession-utf8.exe.manifest")
      configure_file(
         ${CMAKE_CURRENT_SOURCE_DIR}/rsession.rc.in
         ${CMAKE_CURRENT_BINARY_DIR}/rsession-utf8.rc)

      # configure manifest
      configure_file(
         ${CMAKE_CURRENT_SOURCE_DIR}/rsession-utf8.exe.manifest
         ${CMAKE_CURRENT_BINARY_DIR}/rsession-utf8.exe.manifest COPYONLY)

   endif()

   if(NOT RSTUDIO_SESSION_SUBBUILD)
      add_subdirectory(consoleio)
   endif()

endif()

# set link dependencies

if(WIN32)
   set(SESSION_SYSTEM_LIBRARIES ${SESSION_SYSTEM_LIBRARIES} AdvAPI32)
elseif(APPLE)
   find_library(MAC_APPKIT_LIBRARY NAMES AppKit)
   set(SESSION_SYSTEM_LIBRARIES ${SESSION_SYSTEM_LIBRARIES} ${MAC_APPKIT_LIBRARY})
endif()

# Static libraries must be linked before the libraries they depend on, so
# rstudio-core comes after everything that uses it; otherwise it gets linked twice.
set(SESSION_LIBRARIES)
if(RSTUDIO_SERVER)
   list(APPEND SESSION_LIBRARIES rstudio-server-core)
endif()
list(APPEND SESSION_LIBRARIES
   rstudio-monitor
   rstudio-r
   rstudio-session-workers
   rstudio-core
   libgit2::libgit2package
   ${SESSION_SYSTEM_LIBRARIES}
   ${CMAKE_DL_LIBS})

# Add gtest to libraries when unit tests are enabled
if(RSTUDIO_UNIT_TESTS_ENABLED)
   list(APPEND SESSION_LIBRARIES GTest::gtest)
   if(NOT WIN32)
      list(APPEND SESSION_LIBRARIES pthread)
   endif()
endif()

# define executable
if(WIN32)

   # Build the bulk of the session code into a single shared library shared by
   # the thin rsession.exe / rsession-utf8.exe launcher stubs. See SessionMain.hpp.
   add_library(rsession-shared SHARED
       ${SESSION_SOURCE_FILES}
       ${SESSION_HEADER_FILES})

   # ship the runtime DLL as rsession.dll, but keep its import lib and .pdb under
   # the rsession-shared name so they do not collide with the rsession.exe stub's
   # own .lib/.pdb; drop any "lib" prefix
   set_target_properties(rsession-shared PROPERTIES
      OUTPUT_NAME "rsession"
      ARCHIVE_OUTPUT_NAME "rsession-shared"
      PDB_NAME "rsession-shared"
      PREFIX "")

   # mark rsessionMain() for export from the DLL (vs import in the stubs)
   target_compile_definitions(rsession-shared PRIVATE RSESSION_BUILDING_SHARED)

   # libclang folder version for development builds (see SessionOptions.cpp)
   target_compile_definitions(rsession-shared PRIVATE RSTUDIO_LIBCLANG_VERSION="${LIBCLANG_VERSION}")

   target_link_libraries(rsession-shared ${SESSION_LIBRARIES} "${LIBR_LIBRARIES}")

   # thin launcher stub; identical code, manifest embedded via the .rc differs
   add_stripped_executable(
      rsession
      "${CMAKE_CURRENT_BINARY_DIR}/rsession.rc"
      SessionMainStub.cpp)
   target_link_libraries(rsession rsession-shared)

   # UTF-8 alternative
   if(RSTUDIO_WIN32_BUILD_UTF8_SESSION)
      add_stripped_executable(
         rsession-utf8
         "${CMAKE_CURRENT_BINARY_DIR}/rsession-utf8.rc"
         SessionMainStub.cpp)
      target_link_libraries(rsession-utf8 rsession-shared)
   endif()

else()

   add_stripped_executable(
      rsession
      ${SESSION_SOURCE_FILES}
      ${SESSION_HEADER_FILES}
      SessionMainStub.cpp)

endif()

# Remaining link configuration for the single-executable (non-Windows) build;
# the Windows shared-library and launcher-stub targets are fully configured above.
if(NOT WIN32)

   # skip libR RPATH at development time
   if(RSTUDIO_DEVELOPMENT OR RSTUDIO_RUN_IN_PLACE)
      set_target_properties(rsession PROPERTIES SKIP_BUILD_RPATH TRUE)
   endif()

   target_link_libraries(rsession ${SESSION_LIBRARIES})

   if(APPLE)
      target_link_libraries(rsession "-undefined dynamic_lookup")
      target_link_libraries(rsession "-Wl,-exported_symbols_list,${CMAKE_CURRENT_SOURCE_DIR}/rsession.exports")
   else()
      target_link_libraries(rsession "${LIBR_LIBRARIES}")
   endif()

endif()

# configure and install r-ldpaths script
if(UNIX)

   if(APPLE)
     set(LIBRARY_PATH_ENVVAR "DYLD_FALLBACK_LIBRARY_PATH")
   else()
     set(LIBRARY_PATH_ENVVAR "LD_LIBRARY_PATH")
   endif()

   configure_file(${CMAKE_CURRENT_SOURCE_DIR}/r-ldpath.in
                  ${CMAKE_CURRENT_BINARY_DIR}/r-ldpath
                  @ONLY)
   install(PROGRAMS ${CMAKE_CURRENT_BINARY_DIR}/r-ldpath
           DESTINATION ${RSTUDIO_INSTALL_BIN})
endif()

# install binary
install(TARGETS rsession DESTINATION "${RSTUDIO_INSTALL_BIN}")
if(WIN32)
   # the shared library holding the session code (loaded by the launcher stubs)
   install(TARGETS rsession-shared RUNTIME DESTINATION "${RSTUDIO_INSTALL_BIN}")
endif()
if(RSTUDIO_WIN32_BUILD_UTF8_SESSION)
    install(TARGETS rsession-utf8 DESTINATION "${RSTUDIO_INSTALL_BIN}")
endif()

# install binary .pdb on Windows
if(WIN32 AND CMAKE_BUILD_TYPE STREQUAL Debug)
   install(
      FILES "$<TARGET_PDB_FILE:rsession>"
      DESTINATION "${RSTUDIO_INSTALL_BIN}")
   # the shared library carries essentially all of the session debug info
   install(
      FILES "$<TARGET_PDB_FILE:rsession-shared>"
      DESTINATION "${RSTUDIO_INSTALL_BIN}")
   if(RSTUDIO_WIN32_BUILD_UTF8_SESSION)
      install(
         FILES "$<TARGET_PDB_FILE:rsession-utf8>"
         DESTINATION "${RSTUDIO_INSTALL_BIN}")
   endif()
endif()

# rpostback must exist as an arm64 slice for the universal diagnostics/rpostback
# packaging step, so build it in the macOS alternate (arm64) build too. The session
# resources and R scripts below stay gated to the primary build; postback's own
# install rules are harmless in the alternate build, which only runs the build
# (never the install) target. Windows session-only builds (x86, ARM64) skip it.
if(NOT RSTUDIO_SESSION_SUBBUILD)
   add_subdirectory(postback)
endif()

# include resources, R scripts and binaries if this isn't a session-only build (32-bit or ARM64)
if(NOT RSTUDIO_SESSION_SUBBUILD AND NOT RSESSION_ALTERNATE_BUILD)

   # HTML resources
   file(GLOB HTML_RESOURCE_FILES "resources/*.html")
   install(FILES ${HTML_RESOURCE_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # CSS resources
   file(GLOB CSS_RESOURCE_FILES "resources/*.css")
   install(FILES ${CSS_RESOURCE_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # templates
   install(DIRECTORY "resources/templates"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources
           PATTERN ".gitignore"
           EXCLUDE)
   # pandoc
   install(DIRECTORY "resources/pandoc"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # JS resources
   file(GLOB JS_RESOURCE_FILES "resources/*.js")
   install(FILES ${JS_RESOURCE_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # Lua resources
   file(GLOB LUA_RESOURCE_FILES "resources/*.lua")
   install(FILES ${LUA_RESOURCE_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # CSL resources
   file(GLOB CSL_RESOURCE_FILES "resources/*.csl")
   install(FILES ${CSL_RESOURCE_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # presentation
   install(DIRECTORY "resources/presentation"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # notice
   install(FILES "resources/NOTICE"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # panmirror scripts
   install(DIRECTORY "resources/panmirror-scripts"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)
   # Julia console support
   install(DIRECTORY "resources/julia"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # citation
   configure_file("resources/CITATION.in"
                  "${CMAKE_CURRENT_BINARY_DIR}/CITATION")
   install(FILES "${CMAKE_CURRENT_BINARY_DIR}/CITATION"
           DESTINATION "${RSTUDIO_INSTALL_SUPPORTING}/resources")

   # themes
   file(GLOB THEME_RESOURCE_FILES "resources/themes/*.rstheme" "resources/themes/*.R")
   install(FILES ${THEME_RESOURCE_FILES}
      DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources/themes)
   file(GLOB THEME_CSS_FILES "resources/themes/css/*.css")
   install(FILES ${THEME_CSS_FILES}
      DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources/themes/css)

   # R scripts
   file(GLOB R_MODULE_SRC_FILES "${CMAKE_CURRENT_BINARY_DIR}/modules/R/*.R")
   install(FILES ${R_MODULE_SRC_FILES}
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/R/modules)

   # icons for database connections
   install(DIRECTORY "resources/connections"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # JSON schema files
   install(DIRECTORY "resources/schema"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # dependency data
   install(DIRECTORY "resources/dependencies"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install hunspell dictionaries
   install(DIRECTORY "${RSTUDIO_DEPENDENCIES_DICTIONARIES_DIR}"
           DESTINATION "${RSTUDIO_INSTALL_SUPPORTING}/resources")

   # install mathjax for local html preview
   install(DIRECTORY "${RSTUDIO_DEPENDENCIES_MATHJAX_DIR}"
           DESTINATION "${RSTUDIO_INSTALL_SUPPORTING}/resources")

   # install mathjax 4 for inline latex / math previews
   install(DIRECTORY "${RSTUDIO_DEPENDENCIES_MATHJAX4_DIR}"
           DESTINATION "${RSTUDIO_INSTALL_SUPPORTING}/resources")

   # install node -- on Apple arm64-only builds, install-npm-dependencies
   # only creates "-arm64-installed"; universal builds also have the
   # un-suffixed "-installed" from the x86_64 primary install. Prefer the
   # un-suffixed folder when present so universal-build behavior is
   # unchanged.
   set(_RSTUDIO_INSTALLED_NODE_SRC
       "${RSTUDIO_DEPENDENCIES_DIR}/common/node/${RSTUDIO_INSTALLED_NODE_VERSION}-installed")
   if(APPLE AND CMAKE_HOST_SYSTEM_PROCESSOR STREQUAL "arm64"
              AND NOT EXISTS "${_RSTUDIO_INSTALLED_NODE_SRC}")
      set(_RSTUDIO_INSTALLED_NODE_SRC
          "${RSTUDIO_DEPENDENCIES_DIR}/common/node/${RSTUDIO_INSTALLED_NODE_VERSION}-arm64-installed")
   endif()
   install(
      DIRECTORY "${_RSTUDIO_INSTALLED_NODE_SRC}/"
      DESTINATION "${RSTUDIO_INSTALL_BIN}/node"
      USE_SOURCE_PERMISSIONS)
   unset(_RSTUDIO_INSTALLED_NODE_SRC)

   # install quarto (or pandoc if quarto disabled)
   if(QUARTO_ENABLED)
      # install some quarto folders into Resources, as needed
      if(APPLE)
         install(DIRECTORY "${RSTUDIO_DEPENDENCIES_QUARTO_DIR}" 
               DESTINATION "${RSTUDIO_INSTALL_RESOURCES}/app"
               USE_SOURCE_PERMISSIONS
               PATTERN ".gitignore"
               EXCLUDE)
      else()
         install(DIRECTORY "${RSTUDIO_DEPENDENCIES_QUARTO_DIR}"
               DESTINATION "${RSTUDIO_INSTALL_BIN}"
               USE_SOURCE_PERMISSIONS
               PATTERN ".gitignore"
               EXCLUDE)
      endif()
   else()
      install(DIRECTORY "${RSTUDIO_DEPENDENCIES_PANDOC_DIR}/"
              DESTINATION "${RSTUDIO_INSTALL_BIN}/pandoc"
              USE_SOURCE_PERMISSIONS)
   endif()

   # Only the desktop installs R with rig (server installations are managed
   # by administrators). Keep rig's distribution layout: Windows needs the
   # adjacent shim and elevation helper, and Linux needs share/rig/cacert.pem.
   if(RSTUDIO_ELECTRON)
      install(DIRECTORY "${RSTUDIO_DEPENDENCIES_RIG_DIR}/"
              DESTINATION "${RSTUDIO_INSTALL_BIN}/rig"
              USE_SOURCE_PERMISSIONS
              PATTERN ".installed" EXCLUDE
              PATTERN "._*" EXCLUDE)
   endif()

   # install Copilot Language Server
   #
   # the copilot-language-server-js distribution bundles native binaries for
   # every platform and architecture it supports: per-platform bin/ and
   # compiled/ folders, plus one Copilot SDK package per platform/arch under
   # node_modules/@microsoft/copilot-sdk-<platform>-<arch> (the SDK loads only
   # the one matching process.platform/process.arch). the binaries that can
   # never run on the target platform account for the bulk of the
   # distribution's size, so exclude them. a pattern that stops matching after
   # a Copilot update fails silently (those files are installed again, a
   # larger package but never a broken one), so each pattern is checked
   # against the package below, and the update skill re-checks the layout.
   if(RSTUDIO_ENABLE_COPILOT)

      if(APPLE)
         set(COPILOT_EXCLUDED_PLATFORMS "linux|win32")
      elseif(WIN32)
         set(COPILOT_EXCLUDED_PLATFORMS "darwin|linux")
      else()
         set(COPILOT_EXCLUDED_PLATFORMS "darwin|win32")
      endif()

      set(COPILOT_EXCLUDE_REGEXES
         "copilot-language-server-js/(bin|compiled)/(${COPILOT_EXCLUDED_PLATFORMS})$"
         "@microsoft/copilot-sdk-(${COPILOT_EXCLUDED_PLATFORMS})-[^/]+$")

      # the crypt32*.node modules at the package root are Windows-only
      if(NOT WIN32)
         list(APPEND COPILOT_EXCLUDE_REGEXES
            "copilot-language-server-js/crypt32[^/]*\\.node$")
      endif()

      # non-macOS packages are architecture-specific, so also exclude binaries
      # built for the other architecture. macOS keeps both: universal packages
      # ship an x64 and an arm64 node, and an arm64-only package can bundle
      # the x64 node (see the node install above), so the target architecture
      # doesn't tell us which binaries Copilot will load
      if(NOT APPLE)
         string(TOLOWER "${CMAKE_SYSTEM_PROCESSOR}" COPILOT_TARGET_PROCESSOR)
         if(COPILOT_TARGET_PROCESSOR MATCHES "^(x86_64|amd64)$")
            set(COPILOT_EXCLUDED_ARCH "arm64")
         elseif(COPILOT_TARGET_PROCESSOR MATCHES "^(aarch64|arm64)$")
            set(COPILOT_EXCLUDED_ARCH "x64")
         endif()
         if(DEFINED COPILOT_EXCLUDED_ARCH)
            list(APPEND COPILOT_EXCLUDE_REGEXES
               "copilot-language-server-js/(bin|compiled)/[^/]+/${COPILOT_EXCLUDED_ARCH}$"
               "@microsoft/copilot-sdk-[^/]+-${COPILOT_EXCLUDED_ARCH}$")
         endif()
      endif()

      # check each pattern against the package (see above), matching against
      # full source paths as install(DIRECTORY) does
      file(GLOB_RECURSE COPILOT_FILES LIST_DIRECTORIES true "${RSTUDIO_DEPENDENCIES_COPILOT_DIR}/*")
      set(COPILOT_EXCLUDES)
      foreach(COPILOT_REGEX IN LISTS COPILOT_EXCLUDE_REGEXES)
         set(COPILOT_MATCHES "${COPILOT_FILES}")
         list(FILTER COPILOT_MATCHES INCLUDE REGEX "${COPILOT_REGEX}")
         if(NOT COPILOT_MATCHES)
            message(WARNING "Copilot install exclude '${COPILOT_REGEX}' matches nothing in '${RSTUDIO_DEPENDENCIES_COPILOT_DIR}', so the package layout has likely changed. Update the excludes here to match it.")
         endif()
         list(APPEND COPILOT_EXCLUDES REGEX "${COPILOT_REGEX}" EXCLUDE)
      endforeach()

      if(APPLE)
         install(DIRECTORY "${RSTUDIO_DEPENDENCIES_COPILOT_DIR}"
               DESTINATION "${RSTUDIO_INSTALL_RESOURCES}/app"
               USE_SOURCE_PERMISSIONS
               ${COPILOT_EXCLUDES})
      else()
         install(DIRECTORY "${RSTUDIO_DEPENDENCIES_COPILOT_DIR}"
               DESTINATION "${RSTUDIO_INSTALL_BIN}"
               USE_SOURCE_PERMISSIONS
               ${COPILOT_EXCLUDES})
      endif()
   endif()

   # install embedded packages
   foreach(PKG ${RSTUDIO_EMBEDDED_PACKAGES})
      file(GLOB PKG_FILES "${RSTUDIO_DEPENDENCIES_DIR}/common/${PKG}*.tar.gz")
      install(
         FILES "${PKG_FILES}"
         DESTINATION "${RSTUDIO_INSTALL_SUPPORTING}/R/packages")
   endforeach()

   # install PDF.js
   install(DIRECTORY "resources/pdfjs"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install DataTables
   install(DIRECTORY "resources/grid"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # help resources
   install(DIRECTORY "resources/help_resources"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install pagedtable
   install(DIRECTORY "resources/pagedtable"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install profiler
   install(DIRECTORY "resources/profiler"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install tutorials
   install(DIRECTORY "resources/tutorial_resources"
           DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # install terminal resources
   install(
      DIRECTORY "resources/terminal"
      DESTINATION ${RSTUDIO_INSTALL_SUPPORTING}/resources)

   # collect the 32-bit session binaries produced by the multiarch sub-build, which
   # package/win32/make-install-win32.bat installs into <build>/src/cpp/session/x86.
   # CPack re-runs install rules after that sub-build, so the directory is populated
   # by packaging time; MAKE_DIRECTORY keeps non-multiarch builds (where nothing
   # writes it) from failing on a missing install(DIRECTORY) source.
   if(WIN32)
      file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/x86")
      install(DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/x86"
              USE_SOURCE_PERMISSIONS
              DESTINATION "${RSTUDIO_INSTALL_BIN}")
   endif()

   # the ARM64 session, from the SessionWinARM64 session-only build; no empty
   # folder fallback, so a missing ARM64 build stops the package build
   if(WIN32 AND RSTUDIO_PACKAGE_ARM64_SESSION)
      install(DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/arm64"
              USE_SOURCE_PERMISSIONS
              DESTINATION "${RSTUDIO_INSTALL_BIN}")
   endif()

   # install libclang
   if(WIN32 AND (RSTUDIO_WINDOWS_ARM64 OR RSTUDIO_PACKAGE_ARM64_SESSION))
      file(GLOB LIBCLANG_ARM64_FILES "${LIBCLANG_ARM64_DIR}/*")
      install(PROGRAMS ${LIBCLANG_ARM64_FILES}
              DESTINATION  ${RSTUDIO_INSTALL_BIN}/rsclang/arm64)
   endif()
   if(WIN32 AND NOT RSTUDIO_WINDOWS_ARM64)
      file(GLOB LIBCLANG_32_FILES "${LIBCLANG_DIR}/x86/*")
      install(PROGRAMS ${LIBCLANG_32_FILES}
              DESTINATION  ${RSTUDIO_INSTALL_BIN}/rsclang/x86)
      file(GLOB LIBCLANG_64_FILES "${LIBCLANG_DIR}/x86_64/*")
      install(PROGRAMS ${LIBCLANG_64_FILES}
              DESTINATION  ${RSTUDIO_INSTALL_BIN}/rsclang/x86_64)
   endif()

   # install gnudiff, gnugrep, mysys_ssh, and sumatra-pdf on windows
   if(WIN32)

      install(DIRECTORY "${RSTUDIO_WINDOWS_DEPENDENCIES_DIR}/gnudiff"
              USE_SOURCE_PERMISSIONS
              DESTINATION  ${RSTUDIO_INSTALL_BIN})
      install(DIRECTORY "${RSTUDIO_WINDOWS_DEPENDENCIES_DIR}/gnugrep/3.0"
              USE_SOURCE_PERMISSIONS
              DESTINATION  "${RSTUDIO_INSTALL_BIN}/gnugrep")

      install(PROGRAMS "${RSTUDIO_WINDOWS_DEPENDENCIES_DIR}/sumatra/3.1.2/SumatraPDF.exe"
              DESTINATION  "${RSTUDIO_INSTALL_BIN}/sumatra")
      install(FILES resources/sumatrapdfrestrict.ini
              DESTINATION  "${RSTUDIO_INSTALL_BIN}/sumatra")

      install(PROGRAMS "${RSTUDIO_WINDOWS_DEPENDENCIES_DIR}/winutils/1.0/winutils.exe"
              DESTINATION ${RSTUDIO_INSTALL_BIN}/winutils)

      install(PROGRAMS "${RSTUDIO_WINDOWS_DEPENDENCIES_DIR}/winutils/1.0/x64/winutils.exe"
              DESTINATION ${RSTUDIO_INSTALL_BIN}/winutils/x64)

   endif()

endif()

# add overlay if it exists
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/CMakeOverlay.txt")
   include(CMakeOverlay.txt)
endif()
