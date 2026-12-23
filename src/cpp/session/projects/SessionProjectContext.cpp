/*
 * SessionProjectContext.cpp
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

#include <session/projects/SessionProjects.hpp>

#include <algorithm>
#include <cstring>
#include <sys/stat.h>

#include <boost/format.hpp>
#include <boost/make_shared.hpp>
#include <boost/algorithm/string/predicate.hpp>
#include <boost/algorithm/string/trim.hpp>

#include <core/FileSerializer.hpp>
#include <core/r_util/RPackageInfo.hpp>
#include <core/r_util/RProjectFile.hpp>
#include <core/r_util/RSessionContext.hpp>

#include <core/system/FileMonitor.hpp>
#include <core/system/System.hpp>

#include <r/RExec.hpp>
#include <r/RRoutines.hpp>

#include <session/SessionAiToolState.hpp>
#include <session/SessionModuleContext.hpp>
#include <session/SessionScopes.hpp>

#include <session/projects/ProjectsSettings.hpp>
#include <session/projects/SessionProjectSharing.hpp>

#include <session/prefs/UserPrefs.hpp>
#include <session/prefs/UserState.hpp>

#include "SessionProjectFirstRun.hpp"
#include "../modules/SessionLibGit2.hpp"
#include "../modules/SessionCodeSearch.hpp"

#define kStorageFolder "projects"

using namespace rstudio::core;
using namespace boost::placeholders;

namespace rstudio {
namespace session {
namespace projects {

namespace {

void onProjectFilesChanged(
      ProjectContext& context,
      const std::vector<core::system::FileChangeEvent>& events)
{
   std::string descPath = context.packageDirectory()
         .completeChildPath("DESCRIPTION").getLexicallyNormalPath();
   for (auto& event : events)
   {
      auto& info = event.fileInfo();
      if (FilePath(info.absolutePath()).getLexicallyNormalPath() == descPath)
      {
         context.updatePackageInfo();
         break;
      }
   }
}

Error validateScratchPath(const FilePath& scratchPath)
{
   Error error = scratchPath.ensureDirectory();
   if (error)
      return error;
   
   bool writable = false;
   error = scratchPath.isWriteable(writable);
   if (error)
   {
      return error;
   }
   else if (!writable)
   {
      Error error = systemError(boost::system::errc::permission_denied, ERROR_LOCATION);
      error.addProperty("path", scratchPath.getAbsolutePath());
      return error;
   }
   
   return Success();
   
}

std::string getCustomUserDataDir()
{
   std::string userDataDir;

   // check whether the user has configured a folder to host their project scratch path
   // (and that the admin hasn't disallowed this)
   if (session::options().sessionAllowProjectUserDataDirOverride())
   {
      userDataDir = prefs::userPrefs().projectUserDataDirectory();
   }

   // check whether the administrator has configured a default project scratch path
   if (userDataDir.empty())
   {
      userDataDir = session::options().sessionProjectUserDataDir();
   }

   return userDataDir;

}

FilePath computeUserDir(const FilePath& projectFile,
                        const r_util::RProjectConfig& projectConfig)
{
   Error error;
   
   // compute default .Rproj.user path -- note that some routines use the
   // existence of this folder when attempting to find an RStudio project, so we
   // create it eagerly even if we might not ultimately use it
   FilePath defaultUserDir = projectFile.getParent().completePath(".Rproj.user");
   error = defaultUserDir.ensureDirectory();
   if (error)
      LOG_ERROR(error);

   // first, check whether the user has configured a project-specific
   // scratch path for themselves
   if (session::options().sessionAllowProjectUserDataDirOverride())
   {
      // check for an external scratch path location -- if that exists,
      // and it appears to be a usable scratch path, use it
      FilePath scratchPathFile = defaultUserDir
            .completePath(prefs::userState().contextId())
            .completePath("scratch-path");

      std::string scratchPathContents;
      error = core::readStringFromFile(scratchPathFile, &scratchPathContents);
      if (error && !isFileNotFoundError(error))
         LOG_ERROR(error);

      if (!scratchPathContents.empty())
      {
         FilePath scratchPath = module_context::resolveAliasedPath(scratchPathContents);
         error = validateScratchPath(scratchPath);
         if (error)
         {
            LOG_ERROR(error);
            return defaultUserDir;
         }

         return scratchPath;
      }
   }

   
   // if such a scratch path has been configured, use it if possible
   std::string userDataDir = getCustomUserDataDir();
   if (!userDataDir.empty())
   {
      FilePath userDataPath = module_context::resolveAliasedPath(userDataDir);
      FilePath projectScratchPath = userDataPath.completePath(projectConfig.projectId);
      error = validateScratchPath(projectScratchPath);
      if (error)
      {
         LOG_ERROR(error);
         return defaultUserDir;
      }
      
      return projectScratchPath;
   }
   
   return defaultUserDir;
}

}  // anonymous namespace

Error computeScratchPaths(const FilePath& projectFile,
                          const r_util::RProjectConfig& projectConfig,
                          FilePath* pScratchPath,
                          FilePath* pSharedScratchPath)
{
   // compute project user dir
   FilePath projectUserDir = computeUserDir(projectFile, projectConfig);
   
   // make sure it exists
   Error error = projectUserDir.ensureDirectory();
   if (error)
      return error;

   // mark hidden if we are on win32
#ifdef _WIN32
   error = core::system::makeFileHidden(projectUserDir);
   if (error)
      LOG_ERROR(error);
#endif
   
   // now add context id to form scratch path
   if (pScratchPath)
   {
      FilePath scratchPath = projectUserDir.completePath(prefs::userState().contextId());
      Error error = scratchPath.ensureDirectory();
      if (error)
         return error;

      // return the path
      *pScratchPath = scratchPath;
   }

   // add "shared" to form shared path (shared among all sessions that have
   // this project open)
   if (pSharedScratchPath)
   {
      FilePath sharedScratchPath = projectUserDir.completePath("shared");
      Error error = sharedScratchPath.ensureDirectory();
      if (error)
         return error;

      // return the path
      *pSharedScratchPath = sharedScratchPath;
   }

   return Success();
}

Error computeScratchPaths(const FilePath& projectFile,
                          FilePath* pScratchPath,
                          FilePath* pSharedScratchPath)
{
   bool providedDefaults;
   r_util::RProjectConfig projectConfig;
   std::string errMsg;
   Error error = r_util::readProjectFile(
            projectFile,
            ProjectContext::defaultConfig(),
            ProjectContext::buildDefaults(),
            &projectConfig,
            &providedDefaults,
            &errMsg);
   if (error)
      return error;
   
   return computeScratchPaths(projectFile, projectConfig, pScratchPath, pSharedScratchPath);
}


bool ProjectContext::reduceRemoteFilesystemOperations() const
{
   // resolve at most once per session and cache the result. this is called per
   // poll from checkForExternalEdit (which fires on window focus and file-change
   // events), and scratchPath_ (.Rproj.user) lives by default on the same remote
   // mount this feature exists to stay off, so re-reading the local prefs file
   // and re-probing the mount on every call would defeat the purpose. the
   // per-project override only changes via a dialog apply that forces a session
   // restart, so the resolved value is stable for the session.
   if (reduceRemoteFilesystemOpsResolved_)
      return reduceRemoteFilesystemOps_;

   // an explicit per-project setting takes precedence over the global
   // preference. this is a user-specific project-local preference, stored
   // under .Rproj.user (so it is not shared via version control). we read the
   // local preferences file directly rather than through the project
   // preference layer, because this is consulted very early during project
   // startup -- before that layer has been initialized
   // (see session::projects::initialize).
   boost::optional<bool> localOverride;
   if (!scratchPath_.isEmpty())
   {
      FilePath localPrefsFile = scratchPath_.completePath(kUserPrefsFile);
      if (localPrefsFile.exists())
      {
         std::string contents;
         Error error = readStringFromFile(localPrefsFile, &contents);
         if (error)
            LOG_ERROR(error);
         else
            localOverride = parseReduceRemoteFilesystemOperationsOverride(contents);
      }
   }

   bool globalPref = prefs::userPrefs().reduceRemoteFilesystemOperations();

   // only probe the filesystem when the decision actually depends on it: an
   // explicit override or a disabled global preference both decide the outcome
   // without it, and statfs() on a hung remote mount can block.
   bool remoteDetected = false;
   if (!localOverride && globalPref)
      remoteDetected = core::system::isRemotePath(directory_);

   reduceRemoteFilesystemOps_ =
         resolveReduceRemoteFilesystemOperations(localOverride, globalPref, remoteDetected);
   reduceRemoteFilesystemOpsResolved_ = true;

   return reduceRemoteFilesystemOps_;
}

FilePath ProjectContext::oldScratchPath() const
{
   // start from the standard .Rproj.user dir
   FilePath projectUserDir = directory().completePath(".Rproj.user");
   if (!projectUserDir.exists())
      return FilePath();

   // add username if we can get one
   std::string username = core::system::username();
   if (!username.empty())
      projectUserDir = projectUserDir.completePath(username);

   // if this path doesn't exist then bail
   if (!projectUserDir.exists())
      return FilePath();

   return FilePath();
}

FilePath ProjectContext::websitePath() const
{
   if (hasProject() && !buildTargetPath().isEmpty() && r_util::isWebsiteDirectory(buildTargetPath()))
      return buildTargetPath();
   else
      return FilePath();
}

FilePath ProjectContext::fileUnderWebsitePath(const core::FilePath& file) const
{
   // first check same folder; this will catch building simple R Markdown websites
   // even without an RStudio project in play
   if (r_util::isWebsiteDirectory(file.getParent()))
      return file.getParent();

   // otherwise see if this file is under a website project
   if (!websitePath().isEmpty() && file.isWithin(websitePath()))
      return websitePath();

   return FilePath();
}

// NOTE: this function is called very early in the process lifetime (from
// session::projects::startup) so can only have limited dependencies.
// specifically, it can rely on userPrefs() being available, but can
// definitely NOT rely on calling into R. For initialization related tasks
// that need to run after R is available use the implementation of the
// initialize method (below)
Error ProjectContext::startup(const FilePath& projectFile,
                              std::string* pUserErrMsg)
{
   // test for project file existence
   if (!projectFile.exists())
   {
      *pUserErrMsg = "the project file does not exist";
      isNewProject_ = true;
      return pathNotFoundError(projectFile.getAbsolutePath(), ERROR_LOCATION);
   }

   // test for writeability of parent
   if (!file_utils::isDirectoryWriteable(projectFile.getParent()))
   {
      *pUserErrMsg = "the project directory is not writeable";
      return systemError(boost::system::errc::permission_denied,
                         ERROR_LOCATION);
   }

   // check to see whether or not this project has been opened before
   FilePath projectUserPath = projectFile.getParent().completePath(".Rproj.user");
   if (projectUserPath.exists())
   {
      FilePath contextPath = projectUserPath.completePath(prefs::userState().contextId());
      isNewProject_ = !contextPath.exists();
   }
   else
   {
      isNewProject_ = true;
   }

   // read project file config
   bool providedDefaults;
   r_util::RProjectConfig projectConfig;
   Error error = r_util::readProjectFile(
            projectFile,
            defaultConfig(),
            buildDefaults(),
            &projectConfig,
            &providedDefaults,
            pUserErrMsg);
   if (error)
      return error;

   
   // calculate project scratch path
   FilePath scratchPath;
   FilePath sharedScratchPath;
   error = computeScratchPaths(projectFile, projectConfig, &scratchPath, &sharedScratchPath);
   if (error)
   {
      *pUserErrMsg = "unable to initialize project - " + error.getSummary();
      return error;
   }

   // update package install args with new defaults (one time only)
   ProjectsSettings projSettings(options().userScratchPath());
   const char * kUpdatePackageInstallDefault = "update-pkg-install-default";
   if (projSettings.readSetting(kUpdatePackageInstallDefault).empty())
   {
      projSettings.writeSetting(kUpdatePackageInstallDefault, "1");
      if (r_util::updateSetPackageInstallArgsDefault(&projectConfig))
         providedDefaults = true;
   }

   // if we provided defaults then re-write the project file
   // with the defaults
   if (providedDefaults)
   {
      error = r_util::writeProjectFile(projectFile, buildDefaults(), projectConfig);
      if (error)
         LOG_ERROR(error);
   }

   // initialize members
   //
   // NOTE: the project directory is deliberately not canonicalized here.
   // Canonicalizing rewrote user-visible paths (getwd(), here::here()) for
   // projects opened via a symlinked path on macOS, and resolved mapped
   // network drives to their UNC targets on Windows (#17865). The macOS
   // file monitor maps FSEvents' canonical event paths back to the
   // registered path form itself (#17909), so file change events compare
   // equal to directory() without any canonicalization on our side.
   file_ = projectFile;
   directory_ = file_.getParent();
   scratchPath_ = scratchPath;
   sharedScratchPath_ = sharedScratchPath;
   config_ = projectConfig;

   // look for directories that contain python environments
   std::vector<FilePath> children;
   error = directory_.getChildren(children);
   if (error)
      LOG_ERROR(error);
   algorithm::copy_if(children.begin(), children.end(),
                      std::back_inserter(pythonEnvs_), [](const FilePath& child) {
      return child.isDirectory() &&
            (child.completeChildPath("pyvenv.cfg").exists() ||
             child.completeChildPath("conda-meta").exists());
   });


   // assume true so that the initial files pane listing doesn't register
   // a duplicate monitor. if it turns out to be false then this can be
   // repaired by a single refresh of the files pane.
   // the recursive file monitor is suppressed when reducing remote filesystem
   // operations, since monitoring a slow network drive is expensive.
   hasFileMonitor_ = config_.enableCodeIndexing && !reduceRemoteFilesystemOperations();

   // return success
   return Success();

}

void ProjectContext::augmentRbuildignore()
{
   // These ignores describe files at the project root. A package in a
   // separate PackagePath does not contain them.
   if (isPackageProject() && packageDirectory().isEquivalentTo(directory()))
   {
      // constants
      const char * const kIgnoreRproj = R"(^.*\.Rproj$)";
      const char * const kIgnoreRprojUser = R"(^\.Rproj\.user$)";
      const char * const kIgnoreRCheck = R"(\.Rcheck$)";
      const char * const kIgnorePkgTarGz = R"(.*\.tar\.gz$)";
      const char * const kIgnorePkgTgz = R"(.*\.tgz$)";
      const std::string newLine = "\n";

      // only add AI tool-state ignores when those directories actually
      // exist in the project. Decoupled from the assistant preference:
      // the directories belong to tools (Posit Assistant, Claude Code,
      // etc.) that may write them whether or not RStudio's own AI
      // integration is enabled.
      std::vector<std::string> aiDirs = aiAssistantStateDirs();
      aiDirs.push_back(".claude");

      std::vector<std::string> aiPatterns;
      for (const std::string& dir : aiDirs)
      {
         if (directory().completeChildPath(dir).exists())
            aiPatterns.push_back(aiAssistantStateDirRegex(dir));
      }

      std::string ignoreLines = kIgnoreRproj + newLine +
                                kIgnoreRprojUser + newLine;

      for (const std::string& pattern : aiPatterns)
         ignoreLines += pattern + newLine;

      if (session::options().packageOutputInPackageFolder())
      {
         // if package build is writing output into the package directory,
         // exclude those files, too
         std::string packageName = r_util::packageNameFromDirectory(directory());
         if (!packageName.empty())
         {
            packageName.insert(0, "^");
            ignoreLines.append(packageName + kIgnoreRCheck + newLine);
            ignoreLines.append(packageName + kIgnorePkgTarGz + newLine);
            ignoreLines.append(packageName + kIgnorePkgTgz + newLine);
         }
      }

      // create the file if it doesn't exists
      FilePath rbuildIgnorePath = directory().completeChildPath(".Rbuildignore");
      if (!rbuildIgnorePath.exists())
      {
         Error error = writeStringToFile(rbuildIgnorePath,
                                         ignoreLines,
                                         string_utils::LineEndingNative);
         if (error)
            LOG_ERROR(error);
      }
      else
      {
         // if .Rbuildignore exists, add *.Rproj and .Rproj.user unless
         // they are already there

         std::string strIgnore;
         Error error = core::readStringFromFile(
                                             rbuildIgnorePath,
                                             &strIgnore,
                                             string_utils::LineEndingPosix);
         if (error)
         {
            LOG_ERROR(error);
            return;
         }

         // NOTE: we don't search for the full kIgnoreRproj to account
         // for previous less precisely specified .Rproj entries
         bool hasRProj = strIgnore.find(R"(\.Rproj$)") != std::string::npos;
         bool hasRProjUser = strIgnore.find(kIgnoreRprojUser) != std::string::npos;
         bool hasAllPackageExclusions = true;

         // AI tool-state patterns that are wanted (directory present) but not
         // yet listed in the existing .Rbuildignore. The presence test is a
         // plain substring search for the canonical anchored pattern we write
         // (e.g. "^\.posit/assistant$"); this stays correct because no AI
         // pattern is a substring of another (the "$" anchor keeps the shared
         // ".posit" prefix from colliding "^\.positai$" with the assistant
         // pattern). Revisit if a future entry breaks that invariant.
         std::vector<std::string> missingAiPatterns;
         for (const std::string& pattern : aiPatterns)
         {
            if (strIgnore.find(pattern) == std::string::npos)
               missingAiPatterns.push_back(pattern);
         }

         bool addExtraNewline = strIgnore.size() > 0
                                && strIgnore[strIgnore.size() - 1] != '\n';

         if (addExtraNewline)
            strIgnore += newLine;
         if (!hasRProj)
            strIgnore += kIgnoreRproj + newLine;
         if (!hasRProjUser)
            strIgnore += kIgnoreRprojUser + newLine;
         for (const std::string& pattern : missingAiPatterns)
            strIgnore += pattern + newLine;

         if (session::options().packageOutputInPackageFolder())
         {
            // if package build is writing output into the package directory,
            // make sure we have those exclusions
            std::string packageName = r_util::packageNameFromDirectory(directory());
            if (!packageName.empty())
            {
               packageName.insert(0, "^");

               if (strIgnore.find(packageName + kIgnoreRCheck) == std::string::npos)
               {
                  hasAllPackageExclusions = false;
                  strIgnore += packageName + kIgnoreRCheck + newLine;
               }
               if (strIgnore.find(packageName + kIgnorePkgTarGz) == std::string::npos)
               {
                  hasAllPackageExclusions = false;
                  strIgnore += packageName + kIgnorePkgTarGz + newLine;
               }
               if (strIgnore.find(packageName + kIgnorePkgTgz) == std::string::npos)
               {
                  hasAllPackageExclusions = false;
                  strIgnore += packageName + kIgnorePkgTgz + newLine;
               }
            }
         }

         if (hasRProj && hasRProjUser && missingAiPatterns.empty() && hasAllPackageExclusions)
            return;

         error = core::writeStringToFile(rbuildIgnorePath,
                                         strIgnore,
                                         string_utils::LineEndingNative);
         if (error)
            LOG_ERROR(error);
      }
   }
}

SEXP rs_getProjectDirectory()
{
   SEXP absolutePathSEXP = R_NilValue;
   if (projectContext().hasProject())
   {
      r::sexp::Protect protect;
      absolutePathSEXP = r::sexp::create(
         projectContext().directory().getAbsolutePath(), &protect);
   }
   return absolutePathSEXP;
}

SEXP rs_hasFileMonitor()
{
   r::sexp::Protect protect;
   return r::sexp::create(projectContext().hasFileMonitor(), &protect);
}

SEXP rs_computeScratchPaths(SEXP projectFileSEXP)
{
   Error error;
   FilePath projectFile =
         module_context::resolveAliasedPath(r::sexp::asString(projectFileSEXP));
   
   FilePath scratchPath;
   FilePath sharedScratchPath;
   error = computeScratchPaths(projectFile, &scratchPath, &sharedScratchPath);
   if (error)
   {
      LOG_ERROR(error);
      return R_NilValue;
   }

   r::sexp::Protect protect;
   r::sexp::ListBuilder builder(&protect);
   builder.add("scratch_path", scratchPath.getAbsolutePath());
   builder.add("shared_scratch_path", sharedScratchPath.getAbsolutePath());
   return r::sexp::create(builder, &protect);
}

Error ProjectContext::initialize()
{
   using namespace module_context;

   RS_REGISTER_CALL_METHOD(rs_getProjectDirectory);
   RS_REGISTER_CALL_METHOD(rs_hasFileMonitor);
   RS_REGISTER_CALL_METHOD(rs_computeScratchPaths);

   std::string projectId(kProjectNone);

   if (hasProject())
   {
      // update activeSession
      activeSession().setProject(createAliasedPath(directory()));

      // update scratch paths
      Error error = computeScratchPaths(file_, &scratchPath_, &sharedScratchPath_);
      if (error)
          LOG_ERROR(error);

      // read build options for the side effect of updating buildOptions_
      RProjectBuildOptions buildOptions;
      error = readBuildOptions(&buildOptions);
      if (error)
         LOG_ERROR(error);

      // compute the build target path
      updateBuildTargetPath();

      // update package info
      updatePackageInfo();

      // compute the default encoding
      updateDefaultEncoding();

      // augment .Rbuildignore if this is a package
      augmentRbuildignore();

      // subscribe to deferred init (for initializing our file monitor); skip
      // when reducing remote filesystem operations, as the recursive monitor
      // would repeatedly traverse a slow network drive
      if (config().enableCodeIndexing && !reduceRemoteFilesystemOperations())
      {
         module_context::events().onDeferredInit.connect(
                      boost::bind(&ProjectContext::onDeferredInit, this, _1));
      }

      // compute project ID
      projectId = projectToProjectId(module_context::userScratchPath(), FilePath(),
                                     directory().getAbsolutePath()).id();

      // add default open docs if we have them
      addDefaultOpenDocs();
   }
   else
   {
      // update activeSession
      activeSession().setProject(kProjectNone);
   }

   // compute storage path from project ID
   storagePath_ = module_context::userScratchPath().completePath(kStorageFolder).completePath(projectId);

   return Success();
}

namespace {

std::vector<std::string> fileMonitorIgnoredComponents(const ProjectContext& context)
{
   // first, built-in ignores
   std::vector<std::string> ignores = {

      // don't monitor things in .Rproj.user
      "/.Rproj.user/",

      // don't monitor things in .quarto
      "/.quarto/",

      // ignore things within a .git folder
      // ... but allow e.g. .github
      "/.git/",

      // ignore nested git worktree checkouts (the common in-repo convention).
      // These are parallel checkouts of the project used for concurrent work;
      // builds running inside them churn heavily, and rescanning them makes
      // dropped-event recovery rescans (#18507) far more expensive.
      "/.worktrees/",

      // ignore contents of AI tool state directories. The trailing slash is
      // important: it excludes children but lets the directory entry itself
      // ("/proj/.posit/assistant") pass through so the allowlist in
      // fileMonitorFilter can react to its creation. Note we exclude only
      // ".posit/assistant", not all of ".posit" -- the latter is shared with
      // other Posit tools (e.g. the Publisher extension's ".posit/publisher",
      // whose files are committed) and must stay monitored. ".positai" is the
      // legacy Posit Assistant directory, retained so existing projects keep
      // working.
      "/.posit/assistant/",
      "/.positai/",
      "/.claude/",

      // ignore some directories within the revdep folder
      "/revdep/checks/",
      "/revdep/library/",

      // ignore files within an renv or packrat library
      "/renv/library/",
      "/renv/python/",
      "/renv/staging/",
      "/packrat/lib/",
      "/packrat/src/",
      
      // node packages
      "/node_modules/",
      
      // python virtual environments
      "/virtualenv/",
      "/venv/",

      // python bytecode cache
      "/__pycache__/",
      
      // mostly for internal use
      "/RStudio.app/",

      // ignore things marked .noindex
      ".noindex/",

   };
   
#ifndef RSTUDIO_PACKAGE_BUILD
   // hard-code some extra ignores for RStudio
   if (context.hasProject())
   {
      FilePath projFilePath = context.file();
      if (projFilePath.getFilename() == "rstudio.Rproj")
      {
         ignores.push_back("/src/build-cpp-");
         ignores.push_back("/dependencies/common/node/");
         ignores.push_back("/package/osx/build/");
         ignores.push_back("/package/osx/install/");
      }
   }
#endif

   // now add user-defined ignores
   json::Array userIgnores = prefs::userPrefs().fileMonitorIgnoredComponents();
   for (auto&& userIgnore : userIgnores)
      if (userIgnore.isString())
         ignores.push_back(userIgnore.getString());

   // don't monitor python envs
   if (context.hasProject())
   {
      const std::vector<FilePath>& envs = context.pythonEnvs();
      std::transform(envs.begin(), envs.end(), std::back_inserter(ignores), [&context](const FilePath& envPath) {
         return "/" + envPath.getRelativePath(context.directory());
      });
   }

   // return vector of ignored components
   return ignores;

}

bool isIgnoredMonitorPath(const std::string& path, const FileMonitorFilterContext& context)
{
   // Match only the part of the path beneath the monitored root. The root's
   // own path can contain an ignored component -- a project checked out in
   // .claude/worktrees, or living under a venv or node_modules directory --
   // and matching it there would ignore every file in the project.
   const std::string& root = context.rootPath;
   bool isBeneathRoot =
         path.size() > root.size() &&
         path[root.size()] == '/' &&
         boost::algorithm::starts_with(path, root);
   auto relativePath = boost::make_iterator_range(
         path.begin() + (isBeneathRoot ? root.size() : 0),
         path.end());

   for (const std::string& component : context.ignoredComponents)
      if (boost::algorithm::icontains(relativePath, component))
         return true;
   return false;
}

bool isRSourcePath(const FilePath& path)
{
   std::string extension = path.getExtensionLowerCase();
   return extension == ".r" || extension == ".s";
}

void eraseDirectoriesWithin(std::set<FilePath>* directories, const FilePath& path)
{
   auto it = directories->lower_bound(path);
   while (it != directories->end() && it->isWithin(path))
      it = directories->erase(it);
}

} // end anonymous namespace

FileMonitorFilterContext ProjectContext::createFileMonitorFilterContext() const
{
   FileMonitorFilterContext context;
   context.rootPath = directory().getAbsolutePath();
   context.ignoreObjectFiles = prefs::userPrefs().hideObjectFiles();
   context.ignoredComponents = fileMonitorIgnoredComponents(*this);

   // Each caller keeps its own Git handle: libgit2 caches ignore rules and
   // reloads changed files, but a handle cannot be shared between the monitor
   // thread and session-thread package diagnostics.
   if (prefs::userPrefs().fileMonitorUseGitignore())
      context.pGit = boost::make_shared<modules::libgit2::Git>(directory());

   return context;
}

void ProjectContext::resetFileMonitorCoverage()
{
   packageFilterContext_.reset();
   std::lock_guard<std::mutex> lock(unmonitoredSourcesMutex_);
   unmonitoredSources_.clear();
}

void ProjectContext::noteUnmonitoredSource(const FileInfo& info) const
{
   FilePath path(info.absolutePath());
   UnmonitoredSource type;
   if (info.isDirectory())
      type = UnmonitoredSource::Directory;
   else if (isRSourcePath(path))
      type = UnmonitoredSource::File;
   else if (info.isSymlink())
      type = UnmonitoredSource::Link;
   else
      return;

   std::lock_guard<std::mutex> lock(unmonitoredSourcesMutex_);
   unmonitoredSources_[path] = type;
}

bool ProjectContext::fileMonitorFilterWithCoverage(
      const FileInfo& info,
      const FileMonitorFilterContext& context) const
{
   // The registered root is scanned even when its spelling is a symlink
   // or hidden directory; the filter applies to entries beneath it.
   if (FilePath(info.absolutePath()) == directory())
      return true;
   bool accepted = fileMonitorFilter(info, context);
   if (!accepted || info.isSymlink())
      noteUnmonitoredSource(info);
   return accepted;
}

void ProjectContext::onDeferredInit(bool newSession)
{
   // update DESCRIPTION file index
   updatePackageInfo();
   updatePackageDirectoryInProject();

   // kickoff file monitoring for this directory
   using boost::bind;
   core::system::file_monitor::Callbacks cb;
   cb.onRegistered = bind(&ProjectContext::fileMonitorRegistered,
                          this, _1, _2);
   cb.onRegistrationError = bind(&ProjectContext::fileMonitorTermination,
                                 this, _1);
   cb.onMonitoringError = bind(&ProjectContext::fileMonitorTermination,
                               this, _1);
   cb.onFilesChanged = bind(&ProjectContext::fileMonitorFilesChanged,
                            this, _1);
   cb.onUnregistered = bind(&ProjectContext::fileMonitorTermination,
                            this, Success());

   // Use separate Git handles for monitor and session-thread filtering.
   resetFileMonitorCoverage();
   FileMonitorFilterContext context = createFileMonitorFilterContext();

   // High-churn directories that fileMonitorFilter always excludes. Passing
   // them to the file monitor as well lets backends with source-level
   // exclusion support (macOS) suppress their events before they are
   // delivered, rather than after -- sustained churn in these directories
   // can otherwise overflow the event queue and force repeated full-project
   // rescans (#18507). This list is now at the FSEvents limit of 8 paths;
   // adding another entry requires dropping or consolidating one of these
   // (MacFileMonitor silently ignores paths beyond the limit).
   std::vector<FilePath> excludedPaths = {
      directory().completeChildPath(".git"),
      directory().completeChildPath(".Rproj.user"),
      directory().completeChildPath(".quarto"),
      directory().completeChildPath(".worktrees"),
      directory().completeChildPath("node_modules"),
      directory().completeChildPath("renv/library"),
      directory().completeChildPath("renv/staging"),
      directory().completeChildPath("packrat/lib")
   };

   core::system::file_monitor::registerMonitor(
         directory(),
         true,
         boost::bind(&ProjectContext::fileMonitorFilterWithCoverage, this, _1, context),
         cb,
         excludedPaths);
}

void ProjectContext::fileMonitorRegistered(
                              core::system::file_monitor::Handle handle,
                              const tree<core::FileInfo>& files)
{
   // Record directories actually observed by the monitor. Relaxing an ignore
   // rule cannot establish coverage for a subtree absent from this snapshot.
   hasFileMonitor_ = true;
   fileMonitorInitialized_ = true;
   monitoredDirectories_.clear();
   failedMonitorDirectories_.clear();
   sourceIndexExcludedDirectories_.clear();
   monitoredDirectories_.insert(directory());
   for (const FileInfo& info : files)
   {
      FilePath path(info.absolutePath());
      if (info.isSymlink() && path != directory())
         noteUnmonitoredSource(info);
      if (info.scanFailed())
         failedMonitorDirectories_.insert(path);
      else if (info.isDirectory() && !info.isSymlink())
         monitoredDirectories_.insert(path);
   }

   // Changes between the initial metadata read and monitor registration may
   // appear only in the initial snapshot, without a separate file event.
   updatePackageInfo();
   updatePackageDirectoryInProject();

   // re-augment .Rbuildignore to pick up any AI tool-state directories
   // (.posit/assistant, legacy .positai) that were created between project
   // init and file monitor start (small but real window). augmentRbuildignore
   // is idempotent.
   augmentRbuildignore();

   // notify subscribers
   onMonitoringEnabled_(files);
}

void ProjectContext::fileMonitorFilesChanged(
                   const std::vector<core::system::FileChangeEvent>& events)
{
   // notify client (gwt)
   module_context::enqueFileChangedEvents(directory(), events);

   // Update coverage before notifying package metadata and diagnostics.
   if (!packageFilterContext_)
      packageFilterContext_ = boost::make_shared<FileMonitorFilterContext>(
            createFileMonitorFilterContext());
   for (const auto& event : events)
   {
      const FileInfo& info = event.fileInfo();
      FilePath path(info.absolutePath());
      if (event.type() != core::system::FileChangeEvent::FileRemoved)
      {
         // Native file events do not always populate symlink metadata.
         bool linked = path != directory() && (info.isSymlink() ||
               ((info.isDirectory() || isRSourcePath(path)) && path.isSymlink()));
         if (linked || (path != directory() && !fileMonitorFilter(info, *packageFilterContext_)))
            noteUnmonitoredSource(FileInfo(info.absolutePath(), info.isDirectory(), linked));
         else if (!info.scanFailed())
         {
            // Only a delivered, accepted observation can restore coverage.
            // Removing an ignore rule alone does not populate the index.
            std::lock_guard<std::mutex> lock(unmonitoredSourcesMutex_);
            unmonitoredSources_.erase(path);
         }
      }
      // Keep excluded paths across removals: an older queued removal must not
      // erase a newer exclusion recorded on the monitor thread. Coverage
      // checks below ignore entries that are no longer present on disk.
      if (event.type() == core::system::FileChangeEvent::FileRemoved)
      {
         eraseDirectoriesWithin(&failedMonitorDirectories_, path);
         eraseDirectoriesWithin(&sourceIndexExcludedDirectories_, path);
      }
      else if (info.scanFailed())
      {
         failedMonitorDirectories_.insert(path);
      }
      else
      {
         failedMonitorDirectories_.erase(path);
      }

      if ((event.type() == core::system::FileChangeEvent::FileRemoved ||
           !info.isDirectory() || (info.isSymlink() && path != directory())) &&
          (info.isDirectory() || monitoredDirectories_.count(path) != 0))
      {
         eraseDirectoriesWithin(&monitoredDirectories_, path);
      }
      else if (info.scanFailed())
      {
         // The failed-directory set blocks package coverage until recovery.
         // Keep observed descendants: a partial scan can retain healthy R
         // directories that will not emit another event when the error clears.
         monitoredDirectories_.erase(path);
      }
      else if (event.type() != core::system::FileChangeEvent::FileRemoved &&
               info.isDirectory() && (!info.isSymlink() || path == directory()))
      {
         monitoredDirectories_.insert(path);
      }
   }

   // own handler
   onProjectFilesChanged(*this, events);
   updatePackageDirectoryInProject();

   // if an AI tool-state directory (or, for the nested ".posit/assistant", its
   // parent ".posit") was added, augment .Rbuildignore now -- we don't add
   // these entries until the directory exists. Reacting to ".posit" as well
   // covers the case where ".posit" and ".posit/assistant" are created
   // together: augmentRbuildignore re-checks existence and is idempotent.
   std::vector<std::string> triggerPaths = aiAssistantMonitorPaths();
   triggerPaths.push_back(".claude");
   for (const auto& event : events)
   {
      if (event.type() != core::system::FileChangeEvent::FileAdded)
         continue;
      FilePath path(event.fileInfo().absolutePath());
      std::string rel = path.getRelativePath(directory());
      if (std::find(triggerPaths.begin(), triggerPaths.end(), rel) != triggerPaths.end())
      {
         augmentRbuildignore();
         break;
      }
   }

   // notify subscribers
   onFilesChanged_(events);
}

void ProjectContext::fileMonitorTermination(const Error& error)
{
   // always log error
   if (error)
      LOG_ERROR(error);

   // if we have a file monitor then unwind it
   if (hasFileMonitor_)
   {
      // do this only once
      hasFileMonitor_ = false;
      monitoredDirectories_.clear();
      failedMonitorDirectories_.clear();
      sourceIndexExcludedDirectories_.clear();
      resetFileMonitorCoverage();
      updatePackageDirectoryInProject();

      // notify end-user if this was an error condition
      if (error)
      {
         // base error message
         std::string dir = module_context::createAliasedPath(directory());
         boost::format fmt(
          "\nWarning message:\n"
          "File monitoring failed for project at \"%1%\"\n"
          "Error %2% (%3%)");
         std::string msg = boost::str(fmt % dir % error.getCode() % error.getMessage());

         // enumeration of affected features
         if (!monitorSubscribers_.empty())
            msg.append("\nFeatures disabled:");
         for(std::size_t i=0; i<monitorSubscribers_.size(); ++i)
         {
            if (i > 0)
               msg.append(",");
            msg.append(" ");
            msg.append(monitorSubscribers_[i]);
         }

         // write final newline
         msg.append("\n");

         // write to console
         module_context::consoleWriteError(msg);
      }

      // notify subscribers
      onMonitoringDisabled_();
   }
}

bool ProjectContext::fileMonitorFilter(
      const FileInfo& fileInfo,
      const FileMonitorFilterContext& context) const
{
   // note that we check for the component occurring anywhere in the
   // path as the Windows file monitor watches all files within the
   // monitored directory recursively (irrespective of the filter)
   // and so we need the filter to apply to files which are 'ignored'
   // and yet still monitored in ignored sub-directories
   const std::string& absPath = fileInfo.absolutePath();
   if (isIgnoredMonitorPath(absPath, context))
      return false;

   // Allow AI tool-state directories through the filter so we can react to
   // their creation and update ignore files accordingly. This must run before
   // the gitignore directory check below -- a global or parent gitignore that
   // already covers them would otherwise drop the FileAdded event and prevent
   // mid-session augmentation. fileListingFilter would also drop them as
   // hidden.
   //
   // The allowed paths include each state directory plus, for the nested
   // ".posit/assistant", its parent ".posit" -- the parent must pass the
   // filter so its (and the nested dir's) creation event is not dropped,
   // letting us observe ".posit/assistant" being created. ".claude" is Claude
   // Code's directory.
   //
   // Use a cheap basename check before constructing FilePath so we don't pay
   // the allocation cost for the ~all files that don't match.
   std::size_t slashPos = absPath.find_last_of('/');
   const char* filename = (slashPos == std::string::npos)
         ? absPath.c_str()
         : absPath.c_str() + slashPos + 1;
   if (std::strcmp(filename, ".posit") == 0 ||
       std::strcmp(filename, "assistant") == 0 ||
       std::strcmp(filename, kPositAssistantStateDirLegacy) == 0 ||
       std::strcmp(filename, ".claude") == 0)
   {
      std::string rel = FilePath(absPath).getRelativePath(directory());
      std::vector<std::string> allowed = aiAssistantMonitorPaths();
      allowed.push_back(".claude");
      if (std::find(allowed.begin(), allowed.end(), rel) != allowed.end())
         return true;
   }

   // Check gitignore rules for directories only. The primary goal is to
   // exclude build directories (build/, node_modules/, _site/, etc.) from
   // the file monitor and code search index. Individual gitignored files
   // (e.g. .R files generated from .R.in) are still indexed so they
   // remain discoverable via Go to File/Function.
   if (fileInfo.isDirectory() && context.pGit && context.pGit->isOpen())
   {
      // Pass the absolute path directly; libgit2's git_ignore_path_is_ignored
      // accepts absolute paths and internally computes the workdir-relative
      // path. This correctly handles projects nested inside a larger git repo.
      if (context.pGit->isIgnored(absPath))
         return false;
   }

   return module_context::fileListingFilter(fileInfo, context.ignoreObjectFiles);
}

bool ProjectContext::isMonitoringDirectory(const FilePath& dir) const
{
   return hasProject() && hasFileMonitor() && dir.isWithin(directory());
}

void ProjectContext::subscribeToFileMonitor(const std::string& featureName,
                                            const FileMonitorCallbacks& cb)
{
   if (!featureName.empty())
      monitorSubscribers_.push_back(featureName);

   if (cb.onMonitoringEnabled)
      onMonitoringEnabled_.connect(cb.onMonitoringEnabled);
   if (cb.onFilesChanged)
      onFilesChanged_.connect(cb.onFilesChanged);
   if (cb.onMonitoringDisabled)
      onMonitoringDisabled_.connect(cb.onMonitoringDisabled);
}

std::string ProjectContext::defaultEncoding() const
{
   return defaultEncoding_;
}

void ProjectContext::updateDefaultEncoding()
{
   defaultEncoding_.clear();
   Error error = r::exec::RFunction(
                     ".rs.validateAndNormalizeEncoding",
                     config().encoding).call(&defaultEncoding_);
   if (error)
      LOG_ERROR(error);

   // if the default encoding is empty then change to UTF-8 and
   // and enque a warning
   if (defaultEncoding_.empty())
   {
      // fallback
      defaultEncoding_ = "UTF-8";

      // enque a warning
      json::Object msgJson;
      msgJson["severe"] = false;
      msgJson["message"] = unavailableEncodingWarning(config().encoding);
      ClientEvent event(client_events::kShowWarningBar, msgJson);
      module_context::enqueClientEvent(event);
   }
}

std::string unavailableEncodingWarning(const std::string& encoding)
{
   // The warning bar renders HTML, and the encoding comes from the project file.
   boost::format fmt(
     "Project text encoding '%1%' not available (using UTF-8). "
     "You can specify an alternate text encoding via Project Options.");
   return boost::str(fmt % string_utils::htmlEscape(encoding));
}

void ProjectContext::updateBuildTargetPath()
{
   if (config().buildType == r_util::kBuildTypeNone)
   {
      buildTargetPath_ = FilePath();
   }
   else
   {
      // determine the relative build target
      std::string buildTarget;
      if (config().buildType == r_util::kBuildTypePackage)
         buildTarget = config().packagePath;
      else if (config().buildType == r_util::kBuildTypeMakefile)
         buildTarget = config().makefilePath;
      else if (config().buildType == r_util::kBuildTypeWebsite)
         buildTarget = config().websitePath;
      else if (config().buildType == r_util::kBuildTypeCustom)
         buildTarget = config().customScriptPath;

      // determine the path
      if (boost::algorithm::starts_with(buildTarget, "~/") ||
               FilePath::isRootPath(buildTarget))
      {
         buildTargetPath_ = module_context::resolveAliasedPath(buildTarget);
      }
      else
      {
         buildTargetPath_ = directory().completeChildPath(buildTarget);
      }
   }
}

FilePath ProjectContext::packageDirectory() const
{
   if (!hasProject())
      return FilePath();

   if (config().buildType == r_util::kBuildTypePackage)
      return buildTargetPath();

   return directory();
}

void ProjectContext::noteSourceIndexExcludedDirectory(const FilePath& directory)
{
   // Indexing runs after the monitor batch that announced the directory, so
   // an exclusion affecting the package arrives after the last scope update.
   bool inserted = sourceIndexExcludedDirectories_.insert(directory).second;
   if (inserted && !indexedPackageDirectory_.isEmpty() &&
       (indexedPackageDirectory_.isWithin(directory) ||
        directory.isWithin(indexedPackageDirectory_.completeChildPath("R"))))
   {
      updatePackageDirectoryInProject();
   }
}

void ProjectContext::updatePackageDirectoryInProject()
{
   FilePath packageDir = resolvePackageDirectoryInProject();
   if (packageDir == indexedPackageDirectory_)
      return;

   // Entering scope switches DESCRIPTION from on-demand reads to monitor
   // events, so the cached metadata must be current at the transition.
   indexedPackageDirectory_ = packageDir;
   updatePackageInfo();
}

FilePath ProjectContext::resolvePackageDirectoryInProject() const
{
   FilePath packageDir = packageDirectory();
   if (!hasFileMonitor() || packageDir.isEmpty() || !packageDir.isWithin(directory()))
      return FilePath();

   // The monitor and source index preserve the project directory's spelling,
   // including any dot components. Normalize only the package-relative suffix
   // so PackagePath: . and ./pkg match those registered index keys.
   std::string relativePath = packageDir.getRelativePath(directory());
   FilePath indexedDir = directory();
   if (!relativePath.empty() && relativePath != ".")
   {
      indexedDir = directory().completeChildPath(relativePath);
      if (indexedDir.getFilename() == ".")
         indexedDir = indexedDir.getParent();
   }

   // Lexical normalization can change the target when a symlink precedes
   // ".." (for example, link/../pkg). Only use the normalized index path when
   // it still refers to the actual package directory.
   if (packageDir != indexedDir && !packageDir.isEquivalentTo(indexedDir))
      return FilePath();

   if (fileMonitorInitialized_ && monitoredDirectories_.count(indexedDir) == 0)
      return FilePath();

   // Only the package's source directories feed package diagnostics. An
   // unreadable or excluded data/ or inst/ subtree must not disable them,
   // which would bring back the search-path fallback for the whole package.
   FilePath rDirectory = indexedDir.completeChildPath("R");
   FilePath testDirectory = indexedDir.completeChildPath("tests");
   auto inSourceDirectory = [&](const FilePath& path)
   {
      return path.isWithin(rDirectory) || path.isWithin(testDirectory);
   };
   for (const FilePath& failedDir : failedMonitorDirectories_)
      if (indexedDir.isWithin(failedDir) || inSourceDirectory(failedDir))
         return FilePath();
   for (const FilePath& excludedDir : sourceIndexExcludedDirectories_)
      if (indexedDir.isWithin(excludedDir) || excludedDir.isWithin(rDirectory))
         return FilePath();

   if (!packageFilterContext_)
      packageFilterContext_ = boost::make_shared<FileMonitorFilterContext>(
            createFileMonitorFilterContext());

   // A directory entry alone does not establish coverage for its files.
   // Copy relevant observations while holding the lock; resolving ambiguous
   // links stays on the session thread. Entries for paths that no longer
   // exist are dropped here: the filter records them again if they reappear.
   std::vector<std::pair<FilePath, UnmonitoredSource>> uncovered;
   {
      std::lock_guard<std::mutex> lock(unmonitoredSourcesMutex_);
      for (auto it = unmonitoredSources_.begin(); it != unmonitoredSources_.end(); )
      {
         const FilePath& path = it->first;
         if (!path.exists() && !path.isSymlink())
         {
            it = unmonitoredSources_.erase(it);
            continue;
         }

         if ((it->second == UnmonitoredSource::File && inSourceDirectory(path)) ||
             (it->second != UnmonitoredSource::File &&
              (indexedDir.isWithin(path) || inSourceDirectory(path))))
         {
            uncovered.push_back(*it);
         }
         ++it;
      }
   }
   for (const auto& entry : uncovered)
   {
      const FilePath& path = entry.first;
      if (entry.second == UnmonitoredSource::File)
         return FilePath();

      // A linked CSV or other fixture is not a source directory. Retain
      // the observation so a later target-type change is checked again.
      if (path.isDirectory())
         return FilePath();
   }

   // The scanner does not recurse into symlinked or excluded directories.
   // Check every ancestor, since filtering one removes its whole subtree.
   for (FilePath dir = indexedDir; dir != directory(); dir = dir.getParent())
   {
      if (modules::code_search::isIgnoredDirectory(dir, true))
      {
         sourceIndexExcludedDirectories_.insert(dir);
         return FilePath();
      }
      if (dir.isSymlink() ||
          !fileMonitorFilter(FileInfo(dir.getAbsolutePath(), true), *packageFilterContext_))
      {
         return FilePath();
      }
   }

   // Root-level exclusions can filter package contents without filtering the
   // registered root itself. Both metadata files and R sources need coverage.
   for (const std::string name : {"DESCRIPTION", "NAMESPACE", "R"})
   {
      FilePath path = indexedDir.completeChildPath(name);
      FileInfo info(path.getAbsolutePath(), name == "R");
      if (path.isSymlink() || !fileMonitorFilter(info, *packageFilterContext_))
         return FilePath();
      if (name == "R" && modules::code_search::isIgnoredDirectory(path, true))
      {
         sourceIndexExcludedDirectories_.insert(path);
         return FilePath();
      }
      if (name == "R" &&
          (isIgnoredMonitorPath(path.getAbsolutePath() + "/", *packageFilterContext_) ||
           (fileMonitorInitialized_ && path.exists() && monitoredDirectories_.count(path) == 0)))
      {
         return FilePath();
      }
   }
   return indexedDir;
}

const r_util::RPackageInfo& ProjectContext::packageInfo() const
{
   if (!packageInfoInitialized_)
   {
      updatePackageInfo();
   }
   else if (!packageDirectory().isEmpty() &&
            (!hasFileMonitor() || indexedPackageDirectory_.isEmpty()))
   {
      // No file events reach an unmonitored package directory. A stat is
      // cheap enough per call; only re-parse when DESCRIPTION has changed.
      FilePath description = packageDirectory().completeChildPath("DESCRIPTION");
      if (FileInfo(description) != descriptionInfo_)
         updatePackageInfo();
   }

   return packageInfo_;
}

void ProjectContext::updatePackageInfo() const
{
   // Read into a fresh object: optional fields removed from DESCRIPTION,
   // parse failures, and deleted files must not retain old metadata.
   packageInfo_ = r_util::RPackageInfo();
   packageInfoInitialized_ = true;

   descriptionInfo_ = FileInfo();
   FilePath packageDir = packageDirectory();
   if (packageDir.isEmpty())
      return;

   FilePath description = packageDir.completeChildPath("DESCRIPTION");
   descriptionInfo_ = FileInfo(description);
   if (!description.exists())
      return;

   r_util::RPackageInfo info;
   Error error = info.read(packageDir);
   if (error)
      LOG_ERROR(error);
   else
      packageInfo_ = info;
}

void ProjectContext::worktreeNames(std::string* pPrimaryName, std::string* pDirectoryName) const
{
   pPrimaryName->clear();
   pDirectoryName->clear();

   // the worktree root is the nearest ancestor holding a .git entry
   FilePath worktreeRoot = directory_;
   FilePath gitPath;
   while (!worktreeRoot.isEmpty())
   {
      gitPath = worktreeRoot.completeChildPath(".git");
      if (gitPath.exists())
         break;
      worktreeRoot = worktreeRoot.getParent();
   }

   // a linked worktree's .git is a file: "gitdir: <common dir>/worktrees/<id>",
   // where the common dir is "<primary>/.git" or, for a bare repository, the
   // repository itself (the primary checkout has a directory, and a submodule
   // points at .git/modules)
   if (worktreeRoot.isEmpty() || gitPath.isDirectory())
      return;

   std::string contents;
   Error error = core::readStringFromFile(gitPath, &contents);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   boost::algorithm::trim(contents);
   if (!boost::algorithm::starts_with(contents, "gitdir:"))
      return;

   FilePath gitDir = worktreeRoot.completePath(
         boost::algorithm::trim_copy(contents.substr(std::strlen("gitdir:"))));
   if (gitDir.getParent().getFilename() != "worktrees")
      return;

   // a bare repository has no checkout to take a name from: use its own,
   // without the conventional .git suffix
   FilePath commonDir = gitDir.getParent().getParent();
   if (commonDir.getFilename() != ".git")
   {
      std::string name = commonDir.getFilename();
      if (boost::algorithm::ends_with(name, ".git"))
         name.resize(name.size() - std::strlen(".git"));
      *pPrimaryName = name;
      *pDirectoryName = worktreeRoot.getFilename();
      return;
   }

   // prefer the primary checkout's own project name, then its directory
   // name; a project in a subdirectory of the repository is looked for at
   // the same offset there (as the worktree menu does)
   FilePath primary = commonDir.getParent();
   if (directory_ != worktreeRoot)
      primary = primary.completePath(directory_.getRelativePath(worktreeRoot));

   std::string primaryName = primary.getFilename();
   FilePath primaryProject;
   if (primary.isDirectory())
      primaryProject = r_util::projectFromDirectory(primary);

   if (primaryProject.exists())
   {
      primaryName = primaryProject.getStem();

      r_util::RProjectConfig config;
      std::string userErrMsg;
      error = r_util::readProjectFile(primaryProject, &config, &userErrMsg);
      if (!error && !config.projectName.empty())
         primaryName = config.projectName;
   }

   *pPrimaryName = primaryName;
   *pDirectoryName = worktreeRoot.getFilename();
}

json::Object ProjectContext::uiPrefs() const
{
   using namespace r_util;

   json::Object uiPrefs;
   uiPrefs[kUseSpacesForTab] = config_.useSpacesForTab;
   uiPrefs[kNumSpacesForTab] = config_.numSpacesForTab;
   uiPrefs[kTabCharacterWidth] = config_.tabCharacterWidth;
   
   // only set project value if explicitly set to Yes or No
   if (config_.useNativePipeOperator != DefaultValue)
      uiPrefs[kInsertNativePipeOperator] = config_.useNativePipeOperator == YesValue;
   
   uiPrefs[kAutoAppendNewline] = config_.autoAppendNewline;
   uiPrefs[kStripTrailingWhitespace] = config_.stripTrailingWhitespace;
   uiPrefs[kDefaultEncoding] = defaultEncoding();
   uiPrefs[kDefaultSweaveEngine] = config_.defaultSweaveEngine;
   uiPrefs[kDefaultLatexProgram] = config_.defaultLatexProgram;
   uiPrefs[kRootDocument] = config_.rootDocument;
   uiPrefs[kUseRoxygen] = !config_.packageRoxygenize.empty();
   uiPrefs[kProjectName] = config_.projectName;

   // python prefs -- only activate when non-empty
   if (!config_.pythonType.empty() ||
       !config_.pythonVersion.empty() ||
       !config_.pythonPath.empty())
   {
      uiPrefs[kPythonType] = config_.pythonType;
      uiPrefs[kPythonVersion] = config_.pythonVersion;
      uiPrefs[kPythonPath] = config_.pythonPath;
   }

   // markdown prefs -- all have 'use default' option so write them conditionally
   if (config_.markdownWrap != kMarkdownWrapUseDefault)
   {
      uiPrefs[kVisualMarkdownEditingWrap] = boost::algorithm::to_lower_copy(config_.markdownWrap);
      if (config_.markdownWrap == kMarkdownWrapColumn)
         uiPrefs[kVisualMarkdownEditingWrapAtColumn] = config_.markdownWrapAtColumn;
   }

   if (config_.markdownReferences != kMarkdownReferencesUseDefault)
      uiPrefs[kVisualMarkdownEditingReferencesLocation] = boost::algorithm::to_lower_copy(config_.markdownReferences);

   if (config_.markdownCanonical != DefaultValue)
      uiPrefs[kVisualMarkdownEditingCanonical] = config_.markdownCanonical == YesValue;

   // zotero prefs (only activate when non-empty)
   if (config_.zoteroLibraries.has_value())
      uiPrefs[kZoteroLibraries] = json::toJsonArray(config_.zoteroLibraries.get());

   // spelling prefs (only activate when non-empty)
   if (!config_.spellingDictionary.empty())
      uiPrefs[kSpellingDictionaryLanguage] = config_.spellingDictionary;

   if (config_.copilotEnabled != DefaultValue)
      uiPrefs[kCopilotEnabled] = config_.copilotEnabled == YesValue;

   if (config_.copilotIndexingEnabled != DefaultValue)
      uiPrefs[kCopilotIndexingEnabled] = config_.copilotIndexingEnabled == YesValue;

   // editor theme -- only set the project value when overridden
   if (!config_.editorTheme.empty())
      uiPrefs[kEditorTheme] = config_.editorTheme;

   return uiPrefs;
}

json::Array ProjectContext::openDocs() const
{
   json::Array openDocsJson;
   std::vector<std::string> docs = projects::collectFirstRunDocs(scratchPath());
   for (const std::string& doc : docs)
   {
      FilePath docPath = directory().completeChildPath(doc);
      openDocsJson.push_back(module_context::createAliasedPath(docPath));
   }
   return openDocsJson;
}

r_util::RProjectBuildDefaults ProjectContext::buildDefaults()
{
   r_util::RProjectBuildDefaults buildDefaults;
   buildDefaults.useDevtools = prefs::userPrefs().useDevtools();
   return buildDefaults;
}

r_util::RProjectConfig ProjectContext::defaultConfig()
{
   // setup defaults for project file
   r_util::RProjectConfig defaultConfig;
   defaultConfig.rVersion = r_util::RVersionInfo(kRVersionDefault);
   defaultConfig.useSpacesForTab = prefs::userPrefs().useSpacesForTab();
   defaultConfig.numSpacesForTab = prefs::userPrefs().numSpacesForTab();
   defaultConfig.tabCharacterWidth = prefs::userPrefs().tabCharacterWidth();
   defaultConfig.useNativePipeOperator = r_util::DefaultValue;
   defaultConfig.autoAppendNewline = prefs::userPrefs().autoAppendNewline();
   defaultConfig.stripTrailingWhitespace =
                              prefs::userPrefs().stripTrailingWhitespace();
   if (!prefs::userPrefs().defaultEncoding().empty())
      defaultConfig.encoding = prefs::userPrefs().defaultEncoding();
   else
      defaultConfig.encoding = "UTF-8";
   defaultConfig.defaultSweaveEngine = prefs::userPrefs().defaultSweaveEngine();
   defaultConfig.defaultLatexProgram = prefs::userPrefs().defaultLatexProgram();
   defaultConfig.rootDocument = std::string();
   defaultConfig.buildType = std::string();
   defaultConfig.tutorialPath = std::string();
   defaultConfig.packageUseDevtools = prefs::userPrefs().useDevtools();
   defaultConfig.packageCleanBeforeInstall = prefs::userPrefs().cleanBeforeInstall();

   // generate a project id if needed; currently this is only used for
   // customizing the location of .Rproj.user directories
   std::string userDir = getCustomUserDataDir();
   if (!userDir.empty() && userDir != ".Rproj.user")
      defaultConfig.projectId = core::system::generateUuid();

   return defaultConfig;
}


namespace {

const char * const kVcsOverride = "activeVcsOverride";

} // anonymous namespace

FilePath ProjectContext::vcsOptionsFilePath() const
{
   return scratchPath().completeChildPath("vcs_options");
}

Error ProjectContext::buildOptionsFile(Settings* pOptionsFile) const
{
   return pOptionsFile->initialize(scratchPath().completeChildPath("build_options"));
}

FilePath ProjectContext::assistantOptionsFilePath() const
{
   return scratchPath().completeChildPath("assistant_options");
}

Error ProjectContext::readVcsOptions(RProjectVcsOptions* pOptions) const
{
   core::Settings settings;
   Error error = settings.initialize(vcsOptionsFilePath());
   if (error)
      return error;

   std::string vcsOverride = settings.get(kVcsOverride);

   pOptions->vcsOverride = module_context::normalizeVcsOverride(vcsOverride);

   return Success();
}

Error ProjectContext::writeVcsOptions(const RProjectVcsOptions& options) const
{
   core::Settings settings;
   Error error = settings.initialize(vcsOptionsFilePath());
   if (error)
      return error;

   settings.beginUpdate();
   settings.set(kVcsOverride, options.vcsOverride);
   settings.endUpdate();

   return Success();
}

Error ProjectContext::readBuildOptions(RProjectBuildOptions* pOptions)
{
   core::Settings optionsFile;
   Error error = buildOptionsFile(&optionsFile);
   if (error)
      return error;

   pOptions->makefileArgs = optionsFile.get("makefile_args");
   pOptions->configureBuildDir = optionsFile.get("configure_build_dir");
   pOptions->configureArgs = optionsFile.get("configure_args");
   pOptions->previewWebsite = optionsFile.getBool("preview_website", true);
   pOptions->livePreviewWebsite = optionsFile.getBool("live_preview_website", false);
   pOptions->websiteOutputFormat = optionsFile.get("website_output_format", "all");
   pOptions->autoRoxygenizeForCheck = optionsFile.getBool("auto_roxygenize_for_check", true);
   pOptions->autoRoxygenizeForBuildPackage = optionsFile.getBool("auto_roxygenize_for_build_package", true);
   pOptions->autoRoxygenizeForBuildAndReload = optionsFile.getBool("auto_roxygenize_for_build_and_reload", true);

   // opportunistically sync in-memory representation to what we read from disk
   buildOptions_ = *pOptions;

   return Success();
}

Error ProjectContext::writeBuildOptions(const RProjectBuildOptions& options)
{
   core::Settings optionsFile;
   Error error = buildOptionsFile(&optionsFile);
   if (error)
      return error;

   optionsFile.beginUpdate();
   optionsFile.set("makefile_args", options.makefileArgs);
   optionsFile.set("configure_build_dir", options.configureBuildDir);
   optionsFile.set("configure_args", options.configureArgs);
   optionsFile.set("preview_website", options.previewWebsite);
   optionsFile.set("live_preview_website", options.livePreviewWebsite);
   optionsFile.set("website_output_format", options.websiteOutputFormat);
   optionsFile.set("auto_roxygenize_for_check", options.autoRoxygenizeForCheck);
   optionsFile.set("auto_roxygenize_for_build_package", options.autoRoxygenizeForBuildPackage);
   optionsFile.set("auto_roxygenize_for_build_and_reload", options.autoRoxygenizeForBuildAndReload);
   optionsFile.endUpdate();

   // opportunistically sync in-memory representation to what we wrote to disk
   buildOptions_ = options;

   return Success();
}

Error ProjectContext::readAssistantOptions(RProjectAssistantOptions* pOptions) const
{
   FilePath newOptionsPath = assistantOptionsFilePath();
   FilePath oldOptionsPath = scratchPath().completeChildPath("copilot_options");

   // Migrate from old copilot_options file if new file doesn't exist but old one does
   if (!newOptionsPath.exists() && oldOptionsPath.exists())
   {
      Error error = oldOptionsPath.copy(newOptionsPath);
      if (error)
         LOG_ERROR(error);
   }

   core::Settings settings;
   Error error = settings.initialize(newOptionsPath);
   if (error)
      return error;

   using r_util::YesNoAskValue;
   pOptions->assistant = settings.get("assistant", "default");
   pOptions->chatProvider = settings.get("chat_provider", "default");
   pOptions->copilotEnabled = static_cast<YesNoAskValue>(settings.getInt("copilot_enabled"));
   pOptions->copilotIndexingEnabled = static_cast<YesNoAskValue>(settings.getInt("copilot_indexing_enabled"));

   return Success();
}

Error ProjectContext::writeAssistantOptions(const RProjectAssistantOptions& options) const
{
   core::Settings settings;
   Error error = settings.initialize(assistantOptionsFilePath());
   if (error)
      return error;

   settings.beginUpdate();
   settings.set("assistant", options.assistant);
   settings.set("chat_provider", options.chatProvider);
   settings.set("copilot_enabled", options.copilotEnabled);
   settings.set("copilot_indexing_enabled", options.copilotIndexingEnabled);
   settings.endUpdate();

   return Success();
}

void ProjectContext::setWebsiteOutputFormat(
                           const std::string& websiteOutputFormat)
{
   core::Settings optionsFile;
   Error error = buildOptionsFile(&optionsFile);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   optionsFile.set("website_output_format", websiteOutputFormat);

   buildOptions_.websiteOutputFormat = websiteOutputFormat;

}

bool ProjectContext::isPackageProject()
{
   if (!hasProject())
      return false;

   const r_util::RPackageInfo& info = packageInfo();
   return !info.empty() && info.type() == kPackageType;
}

bool ProjectContext::supportsSharing()
{
   // never supports sharing if disabled explicitly
   if (!core::system::getenv(kRStudioDisableProjectSharing).empty())
      return false;

   // otherwise, check to see whether shared storage is configured
   return !options().getOverlayOption(kSessionSharedStoragePath).empty();
}

// attempts to determine whether we can browse above the project folder
bool ProjectContext::parentBrowseable()
{
#ifdef _WIN32
   // we don't need to know this on Windows, and we'd need to compute it very
   // differently
   return true;
#else
   bool browse = true;
   Error error = directory().getParent().isReadable(browse);
   if (error)
   {
      // if we can't figure it out, presume it to be browseable (this preserves
      // existing behavior)
      LOG_ERROR(error);
      return true;
   }
   return browse;
#endif
}

void ProjectContext::addDefaultOpenDocs()
{
   std::string defaultOpenDocs = config().defaultOpenDocs;
   if (!defaultOpenDocs.empty() && isNewProject())
   {
      std::vector<std::string> docs;
      boost::algorithm::split(docs, defaultOpenDocs, boost::is_any_of(":"));

      for (std::string& doc : docs)
      {
         boost::algorithm::trim(doc);

         FilePath docPath = directory().completePath(doc);
         if (docPath.exists())
         {
            addFirstRunDoc(scratchPath(), doc);
         }
      }
   }
}

} // namespace projects
} // namespace session
} // namespace rstudio
