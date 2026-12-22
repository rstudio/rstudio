/*
 * SessionOptions.hpp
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

#ifndef SESSION_SESSION_OPTIONS_HPP
#define SESSION_SESSION_OPTIONS_HPP

#include <string>

#include <boost/utility.hpp>

#include <shared_core/SafeConvert.hpp>
#include <shared_core/FilePath.hpp>
#include <shared_core/Memory.hpp>
#include <core/system/System.hpp>
#include <core/StringUtils.hpp>
#include <core/ProgramOptions.hpp>

#include <core/r_util/RSessionContext.hpp>


#include <session/SessionOptions.gen.hpp>

namespace rstudio {
namespace core {
   class ProgramStatus;
   class FilePath;
}
}

namespace rstudio {
namespace session {
 

// singleton
class Options;
Options& options();
   
class Options : public GeneratedOptions,
                boost::noncopyable
{
private:
   Options()
   {
   }
   friend Options& options();
   template <typename T, typename... Args>
   friend T& core::make_leaked(Args&&... args);
   
   // COPYING: boost::noncopyable

public:
   // read options  
   core::ProgramStatus read(int argc, char * const argv[], std::ostream& osWarnings) override;
   virtual ~Options() {}

   void addOverlayOptions(boost::program_options::options_description* pOpt);

   static std::string parseReposConfig(core::FilePath reposFile);

   std::string getOverlayOption(const std::string& name)
   {
      // look up without inserting, as this is called from background threads
      auto it = overlayOptions_.find(name);
      if (it == overlayOptions_.end())
         return std::string();

      return it->second;
   }

   bool getBoolOverlayOption(const std::string& name);

   core::FilePath userHomePath() const
   {
      return core::FilePath(userHomePath_.c_str());
   }

   // The home directory that userScratchPath() is found from: HOME, even when R_USER
   // is set and userHomePath() is somewhere else. Use it for ~ in files kept there, as
   // sessions with and without R_USER share them. On Windows, where that path doesn't
   // depend on HOME, this is the same as userHomePath().
   core::FilePath userScratchHomePath() const
   {
      return core::FilePath(userScratchHomePath_.c_str());
   }

   core::FilePath userScratchPath() const
   {
      return core::FilePath(userScratchPath_.c_str());
   }

   core::FilePath userLogPath() const
   {
      return userScratchPath().completeChildPath("log");
   }

   bool multiSession() const
   {
      return multiSession_;
   }

   bool showUserHomePage() const
   {
      return showUserHomePage_;
   }

   bool supportsDriversLicensing() const;

   core::r_util::SessionScope sessionScope() const
   {
      return scope_;
   }

   core::FilePath initialWorkingDirOverride()
   {
      if (!initialWorkingDirOverride_.empty())
         return core::FilePath(initialWorkingDirOverride_.c_str());
      else
         return core::FilePath();
   }

   const std::string& signingKey() const
   {
      return signingKey_;
   }

   const std::string& sessionPostbackSecret() const
   {
      return sessionPostbackSecret_;
   }

   bool switchProjectsWithUrl() const
   {
      return programMode() == kSessionProgramModeServer &&
             options().multiSession() == true;
   }

   core::FilePath verifyInstallationHomeDir() const
   {
      if (!verifyInstallationHomeDir_.empty())
         return core::FilePath(verifyInstallationHomeDir_.c_str());
      else
         return core::FilePath();
   }

   core::FilePath initialEnvironmentFileOverride()
   {
      if (!initialEnvironmentFileOverride_.empty())
         return core::FilePath(initialEnvironmentFileOverride_.c_str());
      else
         return core::FilePath();
   }

   std::string programIdentity() const
   {
      return programIdentity_;
   }

   core::r_util::SessionContext sessionContext() const
   {
      return core::r_util::SessionContext(userIdentity(), sessionScope());
   }

   unsigned int authMinimumUserId() const
   {
      return authMinimumUserId_;
   }

   // Test hook: auth-minimum-user-id is only read in server program mode, so
   // it is 0 in the unit tests. They set it to check the system-owned file
   // skip in shouldAuditFileDownload().
   void setAuthMinimumUserId(unsigned int value)
   {
      authMinimumUserId_ = value;
   }

   // The line ending we use when working with source documents
   // in memory. This doesn't really make sense for the user to
   // change.
   core::string_utils::LineEnding sourceLineEnding() const
   {
      return core::string_utils::LineEndingPosix;
   }

   // Returns false if project sharing has been explicitly disabled for the session
   bool projectSharingEnabled() const
   {
      return projectSharingEnabled_;
   }

   // Unlike projectSharingEnabled(), this only returns true for versions that support the project sharing feature (i.e. Workbench)
   bool supportsProjectSharing() const;

   std::string monitorSharedSecret() const
   {
      return monitorSharedSecret_;
   }

   core::r_util::SessionScopeState scopeState() const
   {
      return scopeState_;
   }

   std::string scopeValidateError() const
   {
      return scopeValidateError_;
   }

   std::string rCRANMultipleRepos() const
   {
      return rCRANMultipleRepos_;
   }

   std::string sharedSecret() const
   {
      return secret_;
   }

   core::FilePath initialProjectPath()
   {
      if (!initialProjectPath_.empty())
         return core::FilePath(initialProjectPath_.c_str());
      else
         return core::FilePath();
   }

   void clearInitialContextSettings()
   {
      initialWorkingDirOverride_.clear();
      initialEnvironmentFileOverride_.clear();
      initialProjectPath_.clear();
   }

   int64_t limitRpcClientUid() const
   {
      return limitRpcClientUid_;
   }

   core::FilePath rVersionsPath() const
   {
      if (!rVersionsPath_.empty())
         return core::FilePath(rVersionsPath_);
      else
         return core::FilePath();
   }

   core::FilePath resourcePath() const
   {
      return resourcePath_;
   }

   std::string defaultRVersion() const
   {
      return defaultRVersion_;
   }

   std::string defaultRVersionHome() const
   {
      return defaultRVersionHome_;
   }

   std::string authRequiredUserGroup() const
   {
      return authRequiredUserGroup_;
   }

   // Test hook: track-resource-downloads is a regular (non-overlay) option and
   // is therefore fixed at process start. The unit tests need to flip it at
   // runtime to exercise both the default (skip) and opt-in (audit) paths.
   void setTrackResourceDownloads(bool value)
   {
      trackResourceDownloads_ = value;
   }

private:
   bool multiSession_;
   bool showUserHomePage_;
   bool projectSharingEnabled_;

   core::r_util::SessionScope scope_;
   core::r_util::SessionScopeState scopeState_;
   std::string scopeValidateError_;

   std::string userScratchPath_;
   std::string userHomePath_;
   std::string userScratchHomePath_;
   std::string initialWorkingDirOverride_;
   std::string signingKey_;
   std::string verifyInstallationHomeDir_;
   std::string initialEnvironmentFileOverride_;
   std::string monitorSharedSecret_;
   std::string programIdentity_;
   std::string rCRANMultipleRepos_;
   std::string secret_;
   std::string initialProjectPath_;
   std::string rVersionsPath_;
   std::string defaultRVersion_;
   std::string defaultRVersionHome_;
   std::string authRequiredUserGroup_;

   // root directory for locating resources
   core::FilePath resourcePath_;

   unsigned int authMinimumUserId_ = 0;
   int64_t limitRpcClientUid_;

   // signs the session's requests to itself; empty unless verifying signatures
   std::string sessionPostbackSecret_;

   // overlay options
   std::map<std::string,std::string> overlayOptions_;

   bool validateOverlayOptions(std::string* pErrMsg, std::ostream& osWarnings);

   void resolvePath(const core::FilePath& resourcePath, std::string* pPath);
   void resolvePostbackPath(const core::FilePath& resourcePath, std::string* pPath);
   void resolvePandocPath(const core::FilePath& resourcePath, std::string* pPath);
   void resolveQuartoPath(const core::FilePath& resourcePath, std::string* pPath);
   void resolveCopilotPath(const core::FilePath& resourcePath, std::string* pPath);
   void resolveNodePath(const core::FilePath& resourcePath, std::string* pPath);
   void resolveRsclangPath(const core::FilePath& resourcePath, std::string* pPath);

   void resolveOverlayOptions();
   bool allowOverlay() const override;
};
  
} // namespace session
} // namespace rstudio

#endif // SESSION_SESSION_OPTIONS_HPP

