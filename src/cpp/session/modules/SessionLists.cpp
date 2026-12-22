/*
 * SessionLists.cpp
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


#include "SessionLists.hpp"

#include <map>
#include <set>
#include <sstream>

#include <boost/utility.hpp>
#include <boost/bind/bind.hpp>

#include <core/Exec.hpp>
#include <core/FileSerializer.hpp>
#include <core/collection/MruList.hpp>

#include <session/SessionModuleContext.hpp>
#include <session/SessionOptions.hpp>

using namespace rstudio::core;
using namespace boost::placeholders;

namespace rstudio {
namespace session {
namespace modules {
namespace lists {

namespace {

using namespace collection;

// list names
const char * const kFileMru = "file_mru";
const char * const kProjectMru = kProjectMruList;
const char * const kProjectNameMru = kProjectNameMruList;
const char * const kHelpHistory = "help_history_links";
const char * const kUserDictionary = "user_dictionary";
const char * const kPlotPublishMru = "plot_publish_mru";
const char * const kCommandPaletteMru = "command_palette_mru";

// path to lists dir
FilePath s_listsPath;

// When normalizeProjectMru() rewrites the project_name_mru file at startup,
// the file watcher would otherwise fire a kListChanged event carrying the
// same contents the client already received via allListsAsJson(). This holds
// the path whose next change event should be suppressed.
FilePath s_suppressNextChange;

// registered lists
typedef std::map<std::string, std::size_t> Lists;
Lists s_lists;

// lookup list size (0 for an unknown list)
std::size_t listSize(const char* const name)
{
   Lists::const_iterator pos = s_lists.find(name);
   if (pos != s_lists.end())
      return pos->second;
   else
      return 0;
}


FilePath listPath(const std::string& name)
{
   return s_listsPath.completePath(name);
}

Error readList(const std::string& name,
               boost::shared_ptr<MruList>* pList)
{
   // lookup list size (also serves as a validation of list name)
   std::size_t size = listSize(name.c_str());
   if (size == 0)
   {
      Error error = systemError(boost::system::errc::invalid_argument,
                                ERROR_LOCATION);
      error.addProperty("name", name);
      return error;
   }

   // read the list from disk
   if (name == kProjectNameMru)
      // project name list stores the optional project display name after separator character
      pList->reset(new MruList(listPath(name), size, kProjectNameSepChar));
   else
      pList->reset(new MruList(listPath(name), size));
   return (*pList)->initialize();
}

json::Array listToJson(const std::list<std::string>& list)
{
   json::Array jsonArray;
   for (const std::string& val : list)
   {
      jsonArray.push_back(val);
   }
   return jsonArray;
}

Error migrateLegacyProjectMru()
{
   // copy the legacy project mru list to the new list to prevent loss on RStudio upgrade
   FilePath legacyProjectMru = listPath(kProjectMru);
   FilePath newProjectMru = listPath(kProjectNameMru);
   if (legacyProjectMru.exists() && !newProjectMru.exists())
   {
      std::list<std::string> legacyList;
      Error error = readCollectionFromFile<std::list<std::string>>(legacyProjectMru, &legacyList, parseString);
      if (error)
      {
         // can't read the legacy list, just delete it and move on
         LOG_ERROR(error);
         legacyProjectMru.remove();
      }
      else
      {
         LOG_INFO_MESSAGE("Migrating legacy project MRU list to new project MRU list");
         error = writeCollectionToFile<std::list<std::string>>(newProjectMru, legacyList, stringifyString);
         if (error)
         {
            return error;
         }
      }
   }
   return Success();
}

std::string removeCustomProjectName(const std::string& str)
{
   std::size_t pos = str.find(kProjectNameSepChar);
   if (pos != std::string::npos)
      return str.substr(0, pos);
   else
      return str;
}

// File-local wrappers for the detail helpers. These pull the home path
// from module_context so callers in this file don't need to thread it
// through. The tested overloads in detail:: take an explicit homePath.

std::string storedProjectMruEntry(const std::string& entry)
{
   return detail::storedProjectMruEntry(
      entry,
      module_context::userHomePath(),
      options().programMode() == kSessionProgramModeServer);
}

std::string aliasProjectMruEntry(const std::string& entry)
{
   return detail::aliasProjectMruEntry(entry, module_context::userHomePath());
}

// Serialize a named list's contents to JSON, aliasing project_name_mru paths
// so the client sees ~ form when paths are within the user's home directory.
// Other lists pass through unchanged.
json::Array listContentsToJson(const std::string& name,
                               const std::list<std::string>& contents)
{
   if (name != kProjectNameMru)
      return listToJson(contents);

   json::Array jsonArray;
   for (const std::string& val : contents)
      jsonArray.push_back(aliasProjectMruEntry(val));
   return jsonArray;
}

Error syncLegacyProjectMru()
{
   // read the current project mru list (project_name_mru)
   boost::shared_ptr<MruList> list;
   Error error = readList(kProjectNameMru, &list);
   if (error)
      return error;

   // write out the legacy list (project_mru) without the custom names
   error = writeCollectionToFile<std::list<std::string>>(listPath(kProjectMru),
                                                         list->contents(),
                                                         removeCustomProjectName);
   if (error)
      return error;

   return Success();
}

// Convert the entries of the on-disk project_name_mru file to the form this
// session stores (see detail::storedProjectMruEntry), and drop the duplicates
// that resulted from the same project being recorded under both aliased and
// absolute representations (see rstudio/rstudio#17225). New additions are
// stored in the same form by storedProjectMruEntry on the RPC path.
Error normalizeProjectMru()
{
   FilePath mruPath = listPath(kProjectNameMru);
   if (!mruPath.exists())
      return Success();

   std::list<std::string> entries;
   Error error = readCollectionFromFile<std::list<std::string>>(
      mruPath, &entries, parseString);
   if (error)
      return error;

   std::list<std::string> normalized;
   std::set<std::string> seenPaths;
   bool changed = false;
   for (const std::string& entry : entries)
   {
      std::string stored = storedProjectMruEntry(entry);
      if (stored != entry)
         changed = true;

      // Dedupe by the stored path; storedProjectMruEntry gives aliased,
      // absolute and differently separated forms of a path the same
      // spelling, so a string match here collapses the duplicates that
      // motivated this pass.
      std::string path = detail::splitProjectMruEntry(stored).first;
      if (!seenPaths.insert(path).second)
      {
         changed = true;
         continue;
      }
      normalized.push_back(stored);
   }

   if (!changed)
      return Success();

   LOG_INFO_MESSAGE("Normalizing project MRU list");

   // Suppress the kListChanged event that would otherwise fire from the
   // monitor as a result of this rewrite; the contents we'd send are
   // identical to what the client receives via allListsAsJson() on init.
   s_suppressNextChange = mruPath;

   error = writeCollectionToFile<std::list<std::string>>(mruPath, normalized, stringifyString);
   if (error)
   {
      // clear the suppression flag so a subsequent legitimate change
      // is not eaten
      s_suppressNextChange = FilePath();
      return error;
   }

   return Success();
}

void onListsFileChanged(const core::system::FileChangeEvent& fileChange)
{
   // ignore if deleted
   if (fileChange.type() == core::system::FileChangeEvent::FileRemoved)
      return;

   // ignore if it is the lists directory
   if (fileChange.fileInfo().absolutePath() == s_listsPath.getAbsolutePath())
      return;

   // get the name of the list
   FilePath filePath(fileChange.fileInfo().absolutePath());
   std::string name = filePath.getFilename();

   // ignore files that aren't registered lists (e.g. .DS_Store, or a list
   // known only to another version of RStudio)
   if (listSize(name.c_str()) == 0)
      return;

   // swallow the single change event triggered by normalizeProjectMru()
   if (!s_suppressNextChange.isEmpty() && filePath == s_suppressNextChange)
   {
      s_suppressNextChange = FilePath();
      return;
   }

   // ignore changes to the legacy project_mru file; we write to it whenever project_name_mru is
   // written, but never read it; it's kept updated so user doesn't lose their Projects MRU if
   // they downgrade to an older version of RStudio
   if (name == kProjectMru)
      return;

   // when the project_name_mru file is changed, we also update the legacy project_mru file
   if (name == kProjectNameMru)
   {
      Error error = syncLegacyProjectMru();
      if (error)
         LOG_ERROR(error);
   }

   // read it
   boost::shared_ptr<MruList> list;
   Error error = readList(name, &list);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   json::Object eventJson;
   eventJson["name"] = name;
   eventJson["list"] = listContentsToJson(name, list->contents());

   ClientEvent event(client_events::kListChanged, eventJson);
   module_context::enqueClientEvent(event);
}

bool isListNameValid(const std::string& name)
{
   return listSize(name.c_str()) > 0;
}

Error getListName(const json::JsonRpcRequest& request, std::string* pName)
{
   Error error = json::readParam(request.params, 0, pName);
   if (error)
      return error;

   if (!isListNameValid(*pName))
      return Error(json::errc::ParamInvalid, ERROR_LOCATION);
   else
      return Success();
}


Error getListNameAndContents(const json::JsonRpcRequest& request,
                             std::string* pName,
                             boost::shared_ptr<MruList>* pList)
{
   Error error = getListName(request, pName);
   if (error)
      return error;

   return readList(*pName, pList);
}


Error listGet(const json::JsonRpcRequest& request,
              json::JsonRpcResponse* pResponse)
{
   std::string name;
   boost::shared_ptr<MruList> list;
   Error error = getListNameAndContents(request, &name, &list);
   if (error)
      return error;

   pResponse->setResult(listContentsToJson(name, list->contents()));

   return Success();
}

Error listSetContents(const json::JsonRpcRequest& request,
                      json::JsonRpcResponse* pResponse)
{
   std::string name;
   json::Array jsonList;
   Error error = json::readParams(request.params, &name, &jsonList);
   if (error)
      return error;

   bool isProjectMru = (name == kProjectNameMru);

   std::list<std::string> list;
   std::set<std::string> seenPaths;
   for (const json::Value& val : jsonList)
   {
      if (!json::isType<std::string>(val))
      {
         BOOST_ASSERT(false);
         continue;
      }

      std::string entry = val.getString();
      if (isProjectMru)
      {
         // canonicalize, then drop any later entries that resolve to the
         // same project path -- mirrors the dedup pass in normalizeProjectMru
         // so callers can't reintroduce the duplicates from #17225 through
         // this RPC path
         entry = storedProjectMruEntry(entry);
         std::string path = detail::splitProjectMruEntry(entry).first;
         if (!seenPaths.insert(path).second)
            continue;
      }
      list.push_back(entry);
   }

   return writeCollectionToFile<std::list<std::string> >(listPath(name), list, stringifyString);
}

Error listInsertItem(bool prepend,
                     const json::JsonRpcRequest& request,
                     json::JsonRpcResponse* pResponse)
{
   // get params and other context
   std::string name, value;
   boost::shared_ptr<MruList> list;
   Error error = getListNameAndContents(request, &name, &list);
   if (error)
      return error;
   error = json::readParam(request.params, 1, &value);
   if (error)
      return error;

   // each project path has a single stored spelling, so that aliased and
   // non-aliased forms of the same path don't produce duplicate entries --
   // see rstudio/rstudio#17225
   if (name == kProjectNameMru)
      value = storedProjectMruEntry(value);

   // do the insert
   if (prepend)
      list->prepend(value);
   else
      list->append(value);

   return Success();
}


Error listPrependItem(const json::JsonRpcRequest& request,
                      json::JsonRpcResponse* pResponse)
{
   return listInsertItem(true, request, pResponse);
}


Error listAppendItem(const json::JsonRpcRequest& request,
                     json::JsonRpcResponse* pResponse)
{
   return listInsertItem(false, request, pResponse);
}

/**
 * Update the extra data on a list entry without changing its list position.
 */
Error listUpdateItemExtraData(const json::JsonRpcRequest& request,
                              json::JsonRpcResponse* pResponse)
{
   std::string name, value;
   boost::shared_ptr<MruList> list;
   Error error = getListNameAndContents(request, &name, &list);
   if (error)
      return error;
   error = json::readParam(request.params, 1, &value);
   if (error)
      return error;

   // match the stored spelling of the path (see storedProjectMruEntry)
   if (name == kProjectNameMru)
      value = storedProjectMruEntry(value);

   list->updateExtraData(value);

   return Success();
}


Error listRemoveItem(const json::JsonRpcRequest& request,
                     json::JsonRpcResponse* pResponse)
{
   // get list name and contents
   std::string name;
   boost::shared_ptr<MruList> list;
   Error error = getListNameAndContents(request, &name, &list);
   if (error)
      return error;

   // get value to remove
   std::string value;
   error = json::readParam(request.params, 1, &value);
   if (error)
      return error;

   // match the stored spelling of the path (see storedProjectMruEntry)
   if (name == kProjectNameMru)
      value = storedProjectMruEntry(value);

   // remove it
   list->remove(value);

   return Success();
}

Error clearListByName(const std::string& listName)
{
   if (!isListNameValid(listName))
      return Error(json::errc::ParamInvalid, ERROR_LOCATION);

   boost::shared_ptr<MruList> list;
   Error error = readList(listName, &list);
   if (error)
      return error;
   list->clear();

   return Success();
}

Error listClear(const json::JsonRpcRequest& request,
                json::JsonRpcResponse* pResponse)
{
   // which list
   std::string name;
   boost::shared_ptr<MruList> list;
   Error error = getListNameAndContents(request, &name, &list);
   if (error)
      return error;

   // clear list
   list->clear();

   // when clearing the project_name_mru, also clear the legacy project_mru
   if (name == kProjectNameMru)
   {
      error = clearListByName(kProjectMru);
      if (error)
         return error;
   }
   return Success();
}

} // anonymous namespace


namespace detail {

std::pair<std::string, std::string> splitProjectMruEntry(const std::string& entry)
{
   std::size_t pos = entry.find(kProjectNameSepChar);
   if (pos == std::string::npos)
      return std::make_pair(entry, std::string());
   return std::make_pair(entry.substr(0, pos), entry.substr(pos + 1));
}

std::string joinProjectMruEntry(const std::string& path, const std::string& name)
{
   if (name.empty())
      return path;
   return path + kProjectNameSepChar + name;
}

std::string canonicalizeProjectMruEntry(const std::string& entry,
                                        const FilePath& homePath)
{
   auto parts = splitProjectMruEntry(entry);
   if (parts.first.empty())
      return entry;

   // Resolve aliased paths against the supplied home path; treat any
   // other input as already absolute (or relative-to-cwd, which the
   // MRU path should never be in practice).
   FilePath resolved = FilePath::isAliasedPath(parts.first)
      ? FilePath::resolveAliasedPath(parts.first, homePath)
      : FilePath(parts.first);

   // getLexicallyNormalPath() returns the generic (forward-slash) form
   // on all platforms and collapses .. components, so the result is
   // invariant under Windows native vs. generic separator differences.
   std::string canonical = resolved.getLexicallyNormalPath();
   return joinProjectMruEntry(canonical, parts.second);
}

std::string storedProjectMruEntry(const std::string& entry,
                                  const FilePath& homePath,
                                  bool serverMode)
{
   std::string canonical = canonicalizeProjectMruEntry(entry, homePath);
   return serverMode ? aliasProjectMruEntry(canonical, homePath) : canonical;
}

std::string aliasProjectMruEntry(const std::string& entry,
                                 const FilePath& homePath)
{
   auto parts = splitProjectMruEntry(entry);
   if (parts.first.empty() || FilePath::isAliasedPath(parts.first))
      return entry;
   std::string aliasedPath =
      FilePath::createAliasedPath(FilePath(parts.first), homePath);
   return joinProjectMruEntry(aliasedPath, parts.second);
}

} // namespace detail


json::Object allListsAsJson()
{
   json::Object allListsJson;
   for (Lists::const_iterator it = s_lists.begin(); it != s_lists.end(); ++it)
   {
      boost::shared_ptr<MruList> list;
      Error error = readList(it->first, &list);
      if (error)
         LOG_ERROR(error);

      allListsJson[it->first] = listContentsToJson(it->first, list->contents());
   }

   return allListsJson;
}

Error initialize()
{
   // register lists / max sizes
   s_lists[kFileMru] = 15;
   s_lists[kProjectMru] = 15; // legacy, kept in sync with kProjectNameMru
   s_lists[kProjectNameMru] = 15;
   s_lists[kHelpHistory] = 15;
   s_lists[kPlotPublishMru] = 15;
   s_lists[kCommandPaletteMru] = 10;
   s_lists[kUserDictionary] = 10000;

   // monitor the lists directory
   s_listsPath = module_context::registerMonitoredUserScratchDir(
                                                      kListsPath,
                                                      onListsFileChanged);

   // these tidy up the project MRU; if they fail, the list is only left in
   // its older form, so don't let that prevent the session from starting
   Error error = migrateLegacyProjectMru();
   if (error)
      LOG_ERROR(error);

   error = normalizeProjectMru();
   if (error)
      LOG_ERROR(error);

   using boost::bind;
   using namespace module_context;
   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(registerRpcMethod, "list_get", listGet))
      (bind(registerRpcMethod, "list_set_contents", listSetContents))
      (bind(registerRpcMethod, "list_prepend_item", listPrependItem))
      (bind(registerRpcMethod, "list_append_item", listAppendItem))
      (bind(registerRpcMethod, "list_remove_item", listRemoveItem))
      (bind(registerRpcMethod, "list_update_extra", listUpdateItemExtraData))
      (bind(registerRpcMethod, "list_clear", listClear));
   return initBlock.execute();
}



} // namespace lists
} // namespace modules
} // namespace session
} // namespace rstudio

