/*
 * SessionBookdownXRefs.cpp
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

#include "SessionBookdownXRefs.hpp"

#include <algorithm>
#include <functional>

#include <boost/lambda/bind.hpp>

#include <shared_core/FilePath.hpp>
#include <shared_core/Memory.hpp>

#include <core/FileSerializer.hpp>
#include <core/Exec.hpp>

#include <core/system/Process.hpp>

#include <r/RExec.hpp>

#include <session/SessionModuleContext.hpp>
#include <session/IncrementalFileChangeHandler.hpp>


namespace rstudio {
namespace session {

using namespace rstudio::core;

namespace {

const char * const kBaseDir = "baseDir";
const char * const kRefs = "refs";
const char * const kFile = "file";
const char * const kType = "type";
const char * const kId = "id";
const char * const kSuffix = "suffix";
const char * const kTitle = "title";

bool isBookdownRmd(const FileInfo& fileInfo)
{
   FilePath filePath(fileInfo.absolutePath());
   FilePath bookDir = projects::projectContext().buildTargetPath();
   if (bookDir.exists())
      return filePath.isWithin(bookDir) && (filePath.getExtensionLowerCase() == ".rmd");
   else
      return false;
}

std::vector<std::string> bookdownSourceFiles()
{
   std::vector<std::string> files;
   std::string inputDir = projects::projectContext().buildTargetPath().getAbsolutePath();
   Error error = r::exec::RFunction(".rs.bookdown.SourceFiles", inputDir).call(&files);
   if (error)
      LOG_ERROR(error);
   return files;
}


std::string bookRelativePath(const FilePath& rmdFile)
{
   return rmdFile.getRelativePath(projects::projectContext().buildTargetPath());
}

FilePath xrefIndexDirectory()
{
   FilePath xrefsPath = module_context::scopedScratchPath().completeChildPath("bookdown-crossref");
   Error error = xrefsPath.ensureDirectory();
   if (error)
      LOG_ERROR(error);
   return xrefsPath;
}


FilePath xrefIndexFilePath(const std::string& rmdRelativePath)
{
   FilePath indexFilePath = xrefIndexDirectory().completeChildPath(rmdRelativePath + ".xref");
   Error error = indexFilePath.getParent().ensureDirectory();
   if (error)
      LOG_ERROR(error);
   return indexFilePath;
}

FilePath xrefIndexFilePath(const FilePath& rmdFile)
{
   std::string rmdRelativePath = bookRelativePath(rmdFile);
   return xrefIndexFilePath(rmdRelativePath);
}


struct XRefFileIndex
{
   XRefFileIndex() {}
   explicit XRefFileIndex(const std::string& file) : file(file) {}
   std::string file;
   std::vector<std::string> entries;
};

struct XRefIndexEntry
{
   XRefIndexEntry() {}
   XRefIndexEntry(const std::string& file, const std::string& entry)
      : file(file), entry(entry)
   {
   }
   std::string file;
   std::string entry;
};


// The markdown pandoc is given to index a document: the document with each
// rmd code chunk preamble moved *into* its chunk (so pandoc parses it as a
// code block)
std::string xrefIndexInput(const std::string& contents)
{
   std::vector<std::string> lines;
   boost::algorithm::split(lines, contents, boost::algorithm::is_any_of("\r\n"));
   std::vector<std::string> indexLines;
   boost::regex beginChunkRe("^([\\t >]*)(```+\\s*)(\\{[a-zA-Z0-9_]+( *[ ,].*)?\\}\\s*)$");
   for (auto line : lines) {
      boost::smatch matches;
      if (boost::regex_search(line, matches, beginChunkRe))
      {
         indexLines.push_back(matches[1] + matches[2]);
         indexLines.push_back(matches[1] + matches[3]);
      }
      else
      {
         indexLines.push_back(line);
      }
   }
   return boost::algorithm::join(indexLines, "\n");
}

// pandoc arguments which run our custom lua writer to capture the index
std::vector<std::string> xrefIndexPandocArgs()
{
   std::vector<std::string> args;
   args.push_back("--from");
   args.push_back("markdown");
   args.push_back("--to");
   FilePath resPath = session::options().rResourcesPath();
   FilePath xrefLuaPath = resPath.completePath("xref.lua");

   // not utf8ToSystem(): the process launcher takes its arguments as UTF-8
   args.push_back(xrefLuaPath.getAbsolutePath());
   return args;
}

// Reads the index entries out of a completed pandoc run
Error xrefIndexEntries(const core::system::ProcessResult& result,
                       std::vector<std::string>* pEntries)
{
   if (result.exitStatus != EXIT_SUCCESS)
   {
      Error error = systemError(boost::system::errc::state_not_recoverable, result.stdErr, ERROR_LOCATION);
      error.addProperty("exit-status", result.exitStatus);
      return error;
   }

   boost::algorithm::split(*pEntries, result.stdOut, boost::algorithm::is_any_of("\n"));
   return Success();
}

// Indexes a document, waiting for pandoc. Only for a caller that needs the
// index before it can answer; background indexing goes through
// XRefAsyncIndexer, so that it cannot hold up the main thread.
XRefFileIndex indexForDoc(const std::string& file, const std::string& contents)
{
   std::string indexContents = xrefIndexInput(contents);

   // build index
   XRefFileIndex index(file);

   // if we have no lines, bail early
   if (indexContents.empty())
      return index;

   // otherwise, run pandoc w/ custom lua filter to capture index
   core::system::ProcessResult result;
   Error error = module_context::runPandoc(xrefIndexPandocArgs(), indexContents, &result);
   if (!error)
      error = xrefIndexEntries(result, &index.entries);

   if (error)
      LOG_ERROR(error);

   // return the index
   return index;
}

bool writeEntryId(const std::string& id, json::Object* pEntryJson)
{
   std::size_t colonPos = id.find_first_of(':');
   if (colonPos != std::string::npos)
   {
      pEntryJson->operator[](kType) = id.substr(0, colonPos);
      pEntryJson->operator[](kId) = id.substr(colonPos + 1);
      pEntryJson->operator[](kSuffix) = "";
      return true;
   }
   else
   {
      return false;
   }
}


using modules::rmarkdown::bookdown::xrefs::XRefAsyncIndexer;

// the queue behind all background indexing in this module
XRefAsyncIndexer& indexer()
{
   // pandoc runs complete by calling into the indexer, which can happen
   // during shutdown, so it is deliberately never destroyed
   static XRefAsyncIndexer* pInstance = new XRefAsyncIndexer(
      modules::rmarkdown::bookdown::xrefs::runXRefIndexPandoc);
   return *pInstance;
}

// indexer keys, by the index a request updates (see XRefAsyncIndexer::enqueue)
const char* const kSavedIndexKeyPrefix = "saved:";
const char* const kUnsavedIndexKeyPrefix = "unsaved:";

// by absolute path: the book directory, and with it a chapter's relative
// path, can change while a request is pending
std::string savedIndexKey(const FilePath& rmdFile)
{
   return kSavedIndexKeyPrefix + rmdFile.getAbsolutePath();
}

bool isUnsavedIndexKey(const std::string& key)
{
   return boost::algorithm::starts_with(key, kUnsavedIndexKeyPrefix);
}

class XRefUnsavedIndex
{
public:

   const std::map<std::string, XRefFileIndex>& unsavedIndexes(){
      return unsavedFiles_;
   }


   void updateUnsaved(const FileInfo& fileInfo, const std::string& contents, bool dirty)
   {
      if (!dirty)
      {
         removeUnsaved(fileInfo);
         return;
      }

      // the entries we already have for the document stay in use until the
      // new ones arrive
      std::string file = bookRelativePath(toFilePath(fileInfo));
      indexer().enqueue(
         kUnsavedIndexKeyPrefix + file,
         contents,
         XRefAsyncIndexer::Interactive,
         [this, file](const std::vector<std::string>& entries) {
            XRefFileIndex idx(file);
            idx.entries = entries;
            unsavedFiles_[file] = idx;
         });
   }

   void removeUnsaved(const FileInfo& fileInfo)
   {
      std::string file = bookRelativePath(toFilePath(fileInfo));
      std::string key = kUnsavedIndexKeyPrefix + file;
      indexer().cancel([key](const std::string& candidate) { return candidate == key; });
      unsavedFiles_.erase(file);
   }

   void removeAllUnsaved()
   {
      indexer().cancel(isUnsavedIndexKey);
      unsavedFiles_.clear();
   }

private:
   std::map<std::string, XRefFileIndex> unsavedFiles_;
};
XRefUnsavedIndex s_unsavedIndex;

typedef boost::function<bool(const std::string&)> IndexEntryFilter;

std::vector<XRefIndexEntry> indexEntriesForProject(IndexEntryFilter filter)
{
   std::vector<XRefIndexEntry> indexEntries;

   // find out what the docs in the book are
   std::vector<std::string> sourceFiles = bookdownSourceFiles();

   for (std::vector<std::string>::size_type i = 0; i < sourceFiles.size(); i++) {

      // alias source files
      const std::string& sourceFile = sourceFiles[i];

      // prefer unsaved files
      std::vector<std::string> entries;
      auto unsaved = s_unsavedIndex.unsavedIndexes();
      std::map<std::string, XRefFileIndex>::const_iterator it = unsaved.find(sourceFile);
      if (it != unsaved.end())
      {
         entries = it->second.entries;
      }
      // then check the disk based index
      else
      {
         FilePath filePath = xrefIndexFilePath(sourceFile);
         if (filePath.exists())
         {
            Error error = readStringVectorFromFile(filePath, &entries);
            if (error)
               LOG_ERROR(error);
         }
      }

      for (auto entry : entries)
      {
         if (filter(entry))
         {
            XRefIndexEntry indexEntry(sourceFile, entry);
            indexEntries.push_back(indexEntry);
         }
      }
   }

   return indexEntries;
}

std::vector<XRefIndexEntry> indexEntriesForFile(const XRefFileIndex& fileIndex, IndexEntryFilter filter)
{
   std::vector<XRefIndexEntry> indexEntries;
   for (auto entry : fileIndex.entries)
   {
      if (filter(entry))
      {
         XRefIndexEntry indexEntry(fileIndex.file, entry);
         indexEntries.push_back(indexEntry);
      }
   }

   return indexEntries;
}

std::map<std::string,int> readMultiKeys()
{
   std::map<std::string,int> multiKeys;
   FilePath refKeys = projects::projectContext().buildTargetPath().completePath("_book/reference-keys.txt");
   if (refKeys.exists())
   {
      // read the keys
      std::vector<std::string> keys;
      Error error = core::readStringVectorFromFile(refKeys, &keys);
      if (error)
      {
         LOG_ERROR(error);
         return multiKeys;
      }

      // look for keys with a -N suffix
      boost::regex multiRe("^(?:[a-z]+:)?(.*?)(?:-(\\d+))$");
      for (auto key : keys)
      {
         boost::smatch match;
         if (boost::regex_search(key, match, multiRe))
            multiKeys[match[1]] = boost::lexical_cast<int>(match[2]);
      }
   }

   return multiKeys;
}


json::Array indexEntriesToXRefs(const std::vector<XRefIndexEntry>& entries, bool isBookdownProject)
{
   // split out text refs (as a map) and normal entries
   std::map<std::string,std::string> textRefs;
   std::vector<XRefIndexEntry> normalEntries;
   boost::regex textRefRe("^(\\(.*\\))\\s+(.*)$");
   for (auto indexEntry : entries)
   {
      boost::smatch matches;
      if (boost::regex_search(indexEntry.entry, matches, textRefRe))
      {
         textRefs[matches[1]] = matches[2];
      }
      else
      {
         normalEntries.push_back(indexEntry);
      }
   }

   // read in referece-keys.txt so we can detect entries w/ suffixes
   std::map<std::string,int> multiKeys;
   if (isBookdownProject)
      multiKeys = readMultiKeys();

   // turn normal entries into xref json
   json::Array xrefsJson;
   for (auto indexEntry : normalEntries)
   {
      json::Object xrefJson;

      xrefJson[kFile] = indexEntry.file;

      auto entry = indexEntry.entry;
      if (entry.size() > 0)
      {
         bool validEntryId = false;
         std::size_t spacePos = entry.find_first_of(' ');
         if (spacePos != std::string::npos)
         {
            // write the id
            validEntryId = writeEntryId(entry.substr(0, spacePos), &xrefJson);

            // get the title (substitute textref if we have one)
            std::string title = entry.substr(spacePos + 1);

            std::string textrefTitle = textRefs[title];
            if (textrefTitle.length() > 0)
               title = textrefTitle;

            // write the title
            xrefJson[kTitle] = title;
         }
         else
         {
            validEntryId = writeEntryId(entry, &xrefJson);
         }

         // add the entry (suffixed if necessary)
         if (validEntryId)
         {
            // if this key has a suffix then add multiple items w/ suffixes
            std::string id = xrefJson["id"].getString();
            std::map<std::string,int>::const_iterator it = multiKeys.find(id);
            if (it != multiKeys.end() && it->second > 1)
            {
               for (int i=1; i<=it->second; i++)
               {
                  json::Object xrefJsonSuffixed = xrefJson;
                  xrefJsonSuffixed[kSuffix] = "-" + boost::lexical_cast<std::string>(i);
                  xrefsJson.push_back(xrefJsonSuffixed);
               }
            }
            else
            {
               xrefsJson.push_back(xrefJson);
            }
         }
      }
   }

   return xrefsJson;
}


// Queue a chapter on disk for indexing; its index file is written once pandoc
// is done. A chapter that fails to index keeps its old index file, which
// stays older than the chapter and so is retried the next time the project
// is opened.
void indexSavedFile(const FilePath& rmdFile)
{
   FilePath idxFile = xrefIndexFilePath(rmdFile);
   std::string key = savedIndexKey(rmdFile);

   std::string contents;
   Error error = core::readStringFromFile(rmdFile, &contents);
   if (error)
   {
      // not indexed as empty: that would record a chapter we could not read
      // as having no cross references
      LOG_ERROR(error);
      indexer().cancel([key](const std::string& candidate) { return candidate == key; });
      return;
   }

   // the callback recognizes the contents it indexed by their hash, so that a
   // queued chapter's text is held once rather than twice
   std::size_t indexedHash = std::hash<std::string>()(contents);

   indexer().enqueue(
      key,
      contents,
      XRefAsyncIndexer::Background,
      [rmdFile, idxFile, indexedHash](const std::vector<std::string>& entries) {
         if (!rmdFile.exists())
            return;

         std::string current;
         Error error = core::readStringFromFile(rmdFile, &current);
         if (error)
         {
            LOG_ERROR(error);
            return;
         }

         // the chapter was saved again while it was being indexed. Writing
         // these entries would make an out of date index file look current,
         // and the file monitor does not report every such save (one within
         // the same second that keeps the size, for example), so index what
         // the chapter holds now.
         if (std::hash<std::string>()(current) != indexedHash)
         {
            indexSavedFile(rmdFile);
            return;
         }

         error = writeStringVectorToFile(idxFile, entries);
         if (error)
            LOG_ERROR(error);
      });
}

void fileChangeHandler(const core::system::FileChangeEvent& event)
{
   // paths for the rmd file and it's corresponding index file
   FilePath rmdFile = FilePath(event.fileInfo().absolutePath());
   FilePath idxFile = xrefIndexFilePath(FilePath(event.fileInfo().absolutePath()));
   std::string key = savedIndexKey(rmdFile);

   if (event.type() == core::system::FileChangeEvent::FileAdded)
   {
      if (idxFile.exists() && idxFile.getLastWriteTime() > rmdFile.getLastWriteTime())
         return;
   }

   // if this is an add or an update then re-index
   if (event.type() == core::system::FileChangeEvent::FileAdded ||
       event.type() == core::system::FileChangeEvent::FileModified)
   {
      if (rmdFile.exists())
         indexSavedFile(rmdFile);
   }
   // if this is a delete then remove the index
   else if (event.type() == core::system::FileChangeEvent::FileRemoved)
   {
      indexer().cancel([key](const std::string& candidate) { return candidate == key; });

      Error error = idxFile.removeIfExists();
      if (error)
         LOG_ERROR(error);
   }
}

bool isBookdownContext()
{
   return module_context::isBookdownProject() && module_context::isPackageInstalled("bookdown");
}

// Source document events can arrive on the offline thread, which handles
// document saves while R occupies the main thread; the unsaved index and the
// indexer belong to the main thread. Every event is therefore recorded here
// as a snapshot of what it reported, and applied on the main thread in the
// order the events arrived.
struct SourceDocEvent
{
   enum Kind
   {
      Updated,
      Removed,
      AllRemoved
   };

   Kind kind;
   std::string path;
   std::string contents;
   bool dirty;
};

// leaked: the offline thread can still be posting an event while the session
// exits. 's_sourceDocEventsStopped' is guarded by the mutex as well.
boost::mutex& s_sourceDocEventsMutex = core::make_leaked<boost::mutex>();
std::deque<SourceDocEvent>& s_sourceDocEvents = core::make_leaked<std::deque<SourceDocEvent>>();
bool s_sourceDocEventsStopped = false;

void applySourceDocEvents()
{
   std::deque<SourceDocEvent> events;
   LOCK_MUTEX(s_sourceDocEventsMutex)
   {
      events.swap(s_sourceDocEvents);
   }
   END_LOCK_MUTEX

   for (const SourceDocEvent& event : events)
   {
      if (event.kind == SourceDocEvent::AllRemoved)
      {
         s_unsavedIndex.removeAllUnsaved();
         continue;
      }

      FileInfo fileInfo(module_context::resolveAliasedPath(event.path));
      if (!isBookdownRmd(fileInfo))
         continue;

      if (event.kind == SourceDocEvent::Updated)
         s_unsavedIndex.updateUnsaved(fileInfo, event.contents, event.dirty);
      else
         s_unsavedIndex.removeUnsaved(fileInfo);
   }
}

void postSourceDocEvent(const SourceDocEvent& event)
{
   // a replay is already on its way to the main thread if events are waiting
   bool replayScheduled = false;

   LOCK_MUTEX(s_sourceDocEventsMutex)
   {
      if (s_sourceDocEventsStopped)
         return;

      replayScheduled = !s_sourceDocEvents.empty();

      // only the latest event for a document matters, and none of the
      // earlier ones once every document is removed
      if (event.kind == SourceDocEvent::AllRemoved)
      {
         s_sourceDocEvents.clear();
      }
      else
      {
         s_sourceDocEvents.erase(
            std::remove_if(
               s_sourceDocEvents.begin(),
               s_sourceDocEvents.end(),
               [&event](const SourceDocEvent& pending) {
                  return pending.kind != SourceDocEvent::AllRemoved &&
                         pending.path == event.path;
               }),
            s_sourceDocEvents.end());
      }

      s_sourceDocEvents.push_back(event);
   }
   END_LOCK_MUTEX

   // on the main thread, apply this event now, along with any that are
   // still waiting to be replayed there
   if (core::thread::isMainThread())
      applySourceDocEvents();
   else if (!replayScheduled)
      module_context::executeOnMainThread(applySourceDocEvents);
}

// cheap enough for any thread; isBookdownRmd() has the last word when the
// event is applied
bool mayBeBookdownRmd(const std::string& path)
{
   return boost::algorithm::iends_with(path, ".rmd");
}

void onSourceDocUpdated(boost::shared_ptr<source_database::SourceDocument> pDoc)
{
   // ignore documents that cannot be chapters, including those with no path
   if (!mayBeBookdownRmd(pDoc->path()))
      return;

   SourceDocEvent event;
   event.kind = SourceDocEvent::Updated;
   event.path = pDoc->path();
   event.contents = pDoc->contents();
   event.dirty = pDoc->dirty();
   postSourceDocEvent(event);
}

void onSourceDocRemoved(const std::string&, const std::string& path)
{
   // ignore documents that cannot be chapters, including those with no path
   if (!mayBeBookdownRmd(path))
      return;

   SourceDocEvent event;
   event.kind = SourceDocEvent::Removed;
   event.path = path;
   event.dirty = false;
   postSourceDocEvent(event);
}

void onAllSourceDocsRemoved()
{
   SourceDocEvent event;
   event.kind = SourceDocEvent::AllRemoved;
   event.dirty = false;
   postSourceDocEvent(event);
}

void onShutdown(bool)
{
   LOCK_MUTEX(s_sourceDocEventsMutex)
   {
      s_sourceDocEventsStopped = true;
      s_sourceDocEvents.clear();
   }
   END_LOCK_MUTEX

   // reaping a pandoc run starts the next one; without this, one started
   // while the session's children are being terminated would outlive it
   indexer().stop();
}

void onDeferredInit(bool)
{
   if (isBookdownContext())
   {     
      // index docs
      std::vector<boost::shared_ptr<source_database::SourceDocument> > pDocs;
      Error error = source_database::list(&pDocs);
      if (error)
         LOG_ERROR(error);
      std::for_each(pDocs.begin(), pDocs.end(), onSourceDocUpdated);

      // hookup source doc events
      source_database::events().onDocUpdated.connect(onSourceDocUpdated);
      source_database::events().onDocRemoved.connect(onSourceDocRemoved);
      source_database::events().onRemoveAll.connect(onAllSourceDocsRemoved);

      // the file monitor holds callbacks bound to this handler, so it
      // must live as long as the session
      static IncrementalFileChangeHandler fileChangeHandlerInstance(
         isBookdownRmd,
         fileChangeHandler,
         boost::posix_time::seconds(1),
         boost::posix_time::milliseconds(500),
         true
      );
      fileChangeHandlerInstance.subscribeToFileMonitor("Bookdown Cross References");
   }

}

json::Object xrefIndexforProject(IndexEntryFilter filter)
{
   json::Object indexJson;
   indexJson[kBaseDir] = module_context::createAliasedPath(projects::projectContext().buildTargetPath());
   std::vector<XRefIndexEntry> entries = indexEntriesForProject(filter);
   indexJson[kRefs] = indexEntriesToXRefs(entries, true);
   return indexJson;
}

json::Object xrefIndex(const std::string& file, IndexEntryFilter filter)
{
   // resolve path
   FilePath filePath = module_context::resolveAliasedPath(file);

   // result to return
   json::Object indexJson;

   // if this is a bookdown context then send the whole project index
   if (isBookdownContext() && filePath.isWithin(projects::projectContext().buildTargetPath()))
   {
      indexJson = xrefIndexforProject(filter);
   }

   // otherwise just send an index for this file (it will be in the source database)
   else
   {
      indexJson[kBaseDir] = module_context::createAliasedPath(filePath.getParent());

      std::string id;
      source_database::getId(filePath, &id);
      if (!id.empty())
      {
         boost::shared_ptr<source_database::SourceDocument> pDoc(
                  new source_database::SourceDocument());
         Error error = source_database::get(id, pDoc);
         if (error)
         {
            LOG_ERROR(error);
            indexJson[kRefs] = json::Array();
         }
         else
         {
            XRefFileIndex idx = indexForDoc(filePath.getFilename(), pDoc->contents());
            std::vector<XRefIndexEntry> entries = indexEntriesForFile(idx, filter);
            indexJson["refs"] = indexEntriesToXRefs(entries, false);
         }
      }
      else
      {
         indexJson[kRefs] = json::Array();
      }
   }

   return indexJson;
}


Error xrefIndexForFile(const json::JsonRpcRequest& request,
                       json::JsonRpcResponse* pResponse)
{
   // read params
   std::string file;
   Error error = json::readParams(request.params, &file);
   if (error)
      return error;

   // filter that returns all entries
   IndexEntryFilter includeAll = boost::lambda::constant(true);

   // get index and return it
   pResponse->setResult(xrefIndex(file, includeAll));

   return Success();
}

Error xrefForId(const json::JsonRpcRequest& request,
                json::JsonRpcResponse* pResponse)
{
   // read params
   std::string file, id;
   Error error = json::readParams(request.params, &file, &id);
   if (error)
      return error;

   // get index containing just the entry that matches this id
   json::Object indexJson = xrefIndex(file, [id](const std::string& entry) {
      std::string entryId = entry.substr(0, entry.find_first_of(' '));
      if (id == entryId)
      {
         return true;
      }
      else
      {
         // headings also match on just the id part
         entryId = boost::regex_replace(entryId, boost::regex("^h\\d\\:"), "");
         if (id == entryId)
            return true;

         // we can also match after trimming off any provided suffix
         std::string trimmedId = boost::regex_replace(id, boost::regex("-\\d$"), "");
         if (trimmedId == entryId)
            return true;
      }

      return false;
   });

   // if there is more than one item returned it could have been a suffix match,
   // in that case winnow it down to the passed id
   json::Array refsJson = indexJson["refs"].getArray();
   if (refsJson.getSize() > 1)
   {
      for (auto refJsonValue : refsJson)
      {
         json::Object refJson = refJsonValue.getObject();
         boost::format fmt("%1%:%2%%3%");
         std::string refId = boost::str(fmt %
                                        refJson[kType].getString() %
                                        refJson[kId].getString() %
                                        refJson[kSuffix].getString());
         if (refId == id)
         {
            json::Array suffixRefsJson;
            suffixRefsJson.push_back(refJson);
            indexJson["refs"] = suffixRefsJson;
            break;
         }
      }
   }

   // return it
   pResponse->setResult(indexJson);

   return Success();
}

} // anonymous namespace

namespace modules {
namespace rmarkdown {
namespace bookdown {
namespace xrefs {

namespace {

// A pandoc run this long is not going to finish: indexing a chapter takes
// well under a second.
const boost::posix_time::time_duration kIndexTimeout = boost::posix_time::seconds(30);

void onIndexPandocCompleted(const FilePath& inputFile,
                            const XRefAsyncIndexer::RunCompleted& onCompleted,
                            const core::system::ProcessResult& result)
{
   Error error = inputFile.removeIfExists();
   if (error)
      LOG_ERROR(error);

   onCompleted(result);
}

} // anonymous namespace

XRefAsyncIndexer::XRefAsyncIndexer(const Runner& runner)
   : runner_(runner),
     stopped_(false),
     running_(false),
     runId_(0),
     runAbandoned_(false)
{
}

void XRefAsyncIndexer::stop()
{
   stopped_ = true;
   cancel([](const std::string&) { return true; });
}

void XRefAsyncIndexer::enqueue(const std::string& key,
                               const std::string& contents,
                               Priority priority,
                               const Indexed& onIndexed)
{
   if (stopped_)
      return;

   // these contents are already waiting to go into this index (an autosave
   // that changed nothing, for example); starting over would only delay them
   bool queued = std::any_of(
      queue_.begin(),
      queue_.end(),
      [&](const Request& request) { return request.key == key && request.contents == contents; });
   if (queued)
      return;

   // any other request waiting for this index is out of date. A run already
   // in flight is left to finish and publish, though: abandoning it for each
   // newer request would leave a document that changes faster than pandoc
   // runs unindexed until the changes stop.
   queue_.erase(
      std::remove_if(
         queue_.begin(),
         queue_.end(),
         [&key](const Request& request) { return request.key == key; }),
      queue_.end());

   // and that run may already be indexing exactly these contents
   if (running_ && !runAbandoned_ && runKey_ == key && runContents_ == contents)
      return;

   Request request;
   request.key = key;
   request.contents = contents;
   request.priority = priority;
   request.onIndexed = onIndexed;

   // interactive requests go ahead of the background ones, in arrival order
   std::deque<Request>::iterator position = queue_.end();
   if (priority == Interactive)
   {
      position = std::find_if(
         queue_.begin(),
         queue_.end(),
         [](const Request& queued) { return queued.priority == Background; });
   }
   queue_.insert(position, request);

   runNext();
}

void XRefAsyncIndexer::cancel(const boost::function<bool(const std::string& key)>& matches)
{
   queue_.erase(
      std::remove_if(
         queue_.begin(),
         queue_.end(),
         [&matches](const Request& request) { return matches(request.key); }),
      queue_.end());

   // pandoc is left to finish; its result is discarded when it does
   if (running_ && matches(runKey_))
      runAbandoned_ = true;
}

std::size_t XRefAsyncIndexer::pending() const
{
   std::size_t running = (running_ && !runAbandoned_) ? 1 : 0;
   return queue_.size() + running;
}

void XRefAsyncIndexer::runNext()
{
   while (!running_ && !queue_.empty())
   {
      Request request = queue_.front();
      queue_.pop_front();

      // nothing for pandoc to do
      std::string markdown = xrefIndexInput(request.contents);
      if (markdown.empty())
      {
         request.onIndexed(std::vector<std::string>());
         continue;
      }

      running_ = true;
      runId_++;
      runKey_ = request.key;
      runContents_ = request.contents;
      runAbandoned_ = false;

      int runId = runId_;
      Indexed onIndexed = request.onIndexed;
      Error error = runner_(
         markdown,
         [this, runId, onIndexed](const core::system::ProcessResult& result) {
            onRunCompleted(runId, onIndexed, result);
         });

      // a runner that fails to start pandoc never completes the run
      if (error)
      {
         LOG_ERROR(error);
         running_ = false;
         std::string().swap(runContents_);
      }
   }
}

void XRefAsyncIndexer::onRunCompleted(int runId,
                                      const Indexed& onIndexed,
                                      const core::system::ProcessResult& result)
{
   if (!running_ || runId != runId_)
      return;

   bool abandoned = runAbandoned_;
   std::string key = runKey_;
   running_ = false;
   std::string().swap(runContents_);

   if (!abandoned)
   {
      std::vector<std::string> entries;
      Error error = xrefIndexEntries(result, &entries);
      if (error)
      {
         error.addProperty("document", key);
         LOG_ERROR(error);
      }
      else
      {
         onIndexed(entries);
      }
   }

   runNext();
}

Error runXRefIndexPandoc(const std::string& markdown,
                         const XRefAsyncIndexer::RunCompleted& onCompleted)
{
   // pandoc reads the document from a file: handing it over on stdin would
   // block the main thread until pandoc had read it all
   // the session's temp directory can have been removed from under a
   // long-lived session (by a tmp cleaner, for example)
   FilePath tempDir = module_context::tempDir();
   Error error = tempDir.ensureDirectory();
   if (error)
      return error;

   FilePath inputFile;
   error = FilePath::uniqueFilePath(tempDir.getAbsolutePath(), ".md", inputFile);
   if (error)
      return error;

   error = core::writeStringToFile(inputFile, markdown);
   if (error)
   {
      Error removeError = inputFile.removeIfExists();
      if (removeError)
         LOG_ERROR(removeError);

      return error;
   }

   // not utf8ToSystem(): the process launcher takes its arguments as UTF-8
   std::vector<std::string> args = xrefIndexPandocArgs();
   args.push_back(inputFile.getAbsolutePath());

   // indexing is not work a session should stay up for: what is unfinished
   // when the session suspends is indexed again when it resumes
   core::system::ProcessOptions options;
   options.allowParentSuspend = true;

   error = module_context::runPandocAsync(
      module_context::pandocPath(),
      args,
      std::string(),
      options,
      kIndexTimeout,
      boost::bind(onIndexPandocCompleted, inputFile, onCompleted, _1));
   if (error)
   {
      Error removeError = inputFile.removeIfExists();
      if (removeError)
         LOG_ERROR(removeError);
   }

   return error;
}

Error initialize()
{
   // deferred init (build xref file index)
   module_context::events().onDeferredInit.connect(onDeferredInit);
   module_context::events().onShutdown.connect(onShutdown);

   // register rpc functions
   ExecBlock initBlock;
   initBlock.addFunctions()
     (boost::bind(module_context::registerRpcMethod, "xref_index_for_file", xrefIndexForFile))
     (boost::bind(module_context::registerRpcMethod, "xref_for_id", xrefForId))
   ;
   return initBlock.execute();


}

} // namespace xrefs
} // namespace bookdown
} // namespace rmarkdown
} // namespace modules

namespace module_context {

core::json::Value bookdownXRefIndex()
{
   if (isBookdownContext())
      return xrefIndexforProject(boost::lambda::constant(true));
   else
      return json::Value();
}

} // namespace module_context

} // namespace session
} // namespace rstudio
