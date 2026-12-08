/*
 * RClientState.hpp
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

#ifndef R_SESSION_CLIENT_STATE_HPP
#define R_SESSION_CLIENT_STATE_HPP

#include <set>
#include <string>

#include <boost/utility.hpp>

#include <shared_core/FilePath.hpp>
#include <shared_core/json/Json.hpp>

namespace rstudio {
namespace core {
   class Error;
} 
}

namespace rstudio {
namespace r {
namespace session {

// singleton
class ClientState;
ClientState& clientState();

enum ClientStateCommitType
{
   // Write the persistent and the temporary state, as a suspend does.
   ClientStateCommitAll,

   // Write the persistent state and drop the temporary state, in memory and
   // on disk. The directories end up holding exactly the persistent state:
   // every scope is rewritten, and any other file in them is removed.
   ClientStateCommitPersistentOnly,

   // As ClientStateCommitPersistentOnly, but when the previous commit already
   // left the same directories holding the persistent state, write only the
   // scopes that changed since and don't look at the directories otherwise.
   // What another process did to them in the meantime is left as it is until
   // the next commit of another type. Use this for commits made while the
   // session runs, where every file written or listed is time a request
   // (usually handled on the main thread) spends waiting on the filesystem.
   ClientStateCommitPersistentChanges,
};
   
class ClientState : boost::noncopyable
{
private:   
   ClientState();
   friend ClientState& clientState();
     
public:
   
   void clear();
   
   void putTemporary(const std::string& scope, 
                     const std::string& name,
                     const core::json::Value& value);
   
   void putTemporary(const core::json::Object& temporaryState);
   
   void putPersistent(const std::string& scope, 
                      const std::string& name,
                      const core::json::Value& value);
   
   void putPersistent(const core::json::Object& persistentState);
   
   core::json::Value getPersistent(const std::string& scope,
                                   const std::string& name);

   void putProjectPersistent(const std::string& scope,
                             const std::string& name,
                             const core::json::Value& value);

   void putProjectPersistent(const core::json::Object& projectPersistentState);
   core::json::Value getProjectPersistent(const std::string& scope,
                                          const std::string& name);

   core::Error commit(ClientStateCommitType commitType,
                      const core::FilePath& stateDir,
                      const core::FilePath& projectStateDir);
   
   core::Error restore(const core::FilePath& stateDir,
                       const core::FilePath& projectStateDir);
   
   void currentState(core::json::Object* pCurrentState) const;
   
private:
   void restoreGlobalState(const core::FilePath& stateFile);
   void restoreProjectState(const core::FilePath& stateFile);

   // Write the scopes that changed since the last commit. Returns false when
   // that isn't enough to bring the directories up to date (they aren't the
   // ones the last commit left complete, or one of them is gone), and a
   // complete commit is needed instead.
   bool commitChanges(const core::FilePath& stateDir,
                      const core::FilePath& projectStateDir);

private:
   core::json::Object temporaryState_;
   core::json::Object persistentState_;
   core::json::Object projectPersistentState_;

   // The directories the last commit left holding exactly the persistent
   // state, apart from the scopes named in the two sets below, which changed
   // since or couldn't be written. Empty when no commit has done so yet.
   core::FilePath committedStateDir_;
   core::FilePath committedProjectStateDir_;
   std::set<std::string> changedPersistent_;
   std::set<std::string> changedProjectPersistent_;
};

} // namespace session
} // namespace r
} // namespace rstudio

#endif // R_SESSION_CLIENT_STATE_HPP

