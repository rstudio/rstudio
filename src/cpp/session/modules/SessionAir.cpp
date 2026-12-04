/*
 * SessionAir.cpp
 *
 * Copyright (C) 2025 by Posit Software, PBC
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

#include "SessionAir.hpp"

#include <boost/bind.hpp>

#include <shared_core/json/Json.hpp>
#include <shared_core/FilePath.hpp>

#include <core/Exec.hpp>
#include <core/FileInfo.hpp>
#include <core/FileSerializer.hpp>
#include <core/FileUtils.hpp>
#include <core/system/FileChangeEvent.hpp>

#include <r/RExec.hpp>

#include <session/prefs/UserPrefs.hpp>
#include <session/projects/SessionProjects.hpp>
#include <session/SessionModuleContext.hpp>

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace modules {
namespace air {

namespace {

// Cached path to the air executable, so that the format-on-save path
// can normally invoke air without calling back into R. See #17750.
//
// Note that the cache intentionally does not track 'rstudio.air.version',
// the PATH, or copies of air installed mid-session; picking up a new
// air binary in those cases may require a restart of RStudio.
FilePath s_airExePath;

void onUserPrefsChanged(const std::string& layer, const std::string& pref)
{
   // Drop the cached path when the formatter configuration changes, so
   // that the next format request re-resolves air from scratch.
   if (pref == kCodeFormatter || pref == kUseAirFormatter)
      s_airExePath = FilePath();
}

FilePath getProjectAirTomlPath()
{
   if (projects::projectContext().hasProject())
   {
      return getAirTomlPath(projects::projectContext().directory());
   }
   else
   {
      return FilePath();
   }
}

void onClientInit()
{
   // Notify client of existing air.toml during client initialization
   FilePath airTomlPath = getProjectAirTomlPath();
   if (airTomlPath.exists())
   {
      FileInfo fileInfo(airTomlPath);
      core::system::FileChangeEvent changeEvent(
         core::system::FileChangeEvent::FileModified,
         fileInfo);
      module_context::enqueFileChangedEvent(changeEvent);
   }
}

} // end anonymous namespace

Error executablePath(FilePath* pExePath)
{
   // Use the cached path if it still exists; the existence check lets us
   // recover automatically if the cached binary has been removed.
   if (!s_airExePath.isEmpty() && s_airExePath.exists())
   {
      *pExePath = s_airExePath;
      return Success();
   }

   std::string exePath;
   Error error = r::exec::RFunction(".rs.air.ensureAvailable").call(&exePath);
   if (error)
      return error;

   s_airExePath = FilePath(exePath);
   *pExePath = s_airExePath;
   return Success();
}

FilePath getAirTomlPath(const FilePath& projectPath)
{
   for (auto&& suffix : { "air.toml", ".air.toml" })
   {
      FilePath airTomlPath = projectPath.completePath(suffix);
      if (airTomlPath.exists())
         return airTomlPath;
   }

   return FilePath();
}

FilePath findAirTomlPath(const core::FilePath& documentPath)
{
   // An untitled document has no path; treat it as living in the active
   // project (if any), so it formats the same way it will once saved there.
   // See #19406.
   if (documentPath.isEmpty())
      return getProjectAirTomlPath();

   // If the document lives within the active project, then first
   // check for air.toml in the project directory.
   if (projects::projectContext().hasProject())
   {
      FilePath projectPath = projects::projectContext().directory();
      if (documentPath.isWithin(projectPath))
      {
         FilePath airPath = getProjectAirTomlPath();
         if (!airPath.isEmpty())
            return airPath;
      }
   }

   // Otherwise, the user might be editing a file that belongs to
   // a different project. Check and see if the document lives in
   // a path that contains an air.toml in a parent directory somewhere.
   //
   // Avoid traversing into or beyond the home directory.
   FilePath parentPath = documentPath.getParent();
   FilePath homePath = module_context::userHomePath();
   FilePath homeParent = homePath.getParent();
   while (true)
   {
      for (auto&& suffix : { "air.toml", ".air.toml" })
      {
         FilePath airPath = parentPath.completePath(suffix);
         if (airPath.exists())
            return airPath;
      }

      if (parentPath.getParent() == homeParent)
         return FilePath();

      auto path = parentPath.getAbsolutePath();

#ifdef _WIN32
      std::replace(path.begin(), path.end(), '\\', '/');
#endif

      auto count = std::count(path.begin(), path.end(), '/');
      if (count <= 2)
         return FilePath();

      parentPath = file_utils::parentForUpwardSearch(parentPath);
      if (parentPath.isEmpty())
         return FilePath();
   }
}

Error writeSynthesizedAirToml(const FilePath& tomlPath)
{
   // Map the user's editor indentation settings onto Air's configuration,
   // so that formatting without a project air.toml still honors them. The
   // line width is deliberately left at Air's default, since margin_column
   // only controls the editor's margin indicator.
   std::string indentStyle = prefs::userPrefs().useSpacesForTab() ? "space" : "tab";

   // Air accepts indent widths in the range [1, 24].
   int indentWidth = prefs::userPrefs().numSpacesForTab();
   indentWidth = std::max(1, std::min(indentWidth, 24));

   std::string contents =
      "[format]\n"
      "indent-style = \"" + indentStyle + "\"\n"
      "indent-width = " + std::to_string(indentWidth) + "\n";

   return writeStringToFile(tomlPath, contents);
}

core::Error initialize()
{
   using boost::bind;
   using namespace module_context;

   // Subscribe to client init event to notify client of existing air.toml
   events().onClientInit.connect(onClientInit);

   prefs::userPrefs().onChanged.connect(onUserPrefsChanged);

   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(sourceModuleRFile, "SessionAir.R"));
   return initBlock.execute();
}

} // end namespace air
} // end namespace modules
} // end namespace session
} // end namespace rstudio
