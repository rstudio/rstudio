/*
 * SourceColumn.java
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
import java.util.Map.Entry;
import java.util.Set;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.HandlerRegistrations;
import org.rstudio.core.client.JsArrayUtil;
import org.rstudio.core.client.ResultCallback;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.command.AppMenuItem;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.events.BeforeShowEvent;
import org.rstudio.core.client.events.TabCloseEvent;
import org.rstudio.core.client.events.TabClosedEvent;
import org.rstudio.core.client.events.TabClosingEvent;
import org.rstudio.core.client.events.TabReorderEvent;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.js.JsUtil;
import org.rstudio.core.client.theme.DocTabSelectionEvent;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.SimpleRequestCallback;
import org.rstudio.studio.client.common.filetypes.EditableFileType;
import org.rstudio.studio.client.common.filetypes.FileIcon;
import org.rstudio.studio.client.common.filetypes.FileType;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.common.filetypes.TextFileType;
import org.rstudio.studio.client.common.vcs.VCSConstants;
import org.rstudio.studio.client.common.synctex.events.SynctexStatusChangedEvent;
import org.rstudio.studio.client.rmarkdown.model.RmdEditorMode;
import org.rstudio.studio.client.rmarkdown.model.YamlFrontMatter;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidServerRequestCallback;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.RemoteFileSystemContext;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionInfo;
import org.rstudio.studio.client.workbench.model.SessionUtils;
import org.rstudio.studio.client.workbench.model.UnsavedChangesTarget;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.ui.unsaved.UnsavedChangesDialog;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTargetSource;
import org.rstudio.studio.client.workbench.views.source.editors.codebrowser.CodeBrowserEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTarget;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.SourceOnSaveChangedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.visualmode.VisualModeUtil;
import org.rstudio.studio.client.workbench.views.source.events.DocTabActivatedEvent;
import org.rstudio.studio.client.workbench.views.source.events.DocTabClosedEvent;
import org.rstudio.studio.client.workbench.views.source.events.LastSourceDocClosedEvent;
import org.rstudio.studio.client.workbench.views.source.events.SourceDocAddedEvent;
import org.rstudio.studio.client.workbench.views.source.model.DocUpdateSentinel;
import org.rstudio.studio.client.workbench.views.source.model.SourceDocument;
import org.rstudio.studio.client.workbench.views.source.model.SourceNavigation;
import org.rstudio.studio.client.workbench.views.source.model.SourceServerOperations;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.event.logical.shared.SelectionEvent;
import com.google.gwt.event.logical.shared.SelectionHandler;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;
import com.google.inject.Provider;

public class SourceColumn implements BeforeShowEvent.Handler,
                                     SelectionHandler<Integer>,
                                     TabClosingEvent.Handler,
                                     TabCloseEvent.Handler,
                                     TabClosedEvent.Handler,
                                     TabReorderEvent.Handler
{
   interface Binder extends CommandBinder<Commands, SourceColumn>
   {
   }

   SourceColumn()
   {
      RStudioGinjector.INSTANCE.injectMembers(this);
   }

   @Inject
   public void initialize(Binder binder,
                          Commands commands,
                          EventBus events,
                          UserPrefs userPrefs,
                          EditingTargetSource editingTargetSource,
                          Provider<Session> pSession,
                          RemoteFileSystemContext fileContext,
                          SourceServerOperations sourceServerOperations)
   {
      commands_ = commands;
      binder.bind(commands_, this);

      events_ = events;
      userPrefs_ = userPrefs;
      editingTargetSource_ = editingTargetSource;
      pSession_ = pSession;
      fileContext_ = fileContext;
      server_ = sourceServerOperations;
   }

   public void loadDisplay(String name,
                           String accessibleName,
                           Source.Display display,
                           SourceColumnManager manager)
   {
      name_ = name;
      accessibleName_ = accessibleName;
      display_ = display;
      manager_ = manager;

      display_.addBeforeShowHandler(this);
      display_.addSelectionHandler(this);
      display_.addTabClosingHandler(this);
      display_.addTabCloseHandler(this);
      display_.addTabClosedHandler(this);
      display_.addTabReorderHandler(this);

      events_.addHandler(SourceOnSaveChangedEvent.TYPE, event -> manageSaveCommands(isActive()));
      events_.addHandler(SynctexStatusChangedEvent.TYPE, event -> manageSynctexCommands(isActive()));

      initialized_ = true;
   }

   public boolean isInitialized()
   {
      return initialized_;
   }

   public String getName()
   {
      return name_;
   }

   public String getAccessibleName()
   {
      return accessibleName_;
   }

   public EditingTarget getActiveEditor()
   {
      return activeEditor_;
   }

   public ArrayList<EditingTarget> getEditors()
   {
      return editors_;
   }

   public ArrayList<EditingTarget> getDirtyEditors(String excludeDocId)
   {
      EditingTarget excludeTarget =
         StringUtil.isNullOrEmpty(excludeDocId) ? null : getDoc(excludeDocId);
      ArrayList<EditingTarget> dirtyEditors = new ArrayList<>();
      for (EditingTarget target : editors_)
      {
         if (target == excludeTarget)
            continue;
         if (target.dirtyState().getValue())
            dirtyEditors.add(target);
      }
      return dirtyEditors;
   }

   public ArrayList<EditingTarget> getUnsavedEditors(int type, Set<String> ids)
   {
      ArrayList<EditingTarget> unsavedEditors = new ArrayList<>();
      for (EditingTarget target : editors_)
      {
         if (!isUnsavedTarget(target, type))
            continue;
         if (ids != null && !ids.contains(target.getId()))
            continue;
         unsavedEditors.add(target);
      }
      return unsavedEditors;
   }

   public ArrayList<Integer> getTabOrder()
   {
      return tabOrder_;
   }

   public Widget asWidget()
   {
      return display_.asWidget();
   }

   // Display wrapper methods
   public void cancelTabDrag()
   {
      display_.cancelTabDrag();
   }

   public void closeTab(Widget child, boolean interactive)
   {
      display_.closeTab(child, interactive);
   }

   public void closeTab(Widget child, boolean interactive, Command onClosed)
   {
      display_.closeTab(child, interactive, onClosed);
   }

   public int getTabCount()
   {
      return display_.getTabCount();
   }

   public void manageChevronVisibility()
   {
      display_.manageChevronVisibility();
   }

   public void moveTab(int index, int delta)
   {
      display_.moveTab(index, delta);
   }

   public void selectTab(Widget widget)
   {
      display_.selectTab(widget);
   }

   public void showOverflowPopout()
   {
      display_.showOverflowPopup();
   }

   public void showUnsavedChangesDialog(
         String title,
         ArrayList<UnsavedChangesTarget> dirtyTargets,
         OperationWithInput<UnsavedChangesDialog.Result> saveOperation,
         Command onCancelled)
   {
      display_.showUnsavedChangesDialog(title, dirtyTargets, saveOperation, onCancelled);
   }

   // select the tab containing the given document at startup; the document is
   // resolved to its logical index in editors_, which is what selectTab()
   // operates on (tab reordering only permutes tabOrder_ and the tab-bar DOM),
   // so this works regardless of any tab reordering. if the document is not
   // found (e.g. it was closed before the state was restored), fall back to
   // the currently selected tab so it still receives onInitiallyLoaded()
   public void initialSelect(String docId)
   {
      for (int i = 0; i < editors_.size(); i++)
      {
         if (StringUtil.equals(editors_.get(i).getId(), docId))
         {
            initialSelect(i);
            return;
         }
      }

      initialSelect(display_.getActiveTabIndex());
   }

   private void initialSelect(int index)
   {
      if (index < 0)
         return;
      if (display_.getTabCount() > index)
      {
         display_.selectTab(index);
      }
      if (display_.getTabCount() > 0 &&
          display_.getActiveTabIndex() >= 0 &&
          index <= (editors_.size() - 1))
      {
         editors_.get(index).onInitiallyLoaded();
      }
   }

   /**
    * @param isNewTabPending True if a new tab is about to be created. (If
    *    false and there are no tabs already, then a new source doc might
    *    be created to make sure we don't end up with a source pane showing
    *    with no tabs in it.)
    */
   public void ensureVisible(boolean isNewTabPending)
   {
      newTabPending_++;
      try
      {
         display_.ensureVisible();
      }
      finally
      {
         newTabPending_--;
      }
   }

   // when tabs have been reordered in the session, the physical layout of the
   // tabs doesn't match the logical order of editors_. it's occasionally
   // necessary to get or set the tabs by their physical order.
   public int getPhysicalTabIndex()
   {
      int idx = display_.getActiveTabIndex();
      if (idx < tabOrder_.size())
      {
         idx = tabOrder_.indexOf(idx);
      }
      return idx;
   }

   public void setPhysicalTabIndex(int idx)
   {
      if (idx < tabOrder_.size())
      {
         idx = tabOrder_.get(idx);
      }
      display_.selectTab(idx);
   }

   private void onActivate(EditingTarget target)
   {
       // return if we're already set properly
       if (activeEditor_ != null && activeEditor_ == target)
          return;

       // deactivate prior active editor
       if (activeEditor_ != null)
          activeEditor_.onDeactivate();

       // set and active editor
       activeEditor_ = target;
       if (target != null)
       {
          target.onActivate();
          if (activeEditor_ == target)
             display_.selectTab(target.asWidget());
       }
   }

   void setActiveEditor()
   {
       if (activeEditor_ == null &&
           display_.getActiveTabIndex() >= 0 &&
           editors_.size() > display_.getActiveTabIndex())
          onActivate(editors_.get(display_.getActiveTabIndex()));
   }

   EditingTarget setActiveEditor(String docId)
   {
      if (StringUtil.isNullOrEmpty(docId) &&
          activeEditor_ != null)
      {
         activeEditor_.onDeactivate();
         activeEditor_ = null;
         return null;
      }

      for (EditingTarget target : editors_)
      {
         if (target.getId().equals(docId))
         {
             onActivate(target);
            return target;
         }
      }
      return null;
   }

   public void setActiveEditor(EditingTarget target)
   {
      // This should never happen
      if (!editors_.contains(target))
      {
         Debug.logWarning("Attempting to set active editor to an unknown target.");
         return;
      }
      onActivate(target);
   }

   private void syncTabOrder()
   {
      // ensure the tab order is synced to the list of editors
      for (int i = tabOrder_.size(); i < editors_.size(); i++)
      {
         tabOrder_.add(i);
      }
      for (int i = editors_.size(); i < tabOrder_.size(); i++)
      {
         tabOrder_.remove(i);
      }
   }

   public void fireDocTabsChanged()
   {
      if (!initialized_)
         return;

      // ensure we have a tab order (we want the popup list to match the order
      // of the tabs)
      syncTabOrder();

      ArrayList<EditingTarget> editors = editors_;
      String[] ids = new String[editors.size()];
      FileIcon[] icons = new FileIcon[editors.size()];
      String[] names = new String[editors.size()];
      String[] paths = new String[editors.size()];
      for (int i = 0; i < ids.length; i++)
      {
         EditingTarget target = editors.get(getTabOrder().get(i));
         ids[i] = target.getId();
         icons[i] = target.getIcon();
         names[i] = target.getName().getValue();
         paths[i] = target.getPath();
      }

      String activeId = (activeEditor_ != null)
            ? activeEditor_.getId()
            : null;

      display_.resetDocTabs(activeId, ids, icons, names, paths);

      manageChevronVisibility();
   }

   public boolean hasDoc(String docId)
   {
      for (EditingTarget target : editors_)
      {
         if (StringUtil.equals(docId, target.getId()))
            return true;
      }
      return false;
   }

   public boolean hasDoc()
   {
      return editors_.size() > 0;
   }

   public boolean isSaveCommandActive()
   {
      for (EditingTarget target : editors_)
      {
         if (target.isSaveCommandActive())
            return true;
      }
      return false;
   }

   public EditingTarget getDoc(String docId)
   {
      for (EditingTarget target : editors_)
      {
         if (StringUtil.equals(docId, target.getId()))
            return target;
      }
      return null;
   }

   public EditingTarget getEditorWithPath(String path)
   {
      for (EditingTarget target : editors_)
      {
         if (StringUtil.equals(path, target.getPath()))
            return target;
      }
      return null;
   }

   private Widget createWidget(EditingTarget target)
   {
      return target.asWidget();
   }

   public EditingTarget addTab(SourceDocument doc, int mode)
   {
      return addTab(doc, false, mode);
   }

   public EditingTarget addTab(SourceDocument doc, boolean atEnd,
         int mode)
   {
      // by default, add at the tab immediately after the current tab
      return addTab(doc, atEnd ? null : getPhysicalTabIndex() + 1,
            mode);
   }

   public EditingTarget addTab(SourceDocument doc, Integer position, int mode)
   {
      final EditingTarget target = editingTargetSource_.getEditingTarget(
            this,
            doc,
            fileContext_,
            (EditingTarget et) ->
            {
               String prefix = et.getDefaultNamePrefix();
               return getNextDefaultName(prefix);
            });

      final Widget widget = createWidget(target);

      if (position == null)
      {
         editors_.add(target);
      }
      else
      {
         // we're inserting into an existing permuted tabset -- push aside
         // any tabs physically to the right of this tab
         editors_.add(position, target);
         for (int i = 0; i < tabOrder_.size(); i++)
         {
            int pos = tabOrder_.get(i);
            if (pos >= position)
               tabOrder_.set(i, pos + 1);
         }

         // add this tab in its "natural" position
         tabOrder_.add(position, position);
      }

      display_.addTab(widget,
                      target.getIcon(),
                      target.getId(),
                      target.getName().getValue(),
                      target.getTabTooltip(), // used as tooltip, if non-null
                      position,
                      true);
      fireDocTabsChanged();

      // these handlers capture the tab widget, so they must be detached when
      // the tab is removed from this column (see closeTabIndex) -- otherwise
      // asynchronous work on the target (e.g. the visual editor marking the
      // document dirty after its markdown conversion completes) can fire them
      // with a widget that is no longer in the panel
      HandlerRegistrations registrations = new HandlerRegistrations();
      tabRegistrations_.put(target, registrations);

      registrations.add(target.getName().addValueChangeHandler(event -> {
         display_.renameTab(widget,
                            target.getIcon(),
                            event.getValue(),
                            target.getPath());
         fireDocTabsChanged();
      }));

      display_.setDirty(widget, target.dirtyState().getValue());
      registrations.add(target.dirtyState().addValueChangeHandler(event -> {
         display_.setDirty(widget, event.getValue());
         manageCommands(false);
      }));

      registrations.add(target.addEnsureVisibleHandler(event -> display_.selectTab(widget)));

      registrations.add(target.addCloseHandler(voidCloseEvent -> closeTab(widget, false)));

      events_.fireEvent(new SourceDocAddedEvent(doc, mode, name_));

      if (target instanceof TextEditingTarget && doc.isReadOnly())
      {
         ((TextEditingTarget) target).setIntendedAsReadOnly(
            JsUtil.toList(doc.getReadOnlyAlternatives()));
      }

      // adding a tab may enable commands that are only available when
      // multiple documents are open; if this is the second document, go check
      if (editors_.size() == 2)
         manageMultiTabCommands(true);

      // if the target had an editing session active, attempt to resume it
      if (doc.getCollabParams() != null)
         target.beginCollabSession(doc.getCollabParams());

      return target;
   }

   public void closeDoc(String docId)
   {
      suspendDocumentClose_ = true;
      for (int i = 0; i < editors_.size(); i++)
      {
         if (editors_.get(i).getId().equals(docId))
         {
            display_.closeTab(i, false);
            break;
         }
      }
      suspendDocumentClose_ = false;
   }

   public void closeTabs(JsArrayString ids)
   {
      for (EditingTarget target : editors_)
      {
         if (JsArrayUtil.jsArrayStringContains(ids, target.getId()))
         {
            closeTab(target.asWidget(), false /* non interactive */);
         }
      }
   }

   public void setPendingDebugSelection()
   {
      if (!isDebugSelectionPending())
      {
         debugSelectionTimer_ = new Timer()
         {
            public void run()
            {
               debugSelectionTimer_ = null;
            }
         };
         debugSelectionTimer_.schedule(250);
      }
   }

   public boolean insertCode(String code, boolean isBlock)
   {
      if (!(activeEditor_ instanceof TextEditingTarget))
         return false;

      return ((TextEditingTarget) activeEditor_).tryInsertCode(code, isBlock);
   }

   public void incrementNewTabPending()
   {
       newTabPending_++;
   }

   public void decrementNewTabPending()
   {
      newTabPending_--;
   }

   public int getUntitledNum(String prefix)
   {
      int max = 0;
      for (EditingTarget target : editors_)
      {
         String name = target.getName().getValue();
         max = Math.max(max, manager_.getUntitledNum(name, prefix));
      }
      return max;
   }

   // Returns the current active editor if there is one. If not returns the editor that would
   // become the active editor if this column was activated without specifying an editor.
   private EditingTarget getNextActiveEditor()
   {
      if (activeEditor_ != null)
         return activeEditor_;
      if (display_.getActiveTabIndex() > -1 &&
         editors_.size() > display_.getActiveTabIndex())
         return editors_.get(display_.getActiveTabIndex());
      return null;
   }

   private String getNextDefaultName(String defaultNamePrefix)
   {
      if (StringUtil.isNullOrEmpty(defaultNamePrefix))
         defaultNamePrefix = "Untitled"; //$NON-NLS-1$

      int max = manager_.getUntitledNum(defaultNamePrefix);
      return defaultNamePrefix + (max + 1);
   }

   private boolean isDebugSelectionPending()
   {
      return debugSelectionTimer_ != null;
   }

   private boolean isUnsavedTarget(EditingTarget target, int type)
   {
      boolean fileBacked = target.getPath() != null;
      return target.dirtyState().getValue() &&
         ((type == Source.TYPE_FILE_BACKED &&  fileBacked) ||
            (type == Source.TYPE_UNTITLED    && !fileBacked));
   }

   private void clearPendingDebugSelection()
   {
      if (debugSelectionTimer_ != null)
      {
         debugSelectionTimer_.cancel();
         debugSelectionTimer_ = null;
      }
   }

   private void manageCommands(boolean forceSync)
   {
      // An inactive column writes some shared commands (e.g. hiding Publish),
      // so its own refresh goes through the manager, which manages the active
      // column last (#18955).
      SourceColumn activeColumn = manager_.getActive();
      if (activeColumn != null && activeColumn != this)
         manager_.manageCommands(forceSync);
      else
         manageCommands(forceSync, activeColumn);
   }

   // this should only be called internally or by SourceColumnManager
   void manageCommands(boolean forceSync, SourceColumn activeColumn)
   {
      if (manager_ == null)
         return;

      boolean active = this == activeColumn;
      boolean hasDocs = hasDoc();

      getSourceCommand(commands_.newSourceDoc()).setEnabled(true);

      boolean cmdEnabled = active && hasDocs;
      getSourceCommand(commands_.closeSourceDoc()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.closeAllSourceDocs()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.nextTab()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.previousTab()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.firstTab()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.lastTab()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.switchToTab()).setEnabled(active, cmdEnabled, hasDocs);
      getSourceCommand(commands_.setWorkingDirToActiveDoc()).setEnabled(active, cmdEnabled,
         hasDocs);

      HashSet<AppCommand> newCommands = getNextActiveEditor() != null ?
                                        getNextActiveEditor().getSupportedCommands() :
                                        new HashSet<>();

      if (forceSync)
      {
         for (AppCommand command : activeCommands_)
         {
            getSourceCommand(command).setVisible(false);
            getSourceCommand(command).setEnabled(false);
         }

         for (AppCommand command : newCommands)
         {
            getSourceCommand(command).setVisible(active, active, true);
            getSourceCommand(command).setEnabled(active, active, true);
         }
      }
      else
      {
         HashSet<AppCommand> commandsToEnable = new HashSet<>(newCommands);

         for (AppCommand command : commandsToEnable)
         {
            getSourceCommand(command).setVisible(active, active, true);
            getSourceCommand(command).setEnabled(active, active, true);
         }

         HashSet<AppCommand> commandsToDisable = new HashSet<>(activeCommands_);
         commandsToDisable.removeAll(newCommands);

         for (AppCommand command : commandsToDisable)
         {
            getSourceCommand(command).setVisible(false);
            getSourceCommand(command).setEnabled(false);
         }
      }

      // commands which should always be visible even when disabled
      getSourceCommand(commands_.saveSourceDoc()).setVisible(true);
      getSourceCommand(commands_.saveSourceDocAs()).setVisible(true);
      getSourceCommand(commands_.printSourceDoc()).setVisible(true);
      getSourceCommand(commands_.setWorkingDirToActiveDoc()).setVisible(true);
      getSourceCommand(commands_.debugBreakpoint()).setVisible(true);

      // manage synctex commands
      manageSynctexCommands(active);

      // manage RSConnect commands
      manageRSConnectCommands(active);

      // manage vcs commands
      manageVcsCommands(active);

      // manage save and save all
      manageSaveCommands(active);
     
      
      // manage R Markdown commands
      manageRMarkdownCommands(active);
      
      // manage run document command
      manageRunDocumentCommand(active);

      // manage multi-tab commands
      manageMultiTabCommands(active);

      activeCommands_ = newCommands;

      // give the active editor a chance to manage commands
      if (activeEditor_ != null)
         activeEditor_.manageCommands();

      assert verifyNoUnsupportedCommands(newCommands)
              : "Unsupported commands detected (please add to SourceColumnManager.getDynamicCommands())";
   }

   private void manageVcsCommands(boolean active)
   {
      // manage availability of vcs commands
      boolean vcsCommandsEnabled =
              manager_.getSession().getSessionInfo().isVcsEnabled() &&
                      getNextActiveEditor() != null &&
                      getNextActiveEditor().getPath() != null &&
                      getNextActiveEditor().getPath().startsWith(
                              manager_.getSession().getSessionInfo().getActiveProjectDir().getPath());

      boolean cmdEnabled = active && vcsCommandsEnabled;

      // The change navigation, peek, and revert commands act on the gutter
      // markers, so they follow the gutter's own gate (a saved file in a Git
      // session with the preference on; see TextEditingTargetGitDiffGutter)
      // rather than the project-directory rule above: the markers go by the
      // repository root, which the server knows and the client does not.
      boolean gutterEnabled =
            manager_.getSession().getSessionInfo().isVcsEnabled() &&
            VCSConstants.GIT_ID.equals(manager_.getSession().getSessionInfo().getVcsName()) &&
            userPrefs_.showGitDiffGutter().getValue() &&
            getNextActiveEditor() != null &&
            getNextActiveEditor().getPath() != null;
      boolean gutterCmdEnabled = active && gutterEnabled;
      getSourceCommand(commands_.vcsFileLog()).setVisible(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsFileDiff()).setVisible(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsFileRevert()).setVisible(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsNextChange()).setVisible(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsPreviousChange()).setVisible(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsRevertChange()).setVisible(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsShowChange()).setVisible(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsShowChangesSideBySide()).setVisible(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsFileLog()).setEnabled(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsFileDiff()).setEnabled(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsFileRevert()).setEnabled(active, cmdEnabled, vcsCommandsEnabled);
      getSourceCommand(commands_.vcsNextChange()).setEnabled(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsPreviousChange()).setEnabled(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsRevertChange()).setEnabled(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsShowChange()).setEnabled(active, gutterCmdEnabled, gutterEnabled);
      getSourceCommand(commands_.vcsShowChangesSideBySide()).setEnabled(active, gutterCmdEnabled, gutterEnabled);

      if (cmdEnabled)
      {
         String name = FileSystemItem.getNameFromPath(activeEditor_.getPath());
         name = AppMenuItem.escapeMnemonics(name);
         
         commands_.vcsFileDiff().setMenuLabel(constants_.diffName(name));
         commands_.vcsFileLog().setMenuLabel(constants_.logOfName(name));
         commands_.vcsFileRevert().setMenuLabel(constants_.revertName(name));
         commands_.vcsViewOnGitHub().setMenuLabel(constants_.viewNameOnGithub(name));
         commands_.vcsBlameOnGitHub().setMenuLabel(constants_.blameOnGithub(name));
      }

      boolean isGithubRepo = manager_.getSession().getSessionInfo().isGithubRepository();
      if (cmdEnabled && isGithubRepo)
      {
         commands_.vcsViewOnGitHub().setVisible(true);
         commands_.vcsViewOnGitHub().setEnabled(true);

         commands_.vcsBlameOnGitHub().setVisible(true);
         commands_.vcsBlameOnGitHub().setEnabled(true);
      }
      else
      {
         commands_.vcsViewOnGitHub().setVisible(false);
         commands_.vcsViewOnGitHub().setEnabled(false);
         
         commands_.vcsBlameOnGitHub().setVisible(false);
         commands_.vcsBlameOnGitHub().setEnabled(false);
      }
   }

   public void manageSaveCommands(boolean active)
   {
      // NOTE: The save commands themselves are global, but multiple
      // different SourceColumns may want to manage the state of those
      // commands. The general idea here is that:
      //
      //    1. Only the active source column should be able to toggle the
      //       Save command's enabled-ness itself;
      //
      //    2. Other source columns should be able to enabled / disable
      //       their save buttons regardless, since the associated Save
      //       command would become "active" immediately after click.
      //
      // In addition, as per https://github.com/rstudio/rstudio/issues/6475,
      // in some cases the client-side + desktop-side state for these commands
      // can get out-of-sync in some cases (notably, when popping out windows).
      //
      // We did not have time to explore the underlying issue in time for the
      // 1.4 release, so the safer fix here was to just set 'force = true' to
      // ensure that save command state is synchronized with desktop.
      boolean saveEnabled = getNextActiveEditor() != null &&
            getNextActiveEditor().isSaveCommandActive();
      
      getSourceCommand(commands_.saveSourceDoc()).setEnabled(
            active,
            active && saveEnabled,
            saveEnabled,
            Desktop.isDesktop());

      boolean saveAsEnabled = getNextActiveEditor() != null &&
            getNextActiveEditor().getSupportedCommands().contains(commands_.saveSourceDocAs());
      
      getSourceCommand(commands_.saveSourceDocAs()).setEnabled(
            active,
            active && saveAsEnabled,
            saveAsEnabled,
            Desktop.isDesktop());
   }

   private void manageRSConnectCommands(boolean active)
   {
      boolean rsCommandsAvailable =
              SessionUtils.showPublishUi(manager_.getSession(), manager_.getUserState()) &&
                 (getNextActiveEditor() != null) &&
                 (getNextActiveEditor().getPath() != null) &&
                 (getNextActiveEditor().getExtendedFileType() != null &&
                    (getNextActiveEditor().getExtendedFileType().startsWith(SourceDocument.XT_SHINY_PREFIX) ||
                     getNextActiveEditor().getExtendedFileType().startsWith(SourceDocument.XT_RMARKDOWN_PREFIX) ||
                     getNextActiveEditor().getExtendedFileType().equals(SourceDocument.XT_QUARTO_DOCUMENT) ||
                     getNextActiveEditor().getExtendedFileType() == SourceDocument.XT_PLUMBER_API ||
                     getNextActiveEditor().getExtendedFileType() == SourceDocument.XT_PLUMBER2_SERVER_YML));
      boolean cmdEnabled = rsCommandsAvailable && active;

      getSourceCommand(commands_.rsconnectConfigure()).setVisible(false);
      getSourceCommand(commands_.rsconnectDeploy()).setVisible(false);
      getSourceCommand(commands_.rsconnectDeploy()).setVisible(active, cmdEnabled, rsCommandsAvailable);
      if (active)
      {
         getSourceCommand(commands_.rsconnectConfigure()).setVisible(rsCommandsAvailable);
         if (activeEditor_ != null)
         {
            String deployLabel = null;
            if (activeEditor_.getExtendedFileType() != null)
            {
               if (activeEditor_.getExtendedFileType().startsWith(SourceDocument.XT_SHINY_PREFIX))
               {
                  deployLabel = constants_.publishApplication();
               } else if (activeEditor_.getExtendedFileType() == SourceDocument.XT_PLUMBER_API ||
                          activeEditor_.getExtendedFileType() == SourceDocument.XT_PLUMBER2_SERVER_YML)
               {
                  deployLabel = constants_.publishPlumberApi();
               }
            }
            if (deployLabel == null)
               deployLabel = constants_.publishDocument();

            commands_.rsconnectDeploy().setLabel(deployLabel);
         }
      }
   }

   private void manageRMarkdownCommands(boolean active)
   {
      boolean rmdCommandsAvailable =
              manager_.getSession().getSessionInfo().getRMarkdownPackageAvailable() &&
                      activeEditor_ != null &&
                      activeEditor_.getExtendedFileType() != null &&
                      activeEditor_.getExtendedFileType().startsWith(SourceDocument.XT_RMARKDOWN_PREFIX);
      getSourceCommand(commands_.editRmdFormatOptions()).setVisible(false);
      getSourceCommand(commands_.editRmdFormatOptions()).setEnabled(false);
      getSourceCommand(commands_.editRmdFormatOptions()).setVisible(active && rmdCommandsAvailable, rmdCommandsAvailable, rmdCommandsAvailable);
      getSourceCommand(commands_.editRmdFormatOptions()).setEnabled(active && rmdCommandsAvailable, rmdCommandsAvailable,rmdCommandsAvailable);
   }
   
   public EditingTarget shinyRunDocumentEditor(String serverSrcFile)
   {
      String appDir = FileSystemItem.createFile(serverSrcFile).getParentPathString();
      for (int i=0; i<editors_.size(); i++)
      {
         EditingTarget editor = editors_.get(i);
         if (editor.getPath() != null && 
             FileSystemItem.createFile(editor.getPath()).getParentPathString() == appDir)
         {
            if (editor.getExtendedFileType() == SourceDocument.XT_SHINY_DOCUMENT)
            {
               return editor;
            }
            else if (editor.getExtendedFileType() == SourceDocument.XT_QUARTO_DOCUMENT &&
                     editor.isShinyPrerenderedDoc())
            {
               return editor;
            }
         }  
      }
      return null;
   }
   
   private void manageRunDocumentCommand(boolean active)
   {
      boolean runDocFromServerR = false;
      if (active)
      {
         String activePath = activeEditor_ != null ? activeEditor_.getPath() : null;
         if (activePath != null)
         {
            boolean isServerR = activePath.endsWith("server.R") || activePath.endsWith("global.R");
            if (isServerR)
            {
               runDocFromServerR = shinyRunDocumentEditor(activePath) != null;
            }
         } 
      }
      getSourceCommand(commands_.runDocumentFromServerDotR()).setVisible(active && runDocFromServerR);
      if (activeEditor_ != null && activeEditor_.getTextFileType() != null)
      {
         getSourceCommand(commands_.compileNotebook()).setVisible(
            active && activeEditor_.getTextFileType().canCompileNotebook() && !runDocFromServerR
         );
         getSourceCommand(commands_.knitDocument()).setVisible(
               active && activeEditor_.getTextFileType().canKnitToHTML() && !runDocFromServerR
         );
      }
   }

   private void manageSynctexCommands(boolean active)
   {
      // synctex commands are enabled if we have synctex for the active editor
      boolean synctexAvailable = manager_.getSynctex().isSynctexAvailable();
      if (synctexAvailable)
      {
         if ((activeEditor_ != null) &&
            (activeEditor_.getPath() != null) &&
            activeEditor_.canCompilePdf())
         {
            synctexAvailable = manager_.getSynctex().isSynctexAvailable();
         }
         else
         {
            synctexAvailable = false;
         }
      }

      boolean cmdEnabled = active && synctexAvailable;
      getSourceCommand(commands_.synctexSearch()).setVisible(active, cmdEnabled, synctexAvailable);
      getSourceCommand(commands_.synctexSearch()).setEnabled(active, cmdEnabled, synctexAvailable);
   }

   private void manageMultiTabCommands(boolean active)
   {
      boolean hasMultipleDocs = hasDoc();
      boolean cmdEnabled = active && hasMultipleDocs;

      // special case--these editing targets always support popout, but it's
      // nonsensical to show it if it's the only tab in a satellite; hide it in
      // this case
      if (commands_.popoutDoc().isEnabled() &&
              getNextActiveEditor() != null &&
              (getNextActiveEditor() instanceof TextEditingTarget ||
                      getNextActiveEditor() instanceof CodeBrowserEditingTarget) &&
              !SourceWindowManager.isMainSourceWindow())
      {
         getSourceCommand(commands_.popoutDoc()).setVisible(active, cmdEnabled, hasMultipleDocs);
         getSourceCommand(commands_.popoutDoc()).setEnabled(active, cmdEnabled, hasMultipleDocs);
      }
      getSourceCommand(commands_.closeOtherSourceDocs()).setEnabled(active, cmdEnabled, hasMultipleDocs);
   }

   private boolean verifyNoUnsupportedCommands(HashSet<AppCommand> commands)
   {
      HashSet<AppCommand> temp = new HashSet<>(commands);
      temp.removeAll(manager_.getDynamicCommands());
      return temp.size() == 0;
   }

   private SourceAppCommand getSourceCommand(AppCommand cmd)
   {
      return manager_.getSourceCommand(cmd, this);
   }

   public void newDoc(EditableFileType fileType,
                      ResultCallback<EditingTarget, ServerError> callback)
   {
      newDoc(fileType, callback, true);
   }

   // Pass reportErrors = false for a document the user didn't ask for, whose
   // failure would otherwise raise a dialog about an action they never took.
   public void newDoc(EditableFileType fileType,
                      ResultCallback<EditingTarget, ServerError> callback,
                      boolean reportErrors)
   {
      ensureVisible(true);
      if (fileType instanceof TextFileType)
      {
         // This is a text file, so see if the user has defined a template for it.
         TextFileType textType = (TextFileType)fileType;
         server_.getSourceTemplate("",
               "default" + textType.getDefaultExtension(),
               new ServerRequestCallback<String>()
               {
                  @Override
                  public void onResponseReceived(String template)
                  {
                     // Create a new document with the supplied template.
                     newDoc(fileType, template, callback, reportErrors);
                  }

                  @Override
                  public void onError(ServerError error)
                  {
                     // Ignore errors; there's just not a template for this type.
                     newDoc(fileType, null, callback, reportErrors);
                  }
               });
      }
      else
      {
         newDoc(fileType, null, callback, reportErrors);
      }
   }

   public void newDoc(EditableFileType fileType,
                      final String contents,
                      final ResultCallback<EditingTarget, ServerError> resultCallback)
   {
      newDoc(fileType, contents, resultCallback, true);
   }

   private void newDoc(EditableFileType fileType,
                       final String contents,
                       final ResultCallback<EditingTarget, ServerError> resultCallback,
                       final boolean reportErrors)
   {
      ensureVisible(false);
      server_.newDocument(
            fileType.getTypeId(),
            contents,
            JsObject.createJsObject(),
            new SimpleRequestCallback<SourceDocument>(
                  constants_.errorCreatingNewDocument())
            {
               @Override
               public void onResponseReceived(SourceDocument newDoc)
               {
                  // apply (dynamic) doc property defaults
                  SourceColumn.applyDocPropertyDefaults(
                     server_, newDoc, true, 
                     userPrefs_, pSession_.get().getSessionInfo()
                  );

                  EditingTarget target = addTab(newDoc, Source.OPEN_INTERACTIVE);

                  // toggle save commands after the editor has been opened,
                  // in case this action has created and focused a new editor
                  if (isActive())
                  {
                     target.forceSaveCommandActive();
                     manageSaveCommands(true);
                  }

                  if (resultCallback != null)
                     resultCallback.onSuccess(target);
               }

               @Override
               public void onError(ServerError error)
               {
                  // Report here rather than leave it to the callback: most
                  // callbacks only handle success, and without a dialog the
                  // command appears to do nothing.
                  if (reportErrors)
                     super.onError(error);

                  if (resultCallback != null)
                     resultCallback.onFailure(error);
               }
            });
   }

   @Override
   public void onBeforeShow(BeforeShowEvent event)
   {
      if (manager_.getDocsRestored())
         onBeforeShow();
   }

   public void onBeforeShow()
   {
      // A column shown with no documents opens one, the main column included.
      // Only the pass after restoring documents, beforeShow(true), skips the
      // main column, so a session restored with none keeps Source hidden.
      if (getTabCount() == 0 && newTabPending_ == 0)
      {
         newTabPending_++;

         // Avoid scenarios where the Source tab comes up but no tabs are
         // in it. (But also avoid creating an extra source tab when there
         // were already new tabs about to be created!)
         newDoc(FileTypeRegistry.R, new ResultCallback<EditingTarget, ServerError>()
         {
            @Override
            public void onSuccess(EditingTarget result)
            {
               newTabPending_--;
            }

            @Override
            public void onCancelled()
            {
               super.onCancelled();
               newTabPending_--;
            }

            @Override
            public void onFailure(ServerError info)
            {
               super.onFailure(info);
               Debug.logError(info);
               newTabPending_--;
            }
         }, false);
      }
   }

   public void onSelection(SelectionEvent<Integer> event)
   {
      // An asynchronous document callback can outlive its destination column.
      if (manager_.getByName(name_) != this)
         return;

      if (activeEditor_ != null)
         activeEditor_.onDeactivate();

      activeEditor_ = null;

      if (event.getSelectedItem() >= 0)
      {
         final EditingTarget editor = editors_.get(event.getSelectedItem());
         activeEditor_ = editor;
         editor.onActivate();

         // Activation can synchronously select another tab or column. Do not
         // overwrite that selection or announce the editor it superseded.
         if (activeEditor_ != editor)
            return;
         manager_.setActive(this);
         if (activeEditor_ != editor || !manager_.isActiveEditor(editor))
            return;

         // let any listeners know this tab was activated
         events_.fireEvent(new DocTabActivatedEvent(
               editor.getPath(),
               editor.getId()));

         // don't send focus to the tab if we're expecting a debug selection
         // event
         if (initialized_ && !isDebugSelectionPending())
         {
            Scheduler.get().scheduleDeferred(() -> {
               // presume that we will give focus to the tab
               boolean focus = true;

               if (event instanceof DocTabSelectionEvent)
               {
                  // however, if this event was generated from a doc tab
                  // selection that did not have focus, don't steal focus
                  DocTabSelectionEvent tabEvent = (DocTabSelectionEvent) event;
                  focus = tabEvent.getFocus();
               }

               if (focus && activeEditor_ == editor && manager_.isActiveEditor(editor))
                  editor.focus();
            });
         }
         else if (isDebugSelectionPending())
         {
            // we're debugging, so send focus to the console instead of the
            // editor
            //commands_.activateConsole().execute();
            clearPendingDebugSelection();
         }
      }

      manageCommands(true);
   }

   @Override
   public void onTabClosing(final TabClosingEvent event)
   {
      EditingTarget target = editors_.get(event.getTabIndex());
      if (!target.onBeforeDismiss())
         event.cancel();
   }

   @Override
   public void onTabClose(TabCloseEvent event)
   {
      // can't proceed if there is no active editor or display
      if (activeEditor_ == null)
         return;

      if (event.getTabIndex() >= editors_.size())
         return; // Seems like this should never happen...?

      final String activeEditorId = activeEditor_.getId();

      if (editors_.get(event.getTabIndex()).getId() == activeEditorId)
      {
         // scan the source navigation history for an entry that can
         // be used as the next active tab (anything that doesn't have
         // the same document id as the currently active tab)
         SourceNavigation srcNav = manager_.getSourceNavigationHistory().scanBack(
                 navigation -> navigation.getDocumentId() != activeEditorId);

         // see if the source navigation we found corresponds to an active
         // tab -- if it does then set this on the event
         if (srcNav != null)
         {
            for (int i=0; i<editors_.size(); i++)
            {
               if (srcNav.getDocumentId() == editors_.get(i).getId())
               {
                  display_.selectTab(i);
                  break;
               }
            }
         }
      }
   }

   @Override
   public void onTabClosed(TabClosedEvent event)
   {
      closeTabIndex(event.getTabIndex(), !suspendDocumentClose_);
   }

   @Override
   public void onTabReorder(TabReorderEvent event)
   {
      syncTabOrder();

      // sanity check: make sure we're moving from a valid location and to a
      // valid location
      if (event.getOldPos() < 0 || event.getOldPos() >= tabOrder_.size() ||
          event.getNewPos() < 0 || event.getNewPos() >= tabOrder_.size())
      {
         return;
      }

      // remove the tab from its old position
      int idx = tabOrder_.get(event.getOldPos());
      tabOrder_.remove(Integer.valueOf(idx));  // force type box

      // add it to its new position
      tabOrder_.add(event.getNewPos(), idx);

      // sort the document IDs and send to the server
      ArrayList<String> ids = new ArrayList<>();
      for (Integer integer : tabOrder_)
      {
         ids.add(editors_.get(integer).getId());
      }
      server_.setDocOrder(ids, new VoidServerRequestCallback());

      // activate the tab
      setPhysicalTabIndex(event.getNewPos());

      syncTabOrder();
      fireDocTabsChanged();
   }

   public static void applyDocPropertyDefaults(SourceServerOperations server,
                                               SourceDocument document, 
                                               boolean newDoc, 
                                               UserPrefs userPrefs,
                                               SessionInfo sessionInfo)
   {
      // ensure this is a text file
      FileTypeRegistry registry = RStudioGinjector.INSTANCE.getFileTypeRegistry();
      FileType type = EditingTargetSource.getTypeFromDocument(registry, document);
      if (type instanceof TextFileType)
      {
         // see if we should be using visual mode by default fr markdown files
         TextFileType textFile = (TextFileType)type;
         if (textFile.isMarkdown())
         {   
            // default if there are no file or project level modes established
            String yaml = YamlFrontMatter.getFrontMatter(document.getContents());
            String mode = RmdEditorMode.getEditorMode(document.getPath(), yaml, sessionInfo);
            if ((mode == null) && newDoc && userPrefs.visualMarkdownEditingIsDefault().getValue())
               mode = RmdEditorMode.VISUAL;

            // only the source editor is available in untrusted projects
            if (mode == RmdEditorMode.VISUAL && !VisualModeUtil.isVisualEditingEnabled(sessionInfo))
               mode = RmdEditorMode.SOURCE;

            if (mode != null)
            {
               HashMap<String,String> props = new HashMap<String,String>();
               props.put(TextEditingTarget.RMD_VISUAL_MODE,
                  mode == RmdEditorMode.VISUAL 
                     ? DocUpdateSentinel.PROPERTY_TRUE
                     : DocUpdateSentinel.PROPERTY_FALSE);
               if (mode == RmdEditorMode.VISUAL)
               {
                  props.put(TextEditingTarget.RMD_VISUAL_MODE_WRAP_CONFIGURED,
                            DocUpdateSentinel.PROPERTY_TRUE);
               }
               // write to server
               DocUpdateSentinel.modifyProperties(server, document, props, null);
               
               // write in memory
               for (Entry<String, String> entry : props.entrySet())
               {
                  document.getProperties().setString(entry.getKey(), entry.getValue());
               }
            }
         }
      }
   }
   
  
   private void closeTabIndex(int idx, boolean closeDocument)
   {
      EditingTarget target = editors_.remove(idx);

      HandlerRegistrations registrations = tabRegistrations_.remove(target);
      if (registrations != null)
         registrations.removeHandler();

      tabOrder_.remove(Integer.valueOf(idx));
      for (int i = 0; i < tabOrder_.size(); i++)
      {
         if (tabOrder_.get(i) > idx)
         {
            tabOrder_.set(i, tabOrder_.get(i) - 1);
         }
      }

      target.onDismiss(closeDocument ? EditingTarget.DISMISS_TYPE_CLOSE :
         EditingTarget.DISMISS_TYPE_MOVE);

      if (activeEditor_ == target)
      {
         activeEditor_.onDeactivate();
         activeEditor_ = null;
      }

      if (closeDocument)
      {
         events_.fireEvent(new DocTabClosedEvent(target.getId()));
         server_.closeDocument(target.getId(),
                               new VoidServerRequestCallback());
      }

      manageCommands(false);
      fireDocTabsChanged();

      if (display_.getTabCount() == 0)
      {
         manager_.clearSourceNavigationHistory();
         events_.fireEvent(new LastSourceDocClosedEvent(name_));
      }
   }

   private boolean isActive()
   {
      return manager_.getActive() == this;
   }

   private Commands commands_;

   private boolean initialized_ = false;
   private boolean suspendDocumentClose_ = false;

   // If positive, a new tab is about to be created
   private int newTabPending_;

   private String name_;
   private String accessibleName_;
   private Source.Display display_;
   private EditingTarget activeEditor_;
   private final ArrayList<EditingTarget> editors_ = new ArrayList<>();
   private final ArrayList<Integer> tabOrder_ = new ArrayList<>();
   private final HashMap<EditingTarget, HandlerRegistrations> tabRegistrations_ = new HashMap<>();
   private HashSet<AppCommand> activeCommands_ = new HashSet<>();

   private RemoteFileSystemContext fileContext_;
   private SourceServerOperations server_;
   private Timer debugSelectionTimer_ = null;
   private EventBus events_;
   private UserPrefs userPrefs_;
   private EditingTargetSource editingTargetSource_;
   private Provider<Session> pSession_;

   private SourceColumnManager manager_;
   private static final ViewsSourceConstants constants_ = GWT.create(ViewsSourceConstants.class);
}
