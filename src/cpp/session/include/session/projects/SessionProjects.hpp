/*
 * SessionProjects.hpp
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

#ifndef SESSION_PROJECTS_PROJECTS_HPP
#define SESSION_PROJECTS_PROJECTS_HPP

#include <vector>
#include <map>
#include <mutex>
#include <set>

#include <boost/utility.hpp>
#include <boost/shared_ptr.hpp>
#include <boost/optional.hpp>

#include <core/BoostSignals.hpp>
#include <core/FileInfo.hpp>
#include <shared_core/FilePath.hpp>
#include <core/Settings.hpp>

#include <core/system/FileMonitor.hpp>
#include <core/system/FileChangeEvent.hpp>

#include <shared_core/json/Json.hpp>

#include <core/collection/Tree.hpp>

#include <core/r_util/RProjectFile.hpp>
#include <core/r_util/RSourceIndex.hpp>
#include <core/r_util/RPackageInfo.hpp>
#include <core/r_util/RSessionContext.hpp>

namespace rstudio {
namespace session {
namespace modules {
namespace libgit2 {
class Git;
} // namespace libgit2
} // namespace modules
} // namespace session
} // namespace rstudio

namespace rstudio {
namespace session {
namespace projects {


// file monitoring callbacks (all callbacks are optional)
struct FileMonitorCallbacks
{
   boost::function<void(const tree<core::FileInfo>&)> onMonitoringEnabled;
   boost::function<void(
         const std::vector<core::system::FileChangeEvent>&)> onFilesChanged;
   boost::function<void()> onMonitoringDisabled;
};

// file monitor ignore context
struct FileMonitorFilterContext
{
   // absolute path of the monitored directory; ignoredComponents are matched
   // against the part of a path beneath it
   std::string rootPath;
   std::vector<std::string> ignoredComponents;
   bool ignoreObjectFiles;
   boost::shared_ptr<modules::libgit2::Git> pGit;
};

// vcs options
struct RProjectVcsOptions
{
   std::string vcsOverride;
};

// build options
struct RProjectBuildOptions
{
   RProjectBuildOptions() :
      previewWebsite(true),
      livePreviewWebsite(false),
      websiteOutputFormat(),
      autoRoxygenizeForCheck(true),
      autoRoxygenizeForBuildPackage(true),
      autoRoxygenizeForBuildAndReload(true)
   {
   }

   std::string makefileArgs;

   // where configure and make run for a project whose makefile is generated
   // by a configure script: relative to the directory holding the configure
   // script, or an aliased path. empty for that directory itself
   std::string configureBuildDir;
   std::string configureArgs;

   bool previewWebsite;
   bool livePreviewWebsite;
   std::string websiteOutputFormat;
   bool autoRoxygenizeForCheck;
   bool autoRoxygenizeForBuildPackage;
   bool autoRoxygenizeForBuildAndReload;
};

// assistant options
struct RProjectAssistantOptions
{
   std::string assistant;      // "default", "none", "posit", "copilot"
   std::string chatProvider;   // "default", "none", "posit"
   core::r_util::YesNoAskValue copilotEnabled;  // deprecated, use assistant
   core::r_util::YesNoAskValue copilotIndexingEnabled;
};

class ProjectContext : boost::noncopyable
{
public:
   ProjectContext()
      : packageInfoInitialized_(false),
        isNewProject_(false),
        hasFileMonitor_(false),
        fileMonitorInitialized_(false),
        reduceRemoteFilesystemOpsResolved_(false),
        reduceRemoteFilesystemOps_(false)
   {
   }
   
   virtual ~ProjectContext() {}

   core::Error startup(const core::FilePath& projectFile,
                       std::string* pUserErrMsg);

   core::Error initialize();

   // these functions can be called even when there is no project
   bool hasProject() const { return !file_.isEmpty(); }
   
   // Path to the .RProj file representing the project
   const core::FilePath& file() const { return file_; }

   // Optional user-supplied project name
   const std::string& projectName() const { return config_.projectName; }

   // For a project in a linked git worktree, the primary checkout's project
   // name and the worktree's directory name, which together label the
   // checkout ("<primary> [<directory>]"). Both empty for the primary
   // checkout and for projects outside git.
   void worktreeNames(std::string* pPrimaryName, std::string* pDirectoryName) const;

   // Path to the directory in which the project resides
   const core::FilePath& directory() const { return directory_; }

   // Path to the project user scratch path; user-specific and stored in .Rproj.user
   const core::FilePath& scratchPath() const { return scratchPath_; }

   // Path to storage shared among users; stored in .Rproj.user
   const core::FilePath& sharedScratchPath() const { return sharedScratchPath_; }

   // Path to external user and project-specific storage folder outside .Rproj.user (in e.g.
   // .rstudio or .rstudio-desktop)
   const core::FilePath& externalStoragePath() const { return storagePath_; }

   // Paths to python virtual environments at the top level of the project
   const std::vector<core::FilePath>& pythonEnvs() const { return pythonEnvs_; }

   core::FilePath oldScratchPath() const;
   core::FilePath websitePath() const;

   // return website path containing given file, or empty path if not
   // part of a website
   core::FilePath fileUnderWebsitePath(const core::FilePath& file) const;

   const core::r_util::RProjectConfig& config() const { return config_; }

   // Resolves whether background filesystem operations should be reduced for
   // this project: an explicit per-project setting wins (a user-specific,
   // project-local preference stored under .Rproj.user), otherwise the global
   // 'reduce_remote_filesystem_operations' preference, which in automatic mode
   // applies only when the project lives on a remote filesystem.
   // See https://github.com/rstudio/rstudio/issues/10417.
   bool reduceRemoteFilesystemOperations() const;

   void setConfig(const core::r_util::RProjectConfig& config)
   {
      config_ = config;
      updateDefaultEncoding();
      updateBuildTargetPath();
      updatePackageInfo();
      updatePackageDirectoryInProject();
      onConfigChanged();
   }

   // signal emitted when config changes
   RSTUDIO_BOOST_SIGNAL<void()> onConfigChanged;

   core::Error readVcsOptions(RProjectVcsOptions* pOptions) const;
   core::Error writeVcsOptions(const RProjectVcsOptions& options) const;

   core::Error readBuildOptions(RProjectBuildOptions* pOptions);
   core::Error writeBuildOptions(const RProjectBuildOptions& options);

   core::Error readAssistantOptions(RProjectAssistantOptions* pOptions) const;
   core::Error writeAssistantOptions(const RProjectAssistantOptions& options) const;
   
   // update the website output type
   void setWebsiteOutputFormat(const std::string& websiteOutputFormat);

   // code which needs to rely on the encoding should call this method
   // rather than getting the encoding off of the config (because the
   // config could have been created on another system with an encoding
   // not available here -- defaultEncoding reflects (if possible) a
   // local mapping of an unknown encoding and a fallback to UTF-8
   // if necessary
   std::string defaultEncoding() const;

   // computed absolute path to project build target directory
   const core::FilePath& buildTargetPath() const
   {
      return buildTargetPath_;
   }

   core::json::Object uiPrefs() const;

   core::json::Array openDocs() const;

   // current build options (note that these are not synchronized
   // across processes!)
   const RProjectBuildOptions& buildOptions() const
   {
      return buildOptions_;
   }

   // The package build target, or the project directory for other build types.
   core::FilePath packageDirectory() const;

   // Return the package directory only when project indexing covers it.
   // Disabled indexing, external paths, symlinks, and excluded directories
   // return an empty path (as does a session with no project). The value is
   // cached: it is recomputed on configuration changes and monitor callbacks,
   // so it reflects the state as of the last monitor batch.
   core::FilePath packageDirectoryInProject() const
   {
      return indexedPackageDirectory_;
   }

   // Retain source-index exclusions until a fresh monitor snapshot is indexed.
   void noteSourceIndexExcludedDirectory(const core::FilePath& directory);

   // Metadata and package detection share the DESCRIPTION refreshed by the
   // file monitor. Without monitoring, refresh on demand.
   const core::r_util::RPackageInfo& packageInfo() const;
   void updatePackageInfo() const;
   
   // is this an R package project?
   bool isPackageProject();
   
   // is this a new project? (ie: has not been opened or initialized before)
   bool isNewProject() const { return isNewProject_; }

   // does this project context have a file monitor? (might not have one
   // if the user has disabled code indexing or if file monitoring failed
   // for this path)
   bool hasFileMonitor() const { return hasFileMonitor_; }

   // are we monitoring the specified directory? (used by other modules to
   // suppress file monitoring if the project already has it covered)
   bool isMonitoringDirectory(const core::FilePath& directory) const;

   // subscribe to file monitor notifications -- note that to ensure
   // receipt of the onMonitoringEnabled callback subscription should
   // occur during module initialization
   void subscribeToFileMonitor(const std::string& featureName,
                               const FileMonitorCallbacks& cb);

   // can this project be shared with other users?
   bool supportsSharing();

   // can we browse in the parent directories of this project?
   bool parentBrowseable();

public:
   static core::r_util::RProjectBuildDefaults buildDefaults();
   static core::r_util::RProjectConfig defaultConfig();

private:
   friend class PackageProjectInfoTests;

   // deferred init handler (this allows other modules to reliably subscribe
   // to our file monitoring events with no concern that they'll miss
   // onMonitoringEnabled)
   void onDeferredInit(bool newSession);

   // file monitor event handlers
   void fileMonitorRegistered(core::system::file_monitor::Handle handle,
                              const tree<core::FileInfo>& files);
   void fileMonitorFilesChanged(
                   const std::vector<core::system::FileChangeEvent>& events);
   void fileMonitorTermination(const core::Error& error);
   bool fileMonitorFilter(const core::FileInfo& fileInfo,
                          const FileMonitorFilterContext& context) const;

   bool fileMonitorFilterWithCoverage(const core::FileInfo& fileInfo,
                                      const FileMonitorFilterContext& context) const;
   void noteUnmonitoredSource(const core::FileInfo& fileInfo) const;
   void resetFileMonitorCoverage();
   FileMonitorFilterContext createFileMonitorFilterContext() const;
   core::FilePath resolvePackageDirectoryInProject() const;
   void updatePackageDirectoryInProject();

   core::FilePath vcsOptionsFilePath() const;
   core::Error buildOptionsFile(core::Settings* pOptionsFile) const;
   core::FilePath assistantOptionsFilePath() const;

   void updateDefaultEncoding();
   void updateBuildTargetPath();

   void augmentRbuildignore();

   // adds default open docs if specified in the project and it has
   // never been opened before
   void addDefaultOpenDocs();

private:
   core::FilePath file_;
   core::FilePath directory_;
   core::FilePath scratchPath_;
   core::FilePath sharedScratchPath_;
   core::FilePath storagePath_;
   std::vector<core::FilePath> pythonEnvs_;
   core::r_util::RProjectConfig config_;
   std::string defaultEncoding_;
   core::FilePath buildTargetPath_;
   RProjectBuildOptions buildOptions_;
   mutable core::r_util::RPackageInfo packageInfo_;
   mutable bool packageInfoInitialized_;
   // DESCRIPTION metadata as of the last read; unmonitored package
   // directories re-read only when it changes.
   mutable core::FileInfo descriptionInfo_;
   bool isNewProject_;

   bool hasFileMonitor_;
   bool fileMonitorInitialized_;
   std::set<core::FilePath> monitoredDirectories_;
   std::set<core::FilePath> failedMonitorDirectories_;
   mutable std::set<core::FilePath> sourceIndexExcludedDirectories_;
   // The monitor thread records exclusions; the session thread consumes them.
   enum class UnmonitoredSource { File, Directory, Link };
   mutable std::mutex unmonitoredSourcesMutex_;
   mutable std::map<core::FilePath, UnmonitoredSource> unmonitoredSources_;
   core::FilePath indexedPackageDirectory_;
   mutable boost::shared_ptr<FileMonitorFilterContext> packageFilterContext_;
   std::vector<std::string> monitorSubscribers_;

   // cached result of reduceRemoteFilesystemOperations(); resolved at most once
   // per session. the per-project override only changes via a dialog apply that
   // forces a session restart, and statfs() on a hung remote mount can block, so
   // we avoid re-reading the local prefs file and re-probing the mount on every
   // checkForExternalEdit poll.
   mutable bool reduceRemoteFilesystemOpsResolved_;
   mutable bool reduceRemoteFilesystemOps_;
   RSTUDIO_BOOST_SIGNAL<void(const tree<core::FileInfo>&)> onMonitoringEnabled_;
   RSTUDIO_BOOST_SIGNAL<void(const std::vector<core::system::FileChangeEvent>&)>
                                                            onFilesChanged_;
   RSTUDIO_BOOST_SIGNAL<void()> onMonitoringDisabled_;
};

ProjectContext& projectContext();

core::r_util::ProjectId& projectId();

void addFirstRunDocs(const core::FilePath& projectFilePath, const std::vector<std::string>& docs);

core::json::Array websiteOutputFormatsJson();

// Returns the HTML warning shown when a project's text encoding is unavailable.
std::string unavailableEncodingWarning(const std::string& encoding);

// Returns the editor_theme value to write: the value from the request JSON when the
// "editor_theme" key is present and a string (an explicit "" clears the override),
// otherwise the existing on-disk value (preserved when the key is omitted).
std::string resolveWrittenEditorTheme(const std::string& existingEditorTheme,
                                      const core::json::Object& configJson);

// Parses the per-project 'reduce_remote_filesystem_operations' override out of
// the contents of a local prefs (rstudio-prefs.json) file. Returns an empty
// optional when the file is malformed (logged), is not a JSON object, omits the
// key, or stores a non-boolean value -- in all of which cases the caller should
// fall back to the global preference.
boost::optional<bool> parseReduceRemoteFilesystemOperationsOverride(
      const std::string& prefsContents);

// Resolves whether to reduce background filesystem operations, given the
// per-project local override (if any), the global preference, and whether the
// project was detected to live on a remote filesystem. An explicit override
// wins; otherwise a disabled global preference means never reduce, and an
// enabled (automatic) global preference reduces only when remote was detected.
bool resolveReduceRemoteFilesystemOperations(boost::optional<bool> localOverride,
                                             bool globalPref,
                                             bool remoteDetected);

} // namespace projects
} // namespace session
} // namespace rstudio

#endif // SESSION_PROJECTS_PROJECTS_HPP
