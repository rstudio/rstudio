/*
 *
 * SessionSourceDatabaseSupervisor.cpp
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

#include "SessionSourceDatabaseSupervisor.hpp"

#ifdef _WIN32
# include <winsock2.h>
# include <windows.h>
#endif

#include <algorithm>
#include <chrono>
#include <ctime>
#include <thread>
#include <vector>

#include <boost/scope_exit.hpp>
#include <boost/algorithm/string/predicate.hpp>

#include <shared_core/Error.hpp>
#include <shared_core/FilePath.hpp>
#include <core/FileSerializer.hpp>
#include <core/FileLock.hpp>
#include <core/FileUtils.hpp>
#include <core/Log.hpp>
#include <core/BoostErrors.hpp>

#include <r/session/RSession.hpp>

#include <core/system/System.hpp>

#include <session/SessionOptions.hpp>
#include <session/SessionModuleContext.hpp>
#include "session/SessionSourceDatabase.hpp"

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace source_database {
namespace supervisor {

namespace {

FilePath sdbSourceDatabaseRoot()
{
   return module_context::scopedScratchPath().completePath("sdb");
}

FilePath sourceDatabaseRoot()
{
   return module_context::scopedScratchPath().completePath(kSessionSourceDatabasePrefix);
}

FilePath mostRecentTitledDir()
{
   return module_context::scopedScratchPath().completePath(kSessionSourceDatabasePrefix "/mt");
}

FilePath mostRecentUntitledDir()
{
   return module_context::scopedScratchPath().completePath(kSessionSourceDatabasePrefix "/mu");
}

FilePath persistentTitledDir(bool multiSession = true)
{
   if (multiSession && options().multiSession() && options().programMode() == kSessionProgramModeServer)
   {
      std::string id = module_context::activeSession().id();
      return sourceDatabaseRoot().completePath("per/t/" + id);
   }
   else
   {
      return sourceDatabaseRoot().completePath("per/t");
   }
}

FilePath oldPersistentTitledDir()
{
   FilePath oldPath = module_context::oldScopedScratchPath();
   if (oldPath.exists())
      return oldPath.completePath("source_database_v2/persistent/titled");
   else
      return FilePath();
}

FilePath persistentUntitledDir(bool multiSession = true)
{
   if (multiSession && options().multiSession() && options().programMode() == kSessionProgramModeServer)
   {
      std::string id = module_context::activeSession().id();
      return sourceDatabaseRoot().completePath("per/u/" + id);
   }
   else
   {
      return sourceDatabaseRoot().completePath("per/u");
   }
}

FilePath oldPersistentUntitledDir()
{
   FilePath oldPath = module_context::oldScopedScratchPath();
   if (oldPath.exists())
      return oldPath.completePath("source_database_v2/persistent/untitled");
   else
      return FilePath();
}

FilePath sessionLockFilePath(const FilePath& sessionDir)
{
   return sessionDir.completePath("lock_file");
}

FilePath sessionSuspendFilePath(const FilePath& sessionDir)
{
   return sessionDir.completePath("suspend_file");
}

FilePath sessionRestartFilePath(const FilePath& sessionDir)
{
   return sessionDir.completePath("restart_file");
}

// a restart file older than this belongs to a restart that never completed.
// a restart can wait a long time for the Launcher to schedule the new session,
// and another session adopting its directory in the meantime would take its
// documents, so this is generous; the documents of a restart that did fail
// are only recovered later, not lost
const std::time_t kRestartFileMaxAgeSeconds = 60 * 60 * 24;

// session dir lock (lock is acquired within 'attachToSourceDatabase()')
boost::shared_ptr<FileLock> createSessionDirLock()
{
   return FileLock::createDefault();
}

FileLock& sessionDirLock()
{
   static boost::shared_ptr<FileLock> instance = createSessionDirLock();
   return *instance;
}

Error removeSessionDir(const FilePath& sessionDir)
{
   // first remove children
   std::vector<FilePath> children;
   Error error = sessionDir.getChildren(children);
   if (error && !isFileNotFoundError(error))
      LOG_ERROR(error);

   for (const FilePath& filePath : children)
   {
      error = filePath.remove();
      if (error)
         LOG_ERROR(error);
   }

   // then remove dir
   return sessionDir.remove();
}

bool isNotSessionDir(const FilePath& filePath)
{
   return !filePath.isDirectory() || !boost::algorithm::starts_with(
                                                filePath.getFilename(),
                                                rstudio::core::r_util::kSessionDirPrefix);
}

Error enumerateSessionDirs(const FilePath& sourceRoot, std::vector<FilePath>* pSessionDirs)
{
   // get the directories
   Error error = sourceRoot.getChildren(*pSessionDirs);
   if (error)
      return error;

   // clean out non session dirs
   pSessionDirs->erase(std::remove_if(pSessionDirs->begin(),
                                      pSessionDirs->end(),
                                      isNotSessionDir),
                       pSessionDirs->end());

   // return success
   return Success();
}

void attemptToMoveSourceDbFiles(const FilePath& fromPath,
                                const FilePath& toPath)
{
   removeStaleAtomicWriteTempFiles(fromPath);

   // enumerate the from path
   std::vector<FilePath> children;
   Error error = fromPath.getChildren(children);
   if (error)
      LOG_ERROR(error);

   // move the files
   for (const FilePath& filePath : children)
   {
      // skip directories (directories can exist because multi-session
      // mode writes top level directories into the /sdb/t and /sdb/u
      // stores -- these directories correspond to the persistent docs
      // of particular long-running sessions)
      if (filePath.isDirectory())
         continue;

      // a recent temporary file may belong to a write still in progress
      if (isAtomicWriteTempFile(filePath))
         continue;

      // if the target path already exists then skip it and log
      // (we used to generate a new uniqueFilePath however this
      // caused the filename and id (stored in the source doc)
      // to get out of sync, making documents unclosable. The
      // chance of file with the same name already existing is
      // close to zero (collision probability of uniqueFilePath)
      // so it's no big deal to punt here.
      FilePath targetPath = toPath.completePath(filePath.getFilename());
      if (targetPath.exists())
      {
         LOG_WARNING_MESSAGE("Skipping source db move from: " +
                                filePath.getAbsolutePath() + " to " +
                             targetPath.getAbsolutePath());

         Error error = filePath.remove();
         if (error)
            LOG_ERROR(error);

         continue;
      }

      Error error = filePath.move(targetPath);
      if (error)
         LOG_ERROR(error);
   }
}

// NOTE: the supervisor needs to return a session dir in order for the process
// to start. therefore, in the createSessionDir family of functions below
// once we successfully create and lock the session dir other errors (such
// as trying to move files into the session dir) are simply logged

Error createSessionDir()
{
   Error error = sessionDirPath().ensureDirectory();
   if (error)
      return error;

   return detail::acquireSessionDirLock(sessionDirPath(), sessionDirLock());
}

Error createSessionDirFromPersistent()
{
   // note whether we are in multi-session mode
   bool multiSession = options().multiSession() && options().programMode() == kSessionProgramModeServer;

   // create new session dir
   Error error = createSessionDir();
   if (error)
      return error;

   // move persistent titled files. if we don't have any this is a
   // brand new instantiation of this project within this session
   // so we try to grab the MRU list
   if (persistentTitledDir().exists())
   {
      attemptToMoveSourceDbFiles(persistentTitledDir(), sessionDirPath());
   }
   // check for the most recent titled directory
   else if (multiSession && mostRecentTitledDir().exists())
   {
      attemptToMoveSourceDbFiles(mostRecentTitledDir(), sessionDirPath());
   }
   // last resort: if we are in multi-session mode see if there is a set of
   // mono-session source documents that we can migrate
   else if (multiSession && persistentTitledDir(false).exists())
   {
      attemptToMoveSourceDbFiles(persistentTitledDir(false), sessionDirPath());
   }

   // get legacy titled docs if they exist
   if (oldPersistentTitledDir().exists())
      attemptToMoveSourceDbFiles(oldPersistentTitledDir(), sessionDirPath());

   // move persistent untitled files
   if (persistentUntitledDir().exists())
   {
      attemptToMoveSourceDbFiles(persistentUntitledDir(), sessionDirPath());
   }
   // check for the most recent untitled directory
   else if (multiSession && mostRecentUntitledDir().exists())
   {
      attemptToMoveSourceDbFiles(mostRecentUntitledDir(), sessionDirPath());
   }
   // last resort: if we are in multi-session mode see if there is a set of
   // mono-session source documents that we can migrate
   else if (multiSession && persistentUntitledDir(false).exists())
   {
       attemptToMoveSourceDbFiles(persistentUntitledDir(false), sessionDirPath());
   }

   // get legacy untitled docs if they exist
   if (oldPersistentUntitledDir().exists())
      attemptToMoveSourceDbFiles(oldPersistentUntitledDir(), sessionDirPath());

   // return success
   return Success();
}

bool isLockingUnsupported(const Error& error)
{
   return error.matches(boost::system::errc::operation_not_supported) ||
          error.matches(boost::system::errc::function_not_supported);
}

Error sessionDirInUseError(const FilePath& sessionDir)
{
   Error error = systemError(
      boost::system::errc::no_lock_available,
      "RStudio cannot use this session's recovery data because it is locked. "
      "Another RStudio session may be using it. Close that session or wait "
      "a moment, then try again.",
      ERROR_LOCATION);
   error.addProperty("source-directory", sessionDir);
   return error;
}

Error removeAndRecreate(const FilePath& dir)
{
   // blow it away if it exists then recreate it
   Error error = dir.removeIfExists();
   if (error)
      LOG_ERROR(error);
   return dir.ensureDirectory();
}

} // anonymous namespace

namespace detail {

Error isSessionDirLocked(const FilePath& sessionDir, const FileLock& advisoryLock, bool* pLocked)
{
   FilePath lockFile = sessionLockFilePath(sessionDir);
#ifndef _WIN32
   // A recently created empty file can be either a released advisory lock or
   // an unfinished link-lock publication. Give it time to become unambiguous,
   // bounded by the configured timeout and a 30-second startup wait.
   auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(
      std::min<long>(30, FileLock::getTimeoutInterval().total_seconds()));
#endif
   while (true)
   {
      // Probe advisory locks first: reading link metadata can otherwise close
      // a descriptor for an advisory lock held by this process. Unsupported
      // locking is the only inspection failure we can safely disregard.
      Error error = advisoryLock.isLocked(lockFile, pLocked);
      if (!error && *pLocked)
         return Success();
      Error advisoryError = isLockingUnsupported(error) ? Success() : error;

#ifndef _WIN32
      error = LinkBasedFileLock().isLocked(lockFile, pLocked);
      bool published = lockFile.isSymlink() || lockFile.getSize() != 0;

      // Any other failed advisory probe leaves the answer unknown, unless a
      // published link lock is held: that answers the question by itself.
      // The probe fails this way (EINVAL from open()) for every held link
      // lock on a CIFS mount that uses server inode numbers and leases.
      if (advisoryError && (error || !*pLocked || !published))
      {
         *pLocked = true;
         return advisoryError;
      }

      if (error || !*pLocked || published ||
          std::chrono::steady_clock::now() >= deadline)
      {
         return error;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
#else
      if (advisoryError)
         return advisoryError;

      *pLocked = false;
      return Success();
#endif
   }
}

Error acquireSessionDirLock(const FilePath& sessionDir, FileLock& lock)
{
   // An existing database may belong to a session using the other lock type.
   // If ownership cannot be inspected, do not write to it.
   bool locked = true;
   Error error = isSessionDirLocked(sessionDir, AdvisoryFileLock(), &locked);
   if (error)
      return error;
   if (locked)
      return sessionDirInUseError(sessionDir);

   error = lock.acquire(sessionLockFilePath(sessionDir));
   if (error)
   {
      // Contention is fatal, even if the owner arrived after our probe.
      // Retain the existing fallback for filesystems without lock support.
      if (FileLock::isNoLockAvailable(error))
         return sessionDirInUseError(sessionDir);
      if (!isLockingUnsupported(error))
         return error;
      LOG_ERROR(error);
   }

   return Success();
}

Error reclaimOrphanedSession(
      const FilePath& sourceRoot,
      const FilePath& targetDir,
      FileLock& lock,
      bool* pReclaimed)
{
   *pReclaimed = false;

   // check for existing sessions
   std::vector<FilePath> sessionDirs;
   Error error = enumerateSessionDirs(sourceRoot, &sessionDirs);
   if (error)
   {
      LOG_ERROR(error);
      return Success();
   }

   for (const FilePath& sessionDir : sessionDirs)
   {
      // if the suspend file exists, this session is only sleeping, not dead
      if (sessionSuspendFilePath(sessionDir).exists())
         continue;

      // Leave alone directories we can't write to (e.g. one left behind by a
      // session run as root). We couldn't lock one after adopting it, and as
      // adopting renames it after this session, each later start would adopt
      // it and fail again. Checked before the restart file, which we
      // couldn't remove either.
      bool writeable = false;
      Error writeableError = sessionDir.isWriteable(writeable);
      if (writeableError)
      {
         LOG_ERROR(writeableError);
         continue;
      }
      if (!writeable)
      {
         WLOGF("Not recovering source database {}: directory is not writable", sessionDir.getAbsolutePath());
         continue;
      }

      FilePath restartFile = sessionRestartFilePath(sessionDir);
      if (restartFile.exists())
      {
         if (std::time(nullptr) - restartFile.getLastWriteTime() > kRestartFileMaxAgeSeconds)
         {
            // the file exists, but it's too old to belong to a restart
            // still in progress, so something went wrong
            Error error = restartFile.remove();
            if (error)
               LOG_ERROR(error);
         }
         else
         {
            // the restart file exists and is new, so it represents a 
            // session currently undergoing a suspend for restart -- leave
            // it alone
            continue;
         }
      }

      // Adopt only a session dir we can confirm is unlocked. isLocked() fails
      // closed (an inspection error reads as locked), which is the safe choice
      // here: adopting a dir another live session still holds would corrupt
      // its source database. A transient inspection error therefore defers
      // recovery of this dir to a later start rather than risk a steal.
      bool locked = true;
      Error lockError = isSessionDirLocked(sessionDir, AdvisoryFileLock(), &locked);
      if (lockError)
         LOG_ERROR(lockError);

      if (!locked)
      {
         // adopt by giving the session dir our own name
         Error error = sessionDir.move(targetDir);
         if (error)
            LOG_ERROR(error);
         else
         {
            // Once adopted, preserve these documents if locking fails. Do
            // not fall through to importing persistent documents into a
            // directory that another session may now own.
            error = acquireSessionDirLock(targetDir, lock);
            if (error)
               return error;

            *pReclaimed = true;
            return Success();
         }
      }
   }

   return Success();
}

} // namespace detail


// NOTE: we attempt to use file locks to coordinate between disperate
// processes all attempting to open a session in the same context (project
// or global). Locks are used to implement recovery of crashed sessions
// as follows: if there is an existing source-db directory on disk that
// is NOT locked then it's presumed to be an orphan (resulting from a crash)
// and we should initialize with this directory to "recover" it
//
// Unfortunately, some file systems (mostly remote network volumes) don't
// support file-locking. In these cases we need to gracefully fall back
// to some sane behavior. To implement this we use the following scheme:
//
//  (1) Acquire the configured lock type. Unsupported locking may be
//      tolerated, but contention with another session prevents startup.
//
//  (2) Check both lock types before recovering or reusing a directory, since
//      older versions and customized configurations can use either type.
//      If inspection fails, leave the directory alone.
//
// In some multi-machine cases it's actually possible for two processes
// to both get a lock on the same file. For this reason if we are running
// multi-machine (i.e. load balancing enabled) we don't attempt orphan
// recovery because it could result in one session stealing the other's
// source database out from under it.
//

Error attachToSourceDatabase()
{  
   // A resumed session may already have a source database. Refuse to share
   // it with another owner, including one using a different lock type.
   FilePath existingSdb = sessionDirPath();
   if (existingSdb.exists())
   {
      return detail::acquireSessionDirLock(existingSdb, sessionDirLock());
   }
   
   // migrate from 'sdb' to current folder layout if needed
   bool needsSdbMigration =
         !sourceDatabaseRoot().exists() &&
         sdbSourceDatabaseRoot().exists();
   
   if (needsSdbMigration)
   {
      Error error =
            sdbSourceDatabaseRoot().copyDirectoryRecursive(sourceDatabaseRoot());
      
      if (error)
         LOG_ERROR(error);
   }

   // ensure the root path exists
   Error error = sourceDatabaseRoot().ensureDirectory();
   if (error)
      return error;

   // if there is an orphan (crash) then reclaim it.
   bool reclaimed = false;
   error = detail::reclaimOrphanedSession(
      sourceDatabaseRoot(),
      sessionDirPath(),
      sessionDirLock(),
      &reclaimed);
   if (error)
      return error;

   if (reclaimed)
   {
      return Success();
   }

   // attempt to create from persistent
   else
   {
      return createSessionDirFromPersistent();
   }
}

// preserve documents for re-opening in a future session
Error saveMostRecentDocuments()
{
   // only do this for multi-session contexts
   if (options().multiSession() && options().programMode() == kSessionProgramModeServer)
   {
      // most recent docs is last one wins so we remove and recreate
      FilePath mostRecentDir = mostRecentTitledDir();
      Error error = removeAndRecreate(mostRecentDir);
      if (error)
         return error;

      // untitled are aggregated (so we never lose unsaved docs)
      // so we just ensure the directory exists)
      FilePath mostRecentDirUntitled = mostRecentUntitledDir();
      error = mostRecentDirUntitled.ensureDirectory();
      if (error)
         return error;

      // list all current source docs
      std::vector<boost::shared_ptr<SourceDocument> > sourceDocs;
      error = source_database::list(&sourceDocs);
      if (error)
         return error;

      // write the docs into the mru directories
      for (boost::shared_ptr<SourceDocument> pDoc : sourceDocs)
      {
         FilePath targetDir = pDoc->isUntitled() ? mostRecentDirUntitled :
                                                   mostRecentDir;

         Error error = pDoc->writeToFile(targetDir.completeChildPath(pDoc->id()));
         if (error)
            LOG_ERROR(error);
      }
   }

   return Success();
}

Error detachFromSourceDatabase()
{
   // list all current source docs
   std::vector<boost::shared_ptr<SourceDocument> > sourceDocs;
   Error error = source_database::list(&sourceDocs);
   if (error)
      return error;

   // get references to persistent subdirs
   FilePath titledDir = persistentTitledDir();
   FilePath untitledDir = persistentUntitledDir();

   // first blow away the existing persistent titled dir
   error = titledDir.removeIfExists();
   if (error)
      LOG_ERROR(error);

   // ensure both directories exist -- if they don't it is a fatal error
   error = titledDir.ensureDirectory();
   if (error)
      return error;
   error = untitledDir.ensureDirectory();
   if (error)
      return error;

   // now write the source database entries to the appropriate places
   for (boost::shared_ptr<SourceDocument> pDoc : sourceDocs)
   {
      if (pDoc->isUntitled())
      {
         // compute the target path (manage uniqueness since this
         // directory is appended to from multiple processes who
         // could have created docs with the same id)
         FilePath targetPath = untitledDir.completePath(pDoc->id());
         if (targetPath.exists())
            targetPath = file_utils::uniqueFilePath(untitledDir);

         error = pDoc->writeToFile(targetPath);
         if (error)
            LOG_ERROR(error);
      }
      else
      {
         error = pDoc->writeToFile(titledDir.completePath(pDoc->id()));
         if (error)
            LOG_ERROR(error);
      }
   }

   // record session dir (parent of lock file)
   FilePath sessionDir = sessionDirLock().lockFilePath().getParent();

   // give up our lock
   error = sessionDirLock().release();
   if (error)
      LOG_ERROR(error);

   // remove the session directory
   return removeSessionDir(sessionDir);
}

FilePath sessionDirPath()
{
   return sourceDatabaseRoot().completePath(
      rstudio::core::r_util::kSessionDirPrefix +
      module_context::activeSession().id());
}

void suspendSourceDatabase(int status)
{
   // write a sentinel so we can differentiate between a sdb that's orphaned
   // from a crash, and an sdb that represents a suspended session
   Error error = (status == EX_SUSPEND_RESTART_LAUNCHER_SESSION ||
                  status == EX_CONTINUE) ?
      sessionRestartFilePath(sessionDirPath()).ensureFile() : 
      sessionSuspendFilePath(sessionDirPath()).ensureFile();
   if (error)
      LOG_ERROR(error);
}

void resumeSourceDatabase()
{
   Error error = sessionSuspendFilePath(sessionDirPath()).removeIfExists();
   if (error)
      LOG_ERROR(error);
   error = sessionRestartFilePath(sessionDirPath()).removeIfExists();
   if (error)
      LOG_ERROR(error);
}

} // namespace supervisor
} // namespace source_database
} // namespace session
} // namespace rstudio
