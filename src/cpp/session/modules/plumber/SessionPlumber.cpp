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
#define kPlumber2ApiType "plumber2-api"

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
      // regular files only: the file is read while the editor sets up its
      // Publish button, and opening e.g. a FIFO would block the session
      FilePath serverYml = dir.completeChildPath(name);
      if (serverYml.isRegularFile())
         return serverYml;
   }

   return FilePath();
}

// Whether 'path' is a _server.yml: by its name or, on a volume that ignores
// case, by another spelling of the name of the one its directory has.
bool isServerYmlPath(const FilePath& path)
{
   std::string filename = path.getFilename();
   if (isServerYmlFilename(filename))
      return true;

   if (!boost::algorithm::iequals(filename, "_server.yml") &&
       !boost::algorithm::iequals(filename, "_server.yaml"))
   {
      return false;
   }

   FilePath serverYml = serverYmlInDir(path.getParent());
   return !serverYml.isEmpty() && serverYml.isEquivalentTo(path);
}

// Whether 'filePath', a file below 'serverDir', is the route 'routePath' or
// is inside it.
bool routeCoversFile(const FilePath& routePath, const FilePath& filePath, const FilePath& serverDir)
{
   if (filePath.isWithin(routePath))
      return true;

   // The file can have been opened by another spelling of its path than the
   // _server.yml uses: in another case, on a volume that ignores case, or
   // through a link. The file and its directories up to the _server.yml's
   // are then compared with the route by what they are, not how they are
   // spelled.
   if (!routePath.exists())
      return false;

   FilePath candidate = filePath;
   while (!candidate.isEmpty() && candidate != serverDir)
   {
      if (candidate.isEquivalentTo(routePath))
         return true;

      FilePath parent = candidate.getParent();
      if (parent == candidate)
         break;

      candidate = parent;
   }

   // A link to a file inside the route, or to a directory inside it, is none
   // of those: it is what the file resolves to that the route then contains.
   if (!filePath.exists())
      return false;

   FilePath resolvedFile(filePath.getCanonicalPath());
   FilePath resolvedRoute(routePath.getCanonicalPath());
   return resolvedFile.isWithin(resolvedRoute);
}

// Whether the plumber2 _server.yml at 'serverYmlPath' lists 'filePath' as a
// route, either by name or through a directory that contains it.
Error serverYmlRoutesFile(const FilePath& serverYmlPath, const FilePath& filePath, bool* pRoutesFile)
{
   *pRoutesFile = false;

   std::string contents;
   Error error = core::readStringFromFile(serverYmlPath, &contents);
   if (error)
      return error;

   ServerYml serverYml;
   if (!parseServerYml(contents, &serverYml) || !isPlumber2ServerYml(serverYml))
      return Success();

   FilePath serverDir = serverYmlPath.getParent();
   for (const std::string& route : serverYml.routes)
   {
      // only files below the _server.yml are deployed with it, so a route
      // pointing elsewhere can't make this the file's API
      FilePath routePath;
      Error routeError = serverDir.completeChildPath(route, routePath);
      if (routeError)
         continue;

      if (routeCoversFile(routePath, filePath, serverDir))
      {
         *pRoutesFile = true;
         break;
      }
   }

   return Success();
}

std::string onDetectPlumberSourceType(boost::shared_ptr<source_database::SourceDocument> pDoc)
{
   if (pDoc->path().empty())
      return std::string();

   FilePath filePath = module_context::resolveAliasedPath(pDoc->path());
   if (!pDoc->isRFile() && !isServerYmlPath(filePath))
      return std::string();

   switch (getPlumberFileType(filePath, pDoc->contents()))
   {
      case PlumberFileType::PlumberNone:
         return std::string();
      case PlumberFileType::PlumberApi:
         return kPlumberApiType;
      case PlumberFileType::Plumber2Api:
         return kPlumber2ApiType;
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

   // the answer says what a directory holds, so it is subject to the same
   // restriction as listing that directory
   FilePath path = module_context::resolveAliasedPath(targetPath);
   if (!module_context::isPathViewAllowed(path))
      return Error(json::errc::DirectoryViewListingProhibited, ERROR_LOCATION);

   FilePath apiDir;
   error = plumberApiDir(path, &apiDir);
   if (error)
      return error;

   if (!module_context::isPathViewAllowed(apiDir))
      return Error(json::errc::DirectoryViewListingProhibited, ERROR_LOCATION);

   bool publishable = false;
   error = isPublishablePlumberApiDir(apiDir, &publishable);
   if (error)
      return error;

   json::Object result;
   result["api_dir"] = module_context::createAliasedPath(apiDir);
   result["publishable"] = publishable;
   pResponse->setResult(result);

   return Success();
}

} // anonymous namespace

PlumberFileType getPlumberFileType(const FilePath& filePath, const std::string& contents)
{
   if (isServerYmlPath(filePath))
   {
      ServerYml serverYml;
      if (parseServerYml(contents, &serverYml) && isPlumber2ServerYml(serverYml))
         return PlumberFileType::Plumber2Api;

      return PlumberFileType::PlumberNone;
   }

   // If there's an annotation for a plumber filter, API endpoint, or asset, we declare
   // this to be a plumber file. We don't care about details or fully checking syntax, just enough
   // to enable plumber-specific functionality.
   static const boost::regex rePlumberAnnotation(
         R"(^#\*\s*@(get|put|post|filter|assets|use|delete|head|options|patch|plumber|serializer|parser|preempt|response|tag|apiTitle|apiDescription|apiTOS|apiContact|apiLicense|apiVersion|apiTag)\s)");
   if (regex_utils::search(contents, rePlumberAnnotation))
      return PlumberFileType::PlumberApi;

   // Tags that only plumber2 has and that can make up a route file on their
   // own. Such a file can't be run with plumber, so it is not a PlumberApi.
   static const boost::regex rePlumber2Annotation(
         R"(^#\*\s*@(any|connect|trace|message|statics|redirect|forward|shiny|report|authGuard|datastore)\s)");
   if (regex_utils::search(contents, rePlumber2Annotation))
      return PlumberFileType::Plumber2Api;

   return PlumberFileType::PlumberNone;
}

Error plumberApiDir(const FilePath& path, FilePath* pApiDir)
{
   if (path.isDirectory())
   {
      *pApiDir = path;
      return Success();
   }

   // a classic plumber file, or a route no _server.yml lists: its own
   // directory is deployed, and rsconnect decides what that directory is
   FilePath fileDir = path.getParent();
   *pApiDir = fileDir;
   if (isServerYmlPath(path))
      return Success();

   // a plumber2 route file belongs to the nearest _server.yml that lists it,
   // which can be above the file. A _server.yml that doesn't list the file,
   // beside it or further up, describes some other API.
   FilePath dir = fileDir;
   while (!dir.isEmpty())
   {
      // on a server that restricts directory views, don't offer to publish
      // (and so list the files of) a directory the user can't browse to
      if (!module_context::isPathViewAllowed(dir))
         break;

      FilePath serverYml = serverYmlInDir(dir);
      if (!serverYml.isEmpty())
      {
         // A _server.yml that can't be read may be the one that lists the
         // file. Carrying on would deploy some other directory, or report
         // this one's entrypoint as missing. The client shows only the
         // message, so that is where the path goes.
         bool routesFile = false;
         Error error = serverYmlRoutesFile(serverYml, path, &routesFile);
         if (error)
         {
            return Error(
                  error.getName(),
                  error.getCode(),
                  "Unable to read '" + module_context::createAliasedPath(serverYml) + "': " + error.getMessage(),
                  error,
                  ERROR_LOCATION);
         }

         if (routesFile)
         {
            *pApiDir = dir;
            return Success();
         }
      }

      FilePath parent = dir.getParent();
      if (parent == dir)
         break;

      dir = parent;
   }

   return Success();
}

Error isPublishablePlumberApiDir(const FilePath& apiDir, bool* pPublishable)
{
   *pPublishable = false;

   // a directory that can't be listed may well hold an entrypoint, so that
   // is an error rather than an answer
   std::vector<FilePath> children;
   Error error = apiDir.getChildren(children);
   if (error)
      return error;

   // these mirror the root files rsconnect infers the 'api' app mode from,
   // which it matches without regard to case
   static const boost::regex reApiEntrypoint(
         R"(^(?:(?:plumber|entrypoint)\.r|_server\.ya?ml)$)",
         boost::regex::icase);

   for (const FilePath& child : children)
   {
      // the name is checked first: it costs nothing, where isRegularFile()
      // asks the filesystem about every file in the directory
      if (regex_utils::match(child.getFilename(), reApiEntrypoint) && child.isRegularFile())
      {
         *pPublishable = true;
         break;
      }
   }

   return Success();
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

