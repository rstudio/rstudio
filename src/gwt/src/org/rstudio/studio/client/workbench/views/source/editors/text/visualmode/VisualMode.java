/*
 * VisualMode.java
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

package org.rstudio.studio.client.workbench.views.source.editors.text.visualmode;

import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;

import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.DebouncedCommand;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.PreemptiveTaskQueue;
import org.rstudio.core.client.Rendezvous;
import org.rstudio.core.client.SerializedCommand;
import org.rstudio.core.client.SerializedCommandQueue;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.dom.WindowEx;
import org.rstudio.core.client.patch.TextChange;
import org.rstudio.core.client.widget.HasFindReplace;
import org.rstudio.core.client.widget.ProgressPanel;
import org.rstudio.core.client.widget.ToolbarButton;
import org.rstudio.core.client.widget.images.ProgressImages;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.Value;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.common.presentation2.model.PresentationEditorLocation;
import org.rstudio.studio.client.palette.model.CommandPaletteEntryProvider;
import org.rstudio.studio.client.palette.model.CommandPaletteEntrySource;
import org.rstudio.studio.client.panmirror.PanmirrorChanges;
import org.rstudio.studio.client.panmirror.PanmirrorCode;
import org.rstudio.studio.client.panmirror.PanmirrorContext;
import org.rstudio.studio.client.panmirror.PanmirrorKeybindings;
import org.rstudio.studio.client.panmirror.PanmirrorOptions;
import org.rstudio.studio.client.panmirror.PanmirrorSelection;
import org.rstudio.studio.client.panmirror.PanmirrorSetMarkdownResult;
import org.rstudio.studio.client.panmirror.PanmirrorWidget;
import org.rstudio.studio.client.panmirror.command.PanmirrorCommands;
import org.rstudio.studio.client.panmirror.events.PanmirrorBlurEvent;
import org.rstudio.studio.client.panmirror.events.PanmirrorFocusEvent;
import org.rstudio.studio.client.panmirror.events.PanmirrorNavigationEvent;
import org.rstudio.studio.client.panmirror.events.PanmirrorStateChangeEvent;
import org.rstudio.studio.client.panmirror.events.PanmirrorUpdatedEvent;
import org.rstudio.studio.client.panmirror.location.PanmirrorEditingLocation;
import org.rstudio.studio.client.panmirror.location.PanmirrorEditingOutlineLocation;
import org.rstudio.studio.client.panmirror.location.PanmirrorEditingOutlineLocationItem;
import org.rstudio.studio.client.panmirror.outline.PanmirrorOutlineItem;
import org.rstudio.studio.client.panmirror.outline.PanmirrorOutlineItemType;
import org.rstudio.studio.client.panmirror.pandoc.PanmirrorPandocFormat;
import org.rstudio.studio.client.panmirror.ui.PanmirrorUIDisplay;
import org.rstudio.studio.client.panmirror.uitools.PanmirrorUITools;
import org.rstudio.studio.client.panmirror.uitools.PanmirrorUIToolsSource;
import org.rstudio.studio.client.server.VoidServerRequestCallback;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.output.lint.model.LintItem;
import org.rstudio.studio.client.workbench.views.source.Source;
import org.rstudio.studio.client.workbench.views.source.ViewsSourceConstants;
import org.rstudio.studio.client.workbench.views.source.editors.text.AceEditor;
import org.rstudio.studio.client.workbench.views.source.editors.text.DocDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.text.Scope;
import org.rstudio.studio.client.workbench.views.source.editors.text.ScopeList;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTargetRMarkdownHelper;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditorContainer;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Position;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.EditingTargetSelectedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.findreplace.FindReplaceBar;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.ChunkDefinition;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBar;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBarPopupMenu;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBarPopupRequest;
import org.rstudio.studio.client.workbench.views.source.editors.text.visualmode.events.VisualModeSpellingAddToDictionaryEvent;
import org.rstudio.studio.client.workbench.views.source.events.DocFocusedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SourceDocAddedEvent;
import org.rstudio.studio.client.workbench.views.source.model.DirtyState;
import org.rstudio.studio.client.workbench.views.source.model.DocUpdateSentinel;
import org.rstudio.studio.client.workbench.views.source.model.SourcePosition;
import org.rstudio.studio.client.workbench.views.source.model.SourceServerOperations;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.event.logical.shared.ValueChangeHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.MenuItem;
import com.google.inject.Inject;

import elemental2.core.JsObject;
import jsinterop.base.Js;


public class VisualMode implements VisualModeEditorSync,
                                   CommandPaletteEntrySource,
                                   SourceDocAddedEvent.Handler,
                                   VisualModeSpelling.Context,
                                   VisualModeConfirm.Context,
                                   VisualModeSpellingAddToDictionaryEvent.Handler
{
   public VisualMode(TextEditingTarget target,
                     TextEditingTarget.Display view,
                     TextEditingTargetRMarkdownHelper rmarkdownHelper,
                     DocDisplay docDisplay,
                     DirtyState dirtyState,
                     DocUpdateSentinel docUpdateSentinel,
                     EventBus eventBus,
                     FileTypeRegistry fileTypes,
                     final ArrayList<HandlerRegistration> releaseOnDismiss)
   {
      RStudioGinjector.INSTANCE.injectMembers(this);
      
      target_ = target;
      view_ = view;
      docDisplay_ = docDisplay;
      dirtyState_ = dirtyState;
      docUpdateSentinel_ = docUpdateSentinel;
      events_ = eventBus;
      fileTypes_ = fileTypes;
      progress_ = new ProgressPanel(ProgressImages.createSmall(), 200);
      
      // create peer helpers
      visualModeFormat_ = new VisualModePanmirrorFormat(docUpdateSentinel_, docDisplay_, target_, view_);
      visualModeChunks_ = new VisualModeChunks(docUpdateSentinel_, docDisplay_, target_, events_, fileTypes_, releaseOnDismiss, this);
      visualModeLocation_ = new VisualModeEditingLocation(docUpdateSentinel_, docDisplay_);
      visualModeWriterOptions_ = new VisualModeMarkdownWriter(docUpdateSentinel_, docDisplay_, visualModeFormat_);
      visualModeNavigation_ = new VisualModeNavigation(navigationContext_);
      visualModeConfirm_ = new VisualModeConfirm(docUpdateSentinel_, docDisplay, target_, this);
      visualModeSpelling_ = new VisualModeSpelling(docUpdateSentinel_, docDisplay, this);
      visualModeContext_ = new VisualModePanmirrorContext(
         docUpdateSentinel_, 
         target_, 
         visualModeChunks_, 
         visualModeFormat_,
         visualModeSpelling_
      );
      
      // create widgets that the rest of startup (e.g. manageUI) may rely on
      initWidgets(releaseOnDismiss);
      
      // subscribe to source doc added
      releaseOnDismiss.add(eventBus.addHandler(SourceDocAddedEvent.TYPE, this));
      
      // subscribe to spelling invalidation event
      releaseOnDismiss.add(eventBus.addHandler(VisualModeSpellingAddToDictionaryEvent.TYPE, this));
             
      // manage UI (then track changes over time)
      manageUI(isActivated(), false);
      releaseOnDismiss.add(onDocPropChanged(TextEditingTarget.RMD_VISUAL_MODE, (value) -> {
         manageUI(isActivated(), true);
      }));
      
      // sync to outline visible prop
      releaseOnDismiss.add(onDocPropChanged(TextEditingTarget.DOC_OUTLINE_VISIBLE, (value) -> {
         if (isVisualEditorActive()) 
         {
            withPanmirror(() -> {
               panmirror_.showOutline(getOutlineVisible(), getOutlineWidth(), true);
            });
         }
      }));
   } 
   
   /**
    * Classification of synchronization types from the visual editor to the code
    * editor.
    */
   public enum SyncType
   {
      // A normal synchronization (usually performed on idle)
      SyncTypeNormal,
      
      // A synchronization performed prior to executing code
      SyncTypeExecution,
      
      // A synchronization performed in order to activate the code editor
      SyncTypeActivate
   }
   
   @Inject
   public void initialize(Commands commands,
                          UserPrefs prefs,
                          SourceServerOperations source,
                          Session session)
   {
      commands_ = commands;
      prefs_ = prefs;
      source_ = source;
      session_ = session;
   }
   
   public void onDismiss()
   {
      if (visualModeChunks_ != null)
         visualModeChunks_.onDismiss();

      if (visualModeContext_ != null)
         visualModeContext_.onDismiss();
   }
   
   private void initWidgets(ArrayList<HandlerRegistration> releaseOnDismiss)
   {
      findReplaceButton_ = new ToolbarButton(
         ToolbarButton.NoText,
         constants_.findOrReplace(),
         FindReplaceBar.getFindIcon(),
         (event) -> {
            HasFindReplace findReplace = getFindReplace();
            boolean show = !findReplace.isFindReplaceShowing();
            boolean capturedByMouse = findReplaceButtonMouseCapture_;
            String searchTerm = findReplaceButtonSearchTerm_;
            clearFindReplaceButtonSearchTerm();

            if (show)
            {
               if (capturedByMouse)
                  showFindReplace(searchTerm);
               else
                  showFindReplace();
            }
            else
               findReplace.showFindReplace(false);
         }
      );

      // Read the selection before the click moves focus off ProseMirror or an
      // embedded Ace editor. By the time the ClickHandler above runs, both
      // editors can already report no selection.
      findReplaceButton_.addMouseDownHandler((event) ->
      {
         findReplaceButtonMouseCapture_ = true;
         findReplaceButtonSearchTerm_ = getSearchSelection();
      });
      findReplaceButton_.addMouseUpHandler((event) ->
      {
         // ToolbarButton fires its synthetic click from its own mouse-up
         // handler before this one runs, so normal activation has consumed
         // the capture by now. This also clears a mouse-up that did not click.
         clearFindReplaceButtonSearchTerm();
      });
      findReplaceButton_.addMouseOutHandler((event) ->
      {
         // A drag off the button cancels ToolbarButton's synthetic click.
         clearFindReplaceButtonSearchTerm();
      });
      findReplaceButton_.addKeyDownHandler((event) ->
      {
         // Enter / Space will synthesize a click on key-press. Do not let a
         // cancelled mouse gesture supply that keyboard click's search term.
         clearFindReplaceButtonSearchTerm();
      });

      // A mouse released outside the application has no mouse-up or mouse-out
      // in this window. Drop its capture when the window loses focus so a
      // later programmatic or keyboard click cannot reuse a stale selection.
      releaseOnDismiss.add(WindowEx.addBlurHandler((event) ->
      {
         clearFindReplaceButtonSearchTerm();
      }));
   }

   private void clearFindReplaceButtonSearchTerm()
   {
      findReplaceButtonMouseCapture_ = false;
      findReplaceButtonSearchTerm_ = null;
   }
   
   public boolean isActivated()
   {
      return docUpdateSentinel_.getBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false);
   }
   
   
   public boolean isVisualEditorActive()
   {
      return view_.editorContainer().isWidgetActive(panmirror_);
   }

   // Whether focus is in the document's text: ProseMirror's contenteditable
   // root, or a code chunk's editor inside it. Chunk output and the outline
   // and find UI don't count.
   public boolean isContentFocused()
   {
      Element focused = DomUtils.getActiveElement();
      if (panmirror_ == null || focused == null)
         return false;

      for (Element root : DomUtils.getElementsByClassName(panmirror_.getElement(), "ProseMirror"))
      {
         if (root == focused)
            return true;

         if (root.isOrHasChild(focused) && focused.hasClassName("ace_text-input"))
            return true;
      }

      return false;
   }
   
   public void activate(ScheduledCommand completed)
   {
      if (!isActivated())
      {
         docUpdateSentinel_.setBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, true);
         manageUI(true, true, completed);
      }
      else if (isLoading_)
      {
         onReadyHandlers_.add(completed);
      }
      else
      {
         completed.execute();
      }
   }
   
   public void deactivate(ScheduledCommand completed)
   {
      if (isActivated())
      {
         docUpdateSentinel_.setBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false);
         manageUI(false, true, completed);
      }
      else
      {
         completed.execute();
      }
   }
   
   @Override
   public void syncToEditor(SyncType syncType)
   {
      syncToEditor(syncType, null);
   }

   @Override
   public void syncToEditor(SyncType syncType, Command ready)
   {
      // This is an asynchronous task, that we want to behave in a mostly FIFO
      // way when overlapping calls to syncToEditor are made.

      // Each syncToEditor operation can be thought of as taking place in three
      // phases:
      //
      // 1 - Synchronously gathering state from panmirror, and kicking off the
      //     async pandoc operation
      // 2 - The pandoc operation itself--this happens completely off the UI
      //     thread (in a different process in fact)
      // 3 - With the result from pandoc, do some synchronous processing, sync
      //     the source editor, and invoke the `ready` parameter
      //
      // Part 2 is a "pure" operation so it doesn't matter when it runs. What
      // matters is that phase 1 gathers state at the moment it's called, and
      // if there are multiple operations in progress simultaneously, that the
      // order in which different phase 3's are invoked reflect the order the
      // operations were started. For example, if syncToEditor was called once
      // (A) and then again (B), any of these sequences are fine:
      //   A1->A2->A3->B1->B2->B3
      //   A1->B1->A2->B2->A3->B3
      // or even
      //   A1->B1->B2->A2->A3->B3
      // but NOT
      //   A1->A2->B1->B2->B3->A3
      //
      // because if A1 comes before B1, then A3 must come before B3.

      // Our plan of execution is:
      // 1. Start the async operation
      // 2a. Wait for the async operation to finish
      // 2b. Wait for all preceding async operations to finish
      // 3. Run our phase 3 logic and ready.execute()
      // 4. Signal to the next succeeding async operation (if any) that we're
      //    done

      // We use syncToEditorQueue_ to enforce the FIFO ordering. Because we
      // don't know whether the syncToEditorQueue_ or the pandoc operation will
      // finish first, we use a Rendezvous object to make sure both conditions
      // are satisfied before we proceed.
      Rendezvous rv = new Rendezvous(2);

      syncToEditorQueue_.addCommand(new SerializedCommand() {
         @Override
         public void onExecute(Command continuation)
         {
            // We pass false to arrive() because it's important to not invoke
            // the continuation before our phase 3 work has completed; the whole
            // point is to enforce ordering of phase 3.
            rv.arrive(() -> {
               continuation.execute();
            }, false);
         }
      });

      if (isVisualEditorActive() && (syncType == SyncType.SyncTypeActivate || isDirty_)) {
         // set flags
         isDirty_ = false;
         
         withPanmirror(() -> {
            
            VisualModeMarkdownWriter.Options writerOptions = 
                  visualModeWriterOptions_.optionsFromConfig(panmirror_.getPandocFormatConfig(true));
            
            panmirror_.getMarkdown(writerOptions.options, kSerializationProgressDelayMs, 
                                   new CommandWithArg<JsObject>() {
               @Override
               public void execute(JsObject obj)
               {
                  PanmirrorCode markdown = Js.uncheckedCast(obj);
                  rv.arrive(() ->
                  {
                     try
                     {
                        if (markdown == null)
                        {
                           // note that ready.execute() is never called in the error case
                           return;
                        }
   
                        // we are about to mutate the document, so create a single
                        // shot handler that will adjust the known position of
                        // items in the outline (we do this opportunistically
                        // unless executing code)
                        if (markdown.location != null && syncType != SyncType.SyncTypeExecution)
                        {
                            alignScopeTreeAfterUpdate(markdown.location);
                        }
                        
                        // we used to apply diffs here unless the wrapChanged (which was too expensive
                        // for the diff-match-patch algorithem), now we *never* apply diffs b/c
                        // we had some reports of source editor corruption. when investigating
                        // this, also noted that we turned off diff changes already for the cannonical
                        // source transform b/c we actually did find another case that confused the
                        // algorithm enough to cause data corrupt there. if there is one case there
                        // are certainly others, so we are going to turn this off entirely unless/until
                        // we understand its limitations better
                        /*
                        if (!writerOptions.wrapChanged) 
                        {
                           TextEditorContainer.Changes changes = toEditorChanges(markdown);
                           getSourceEditor().applyChanges(changes, syncType == SyncType.SyncTypeActivate); 
                        }
                        else
                        {
                           getSourceEditor().setCode(markdown.code);
                        }
                        */
                        
                        // always set all of the code (no diffs, see comment above)
                        getSourceEditor().setCode(markdown.code);
                        
                        // if the format comment has changed then show the reload prompt
                        if ((panmirrorFormatConfig_ != null) && panmirrorFormatConfig_.requiresReload())
                        {
                           view_.showPanmirrorFormatChanged(() ->
                           {
                              // dismiss the warning bar
                              view_.hideWarningBar();
                              
                              // reset toolbar widgets (they'll be rebuilt on refresh)
                              view_.getMarkdownToolbar().resetDisplay(true);
                              
                              // this will trigger the refresh b/c the format changed
                              syncFromEditorIfActivated(true);
                           });
                        }
                        
                        if (markdown.location != null && syncType == SyncType.SyncTypeExecution)
                        {
                           // if syncing for execution, force a rebuild of the scope tree 
                           alignScopeOutline(markdown.location);
                        }
                        else
                        {
                           syncSourceOutlineLocation();
                        }
   
                        // invoke ready callback if supplied
                        if (ready != null)
                        {
                           ready.execute();
                        }
                     }
                     catch(Exception ex)
                     {
                        Debug.logToConsole("Unexpected error occurred during syncToEditor");
                        Debug.logException(ex);
                     }
                  }, true);  
               } 
            });
         });
      } else {
         // Even if ready is null, it's important to arrive() so the
         // syncToEditorQueue knows it can continue
         rv.arrive(() ->
         {
            if (ready != null) {
               ready.execute();
            }
         }, true);
      }
   }


   @Override
   public void syncFromEditorIfActivated()
   {
      syncFromEditorIfActivated(false);
   }

   private void syncFromEditorIfActivated(boolean focus)
   {
      if (isActivated()) 
      {
         // new editor content about to be sent to prosemirror, validate that we can edit it
         String invalid = validateActivation();
         if (invalid != null)
         {
            deactivateForInvalidSource(invalid);
            return;
         }
         
         // get reference to the editing container 
         TextEditorContainer editorContainer = view_.editorContainer();
         
         // show progress
         progress_.beginProgressOperation(400);
         editorContainer.activateWidget(progress_);
         
         syncFromEditor((success) -> {
            // clear progress
            progress_.endProgressOperation();
            
            // re-activate panmirror widget; if the user has moved focus elsewhere
            // in the meantime, leave it there
            boolean focusLost = Document.get().getBody().equals(DomUtils.getActiveElement());
            editorContainer.activateWidget(panmirror_, focus && focusLost);
            
         }, false);
      }
   }
   
   
   @Override
   public void syncFromEditor(final CommandWithArg<Boolean> done, boolean focus)
   {      
      // flag to prevent the document being set to dirty when loading
      // from source mode
      loadingFromSource_ = true;
      
      // if there is a previous format comment and it's changed then
      // we need to tear down the editor instance and create a new one
      if (panmirrorFormatConfig_ != null && panmirrorFormatConfig_.requiresReload()) 
      {
         panmirrorFormatConfig_ = null;

         // The idle commands belong to the editor being torn down and read
         // panmirror_ when they fire; a pending one would otherwise land in
         // the window before the replacement editor exists.
         syncOnIdle_.suspend();
         saveLocationOnIdle_.suspend();
         displayLocationOnIdle_.suspend();

         panmirror_.destroy();
         view_.editorContainer().removeWidget(panmirror_);
         panmirror_ = null;

         // The find bar can clear activeEditor_ while deliberately leaving
         // chunk commands enabled. A format reload has no chunk to restore,
         // so the active document must revoke those global commands now.
         cursorInCodeEditor_ = false;
         if (target_.isActiveDocument())
            setCodeCommandsEnabled(false);
      }
      
      withPanmirror(() -> {
         
         final String editorCode = getEditorCode();
         
         final VisualModeMarkdownWriter.Options writerOptions = visualModeWriterOptions_.optionsFromCode(editorCode);
          
         // serialize these calls (they are expensive on both the server side for the call(s)
         // to pandoc, and on the client side for initialization of the editor (esp. ace editors)
         setMarkdownQueue_.addTask(new PreemptiveTaskQueue.Task()
         {
            @Override
            public String getLabel()
            {
               return target_.getTitle();
            }
            
            @Override
            public boolean shouldPreempt()
            {
               return target_.isActiveDocument();
            }
           
            @Override
            public void execute(final Command taskDone)
            {
               // join done commands
               final CommandWithArg<Boolean> allDone = (result) -> {
                  taskDone.execute();
                  if (done != null)
                     done.execute(result);
               };
               
               panmirror_.setMarkdown(editorCode, writerOptions.options, true, kCreationProgressDelayMs, 
                     new CommandWithArg<JsObject>() {
                  @Override
                  public void execute(JsObject obj)
                  {
                     // get result
                     PanmirrorSetMarkdownResult result = Js.uncheckedCast(obj);

                     // update flags
                     isDirty_ = false;
                     loadingFromSource_ = false;
                     
                     // bail on error
                     if (result == null)
                     {
                        allDone.execute(false);
                        return;
                     }

                     // show warning and terminate if there was unparsed metadata. note that the other 
                     // option here would be to have setMarkdown send the unparsed metadata back to the
                     // server to generate yaml, and then include the metadata as yaml at end the of the
                     // document. this could be done using the method outlined here: 
                     //   https://github.com/jgm/pandoc/issues/2019 
                     // specifically using this template:
                     /*
                         $if(titleblock)$
                         $titleblock$
                         $else$
                         --- {}
                         $endif$
                      */
                     /// ...with this command line: 
                     /*
                         pandoc -t markdown --template=yaml.template foo.md
                      */
                     if (JsObject.keys(result.unparsed_meta).length > 0)
                     {
                        view_.showWarningBar(constants_.unableToActivateVisualModeYAML());
                        allDone.execute(false);
                        return;
                     }
                     
                     // if we failed to extract a source capsule then don't switch (as the user will have lost data)
                     if (hasSourceCapsule(result.canonical))
                     {
                        view_.showWarningBar(constants_.unableToActivateVisualModeParsingCode());
                        allDone.execute(false);
                        return;
                     }
                     
                     // if we have example lists then don't switdch
                     if (result.example_lists)
                     {
                        view_.showWarningBar(constants_.unableToActivateVisualModeDocumentContains());
                        allDone.execute(false);
                        return;
                     }

                     // clear progress (for possible dialog overlays created by confirmation)
                     progress_.endProgressOperation();
                     
                     // confirm if necessary
                     visualModeConfirm_.withSwitchConfirmation(
                           
                        // allow inspection of result
                        result, 
                        
                        // onConfirmed
                        () -> {
                           // if pandoc's view of the document doesn't match the editor's we 
                           // need to reset the editor's code (for both dirty state and 
                           // so that diffs are efficient)
                           if (result.canonical != editorCode)
                           {
                               // ensure we realign the scope tree after changing the code
                               alignScopeTreeAfterUpdate(result.location);
                               getSourceEditor().setCode(result.canonical);
                               markDirty();
                           }
                           
                           // completed
                           allDone.execute(true);
                           
                           // deferred actions
                           Scheduler.get().scheduleDeferred(() -> {
                              // if we are being focused it means we are switching from source mode, in that
                              // case sync our editing location to what it is in source 
                              if (focus)
                              { 
                                 // catch exceptions which occur here (can result from attempting to restore
                                 // an invalid position). generally we'd like to diagnose and fix instances
                                 // of this error in a more targeted fashion, however we are now at the point
                                 // of v1.4 release and the error results in an inability to switch to visual
                                 // mode, so we do more coarse grained error handling here
                                 try
                                 {
                                    panmirror_.spellingInvalidateAllWords();
                                    panmirror_.focus();
                                    panmirror_.setEditingLocation(
                                          visualModeLocation_.getSourceOutlineLocation(), 
                                          visualModeLocation_.savedEditingLocation()
                                          ); 
                                 }
                                 catch(Exception e)
                                 {
                                    Debug.logException(e);
                                 }
                              }
                              
                              // show any warnings
                              PanmirrorPandocFormat format = panmirror_.getPandocFormat();
                              if (result.unrecognized.length > 0) 
                              {
                                 view_.showWarningBar(constants_.unrecognizedPandocTokens(String.join(", ", result.unrecognized)));
                              } 
                              else if (format.warnings.invalidFormat.length() > 0)
                              {
                                 view_.showWarningBar(constants_.invalidPandocFormat(format.warnings.invalidFormat));
                              }
                              else if (format.warnings.invalidOptions.length > 0)
                              {
                                 view_.showWarningBar(constants_.unsupportedExtensionsForMarkdown(
                                         String.join(", ", format.warnings.invalidOptions)));;
                              }
                           });         
                        }, 
                        
                        // onCancelled
                        () -> {
                           allDone.execute(false);
                        }
                     ); 
                  }
               });
               
            }
         });
         
         
      });
   }
   
   public boolean canWriteCanonical()
   {
      return validateActivation() == null;
   }
 
   public void getCanonicalChanges(String code, CommandWithArg<PanmirrorChanges> completed)
   {   
      withPanmirror(() -> {
         VisualModeMarkdownWriter.Options writerOptions = visualModeWriterOptions_.optionsFromCode(code);
         panmirror_.getCanonical(code, writerOptions.options, kSerializationProgressDelayMs, 
                                 (markdown) -> {
            if  (markdown != null) 
            {
               // ensure that no source capsules have snuck in
               if (hasSourceCapsule(markdown))
               {
                  view_.showWarningBar(constants_.unableToParseMarkdownPleaseReport());
                  completed.execute(null);  
               }
               /*
                 We saw at least one situation where the diffs produced by diff-match-patch 
                 were not able to correctly capture the source changes (this has to do with
                 a \begin{}/\end{} tex chunk being turned into a raw tex block right before
                 an Rmd chunk). To be cautious we will now send the changes back as a single
                 set of transformed markdown. Since the entire changeset is already merged
                 into a single undo-able action by Ace, there shouldn't really be a 
                 perceivable change in user behavior here.
                */
               /*
               else if (!writerOptions.wrapChanged)
               {
                  PanmirrorUIToolsSource sourceTools = new PanmirrorUITools().source;
                  TextChange[] changes = sourceTools.diffChars(code, markdown, 1);
                  completed.execute(new PanmirrorChanges(null, changes));
               }
               */
               else
               {
                  completed.execute(new PanmirrorChanges(markdown, null));
               }
            }
            else
            {
               completed.execute(null);
            }
         });
      });
   }
   

   /**
    * Returns the width of the entire visual editor
    * 
    * @return The visual editor's width.
    */
   public int getPixelWidth()
   {
      return panmirror_.getOffsetWidth();
   }
   
   /**
    * Returns the width of the content inside the visual editor
    * 
    * @return Width of content.
    */
   public int getContentWidth()
   {
      Element[] elements = DomUtils.getElementsByClassName(panmirror_.getElement(), 
            "pm-content");
      if (elements.length < 1)
      {
         // if no root node, use the entire surface
         return getPixelWidth();
      }

      return elements[0].getOffsetWidth();
   }
   
   public void manageCommands()
   {
      // disable commands
      disableForVisualMode(
        // Disabled since we can't meaningfully select instances in several
        // embedded editors simultaneously
        commands_.findSelectAll(),

        // Disabled since we don't have line numbers in the visual editor
        commands_.goToLine(),

        // Editor splits are a source-mode feature; the split (if any) is
        // hidden along with the source editor while visual mode is active
        commands_.splitEditorRight(),
        commands_.splitEditorDown(),
        commands_.removeEditorSplit(),
        commands_.toggleEditorSplit(),
        commands_.focusOtherEditorSplit(),

        // The Git gutter is a source-editor feature; these would act on the
        // hidden source editor's cursor
        commands_.vcsNextChange(),
        commands_.vcsPreviousChange(),
        commands_.vcsRevertChange(),
        commands_.vcsShowChange(),
        commands_.vcsShowChangesSideBySide()
      );
      
      // Disable code commands unless the cursor is in a chunk editor. Leave
      // them alone when it is: this also runs on each command refresh, e.g.
      // when the document is edited or saved, and that must not turn them off
      // -- whether the chunk still has focus or has lent it to another pane.
      if (isActivated() && !cursorInCodeEditor_)
      {
         setCodeCommandsEnabled(false);
      }
   }
   
   
   public void unmanageCommands()
   {
      restoreDisabledForVisualMode();
      cursorInCodeEditor_ = false;
      setCodeCommandsEnabled(true);
   }
   
   public void insertChunk(String chunkPlaceholder, int rowOffset, int colOffset)
   {
      panmirror_.insertChunk(chunkPlaceholder, rowOffset, colOffset);
   }

   /**
    * Perform a command after synchronizing the selection state of the visual
    * editor. Note that the command will be passed a null position if focus is
    * not in a code editor (outside a code editor we can't map selection 1-1).
    *
    * @param command The command to perform; will be passed the exact cursor
    *    position if available.
    */
   public void performWithSelection(CommandWithArg<Position> command)
   {
      // Drive focus to the editing surface. This is necessary so we correctly
      // identify the active (focused) editor on which to perform the command.
      panmirror_.focus();
      
      // Perform the command in the active code editor, if any.
      visualModeChunks_.performWithSelection(command);
   }

   /**
    * Perform a command with the visual editor's active code editor. Focusing
    * panmirror restores the last editing selection after a toolbar, find bar,
    * or command palette has temporarily taken focus; without that handoff the
    * chunk's blur handler has already cleared activeEditor_.
    *
    * @param command The command to perform when focus resolves to a code chunk.
    */
   public void performWithActiveEditor(CommandWithArg<DocDisplay> command)
   {
      // Visual mode remains activated while its widget is rebuilt for a
      // format change. Commands in that window are unavailable; they must not
      // fall through to the hidden source editor.
      if (panmirror_ == null)
         return;

      panmirror_.focus();

      if (activeEditor_ != null)
         command.execute(activeEditor_);
   }

   /**
    * Inserts code at the visual editor's cursor: into the code editor holding
    * it, or else as a new R chunk at that position.
    *
    * @param code The code to insert.
    * @return Whether the code was inserted. It is not while the editor is
    *    being loaded, rebuilt or switched back to source, when the cursor is
    *    somewhere a chunk can't go (e.g. in a table, or in a document without
    *    code chunks), or when a new chunk would replace a selection.
    */
   public boolean insertCode(String code)
   {
      // A document still loading from source is about to be replaced, which
      // would discard the insert. So would one on its way back to source
      // mode: it is no longer activated, and what the source editor gets has
      // already been read from it.
      if (panmirror_ == null || !isActivated() || isLoading_ || loadingFromSource_)
         return false;

      // The pane the code came from holds focus. Returning it to the editing
      // surface restores the cursor and, in a code editor, activeEditor_.
      panmirror_.focus();

      if (activeEditor_ != null)
      {
         activeEditor_.insertCode(code, true);
         return true;
      }

      if (!panmirror_.isCommandEnabled(PanmirrorCommands.RCodeChunk))
         return false;

      // A new chunk replaces the selection, which may be a node (an image
      // that was clicked, say) as well as text. Only a bare cursor is safe.
      PanmirrorSelection selection = panmirror_.getSelection();
      if (selection.from != selection.to)
         return false;

      // End on an empty line, which is where the new chunk leaves the cursor,
      // so that code inserted next starts on a line of its own.
      String body = code.endsWith("\n") ? code : code + "\n";
      panmirror_.insertChunk("{r}\n" + body, 0, 0);
      return true;
   }

   /**
    * Perform a command with the visual editor's search selection after
    * restoring its editing surface. Preserve a live browser selection first:
    * after moving from a chunk into prose, Panmirror's tracked selection can
    * lag behind the DOM selection that the user just made.
    *
    * @param command The command to perform; passed null when the selection is
    *    empty or spans multiple lines.
    */
   public void performWithSearchSelection(CommandWithArg<String> command)
   {
      String browserSelection = getBrowserSearchSelection();
      boolean browserSelectionExists = hasBrowserTextSelection();

      if (panmirror_ != null)
         panmirror_.focus();

      String searchSelection;
      if (browserSelectionExists)
         searchSelection = browserSelection;
      else if (activeEditor_ != null)
         searchSelection = asSearchSelection(activeEditor_.getSelectionValue());
      else
         searchSelection = getSearchSelection();

      command.execute(searchSelection);
   }

   /**
    * Moves the cursor in source mode to the currently active outline item in visual mode.
    */
   public void syncSourceOutlineLocation()
   {
      visualModeLocation_.setSourceOutlineLocation(
              panmirror_.getEditingOutlineLocation());
   }

   
   public DocDisplay getActiveEditor()
   {
      return activeEditor_;
   }
   
   /**
    * Sets the active (currently focused) code chunk editor.
    * 
    * @param editor The current code chunk editor, or null if no code chunk
    *   editor has focus.
    */
   public void setActiveEditor(DocDisplay editor)
   {
      activeEditor_ = editor;
      
      if (editor != null)
      {
         // A code chunk has focus; enable code commands
         cursorInCodeEditor_ = true;
         setCodeCommandsEnabled(true);
      }
   }
   
   /**
    * Gives up the active editor because it is being destroyed. Command enabled
    * state is global, so an inactive document being closed must not change it;
    * only the active target may update that state.
    * 
    * @param editor The editor being destroyed.
    */
   public void onActiveEditorDestroyed(DocDisplay editor)
   {
      if (activeEditor_ != editor)
         return;

      setActiveEditor(null);
      cursorInCodeEditor_ = false;
      if (target_.isActiveDocument())
         setCodeCommandsEnabled(false);
   }
   
   /**
    * Sets the enabled state for code commands -- i.e. those that require
    * selection to be inside a chunk of code. We disable these outside code
    * chunks.
    * 
    * @param enabled Whether to enable code commands
    */
   private void setCodeCommandsEnabled(boolean enabled)
   {
      AppCommand[] commands = {
         commands_.commentUncomment(),
         commands_.codeCompletion(),
         commands_.executeCode(),
         commands_.executeCodeWithoutFocus(),
         commands_.executeCodeWithoutMovingCursor(),
         commands_.executeCurrentFunction(),
         commands_.executeCurrentLine(),
         commands_.executeCurrentParagraph(),
         commands_.executeCurrentSection(),
         commands_.executeCurrentStatement(),
         commands_.executeFromCurrentLine(),
         commands_.executeToCurrentLine(),
         commands_.expandRaggedSelection(),
         commands_.expandSelection(),
         commands_.extractFunction(),
         commands_.extractLocalVariable(),
         commands_.findAll(),
         commands_.goToDefinition(),
         commands_.goToHelp(),
         commands_.insertRoxygenSkeleton(),
         commands_.profileCode(),
         commands_.profileCodeWithoutFocus(),
         commands_.quickAddNext(),
         commands_.reflowComment(),
         commands_.reindent(),
         commands_.reformatCode(),
         commands_.reformatDocument(),
         commands_.renameInScope(),
         commands_.runSelectionAsBackgroundJob(),
         commands_.runSelectionAsWorkbenchJob(),
         commands_.sendToTerminal(),
         commands_.shrinkSelection(),
         commands_.yankAfterCursor(),
         commands_.yankBeforeCursor()
      };

      for (AppCommand command : commands)
      {
         if (command.isVisible())
         {
            command.setEnabled(enabled);
         }
      }
      
   }

   public void goToNextSection()
   {
      panmirror_.execCommand(PanmirrorCommands.GoToNextSection);
   }
   
   public void goToPreviousSection()
   {
      panmirror_.execCommand(PanmirrorCommands.GoToPreviousSection);
   }

   public void goToNextChunk()
   {
      panmirror_.execCommand(PanmirrorCommands.GoToNextChunk);
   }

   public void goToPreviousChunk()
   {
      panmirror_.execCommand(PanmirrorCommands.GoToPreviousChunk);
   }
   
   public void fold()
   {
      panmirror_.execCommand(PanmirrorCommands.CollapseChunk);
   }
   
   public void unfold()
   {
      panmirror_.execCommand(PanmirrorCommands.ExpandChunk);
   }
   
   public void foldAll()
   {
      panmirror_.execCommand(PanmirrorCommands.CollapseAllChunks);
   }
   
   public void unfoldAll()
   {
      panmirror_.execCommand(PanmirrorCommands.ExpandAllChunks);
   }
   
   public void toggleEditorTokenInfo()
   {
      visualModeChunks_.forEachChunk((VisualModeChunk chunk) ->
      {
         chunk.getAceInstance().toggleTokenInfo();
      });
   }

   /**
    * Show the visual editor's find bar, seeded from the selection the way the
    * source editor's bar seeds its own.
    */
   public void showFindReplace()
   {
      performWithSearchSelection((searchTerm) ->
      {
         showFindReplace(searchTerm);
      });
   }

   private void showFindReplace(String searchTerm)
   {
      if (searchTerm != null)
         getFindReplace().findFromSelection(searchTerm);
      else
         getFindReplace().showFindReplace(true);
   }

   public HasFindReplace getFindReplace()
   {
      if (panmirror_ != null) {
         return panmirror_.getFindReplace();
      } else {
         return new HasFindReplace() {
            public boolean isFindReplaceShowing() { return false; }
            public void showFindReplace(boolean defaultForward) {}
            public void hideFindReplace() {}
            public void findFromSelection(String text) {}
            public void findNext() {}
            public void findPrevious() {}
            public void replaceAndFind() {}
            
         };
      }  
   }
   
   public ToolbarButton getFindReplaceButton()
   {
      return findReplaceButton_;
   }
   
   public void checkSpelling()
   {
      visualModeSpelling_.checkSpelling(panmirror_.getSpellingDoc());
   }

   @Override
   public void invalidateAllWords()
   {
      if (panmirror_ != null)
         panmirror_.spellingInvalidateAllWords();
   }
   
   @Override
   public void invalidateWord(String word)
   {
      if (panmirror_ != null)
         panmirror_.spellingInvalidateWord(word);
   }
   
   @Override
   public void onVisualModeSpellingAddToDictionary(VisualModeSpellingAddToDictionaryEvent event)
   {
      if (panmirror_ != null)
         panmirror_.spellingInvalidateWord(event.getWord());
   }  

   public boolean isVisualModePosition(SourcePosition position)
   {
      return visualModeNavigation_.isVisualModePosition(position);
   }
   
   public void navigate(SourcePosition position, boolean recordCurrentPosition)
   {
      visualModeNavigation_.navigate(position, recordCurrentPosition);
   }
   
   public void navigateToXRef(String xref, boolean recordCurrentPosition)
   {
      visualModeNavigation_.navigateToXRef(xref, recordCurrentPosition);
   }
   
   public void recordCurrentNavigationPosition()
   {
      visualModeNavigation_.recordCurrentNavigationPosition();
   }
   
   public SourcePosition getSourcePosition()
   {
      return visualModeNavigation_.getSourcePosition();
   }
   
   public boolean isAtRow(SourcePosition position)
   {
      if (visualModeNavigation_.isVisualModePosition(position))
      {
         return position.getRow() == getSourcePosition().getRow();
      }
      else
      {
         return false;
      }
   }
   
   @Override
   public String getYamlFrontMatter()
   {
      return panmirror_.getYamlFrontMatter();
   }
   
   @Override
   public boolean applyYamlFrontMatter(String yaml)
   {
      panmirror_.applyYamlFrontMatter(yaml);
      return true;
   }
   
   public PresentationEditorLocation getPresentationEditorLocation()
   {
      return panmirror_.getPresentationEditorLocation();
   }
   
   public void navigateToPresentationEditorLocation(PresentationEditorLocation location)
   {
      panmirror_.navigateToPresentationEditorLocation(location);
   }
   
   public void activateDevTools()
   {
      withPanmirror(() -> {
         panmirror_.activateDevTools();
      });
   }
   
   @Override
   public void onSourceDocAdded(SourceDocAddedEvent e)
   {
      if (e.getDoc().getId() != docUpdateSentinel_.getId())
         return;
      
      // when interactively adding a visual mode doc, make sure we set the focus
      // (special handling required b/c initialization of visual mode docs is
      // async so can miss the normal setting of focus)
      if (e.getMode() == Source.OPEN_INTERACTIVE &&  isActivated() && target_.isActiveDocument())
      {
         if (panmirror_ != null) 
         {
            panmirror_.focus();
         }
         else if (isLoading_)
         {
            onReadyHandlers_.add(() -> panmirror_.focus());
         }
      }
   }
   
   public void onClosing()
   {
      if (syncOnIdle_ != null)
         syncOnIdle_.suspend();

      if (saveLocationOnIdle_ != null)
         saveLocationOnIdle_.suspend();

      if (panmirror_ != null)
         panmirror_.destroy();
   }
   
   public VisualModeChunk getChunkAtRow(int row)
   {
      return visualModeChunks_.getChunkAtRow(row);
   }
   
   public JsArray<ChunkDefinition> getChunkDefs()
   {
      return visualModeChunks_.getChunkDefs();
   }

   /**
    * Nudges the timer that runs to save the collapsed state of visual mode chunks.
    * This is heavily debounced since it changes frequently (chunk position is
    * used as an index key)
    */
   public void nudgeSaveCollapseState()
   {
      visualModeChunks_.nudgeSaveCollapseState();
   }
   
   public ChunkDefinition getChunkDefAtRow(int row)
   {
      VisualModeChunk chunk = getChunkAtRow(row);
      if (chunk == null)
         return null;
      return chunk.getDefinition();
   }


   /**
    * Gets the Scope of the nearest visual mode chunk.
    *
    * @param dir The direction in which to look
    *
    * @return The scope of the nearest chunk, or null if no chunk was found.
    */
   public Scope getNearestChunkScope(int dir)
   {
      PanmirrorEditingLocation loc = panmirror_.getEditingLocation();
      if (loc == null)
      {
         // No current location, so can't find nearest chunk
         return null;
      }
      VisualModeChunk chunk = visualModeChunks_.getNearestChunk(loc.pos, dir);
      if (chunk == null)
      {
         // No nearest chunk
         return null;
      }
      return chunk.getScope();
   }

   /**
    * Shows lint items in the visual editor.
    *
    * @param lint An array of lint items.
    */
   public void showLint(JsArray<LintItem> lint)
   {
      visualModeChunks_.showLint(lint);
   }
   
   /**
    * Gets the document outline for the status bar popup; displayed when
    * clicking on the status bar or using the Jump To command.
    * 
    * @return Menu of items in the outline
    */
   public StatusBarPopupRequest getStatusBarPopup()
   {
      StatusBarPopupMenu menu = new StatusBarPopupMenu();

      buildStatusBarMenu(panmirror_.getOutline(), menu);
      
      return new StatusBarPopupRequest(menu, null);
   }
   
   /**
    * Recursively builds a status bar popup menu out of editor outline items.
    * 
    * @param items An array of items to add to the menu 
    * @param menu The menu to add to
    */
   private void buildStatusBarMenu(PanmirrorOutlineItem[] items, StatusBarPopupMenu menu)
   {
      for (PanmirrorOutlineItem item: items)
      {
         // Don't generate a menu entry for the YAML metadata
         if (StringUtil.equals(item.type, PanmirrorOutlineItemType.YamlMetadata))
         {
            continue;
         }

         SafeHtmlBuilder label = new SafeHtmlBuilder();
         
         // Add non-breaking spaces to indent to the level of the item
         label.appendHtmlConstant(
               StringUtil.repeat("&nbsp;&nbsp;", item.level));
         
         // Make headings bold
         if (StringUtil.equals(item.type, PanmirrorOutlineItemType.Heading))
         {
            label.appendHtmlConstant("<strong>");
         }
         
         if (StringUtil.equals(item.type, PanmirrorOutlineItemType.RmdChunk))
         {
            label.appendEscaped(constants_.chunkSequence(item.sequence));
            if (!StringUtil.equals(item.title, PanmirrorOutlineItemType.RmdChunk))
            {
               label.appendEscaped(": " + item.title);
            }
         }
         else
         {
            // For non-chunk outline items, use the title directly
            label.appendEscaped(item.title);
         }

         if (StringUtil.equals(item.type, PanmirrorOutlineItemType.Heading))
         {
            label.appendHtmlConstant("</strong>");
         }

         // Create a menu item representing the item and add it to the menu
         final MenuItem menuItem = new MenuItem(
               label.toSafeHtml(),
               () ->
               {
                  // Navigate to the given ID
                  visualModeNavigation_.navigateToId(item.navigation_id, false);
                  
                  // Immediately update the status bar with the new location
                  // (this is usually done on idle so can lag a bit otherwise)
                  syncStatusBarLocation();
               });
         
         menu.addItem(menuItem);
         
         // If this item has children, add them recursively
         if (item.children != null)
         {
            buildStatusBarMenu(item.children, menu);
         }
      }
   }

   @Override
   public CommandPaletteEntryProvider getPaletteEntryProvider()
   {
      return panmirror_.getPaletteEntryProvider();
   }

   public void focus(Command onComplete)
   {
      activate(() ->
      {
         panmirror_.focus(); 
         if (onComplete != null)
         {
            onComplete.execute();
         }
      });
   }

   public void setChunkLineExecState(int start, int end, int state)
   {
      visualModeChunks_.setChunkLineExecState(start, end, state);
   }
   
   public void setChunkState(Scope chunk, int state)
   {
      visualModeChunks_.setChunkState(chunk, state);
   }
   
   public void onUserSwitchingToVisualMode()
   {
      visualModeConfirm_.onUserSwitchToVisualModePending();
   }
   
   public String getSelectedText()
   {
      return panmirror_.getSelectedText();
   }
   
   /**
    * The visual editor's selection when it can serve as a search term --
    * non-empty and on a single line, the rule the source editor's find bar
    * applies to its own selection. Null otherwise.
    * 
    * Read from the focused code chunk when there is one: the outer ProseMirror
    * selection sees a chunk as a single node, so it cannot report a selection
    * made inside one. Otherwise prefer the browser selection inside Panmirror,
    * which reflects a new prose selection even when Panmirror's tracked
    * selection still describes an earlier chunk interaction. Kept apart from
    * getSelectedText(), whose paired writer replaceSelection() addresses the
    * outer editor, so the two stay symmetric.
    */
   public String getSearchSelection()
   {
      // panmirror_ is null while the editor is torn down for a format reload;
      // getFindReplace() stubs itself out over the same window
      if (activeEditor_ == null && panmirror_ == null)
         return null;

      String browserSelection = getBrowserSearchSelection();
      if (hasBrowserTextSelection())
         return browserSelection;

      if (activeEditor_ != null)
         return asSearchSelection(activeEditor_.getSelectionValue());

      return asSearchSelection(panmirror_.getSelectedText());
   }

   private String getBrowserSearchSelection()
   {
      // Input selections are not reflected in window.getSelection(). They are
      // live UI selections, so do not let an older Panmirror DOM selection
      // masquerade as the current selection.
      if (panmirror_ == null || hasInputTextSelection())
         return null;

      // PanmirrorWidget also owns the outline and find UI. Only selections in
      // document content can seed a search. Check every content root because
      // the main body and notes/footnotes are separate editable regions.
      Element[] contents = DomUtils.getElementsByClassName(
            panmirror_.getElement(), "pm-content");
      for (Element content : contents)
      {
         if (DomUtils.isSelectionInElement(content))
            return asSearchSelection(DomUtils.getSelectedText());
      }

      return null;
   }

   private boolean hasBrowserTextSelection()
   {
      // A ProseMirror node selection around an embedded chunk can be a
      // non-collapsed DOM range whose text is empty. It is not a competing
      // text selection and must not block restoration of the chunk editor.
      return hasInputTextSelection() ||
             (DomUtils.selectionExists() &&
              !StringUtil.isNullOrEmpty(DomUtils.getSelectedText()));
   }

   private static native boolean hasInputTextSelection() /*-{
      // Ace mirrors the editor selection into its hidden textarea for the
      // clipboard. That is the chunk selection itself, not a UI input's.
      var element = $doc.activeElement;
      return element != null &&
             !element.classList.contains("ace_text-input") &&
             typeof element.selectionStart === "number" &&
             typeof element.selectionEnd === "number" &&
             element.selectionEnd > element.selectionStart;
   }-*/;

   private String asSearchSelection(String selection)
   {
      if (StringUtil.isNullOrEmpty(selection) || selection.indexOf('\n') != -1)
         return null;

      return selection;
   }
   
   public void replaceSelection(String value)
   {
      panmirror_.replaceSelection(value);
   }
   
   private void manageUI(boolean activate, boolean focus)
   {
      manageUI(activate, focus, () -> {});
   }
   
   private void manageUI(boolean activate, boolean focus, ScheduledCommand completed)
   {
      // validate the activation
      if (activate)
      {
         String invalid = validateActivation();
         if (invalid != null)
         {
            deactivateWithMessage(invalid);
            return;
         } 
      }
      
      // manage commands
      manageCommands();
      
      // manage toolbar buttons / menus in display
      view_.manageCommandUI();

      // the mode switch replaces the whole source document, so its lint
      // markers would otherwise be left anchored to stale positions
      docDisplay_.clearLint();
      
      // get references to the editing container and it's source editor
      TextEditorContainer editorContainer = view_.editorContainer();
        
      // visual mode enabled (panmirror editor)
      if (activate)
      {
         // set flag indicating that we are loading
         isLoading_ = true;
         
         // show progress (as this may well require either loading the 
         // panmirror library for the first time or a reload of visual mode,
         // which is normally instant but for very, very large documents
         // can take a couple of seconds)
         progress_.beginProgressOperation(400);
         editorContainer.activateWidget(progress_);
         
         CommandWithArg<Boolean> done = (success) -> {
            
            // clear progress
            progress_.endProgressOperation();
            
            if (success)
            {
               // sync to editor outline prefs
               panmirror_.showOutline(establishOutlineVisible(), getOutlineWidth());
               
               // show find replace button
               view_.showVisualModeFindReplaceButton(true);
                  
               // activate widget
               editorContainer.activateWidget(panmirror_, focus);
               
               // begin idle behavior
               syncOnIdle_.resume();
               saveLocationOnIdle_.resume();
               displayLocationOnIdle_.resume();
               
               // update status bar widget with current position
               syncStatusBarLocation();

               // hide cursor position widget (doesn't update in visual mode)
               if (target_.getStatusBar() != null)
               {
                  target_.getStatusBar().setPositionVisible(false);
               }
               
               // (re)inject notebook output from the editor
               target_.getNotebook().migrateCodeModeOutput();
               
               // execute completed hook
               Scheduler.get().scheduleDeferred(completed);  
               
               // clear loading flag and execute any onReady handlers
               isLoading_ = false;
               onReadyHandlers_.forEach(handler -> { Scheduler.get().scheduleDeferred(handler); });
               onReadyHandlers_.clear();
            }
            else
            {
               editorContainer.activateEditor(focus);
               docUpdateSentinel_.setBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false);
            }
         };
         
         withPanmirror(() -> {
            // if we aren't currently active then set our markdown based
            // on what's currently in the source ditor
            if (!isVisualEditorActive()) 
            {
               syncFromEditor(done, focus);
            }
            else
            {
               done.execute(true);
            }  
         });
      }
      
      // visual mode not enabled (source editor)
      else 
      {
         Command activateSourceEditor = () -> {
            
            unmanageCommands();
            
            // hide find replace button
            view_.showVisualModeFindReplaceButton(false);
            
            editorContainer.activateEditor(focus); 
            
            if (syncOnIdle_ != null)
               syncOnIdle_.suspend();
            
            if (saveLocationOnIdle_ != null)
               saveLocationOnIdle_.suspend();
            
            if (displayLocationOnIdle_ != null)
               displayLocationOnIdle_.suspend();
            
            // move notebook outputs from visual mode
            target_.getNotebook().migrateVisualModeOutput();

            // bring the cursor position indicator back
            if (target_.getStatusBar() != null)
            {
               target_.getStatusBar().setPositionVisible(true);
            }

            // execute completed hook
            Scheduler.get().scheduleDeferred(completed);
         };
         
         // if we are deactivating to allow the user to edit invalid source code then don't sync
         // back to the source editor (as this would have happened b/c we inspected the contents
         // of the source editor in syncFromEditorIfActivated() and decided we couldn't edit it)
         if (deactivatingForInvalidSource_)
         {
            deactivatingForInvalidSource_ = false;
            activateSourceEditor.execute();
         }
         else
         {
            syncToEditor(SyncType.SyncTypeActivate, activateSourceEditor);
         }
      }
   }

   private void markDirty()
   {
      dirtyState_.markDirty(true);
      source_.setSourceDocumentDirty(
            docUpdateSentinel_.getId(), true, 
            new VoidServerRequestCallback());
   }
   
   @SuppressWarnings("unused")
   private TextEditorContainer.Changes toEditorChanges(PanmirrorCode panmirrorCode)
   {
      // code to diff
      String fromCode = getEditorCode();
      String toCode = panmirrorCode.code;
         
      // do the diff (timeout after 1 second). note that we only do this 
      // once the user has stopped typing for 1 second so it's not something
      // that will run continuously during editing (in which case a much
      // lower timeout would be warranted). note also that timeouts are for
      // the diff planning phase so we will still get a valid diff back
      // even if the timeout occurs.
      PanmirrorUIToolsSource sourceTools = new PanmirrorUITools().source;
      TextChange[] changes = sourceTools.diffChars(fromCode, toCode, 1);
     
      // return changes w/ cursor
      return new TextEditorContainer.Changes(
         changes, 
         panmirrorCode.selection_only 
            ? new TextEditorContainer.Navigator()
            {
               @Override
               public void onNavigate(DocDisplay docDisplay)
               {
                  visualModeLocation_.setSourceOutlineLocation(panmirrorCode.location); 
               }
            }
            : null
      );
   }
   
   /**
    * Updates the status bar with the name of the current location.
    */
   private void syncStatusBarLocation()
   {
      // bail if no panmirror
      if (panmirror_ == null)
         return;
      
      // Get the current outline so we can look up details of the selection
      PanmirrorOutlineItem[] items = panmirror_.getOutline();
      String targetId = panmirror_.getSelection().navigation_id;
      
      // Find the selection and display it
      PanmirrorOutlineItem item = findNavigationId(items, targetId);
      if (item == null || StringUtil.equals(item.type, PanmirrorOutlineItemType.YamlMetadata))
      {
         // If we didn't find the selection in the outline, we're at the top
         // level of the document.
         //
         // We also show this when beneath the top level YAML metadata region,
         // if present.
         target_.updateStatusBarLocation(constants_.topLevelParentheses(), StatusBar.SCOPE_TOP_LEVEL);
      }
      else
      {
         // Convert the outline type into a status bar type
         int type = StatusBar.SCOPE_ANON;
         String title = item.title;
         if (StringUtil.equals(item.type, PanmirrorOutlineItemType.Heading))
         {
            type = StatusBar.SCOPE_SECTION;
         }
         else if (StringUtil.equals(item.type, PanmirrorOutlineItemType.RmdChunk))
         {
            type = StatusBar.SCOPE_CHUNK;
            title = constants_.chunkSequence(item.sequence);
            if (!StringUtil.equals(item.title, PanmirrorOutlineItemType.RmdChunk))
            {
               title += ": " + item.title;
            }
         }
         
         // Update the status bar and mark that we found an item
         target_.updateStatusBarLocation(title, type);
      }
   }
   
   /**
    * Recursively finds the outline item associated with a given navigation ID.
    * 
    * @param items An array of outline items.
    * @param targetId The navigation ID to find.
    * @return The outline item with the given ID, or null if no item was found.
    */
   private PanmirrorOutlineItem findNavigationId(
       PanmirrorOutlineItem[] items, String targetId)
   {
      for (PanmirrorOutlineItem item: items)
      {
         // Check whether this is the item being sought
         if (item.navigation_id == targetId)
         {
            return item;
         }
         
         // If this item has children, check them recursively
         if (item.children != null)
         {
            PanmirrorOutlineItem childItem = findNavigationId(
                  item.children, targetId);
            if (childItem != null)
            {
               return childItem;
            }
         }
      }

      // Item not found in this level
      return null;
   }
   
   
   private void withPanmirror(Command ready)
   {
      if (panmirror_ == null)
      {
         // create panmirror (no progress b/c we already have pane progress)
         PanmirrorContext context = createPanmirrorContext(); 
         PanmirrorOptions options = panmirrorOptions();   
         PanmirrorWidget.Options widgetOptions = new PanmirrorWidget.Options();
         PanmirrorWidget.FormatSource formatSource = visualModeFormat_.formatSource();
         PanmirrorWidget.create(context, formatSource, options, widgetOptions, view_.getMarkdownToolbar(), kCreationProgressDelayMs, 
            (panmirror) -> {
         
            // save reference to panmirror
            panmirror_ = panmirror;
            
            // track format comment (used to detect when we need to reload for a new format)
            panmirrorFormatConfig_ = new VisualModeReloadChecker(formatSource);
            
            // remove some keybindings that conflict with the ide
            // (currently no known conflicts)
            disableKeys();
           
            // periodically sync edits back to main editor
            syncOnIdle_ = new DebouncedCommand(1000)
            {
               @Override
               protected void execute()
               {
                  if (isDirty_ && !panmirror_.isInitialDoc())
                     syncToEditor(SyncType.SyncTypeNormal);
               }
            };
            
            // periodically save selection
            saveLocationOnIdle_ = new DebouncedCommand(1000)
            {
               @Override
               protected void execute()
               {
                  visualModeLocation_.saveEditingLocation(panmirror_.getEditingLocation());
               }
            };
            
            // periodically display the selection in the status bar
            displayLocationOnIdle_ = new DebouncedCommand(500)
            {
               @Override
               protected void execute()
               {
                  syncStatusBarLocation();
               }
            };

            // set dirty flag + nudge idle sync on change
            panmirror_.addPanmirrorUpdatedHandler(new PanmirrorUpdatedEvent.Handler()
            {
               @Override
               public void onPanmirrorUpdated(PanmirrorUpdatedEvent event)
               {
                  // set flag and nudge sync on idle
                  isDirty_ = true;
                  syncOnIdle_.nudge();
                  
                  // update editor dirty state if necessary
                  if (!loadingFromSource_ && !dirtyState_.getValue())
                     markDirty();
               }  
            });
            
            // save selection
            panmirror_.addPanmirrorStateChangeHandler(new PanmirrorStateChangeEvent.Handler()
            {
               @Override
               public void onPanmirrorStateChange(PanmirrorStateChangeEvent event)
               {
                  saveLocationOnIdle_.nudge();
                  displayLocationOnIdle_.nudge();
               }
            });
            
            // forward navigation event
            panmirror_.addPanmirrorNavigationHandler(new PanmirrorNavigationEvent.Handler()
            {
               @Override
               public void onPanmirrorNavigation(PanmirrorNavigationEvent event)
               {
                  visualModeNavigation_.onNavigated(event.getNavigation());
               }
            });
            
            // propagate blur to text editing target
            panmirror_.addPanmirrorBlurHandler(new PanmirrorBlurEvent.Handler()
            {
               @Override
               public void onPanmirrorBlur(PanmirrorBlurEvent event)
               {
                  target_.onVisualEditorBlur();
               }
            });
            
            
            // check for external edit on focus
            panmirror_.addPanmirrorFocusHandler(new PanmirrorFocusEvent.Handler()
            {  
               @Override
               public void onPanmirrorFocus(PanmirrorFocusEvent event)
               {
                  target_.onVisualEditorFocus();
                  target_.checkForExternalEdit(100);
                  
                  // Disable code-related commands, on the presumption that we
                  // are in a prose region of the document. These commands will
                  // be re-enabled shortly if focus is sent to a code chunk, and
                  // will remain disabled if we aren't.
                  //
                  // Note that the PanmirrorFocusEvent is fired when selection
                  // exits a code chunk as well as when the entire widget loses
                  // focus.
                  cursorInCodeEditor_ = false;
                  setCodeCommandsEnabled(false);
                  
                  // Also clear the last focused Ace editor. This is normally
                  // used by addins which need to target the 'active' editor,
                  // with the 'active' state persisting after other UI elements
                  // (e.g. the Addins toolbar) has been clicked. However, if
                  // focus has been moved to a new editor context, then we instead
                  // want to clear that state.
                  AceEditor.clearLastFocusedEditor();

                  // Ensure keyboard shortcuts (e.g. Save File, Run Selected Code) are routed here
                  events_.fireEvent(new EditingTargetSelectedEvent(target_));

                  // Route commands properly when editor is in a secondary window
                  events_.fireEvent(new DocFocusedEvent(target_.getPath(), target_.getId()));
               }
            });
             
            // track changes in outline sidebar and save as prefs
            panmirror_.addPanmirrorOutlineVisibleHandler((event) -> {
               setOutlineVisible(event.getVisible());
            });
            panmirror_.addPanmirrorOutlineWidthHandler((event) -> {
               setOutlineWidth(event.getWidth());
            });
            
            // manage latch state of findreplace button
            panmirror_.addPanmirrorFindReplaceVisibleHandler((event) -> {
               findReplaceButton_.setLeftImage(event.getVisible() 
                     ? FindReplaceBar.getFindLatchedIcon()
                     : FindReplaceBar.getFindIcon());
            });
            
            // good to go!
            ready.execute();
         });
      }
      else
      {
         // panmirror already created
         ready.execute();
      }
   } 
   
   private PanmirrorContext createPanmirrorContext()
   {
      PanmirrorUIDisplay.ShowContextMenu showContextMenu = (commands, clientX, clientY) -> {
         return panmirror_.showContextMenu(commands, clientX, clientY);
      };
      
      return visualModeContext_.createContext(showContextMenu);
   }
   
   
   private String getEditorCode()
   {
      return VisualModeUtil.getEditorCode(view_);
   }   

   
   private TextEditorContainer.Editor getSourceEditor()
   {
      return view_.editorContainer().getEditor();
   }
  
   private boolean establishOutlineVisible()
   {
      return target_.establishPreferredOutlineWidgetVisibility(
         prefs_.visualMarkdownEditingShowDocOutline().getValue()
      );  
   }
   
   private boolean getOutlineVisible()
   {
      return target_.getPreferredOutlineWidgetVisibility(
         prefs_.visualMarkdownEditingShowDocOutline().getValue()
      );
   }
   
   private void setOutlineVisible(boolean visible)
   {
      target_.setPreferredOutlineWidgetVisibility(visible);
   }
   
   private double getOutlineWidth()
   {
      return target_.getPreferredOutlineWidgetSize();
   }
   
   private void setOutlineWidth(double width)
   {
      target_.setPreferredOutlineWidgetSize(width);
   }
     
   
   private void disableKeys(String... commands)
   {
      PanmirrorKeybindings keybindings = disabledKeybindings(commands);
      panmirror_.setKeybindings(keybindings);
   }
   
   private PanmirrorKeybindings disabledKeybindings(String... commands)
   {
      PanmirrorKeybindings keybindings = new PanmirrorKeybindings();
      for (String command : commands)
         keybindings.add(command,  new String[0]);
      
      return keybindings;
   }
   
   private void disableForVisualMode(AppCommand... commands)
   {
      if (isActivated())
      {
         for (AppCommand command : commands)
         {
            if (command.isVisible() && command.isEnabled())
            {
               command.setEnabled(false);
               if (!disabledForVisualMode_.contains(command))
                  disabledForVisualMode_.add(command);
            }
         }
      }
   }
   
   private void restoreDisabledForVisualMode()
   {
      disabledForVisualMode_.forEach((command) -> {
         command.setEnabled(true);
      });
      disabledForVisualMode_.clear();
   } 
   
   private HandlerRegistration onDocPropChanged(String prop, ValueChangeHandler<String> handler)
   {
      return docUpdateSentinel_.addPropertyValueChangeHandler(prop, handler);
   }
   
   private VisualModeNavigation.Context navigationContext_ = new  VisualModeNavigation.Context() {

      @Override
      public String getId()
      {
         return docUpdateSentinel_.getId();
      }

      @Override
      public String getPath()
      {
         return docUpdateSentinel_.getPath();
      }

      @Override
      public PanmirrorWidget panmirror()
      {
         return panmirror_;
      }
      
   };
   
   
   private PanmirrorOptions panmirrorOptions()
   {
      // create options
      PanmirrorOptions options = new PanmirrorOptions();
      
      // use embedded codemirror for code blocks
      options.codeEditor = prefs_.visualMarkdownCodeEditor().getValue();
         
      // highlight rmd example chunks
      options.rmdExampleHighlight = true;
      
      return options;
   }
   
   
   private String validateActivation()
   {
      if (!VisualModeUtil.isVisualEditingEnabled(session_.getSessionInfo()))
      {
         return constants_.cantEnterVisualModeInUntrustedProject();
      }
      else if (this.docDisplay_.hasActiveCollabSession())
      {
         return constants_.cantEnterVisualModeUsingRealtime();
      }
      else
      {
         return visualModeFormat_.validateSourceForVisualMode();
      }
   }
   
   private void deactivateForInvalidSource(String invalid)
   {
      deactivatingForInvalidSource_ = true;
      deactivateWithMessage(invalid);     
   }

   private void deactivateWithMessage(String message)
   {
      docUpdateSentinel_.setBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false);
      view_.showWarningBar(message);
   }
   
   private boolean hasSourceCapsule(String markdown)
   {
      // (note that this constant is also defined in rmd_chunk-capsule.ts)
      final String kRmdBlockCapsuleType = "f3175f2a-e8a0-4436-be12-b33925b6d220".toLowerCase();
      return markdown.contains(kRmdBlockCapsuleType);
   }
   
   /**
    * Align the document's scope tree with the code chunks in visual mode.
    * 
    * @param location Array of outline locations from visual mode
    */
   private void alignScopeOutline(PanmirrorEditingOutlineLocation location)
   {
      // Get all of the chunks from the document (code view)
      ArrayList<Scope> chunkScopes = new ArrayList<>();
      ScopeList chunks = new ScopeList(docDisplay_);
      chunks.selectAll(ScopeList.CHUNK);
      for (Scope chunk : chunks)
      {
         chunkScopes.add(chunk);
      }

      // Get all of the chunks from the outline emitted by visual mode. Indented chunks may
      // be present more than once; we ensure that there is at most one chunk in each position
      // by storing the chunks in a TreeSet indexed by position.
      TreeMap<Integer, PanmirrorEditingOutlineLocationItem> chunkItemMap = new TreeMap<>();
      for (int j = 0; j < location.items.length; j++)
      {
         PanmirrorEditingOutlineLocationItem chunkItem = location.items[j];
         if (StringUtil.equals(chunkItem.type, PanmirrorOutlineItemType.RmdChunk))
         {
            chunkItemMap.put(chunkItem.position, chunkItem);
         }
      }

      // Refuse to proceed if cardinality doesn't match (consider: does this
      // need to account for deeply nested chunks that might appear in one
      // outline but not the other?)
      ArrayList<PanmirrorEditingOutlineLocationItem> chunkItems = new ArrayList<>();
      chunkItems.addAll(chunkItemMap.values());
      if (chunkScopes.size() != chunkItems.size())
      {
         Debug.logWarning(chunkScopes.size() + " chunks in scope tree, but " + 
                  chunkItems.size() + " chunks in visual editor.");
         return;
      }

      for (int k = 0; k < chunkItems.size(); k++)
      {
         PanmirrorEditingOutlineLocationItem visualItem =
               Js.uncheckedCast(chunkItems.get(k));
         VisualModeChunk chunk = visualModeChunks_.getChunkAtVisualPosition(
               visualItem.position);
         if (chunk == null)
         {
            // This is normal; it is possible that we haven't created a chunk
            // editor at this position yet.
            continue;
         }
         chunk.setScope(chunkScopes.get(k));
      }
   }

   /**
    * Aligns the scope tree with chunks in visual mode; intended to be called when code
    * has been mutated in the editor.
    *
    * @param location An outline of editing locations
    */
   private void alignScopeTreeAfterUpdate(PanmirrorEditingOutlineLocation location)
   {
      final Value<HandlerRegistration> handler = new Value<>(null);
      handler.setValue(docDisplay_.addScopeTreeReadyHandler((evt) ->
      {
         if (location != null)
         {
            alignScopeOutline(location);
         }
         handler.getValue().removeHandler();
      }));
   }

   private Commands commands_;
   private UserPrefs prefs_;
   private SourceServerOperations source_;
   private Session session_;
   private DocDisplay activeEditor_;  // the current embedded editor

   // Whether the visual editor's cursor is in a code editor. Unlike
   // activeEditor_, which a chunk gives up on blur, this holds while another
   // pane (a toolbar, the History pane) has focus, and so tells a command
   // refresh that runs meanwhile to leave the code commands enabled.
   private boolean cursorInCodeEditor_ = false;
   
   private final TextEditingTarget target_;
   private final TextEditingTarget.Display view_;
   private final DocDisplay docDisplay_;   // the parent editor
   private final DirtyState dirtyState_;
   private final DocUpdateSentinel docUpdateSentinel_;
   private final EventBus events_;
   private final FileTypeRegistry fileTypes_;
   
   private final VisualModePanmirrorFormat visualModeFormat_;
   private final VisualModeChunks visualModeChunks_;
   private final VisualModePanmirrorContext visualModeContext_;
   private final VisualModeEditingLocation visualModeLocation_;
   private final VisualModeMarkdownWriter visualModeWriterOptions_;
   private final VisualModeNavigation visualModeNavigation_;
   private final VisualModeConfirm visualModeConfirm_;
   private final VisualModeSpelling visualModeSpelling_;
   
   private VisualModeReloadChecker panmirrorFormatConfig_;
   
   private DebouncedCommand syncOnIdle_; 
   private DebouncedCommand saveLocationOnIdle_;
   private DebouncedCommand displayLocationOnIdle_;
   
   private boolean isDirty_ = false;
   private boolean loadingFromSource_ = false;
   private boolean deactivatingForInvalidSource_ = false;
   
   private PanmirrorWidget panmirror_;
  
   private ToolbarButton findReplaceButton_;
   private String findReplaceButtonSearchTerm_;
   private boolean findReplaceButtonMouseCapture_;
  
   private ArrayList<AppCommand> disabledForVisualMode_ = new ArrayList<>();
   
   private final ProgressPanel progress_;
   
   private SerializedCommandQueue syncToEditorQueue_ = new SerializedCommandQueue();
   
   private boolean isLoading_ = false;
   private List<ScheduledCommand> onReadyHandlers_ = new ArrayList<>(); 
   
   private static final int kCreationProgressDelayMs = 0;
   private static final int kSerializationProgressDelayMs = 5000;
   
   // priority task queue for expensive calls to panmirror_.setMarkdown
   // (currently active tab bumps itself up in priority)
   private static PreemptiveTaskQueue setMarkdownQueue_ = new PreemptiveTaskQueue(true, false);
   private static final ViewsSourceConstants constants_ = GWT.create(ViewsSourceConstants.class);
}
