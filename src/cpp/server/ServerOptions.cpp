/*
 * ServerOptions.cpp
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

#include <server/ServerOptions.hpp>
#include <server/ServerConstants.hpp>

#include <iosfwd>
#include <fstream>
#include <sstream>

#include <boost/algorithm/string/trim.hpp>

#include <core/FileSerializer.hpp>
#include <core/r_util/RSessionContext.hpp>


#include <core/system/User.hpp>
#include <core/system/Xdg.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace server {

namespace {

struct Deprecated
{
   Deprecated()
      : memoryLimitMb(0),
        stackLimitMb(0),
        userProcessLimit(0),
        authPamRequiresPriv(true)
   {
   }

   int memoryLimitMb;
   int stackLimitMb;
   int userProcessLimit;
   bool authPamRequiresPriv;
};

void reportDeprecationWarning(const std::string& option, std::ostream& os)
{
   os << "The option '" << option << "' is deprecated and will be discarded."
      << std::endl;
}

void reportDeprecationWarnings(const Deprecated& userOptions,
                               std::ostream& os)
{
   Deprecated defaultOptions;

   if (userOptions.memoryLimitMb != defaultOptions.memoryLimitMb)
      reportDeprecationWarning("rsession-memory-limit-mb", os);

   if (userOptions.stackLimitMb != defaultOptions.stackLimitMb)
      reportDeprecationWarning("rsession-stack-limit-mb", os);

   if (userOptions.userProcessLimit != defaultOptions.userProcessLimit)
      reportDeprecationWarning("rsession-process-limit", os);

   if (userOptions.authPamRequiresPriv != defaultOptions.authPamRequiresPriv)
      reportDeprecationWarning("auth-pam-requires-priv", os);
}

// posit-assistant-path shipped in 2026.09.0 and sessions now ignore it. rsession warns about it
// only in each user's session log, so an administrator who set it would otherwise see sessions
// switch to another Posit Assistant copy with nothing in the server log. rsession.conf is not
// parsed here -- rserver does not register its options -- so its lines are scanned instead.
void reportRemovedSessionOptions(const std::string& rsessionConfigFile,
                                 const FilePath& resourcePath,
                                 std::ostream& os)
{
   FilePath configPath = rsessionConfigFile.empty()
      ? core::system::xdg::findSystemConfigFile("rsession configuration", "rsession.conf")
      : FilePath(rsessionConfigFile);
   if (!configPath.exists())
      return;

   // A file rserver cannot read is reported by rsession itself when a session starts.
   std::string contents;
   Error error = core::readStringFromFile(configPath, &contents);
   if (error)
      return;

   std::istringstream stream(contents);
   std::string line;
   while (std::getline(stream, line))
   {
      std::string trimmed = boost::algorithm::trim_copy(line);
      if (trimmed.empty() || trimmed[0] == '#')
         continue;

      std::string::size_type equals = trimmed.find('=');
      if (equals == std::string::npos)
         continue;

      std::string key = boost::algorithm::trim_copy(trimmed.substr(0, equals));
      std::string value = boost::algorithm::trim_copy(trimmed.substr(equals + 1));
      if (key == "posit-assistant-path" && !value.empty())
      {
         // The directory the session reads administrator-installed versions from; see
         // systemStorageDir() in session/modules/chat/ChatInstallation.cpp.
         FilePath versionsDir = resourcePath.completePath("bin/posit-assistant/versions");
         os << "The option 'posit-assistant-path' in " << configPath.getAbsolutePath()
            << " is no longer used and is ignored by sessions. Install administrator-managed "
            << "Posit Assistant versions under " << versionsDir.getAbsolutePath()
            << " instead, and remove the option." << std::endl;
         return;
      }
   }
}

unsigned int stringToUserId(std::string minimumUserId,
                            unsigned int defaultMinimumId,
                            std::ostream& osWarnings)
{
   try
   {
      return boost::lexical_cast<unsigned int>(minimumUserId);
   }
   catch(boost::bad_lexical_cast&)
   {
      osWarnings << "Invalid value for auth-minimum-user-id '"
                 << minimumUserId << "'. Using default of "
                 << defaultMinimumId << "." << std::endl;

      return defaultMinimumId;
   }
}

unsigned int resolveMinimumUserId(std::string minimumUserId,
                                  std::ostream& osWarnings)
{
   // default for invalid input
   const unsigned int kDefaultMinimumId = 1000;

   // auto-detect if requested
   if (minimumUserId == "auto")
   {
      // if /etc/login.defs exists, scan it and look for a UID_MIN setting
      FilePath loginDefs("/etc/login.defs");
      if (loginDefs.exists())
      {
         const char uidMin[] = "UID_MIN";
         std::ifstream defStream(loginDefs.getAbsolutePath().c_str());
         std::string line;
         while (std::getline(defStream, line))
         {
            if (line.substr(0, sizeof(uidMin) - 1) == uidMin)
            {
               std::string value = boost::algorithm::trim_copy(
                                       line.substr(sizeof(uidMin) + 1));
               return stringToUserId(value, kDefaultMinimumId, osWarnings);
            }
         }
      }

      // none found, return default
      return kDefaultMinimumId;
   }
   else
   {
      return stringToUserId(minimumUserId, kDefaultMinimumId, osWarnings);
   }
}

} // anonymous namespace

Options& options()
{
   static Options instance;
   return instance;
}


ProgramStatus Options::read(int argc,
                            char * const argv[],
                            std::ostream& osWarnings)
{
   using namespace boost::program_options;

   // compute install path
   Error error = core::system::installPath("..", argv[0], &installPath_);
   if (error)
   {
      LOG_ERROR_MESSAGE("Unable to determine install path: "+error.getSummary());
      return ProgramStatus::exitFailure();
   }

   // compute the resource and binary paths
   FilePath resourcePath = installPath_;
   FilePath binaryPath = installPath_.completeChildPath("bin");

   // detect running in OSX bundle and tweak paths
#ifdef __APPLE__
   if (installPath_.completePath("Info.plist").exists())
   {
      resourcePath = installPath_.completePath("Resources");
      binaryPath = installPath_.completePath("MacOS");
   }
#endif

   // special program offline option (based on file existence at 
   // startup for easy bash script enable/disable of offline state)
   serverOffline_ = FilePath("/var/lib/rstudio-server/offline").exists();

   // generate monitor shared secret
   monitorSharedSecret_ = core::system::generateUuid();

   // build options
   options_description automation("automation");
   options_description verify("verify");
   options_description server("server");
   options_description www("www");
   options_description rsession("rsession");
   options_description database("database");
   options_description auth("auth");
   options_description monitor("monitor");
   options_description databricks("databricks");
   options_description userProvisioning("userProvisioning");
   options_description snowflake("snowflake");
   std::vector<std::string> wwwAllowedOrigins;
   std::string authLoginPageHtml;
   std::string authRdpLoginPageHtml;
   std::string authMinimumUserId;
   std::string sameSite;

   program_options::OptionsDescription optionsDesc =
         buildOptions(&automation, &verify, &server, &www, &rsession, &database, &auth, &monitor,
                      &sameSite, &wwwAllowedOrigins, &authLoginPageHtml, &authRdpLoginPageHtml,
                      &authMinimumUserId);

   // overlay hook
   addOverlayOptions(&verify, &server, &www, &rsession, &database, &auth, &monitor, &databricks, &userProvisioning, &snowflake);

   optionsDesc.commandLine.add(automation).add(verify).add(server).add(www).add(rsession).add(database).add(auth).add(monitor).add(databricks).add(userProvisioning).add(snowflake);
   optionsDesc.configFile.add(server).add(www).add(rsession).add(database).add(auth).add(monitor).add(databricks).add(userProvisioning).add(snowflake);
 
   // Detect --check-config (and its --test-config alias) and --setup-db once
   // here so the result is available to callers via checkConfigMode() /
   // setupDbMode() without re-scanning.
   checkConfigMode_ = program_options::detectCheckConfigMode(argc, argv);
   setupDbMode_ = program_options::detectSetupDbMode(argc, argv);

   // read options; pass deferCheckConfig=true so that a clean --check-config
   // result returns run() rather than exitSuccess(), allowing ServerMain to
   // run extended file-path and R-installation checks before exiting.
   // --setup-db does not go through the --check-config validation branch at
   // all; core::program_options::read() re-detects --setup-db from argv
   // itself and enables unregistered config options internally when it does,
   // so it always falls through read() to a normal run().
   bool help = false;
   ProgramStatus status = core::program_options::read(optionsDesc,
                                                      argc,
                                                      argv,
                                                      &help,
                                                      false /* allowUnregisteredConfigOptions */,
                                                      false /* configFileHasPrecedence */,
                                                      true  /* deferCheckConfig */);

   // terminate if this was a help request
   if (help)
      return ProgramStatus::exitSuccess();

   // report deprecation warnings
   Deprecated dep;
   dep.userProcessLimit = deprecatedUserProcessLimit_;
   dep.stackLimitMb = deprecatedStackLimitMb_;
   dep.memoryLimitMb = deprecatedMemoryLimitMb_;
   dep.authPamRequiresPriv = deprecatedAuthPamRequiresPriv_;
   reportDeprecationWarnings(dep, osWarnings);

   // check auth revocation dir - if unspecified, it should be put under the server data dir
   if (authRevocationListDir_.empty())
      authRevocationListDir_ = serverDataDir_;

   if (sameSite != kSameSiteOmitOption && 
      sameSite != kSameSiteNoneOption &&
      sameSite != kSameSiteLaxOption)
   {
      program_options::reportError("Invalid SameSite option: " + sameSite, ERROR_LOCATION, true);
      return ProgramStatus::exitFailure();
   }
   if (sameSite == kSameSiteNoneOption)
      wwwSameSite_ = rstudio::core::http::Cookie::SameSite::None;
   else if (sameSite == kSameSiteLaxOption)
      wwwSameSite_ = rstudio::core::http::Cookie::SameSite::Lax;
   else
      wwwSameSite_ = rstudio::core::http::Cookie::SameSite::Undefined;

   if (wwwMaxRequestSizeMb_ < 0)
   {
      program_options::reportError(
         "Invalid www-max-request-size-mb: " + std::to_string(wwwMaxRequestSizeMb_) +
            " (use 0 to remove the limit)",
         ERROR_LOCATION,
         true);
      return ProgramStatus::exitFailure();
   }

   if (wwwMaxUnauthenticatedRequestSizeMb_ < 0)
   {
      program_options::reportError(
         "Invalid www-max-unauthenticated-request-size-mb: " +
            std::to_string(wwwMaxUnauthenticatedRequestSizeMb_) +
            " (use 0 to remove the limit)",
         ERROR_LOCATION,
         true);
      return ProgramStatus::exitFailure();
   }

   // call overlay hooks
   resolveOverlayOptions();
   std::string errMsg;
   if (!validateOverlayOptions(&errMsg, osWarnings))
   {
      program_options::reportError(errMsg, ERROR_LOCATION, true);
      return ProgramStatus::exitFailure();
   }

   // exit if the call to read indicated we should -- note we don't do this
   // immediately so that we can allow overlay validation to occur (otherwise
   // a --test-config wouldn't test overlay options)
   if (status.exit())
      return status;

   // rationalize auth settings
   if (authNone_)
      authValidateUsers_ = false;

   // Config validation does not need to resolve runtime privileges -- the
   // privilege check would otherwise reject a valid config when a non-root
   // admin runs `rserver --check-config` because the default server user
   // ("rstudio-server") exists with a different uid.  Skip the entire block
   // and let the extended checks in ServerMain handle anything config-related.
   // --setup-db has the same requirement: it's typically run by an admin
   // before the service user even exists, to create the database it will use.
   if (!checkConfigMode_ && !setupDbMode_)
   {
      if (serverUser_.empty())
      {
         // it's an error to run with no server user at all, so presume root
         serverUser_ = "root";
         LOG_WARNING_MESSAGE("No server user specified, running as root instead "
               "(not recommended)");
      }
      else
      {
         // if specified, confirm that the program user exists. however, if the
         // program user is the default and it doesn't exist then allow that to pass,
         // this just means that the user did a simple make install and hasn't setup
         // an rserver user yet. in this case the program will run as root

         // look up details for the proposed user
         system::User user;
         Error error = system::getUserFromUsername(serverUser_, user);

         if (core::system::realUserIsRoot())
         {
            if (error || !user.exists())
            {
               if (serverUser_ == "rstudio-server")
               {
                  // administrator hasn't created an rserver system account yet
                  // so we'll end up running as root. note that we have to specify "root" as
                  // the server user explicitly here since many codepaths look up the server
                  // user by name (can't be empty)
                  serverUser_ = "root";
                  LOG_WARNING_MESSAGE("Server user ' " + serverUser_ + "' does not exist, running as "
                        "root instead (not recommended)");
               }
               else
               {
                  LOG_ERROR_MESSAGE("Server user '" + serverUser_ + "' does not exist");
                  return ProgramStatus::exitFailure();
               }
            }
            else
            {
               LOG_INFO_MESSAGE("Running as server user '" + serverUser_ + "' (with privilege)");
            }
         }
         else
         {
            if (error)
            {
               LOG_ERROR_MESSAGE("Could not find details for server user '" + serverUser_ + "'");
               LOG_ERROR(error);
               return ProgramStatus::exitFailure();
            }

            // We don't have privilege, which is okay so long as the server user is also the current
            // user (we can't change users without privilege)
            system::User currentUser;
            error = system::User::getCurrentUser(currentUser);
            if (error)
            {
               LOG_ERROR_MESSAGE("Could not find details for current user while attempting to "
                     "compare to server user '" + serverUser_ + "'");
               LOG_ERROR(error);
               return ProgramStatus::exitFailure();
            }

            if (user.getUserId() != currentUser.getUserId())
            {
               LOG_ERROR_MESSAGE("Attempt to run server as user '" + serverUser_ + "' (uid " +
                        safe_convert::numberToString(user.getUserId()) + ") "
                        "from account '" + currentUser.getUsername() + "' (uid " +
                        safe_convert::numberToString(currentUser.getUserId()) + ") "
                        "without privilege, which is required to run as a different uid");
               return ProgramStatus::exitFailure();
            }

            LOG_INFO_MESSAGE("Running as server user '" + serverUser_ + "' (without privilege)");
         }
      }
   }

   // convert relative paths by completing from the system installation
   // path (this allows us to be relocatable)
   resolvePath(resourcePath, &wwwLocalPath_);
   resolvePath(resourcePath, &wwwSymbolMapsPath_);
   resolvePath(binaryPath, &authPamHelperPath_);
   resolvePath(binaryPath, &rsessionPath_);
   resolvePath(binaryPath, &rldpathPath_);
   resolvePath(resourcePath, &rsessionConfigFile_);
   reportRemovedSessionOptions(rsessionConfigFile_, resourcePath, osWarnings);

   // resolve minimum user id
   authMinimumUserId_ = resolveMinimumUserId(authMinimumUserId, osWarnings);
   core::r_util::setMinUid(authMinimumUserId_);

   // read auth login html
   FilePath loginPageHtmlPath(authLoginPageHtml);
   if (loginPageHtmlPath.exists())
   {
      Error error = core::readStringFromFile(loginPageHtmlPath, &authLoginPageHtml_);
      if (error)
         LOG_ERROR(error);
   }

   // trim any whitespace in allowed origins
   for (std::string& origin : wwwAllowedOrigins)
   {
      try
      {
         // escape domain part separators
         boost::replace_all(origin, ".", "\\.");

         // fix up wildcards
         boost::replace_all(origin, "*", ".*");

         boost::regex re(origin);
         wwwAllowedOrigins_.push_back(re);
      }
      catch (boost::bad_expression&)
      {
         LOG_ERROR_MESSAGE("Specified origin " + origin + " is an invalid domain. "
                           "It will not be available when performing origin safety checks.");
      }
   }

   // return status
   return status;
}

void Options::resolvePath(const FilePath& basePath,
                          std::string* pPath) const
{
   if (!pPath->empty())
      *pPath = basePath.completePath(*pPath).getAbsolutePath();
}

} // namespace server
} // namespace rstudio
