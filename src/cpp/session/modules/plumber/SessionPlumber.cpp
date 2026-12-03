/*
 * SessionPlumber.cpp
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

#include "SessionPlumber.hpp"

#include <core/Algorithm.hpp>
#include <shared_core/Error.hpp>
#include <core/Exec.hpp>
#include <core/FileSerializer.hpp>
#include <core/YamlUtil.hpp>

#include <boost/algorithm/string/predicate.hpp>

#include <yaml-cpp/yaml.h>

#include <r/RExec.hpp>

#include <session/SessionRUtil.hpp>
#include <session/SessionOptions.hpp>
#include <session/SessionModuleContext.hpp>

#define kPlumberApiType "plumber-api"
#define kPlumber2ServerYmlType "plumber2-server-yml"

#define kPlumber2Engine "plumber2"

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace modules {
namespace plumber {

namespace {

// The parts of a _server.yml the IDE reads. 'engine' names the package that
// serves the API; 'routes' is plumber2's list of route files and directories,
// relative to the _server.yml.
struct ServerYml
{
   std::string engine;
   std::vector<std::string> routes;
};

bool isServerYmlFilename(const std::string& filename)
{
   return filename == "_server.yml" || filename == "_server.yaml";
}

bool parseServerYml(const std::string& contents, ServerYml* pServerYml)
{
   try
   {
      YAML::Node node = YAML::Load(contents);
      if (!node.IsMap())
         return false;

      YAML::Node engine = node["engine"];
      if (engine.IsScalar())
         pServerYml->engine = engine.as<std::string>();

      YAML::Node routes = node["routes"];
      if (routes.IsScalar())
      {
         pServerYml->routes.push_back(routes.as<std::string>());
      }
      else if (routes.IsSequence())
      {
         for (const YAML::Node& route : routes)
         {
            if (route.IsScalar())
               pServerYml->routes.push_back(route.as<std::string>());
         }
      }

      return true;
   }
   catch (const YAML::Exception&)
   {
      // a file that is mid-edit is routinely invalid; it just isn't a
      // recognizable _server.yml yet
      return false;
   }
}

bool isPlumber2ServerYml(const ServerYml& serverYml)
{
   return boost::algorithm::iequals(serverYml.engine, kPlumber2Engine);
}

// The _server.yml in 'dir', or an empty path if it has none.
FilePath serverYmlInDir(const FilePath& dir)
{
   for (const char* name : {"_server.yml", "_server.yaml"})
   {
      FilePath serverYml = dir.completeChildPath(name);
      if (serverYml.exists() && !serverYml.isDirectory())
         return serverYml;
   }

   return FilePath();
}

// Whether the plumber2 _server.yml at 'serverYmlPath' lists 'filePath' as a
// route, either by name or through a directory that contains it.
bool serverYmlRoutesFile(const FilePath& serverYmlPath, const FilePath& filePath)
{
   std::string contents;
   Error error = core::readStringFromFile(serverYmlPath, &contents);
   if (error)
   {
      LOG_ERROR(error);
      return false;
   }

   ServerYml serverYml;
   if (!parseServerYml(contents, &serverYml) || !isPlumber2ServerYml(serverYml))
      return false;

   FilePath serverDir = serverYmlPath.getParent();
   for (const std::string& route : serverYml.routes)
   {
      // only files below the _server.yml are deployed with it, so a route
      // pointing elsewhere can't make this the file's API
      FilePath routePath;
      Error routeError = serverDir.completeChildPath(route, routePath);
      if (routeError)
         continue;

      if (filePath.isWithin(routePath))
         return true;
   }

   return false;
}

std::string onDetectPlumberSourceType(boost::shared_ptr<source_database::SourceDocument> pDoc)
{
   if (pDoc->path().empty())
      return std::string();

   FilePath filePath = module_context::resolveAliasedPath(pDoc->path());
   if (!pDoc->isRFile() && !isServerYmlFilename(filePath.getFilename()))
      return std::string();

   switch (getPlumberFileType(filePath, pDoc->contents()))
   {
      case PlumberFileType::PlumberNone:
         return std::string();
      case PlumberFileType::PlumberApi:
         return kPlumberApiType;
      case PlumberFileType::Plumber2ServerYml:
         return kPlumber2ServerYmlType;
   }

   return std::string();
}

FilePath plumberTemplatePath(const std::string& name)
{
   return session::options().rResourcesPath().completeChildPath("templates/plumber/" + name);
}

Error copyTemplateFile(const std::string& templateFileName, const FilePath& target)
{
   FilePath templatePath = plumberTemplatePath(templateFileName);
   Error error = templatePath.copy(target);
   if (!error)
   {
      // account for existing permissions on source template file
      module_context::events().onPermissionsChanged(target);
   }
   return error;
}

Error createPlumberAPI(const json::JsonRpcRequest& request, json::JsonRpcResponse* pResponse)
{
   json::Array result;

   std::string apiName;
   std::string apiDirString;

   Error error = json::readParams(request.params,
                                  &apiName,
                                  &apiDirString);
   if (error)
   {
      LOG_ERROR(error);
      return error;
   }

   FilePath apiDir = module_context::resolveAliasedPath(apiDirString);
   FilePath plumberDir = apiDir.completePath(apiName);

   // if plumberDir exists and is not an empty directory, bail
   if (plumberDir.exists())
   {
      if (!plumberDir.isDirectory())
      {
         pResponse->setError(
                  fileExistsError(ERROR_LOCATION),
                  json::Value("The directory '" + module_context::createAliasedPath(plumberDir) + "' already exists "
                  "and is not a directory"));
         return Success();
      }

      std::vector<FilePath> children;
      error = plumberDir.getChildren(children);
      if (error)
         LOG_ERROR(error);

      if (!children.empty())
      {
         pResponse->setError(
                  fileExistsError(ERROR_LOCATION),
                  json::Value("The directory '" + module_context::createAliasedPath(plumberDir) + "' already exists "
                  "and is not empty"));
         return Success();
      }
   }
   else
   {
      error = plumberDir.ensureDirectory();
      if (error)
      {
         pResponse->setError(error);
         return Success();
      }
   }

   const std::string templateFile = "plumber.R";

   // if file already exists, report that as an error
   FilePath target = plumberDir.completePath(templateFile);
   std::string aliasedPath = module_context::createAliasedPath(plumberDir.completePath(templateFile));
   result.push_back(aliasedPath);
   if (target.exists())
   {
      std::string message = "The file '" + aliasedPath + "' already exists";
      pResponse->setError(
               fileExistsError(ERROR_LOCATION),
               json::Value(message));
      return Success();
   }

   // copy the file
   error = copyTemplateFile(templateFile, target);
   if (error)
   {
      pResponse->setError(error, json::Value("Failed to write '" + module_context::createAliasedPath(target) + "'"));
      return Success();
   }

   pResponse->setResult(result);
   return Success();
}

Error getPlumberPublishInfo(const json::JsonRpcRequest& request, json::JsonRpcResponse* pResponse)
{
   std::string targetPath;
   Error error = json::readParams(request.params, &targetPath);
   if (error)
      return error;

   FilePath apiDir = plumberApiDir(module_context::resolveAliasedPath(targetPath));

   json::Object result;
   result["api_dir"] = module_context::createAliasedPath(apiDir);
   result["publishable"] = isPublishablePlumberApiDir(apiDir);
   pResponse->setResult(result);

   return Success();
}

} // anonymous namespace

PlumberFileType getPlumberFileType(const FilePath& filePath, const std::string& contents)
{
   if (isServerYmlFilename(filePath.getFilename()))
   {
      ServerYml serverYml;
      if (parseServerYml(contents, &serverYml) && isPlumber2ServerYml(serverYml))
         return PlumberFileType::Plumber2ServerYml;

      return PlumberFileType::PlumberNone;
   }

   // If there's an annotation for a plumber filter, API endpoint, or asset, we declare
   // this to be a plumber file. We don't care about details or fully checking syntax, just enough
   // to enable plumber-specific functionality. The second group of tags are the ones only
   // plumber2 has that can make up a route file on their own.
   static const boost::regex rePlumberAnnotation(
         R"(^#\*\s*@(get|put|post|filter|assets|use|delete|head|options|patch|plumber|serializer|parser|preempt|response|tag|apiTitle|apiDescription|apiTOS|apiContact|apiLicense|apiVersion|apiTag)"
         R"(|any|connect|trace|message|statics|redirect|forward|shiny|report|authGuard|datastore)\s)");
   return regex_utils::search(contents, rePlumberAnnotation) ?
          PlumberFileType::PlumberApi : PlumberFileType::PlumberNone;
}

FilePath plumberApiDir(const FilePath& path)
{
   if (path.isDirectory())
      return path;

   // a _server.yml describes the directory it is in, and so does one beside
   // the file, whatever it routes: rsconnect deploys that directory as the API
   FilePath fileDir = path.getParent();
   if (isServerYmlFilename(path.getFilename()) || !serverYmlInDir(fileDir).isEmpty())
      return fileDir;

   // plumber2 route files can live below the _server.yml that lists them; an
   // ancestor only counts if it does list this file, so that an unrelated
   // _server.yml further up doesn't claim it
   FilePath dir = fileDir.getParent();
   while (!dir.isEmpty())
   {
      FilePath serverYml = serverYmlInDir(dir);
      if (!serverYml.isEmpty() && serverYmlRoutesFile(serverYml, path))
         return dir;

      FilePath parent = dir.getParent();
      if (parent == dir)
         break;

      dir = parent;
   }

   return fileDir;
}

bool isPublishablePlumberApiDir(const FilePath& apiDir)
{
   if (!apiDir.isDirectory())
      return false;

   std::vector<FilePath> children;
   Error error = apiDir.getChildren(children);
   if (error)
   {
      LOG_ERROR(error);
      return false;
   }

   // these mirror the root files rsconnect infers the 'api' app mode from,
   // which it matches without regard to case
   static const boost::regex reApiEntrypoint(
         R"(^(?:(?:plumber|entrypoint)\.r|_server\.ya?ml)$)",
         boost::regex::icase);

   for (const FilePath& child : children)
   {
      if (!child.isDirectory() && regex_utils::match(child.getFilename(), reApiEntrypoint))
         return true;
   }

   return false;
}

Error initialize()
{
   using namespace module_context;
   using boost::bind;

   events().onDetectSourceExtendedType.connect(onDetectPlumberSourceType);

   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(registerRpcMethod, "create_plumber_api", createPlumberAPI))
      (bind(registerRpcMethod, "get_plumber_publish_info", getPlumberPublishInfo));

   return initBlock.execute();
}

} // namespace plumber
} // namespace modules
} // namespace session
} // namespace rstudio

