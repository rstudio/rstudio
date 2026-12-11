/*
 * SourceColumnManager.java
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
package org.rstudio.studio.client.workbench.views.source;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedList;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import org.rstudio.core.client.ClassIds;
import org.rstudio.core.client.CommandUtil;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.FilePosition;
import org.rstudio.core.client.JsArrayUtil;
import org.rstudio.core.client.MathUtil;
import org.rstudio.core.client.ResultCallback;
import org.rstudio.core.client.SerializedCommand;
import org.rstudio.core.client.SerializedCommandQueue;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.TransformerCommand;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.dom.WindowEx;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.js.JsUtil;
import org.rstudio.core.client.widget.ModalReturnFocus;
import org.rstudio.core.client.widget.Operation;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.FilePathUtils;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.GlobalProgressDelayer;
import org.rstudio.studio.client.common.SimpleRequestCallback;
import org.rstudio.studio.client.common.dependencies.DependencyManager;
import org.rstudio.studio.client.common.filetypes.EditableFileType;
import org.rstudio.studio.client.common.filetypes.FileType;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.common.filetypes.ObjectExplorerFileType;
import org.rstudio.studio.client.common.filetypes.TextFileType;
import org.rstudio.studio.client.common.synctex.Synctex;
import org.rstudio.studio.client.events.GetEditorContextEvent;
import org.rstudio.studio.client.palette.model.CommandPaletteEntryProvider;
import org.rstudio.studio.client.palette.model.CommandPaletteEntrySource;
import org.rstudio.studio.client.rmarkdown.model.RmdChosenTemplate;
import org.rstudio.studio.client.rmarkdown.model.RmdFrontMatter;
import org.rstudio.studio.client.rmarkdown.model.RmdOutputFormat;
import org.rstudio.studio.client.rmarkdown.model.RmdTemplateData;
import org.rstudio.studio.client.server.ErrorLoggingServerRequestCallback;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidServerRequestCallback;
import org.rstudio.studio.client.server.model.DocumentCloseAllNoSaveEvent;
import org.rstudio.studio.client.server.model.DocumentCloseEvent;
import org.rstudio.studio.client.server.model.DocumentResetToUntitledEvent;
import org.rstudio.studio.client.workbench.FileMRUList;
import org.rstudio.studio.client.workbench.assistant.model.AssistantRuntimeStatusChangedEvent;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.events.SessionInitEvent;
import org.rstudio.studio.client.workbench.model.ClientState;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionInfo;
import org.rstudio.studio.client.workbench.model.UnsavedChangesTarget;
import org.rstudio.studio.client.workbench.model.helper.JSObjectStateValue;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.prefs.model.UserState;
import org.rstudio.studio.client.workbench.ui.PaneConfig;
import org.rstudio.studio.client.workbench.ui.PaneManager;
import org.rstudio.studio.client.workbench.ui.unsaved.UnsavedChangesDialog;
import org.rstudio.studio.client.workbench.views.environment.events.DebugModeChangedEvent;
import org.rstudio.studio.client.workbench.views.output.find.events.FindInFilesEvent;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTargetSource;
import org.rstudio.studio.client.workbench.views.source.editors.codebrowser.CodeBrowserEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.data.DataEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.explorer.ObjectExplorerEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.explorer.model.ObjectExplorerHandle;
import org.rstudio.studio.client.workbench.views.source.editors.text.AceEditor;
import org.rstudio.studio.client.workbench.views.source.editors.text.DocDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTargetRMarkdownHelper;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Position;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Range;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Selection;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.EditingTargetSelectedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.FilePathChangedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.FileTypeChangedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.ui.NewRMarkdownDialog;
import org.rstudio.studio.client.workbench.views.source.events.CodeBrowserCreatedEvent;
import org.rstudio.studio.client.workbench.views.source.events.DocSelectionChangedEvent;
import org.rstudio.studio.client.workbench.views.source.events.DocTabActivatedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SourceExtendedTypeDetectedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SourceFileSavedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SwitchToDocEvent;
import org.rstudio.studio.client.workbench.views.source.model.DataItem;
import org.rstudio.studio.client.workbench.views.source.model.DocUpdateSentinel;
import org.rstudio.studio.client.workbench.views.source.model.SourceDocument;
import org.rstudio.studio.client.workbench.views.source.model.SourceDocumentResult;
import org.rstudio.studio.client.workbench.views.source.model.SourceNavigationHistory;
import org.rstudio.studio.client.workbench.views.source.model.SourcePosition;
import org.rstudio.studio.client.workbench.views.source.model.SourceServerOperations;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.client.Element;
import com.google.gwt.event.dom.client.FocusEvent;
import com.google.gwt.event.dom.client.FocusHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.json.client.JSONString;
import com.google.gwt.json.client.JSONValue;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;
import com.google.inject.Provider;
import com.google.inject.Singleton;

@Singleton
public class SourceColumnManager implements CommandPaletteEntrySource,
                                            SourceExtendedTypeDetectedEvent.Handler,
                                            DocumentCloseAllNoSaveEvent.Handler,
                                            DocumentCloseEvent.Handler,
                                            DocumentResetToUntitledEvent.Handler,
                                            AssistantRuntimeStatusChangedEvent.Handler,
                                            DebugModeChangedEvent.Handler
{
  private static final ViewsSourceConstants constants_ = GWT.create(ViewsSourceConstants.class);
  public interface CPSEditingTargetCommand
   {
      void execute(EditingTarget editingTarget, Command continuation);
   }

   public static class State extends JavaScriptObject
   {
      public static native State createState(JsArrayString names, String activeColumn) /*-{
         return {
            names: names,
            activeColumn: activeColumn
         }
      }-*/;

      protected State()
      {}

      public final String[] getNames()
      {
         return JsUtil.toStringArray(getNamesNative());
      }

      public final native String getActiveColumn() /*-{
         return this.activeColumn || "";
      }-*/;

      private native JsArrayString getNamesNative() /*-{
          return this.names;
      }-*/;
   }

   interface Binder extends CommandBinder<Commands, SourceColumnManager>
   {
   }

   public static class ColumnName
   {
      public ColumnName()
      {
         name_ = "";
         accessibleName_ = "";
      }

      public ColumnName(String name, String accessibleName)
      {
         name_ = name;
         accessibleName_ = accessibleName;
      }

      public String getName()
      {
         return name_;
      }

      public String getAccessibleName()
      {
         return accessibleName_;
      }

      private final String name_;
      private final String accessibleName_;
   }

   SourceColumnManager() { RStudioGinjector.INSTANCE.injectMembers(this);}

   @Inject
   public SourceColumnManager(Binder binder,
                              Source.Display display,
                              SourceServerOperations server,
                              GlobalDisplay globalDisplay,
                              Commands commands,
                              EditingTargetSource editingTargetSource,
                              FileTypeRegistry fileTypeRegistry,
                              EventBus events,
                              DependencyManager dependencyManager,
                              final Session session,
                              Synctex synctex,
                              UserPrefs userPrefs,
                              UserState userState,
                              Provider<FileMRUList> pMruList,
                              SourceWindowManager windowManager)
   {
      commands_ = commands;
      binder.bind(commands_, this);

      server_ = server;
      globalDisplay_ = globalDisplay;
      editingTargetSource_ = editingTargetSource;
      fileTypeRegistry_ = fileTypeRegistry;
      events_ = events;
      dependencyManager_ = dependencyManager;
      session_ = session;
      synctex_ = synctex;
      userPrefs_ = userPrefs;
      userState_ = userState;
      pMruList_ = pMruList;
      windowManager_ = windowManager;

      rmarkdown_ = new TextEditingTargetRMarkdownHelper();
      vimCommands_ = new SourceVimCommands();
      quartoCommands_ = new QuartoCommands(this, server_);
      columnState_ = null;
      initDynamicCommands();

      events_.addHandler(SourceExtendedTypeDetectedEvent.TYPE, this);
      // Handled here rather than per column so the active column is managed
      // last; an inactive column managed after it can hide its commands.
      events_.addHandler(FileTypeChangedEvent.TYPE, event -> manageCommands(false));
      events_.addHandler(FilePathChangedEvent.TYPE, event -> manageCommands(false));
      events_.addHandler(DebugModeChangedEvent.TYPE, this);
      events_.addHandler(DocumentCloseAllNoSaveEvent.TYPE, this);
      events_.addHandler(DocumentCloseEvent.TYPE, this);
      events_.addHandler(DocumentResetToUntitledEvent.TYPE, this);
      events_.addHandler(AssistantRuntimeStatusChangedEvent.TYPE, this);
      
      events_.addHandler(SessionInitEvent.TYPE, (SessionInitEvent sie) ->
      {
         SessionInfo sessionInfo = session.getSessionInfo();
         quartoCommands_.onSessionInit(sessionInfo, commands_);
      });

      WindowEx.addFocusHandler(new FocusHandler()
      {
         @Override
         public void onFocus(FocusEvent event)
         {
            Scheduler.get().scheduleDeferred(() ->
            {
               getActive().manageSaveCommands(true);
            });
         }
      });

      events_.addHandler(EditingTargetSelectedEvent.TYPE,
         new EditingTargetSelectedEvent.Handler()
         {
            @Override
            public void onEditingTargetSelected(EditingTargetSelectedEvent event)
            {
               setActive(event.getTarget());
            }
         });

      events_.addHandler(SourceFileSavedEvent.TYPE, new SourceFileSavedEvent.Handler()
      {
         public void onSourceFileSaved(SourceFileSavedEvent event)
         {
            pMruList_.get().add(event.getPath());
         }
      });

      events_.addHandler(DocTabActivatedEvent.TYPE, new DocTabActivatedEvent.Handler()
      {
         public void onDocTabActivated(DocTabActivatedEvent event)
         {
            setActiveDocId(event.getId());
         }
      });

      events_.addHandler(SwitchToDocEvent.TYPE, new SwitchToDocEvent.Handler()
      {
         public void onSwitchToDoc(SwitchToDocEvent event)
         {
            ensureVisible(false);
            activeColumn_.setPhysicalTabIndex(event.getSelectedIndex());

            // Fire an activation event just to ensure the activated
            // tab gets focus
            commands_.activateSource().execute();
         }
      });

      // the gutter's commands come and go with the markers
      userPrefs.showGitDiffGutter().addValueChangeHandler(event -> manageCommands(true));

      // a Julia file's run commands come and go with the Julia console (see
      // JuliaFileType); the editor toolbar's buttons follow separately, in
      // TextEditingTargetWidget
      userPrefs.juliaConsoleEnabled().addValueChangeHandler(event -> manageCommands(false));

      userPrefs.allowSourceColumns().addValueChangeHandler(event ->
      {
         boolean enabled = userPrefs.allowSourceColumns().getValue();
         commands_.focusSourceColumnSeparator().setEnabled(enabled);
         commands_.focusSourceColumnSeparator().setVisible(enabled);

         // The visibility of the following commands is in part determined by if we've reached
         // the max number of source columns allowed. PaneManager helps manage these commands so
         // when modifying this code, update the change handler there as well.
         boolean visible = enabled && columnList_.size() <= PaneManager.MAX_COLUMN_COUNT + 1;

         commands_.newSourceColumn().setEnabled(enabled);
         commands_.newSourceColumn().setVisible(visible);

         commands_.openSourceDocNewColumn().setEnabled(enabled);
         commands_.openSourceDocNewColumn().setVisible(visible);

      });

      sourceNavigationHistory_.addChangeHandler(event -> manageSourceNavigationCommands());

      SourceColumn column = GWT.create(SourceColumn.class);
      column.loadDisplay(MAIN_SOURCE_NAME, MAIN_SOURCE_NAME, display, this);
      columnList_.add(column);

      new JSObjectStateValue("source-column-manager",
                             "column-info",
                              ClientState.PERSISTENT,
                              session_.getSessionInfo().getClientState(),
                              false)
      {
         @Override
         protected void onInit(JsObject value)
         {
            if (!userPrefs_.allowSourceColumns().getGlobalValue())
            {
               if (columnList_.size() > 1)
               {
                  PaneConfig paneConfig = userPrefs_.panes().getValue().cast();
                  userPrefs_.panes().setGlobalValue(PaneConfig.create(
                     JsArrayUtil.copy(paneConfig.getQuadrants()),
                     paneConfig.getTabSet1(),
                     paneConfig.getTabSet2(),
                     paneConfig.getHiddenTabSet(),
                     paneConfig.getConsoleLeftOnTop(),
                     paneConfig.getConsoleRightOnTop(),
                     0,
                     paneConfig.getSidebar(),
                     paneConfig.getSidebarVisible(),
                     paneConfig.getSidebarLocation()).cast());
                  consolidateColumns(1);
               }
               return;
            }

            if (value == null)
            {
               // default to main column name here because we haven't loaded any columns yet
               columnState_ =
                  State.createState(JsUtil.toJsArrayString(getNames(false)),
                                    MAIN_SOURCE_NAME);
               return;
            }

            State state = value.cast();
            for (int i = 0; i < state.getNames().length; i++)
            {
               String name = state.getNames()[i];
               if (!StringUtil.equals(name, MAIN_SOURCE_NAME))
                  add(name, false);
            }
         }

         @Override
         protected JsObject getValue()
         {
            return columnState_.cast();
         }
      };

      setActive(column.getName());

      // register custom focus handler for case where ProseMirror
      // instance (or element within) had focus
      ModalReturnFocus.registerReturnFocusHandler((Element el) ->
      {
         final String sourceClass = ClassIds.getClassId(ClassIds.SOURCE_PANEL);
         Element sourceEl = DomUtils.findParentElement(el, (Element parent) ->
         {
            return parent.hasClassName(sourceClass);
         });

         if (sourceEl != null)
         {
            commands_.activateSource().execute();
            return true;
         }

         return false;
      });
   }

   public ColumnName add()
   {
      Source.Display display = GWT.create(SourcePane.class);
      return add(display, false);
   }

   public ColumnName add(String name, boolean updateState)
   {
      return add(name, false, updateState);
   }

   public ColumnName add(String name, boolean activate, boolean updateState)
   {
      Source.Display display = GWT.create(SourcePane.class);
      return add(name, computeAccessibleName(), display, activate, updateState);
   }

   public ColumnName add(Source.Display display, boolean activate)
   {
      return add(display, activate, true);
   }

   public ColumnName add(Source.Display display, boolean activate, boolean updateState)
   {
      return add(COLUMN_PREFIX + sourceColumnCounter_++,
                  computeAccessibleName(),
                  display,
                  activate,
                  updateState);
   }

   public ColumnName add(String name, String accessibleName, Source.Display display,
                     boolean activate, boolean updateState)
   {
      if (containsName(name))
         return new ColumnName();

      SourceColumn column = GWT.create(SourceColumn.class);
      column.loadDisplay(name, accessibleName, display, this);
      columnList_.add(column);

      if (activate || activeColumn_ == null)
         setActive(column);

      if (updateState)
         columnState_ = State.createState(JsUtil.toJsArrayString(getNames(false)),
                                          getActive().getName());
      return new ColumnName(column.getName(), column.getAccessibleName());
   }

   public void initialSelect(String docId)
   {
      SourceColumn lastActive = getByName(columnState_.getActiveColumn());
      if (lastActive != null)
         setActive(lastActive);

      // if the persisted document is gone (e.g. it was closed before the
      // reload), stay on the last active column; its currently selected tab
      // still receives the initial selection (and onInitiallyLoaded())
      SourceColumn column = findByDocument(docId);
      if (column != null)
         setActive(column);

      getActive().initialSelect(docId);
   }

   public void setActive(int xpos)
   {
      SourceColumn column = findByPosition(xpos);
      if (column == null)
         return;
      setActive(column);
   }

   public void setActive(String name)
   {
      if (StringUtil.isNullOrEmpty(name) &&
          activeColumn_ != null)
      {
         if (hasActiveEditor())
            activeColumn_.setActiveEditor("");
         activeColumn_ = null;
         return;
      }

      // If we can't find the column, use the main column. This may happen on start up.
      SourceColumn column = getByName(name);
      if (column == null)
         column = getByName(MAIN_SOURCE_NAME);
      setActive(column);
   }

   private void setActive(EditingTarget target)
   {
      setActive(findByDocument(target.getId()));
      activeColumn_.setActiveEditor(target);
   }

   public void setActive(SourceColumn column)
   {
      // Delayed callbacks can retain a column after its last tab was closed.
      // Do not let them make an unregistered column the active destination.
      if (column != null && !columnList_.contains(column))
         return;

      SourceColumn prevColumn = activeColumn_;
      activeColumn_ = column;

      // If the active column changed, we need to update the active editor
      if (prevColumn != activeColumn_)
      {
         if (prevColumn != null)
         {
            prevColumn.setActiveEditor("");
            if (!hasActiveEditor())
               activeColumn_.setActiveEditor();
            manageCommands(true);
         }
         columnState_ = State.createState(JsUtil.toJsArrayString(getNames(false)),
            activeColumn_ == null ? "" : activeColumn_.getName());
      }
   }

   private void setActiveDocId(String docId)
   {
      if (StringUtil.isNullOrEmpty(docId))
         return;

      for (SourceColumn column : columnList_)
      {
         EditingTarget target = column.setActiveEditor(docId);
         if (target != null)
         {
            setActive(target);
            return;
         }
      }
   }

   public void setDocsRestored()
   {
      docsRestored_ = true;
   }

   public void setOpeningForSourceNavigation(boolean value)
   {
      openingForSourceNavigation_ = value;
   }

   public void activateColumn(String name, final Command afterActivation)
   {
      if (!StringUtil.isNullOrEmpty(name))
         setActive(getByName(name));

      if (!hasActiveEditor())
      {
         if (activeColumn_ == null)
            setActive(MAIN_SOURCE_NAME);
         newDoc(FileTypeRegistry.R, new ResultCallback<EditingTarget, ServerError>()
         {
            @Override
            public void onSuccess(EditingTarget target)
            {
               setActive(target);
               doActivateSource(afterActivation);
            }
         });
      }
      else
      {
         doActivateSource(afterActivation);
      }
   }

   public String getLeftColumnName()
   {
     return columnList_.get(columnList_.size() - 1).getName();
   }

   public String getNextColumnName()
   {
      int index = columnList_.indexOf(getActive());
      if (index < 1)
         return "";
      else
         return columnList_.get(index - 1).getName();
   }

   public String getPreviousColumnName()
   {
      int index = columnList_.indexOf(getActive());
      if (index == getSize() - 1)
         return "";
      else
         return columnList_.get(index + 1).getName();

   }

   // This method sets activeColumn_ to the main column if it is null. It should be used in cases
   // where it is better for the column to be the main column than null.
   public SourceColumn getActive()
   {
      if (activeColumn_ != null &&
         columnList_.contains(activeColumn_) &&
         (columnList_.get(0).asWidget().getOffsetWidth() == 0 ||
          (activeColumn_.asWidget().isAttached() &&
           activeColumn_.asWidget().getOffsetWidth() > 0)))
         return activeColumn_;
      setActive(MAIN_SOURCE_NAME);

      return activeColumn_;
   }

   public String getActiveDocId()
   {
      if (hasActiveEditor())
         return activeColumn_.getActiveEditor().getId();
      return null;
   }

   public String getActiveDocPath()
   {
      if (hasActiveEditor())
         return activeColumn_.getActiveEditor().getPath();
      return null;
   }

   public boolean isActiveDocDirty()
   {
      if (!hasActiveEditor())
         return false;
      return isDirty(activeColumn_.getActiveEditor());
   }

   // dirtyState() is a Value<Boolean> that can still be null before the
   // editor finishes initializing, so treat "unknown" as clean.
   private static boolean isDirty(EditingTarget editor)
   {
      Boolean dirty = editor.dirtyState().getValue();
      return dirty != null && dirty;
   }

   /**
    * Native Ace editor instance backing the active source document, or null
    * when there is no active editor or the active editor is not Ace-backed
    * (e.g. data viewer, object explorer, code browser). Exposed to JS via
    * the automation bridge (`window.rstudio.documents.activeEditor()`); tests
    * call Ace API methods (getValue, getSession, setValue, ...) on it
    * directly instead of walking the DOM for a `.ace_editor` element.
    */
   public JavaScriptObject getActiveNativeEditor()
   {
      if (!hasActiveEditor())
         return null;
      EditingTarget target = activeColumn_.getActiveEditor();
      if (!(target instanceof TextEditingTarget))
         return null;
      DocDisplay display = ((TextEditingTarget) target).getPrimaryDisplay();
      if (!(display instanceof AceEditor))
         return null;
      return ((AceEditor) display).getWidget().getEditor();
   }

   /**
    * Get selections from the active editor as a JSON array.
    * Format: [{ "startLine": n, "startCharacter": n, "endLine": n, "endCharacter": n, "text": "..." }, ...]
    * For cursor position (no selection), start and end will be the same position and text will be empty.
    * Returns empty array if no active editor or editor is not a TextEditingTarget.
    */
   public JsArray<JavaScriptObject> getActiveEditorSelectionsJson()
   {
      if (!hasActiveEditor())
         return JavaScriptObject.createArray().cast();

      EditingTarget target = activeColumn_.getActiveEditor();
      if (!(target instanceof TextEditingTarget))
         return JavaScriptObject.createArray().cast();

      TextEditingTarget textTarget = (TextEditingTarget) target;
      DocDisplay display = textTarget.activeDisplay();

      // Get all selection ranges (supports multi-cursor)
      Range[] ranges = display.getNativeSelection().getAllRanges();
      if (ranges == null || ranges.length == 0)
         return JavaScriptObject.createArray().cast();

      // Build the selections array with text for each range
      JsArray<JavaScriptObject> result = JavaScriptObject.createArray().cast();
      for (Range range : ranges)
      {
         String text = display.getTextForRange(range);
         result.push(DocSelectionChangedEvent.Selection.create(range, text));
      }
      return result;
   }

   public boolean hasActiveEditor()
   {
      return activeColumn_ != null && activeColumn_.getActiveEditor() != null;
   }

   // Whether keyboard focus is in the editor of a script, whose code runs in
   // the terminal rather than the console.
   public boolean isScriptEditorFocused()
   {
      if (!hasActiveEditor())
         return false;

      EditingTarget target = activeColumn_.getActiveEditor();
      TextFileType fileType = target.getTextFileType();
      if (fileType == null || !fileType.isScript())
         return false;

      Element focused = DomUtils.getActiveElement();
      return focused != null && target.asWidget().getElement().isOrHasChild(focused);
   }

   public boolean isActiveEditor(EditingTarget editingTarget)
   {
      return hasActiveEditor() && activeColumn_.getActiveEditor() == editingTarget;
   }

   public boolean getDocsRestored()
   {
      return docsRestored_;
   }

   // see if there are additional command palette items made available
   // by the active editor
   public CommandPaletteEntryProvider getPaletteEntryProvider()
   {
      if (!hasActiveEditor())
         return null;

      return activeColumn_.getActiveEditor().getPaletteEntryProvider();
   }

   public int getTabCount()
   {
      return getActive().getTabCount();
   }

   public int getPhysicalTabIndex()
   {
      if (getActive() != null)
         return getActive().getPhysicalTabIndex();
      else
         return -1;
   }

   public ArrayList<String> getNames(boolean excludeMain)
   {
      ArrayList<String> result = new ArrayList<>();
      columnList_.forEach((column) ->{
         if (!excludeMain || !StringUtil.equals(column.getName(), MAIN_SOURCE_NAME))
            result.add(column.getName());
      });
      return result;
   }

   public ArrayList<Widget> getWidgets(boolean excludeMain)
   {
      ArrayList<Widget> result = new ArrayList<>();
      for (SourceColumn column : columnList_)
      {
         if (!excludeMain || !StringUtil.equals(column.getName(), MAIN_SOURCE_NAME))
            result.add(column.asWidget());
      }
      return result;
   }

   public ArrayList<SourceColumn> getColumnList()
   {
      return columnList_;
   }

   public Element getActiveElement()
   {
      if (activeColumn_ == null)
         return null;
      return activeColumn_.asWidget().getElement();
   }

   public Widget getWidget(String name)
   {
      return getByName(name) == null ? null : getByName(name).asWidget();
   }

   public Session getSession()
   {
      return session_;
   }

   public SourceNavigationHistory getSourceNavigationHistory()
   {
      return sourceNavigationHistory_;
   }

   public void recordCurrentNavigationHistoryPosition()
   {
      if (hasActiveEditor())
         activeColumn_.getActiveEditor().recordCurrentNavigationPosition();
   }

   public String getEditorPositionString()
   {
      if (hasActiveEditor())
         return activeColumn_.getActiveEditor().getCurrentStatus();
      return constants_.noDocumentTabsOpen();
   }

   public Synctex getSynctex()
   {
      return synctex_;
   }

   public UserState getUserState()
   {
      return userState_;
   }

   public int getSize()
   {
      return columnList_.size();
   }

   public SourceColumn get(int index)
   {
      if (index >= columnList_.size())
         return null;
      return columnList_.get(index);
   }

   public int getUntitledNum(String prefix)
   {
      AtomicInteger max = new AtomicInteger();
      columnList_.forEach((column) ->
          max.set(Math.max(max.get(), column.getUntitledNum(prefix))));
      return max.intValue();
   }

   public native final int getUntitledNum(String name, String prefix) /*-{
       var match = (new RegExp("^" + prefix + "([0-9]{1,5})$")).exec(name);
       if (!match)
           return 0;
       return parseInt(match[1]);
   }-*/;

   public void clearSourceNavigationHistory()
   {
      if (!hasDoc())
         sourceNavigationHistory_.clear();
   }

   public void manageCommands(boolean forceSync)
   {
      boolean saveAllEnabled = false;

      for (SourceColumn column : columnList_)
      {
         if (column.isInitialized() &&
            !StringUtil.equals(getActive().getName(), column.getName()))
            column.manageCommands(forceSync, activeColumn_);

         // if one document is dirty then we are enabled
         if (!saveAllEnabled && column.isSaveCommandActive())
           saveAllEnabled = true;
      }

      // the active column is always managed last because any column can disable a command, but
      // only the active one can enable a command
      if (activeColumn_.isInitialized())
         activeColumn_.manageCommands(forceSync, activeColumn_); 

      if (!session_.getSessionInfo().getAllowShell())
         commands_.sendToTerminal().setVisible(false);

      // if source windows are open, managing state of the command becomes
      // complicated, so leave it enabled
      if (windowManager_.areSourceWindowsOpen())
         commands_.saveAllSourceDocs().setEnabled(saveAllEnabled);

      if (activeColumn_ != null &&
          !StringUtil.equals(activeColumn_.getName(), MAIN_SOURCE_NAME))
         commands_.focusSourceColumnSeparator().setEnabled(true);
      else
         commands_.focusSourceColumnSeparator().setEnabled(false);
      manageSourceNavigationCommands();
   }

   private void manageSourceNavigationCommands()
   {
      commands_.sourceNavigateBack().setEnabled(
         sourceNavigationHistory_.isBackEnabled());
      commands_.sourceNavigateForward().setEnabled(
         sourceNavigationHistory_.isForwardEnabled());
   }

   public EditingTarget addTab(SourceDocument doc, int mode, SourceColumn column)
   {
      if (column == null)
         column = getActive();
      return column.addTab(doc, mode);
   }

   public EditingTarget addTab(SourceDocument doc, boolean atEnd,
                               int mode, SourceColumn column)
   {
      if (column == null || getByName(column.getName()) == null)
         column = getActive();
      return column.addTab(doc, atEnd, mode);
   }

   public EditingTarget findEditor(String docId)
   {
      for (SourceColumn column : columnList_)
      {
         EditingTarget target = column.getDoc(docId);
         if (target != null)
            return target;
      }
      return null;
   }

   public EditingTarget findEditorByPath(String path)
   {
      if (StringUtil.isNullOrEmpty(path))
         return null;

      for (SourceColumn column : columnList_)
      {
         EditingTarget target = column.getEditorWithPath(path);
         if (target != null)
            return target;
      }
      return null;
   }

   public SourceColumn findByDocument(String docId)
   {
      for (SourceColumn column : columnList_)
      {
         if (column.hasDoc(docId))
            return column;
      }
      return null;
   }

   public SourceColumn findByPosition(int x)
   {
      for (SourceColumn column : columnList_)
      {

         Widget w = column.asWidget();
         int left = w.getAbsoluteLeft();
         int right = w.getAbsoluteLeft() + w.getOffsetWidth();

         if (x >= left && x <= right)
            return column;
      }
      return null;
   }

   public boolean isEmpty(String name)
   {
      return getByName(name) == null || getByName(name).getTabCount() == 0;
   }

   public boolean requestActiveEditorContext()
   {
      boolean hasActiveEditor =
            hasActiveEditor() &&
            activeColumn_.getActiveEditor() instanceof TextEditingTarget;

      if (!hasActiveEditor)
         return false;

      TextEditingTarget editingTarget = (TextEditingTarget) activeColumn_.getActiveEditor();
      editingTarget.getEditorContext();
      return true;
   }
   
   public boolean requestEditorContext(String id)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            if (target instanceof TextEditingTarget)
            {
               if (StringUtil.equals(target.getId(), id))
               {
                  ((TextEditingTarget) target).getEditorContext();
                  return true;
               }
            }
         }
      }
      
      return false;
   }

   public void activateCodeBrowser(
      final String codeBrowserPath,
      boolean replaceIfActive,
      boolean closeOnDebugSessionEnded,
      final ResultCallback<CodeBrowserEditingTarget, ServerError> callback)
   {
      // first check to see if this request can be fulfilled with an existing
      // code browser tab
      EditingTarget target = selectTabWithDocPath(codeBrowserPath);
      if (target != null)
      {
         callback.onSuccess((CodeBrowserEditingTarget) target);
         return;
      }

      // then check to see if the active editor is a code browser -- if it is,
      // we'll use it as is, replacing its contents
      if (replaceIfActive &&
          hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof CodeBrowserEditingTarget)
      {
         events_.fireEvent(new CodeBrowserCreatedEvent(activeColumn_.getActiveEditor().getId(),
            codeBrowserPath));
         callback.onSuccess((CodeBrowserEditingTarget) activeColumn_.getActiveEditor());
         return;
      }

      // create a new one
      newDoc(FileTypeRegistry.CODEBROWSER,
         new ResultCallback<EditingTarget, ServerError>()
         {
         
            private HandlerRegistration handler_;
         
            @Override
            public void onSuccess(EditingTarget target)
            {
               events_.fireEvent(new CodeBrowserCreatedEvent(target.getId(), codeBrowserPath));
               
               CodeBrowserEditingTarget codeTarget = (CodeBrowserEditingTarget) target;
               if (closeOnDebugSessionEnded)
               {
                  handler_ = events_.addHandler(DebugModeChangedEvent.TYPE, new DebugModeChangedEvent.Handler()
                  {
                     @Override
                     public void onDebugModeChanged(DebugModeChangedEvent event)
                     {
                        if (!event.debugging())
                        {
                           handler_.removeHandler();
                           try
                           {
                              closeTab(target, false);
                           }
                           catch (Exception e)
                           {
                              // nothing to do if an error occurs
                           }
                        }
                     }
                  });
               }
               
               callback.onSuccess(codeTarget);
            }

            @Override
            public void onFailure(ServerError error)
            {
               callback.onFailure(error);
            }

            @Override
            public void onCancelled()
            {
               callback.onCancelled();
            }

         });
   }

   public void activateObjectExplorer(ObjectExplorerHandle handle)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            // bail if this isn't an object explorer filetype
            FileType fileType = target.getFileType();
            if (!(fileType instanceof ObjectExplorerFileType))
               continue;

            // check for identical titles
            if (handle.getTitle() == target.getTitle())
            {
               ((ObjectExplorerEditingTarget) target).update(handle, true);
               ensureVisible(false);
               column.selectTab(target.asWidget());
               return;
            }
         }
      }
      
      ensureVisible(true);
      server_.newDocument(
         FileTypeRegistry.OBJECT_EXPLORER.getTypeId(),
         null,
         (JsObject) handle.cast(),
         new SimpleRequestCallback<SourceDocument>(constants_.showObjectExplorer())
         {
            @Override
            public void onResponseReceived(SourceDocument response)
            {
               getActive().addTab(response, Source.OPEN_INTERACTIVE);
            }
         });
   }

   public void refreshObjectExplorer(ObjectExplorerHandle handle)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            // bail if this isn't an object explorer filetype
            FileType fileType = target.getFileType();
            if (!(fileType instanceof ObjectExplorerFileType))
               continue;

            // check for identical titles
            if (handle.getTitle() == target.getTitle())
            {
               
               ((ObjectExplorerEditingTarget) target).update(handle, false);
               return;
            }
         }
      }
   }

   public void closeObjectExplorer(ObjectExplorerHandle handle)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            // bail if this isn't an object explorer filetype
            FileType fileType = target.getFileType();
            if (!(fileType instanceof ObjectExplorerFileType))
               continue;

            // check for identical titles
            if (handle.getTitle() == target.getTitle())
            {
               column.closeTab(target.asWidget(), false);
               return;
            }
         }
      }
   }

   public void showOverflowPopout()
   {
      ensureVisible(false);
      getActive().showOverflowPopout();
   }

   public void showDataItem(DataItem data)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            String path = target.getPath();
            if (path != null && path.equals(data.getURI()))
            {
               ((DataEditingTarget) target).updateData(data);

               ensureVisible(false);
               column.selectTab(target.asWidget());
               return;
            }
         }
      }

      ensureVisible(true);
      server_.newDocument(
         FileTypeRegistry.DATAFRAME.getTypeId(),
         null,
         (JsObject) data.cast(),
         new SimpleRequestCallback<SourceDocument>(constants_.showDataFrame())
         {
            @Override
            public void onResponseReceived(SourceDocument response)
            {
               getActive().addTab(response, Source.OPEN_INTERACTIVE);
            }
         });
   }

   public void closeDataItem(DataItem data)
   {
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            String path = target.getPath();
            if (path != null && path.equals(data.getURI()))
            {
               column.closeTab(target.asWidget(), false);
               return;
            }
         }
      }
   }

   public void showUnsavedChangesDialog(
      String title,
      ArrayList<UnsavedChangesTarget> dirtyTargets,
      OperationWithInput<UnsavedChangesDialog.Result> saveOperation,
      Command onCancelled)
   {
      getActive().showUnsavedChangesDialog(title, dirtyTargets, saveOperation, onCancelled);
   }

   public boolean insertSource(String code, boolean isBlock)
   {
      if (!hasActiveEditor())
         return false;
      return getActive().insertCode(code, isBlock);
   }

   @Handler
   public void onMoveTabRight()
   {
      getActive().moveTab(activeColumn_.getPhysicalTabIndex(), 1);
   }

   @Handler
   public void onMoveTabLeft()
   {
      getActive().moveTab(activeColumn_.getPhysicalTabIndex(), -1);
   }

   @Handler
   public void onMoveTabToFirst()
   {
      getActive().moveTab(activeColumn_.getPhysicalTabIndex(),
         activeColumn_.getPhysicalTabIndex() * -1);
   }

   @Handler
   public void onMoveTabToLast()
   {
      getActive().moveTab(activeColumn_.getPhysicalTabIndex(),
         (activeColumn_.getTabCount() -
            activeColumn_.getPhysicalTabIndex()) - 1);
   }

   @Handler
   public void onSwitchToTab()
   {
      if (getActive().getTabCount() == 0)
         return;
      showOverflowPopout();
   }

   @Handler
   public void onFirstTab()
   {
      if (getActive().getTabCount() == 0)
         return;

      ensureVisible(false);
      if (getActive().getTabCount() > 0)
         getActive().setPhysicalTabIndex(0);
   }

   @Handler
   public void onPreviousTab()
   {
      switchToTab(-1, userPrefs_.wrapTabNavigation().getValue());
   }

   @Handler
   public void onNextTab()
   {
      switchToTab(1, userPrefs_.wrapTabNavigation().getValue());
   }

   @Handler
   public void onLastTab()
   {
      if (getActive().getTabCount() == 0)
         return;

      activeColumn_.ensureVisible(false);
      if (activeColumn_.getTabCount() > 0)
         activeColumn_.setPhysicalTabIndex(activeColumn_.getTabCount() - 1);
   }

   @Handler
   public void onCloseSourceDoc()
   {
      closeSourceDoc(true);
   }

   @Handler
   public void onFindInFiles()
   {
      String searchPattern = "";
      if (hasActiveEditor() && activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget textEditor = (TextEditingTarget) activeColumn_.getActiveEditor();
         String selection = textEditor.getSelectedText();
         boolean multiLineSelection = selection.indexOf('\n') != -1;

         if ((selection.length() != 0) && !multiLineSelection)
            searchPattern = selection;
      }

      events_.fireEvent(new FindInFilesEvent(searchPattern));
   }
   
   private void endDebugHighlighting()
   {
      for (SourceColumn column : getColumnList())
      {
         for (EditingTarget target : column.getEditors())
         {
            target.endDebugHighlighting();
         }
      }
   }

   @Override
   public void onDebugModeChanged(DebugModeChangedEvent evt)
   {
      // when debugging ends, always disengage any active debug highlights
      // note that the editor being debugged might not be currently active,
      // so just broadcast this to all open editors
      if (!evt.debugging())
      {
         endDebugHighlighting();
      }
   }

   @Override
   public void onSourceExtendedTypeDetected(SourceExtendedTypeDetectedEvent e)
   {
      // set the extended type of the specified source file

      EditingTarget target = findEditor(e.getDocId());
      if (target == null)
         return;

      String previousType = target.getExtendedFileType();
      target.adaptToExtendedFileType(e.getExtendedType());

      // The extended type decides some commands (e.g. Publish). It is detected
      // after every save, so refresh only when it changed.
      if (!StringUtil.equals(previousType, target.getExtendedFileType()))
         manageCommands(false);
   }

   @Override
   public void onDocumentCloseAllNoSave(DocumentCloseAllNoSaveEvent event)
   {
      revertUnsavedTargets(() -> closeAllTabs(null, false, null));
   }

   @Override
   public void onDocumentResetToUntitled(DocumentResetToUntitledEvent event)
   {
      // Reuse an existing untitled doc if one is open. Untitled = no path.
      //
      // A *dirty* untitled doc is not reusable: revertUnsavedTargets below
      // only reverts file-backed editors, so keeping it would carry the
      // previous caller's unsaved text into the "clean slate" this event
      // promises. That text then surfaces later as a modal Save File prompt
      // the next time anything saves all documents, whose glass panel blocks
      // every subsequent click. Close it with the rest and start fresh.
      String existingUntitledId = null;
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget editor : column.getEditors())
         {
            if (editor.getPath() == null && !isDirty(editor))
            {
               existingUntitledId = editor.getId();
               break;
            }
         }
         if (existingUntitledId != null)
            break;
      }

      if (existingUntitledId != null)
      {
         final String keepId = existingUntitledId;
         revertUnsavedTargets(() -> closeAllTabs(keepId, false, null));
         return;
      }

      // No untitled doc to keep. Create one first, then close the rest in
      // its onSuccess -- this way the source pane never reaches zero tabs
      // and so never starts the HIDE animation that races a subsequent
      // file.edit. A failure falls back to closing everything, so it needs
      // no dialog.
      getActive().newDoc(FileTypeRegistry.R, new ResultCallback<EditingTarget, ServerError>()
      {
         @Override
         public void onSuccess(EditingTarget target)
         {
            final String keepId = target.getId();
            revertUnsavedTargets(() -> closeAllTabs(keepId, false, null));
         }

         @Override
         public void onFailure(ServerError error)
         {
            Debug.logError(error);
            // Fall back to a plain close-all so callers still see an empty
            // (or near-empty) pane rather than a wedged half-state.
            revertUnsavedTargets(() -> closeAllTabs(null, false, null));
         }
      }, false);
   }

   @Override
   public void onDocumentClose(DocumentCloseEvent event)
   {
      EditingTarget target = findEditor(event.getDocId());
      if (target == null)
         return;
      findByDocument(event.getDocId()).closeTab(target.asWidget(), true, null);
   }

   @Override
   public void onAssistantRuntimeStatusChangedEvent(AssistantRuntimeStatusChangedEvent event)
   {
      int status = event.getStatus();

      // After Copilot first starts let it know about documents that were loaded before
      // it started (i.e. files loaded from a previous session).
      if (status == AssistantRuntimeStatusChangedEvent.RUNNING && !copilotNotifiedAboutOpenFiles_)
      {
         server_.assistantRegisterOpenFiles(getOpenFilePaths(), new VoidServerRequestCallback());
         copilotNotifiedAboutOpenFiles_ = true;

      }
      else if (status == AssistantRuntimeStatusChangedEvent.STOPPING ||
               status == AssistantRuntimeStatusChangedEvent.STOPPED)
      {
         // In case Copilot gets turned back on during the current session...
         copilotNotifiedAboutOpenFiles_ = false;
      }
   }

   // return an array of strings containing file paths of all open files
   public ArrayList<String> getOpenFilePaths()
   {
      ArrayList<String> paths = new ArrayList<>();
      for (SourceColumn column : columnList_)
      {
         for (EditingTarget target : column.getEditors())
         {
            String path = target.getPath();
            if (path != null)
               paths.add(path);
         }
      }
      return paths;
   }

   public void nextTabWithWrap()
   {
      switchToTab(1, true);
   }

   public void prevTabWithWrap()
   {
      switchToTab(-1, true);
   }

   private void switchToTab(int delta, boolean wrap)
   {
      if (getActive().getTabCount() == 0)
         return;

      activeColumn_.ensureVisible(false);

      int targetIndex = activeColumn_.getPhysicalTabIndex() + delta;
      if (targetIndex > (activeColumn_.getTabCount() - 1))
      {
         if (wrap)
            targetIndex = 0;
         else
            return;
      }
      else if (targetIndex < 0)
      {
         if (wrap)
            targetIndex = activeColumn_.getTabCount() - 1;
         else
            return;
      }
      activeColumn_.setPhysicalTabIndex(targetIndex);
   }

   private void doActivateSource(final Command afterActivation)
   {
      getActive().ensureVisible(false);
      if (hasActiveEditor())
      {
         activeColumn_.getActiveEditor().focus();
         activeColumn_.getActiveEditor().ensureCursorVisible();
      }

      if (afterActivation != null)
         afterActivation.execute();
   }

   // new doc functions

   public void newQuartoDoc()
   {
      quartoCommands_.newQuarto(false);
   }
   
   public void newQuartoPres()
   {
      quartoCommands_.newQuarto(true);
   }
   
   
   public void newRMarkdownV1Doc()
   {
      newSourceDocWithTemplate(FileTypeRegistry.RMARKDOWN,
         "",
         "v1.Rmd",
         Position.create(3, 0));
   }

   public void newRMarkdownV2Doc()
   {
      rmarkdown_.showNewRMarkdownDialog(
         new OperationWithInput<NewRMarkdownDialog.Result>()
         {
            @Override
            public void execute(final NewRMarkdownDialog.Result result)
            {
               if (result == null)
               {
                  // No document chosen, just create an empty one
                  newSourceDocWithTemplate(FileTypeRegistry.RMARKDOWN, "", "default.Rmd");
               }
               else if (result.isNewDocument())
               {
                  NewRMarkdownDialog.RmdNewDocument doc =
                     result.getNewDocument();
                  String author = doc.getAuthor();
                  if (author.length() > 0)
                  {
                     userPrefs_.documentAuthor().setGlobalValue(author);
                     userPrefs_.writeUserPrefs();
                  }
                  newRMarkdownV2Doc(doc);
               }
               else
               {
                  newDocFromRmdTemplate(result);
               }
            }
         });
   }

   private void newDocFromRmdTemplate(final NewRMarkdownDialog.Result result)
   {
      final RmdChosenTemplate template = result.getFromTemplate();
      if (template.createDir())
      {
         rmarkdown_.createDraftFromTemplate(template);
         return;
      }

      rmarkdown_.getTemplateContent(template,
         new OperationWithInput<String>()
         {
            @Override
            public void execute(final String content)
            {
               if (content.length() == 0)
                  globalDisplay_.showErrorMessage(constants_.templateContentMissing(),
                     constants_.templateAtPathMissing(template.getTemplatePath()));
               newDoc(FileTypeRegistry.RMARKDOWN, content, null);
            }
         });
   }


   private void newRMarkdownV2Doc(
      final NewRMarkdownDialog.RmdNewDocument doc)
   {
      rmarkdown_.frontMatterToYAML((RmdFrontMatter) doc.getJSOResult().cast(),
         null,
         new CommandWithArg<String>()
         {
            @Override
            public void execute(final String yaml)
            {
               String template = "";
               // select a template appropriate to the document type we're creating
               if (doc.getTemplate().equals(RmdTemplateData.PRESENTATION_TEMPLATE))
                  template = "presentation.Rmd";
               else if (doc.isShiny())
               {
                  if (doc.getFormat().endsWith(
                     RmdOutputFormat.OUTPUT_PRESENTATION_SUFFIX))
                     template = "shiny_presentation.Rmd";
                  else
                     template = "shiny.Rmd";
               }
               else
                  template = "document.Rmd";
               newSourceDocWithTemplate(FileTypeRegistry.RMARKDOWN,
                  "",
                  template,
                  Position.create(1, 0),
                  null,
                  new TransformerCommand<String>()
                  {
                     @Override
                     public String transform(String input)
                     {
                        return RmdFrontMatter.FRONTMATTER_SEPARATOR +
                           yaml +
                           RmdFrontMatter.FRONTMATTER_SEPARATOR + "\n" +
                           input;
                     }
                  });
            }
         });
   }

   public void newSourceDocWithTemplate(final TextFileType fileType,
                                        String name,
                                        String template)
   {
      newSourceDocWithTemplate(fileType, name, template, null);
   }

   public void newSourceDocWithTemplate(final TextFileType fileType,
                                        String name,
                                        String template,
                                        final Position cursorPosition)
   {
      newSourceDocWithTemplate(fileType, name, template, cursorPosition, null);
   }

   public void newSourceDocWithTemplate(
      final TextFileType fileType,
      String name,
      String template,
      final Position cursorPosition,
      final CommandWithArg<EditingTarget> onSuccess)
   {
      newSourceDocWithTemplate(fileType, name, template, cursorPosition, onSuccess, null);
   }

   public void startDebug()
   {
      getActive().setPendingDebugSelection();
   }

   private EditingTarget selectTabWithDocPath(String path)
   {
      for (SourceColumn column : columnList_)
      {
         EditingTarget editor = column.getEditorWithPath(path);
         if (editor != null)
         {
            column.selectTab(editor.asWidget());
            return editor;
         }
      }
      return null;
   }

   void newSourceDocWithTemplate(
      final TextFileType fileType,
      String name,
      String template,
      final Position cursorPosition,
      final CommandWithArg<EditingTarget> onSuccess,
      final TransformerCommand<String> contentTransformer)
   {
      final ProgressIndicator indicator = new GlobalProgressDelayer(
         globalDisplay_, 500, constants_.creatingNewDocument()).getIndicator();

      server_.getSourceTemplate(name,
         template,
         new ServerRequestCallback<String>()
         {
            @Override
            public void onResponseReceived(String templateContents)
            {
               indicator.onCompleted();

               if (contentTransformer != null)
                  templateContents = contentTransformer.transform(templateContents);

               newDoc(fileType,
                  templateContents,
                  new ResultCallback<EditingTarget, ServerError>()
                  {
                     @Override
                     public void onSuccess(EditingTarget target)
                     {
                        if (cursorPosition != null)
                           target.setCursorPosition(cursorPosition);

                        if (onSuccess != null)
                           onSuccess.execute(target);
                     }
                  });
            }

            @Override
            public void onError(ServerError error)
            {
               indicator.onError(error.getUserMessage());
            }
         });
   }

   public void newDoc(EditableFileType fileType,
                      ResultCallback<EditingTarget, ServerError> callback)
   {
      getActive().newDoc(fileType, callback);
   }

   public void newDoc(EditableFileType fileType,
                      final String contents,
                      final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      getActive().newDoc(fileType, contents, resultCallback);
   }

   public void newDoc(EditableFileType fileType,
                      final SourceColumn targetColumn,
                      final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      targetColumn.newDoc(fileType, resultCallback);
   }

   public void disownDoc(String docId)
   {
      SourceColumn column = findByDocument(docId);
      disownDoc(docId, column, false);
   }

   // When dragging between columns/windows, we need to be specific about which column we're
   // removing the document from as it may exist in more than one column. If the column is null,
   // it is assumed that we are a satellite window and do not have multiple displays.
   public void disownDoc(String docId, SourceColumn column, boolean isDrag)
   {
      if (column == null)
      {
         if (getSize() > 1)
            Debug.logWarning("Warning: No column was provided to remove the doc from.");
         column = getActive();
      }
      boolean setNewActiveEditor = false;
      if (column == getActive() && column.getEditors().size() > 1)
         setNewActiveEditor = true;

      column.closeDoc(docId);
      if (isDrag)
         column.cancelTabDrag();
      if (setNewActiveEditor)
         column.setActiveEditor();
   }

   public void selectTab(EditingTarget target)
   {
      SourceColumn column = findByDocument(target.getId());
      column.ensureVisible(false);
      column.selectTab(target.asWidget());
   }

   public void closeTabs(JsArrayString ids)
   {
      if (ids != null)
         columnList_.forEach((column) -> column.closeTabs(ids));
   }

   public void closeTabWithPath(String path, boolean interactive)
   {
      EditingTarget target = findEditorByPath(path);
      closeTab(target, interactive);
   }

   public void closeTab(boolean interactive)
   {
      if (hasActiveEditor())
         closeTab(activeColumn_.getActiveEditor(), interactive);
   }

   public void closeTab(EditingTarget target, boolean interactive)
   {
      findByDocument(target.getId()).closeTab(target.asWidget(), interactive, null);
   }

   public void closeTab(EditingTarget target, boolean interactive, Command onClosed)
   {
      findByDocument(target.getId()).closeTab(
         target.asWidget(), interactive, onClosed);
   }

   private void closeAllTabs(boolean interactive, Command onCompleted)
   {
      if (interactive)
      {
         // call into the interactive tab closer
         commands_.closeAllSourceDocs().execute();
      }
      else
      {
         // revert unsaved targets and close tabs
         revertUnsavedTargets(() -> closeAllTabs(false, onCompleted));
      }
   }

   public void closeAllTabs(String excludeDocId,
                            boolean excludeMain,
                            Command onCompleted)
   {
      // Columns may be deleted when all of their tabs are closed, so we iterate over the current
      // names rather than the column list
      ArrayList<String> columnNames = new ArrayList<>(getNames(false));
      for (String name : columnNames)
         closeAllTabs(getByName(name), excludeDocId, excludeMain, onCompleted);
   }

   public void closeAllTabs(SourceColumn column,
                            String excludeDocId,
                            boolean excludeMain,
                            Command onCompleted)
   {
      if (!excludeMain || !StringUtil.equals(column.getName(), MAIN_SOURCE_NAME))
      {
         final CPSEditingTargetCommand command = (EditingTarget target, Command continuation) ->
         {
            if (!StringUtil.isNullOrEmpty(excludeDocId) && target == column.getDoc(excludeDocId))
            {
               continuation.execute();
            }
            else
            {
               column.closeTab(target.asWidget(), false, continuation);
            }
         };

         cpsExecuteForEachEditor(column.getEditors(), command, onCompleted);
      }
   }

   void closeSourceDoc(boolean interactive)
   {
      if (activeColumn_.getTabCount() == 0)
         return;

      closeTab(interactive);
   }

   public void saveAllSourceDocs()
   {
      columnList_.forEach((column) -> cpsExecuteForEachEditor(
          column.getEditors(),
          (editingTarget, continuation) -> {
             if (editingTarget.dirtyState().getValue())
             {
                editingTarget.save(continuation);
             }
             else
             {
                continuation.execute();
             }
          }));
   }

   public void revertUnsavedTargets(Command onCompleted)
   {
      ArrayList<EditingTarget> unsavedTargets = new ArrayList<>();
      columnList_.forEach((column) -> unsavedTargets.addAll(
          column.getUnsavedEditors(Source.TYPE_FILE_BACKED, null)));

      // revert all of them
      cpsExecuteForEachEditor(

         // targets the user chose not to save
         unsavedTargets,

         // save each editor
          (saveTarget, continuation) -> {
             if (saveTarget.getPath() != null)
             {
                // file backed document -- revert it
                saveTarget.revertChanges(continuation);
             }
             else
             {
                // untitled document -- just close the tab non-interactively
                closeTab(saveTarget, false, continuation);
             }
          },

         // onCompleted at the end
         onCompleted
      );
   }

   /**
    * Close all source documents
    *
    * @param caption caption of command triggering this action
    * @param sourceColumn source column to operate on or null to operate on all columns
    * @param onCompleted callback when done or null
    * @param excludeDocId docId of document to keep open and activate (or null to close all)
    */
   public void closeAllLocalSourceDocs(String caption,
                                       SourceColumn sourceColumn,
                                       Command onCompleted,
                                       final String excludeDocId)
   {
      // collect up a list of dirty documents
      ArrayList<EditingTarget> dirtyTargets = new ArrayList<>();
      // if sourceColumn is not provided, assume we are closing editors for every column
      if (sourceColumn == null)
         columnList_.forEach((column) ->
           dirtyTargets.addAll(column.getDirtyEditors(excludeDocId)));
      else
         dirtyTargets.addAll(sourceColumn.getDirtyEditors(excludeDocId));

      // create a command used to close all tabs
      final Command closeAllTabsCommand = () ->
      {
         if (sourceColumn == null)
            closeAllTabs(excludeDocId, false, null);
         else
            closeAllTabs(sourceColumn, excludeDocId, false, null);
      };

      saveEditingTargetsWithPrompt(caption,
         dirtyTargets,
         CommandUtil.join(closeAllTabsCommand, onCompleted),
         null);
   }

   public ArrayList<String> consolidateColumns(int num)
   {
      ArrayList<String> removedColumns = new ArrayList<>();
      if (num >= columnList_.size() || num < 1)
         return removedColumns;

      for (SourceColumn column : columnList_)
      {
         if (!column.hasDoc() && column.getName() != MAIN_SOURCE_NAME)
         {
            removedColumns.add(column.getName());
            closeColumn(column.getName());
            if (num >= columnList_.size() || num == 1)
               break;
         }
      }

      // if we could not remove empty columns to get to the desired amount, consolidate editors
      SourceColumn mainColumn = getByName(MAIN_SOURCE_NAME);
      if (num < columnList_.size())
      {
         ArrayList<SourceColumn> moveColumns = new ArrayList<>(columnList_);
         moveColumns.remove(mainColumn);

         // remove columns from the end of the list first
         int additionalColumnCount = num - 1;
         if (num > 1 && moveColumns.size() != additionalColumnCount)
            moveColumns = new ArrayList<>(
               moveColumns.subList(additionalColumnCount - 1, moveColumns.size() - 1));

         for (SourceColumn column : moveColumns)
         {
            ArrayList<EditingTarget> editors = column.getEditors();
            for (EditingTarget target : editors)
            {
               if (!target.dirtyState().getValue())
               {
                  column.closeTab(target.asWidget(), false);
                  continue;
               }
               server_.getSourceDocument(target.getId(),
                  new ServerRequestCallback<SourceDocument>()
                  {
                     @Override
                     public void onResponseReceived(final SourceDocument doc)
                     {
                        mainColumn.addTab(doc, Source.OPEN_INTERACTIVE);
                        mainColumn.ensureVisible(true);
                     }

                     @Override
                     public void onError(ServerError error)
                     {
                        globalDisplay_.showErrorMessage(constants_.documentTabMoveFailed(),
                           constants_.couldntMoveTabToWindowError(error.getMessage()));
                     }
                  });
            }
            removedColumns.add(column.getName());
            closeColumn(column, true);
         }
      }

      columnState_ = State.createState(JsUtil.toJsArrayString(getNames(false)),
                                       getActive().getName());
      return removedColumns;
   }

   public void closeColumn(String name)
   {
      SourceColumn column = getByName(name);
      if (column.getTabCount() > 0)
         return;
      if (column == activeColumn_)
         setActive(MAIN_SOURCE_NAME);

      columnList_.remove(column);
      columnState_ = State.createState(JsUtil.toJsArrayString(getNames(false)),
                                       getActive().getName());
   }

   public void closeColumn(SourceColumn column, boolean force)
   {
      if (column.getTabCount() > 0)
      {
         if (!force)
            return;
         else
         {
            for (EditingTarget target : column.getEditors())
               column.closeDoc(target.getId());
         }
      }

      if (column == activeColumn_)
         setActive(MAIN_SOURCE_NAME);
      columnList_.remove(column);
      columnState_ = State.createState(JsUtil.toJsArrayString(getNames(false)),
                                       getActive().getName());
   }

   public void ensureVisible(boolean newTabPending)
   {
      if (getActive() == null)
         return;
      getActive().ensureVisible(newTabPending);
   }

   public void openFile(FileSystemItem file)
   {
      openFile(file, fileTypeRegistry_.getTextTypeForFile(file));
   }

   public void openFile(FileSystemItem file, TextFileType fileType)
   {
      openFile(file,
         fileType,
         new CommandWithArg<EditingTarget>()
         {
            @Override
            public void execute(EditingTarget arg)
            {

            }
         });
   }

   public void openFile(final FileSystemItem file,
                        final TextFileType fileType,
                        final CommandWithArg<EditingTarget> executeOnSuccess)
   {
      openFile(file, fileType, getActive(), executeOnSuccess);
   }

   public void openFile(final FileSystemItem file,
                        final TextFileType fileType,
                        final SourceColumn targetColumn,
                        final CommandWithArg<EditingTarget> executeOnSuccess)
   {
      // add this work to the queue
      // keep track of the associated column
      openFileQueue_.add(new OpenFileEntry(file, fileType, targetColumn, executeOnSuccess));

      // begin queue processing if it's the only work in the queue
      if (openFileQueue_.size() == 1)
         processOpenFileQueue();
   }

   public void editFile(String path,
                        ResultCallback<EditingTarget, ServerError> callback)
   {
      server_.ensureFileExists(path, new ErrorLoggingServerRequestCallback<Boolean>()
      {
         @Override
         public void onResponseReceived(Boolean success)
         {
            if (success)
            {
               FileSystemItem file = FileSystemItem.createFile(path);
               openFile(file, callback);
            }
         }
      });
   }

   private void vimEditFile(String fileName)
   {
      String path = SourceVimCommands.parseFileName(fileName);
      if (path == null)
      {
         globalDisplay_.showErrorMessage(
            constants_.errorWhileOpeningFile(),
            constants_.vimFileNameNotSupported(fileName));
         return;
      }

      // the backend keeps a document's path as given, so resolve the path
      // against R's working directory before opening it
      server_.ensureEditableFile(path, new SimpleRequestCallback<JsObject>(constants_.errorWhileOpeningFile())
      {
         @Override
         public void onResponseReceived(JsObject result)
         {
            String resolvedPath = result.getString("path");
            String error = result.getString("error");

            if (error.equals("is_folder"))
            {
               globalDisplay_.showErrorMessage(
                  constants_.errorWhileOpeningFile(),
                  constants_.vimEditFileIsFolder(resolvedPath));
            }
            else if (error.equals("not_created"))
            {
               globalDisplay_.showErrorMessage(
                  constants_.errorWhileOpeningFile(),
                  constants_.vimEditFileNotCreated(resolvedPath));
            }
            else
            {
               openFile(FileSystemItem.createFile(resolvedPath));
            }
         }
      });
   }

   private void vimNewSourceDoc()
   {
      newDoc(FileTypeRegistry.R, null);
   }

   private void vimOpenAdjacentFile(boolean forward)
   {
      // Source implements these commands
      if (forward)
         commands_.openNextFileOnFilesystem().execute();
      else
         commands_.openPreviousFileOnFilesystem().execute();
   }

   public void openProjectDocs(final Session session, boolean mainColumn)
   {
      if (mainColumn && activeColumn_ != getByName(MAIN_SOURCE_NAME))
         setActive(MAIN_SOURCE_NAME);

      JsArrayString openDocs = session.getSessionInfo().getProjectOpenDocs();
      if (openDocs.length() > 0)
      {
         // set new tab pending for the duration of the continuation
         activeColumn_.incrementNewTabPending();

         // create a continuation for opening the source docs
         SerializedCommandQueue openCommands = new SerializedCommandQueue();

         for (int i = 0; i < openDocs.length(); i++)
         {
            String doc = openDocs.get(i);
            final FileSystemItem fsi = FileSystemItem.createFile(doc);

            openCommands.addCommand(new SerializedCommand()
            {

               @Override
               public void onExecute(final Command continuation)
               {
                  openFile(fsi,
                     fileTypeRegistry_.getTextTypeForFile(fsi),
                     new CommandWithArg<EditingTarget>()
                     {
                        @Override
                        public void execute(EditingTarget arg)
                        {
                           continuation.execute();
                        }
                     });
               }
            });
         }

         // decrement newTabPending and select first tab when done
         openCommands.addCommand(new SerializedCommand()
         {

            @Override
            public void onExecute(Command continuation)
            {
               activeColumn_.decrementNewTabPending();
               onFirstTab();
               continuation.execute();
            }
         });

         // execute the continuation
         openCommands.run();
      }
   }

   public void fireDocTabsChanged()
   {
      activeColumn_.fireDocTabsChanged();
   }

   public void scrollToPosition(FilePosition position, boolean moveCursor, Command onNavigationCompleted)
   {
      // ensure we have an active source column
      getActive();

      if (hasActiveEditor())
      {
         SourcePosition srcPosition = SourcePosition.create(
            position.getLine() - 1,
            position.getColumn() - 1);
         activeColumn_.getActiveEditor().navigateToPosition(
            srcPosition, false, false, moveCursor, onNavigationCompleted);
      }
   }

   private boolean hasDoc()
   {
      for (SourceColumn column : columnList_)
      {
         if (column.hasDoc())
            return true;
      }
      return false;
   }

   private void vimSetTabIndex(int index)
   {
      int tabCount = activeColumn_.getTabCount();
      if (index >= tabCount)
         return;
      activeColumn_.setPhysicalTabIndex(index);
   }

   private void processOpenFileQueue()
   {
      // no work to do
      if (openFileQueue_.isEmpty())
         return;

      // find the first work unit
      final OpenFileEntry entry = openFileQueue_.peek();

      // define command to advance queue
      final Command processNextEntry = new Command()
      {
         @Override
         public void execute()
         {
            openFileQueue_.remove();
            if (!openFileQueue_.isEmpty())
               processOpenFileQueue();

         }
      };
      openFile(
         entry.file,
         entry.fileType,
         entry.targetColumn,
         new ResultCallback<EditingTarget, ServerError>()
         {
            @Override
            public void onSuccess(EditingTarget target)
            {
               processNextEntry.execute();
               if (entry.executeOnSuccess != null)
                  entry.executeOnSuccess.execute(target);
            }

            @Override
            public void onCancelled()
            {
               super.onCancelled();
               processNextEntry.execute();
            }

            @Override
            public void onFailure(ServerError error)
            {
               String message = error.getUserMessage();

               // see if a special message was provided
               JSONValue errValue = error.getClientInfo();
               if (errValue != null)
               {
                  JSONString errMsg = errValue.isString();
                  if (errMsg != null)
                     message = errMsg.stringValue();
               }

               globalDisplay_.showMessage(GlobalDisplay.MSG_ERROR,
                  constants_.errorWhileOpeningFile(),
                  message);

               processNextEntry.execute();
            }
         });
   }

   public void openFile(FileSystemItem file,
                        final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      openFile(file, fileTypeRegistry_.getTextTypeForFile(file), resultCallback);
   }

   public void openFile(final FileSystemItem file,
                        final TextFileType fileType,
                        final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      openFile(file, fileType, getActive(), resultCallback);
   }

   // top-level wrapper for opening files. takes care of:
   //  - making sure the view is visible
   //  - checking whether it is already open and re-selecting its tab
   //  - prohibit opening very large files (>500KB)
   //  - confirmation of opening large files (>100KB)
   //  - finally, actually opening the file from the server
   //    via the call to the lower level openFile method
   public void openFile(final FileSystemItem file,
                        final TextFileType fileType,
                        final SourceColumn targetColumn,
                        final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      targetColumn.ensureVisible(true);

      if (fileType.isRNotebook())
      {
         openNotebook(file, targetColumn, resultCallback);
         return;
      }

      if (file == null)
      {
         newDoc(fileType, targetColumn, resultCallback);
         return;
      }

      if (openFileAlreadyOpen(file, resultCallback))
         return;

      long fileSizeLimit = fileType.getFileSizeLimit();
      long largeFileSize = fileType.getLargeFileSize();
      
      if (file.getLength() > fileSizeLimit)
      {
         if (resultCallback != null)
            resultCallback.onCancelled();
         showFileTooLargeWarning(file, fileSizeLimit);
      }
      else if (file.getLength() > largeFileSize)
      {
         confirmOpenLargeFile(file, new Operation()
         {
            public void execute()
            {
               openFileFromServer(file, fileType, targetColumn, resultCallback);
            }
         }, new Operation()
         {
            public void execute()
            {
               // user (wisely) cancelled
               if (resultCallback != null)
                  resultCallback.onCancelled();
            }
         });
      }
      else
      {
         openFileFromServer(file, fileType, targetColumn, resultCallback);
      }
   }

   public void openNotebook(
      final FileSystemItem rmdFile,
      final SourceDocumentResult doc,
      final SourceColumn targetColumn,
      final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      if (!StringUtil.isNullOrEmpty(doc.getDocPath()))
      {
         // this happens if we created the R Markdown file, or if the R Markdown
         // file on disk matched the one inside the notebook
         openFileFromServer(rmdFile,
            FileTypeRegistry.RMARKDOWN, targetColumn, resultCallback);
      }
      else if (!StringUtil.isNullOrEmpty(doc.getDocId()))
      {
         // this happens when we have to open an untitled buffer for the
         // notebook (usually because the of a conflict between the Rmd on disk
         // and the one in the .nb.html file)
         server_.getSourceDocument(doc.getDocId(),
            new ServerRequestCallback<SourceDocument>()
            {
               @Override
               public void onResponseReceived(SourceDocument doc)
               {
                  // create the editor
                  EditingTarget target = targetColumn.addTab(doc, Source.OPEN_INTERACTIVE);

                  // show a warning bar
                  if (target instanceof TextEditingTarget)
                  {
                     ((TextEditingTarget) target).showWarningMessage(
                        constants_.openNotebookWarningMessage());
                  }
                  resultCallback.onSuccess(target);
               }

               @Override
               public void onError(ServerError error)
               {
                  globalDisplay_.showErrorMessage(
                     constants_.notebookOpenFailed(),
                     constants_.notebookOpenFailedMessage(error.getMessage()));
                  resultCallback.onFailure(error);
               }
            });
      }
   }

   public void beforeShow(boolean excludeMain)
   {
      for (SourceColumn column : columnList_)
      {
         if (!excludeMain ||
             !StringUtil.equals(column.getName(), MAIN_SOURCE_NAME))
            column.onBeforeShow();
      }
   }

   public void beforeShow(String name)
   {
      SourceColumn column = getByName(name);
      if (column == null)
      {
         Debug.logWarning("WARNING: Unknown column " + name);
         return;
      }
      column.onBeforeShow();
   }

   public void inEditorForId(String id, OperationWithInput<EditingTarget> onEditorLocated)
   {
      EditingTarget editor = findEditor(id);
      if (editor != null)
         onEditorLocated.execute(editor);
   }

   public void inEditorForPath(String path, OperationWithInput<EditingTarget> onEditorLocated)
   {
      EditingTarget editor = findEditorByPath(path);
      if (editor != null)
         onEditorLocated.execute(editor);
   }

   public void withTarget(String id, CommandWithArg<TextEditingTarget> command)
   {
      withTarget(id, command, null);
   }

   public void withTarget(String id,
                          CommandWithArg<TextEditingTarget> command,
                          Command onFailure)
   {
      EditingTarget target = StringUtil.isNullOrEmpty(id)
         ? activeColumn_.getActiveEditor()
         : findEditor(id);

      if (target == null)
      {
         if (onFailure != null)
            onFailure.execute();
         return;
      }

      if (!(target instanceof TextEditingTarget))
      {
         if (onFailure != null)
            onFailure.execute();
         return;
      }

      command.execute((TextEditingTarget) target);
   }

   public HashSet<AppCommand> getDynamicCommands()
   {
      return dynamicCommands_;
   }

   private void getEditorContext(String id, String path, DocDisplay docDisplay)
   {
      getEditorContext(id, path, docDisplay, server_);
   }

   public static void getEditorContext(String id, String path, DocDisplay docDisplay,
                                       SourceServerOperations server)
   {
      AceEditor editor = (AceEditor) docDisplay;
      Selection selection = editor.getNativeSelection();
      Range[] ranges = selection.getAllRanges();

      // clamp ranges to document boundaries
      for (Range range : ranges)
      {
         Position start = range.getStart();
         start.setRow(MathUtil.clamp(start.getRow(), 0, editor.getRowCount()));
         start.setColumn(MathUtil.clamp(start.getColumn(), 0, editor.getLine(start.getRow()).length()));

         Position end = range.getEnd();
         end.setRow(MathUtil.clamp(end.getRow(), 0, editor.getRowCount()));
         end.setColumn(MathUtil.clamp(end.getColumn(), 0, editor.getLine(end.getRow()).length()));
      }

      JsArray<GetEditorContextEvent.DocumentSelection> docSelections = JavaScriptObject.createArray().cast();
      for (Range range : ranges)
      {
         docSelections.push(GetEditorContextEvent.DocumentSelection.create(
            range,
            editor.getTextForRange(range)));
      }

      id = StringUtil.notNull(id);
      path = StringUtil.notNull(path);

      GetEditorContextEvent.SelectionData data =
         GetEditorContextEvent.SelectionData.create(id, path, editor.getCode(), docSelections);

      server.getEditorContextCompleted(data, new VoidServerRequestCallback());
   }

   private void initDynamicCommands()
   {
      dynamicCommands_ = new HashSet<>();
      dynamicCommands_.add(commands_.saveSourceDoc());
      dynamicCommands_.add(commands_.reopenSourceDocWithEncoding());
      dynamicCommands_.add(commands_.saveSourceDocAs());
      dynamicCommands_.add(commands_.saveSourceDocWithEncoding());
      dynamicCommands_.add(commands_.printSourceDoc());
      dynamicCommands_.add(commands_.vcsFileLog());
      dynamicCommands_.add(commands_.vcsFileDiff());
      dynamicCommands_.add(commands_.vcsFileRevert());
      dynamicCommands_.add(commands_.vcsNextChange());
      dynamicCommands_.add(commands_.vcsPreviousChange());
      dynamicCommands_.add(commands_.vcsRevertChange());
      dynamicCommands_.add(commands_.vcsShowChange());
      dynamicCommands_.add(commands_.vcsShowChangesSideBySide());
      dynamicCommands_.add(commands_.executeCode());
      dynamicCommands_.add(commands_.executeCodeWithoutFocus());
      dynamicCommands_.add(commands_.executeAllCode());
      dynamicCommands_.add(commands_.executeToCurrentLine());
      dynamicCommands_.add(commands_.executeFromCurrentLine());
      dynamicCommands_.add(commands_.executeCurrentFunction());
      dynamicCommands_.add(commands_.executeCurrentSection());
      dynamicCommands_.add(commands_.executeLastCode());
      dynamicCommands_.add(commands_.insertChunk());
      dynamicCommands_.add(commands_.insertSection());
      dynamicCommands_.add(commands_.executeSetupChunk());
      dynamicCommands_.add(commands_.executePreviousChunks());
      dynamicCommands_.add(commands_.executeSubsequentChunks());
      dynamicCommands_.add(commands_.executeCurrentChunk());
      dynamicCommands_.add(commands_.executeNextChunk());
      dynamicCommands_.add(commands_.previewJS());
      dynamicCommands_.add(commands_.previewSql());
      dynamicCommands_.add(commands_.sourceActiveDocument());
      dynamicCommands_.add(commands_.sourceActiveDocumentWithEcho());
      dynamicCommands_.add(commands_.runDocumentFromServerDotR());
      dynamicCommands_.add(commands_.knitDocument());
      dynamicCommands_.add(commands_.quartoRenderDocument());
      dynamicCommands_.add(commands_.toggleRmdVisualMode());
      dynamicCommands_.add(commands_.enableProsemirrorDevTools());
      dynamicCommands_.add(commands_.previewHTML());
      dynamicCommands_.add(commands_.compilePDF());
      dynamicCommands_.add(commands_.compileNotebook());
      dynamicCommands_.add(commands_.synctexSearch());
      dynamicCommands_.add(commands_.popoutDoc());
      dynamicCommands_.add(commands_.returnDocToMain());
      dynamicCommands_.add(commands_.findReplace());
      dynamicCommands_.add(commands_.findNext());
      dynamicCommands_.add(commands_.findPrevious());
      dynamicCommands_.add(commands_.findFromSelection());
      dynamicCommands_.add(commands_.quickAddNext());
      dynamicCommands_.add(commands_.findAll());
      dynamicCommands_.add(commands_.replaceAndFind());
      dynamicCommands_.add(commands_.extractFunction());
      dynamicCommands_.add(commands_.extractLocalVariable());
      dynamicCommands_.add(commands_.commentUncomment());
      dynamicCommands_.add(commands_.reindent());
      dynamicCommands_.add(commands_.reflowComment());
      dynamicCommands_.add(commands_.toggleCommentBold());
      dynamicCommands_.add(commands_.toggleCommentItalic());
      dynamicCommands_.add(commands_.jumpTo());
      dynamicCommands_.add(commands_.jumpToMatching());
      dynamicCommands_.add(commands_.goToHelp());
      dynamicCommands_.add(commands_.goToDefinition());
      dynamicCommands_.add(commands_.setWorkingDirToActiveDoc());
      dynamicCommands_.add(commands_.debugDumpContents());
      dynamicCommands_.add(commands_.debugImportDump());
      dynamicCommands_.add(commands_.goToLine());
      dynamicCommands_.add(commands_.checkSpelling());
      dynamicCommands_.add(commands_.wordCount());
      dynamicCommands_.add(commands_.codeCompletion());
      dynamicCommands_.add(commands_.findUsages());
      dynamicCommands_.add(commands_.debugBreakpoint());
      dynamicCommands_.add(commands_.vcsViewOnGitHub());
      dynamicCommands_.add(commands_.vcsBlameOnGitHub());
      dynamicCommands_.add(commands_.editRmdFormatOptions());
      dynamicCommands_.add(commands_.reformatCode());
      dynamicCommands_.add(commands_.reformatDocument());
      dynamicCommands_.add(commands_.showDiagnosticsActiveDocument());
      dynamicCommands_.add(commands_.renameInScope());
      dynamicCommands_.add(commands_.insertRoxygenSkeleton());
      dynamicCommands_.add(commands_.expandSelection());
      dynamicCommands_.add(commands_.shrinkSelection());
      dynamicCommands_.add(commands_.toggleDocumentOutline());
      dynamicCommands_.add(commands_.knitWithParameters());
      dynamicCommands_.add(commands_.clearKnitrCache());
      dynamicCommands_.add(commands_.goToNextSection());
      dynamicCommands_.add(commands_.goToPrevSection());
      dynamicCommands_.add(commands_.goToNextChunk());
      dynamicCommands_.add(commands_.goToPrevChunk());
      dynamicCommands_.add(commands_.profileCode());
      dynamicCommands_.add(commands_.profileCodeWithoutFocus());
      dynamicCommands_.add(commands_.saveProfileAs());
      dynamicCommands_.add(commands_.restartRClearOutput());
      dynamicCommands_.add(commands_.restartRRunAllChunks());
      dynamicCommands_.add(commands_.notebookCollapseAllOutput());
      dynamicCommands_.add(commands_.notebookExpandAllOutput());
      dynamicCommands_.add(commands_.notebookClearOutput());
      dynamicCommands_.add(commands_.notebookClearAllOutput());
      dynamicCommands_.add(commands_.notebookToggleExpansion());
      dynamicCommands_.add(commands_.sendToTerminal());
      dynamicCommands_.add(commands_.openNewTerminalAtEditorLocation());
      dynamicCommands_.add(commands_.sendFilenameToTerminal());
      dynamicCommands_.add(commands_.renameSourceDoc());
      dynamicCommands_.add(commands_.showActiveDocDirInFiles());
      dynamicCommands_.add(commands_.sourceAsWorkbenchJob());
      dynamicCommands_.add(commands_.sourceAsJob());
      dynamicCommands_.add(commands_.runSelectionAsBackgroundJob());
      dynamicCommands_.add(commands_.runSelectionAsWorkbenchJob());
      dynamicCommands_.add(commands_.toggleSoftWrapMode());
      dynamicCommands_.add(commands_.toggleDetectMissingPackages());
      dynamicCommands_.add(commands_.splitEditorRight());
      dynamicCommands_.add(commands_.splitEditorDown());
      dynamicCommands_.add(commands_.removeEditorSplit());
      dynamicCommands_.add(commands_.toggleEditorSplit());
      dynamicCommands_.add(commands_.focusOtherEditorSplit());
      for (AppCommand command : dynamicCommands_)
      {
         command.setVisible(false);
         command.setEnabled(false);
      }
   }

   public void initVimCommands()
   {
      vimCommands_.save(this);
      vimCommands_.selectTabIndex(this);
      vimCommands_.selectNextTab(this);
      vimCommands_.selectPreviousTab(this);
      vimCommands_.closeActiveTab(this);
      vimCommands_.closeAllTabs(this, () -> commands_.activateConsole().execute());
      vimCommands_.createNewDocument(this);
      vimCommands_.saveAndCloseActiveTab(this);
      vimCommands_.readFile(this, userPrefs_.defaultEncoding().getValue());
      vimCommands_.runRScript(this);
      vimCommands_.reflowText(this);
      vimCommands_.showVimHelp(
          RStudioGinjector.INSTANCE.getShortcutViewer());
      vimCommands_.showHelpAtCursor(this);
      vimCommands_.reindent(this);
      vimCommands_.expandShrinkSelection(this);
      vimCommands_.openNextFile(this);
      vimCommands_.openPreviousFile(this);
      vimCommands_.addStarRegister();
   }

   public SourceAppCommand getSourceCommand(AppCommand command, SourceColumn column)
   {
      // check if we've already create a SourceAppCommand for this command
      String key = command.getId() + column.getName();
       if (sourceAppCommands_.get(key) != null)
         return sourceAppCommands_.get(key);

      // if not found, create it
      SourceAppCommand sourceCommand =
         new SourceAppCommand(command, column.getName(), this);
      sourceAppCommands_.put(key, sourceCommand);
      return sourceCommand;
   }

   public void extractRmdFile(final FileSystemItem rnbFile,
         final ResultCallback<SourceDocumentResult, ServerError> resultCallback)
   {
      final String rnbPath = rnbFile.getPath();

      // ask the server to extract the .Rmd
      Command extractRmdCommand = new Command()
      {
         @Override
         public void execute()
         {
            server_.extractRmdFromNotebook(
                  rnbPath,
                  new ServerRequestCallback<SourceDocumentResult>()
                  {
                     @Override
                     public void onResponseReceived(SourceDocumentResult doc)
                     {
                        resultCallback.onSuccess(doc);
                     }

                     @Override
                     public void onError(ServerError error)
                     {
                        resultCallback.onFailure(error);
                     }
                  });
         }
      };

      dependencyManager_.withRMarkdown(constants_.rNotebook(), constants_.usingRNotebooksText(), extractRmdCommand);
   }

   private void openNotebook(final FileSystemItem rnbFile,
                             final SourceColumn targetColumn,
                             final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      // construct path to .Rmd
      final String rnbPath = rnbFile.getPath();
      final String rmdPath = FilePathUtils.filePathSansExtension(rnbPath) + ".Rmd";
      final FileSystemItem rmdFile = FileSystemItem.createFile(rmdPath);

      // if we already have associated .Rmd file open, then just edit it
      // TODO: should we perform conflict resolution here as well?
      if (openFileAlreadyOpen(rmdFile, resultCallback))
         return;

      // extract Rmd File from rnb file, and open that instead
      extractRmdFile(rnbFile,
            new ResultCallback<SourceDocumentResult, ServerError>()
            {
               @Override
               public void onSuccess(SourceDocumentResult doc)
               {
                  openNotebook(rmdFile, doc, targetColumn, resultCallback);
               }

               @Override
               public void onFailure(ServerError error)
               {
                  globalDisplay_.showErrorMessage(constants_.notebookOpenFailed(),
                        constants_.notebookCouldNotBeOpenedMessage(error.getMessage()));
                  resultCallback.onFailure(error);
               }
            });

   }

   private void openFileFromServer(
         final FileSystemItem file,
         final TextFileType fileType,
         final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      openFileFromServer(file, fileType, getActive(), resultCallback);
   }

   private void openFileFromServer(
         final FileSystemItem file,
         final TextFileType fileType,
         final SourceColumn targetColumn,
         final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      final Command dismissProgress = globalDisplay_.showProgress(
                                                         constants_.openingFile());

      server_.openDocument(
            file.getPath(),
            fileType.getTypeId(),
            userPrefs_.defaultEncoding().getValue(),
            new ServerRequestCallback<SourceDocument>()
            {
               @Override
               public void onError(ServerError error)
               {
                  dismissProgress.execute();
                  pMruList_.get().remove(file.getPath());
                  Debug.logError(error);
                  if (resultCallback != null)
                     resultCallback.onFailure(error);
               }

               @Override
               public void onResponseReceived(SourceDocument document)
               {
                  // apply (dynamic) doc property defaults
                  SourceColumn.applyDocPropertyDefaults(
                     server_, document, false, 
                     userPrefs_, session_.getSessionInfo()
                  );

                  // if we are opening for a source navigation then we
                  // need to force Rmds into source mode
                  if (openingForSourceNavigation_)
                  {
                     document.getProperties().setString(
                       TextEditingTarget.RMD_VISUAL_MODE,
                       DocUpdateSentinel.PROPERTY_FALSE
                     );
                  }

                  dismissProgress.execute();
                  pMruList_.get().add(document.getPath());
                  EditingTarget target = targetColumn.addTab(document, Source.OPEN_INTERACTIVE);
                  if (resultCallback != null)
                     resultCallback.onSuccess(target);
               }
            });
   }

   public boolean openFileAlreadyOpen(final FileSystemItem file,
                                       final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      for (SourceColumn column : columnList_)
      {
         // check to see if any local editors have the file open
         for (int i = 0; i < column.getEditors().size(); i++)
         {
            EditingTarget target = column.getEditors().get(i);
            String thisPath = target.getPath();
            if (thisPath != null
                && thisPath.equalsIgnoreCase(file.getPath()))
            {
               column.selectTab(target.asWidget());
               pMruList_.get().add(thisPath);
               if (resultCallback != null)
                  resultCallback.onSuccess(target);

               return true;
            }
         }
      }

      return false;
   }

   private void showFileTooLargeWarning(FileSystemItem file,
                                        long sizeLimit)
   {
      globalDisplay_.showMessage(GlobalDisplay.MSG_WARNING,
                                 constants_.selectedFileTooLarge(),
                                 constants_.showFileTooLargeWarningMsg(file.getName(),
                                         StringUtil.formatFileSize(file.getLength()),
                                                 StringUtil.formatFileSize(sizeLimit)));
   }

   private void confirmOpenLargeFile(FileSystemItem file,
                                     Operation openOperation,
                                     Operation noOperation)
   {
      globalDisplay_.showYesNoMessage(GlobalDisplay.MSG_WARNING,
                                      constants_.confirmOpen(),
                                      constants_.confirmOpenLargeFileMsg(file.getName(),
                                              StringUtil.formatFileSize(file.getLength())),
                                      false, // Don't include cancel
                                      openOperation,
                                      noOperation,
                                      false);   // 'No' is default
   }

   private void saveEditingTargetsWithPrompt(
      String title,
      ArrayList<EditingTarget> editingTargets,
      final Command onCompleted,
      final Command onCancelled)
   {
      // execute on completed right away if the list is empty
      if (editingTargets.size() ==  0)
      {
         onCompleted.execute();
      }

      // if there is just one thing dirty then go straight to the save dialog
      else if (editingTargets.size() == 1)
      {
         editingTargets.get(0).saveWithPrompt(onCompleted, onCancelled);
      }

      // otherwise use the multi save changes dialog
      else
      {
         // convert to UnsavedChangesTarget collection
         ArrayList<UnsavedChangesTarget> unsavedTargets =
            new ArrayList<>(editingTargets);

         // show dialog
         showUnsavedChangesDialog(
            title,
            unsavedTargets,
            new OperationWithInput<UnsavedChangesDialog.Result>()
            {
               @Override
               public void execute(UnsavedChangesDialog.Result result)
               {
                  saveChanges(result.getSaveTargets(), onCompleted);
               }
            },
            onCancelled);
      }
   }

   public ArrayList<UnsavedChangesTarget> getUnsavedChanges(int type, Set<String> ids)
   {
      ArrayList<UnsavedChangesTarget> targets = new ArrayList<>();
      columnList_.forEach((column) -> targets.addAll(column.getUnsavedEditors(type, ids)));
      return targets;
   }

   public void saveChanges(ArrayList<UnsavedChangesTarget> targets,
                            Command onCompleted)
   {
      // convert back to editing targets
      ArrayList<EditingTarget> saveTargets = new ArrayList<>();
      for (UnsavedChangesTarget target: targets)
      {
         EditingTarget saveTarget =
            findEditor(target.getId());
         if (saveTarget != null)
            saveTargets.add(saveTarget);
      }

      CPSEditingTargetCommand saveCommand =
         new CPSEditingTargetCommand()
         {
            @Override
            public void execute(EditingTarget saveTarget,
                                Command continuation)
            {
               saveTarget.save(continuation);
            }
         };

      // execute the save
      cpsExecuteForEachEditor(

         // targets the user chose to save
         saveTargets,

         // save each editor
         saveCommand,

         // onCompleted at the end
         onCompleted
      );
   }

   private void pasteFileContentsAtCursor(final String path, final String encoding)
   {
      if (activeColumn_ == null)
         return;

      EditingTarget activeEditor = activeColumn_.getActiveEditor();
      if (activeEditor instanceof TextEditingTarget)
      {
         // insert into the view the command came from, even if focus moves
         // to the other view of a split before the contents arrive
         final TextEditingTarget target = (TextEditingTarget) activeEditor;
         final DocDisplay display = target.activeDisplay();
         server_.getFileContents(path, encoding, new ServerRequestCallback<String>()
         {
            @Override
            public void onResponseReceived(String content)
            {
               target.insertCode(display, content, false);
            }

            @Override
            public void onError(ServerError error)
            {
               Debug.logError(error);
            }
         });
      }
   }

   private void pasteRCodeExecutionResult(final String code)
   {
      // insert into the view the command came from, wherever focus has moved
      // by the time the (possibly slow) result arrives
      if (!hasActiveEditor() ||
          !(activeColumn_.getActiveEditor() instanceof TextEditingTarget))
         return;

      final TextEditingTarget target = (TextEditingTarget) activeColumn_.getActiveEditor();
      final DocDisplay display = target.activeDisplay();
      server_.executeRCode(code, new ServerRequestCallback<String>()
      {
         @Override
         public void onResponseReceived(String output)
         {
            target.insertCode(display, output, false);
         }

         @Override
         public void onError(ServerError error)
         {
            Debug.logError(error);
         }
      });
   }

   private void reflowText()
   {
      if (hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget editor = (TextEditingTarget) activeColumn_.getActiveEditor();
         editor.reflowText();
      }
   }

   private void reindent()
   {
      if (hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget editor = (TextEditingTarget) activeColumn_.getActiveEditor();
         editor.reindent();
      }
   }

   private void saveActiveSourceDoc()
   {
      if (hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget target = (TextEditingTarget) activeColumn_.getActiveEditor();
         target.save();
      }
   }

   private void saveAndCloseActiveSourceDoc()
   {
      if (hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget target = (TextEditingTarget) activeColumn_.getActiveEditor();
         target.save(new Command()
         {
            @Override
            public void execute()
            {
               onCloseSourceDoc();
            }
         });
      }
   }

   private void revertActiveDocument()
   {
      if (!hasActiveEditor())
         return;

      if (activeColumn_.getActiveEditor().getPath() != null)
         activeColumn_.getActiveEditor().revertChanges(null);

      // Ensure that the document is in view
      activeColumn_.getActiveEditor().ensureCursorVisible();
   }

   private void showHelpAtCursor()
   {
      if (hasActiveEditor() &&
          activeColumn_.getActiveEditor() instanceof TextEditingTarget)
      {
         TextEditingTarget editor = (TextEditingTarget) activeColumn_.getActiveEditor();
         editor.showHelpAtCursor();
      }
   }

   /**
    * Execute the given command for each editor, using continuation-passing
    * style. When executed, the CPSEditingTargetCommand needs to execute its
    * own Command parameter to continue the iteration.
    * @param command The command to run on each EditingTarget
    */
   private void cpsExecuteForEachEditor(ArrayList<EditingTarget> editors,
                                       final CPSEditingTargetCommand command,
                                       final Command completedCommand)
   {
      SerializedCommandQueue queue = new SerializedCommandQueue();

      // Clone editors_, since the original may be mutated during iteration
      for (final EditingTarget editor : new ArrayList<>(editors))
      {
         queue.addCommand(new SerializedCommand()
         {
            @Override
            public void onExecute(Command continuation)
            {
               command.execute(editor, continuation);
            }
         });
      }

      if (completedCommand != null)
      {
         queue.addCommand(new SerializedCommand() {

            public void onExecute(Command continuation)
            {
               completedCommand.execute();
               continuation.execute();
            }
         });
      }
   }

   public SourceColumn getByName(String name)
   {
      for (SourceColumn column : columnList_)
      {
         if (StringUtil.equals(column.getName(), name))
            return column;
      }
      return null;
   }

   private boolean containsName(String name)
   {
     for (SourceColumn column : columnList_)
     {
        if (StringUtil.equals(column.getName(), name))
           return true;
     }
     return false;
   }

   private void cpsExecuteForEachEditor(ArrayList<EditingTarget> editors,
                                       final CPSEditingTargetCommand command)
   {
      cpsExecuteForEachEditor(editors, command, null);
   }

   private static class OpenFileEntry
   {
      public OpenFileEntry(
            FileSystemItem fileIn,
            TextFileType fileTypeIn,
            SourceColumn targetColumnIn,
            CommandWithArg<EditingTarget> executeIn
            )
      {
         file = fileIn;
         fileType = fileTypeIn;
         targetColumn = targetColumnIn;
         executeOnSuccess = executeIn;
      }

      public final FileSystemItem file;
      public final TextFileType fileType;
      public final SourceColumn targetColumn;
      public final CommandWithArg<EditingTarget> executeOnSuccess;

   }

   private String computeAccessibleName()
   {
      return constants_.sourceColumn(sourceColumnCounter_);
   }

   private State columnState_;
   private SourceColumn activeColumn_;

   private boolean openingForSourceNavigation_ = false;
   private boolean docsRestored_ = false;

   private final Queue<OpenFileEntry> openFileQueue_ = new LinkedList<>();
   private final ArrayList<SourceColumn> columnList_ = new ArrayList<>();
   private HashSet<AppCommand> dynamicCommands_ = new HashSet<>();
   private final HashMap<String, SourceAppCommand> sourceAppCommands_ = new HashMap<>();
   private SourceVimCommands vimCommands_;
   private QuartoCommands quartoCommands_;

   private Commands commands_;
   private EventBus events_;
   private Provider<FileMRUList> pMruList_;
   private SourceWindowManager windowManager_;
   private Session session_;
   private Synctex synctex_;
   private UserPrefs userPrefs_;
   private UserState userState_;
   private GlobalDisplay globalDisplay_;
   private TextEditingTargetRMarkdownHelper rmarkdown_;
   private EditingTargetSource editingTargetSource_;
   private FileTypeRegistry fileTypeRegistry_;
   private boolean copilotNotifiedAboutOpenFiles_ = false;

   private SourceServerOperations server_;
   private DependencyManager dependencyManager_;

   private final SourceNavigationHistory sourceNavigationHistory_ =
       new SourceNavigationHistory(30);

   public final static String COLUMN_PREFIX = constants_.source();
   public final static String MAIN_SOURCE_NAME = COLUMN_PREFIX;
   static int sourceColumnCounter_ = 1;
}
