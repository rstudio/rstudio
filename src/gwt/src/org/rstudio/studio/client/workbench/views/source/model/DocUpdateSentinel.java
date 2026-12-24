/*
 * DocUpdateSentinel.java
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
package org.rstudio.studio.client.workbench.views.source.model;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.rstudio.core.client.Barrier.Token;
import org.rstudio.core.client.BrowseCap;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.DebouncedCommand;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.patch.SubstringDiff;
import org.rstudio.core.client.widget.Operation;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.ApplicationQuit;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.RestartStatusEvent;
import org.rstudio.studio.client.common.SimpleRequestCallback;
import org.rstudio.studio.client.common.ValueChangeHandlerManager;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerErrorCause;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidResponse;
import org.rstudio.studio.client.workbench.WorkbenchContext;
import org.rstudio.studio.client.workbench.events.LastChanceSaveEvent;
import org.rstudio.studio.client.workbench.model.ChangeTracker;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.source.ViewsSourceConstants;
import org.rstudio.studio.client.workbench.views.source.editors.text.DocDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.text.EditorsTextConstants;
import org.rstudio.studio.client.workbench.views.source.editors.text.Fold;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.VimMarks;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.FoldChangeEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.SourceOnSaveChangedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.ChunkDefinition;
import org.rstudio.studio.client.workbench.views.source.events.SaveFailedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SaveFileEvent;
import org.rstudio.studio.client.workbench.views.source.events.SaveInitiatedEvent;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.event.logical.shared.ValueChangeEvent;
import com.google.gwt.event.logical.shared.ValueChangeHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Window;
import com.google.gwt.user.client.Window.ClosingEvent;
import com.google.gwt.user.client.Window.ClosingHandler;
import com.google.inject.Inject;

public class DocUpdateSentinel
      implements ValueChangeHandler<VoidResponse>,
      FoldChangeEvent.Handler
{
   private abstract class SaveCompleteCommand
   {
      public abstract void onCompleted();
      public abstract void onError(String message);

      // the newest save in flight when the command was given
      private final int saveId_ = lastSaveId_;
   }

   // Reports how a save went. A save refused because another process had the
   // file open -- backup and antivirus software do so briefly -- goes to
   // onFileInUseError, which callers may override to treat it as transient.
   public static abstract class SaveIndicator implements ProgressIndicator
   {
      public void onFileInUseError(String message)
      {
         onError(message);
      }
   }

   private class ReopenFileCallback extends ServerRequestCallback<SourceDocument>
   {
      public ReopenFileCallback()
      {
      }

      public ReopenFileCallback(Command onCompleted, boolean ignoreDeletes)
      {
         onCompleted_ = onCompleted;
         ignoreDeletes_ = ignoreDeletes;
      }

      @Override
      public void onResponseReceived(
            SourceDocument response)
      {
         sourceDoc_ = response;
         docDisplay_.setCode(sourceDoc_.getContents(), true);
         dirtyState_.markClean();

         if (progress_ != null)
            progress_.onCompleted();

         if (onCompleted_ != null)
            onCompleted_.execute();
      }

      @Override
      public void onError(ServerError error)
      {
         if (progress_ != null)
         {
            if (ignoreDeletes_)
            {
               ServerErrorCause cause = error.getCause();
               if (cause == null || cause.getCode() != ServerErrorCause.FILE_NOT_FOUND)
                  progress_.onError(error.getUserMessage());
            }
            else
            {
               progress_.onError(error.getUserMessage());
            }
         }

         if (onCompleted_ != null)
            onCompleted_.execute();
      }

      private Command onCompleted_ = null;
      private boolean ignoreDeletes_ = false;
   }

   public DocUpdateSentinel(SourceServerOperations server,
                            DocDisplay docDisplay,
                            SourceDocument sourceDoc,
                            ProgressIndicator progress,
                            DirtyState dirtyState,
                            EventBus events,
                            UserPrefs prefs,
                            ChunkDefinition.Provider chunkDefProvider)
   {
      server_ = server;
      docDisplay_ = docDisplay;
      sourceDoc_ = sourceDoc;
      progress_ = progress;
      dirtyState_ = dirtyState;
      eventBus_ = events;
      prefs_ = prefs;
      chunkDefProvider_ = chunkDefProvider;
      changeTracker_ = docDisplay.createChangeTracker();
      saveCommands_ = new ArrayList<>();
      propertyChangeHandlers_ = new HashMap<>();
      
      RStudioGinjector.INSTANCE.injectMembers(this);

      prefs_.autoSaveOnIdle().bind((String behavior) ->
      {
         if (StringUtil.isNullOrEmpty(sourceDoc_.getPath()) ||
             StringUtil.equals(behavior, UserPrefs.AUTO_SAVE_ON_IDLE_BACKUP))
         {
            // Set up the debounced auto-save method when the preference is
            // enabled. This is always enabled when we don't have a path because
            // it isn't possible to do other kinds of saving in this case.
            createAutosaver();
         }
         else if (autosaver_ != null)
         {
            // Turn off unsaved change tracking
            autosaver_.suspend();
            autosaver_ = null;
         }
      });
      
      prefs_.autoSaveIdleMs().bind((Integer ms) ->
      {
         // If we have an auto-saver, re-create it with the new idle timeout
         if (autosaver_ != null)
         {
            autosaver_.suspend();
            autosaver_ = null;
            createAutosaver();
         }
      });

      docDisplay_.addValueChangeHandler(this);
      docDisplay_.addFoldChangeHandler(this);
      
      // Web only
      if (!Desktop.isDesktop())
      {
         closeHandlerReg_ = Window.addWindowClosingHandler(new ClosingHandler()
         {
            public void onWindowClosing(ClosingEvent event)
            {
               if (changesPending_)
                  event.setMessage(constants_.editsStillBeingBackedUp());
            }
         });
      }

      // Save pending edits before the app quits or reloads. In a browser this
      // runs only for in-app quits and reloads; closing the tab relies on the
      // closing handler above.
      lastChanceSaveHandlerReg_ = events.addHandler(
            LastChanceSaveEvent.TYPE,
            new LastChanceSaveEvent.Handler() {
               public void onLastChanceSave(LastChanceSaveEvent event)
               {
                  // Save one last time before the app quits or reloads.
                  final Token token = event.acquire();
                  boolean saving = doSave(null, null, null, true,
                        new SaveIndicator()
                  {
                     public void onProgress(String message)
                     {
                     }

                     public void onProgress(String message, Operation onCancel)
                     {
                     }

                     public void clearProgress()
                     {
                        // alternate way to signal completion. safe to proceed
                        token.release();
                     }

                     public void onCompleted()
                     {
                        // We saved successfully. We're safe to proceed now.
                        token.release();
                     }

                     public void onError(String message)
                     {
                        // The save didn't succeed. Nothing we can do but
                        // proceed.
                        token.release();
                     }
                  });

                  if (!saving)
                  {
                     // No save was performed (not needed). We're safe to proceed
                     // now, no need to wait for server requests to complete.
                     token.release();
                  }
               }
            });

      // No backup is made while R restarts, and one that was in flight fails.
      restartStatusHandlerReg_ = events.addHandler(RestartStatusEvent.TYPE, event ->
      {
         if (event.getStatus() == RestartStatusEvent.RESTART_COMPLETED)
            backUpPendingChanges();
      });
   }
   
   @Inject
   private void initialize(ApplicationQuit quit, WorkbenchContext workbenchContext)
   {
      quit_ = quit;
      workbenchContext_ = workbenchContext;
   }

   // Runs a command the user asked for once the session has what the editor
   // shows. If it can't be saved there, the user is told and nothing is run.
   public void withSavedDoc(final Command onSaved)
   {
      withSavedDoc(onSaved, this::reportSaveError);
   }

   // For callers with something to do about a failed save, or whose failures
   // the user shouldn't be told about: exactly one of the commands is run.
   public void withSavedDoc(final Command onSaved,
                            final CommandWithArg<String> onError)
   {
      withSavedDocImpl(true, onSaved, onError);
   }

   // For background work, which is dropped if the save fails.
   public void withSavedDocNoRetry(final Command onSaved)
   {
      withSavedDocImpl(false, onSaved, (message) -> {});
   }

   private void reportSaveError(String message)
   {
      // Expected of a save that is cut off by one of these. quit_ knows about a
      // restart only in the window that began it, which a popped out one isn't.
      if (quit_.isQuitting() || workbenchContext_.isRestartInProgress())
         return;

      showSaveError(editorsTextConstants_.errorSavingFile(), message);
   }

   // The autosave and every command waiting for a save are told of its failure
   // one after the other. Only the first to report it is shown.
   private void showSaveError(String caption, String message)
   {
      if (saveErrorShown_)
         return;

      saveErrorShown_ = true;
      Scheduler.get().scheduleDeferred(() -> saveErrorShown_ = false);

      RStudioGinjector.INSTANCE.getGlobalDisplay().showErrorMessage(caption, message);
   }

   private void withSavedDocImpl(final boolean retryWrite,
                                 final Command onSaved,
                                 final CommandWithArg<String> onError)
   {
      if (isSaving_)
      {
         saveCommands_.add(new SaveCompleteCommand()
         {
            @Override
            public void onCompleted()
            {
               runWhenSavedDocCurrent(retryWrite, onSaved, onError);
            }

            @Override
            public void onError(String message)
            {
               onError.execute(message);
            }
         });
      }
      else if (changeTracker_.hasChanged())
      {
         boolean saved = doSave(null, null, null, retryWrite, new SaveIndicator() {

            @Override
            public void onCompleted()
            {
               runWhenSavedDocCurrent(retryWrite, onSaved, onError);
            }

            @Override
            public void onError(String message)
            {
               onError.execute(message);
            }

            @Override public void onProgress(String message) {}
            @Override public void onProgress(String message, Operation onCancel) {}
            @Override public void clearProgress() {}
         });

         // A 'false' return here implies the document was already up-to-date and no save
         // action was taken. In this scenario, we still want to call the 'onSaved' command.
         if (!saved)
            onSaved.execute();
      }
      else
      {
         onSaved.execute();
      }
   }

   // A save completes even if the document changed while it was in flight,
   // leaving the session's copy behind the editor; callers of withSavedDoc()
   // rely on the session having what the editor shows. The tracker is only
   // reset when nothing changed during the save, so hasChanged() answers
   // whether another pass is needed (a line widget resize also counts, and
   // costs one no-op pass). Defer that save until the finishing one clears
   // isSaving_, or it would just queue behind it.
   private void runWhenSavedDocCurrent(final boolean retryWrite,
                                       final Command onSaved,
                                       final CommandWithArg<String> onError)
   {
      if (changeTracker_.hasChanged())
      {
         Scheduler.get().scheduleDeferred(() ->
            withSavedDocImpl(retryWrite, onSaved, onError));
      }
      else if (onSaved != null)
      {
         onSaved.execute();
      }
   }

   private boolean maybeAutoSave()
   {
      if (quit_.isQuitting() || quit_.isSuspendingAndRestarting())
      {
         return false;
      }
      
      if (changeTracker_.hasChanged())
      {
         return doSave(null, null, null, false, new SaveIndicator()
         {

            @Override
            public void onProgress(String message, Operation onCancel)
            {
               if (progress_ != null)
                  progress_.onProgress(message, onCancel);
            }

            @Override
            public void onProgress(String message)
            {
               if (progress_ != null)
                  progress_.onProgress(message);

            }

            @Override
            public void onError(String message)
            {
               // Inform the user only once if this was an autosave failure.
               boolean ignoreError =
                     quit_.isQuitting() ||
                     quit_.isSuspendingAndRestarting() ||
                     loggedAutosaveError_;
               
               if (!ignoreError)
               {
                  loggedAutosaveError_ = true;

                  showSaveError(
                        constants_.errorAutosavingFile(),
                        constants_.rStudioUnableToAutosave());
               }

               // Use regular completed callback for indicator.
               if (progress_ != null)
                  progress_.onCompleted();
            }

            @Override
            public void onFileInUseError(String message)
            {
               // Transient, and frequent while external software backs files
               // up, so don't report it.
               if (progress_ != null)
                  progress_.onCompleted();
            }

            @Override
            public void onCompleted()
            {
               if (progress_ != null)
                  progress_.onCompleted();
            }

            @Override
            public void clearProgress()
            {
               if (progress_ != null)
                  progress_.clearProgress();
            }
         });
      }
      else
      {
         changesPending_ = false;
         return false;
      }
   }

   public void changeFileType(String fileType, final SaveIndicator progress)
   {
      saveWithSuspendedAutoSave(null, fileType, null, true, progress);
   }

   public void save(String path,
                    // fileType==null means don't change value
                    String fileType,
                    // encoding==null means don't change value
                    String encoding,
                    boolean retryWrite,
                    final SaveIndicator progress)
   {
      assert path != null;
      if (path == null)
         throw new IllegalArgumentException("Path cannot be null");
      saveWithSuspendedAutoSave(path, fileType, encoding, retryWrite, progress);
   }

   private void saveWithSuspendedAutoSave(String path,
                                          String fileType,
                                          String encoding,
                                          boolean retryWrite,
                                          final SaveIndicator progress)
   {
      if (autosaver_ != null)
         autosaver_.suspend();

      // If the user pref indicates we should do a full save on idle, turn off the autosaver,
      // which may have been on if the file han't been previously saved.
      if (autosaver_ != null &&
          !StringUtil.isNullOrEmpty(path) &&
          StringUtil.equals(prefs_.autoSaveOnIdle().getValue(), UserPrefs.AUTO_SAVE_ON_IDLE_COMMIT))
      {
         autosaver_ = null;
      }

      doSave(path, fileType, encoding, retryWrite, new SaveIndicator()
      {
         public void onProgress(String message)
         {
            onProgress(message, null);
         }

         public void onProgress(String message, Operation onCancel)
         {
            if (progress != null)
               progress.onProgress(message, onCancel);
         }

         public void clearProgress()
         {
            resumeAutosave();
            if (progress != null)
               progress.clearProgress();
         }

         public void onCompleted()
         {
            resumeAutosave();
            if (progress != null)
               progress.onCompleted();
         }

         public void onError(String message)
         {
            resumeAutosave();
            if (progress != null)
               progress.onError(message);
         }

         @Override
         public void onFileInUseError(String message)
         {
            resumeAutosave();
            if (progress != null)
               progress.onFileInUseError(message);
         }

         private void resumeAutosave()
         {
            if (autosaver_ != null)
               autosaver_.resume();

            // suspending the autosaver cancelled the backup that was due, and
            // kept edits made since from scheduling one
            backUpPendingChanges();
         }
      });
   }

   // Don't call this when a backup fails: a session that keeps refusing them
   // would be sent one after another.
   private void backUpPendingChanges()
   {
      if (!stopped_ && changesPending_ && autosaver_ != null)
         autosaver_.nudge();
   }

   // Returns false if there was nothing to save. The progress indicator, if any,
   // is told how the save went only when this returns true.
   private boolean doSave(String path,
                          String fileType,
                          String encoding,
                          boolean retryWrite,
                          SaveIndicator progress)
   {
      boolean didSave;
      try
      {
         didSave = doSaveImpl(path, fileType, encoding, retryWrite, progress);
      }
      catch (Exception ex)
      {
         // log the exception that caused the problem (not all progress
         // indicators, even if present, will report it)
         Debug.log("Exception occurred during save: ");
         Debug.logException(ex);

         // report error to progress indicator if present
         if (progress != null)
         {
            progress.onError(constants_.couldNotSavePathPlusMessage(
                  getDisplayPath(path),
                  ex.getMessage()));
         }

         didSave = true;
      }

      // Update marks after document save
      Scheduler.get().scheduleDeferred(new ScheduledCommand()
      {
         @Override
         public void execute()
         {
            if (docDisplay_.isVimModeOn())
            {
               String oldMarksSpec = "";
               if (hasProperty("marks"))
                  oldMarksSpec = getProperty("marks");

               String newMarksSpec = VimMarks.encode(docDisplay_.getMarks());
               if (oldMarksSpec != newMarksSpec)
                  setProperty("marks", newMarksSpec);
            }
         }
      });

      return didSave;
   }

   private boolean doSaveImpl(final String path,
                              final String fileType,
                              final String encoding,
                              final boolean retryWrite,
                              final SaveIndicator progress)
   {
      // Mark the moment we take the editor's contents, so that an edit made
      // while the save is in flight doesn't reset the change tracker to a
      // version we never sent to the server.
      final int savedVersion = changeTracker_.getVersion();

      final String newContents = docDisplay_.getCode();
      final String hash = sourceDoc_.getHash();
      final String foldSpec = getEditorFoldSpec();
      final JsArray<ChunkDefinition> newChunkDefs = chunkDefProvider_.getChunkDefs();

      // Don't auto-save when there are no changes. In addition to being
      // wasteful, it causes the server to think the document is dirty.
      if (path == null && fileType == null &&
          sessionHas(newContents, foldSpec, newChunkDefs))
      {
         changesPending_ = false;
         return false;
      }

      SubstringDiff diff = new SubstringDiff(sourceDoc_.getContents(), newContents);

      try
      {
         if (path != null)
         {
            // notify that a save is underway (for collaborative editing)
            eventBus_.fireEvent(new SaveInitiatedEvent(path, getId()));
         }
      }
      catch (Exception e)
      {
         Debug.logException(e);
      }

      isSaving_ = true;
      lastSaveId_ += 1;
      final int saveId = lastSaveId_;
      server_.saveDocumentDiff(
            sourceDoc_.getId(),
            path,
            fileType,
            encoding,
            foldSpec,
            newChunkDefs,
            diff.getReplacement(),
            diff.getOffset(),
            diff.getLength(),
            diff.isValid(),
            hash,
            retryWrite,
            new ServerRequestCallback<String>()
            {
               @Override
               public void onError(ServerError error)
               {

                  // Always log save errors.
                  Debug.logError(error);

                  // This save is over. Whoever is told so below can start
                  // another, or wait for that one.
                  updateChangesPending();
                  if (saveId == lastSaveId_)
                     isSaving_ = false;

                  // A save to a file doesn't wait for a backup in flight. If
                  // one was started since, it keeps the commands given since,
                  // but no older ones: they can be from before a restart of R.
                  List<SaveCompleteCommand> waiting = new ArrayList<>();
                  for (SaveCompleteCommand command : saveCommands_)
                  {
                     if (command.saveId_ <= saveId)
                        waiting.add(command);
                  }
                  saveCommands_.removeAll(waiting);

                  // Report errors to indicator.
                  String errorMessage = constants_.errorSavingPathPlusMessage(
                     getDisplayPath(path),
                     error.getUserMessage());

                  if (progress != null)
                  {
                     if (isFileInUseError(error))
                        progress.onFileInUseError(errorMessage);
                     else
                        progress.onError(errorMessage);
                  }

                  // Attempt to report save error.
                  try
                  {
                     if (path != null)
                        eventBus_.fireEvent(new SaveFailedEvent(path, getId()));

                     // Backups too: a command left waiting would run after some
                     // later save, which can be in another R session.
                     for (SaveCompleteCommand command : waiting)
                        command.onError(errorMessage);
                  }
                  catch (Exception e)
                  {
                     Debug.logException(e);
                  }
               }

               @Override
               public void onResponseReceived(String newHash)
               {
                  if (newHash != null)
                  {
                     // If the document hasn't changed further since the version
                     // we saved, then we know we're all synced up.
                     try
                     {
                        if (changeTracker_.getVersion() == savedVersion)
                           changeTracker_.reset();

                        // update the foldSpec and newChunkDefs so we
                        // can use them for change detection the next
                        // time around
                        sourceDoc_.setFoldSpec(foldSpec);
                        sourceDoc_.getNotebookDoc().setChunkDefs(newChunkDefs);

                        onSuccessfulUpdate(newContents,
                                           newHash,
                                           path,
                                           fileType,
                                           encoding);
                     }
                     catch (Exception ex)
                     {
                        // log exception, but continue (we want to guarantee the
                        // progress indicator is updated)
                        Debug.log("Exception in post-save update " + path +
                                  " to " + newHash + ": " + ex.getMessage());
                     }
                     if (progress != null)
                        progress.onCompleted();

                     // let anyone interested know we just saved
                     onSaveComplete();
                     SaveFileEvent saveEvent = new SaveFileEvent(path, fileType, encoding);
                     docDisplay_.fireEvent(saveEvent);
                     eventBus_.fireEvent(saveEvent);
                     isSaving_ = false;
                  }
                  else if (hash != sourceDoc_.getHash())
                  {
                     // We just hit a race condition where two updates
                     // happened at once. Try again.
                     doSave(path, fileType, encoding, retryWrite, progress);
                  }
                  else
                  {
                     // Diff-based save failed; fall back to full save
                     server_.saveDocument(
                           sourceDoc_.getId(),
                           path,
                           fileType,
                           encoding,
                           foldSpec,
                           newChunkDefs,
                           newContents,
                           retryWrite,
                           this);
                  }
               }
            });

      return true;
   }

   private String getEditorFoldSpec()
   {
      return Fold.encode(Fold.flatten(docDisplay_.getFolds()));
   }

   // Whether the session's copy of the document matches this editor state.
   private boolean sessionHas(String contents,
                              String foldSpec,
                              JsArray<ChunkDefinition> chunkDefs)
   {
      String sessionContents = sourceDoc_.getContents();

      // This is necessary due to us adding an extra \n to empty
      // documents, which we have to do or else CodeMirror starts
      // acting funny. If we add the extra \n but don't do this
      // check, then reloading the browser causes empty documents
      // to appear dirty.
      if (sessionContents.length() == 0 && contents == "\n")
         return true;

      return contents == sessionContents &&
             foldSpec == sourceDoc_.getFoldSpec() &&
             (chunkDefs == null ||
              ChunkDefinition.equalTo(chunkDefs, sourceDoc_.getNotebookDoc().getChunkDefs()));
   }

   // Only a Windows session reports Win32 error codes.
   private static boolean isFileInUseError(ServerError error)
   {
      ServerErrorCause cause = error.getCause();
      return BrowseCap.isWindowsDesktop() &&
             cause != null &&
             cause.isWindowsSharingViolation();
   }

   private void onSaveComplete()
   {
      for (SaveCompleteCommand command : saveCommands_)
         command.onCompleted();
      saveCommands_.clear();
   }

   // What to call the document in an error message: a backup has no path, as it
   // isn't saved to a file.
   private String getDisplayPath(String savePath)
   {
      return StringUtil.firstNotNullOrEmpty(new String[] {
            savePath,
            sourceDoc_.getPath(),
            getProperty("tempName"),
            "<unknown>"
      });
   }

   private void onSuccessfulUpdate(String contents,
                                   String hash,
                                   String path,
                                   String fileType,
                                   String encoding)
   {
      sourceDoc_.setContents(contents);
      sourceDoc_.setHash(hash);
      if (path != null)
      {
         sourceDoc_.setDirty(false);
         sourceDoc_.setPath(path);
      }
      if (fileType != null)
      {
         sourceDoc_.setType(fileType);
      }
      if (encoding != null)
         sourceDoc_.setEncoding(encoding);

      updateChangesPending();

      // An edit undone while this save was in flight looked backed up when its
      // own backup was due, as the session did not have the edit yet.
      backUpPendingChanges();
   }

   // For when a save is over. Edits made while it was in flight were not part
   // of it, and one that failed may have had nothing in it to back up.
   private void updateChangesPending()
   {
      changesPending_ = !sessionHas(
            docDisplay_.getCode(),
            getEditorFoldSpec(),
            chunkDefProvider_.getChunkDefs());
   }

   public boolean hasPendingChanges()
   {
      return changesPending_;
   }

   public boolean sourceOnSave()
   {
      return sourceDoc_.sourceOnSave();
   }

   public void setSourceOnSave(final boolean shouldSourceOnSave,
                               final ProgressIndicator progress)
   {
      if (sourceDoc_.sourceOnSave() == shouldSourceOnSave)
         return;

      server_.setSourceDocumentOnSave(
            sourceDoc_.getId(),
            shouldSourceOnSave,
            new ServerRequestCallback<VoidResponse>()
            {
               @Override
               public void onError(ServerError error)
               {
                  Debug.logError(error);
                  if (progress != null)
                     progress.onError(error.getUserMessage());
               }

               @Override
               public void onResponseReceived(VoidResponse response)
               {
                  sourceDoc_.setSourceOnSave(shouldSourceOnSave);

                  eventBus_.fireEvent(new SourceOnSaveChangedEvent());

                  if (progress != null)
                     progress.onCompleted();
               }
            });
   }

   public boolean hasProperty(String propertyName)
   {
      return sourceDoc_.getProperties().hasKey(propertyName);
   }

   public String getProperty(String propertyName)
   {
      JsObject properties = sourceDoc_.getProperties();
      return properties.getString(propertyName);
   }

   public String getProperty(String propertyName, String defaultValue)
   {
      if (hasProperty(propertyName))
         return getProperty(propertyName);
      return defaultValue;
   }

   public boolean getBoolProperty(String propertyName, boolean defaultValue)
   {
      if (hasProperty(propertyName))
         return getProperty(propertyName) == PROPERTY_TRUE;
      return defaultValue;
   }

   public void setBoolProperty(String propertyName, boolean value)
   {
      setProperty(propertyName, value ? PROPERTY_TRUE : PROPERTY_FALSE);
   }

   public void setProperty(String name,
                           String value,
                           ProgressIndicator progress)
   {
      HashMap<String, String> props = new HashMap<>();
      props.put(name, value);
      modifyProperties(props, progress);
   }

   public void setProperty(String name, String value)
   {
      setProperty(name, value, null);
   }

   /**
    * Applies the values in the given HashMap to the document's property bag.
    * This does NOT replace all of the doc's properties on the server; any
    * properties that already exist but are not present in the HashMap, are
    * left unchanged. If a HashMap entry has a null value, that property
    * should be removed.
    */
   public void modifyProperties(final HashMap<String, String> properties,
                                final ProgressIndicator progress)
   {
      server_.modifyDocumentProperties(
            sourceDoc_.getId(),
            properties,
            new ServerRequestCallback<VoidResponse>()
            {
               @Override
               public void onError(ServerError error)
               {
                  Debug.logError(error);
                  if (progress != null)
                     progress.onError(error.getUserMessage());
               }

               @Override
               public void onResponseReceived(VoidResponse response)
               {
                  applyProperties(sourceDoc_.getProperties(), properties);
                  if (progress != null)
                     progress.onCompleted();
               }
            });
   }
   
   public static void modifyProperties(SourceServerOperations server,
                                       SourceDocument document,
                                       final HashMap<String, String> properties,
                                       final ProgressIndicator progress)
   {
      server.modifyDocumentProperties(
            document.getId(),
            properties,
            new ServerRequestCallback<VoidResponse>()
            {
               @Override
               public void onError(ServerError error)
               {
                  Debug.logError(error);
                  if (progress != null)
                     progress.onError(error.getUserMessage());
               }

               @Override
               public void onResponseReceived(VoidResponse response)
               {
                  if (progress != null)
                     progress.onCompleted();
               }
            });
   }

   public void modifyProperties(final HashMap<String, String> properties)
   {
      modifyProperties(properties, null);
   }

   public HandlerRegistration addPropertyValueChangeHandler(
         final String propertyName,
         final ValueChangeHandler<String> handler)
   {
      if (!propertyChangeHandlers_.containsKey(propertyName))
            propertyChangeHandlers_.put(
                  propertyName, new ValueChangeHandlerManager<>(this));
      return propertyChangeHandlers_.get(propertyName).addValueChangeHandler(
            handler);
   }

   private void applyProperties(JsObject properties,
                                HashMap<String, String> newProperties)
   {
      for (Map.Entry<String, String> entry : newProperties.entrySet())
      {
         if (entry.getValue() == null)
            properties.unset(entry.getKey());
         else
            properties.setString(entry.getKey(), entry.getValue());
         if (propertyChangeHandlers_.containsKey(entry.getKey()))
         {
            ValueChangeEvent.fire(
                  propertyChangeHandlers_.get(entry.getKey()),
                  entry.getValue());
         }
      }
   }

   public void withChangeDetectionSuspended(Command command)
   {
      try
      {
         suspendDetectChanges_ += 1;
         command.execute();
      }
      finally
      {
         suspendDetectChanges_ -= 1;
      }
   }

   public void onValueChange(ValueChangeEvent<VoidResponse> voidValueChangeEvent)
   {
      nudgeAutosave();
   }

   @Override
   public void onFoldChange(FoldChangeEvent event)
   {
      nudgeAutosave();
   }

   public void nudgeAutosave()
   {
      if (suspendDetectChanges_ > 0)
         return;

      changesPending_ = true;
      if (autosaver_ != null)
         autosaver_.nudge();
   }

   public String getPath()
   {
      return sourceDoc_.getPath();
   }

   public String getContents()
   {
      return sourceDoc_.getContents();
   }

   public SourceDocument getDoc()
   {
      return sourceDoc_;
   }

   public void stop()
   {
      stopped_ = true;

      if (autosaver_ != null)
         autosaver_.suspend();

      if (closeHandlerReg_ != null)
      {
         closeHandlerReg_.removeHandler();
         closeHandlerReg_ = null;
      }

      if (lastChanceSaveHandlerReg_ != null)
      {
         lastChanceSaveHandlerReg_.removeHandler();
         lastChanceSaveHandlerReg_ = null;
      }

      if (restartStatusHandlerReg_ != null)
      {
         restartStatusHandlerReg_.removeHandler();
         restartStatusHandlerReg_ = null;
      }
   }

   public void revert()
   {
      revert(null, false);
   }

   public void revert(Command onCompleted, boolean ignoreDeletes)
   {
      server_.revertDocument(
            sourceDoc_.getId(),
            sourceDoc_.getType(),
            new ReopenFileCallback(onCompleted, ignoreDeletes));
   }

   public void reopenWithEncoding(String encoding)
   {
      reopenWithEncoding(encoding, null);
   }

   public void reopenWithEncoding(String encoding, Command onCompleted)
   {
      server_.reopenWithEncoding(
            sourceDoc_.getId(),
            encoding,
            new ReopenFileCallback(onCompleted, false));
   }

   public void ignoreExternalEdit()
   {
      // Warning: This leaves the sourceDoc_ with a stale LastModifiedDate
      // but we don't use it.
      server_.ignoreExternalEdit(sourceDoc_.getId(), new SimpleRequestCallback<>());
   }

   public String getEncoding()
   {
      return sourceDoc_.getEncoding();
   }

   public boolean isAscii()
   {
      String code = docDisplay_.getCode();
      for (int i = 0; i < code.length(); i++)
         if (code.charAt(i) >= 128)
            return false;
      return true;
   }

   public String getId()
   {
      return sourceDoc_.getId();
   }
   
   public String getType()
   {
      return sourceDoc_.getType();
   }

   private void createAutosaver()
   {
      if (autosaver_ == null)
      {
         autosaver_ = new DebouncedCommand(prefs_.autoSaveMs())
         {
            @Override
            protected void execute()
            {
               maybeAutoSave();
            }
         };
      }
   }

   private int suspendDetectChanges_ = 0;
   private boolean changesPending_ = false;

   // The session no longer has the document, though a save can be in flight.
   private boolean stopped_ = false;

   private final ChangeTracker changeTracker_;
   private final SourceServerOperations server_;
   private final DocDisplay docDisplay_;
   private SourceDocument sourceDoc_;
   private final ProgressIndicator progress_;
   private final DirtyState dirtyState_;
   private final EventBus eventBus_;
   private DebouncedCommand autosaver_;
   private final UserPrefs prefs_;
   private ApplicationQuit quit_;
   private WorkbenchContext workbenchContext_;
   private HandlerRegistration closeHandlerReg_;
   private HandlerRegistration lastChanceSaveHandlerReg_;
   private HandlerRegistration restartStatusHandlerReg_;
   private boolean isSaving_;
   private int lastSaveId_ = 0;
   private final List<SaveCompleteCommand> saveCommands_;
   private final HashMap<String, ValueChangeHandlerManager<String>> propertyChangeHandlers_;
   private final ChunkDefinition.Provider chunkDefProvider_;
   private boolean loggedAutosaveError_ = false;
   private boolean saveErrorShown_ = false;

   public final static String PROPERTY_TRUE = "true";
   public final static String PROPERTY_FALSE = "false";
   private static final ViewsSourceConstants constants_ = GWT.create(ViewsSourceConstants.class);
   private static final EditorsTextConstants editorsTextConstants_ = GWT.create(EditorsTextConstants.class);

}
