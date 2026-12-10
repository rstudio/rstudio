/*
 * Xdg.cpp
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

#ifdef _WIN32
# include <Windows.h>
# include <comdef.h>
# include <ShlObj_core.h>
# include <KnownFolders.h>
# include <winsock2.h>
#endif

#ifndef _WIN32
# include <cerrno>
# include <sys/stat.h>
# include <unistd.h>
#endif

#include <boost/algorithm/string/predicate.hpp>

#include <shared_core/SafeConvert.hpp>
#include <shared_core/system/User.hpp>

#include <core/Algorithm.hpp>
#include <core/FileSerializer.hpp>
#include <core/StringUtils.hpp>
#include <core/Thread.hpp>
#include <core/system/Environment.hpp>
#include <core/system/System.hpp>
#include <core/system/Xdg.hpp>

#ifndef _WIN32
# include <core/system/PosixSystem.hpp>
#endif

#ifdef _WIN32
# define kRStudioDataFolderName "RStudio"
# define kRStudioCacheSuffix    "Cache"
#else
# define kRStudioDataFolderName "rstudio"
# define kRStudioCacheSuffix    ""
#endif

namespace rstudio {
namespace core {
namespace system {
namespace xdg {
namespace {

// The home directory that '~' and $HOME stand for when the caller names none.
// It has to be the one R itself uses, so that a session agrees with R run
// outside RStudio about what '~' means.
FilePath defaultHomeDir()
{
#ifdef _WIN32
   // R takes R_USER, then HOME, then the Documents folder (getRUser() in R's
   // src/gnuwin32/shext.c). Going straight to Documents also made startup
   // wait on a network share that couldn't be reached
   // (https://github.com/rstudio/rstudio/issues/19874).
   return userHomePath("R_USER|HOME");
#else
   // R uses HOME here; R_USER means nothing to it outside Windows
   return userHomePath();
#endif
}

// expand HOME, USER, and HOSTNAME if given
std::string expandXdgVars(const std::string& path,
                          const boost::optional<std::string>& user,
                          const std::function<FilePath()>& homeDir)
{
   std::string resolvedHostname = getHostname();
   std::string resolvedUser = user ? *user : username();

   // looser than what expandEnvVars() replaces ($HOMEDIR matches too), but a
   // false positive only costs the lookup
   bool referencesHome =
      path.find("$HOME") != std::string::npos ||
      path.find("${HOME}") != std::string::npos;

   core::system::Options environment;
   if (referencesHome)
      core::system::setenv(&environment, "HOME", homeDir().getAbsolutePath());
   core::system::setenv(&environment, "USER", resolvedUser);
   core::system::setenv(&environment, "HOSTNAME", resolvedHostname);

   return core::system::expandEnvVars(environment, path);
}

// Resolves a path as it was configured. A path is resolved once: what comes
// back holds the user's name and home directory as they are, and resolving it
// again would expand a '$USER' that one of them happened to contain.
FilePath resolveXdgDirImpl(const FilePath& configuredPath,
                           const boost::optional<std::string>& user,
                           const boost::optional<FilePath>& homeDir)
{
   return resolveXdgDir(
      configuredPath.getAbsolutePath(),
      user,
      [&]() { return homeDir ? *homeDir : defaultHomeDir(); });
}

FilePath withSuffix(const FilePath& resolvedPath, const std::string& suffix)
{
   if (suffix.empty())
      return resolvedPath;

   return resolvedPath.completePath(suffix);
}

FilePath xdgDefaultDir(
#ifdef _WIN32
      const GUID& windowsFolderId,
      const std::string& windowsFolderIdName,
#endif
      const boost::optional<std::string>& user,
      const boost::optional<FilePath>& homeDir,
      const std::string& defaultDir)
{
   
#ifdef _WIN32
   wchar_t* path = nullptr;
   HRESULT hr = ::SHGetKnownFolderPath(windowsFolderId, 0, nullptr, &path);
   if (hr == S_OK)
   {
      std::string xdgHomeDir = core::string_utils::wideToUtf8(std::wstring(path));
      ::CoTaskMemFree(path);
      return FilePath(xdgHomeDir);
   }
   else
   {
      _com_error error(hr);
      WLOGF(
          "Error {} computing SHGetKnownFolderPath({}): {}",
          safe_convert::numberToHexString(hr),
          windowsFolderIdName,
          error.ErrorMessage());
   }
#endif

   FilePath resolvedHome = homeDir ? *homeDir : defaultHomeDir();
   return FilePath::resolveAliasedPath(defaultDir, resolvedHome);
}

/**
 * Resolves an RStudio XDG file or directory location, based on the user and environment.
 *
 * @param rstudioEnvVar
 *   An RStudio-specific environment variable, used to override any other XDG lookup
 *   that might be performed. When set, the path associated with this environment variable
 *   should normally include 'rstudio' as a suffix.
 *   
 * @param xdgEnvVar
 *    The XDG standard environment variable, providing the potential directories to be
 *    used during path resolution.
 * 
 * @param defaultDir
 *    A default fallback location, used if none of the paths provided by the rstudioEnvVar
 *    or xdgEnvVar are available.
 * 
 * @param windowsFolderId
 *    (Windows only) The ID of the Windows folder to resolve against.
 * 
 * @param windowsFolderIdName
 *    (Windows only) The symbolic name of the Windows folder to resolve against.
 *    
 * @param user
 *   (Optional) The user for which the requested path should be resolved against.
 *   Any paths containing '$USER' will have this path component replaced with this value.
 *   When unset, the default value of the USER environment variable is used.
 *   
 * @param homeDir 
 *   (Optional) The home directory for which the requested path should be resolved against.
 *   Any paths containing '$HOME' will have this path componenet replaced with this value.
 *   When unset, the default value of the HOME environment variable is used.
 *   
 * @param file
 *    Optionally, the file to search for when resolving the XDG directory.
 *    This parameter is useful when you'd like to resolve a specific configuration file
 *    in one of the available XDG configuration directories.
 *    
 * @param suffix
 *    An optional path component to append to the computed path. This parameter differs
 *    from 'file' in that its existence is not checked or considered when attempting
 *    to resolve an XDG path.

 * @param createDirectory
 *    When set to true, try to create the directory before moving on to the default. Ignored if file is specified.
 */
FilePath resolveXdgPath(
      const std::string& rstudioEnvVar,
      const std::string& xdgEnvVar,
#ifdef _WIN32
      const GUID& windowsFolderId,
      const std::string& windowsFolderIdName,
#endif
      const std::string& defaultDir,
      const boost::optional<std::string>& user,
      const boost::optional<FilePath>& homeDir,
      const boost::optional<std::string>& file = boost::none,
      const std::string& suffix = std::string(),
      bool createDirectory = false)
{
   // If the RStudio-specific environment variable is provided, use it.
   std::string rstudioEnvValue = getenv(rstudioEnvVar);
   if (!rstudioEnvValue.empty())
   {
      // TODO: What if this variable is provided, but we cannot create or use
      // the provided directory? Should we fall back to an XDG directory?
      FilePath rstudioXdgPath(rstudioEnvValue);
      
      // Use requested file path if provided
      FilePath resolvedXdgPath = rstudioXdgPath;
      if (file)
         resolvedXdgPath = rstudioXdgPath.completePath(file.get());
      
      //DLOGF("Using RStudio XDG path: {} => {}", rstudioEnvVar, resolvedXdgPath.getAbsolutePath());
      return withSuffix(resolveXdgDirImpl(resolvedXdgPath, user, homeDir), suffix);
   }
   
   // Compute the file we're searching for in the XDG directory
   std::string targetFile = kRStudioDataFolderName;
   if (file)
   {
      targetFile = fmt::format("{}/{}", kRStudioDataFolderName, file.get());
      createDirectory = false;
   }
         
   // Build list of directories to search.
   std::vector<FilePath> xdgPaths;
   
   std::string xdgEnvValue = getenv(xdgEnvVar);
   if (!xdgEnvValue.empty())
   {
      for (auto&& xdgPath : core::algorithm::split(xdgEnvValue, ":"))
      {
         FilePath resolvedXdgPath = resolveXdgDirImpl(FilePath(xdgPath), user, homeDir);
         xdgPaths.push_back(resolvedXdgPath);
      }
   }
   
   // Include the default directory in the search list.
   FilePath xdgDefaultHome = xdgDefaultDir(
#ifdef _WIN32
            windowsFolderId,
            windowsFolderIdName,
#endif
            user,
            homeDir,
            defaultDir);
   
   xdgPaths.push_back(xdgDefaultHome);
   
   // First, search for the requested path within the XDG paths.
   // If we find it, use it.
   for (const FilePath& xdgPath : xdgPaths)
   {
      FilePath resolvedXdgPath = xdgPath.completePath(targetFile);
      if (resolvedXdgPath.exists())
      {
         // This is the common case so not logging here
         // DLOGF("Using pre-existing XDG path: {} => {}", xdgEnvVar, resolvedXdgPath.getAbsolutePath());
         return withSuffix(resolvedXdgPath, suffix);
      }
      else if (createDirectory)
      {
         Error error = resolvedXdgPath.ensureDirectory();
         if (!error)
            return withSuffix(resolvedXdgPath, suffix);
         else
            DLOGF("Skipping XDG {} env var that points to non-existent path => {}", xdgEnvVar, resolvedXdgPath.getAbsolutePath());
      }
   }
   
   // If we couldn't find the directory requested, then use the first XDG
   // path that exists. Skip this if we received a file; that is, if the
   // request was for a (presumedly existing) configuration file, rather
   // than an XDG directory that can be used for storing state.
   if (!file)
   {
      for (const FilePath& xdgPath : xdgPaths)
      {
         if (xdgPath.exists())
         {
            FilePath resolvedXdgPath = FilePath(xdgPath).completePath(targetFile);
            //DLOGF("Using new XDG path: {} => {}", xdgEnvVar, resolvedXdgPath.getAbsolutePath());
            return withSuffix(resolvedXdgPath, suffix);
         }
      }
   }
   
   // If none of the provided directories exist (very unexpected!) use the default.
   FilePath resolvedXdgPath = xdgDefaultHome.completePath(targetFile);
   //DLOGF("Using fallback XDG path: {}", xdgDefaultHome.getAbsolutePath());
   return withSuffix(resolvedXdgPath, suffix);
}

std::string logEnvInfo()
{
   std::string env = getenv("RSTUDIO_CONFIG_DIR");
   if (!env.empty())
      return "with env: RSTUDIO_CONFIG_DIR=" + env;

   env = getenv("XDG_CONFIG_DIRS");
   if (!env.empty())
      return "with env: XDG_CONFIG_DIRS=" + env;
   return "using default config dir";
}

} // anonymous namespace

FilePath resolveXdgDir(const std::string& path,
                       const boost::optional<std::string>& user,
                       const std::function<FilePath()>& homeDir)
{
   std::string expanded = expandXdgVars(path, user, homeDir);

   // an absolute path resolves to itself. a leading '~' needs the home
   // directory, and so does a relative path: it is completed against the
   // current directory, with the home directory as the fallback when that no
   // longer exists
   FilePath expandedPath(expanded);
   if (expandedPath.isAbsolute())
      return expandedPath;

   return FilePath::resolveAliasedPath(expanded, homeDir());
}

FilePath userConfigDir(
   const boost::optional<std::string>& user,
   const boost::optional<FilePath>& homeDir)
{
   return resolveXdgPath(
         "RSTUDIO_CONFIG_HOME",
         "XDG_CONFIG_HOME",
#ifdef _WIN32
         FOLDERID_RoamingAppData,
         "FOLDERID_RoamingAppData",
#endif
         "~/.config",
         user,
         homeDir
   );
}

FilePath xdgUserConfigHome(const boost::optional<FilePath>& homeDir)
{
   FilePath resolvedHome = homeDir ? *homeDir : defaultHomeDir();

   // '~' and $HOME are expanded first, as for RStudio's other XDG variables;
   // the check has to precede resolveAliasedPath(), which would complete a
   // relative value against the current directory
   std::string expanded = expandXdgVars(
         core::system::getenv("XDG_CONFIG_HOME"),
         boost::none,
         [&]() { return resolvedHome; });
   bool isHomeAliased = expanded == "~" || boost::algorithm::starts_with(expanded, "~/");
   if (isHomeAliased || FilePath(expanded).isAbsolute())
      return FilePath::resolveAliasedPath(expanded, resolvedHome);

   return FilePath::resolveAliasedPath("~/.config", resolvedHome);
}

FilePath userDataDir(
        const boost::optional<std::string>& user,
        const boost::optional<FilePath>& homeDir)
{
   return resolveXdgPath(
         "RSTUDIO_DATA_HOME",
         "XDG_DATA_HOME",
#ifdef _WIN32
         FOLDERID_LocalAppData,
         "FOLDERID_LocalAppData",
#endif
         "~/.local/share",
         user,
         homeDir,
         boost::none,
         std::string(),
         true // Try to create the directory if it does not exist before moving to the default
   );
}

FilePath userCacheDir(
        const boost::optional<std::string>& user,
        const boost::optional<FilePath>& homeDir)
{
   return resolveXdgPath(
         "RSTUDIO_CACHE_HOME",
         "XDG_CACHE_HOME",
#ifdef _WIN32
         FOLDERID_LocalAppData,
         "FOLDERID_LocalAppData",
#endif
         "~/.cache",
         user,
         homeDir,
         boost::none,
         kRStudioCacheSuffix
   );
}

#ifdef _WIN32

FilePath oldUserCacheDir(
        const boost::optional<std::string>& user,
        const boost::optional<FilePath>& homeDir)
{
   return resolveXdgPath("RSTUDIO_CACHE_HOME",
         "XDG_CACHE_HOME",
#ifdef _WIN32
         FOLDERID_InternetCache,
         "FOLDERID_InternetCache",
#endif
         "~/.cache",
         user,
         homeDir
   );
}

#endif

FilePath userLogDir()
{
   return userDataDir().completePath("log");
}

void verifyUserDirs(
   const boost::optional<std::string>& user,
   const boost::optional<FilePath>& homeDir)
{
#ifndef _WIN32
   auto testDir = [](const FilePath& dir, const ErrorLocation& errorLoc)
   {
      Error error, permError;
      if (dir.exists())
      {
         bool writeable = false;
         // Test the directory for write access; this just checks the directory itself for a write
         // access bit. 
         error = dir.isWriteable(writeable);
         if (error)
         {
            // We couldn't even read the directory's access bits
            rstudio::core::log::logWarningMessage("Could not access " + dir.getAbsolutePath() + 
                  " to check write " "permissions. Some features may not work correctly.",
                  errorLoc);
            rstudio::core::log::logError(error, errorLoc);
         }
         else if (!writeable)
         {
            // We determined that the directory was not writable. There's nothing we can do to
            // correct this, so just log a warning to help diagnose downstream failures (which are
            // virtually guaranteed).
            rstudio::core::log::logWarningMessage("Missing write permissions to " + 
                  dir.getAbsolutePath() + ". Some features may not work correctly.",
                  errorLoc);
         }
      }
   };

   testDir(userConfigDir(user, homeDir), ERROR_LOCATION);
   testDir(userDataDir(user, homeDir), ERROR_LOCATION);

   // the session always writes its logs beneath the data directory (the log
   // location is forced in SessionMain); an unwritable log directory made
   // startup fail with no visible error (https://github.com/rstudio/rstudio/issues/18179)
   testDir(userDataDir(user, homeDir).completePath("log"), ERROR_LOCATION);
#endif
}

namespace {

// the temporary directory standing in for the user data directory, if any
FilePath s_temporaryUserDataDir;

} // anonymous namespace

bool isUserDataDirTemporary()
{
   // the redirect points the user data directory at the temporary one through
   // RSTUDIO_DATA_HOME, so it lasts as long as that does (e.g. a test
   // restoring the environment ends it)
   return !s_temporaryUserDataDir.isEmpty() &&
          userDataDir().getAbsolutePath() == s_temporaryUserDataDir.getAbsolutePath();
}

#ifndef _WIN32

Error checkDirectoryWritable(const FilePath& dir)
{
   Error error = dir.ensureDirectory();
   if (error)
      return error;

   // create a file rather than inspecting permission bits, so that a read-only
   // file system or an exhausted quota is caught too. this runs before logging
   // is set up, so leave reporting the error to the caller
   FilePath probe = dir.completePath(".write-test-" + core::system::generateShortenedUuid());
   error = writeStringToFile(
      probe,
      "rstudio",
      string_utils::LineEndingPassthrough,
      true,   // truncate
      0,      // maxOpenRetrySeconds
      false); // logError
   if (error)
   {
      probe.removeIfExists();
      return error;
   }

   return probe.remove();
}

Error temporaryUserDataDir(FilePath* pDir)
{
   FilePath tempFile;
   Error error = FilePath::tempFilePath(tempFile);
   if (error)
      return error;

   FilePath dir = tempFile.getParent().completeChildPath("rstudio-data-" + username());
   std::string path = dir.getAbsolutePath();
   if (::mkdir(path.c_str(), 0700) != 0 && errno != EEXIST)
   {
      error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", path);
      return error;
   }

   // the temporary directory is often shared with other users, so don't
   // accept a directory (or a symlink to one) that somebody else created
   struct stat info;
   if (::lstat(path.c_str(), &info) != 0)
   {
      error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", path);
      return error;
   }

   if (!S_ISDIR(info.st_mode) || info.st_uid != ::geteuid())
   {
      error = systemError(
         boost::system::errc::permission_denied,
         "Not a directory owned by the current user",
         ERROR_LOCATION);
      error.addProperty("path", path);
      return error;
   }

   if ((info.st_mode & 077) != 0 && ::chmod(path.c_str(), 0700) != 0)
   {
      error = systemError(errno, ERROR_LOCATION);
      error.addProperty("path", path);
      return error;
   }

   *pDir = dir;
   return Success();
}

Error redirectUnwritableUserDataDir(FilePath* pTemporaryDir, Error* pTemporaryDirError)
{
   Error dataDirError = checkDirectoryWritable(userDataDir());
   if (!dataDirError)
      return Success();

   FilePath temporaryDir;
   Error error = temporaryUserDataDir(&temporaryDir);
   if (!error)
      error = checkDirectoryWritable(temporaryDir);
   if (error)
   {
      *pTemporaryDirError = error;
      return dataDirError;
   }

   setenv("RSTUDIO_DATA_HOME", temporaryDir.getAbsolutePath());
   s_temporaryUserDataDir = temporaryDir;

   *pTemporaryDir = temporaryDir;
   return dataDirError;
}

#endif

FilePath systemConfigDir()
{
   return resolveXdgPath(
         "RSTUDIO_CONFIG_DIR",
         "XDG_CONFIG_DIRS",
#ifdef _WIN32
         FOLDERID_ProgramData,
         "FOLDERID_ProgramData",
#endif
         "/etc",
         boost::none,  // no specific user
         boost::none   // no home folder resolution
   );
}

FilePath systemConfigFile(const std::string& filename)
{
   return resolveXdgPath(
         "RSTUDIO_CONFIG_DIR",
         "XDG_CONFIG_DIRS",
#ifdef _WIN32
         FOLDERID_ProgramData,
         "FOLDERID_ProgramData",
#endif
         "/etc",
         boost::none,
         boost::none,
         filename);
}

FilePath findSystemConfigFile(const std::string& context, const std::string& filename)
{
   FilePath configFile = systemConfigFile(filename);
   if (configFile.exists())
   {
      // We found the file, so just say where we found it
      rstudio::core::log::logInfoMessage("Reading " + context + " from '" +
            configFile.getAbsolutePath() + "' " + logEnvInfo());
   }
   else
   {
      if (getenv("RSTUDIO_CONFIG_DIR").empty())
      {
         if (getenv("XDG_CONFIG_DIRS").empty())
         {
            // No env vars so just say we didn't find the file at its default location
            rstudio::core::log::logInfoMessage("No " + context + " found at " +
                  configFile.getAbsolutePath());
         }
         else
         {
            // XDG_CONFIG_DIRS was set, so emit the search path we used
            rstudio::core::log::logInfoMessage("No " + context + " '" + filename + "' "
                  "found in XDG_CONFIG_DIRS, expected in an 'rstudio' folder in one of "
                  "'" + getenv("XDG_CONFIG_DIRS") + "'");
         }
      }
      else
      {
         // RSTUDIO_CONFIG_DIR was set, so emit where we expected the file to be
         rstudio::core::log::logInfoMessage("No " + context + " found in RSTUDIO_CONFIG_DIR, "
               "expected at '" + configFile.getAbsolutePath() + "'");
      }
   }
   return configFile;
}

FilePath findSystemConfigDirectory(const std::string& context, const std::string& dirName)
{
   FilePath configDir = systemConfigDir().completePath(dirName);
   if (configDir.exists())
   {
      // We found the directory, so just say where we found it
      rstudio::core::log::logInfoMessage("Reading " + context + " from '" +
            configDir.getAbsolutePath() + "' " + logEnvInfo());
   }
   else
   {
      if (getenv("RSTUDIO_CONFIG_DIR").empty())
      {
         if (getenv("XDG_CONFIG_DIRS").empty())
         {
            // No env vars so just say we didn't find the directory at its default location
            rstudio::core::log::logInfoMessage("No " + context + " found at " +
                  configDir.getAbsolutePath());
         }
         else
         {
            // XDG_CONFIG_DIRS was set, so emit the search path we used
            rstudio::core::log::logInfoMessage("No " + context + " '" + dirName + "' "
                  "found in XDG_CONFIG_DIRS, expected in an 'rstudio' folder in one of "
                  "'" + getenv("XDG_CONFIG_DIRS") + "'");
         }
      }
      else
      {
         // RSTUDIO_CONFIG_DIR was set, so emit where we expected the directory to be
         rstudio::core::log::logInfoMessage("No " + context + " found in RSTUDIO_CONFIG_DIR, "
               "expected at '" + configDir.getAbsolutePath() + "'");
      }
   }
   return configDir;
}

void forwardXdgEnvVars(Options *pEnvironment)
{
   // forward relevant XDG environment variables (i.e. all those we respect above)
   core::system::forwardEnvVars({"RSTUDIO_CONFIG_HOME", "RSTUDIO_CONFIG_DIR",
                                 "RSTUDIO_DATA_HOME",   "RSTUDIO_DATA_DIR",
                                 "XDG_CONFIG_HOME",     "XDG_CONFIG_DIRS",
                                 "XDG_DATA_HOME",       "XDG_DATA_DIRS",
                                 "XDG_STATE_HOME"},
                                pEnvironment);
}


} // namespace xdg
} // namespace system
} // namespace core
} // namespace rstudio
