/*
 * SessionAsyncCompletions.cpp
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

#undef RSTUDIO_DEBUG_LABEL
#define RSTUDIO_DEBUG_LABEL "pkginfo"

// uncomment to write debug messages to stderr
// #undef RSTUDIO_DEBUG_ENABLED
// #define RSTUDIO_DEBUG_ENABLED 1

#include "SessionAsyncPackageInformation.hpp"

#include <string>
#include <vector>
#include <sstream>

#include <fmt/format.h>

#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>
#include <shared_core/Error.hpp>

#include <core/json/JsonRpc.hpp>

#include <boost/format.hpp>
#include <boost/algorithm/string.hpp>

#include <session/SessionModuleContext.hpp>

#include <core/Macros.hpp>

namespace rstudio {
namespace session {
namespace modules {
namespace r_packages {

using namespace core::r_util;

// static variables
bool AsyncPackageInformationProcess::s_isUpdating_ = false;
bool AsyncPackageInformationProcess::s_updateRequested_ = false;
std::vector<std::string> AsyncPackageInformationProcess::s_pkgsToUpdate_;

using namespace rstudio::core;

class CompleteUpdateOnExit : public boost::noncopyable {

public:

   ~CompleteUpdateOnExit()
   {
      using namespace rstudio::core::r_util;

      // Give empty completions to the packages which weren't updated
      for (std::vector<std::string>::const_iterator it = AsyncPackageInformationProcess::s_pkgsToUpdate_.begin();
           it != AsyncPackageInformationProcess::s_pkgsToUpdate_.end();
           ++it)
      {
         if (!RSourceIndex::hasInformation(*it))
         {
            RSourceIndex::addPackageInformation(*it, PackageInformation());
         }
      }
      
      AsyncPackageInformationProcess::s_pkgsToUpdate_.clear();
      AsyncPackageInformationProcess::s_isUpdating_ = false;
      
      if (AsyncPackageInformationProcess::s_updateRequested_)
      {
         AsyncPackageInformationProcess::s_updateRequested_ = false;
         AsyncPackageInformationProcess::update();
      }
   }

};

std::string packageInformationCommand(const std::vector<std::string>& packages)
{
   // The source index records only valid names; checking again here keeps
   // the command well-formed whatever reaches the unindexed package list.
   std::vector<std::string> args;
   for (const std::string& package : packages)
   {
      if (isValidRPackageName(package))
         args.push_back("'" + package + "'");
   }

   if (args.empty())
      return std::string();

   return ".rs.getPackageInformation(" + core::algorithm::join(args, ",") + ");";
}

namespace {

void fillFormalInfo(const json::Array& formalNamesJson,
                    const json::Array& formalInfoJsonArray,
                    FunctionInformation* pInfo)
{
   for (std::size_t i = 0, n = formalNamesJson.getSize(); i < n; ++i)
   {
      std::string formalName = formalNamesJson[i].getString();
      FormalInformation info(formalName);
      
      const json::Array& formalInfoJson = formalInfoJsonArray[i].getArray();
      
      bool hasDefaultValue = formalInfoJson[0].getInt() != 0;
      bool isMissingnessHandled = formalInfoJson[1].getInt() != 0;
      bool isUsed = formalInfoJson[2].getInt() != 0;
      
      info.setHasDefaultValue(hasDefaultValue);
      info.setMissingnessHandled(isMissingnessHandled);
      info.setIsUsed(isUsed);
      
      pInfo->addFormal(info);
   }
}

bool fillFunctionInfo(const json::Object& functionObjectJson,
                      const std::string& pkgName,
                      std::map<std::string, FunctionInformation>* pInfo)
{
   using namespace core::json;
   
   for (const json::Object::Member& member : functionObjectJson)
   {
      const std::string& functionName = member.getName();
      FunctionInformation info(functionName, pkgName);
      
      const json::Value& valueJson = member.getValue();
      
      json::Array formalNamesJson;
      json::Array formalInfoJson;
      int performsNse = 0;
      int isPrimitive = 0;
      Error error = json::readObject(valueJson.getObject(),
                                     "formal_names", formalNamesJson,
                                     "formal_info",  formalInfoJson,
                                     "performs_nse", performsNse,
                                     "is_primitive", isPrimitive);
      
      if (error)
         LOG_ERROR(error);
      
      info.setPerformsNse(performsNse);
      info.setIsPrimitive(isPrimitive);
      
      fillFormalInfo(formalNamesJson, formalInfoJson, &info);
      
      (*pInfo)[functionName] = info;
   }
   
   return true;
   
}

} // anonymous namespace

void AsyncPackageInformationProcess::onCompleted(int exitStatus)
{
   CompleteUpdateOnExit updateScope;

   DEBUG("* Completed async library lookup");
   std::vector<std::string> splat;

   std::string stdOut = stdOut_.str();

   stdOut_.str(std::string());
   stdOut_.clear();

   if (stdOut == "" || stdOut == "\n")
   {
      DEBUG("- Received empty response");
      return;
   }

   boost::split(splat, stdOut, boost::is_any_of("\n"));

   std::size_t n = splat.size();
   DEBUG("- Received " << n << " lines of response");

   // Each line should be a JSON object with the format:
   //
   // {
   //    "package": <single package name>
   //    "exports": <array of object names in the namespace>,
   //    "types": <array of types (see .rs.acCompletionTypes)>,
   //    "function_info": {big ugly object with function info},
   //    "data" <array of dataset names>
   // }
   for (std::size_t i = 0; i < n; ++i)
   {
      json::Array exportsJson;
      json::Array typesJson;
      json::Object functionInfoJson;
      json::Array datasetsJson;
      
      core::r_util::PackageInformation pkgInfo;

      if (splat[i].empty())
         continue;
      
      // The lines we wish to parse should be prefixed with
      // the code '#!json: '.
      if (!boost::algorithm::starts_with(splat[i], "#!json: "))
         continue;
      
      std::string line = splat[i].substr(::strlen("#!json: "));
      
      json::Value value;
      Error jsonError = value.parse(line);
      if (jsonError)
      {
         LOG_ERROR(jsonError);
         continue;
      }
      
      // Ensure that this parsed as an Object -- this might have parsed as
      // something else if e.g. we got malformed output on load of a package
      if (!json::isType<json::Object>(value))
         continue;
      
      Error error = json::readObject(value.getObject(),
                                     "package", pkgInfo.package,
                                     "exports", exportsJson,
                                     "types", typesJson,
                                     "function_info", functionInfoJson,
                                     "datasets", datasetsJson);

      if (error)
      {
         LOG_ERROR(error);
         continue;
      }

      DEBUG("Adding entry for package: '" << pkgInfo.package << "'");

      if (!exportsJson.toVectorString(pkgInfo.exports))
         LOG_ERROR_MESSAGE("Failed to read JSON 'objects' array to vector");

      if (!typesJson.toVectorInt(pkgInfo.types))
         LOG_ERROR_MESSAGE("Failed to read JSON 'types' array to vector");

      if (!fillFunctionInfo(functionInfoJson, pkgInfo.package, &(pkgInfo.functionInfo)))
         LOG_ERROR_MESSAGE("Failed to read JSON 'functions' object to map");
      
      if (!datasetsJson.toVectorString(pkgInfo.datasets))
         LOG_ERROR_MESSAGE("Failed to read JSON 'data' array to vector");
      
      // Update the index
      core::r_util::RSourceIndex::addPackageInformation(pkgInfo.package, pkgInfo);
   }

}

void AsyncPackageInformationProcess::update()
{
   using namespace rstudio::core::r_util;
   
   s_updateRequested_ = true;
   if (s_isUpdating_)
      return;
   
   s_isUpdating_ = true;
   s_updateRequested_ = false;
   
   s_pkgsToUpdate_ =
      RSourceIndex::getAllUnindexedPackages();
   
   // alias for readability
   const std::vector<std::string>& pkgs = s_pkgsToUpdate_;
   
   DEBUG_BLOCK("")
   {
      if (!pkgs.empty())
      {
         fmt::print(stderr, "Updating packages: {}\n", core::algorithm::join(pkgs, ", "));
      }
   }
   
   std::string finalCmd = packageInformationCommand(pkgs);
   if (finalCmd.empty())
   {
      s_pkgsToUpdate_.clear();
      s_isUpdating_ = false;
      return;
   }

   DEBUG("Running command: '" << finalCmd << "'");
   
   boost::shared_ptr<AsyncPackageInformationProcess> pProcess(
         new AsyncPackageInformationProcess());

   std::vector<core::FilePath> sources;
   FilePath modulesPath = session::options().modulesRSourcePath();
   sources.push_back(modulesPath.completePath("SessionCodeTools.R"));
   sources.push_back(modulesPath.completePath("SessionRCompletions.R"));
   
   pProcess->start(
            finalCmd.c_str(),
            core::FilePath(),
            async_r::R_PROCESS_VANILLA | async_r::R_PROCESS_AUGMENTED,
            sources);
   
}

} // end namespace r_pacakges
} // end namespace modules
} // end namespace session
} // end namespace rstudio
