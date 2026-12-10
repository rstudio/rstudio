/*
 * RClientState.cpp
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

#include <r/session/RClientState.hpp>

#include <algorithm>
#include <set>
#include <vector>

#include <boost/function.hpp>
#include <boost/bind/bind.hpp>

#include <core/Log.hpp>
#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <core/FileSerializer.hpp>

using namespace rstudio::core;
using namespace boost::placeholders;

namespace rstudio {
namespace r {
namespace session {
    
namespace {
  
const char * const kTemporaryExt = ".temporary";
const char * const kPersistentExt = ".persistent";
const char * const kProjPersistentExt = ".pper";
   
// Returns whether this gave the entry a value other than the one it had.
bool putState(const std::string& scope,
              const std::string& entryName,
              const json::Value& entryValue,
              json::Object* pStateContainer)
{
   // get the scope object (create if it doesn't exist)
   json::Object::Iterator pos = pStateContainer->find(scope);
   if (pos == pStateContainer->end())
   {
      json::Object newScopeObject;
      pStateContainer->insert(scope, newScopeObject);
   }
   const json::Value& scopeValue = pStateContainer->operator[](scope);
   json::Object scopeObject = scopeValue.getObject();

   // the client also sends values that are the same as before
   json::Object::Iterator entryPos = scopeObject.find(entryName);
   if (entryPos != scopeObject.end() && (*entryPos).getValue() == entryValue)
      return false;

   // insert the value into the scope
   scopeObject.insert(entryName, entryValue);
   return true;
}

// Merge sourceState into pTargetState. The scopes this changes there are
// added to pChangedScopes, when given.
void mergeState(const json::Object& sourceState,
                json::Object* pTargetState,
                std::set<std::string>* pChangedScopes = nullptr)
{
   for (const json::Object::Member& scopeMember : sourceState)
   {
      const std::string& scope = scopeMember.getName();
      const json::Value& value = scopeMember.getValue();
      if (!value.isObject())
      {
         LOG_WARNING_MESSAGE("set_client_state call sent non json object data");
         continue;
      }

      const json::Object& stateObject = value.getObject();
      for (const json::Object::Member& entry : stateObject)
      {
         bool changed = putState(scope, entry.getName(), entry.getValue(), pTargetState);
         if (changed && pChangedScopes != nullptr)
            pChangedScopes->insert(scope);
      }
   }
}

Error writeStateFile(const FilePath& stateFile, const json::Value& state)
{
   std::ostringstream ostr;
   state.writeFormatted(ostr);

   // these files are ours alone and written often, so each write goes
   // without the check for a link in the file's place
   AtomicWriteOptions options;
   options.targetMayBeSymlink = false;

   return writeStringToFileAtomic(
      stateFile,
      ostr.str(),
      string_utils::LineEndingPassthrough,
      options);
}

// Write every scope of stateContainer. Returns the scopes that couldn't be
// written, which are then still to be written by a later commit.
std::set<std::string> commitState(const json::Object& stateContainer,
                                  const std::string& fileExt,
                                  const core::FilePath& stateDir,
                                  std::set<FilePath>* pCommittedFiles)
{
   std::set<std::string> failedScopes;
   for (const json::Object::Member& member : stateContainer)
   {
      // if the write fails, the previous state for this scope is left in
      // place, so it still counts as committed
      FilePath stateFile = stateDir.completePath(member.getName() + fileExt);
      pCommittedFiles->insert(stateFile);
      Error error = writeStateFile(stateFile, member.getValue());
      if (error)
      {
         LOG_ERROR(error);
         failedScopes.insert(member.getName());
      }
   }

   return failedScopes;
}

// Write the scopes of stateContainer named in pChangedScopes, and leave there
// the ones that couldn't be written, for a later commit. Returns false if
// stateDir is gone (e.g. .Rproj.user was removed by 'git clean'): then none
// of the state is on disk any more, and it takes a complete commit to put it
// back.
bool commitChangedState(const json::Object& stateContainer,
                        const std::string& fileExt,
                        const core::FilePath& stateDir,
                        std::set<std::string>* pChangedScopes)
{
   std::set<std::string> failedScopes;
   for (const std::string& scope : *pChangedScopes)
   {
      json::Object::Iterator pos = stateContainer.find(scope);
      if (pos == stateContainer.end())
         continue;

      FilePath stateFile = stateDir.completePath(scope + fileExt);
      Error error = writeStateFile(stateFile, (*pos).getValue());
      if (!error)
         continue;

      // asked only now, as it is a query of the filesystem
      if (!stateDir.exists())
         return false;

      // Any other failure is this file's own (e.g. another program has it
      // open), and writing the rest of the state wouldn't help.
      LOG_ERROR(error);
      failedScopes.insert(scope);
   }

   *pChangedScopes = failedScopes;
   return true;
}
   
void restoreState(const core::FilePath& stateFilePath,
                  json::Object* pStateContainer)
{
   // read the contents of the file
   std::string contents;
   Error error = readStringFromFile(stateFilePath, &contents);
   if (error)
   {
      LOG_ERROR(error);
      return;
   }
   
   // parse the json
   json::Value value;
   if ( value.parse(contents) )
   {
      LOG_ERROR_MESSAGE("Error parsing client state");
      return;
   }
   
   // write to the container 
   pStateContainer->insert(stateFilePath.getStem(), value);
}

// Remove the state files in stateDir that the latest commit didn't write,
// e.g. temporary state after a commit of only the persistent state. Returns
// false if some of them may still be there.
bool removeUncommittedStateFiles(const FilePath& stateDir,
                                 const std::set<FilePath>& committedFiles)
{
   std::vector<FilePath> children;
   Error error = stateDir.getChildren(children);
   if (error)
   {
      LOG_ERROR(error);
      return false;
   }

   bool removed = true;
   for (const FilePath& child : children)
   {
      // a temporary file may belong to a write another session is making;
      // the writes above sweep the stale ones
      if (committedFiles.count(child) || isAtomicWriteTempFile(child))
         continue;

      error = child.remove();
      if (error)
      {
         LOG_ERROR(error);
         removed = false;
      }
   }

   return removed;
}

Error restoreStateFiles(const FilePath& sourceDir,
                        boost::function<void(const FilePath&)> restoreFunc)
{
   // ignore if the directory doesn't exist
   if (!sourceDir.exists())
      return Success();

   // list the files
   std::vector<FilePath> childPaths;
   Error error = sourceDir.getChildren(childPaths);
   if (error)
      return error;

   // restore files
   std::for_each(childPaths.begin(), childPaths.end(), restoreFunc);
   return Success();
}

void appendAndValidateState(const json::Object& sourceState,
                            json::Object* pTargetState)
{
   // append (log warning if there are dupes)
   for (const json::Object::Member& member : sourceState)
   {
      if (pTargetState->find(member.getName()) != pTargetState->end())
         LOG_WARNING_MESSAGE("duplicate state key: " + member.getName());
      else
         pTargetState->insert(member);
   }
}


} // anonymous namespace
   
// singleton
ClientState& clientState()
{
   static ClientState instance;
   return instance;
}

   
ClientState::ClientState()
{
}

void ClientState::restoreGlobalState(const FilePath& stateFile)
{
   if (stateFile.getExtension() == kTemporaryExt)
      restoreState(stateFile, &temporaryState_);
   else if (stateFile.getExtension() == kPersistentExt)
      restoreState(stateFile, &persistentState_);
}

void ClientState::restoreProjectState(const FilePath& stateFile)
{
   if (stateFile.getExtension() == kProjPersistentExt)
      restoreState(stateFile, &projectPersistentState_);
}
   
void ClientState::clear()  
{
   temporaryState_.clear();
   persistentState_.clear();
   projectPersistentState_.clear();

   // the files of the state that was just dropped are still where the last
   // commit put them, so the next commit has to be a complete one
   changedPersistent_.clear();
   changedProjectPersistent_.clear();
   committedStateDir_ = FilePath();
   committedProjectStateDir_ = FilePath();
}
 
void ClientState::putTemporary(const std::string& scope, 
                               const std::string& name,
                               const json::Value& value)
{
   json::Object stateContainer;
   putState(scope, name, value, &stateContainer);
   putTemporary(stateContainer);
}
   
void ClientState::putTemporary(const json::Object& temporaryState)
{
   mergeState(temporaryState, &temporaryState_);
}

void ClientState::putPersistent(const std::string& scope, 
                                const std::string& name,
                                const json::Value& value)
{
   json::Object stateContainer;
   putState(scope, name, value, &stateContainer);
   putPersistent(stateContainer);
}

void ClientState::putPersistent(const json::Object& persistentState)
{
   mergeState(persistentState, &persistentState_, &changedPersistent_);
}

json::Value ClientState::getPersistent(const std::string& scope,
                                       const std::string& name)
{
   auto it = persistentState_.find(scope);
   if (it == persistentState_.end())
      return json::Value();
 
   auto value = (*it).getValue();
   if (!value.isObject())
      return json::Value();
   
   auto scopeObject = value.getObject();
   if (!scopeObject.hasMember(name))
      return json::Value();
   
   return scopeObject[name].clone();
}

void ClientState::putProjectPersistent(const std::string& scope,
                                       const std::string& name,
                                       const json::Value& value)
{
   json::Object stateContainer;
   putState(scope, name, value, &stateContainer);
   putProjectPersistent(stateContainer);
}

json::Value ClientState::getProjectPersistent(const std::string& scope,
                                              const std::string& name)
{
   json::Object::Iterator i = projectPersistentState_.find(scope);
   if (i == projectPersistentState_.end())
   {
      return json::Value();
   }
   else
   {
      if (!json::isType<core::json::Object>((*i).getValue()))
         return json::Value();
      json::Object scopeObject = (*i).getValue().getObject();
      return scopeObject[name].clone();
   }
}

void ClientState::putProjectPersistent(
                              const json::Object& projectPersistentState)
{
   mergeState(projectPersistentState, &projectPersistentState_, &changedProjectPersistent_);
}

bool ClientState::commitChanges(const core::FilePath& stateDir,
                                const core::FilePath& projectStateDir)
{
   if (committedStateDir_.isEmpty() ||
       committedStateDir_ != stateDir ||
       committedProjectStateDir_ != projectStateDir)
   {
      return false;
   }

   if (!commitChangedState(persistentState_, kPersistentExt, stateDir, &changedPersistent_) ||
       !commitChangedState(projectPersistentState_, kProjPersistentExt, projectStateDir, &changedProjectPersistent_))
   {
      return false;
   }

   // as a complete commit of persistent state does once it is through; none
   // of it is on disk, after the commit that left these directories
   temporaryState_.clear();
   return true;
}

Error ClientState::commit(ClientStateCommitType commitType,
                          const core::FilePath& stateDir,
                          const core::FilePath& projectStateDir)
{
   if (commitType == ClientStateCommitPersistentChanges)
   {
      if (commitChanges(stateDir, projectStateDir))
         return Success();

      commitType = ClientStateCommitPersistentOnly;
   }

   // until this commit is through, what the directories hold isn't known
   committedStateDir_ = FilePath();
   committedProjectStateDir_ = FilePath();

   Error error = stateDir.ensureDirectory();
   if (error)
      return error;
   error = projectStateDir.ensureDirectory();
   if (error)
      return error;

   // Each file is replaced atomically, and the files that are no longer part
   // of the state are removed afterwards, so that a crash part way through
   // leaves the previous state rather than none at all.
   std::set<FilePath> committedFiles;

   // always commit persistent state
   changedPersistent_ = commitState(persistentState_, kPersistentExt, stateDir, &committedFiles);
   changedProjectPersistent_ = commitState(projectPersistentState_, kProjPersistentExt, projectStateDir, &committedFiles);

   // commit all state if requested
   if (commitType == ClientStateCommitAll)
      commitState(temporaryState_, kTemporaryExt, stateDir, &committedFiles);
   else
      temporaryState_.clear();

   bool removed = removeUncommittedStateFiles(stateDir, committedFiles);
   removed = removeUncommittedStateFiles(projectStateDir, committedFiles) && removed;

   // Only a complete commit removes files. So the directories count as
   // holding the persistent state only when nothing else is left in them:
   // not the temporary state this commit wrote, which the next commit without
   // it has to remove, nor a file that couldn't be removed this time.
   if (commitType == ClientStateCommitPersistentOnly && removed)
   {
      committedStateDir_ = stateDir;
      committedProjectStateDir_ = projectStateDir;
   }

   return Success();
}
   
Error ClientState::restore(const FilePath& stateDir,
                           const FilePath& projectStateDir)
{
   // clear existing values
   clear();
   
   // restore global state
   Error error = restoreStateFiles(
                  stateDir,
                  boost::bind(&ClientState::restoreGlobalState, this, _1));
   if (error)
      return error;

   // restore project state
   return restoreStateFiles(
                  projectStateDir,
                  boost::bind(&ClientState::restoreProjectState, this, _1));
}

// generate current state by merging temporary and persistent states
void ClientState::currentState(json::Object* pCurrentState) const
{
   // start with copy of persistent state
   pCurrentState->clear();
   *pCurrentState = persistentState_;
   
   // add and validate other state collections
   appendAndValidateState(projectPersistentState_, pCurrentState);
   appendAndValidateState(temporaryState_, pCurrentState);
}

} // namespace session
} // namespace r
} // namespace rstudio

