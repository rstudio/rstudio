/*
 * TextEditingTargetWidget.java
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
package org.rstudio.studio.client.workbench.views.source.editors.text;

import java.util.ArrayList;
import java.util.List;

import org.rstudio.core.client.BrowseCap;
import org.rstudio.core.client.ClassIds;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.command.KeyCombination;
import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.events.EnsureHeightEvent;
import org.rstudio.core.client.events.EnsureVisibleEvent;
import org.rstudio.core.client.events.MouseDragHandler;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.layout.RequiresVisibilityChanged;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.core.client.widget.CheckboxLabel;
import org.rstudio.core.client.widget.DocPropMenuItem;
import org.rstudio.core.client.widget.DocShadowPropMenuItem;
import org.rstudio.core.client.widget.DockPanelSidebarDragHandler;
import org.rstudio.core.client.widget.InfoBar;
import org.rstudio.core.client.widget.LatchingToolbarButton;
import org.rstudio.core.client.widget.NullProgressIndicator;
import org.rstudio.core.client.widget.Toolbar;
import org.rstudio.core.client.widget.ToolbarButton;
import org.rstudio.core.client.widget.ToolbarMenuButton;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.core.client.widget.ToolbarPopupMenuButton;
import org.rstudio.core.client.widget.UserPrefMenuItem;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.ThemeChangedEvent;
import org.rstudio.studio.client.application.ui.RStudioThemes;
import org.rstudio.studio.client.common.FilePathUtils;
import org.rstudio.studio.client.common.ImageMenuItem;
import org.rstudio.studio.client.common.dependencies.model.Dependency;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.common.filetypes.TextFileType;
import org.rstudio.studio.client.common.NotifyingSplitLayoutPanel;
import org.rstudio.studio.client.common.icons.StandardIcons;
import org.rstudio.studio.client.plumber.model.PlumberAPIParams;
import org.rstudio.studio.client.plumber.ui.PlumberViewerTypePopupMenu;
import org.rstudio.studio.client.rmarkdown.events.RenderRmdEvent;
import org.rstudio.studio.client.rmarkdown.events.RmdOutputFormatChangedEvent;
import org.rstudio.studio.client.rsconnect.RSConnect;
import org.rstudio.studio.client.rsconnect.ui.RSConnectPublishButton;
import org.rstudio.studio.client.shiny.model.ShinyApplicationParams;
import org.rstudio.studio.client.shiny.ui.ShinyTestPopupMenu;
import org.rstudio.studio.client.shiny.ui.ShinyViewerTypePopupMenu;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionUtils;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.prefs.model.UserState;
import org.rstudio.studio.client.workbench.views.edit.ui.EditDialog;
import org.rstudio.studio.client.workbench.views.source.DocumentOutlineWidget;
import org.rstudio.studio.client.workbench.views.source.PanelWithToolbars;
import org.rstudio.studio.client.workbench.views.source.SourceAppCommand;
import org.rstudio.studio.client.workbench.views.source.SourceColumn;
import org.rstudio.studio.client.workbench.views.source.SourceColumnManager;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTargetToolbar;
import org.rstudio.studio.client.workbench.views.source.editors.text.TextEditingTarget.Display;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.EditingTargetSelectedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.findreplace.FindReplaceBar;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.TextEditingTargetNotebook;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBar;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBarWidget;
import org.rstudio.studio.client.workbench.views.source.events.DocFocusedEvent;
import org.rstudio.studio.client.workbench.views.source.model.DocUpdateSentinel;
import org.rstudio.studio.client.workbench.views.source.model.SourceDocument;

import com.google.gwt.animation.client.Animation;
import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.dom.client.Style.Visibility;
import com.google.gwt.event.logical.shared.ResizeEvent;
import com.google.gwt.event.logical.shared.ResizeHandler;
import com.google.gwt.event.logical.shared.ValueChangeEvent;
import com.google.gwt.event.shared.HandlerManager;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.CheckBox;
import com.google.gwt.user.client.ui.DockLayoutPanel;
import com.google.gwt.user.client.ui.HasValue;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.MenuBar;
import com.google.gwt.user.client.ui.MenuItem;
import com.google.gwt.user.client.ui.ResizeComposite;
import com.google.gwt.user.client.ui.Widget;

public class TextEditingTargetWidget
      extends ResizeComposite
      implements Display, RequiresVisibilityChanged
{
   private static final EditorsTextConstants constants_ = GWT.create(EditorsTextConstants.class);

   private static final String DISABLE_DEPENDENCY_DISCOVERY = "disableDependencyDiscovery";

   public TextEditingTargetWidget(final TextEditingTarget target,
                                  DocUpdateSentinel docUpdateSentinel,
                                  Commands commands,
                                  UserPrefs userPrefs,
                                  UserState userState,
                                  FileTypeRegistry fileTypeRegistry,
                                  final DocDisplay editor,
                                  TextFileType fileType,
                                  String extendedType,
                                  EventBus events,
                                  Session session,
                                  SourceColumn column,
                                  List<HandlerRegistration> releaseOnDismiss)
   {
      target_ = target;
      releaseOnDismiss_ = releaseOnDismiss;
      docUpdateSentinel_ = docUpdateSentinel;
      commands_ = commands;
      userPrefs_ = userPrefs;
      userState_ = userState;
      session_ = session;
      column_ = column;
      fileTypeRegistry_ = fileTypeRegistry;
      editor_ = editor;
      extendedType_ = extendedType;
      events_ = events;
      sourceOnSave_ = new CheckBox();
      srcOnSaveLabel_ = new CheckboxLabel(sourceOnSave_, constants_.sourceOnSave()).getLabel();
      
      statusBar_ = new StatusBarWidget();
      shinyViewerMenu_ = RStudioGinjector.INSTANCE.getShinyViewerTypePopupMenu();
      shinyTestMenu_ = RStudioGinjector.INSTANCE.getShinyTestPopupMenu();
      plumberViewerMenu_ = RStudioGinjector.INSTANCE.getPlumberViewerTypePopupMenu();
      handlerManager_ = new HandlerManager(this);

      findReplace_ = new TextEditingTargetFindReplace(
         new TextEditingTargetFindReplace.Container()
         {
            @Override
            public AceEditor getEditor()
            {
               return (AceEditor)editor_;
            }

            @Override
            public void insertFindReplace(FindReplaceBar findReplaceBar)
            {
               Widget beforeWidget = null;
               if (warningBar_ != null && warningBar_.isAttached())
                  beforeWidget = warningBar_;
               panel_.insertNorth(findReplaceBar,
                                  findReplaceBar.getHeight(),
                                  beforeWidget);

            }

            @Override
            public void removeFindReplace(FindReplaceBar findReplaceBar)
            {
               panel_.remove(findReplaceBar);
            }
         });

      editorPanel_ = new DockLayoutPanel(Unit.PX);
      docOutlineWidget_ = new DocumentOutlineWidget(target);

      editorPanel_.addEast(docOutlineWidget_, 0);
      editorPanel_.add(editor.asWidget());


      MouseDragHandler.addHandler(
         docOutlineWidget_.getLeftSeparator(),
         new DockPanelSidebarDragHandler(editorPanel_, docOutlineWidget_) {

            @Override
            public void onResized(boolean visible)
            {
               setDocOutlineLatchState(visible);
               editor_.onResize();
            }

            @Override
            public void onPreferredWidth(double width)
            {
               target_.setPreferredOutlineWidgetSize(width);
            }

            @Override
            public void onPreferredVisibility(boolean visible)
            {
               target_.setPreferredOutlineWidgetVisibility(visible);
            }
         }
      );

      // setup editing container (only activate editor if we are not in visual mode)
      editorContainer_ = new TextEditorContainer(sourceEditor_);
      if (!isVisualMode())
        editorContainer_.activateEditor();

      panel_ = new PanelWithToolbars(
            toolbar_ = createToolbar(fileType),
            initMarkdownToolbar(),
            editorContainer_,
            statusBar_);
      
      Roles.getTabpanelRole().set(panel_.getElement());
      setAccessibleName(null);
      adaptToFileType(fileType);

      // A widget's width can change after the toolbar is fitted, as when a
      // publish button's caption becomes Republish, or a Knit label returns.
      toolbar_.onWidgetsResized(() -> manageToolbarSizes());

      editor.addFocusHandler(event ->
      {
         splitEditorFocusedLast_ = false;
         diffSplitFocusedLast_ = false;
         initWidgetSize();
      });

      editor_.setTextInputAriaLabel(constants_.textEditor());

      initWidget(panel_);

      // Update wrap mode on the editor when the soft wrap property changes
      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(
            TextEditingTarget.SOFT_WRAP_LINES, (newval) ->
            {
               boolean wrap = StringUtil.equals(newval.getValue(), DocUpdateSentinel.PROPERTY_TRUE);
               commands_.toggleSoftWrapMode().setChecked(wrap);
               applyWrapMode(editor_, wrap);
               if (splitEditor_ != null)
                  applyWrapMode(splitEditor_, wrap);
            }));

      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(
         TextEditingTarget.USE_RAINBOW_PARENS, (newval) ->
         {
            boolean rainbowParens = StringUtil.equals(newval.getValue(),
               DocUpdateSentinel.PROPERTY_TRUE);
            commands_.toggleRainbowParens().setChecked(rainbowParens);
            editor_.setRainbowParentheses(rainbowParens);
            if (splitEditor_ != null)
               splitEditor_.setRainbowParentheses(rainbowParens);
         }));

      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(
         TextEditingTarget.USE_RAINBOW_FENCED_DIVS, (newval) ->
         {
            boolean rainbowFencedDivs = StringUtil.equals(newval.getValue(),
               DocUpdateSentinel.PROPERTY_TRUE);
            commands_.toggleRainbowFencedDivs().setChecked(rainbowFencedDivs);
            editor_.setRainbowFencedDivs(rainbowFencedDivs);
            if (splitEditor_ != null)
               splitEditor_.setRainbowFencedDivs(rainbowFencedDivs);
         }));

      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(
         DISABLE_DEPENDENCY_DISCOVERY, (newval) ->
         {
            boolean disabled = StringUtil.equals(newval.getValue(), "1");
            commands_.toggleDetectMissingPackages().setChecked(!disabled);
         }));

      releaseOnDismiss_.add(userPrefs_.autoSaveOnBlur().addValueChangeHandler((evt) ->
      {
         // Re-adapt to file type when this preference changes; it may bring
         // back the Source on Save command in the toolbar
         adaptToFileType(editor_.getFileType());
      }));

      releaseOnDismiss_.add(userPrefs_.autoSaveOnIdle().addValueChangeHandler((evt) ->
      {
         // Same behavior when modifying auto-save on idle
         adaptToFileType(editor_.getFileType());
      }));

      releaseOnDismiss_.add(userPrefs_.juliaConsoleEnabled().addValueChangeHandler((evt) ->
      {
         // a Julia file's Run and Source buttons come and go with the Julia
         // console (see JuliaFileType)
         if (editor_.getFileType().isJulia())
            adaptToFileType(editor_.getFileType());
      }));

      Scheduler.get().scheduleDeferred(this::finishInit);

   }

   private void finishInit()
   {
      releaseOnDismiss_.add(userPrefs_.marginColumnEditorWidth().bind(new CommandWithArg<Boolean>()
      {
         private HandlerRegistration renderHandler_;

         @Override
         public void execute(Boolean enabled)
         {
            resetEditorWidth();
            if (renderHandler_ != null)
            {
               renderHandler_.removeHandler();
               renderHandler_ = null;
            }

            if (enabled)
            {
               renderHandler_ = editor_.addRenderFinishedHandler((event) ->
               {
                  syncEditorWidth();
               });
            }
         }
      }));

      releaseOnDismiss_.add(userPrefs_.marginColumn().bind((arg) ->
      {
         Scheduler.get().scheduleDeferred(() -> syncEditorWidth());
      }));

   }

   public void initWidgetSize()
   {
      if (target_.getPreferredOutlineWidgetVisibility())
      {
         double editorSize = editorPanel_.getOffsetWidth();
         double widgetSize = target_.getPreferredOutlineWidgetSize();
         double size = Math.min(editorSize, widgetSize);
         editorPanel_.setWidgetSize(docOutlineWidget_, size);
         setDocOutlineLatchState(true);
      }
      else
      {
         editorPanel_.setWidgetSize(docOutlineWidget_, 0);
         setDocOutlineLatchState(false);
      }
   }

   @Override
   public void flushEditorLayout()
   {
      if (!isAttached())
         return;

      // The width initWidgetSize() gives the outline only reaches the editor
      // in the layout pass at the end of the event loop. So does the width
      // syncEditorWidth() clamps the editor to, which Ace isn't told about
      // until it is next resized.
      editorPanel_.forceLayout();
   }

   @Override
   public void setEditorSplit(String type)
   {
      manageEditorSplit(type);

      // the requested state, as getEditorSplit reports it while a split
      // waits on layout
      diffSplitButton_.setLatched(StringUtil.equals(getEditorSplit(), TextEditingTarget.EDITOR_SPLIT_DIFF));
   }

   @Override
   public String getEditorSplit()
   {
      return desiredSplitState_ != null ? desiredSplitState_ : splitState_;
   }

   // Returns the editor view that last held focus. Use this only where
   // behavior should follow the user's cursor or selection (executing code,
   // rstudioapi selection queries, status bar position); everything bound to
   // the document itself (persistence, markers, line widgets, navigation)
   // stays on editor_, the primary view. See TextEditingTarget.Display.
   @Override
   public DocDisplay getActiveDisplay()
   {
      if (splitEditor_ != null && splitEditorFocusedLast_)
         return splitEditor_;

      return editor_;
   }

   @Override
   public DocDisplay getSplitDisplay()
   {
      return splitEditor_;
   }

   @Override
   public boolean focusOtherEditorSplit()
   {
      // the side-by-side diff has a read-only base editor to move between,
      // once the gutter has put one in the pane (false until then, as for
      // the split that has not materialized below)
      if (diffSplitWidget_ != null)
      {
         // by the pane that held focus last: chosen from a menu with the
         // mouse, the command runs with focus in the menu
         if (diffSplitFocusedLast_)
         {
            editor_.focus();
            return true;
         }

         return diffSplitWidget_.focus();
      }

      // a requested split may not have materialized yet (see
      // desiredSplitState_); report failure so callers can fall through to
      // their default behavior instead of swallowing the gesture
      if (splitEditor_ == null)
         return false;

      if (splitEditorFocusedLast_)
         editor_.focus();
      else
         splitEditor_.focus();

      return true;
   }

   @Override
   public boolean isEditorViewFocused()
   {
      return editor_.isFocused() ||
             (splitEditor_ != null && splitEditor_.isFocused()) ||
             isDiffSplitFocused();
   }

   @Override
   public boolean isDiffSplitFocused()
   {
      return diffSplitWidget_ != null && diffSplitWidget_.isFocused();
   }

   @Override
   public boolean diffSplitHeldFocusLast()
   {
      return diffSplitFocusedLast_ && diffSplitWidget_ != null;
   }

   @Override
   public boolean ensureDiffSplitCursorVisible()
   {
      return diffSplitWidget_ != null && diffSplitWidget_.ensureCursorVisible();
   }

   // Focus goes to the view the user was last in -- the base pane of a
   // side-by-side diff, or a split view -- as when a command run from the
   // palette returns focus to the document, so that the command finds the
   // cursor where it was.
   private void focusLastView()
   {
      if (diffSplitFocusedLast_ && diffSplitWidget_ != null && diffSplitWidget_.focus())
         return;

      if (splitEditorFocusedLast_ && splitEditor_ != null)
         splitEditor_.focus();
      else
         editor_.focus();
   }

   private void manageEditorSplit(String type)
   {
      if (StringUtil.equals(type, splitState_))
      {
         desiredSplitState_ = null;
         return;
      }

      // if we haven't been laid out yet, defer; retried from onResize()
      if (!isAttached() || editorPanel_.getOffsetWidth() <= 0)
      {
         desiredSplitState_ = type;
         return;
      }

      desiredSplitState_ = null;

      // captured before teardown: detaching the views below blurs them
      boolean editorHadFocus = isEditorViewFocused();

      Widget editorWidget = editor_.asWidget();
      double width = editorWidget.getOffsetWidth();
      double height = editorWidget.getOffsetHeight();

      // tear down any active split; the editor is restored as the center
      // widget only when returning to a single view -- when switching
      // orientation it goes straight into the new split panel, avoiding a
      // redundant detach/attach cycle
      if (splitPanel_ != null)
      {
         width = splitPanel_.getOffsetWidth();
         height = splitPanel_.getOffsetHeight();

         if (liveDiffPanel_ != null)
         {
            splitPanel_.remove(liveDiffPanel_);
            liveDiffPanel_.remove(editorWidget);
            liveDiffPanel_ = null;
            liveDiffHeader_ = null;
         }
         else
         {
            splitPanel_.remove(editorWidget);
         }
         if (splitEditor_ != null)
            splitPanel_.remove(splitEditor_.asWidget());
         if (diffSplitWidget_ != null)
            splitPanel_.remove(diffSplitWidget_);
         editorPanel_.remove(splitPanel_);
         splitPanel_ = null;

         if (StringUtil.equals(type, TextEditingTarget.EDITOR_SPLIT_NONE))
            editorPanel_.add(editorWidget);
      }

      // the two kinds of secondary pane are exclusive
      boolean diff = StringUtil.equals(type, TextEditingTarget.EDITOR_SPLIT_DIFF);
      if (!diff)
         destroyDiffSplit();

      if (StringUtil.equals(type, TextEditingTarget.EDITOR_SPLIT_NONE))
      {
         destroySplitEditor();

         // restore focus to the surviving view, but only when one of the
         // editor views held it -- removing the split from e.g. the Console
         // shouldn't steal focus
         if (editorHadFocus)
            editor_.focus();
      }
      else if (diff)
      {
         destroySplitEditor();
         ensureDiffSplit();

         editorPanel_.remove(editorWidget);

         // the base version reads on the left, the live document on the
         // right, each below a header naming its side of the comparison (the
         // base pane carries its own)
         liveDiffPanel_ = new DockLayoutPanel(Unit.PX);
         liveDiffHeader_ = GitDiffSplitWidget.createLiveHeader();
         liveDiffHeaderHeight_ = diffSplitWidget_.getHeaderHeight();
         liveDiffPanel_.addNorth(liveDiffHeader_, liveDiffHeaderHeight_);
         liveDiffPanel_.add(editorWidget);

         splitPanel_ = new NotifyingSplitLayoutPanel(SPLITTER_SIZE, events_);
         splitPanel_.addWest(diffSplitWidget_, width / 2.0);
         splitPanel_.add(liveDiffPanel_);

         editorPanel_.add(splitPanel_);
      }
      else
      {
         ensureSplitEditor();

         editorPanel_.remove(editorWidget);

         splitPanel_ = new NotifyingSplitLayoutPanel(SPLITTER_SIZE, events_);
         if (StringUtil.equals(type, TextEditingTarget.EDITOR_SPLIT_DOWN))
            splitPanel_.addNorth(editorWidget, height / 2.0);
         else
            splitPanel_.addWest(editorWidget, width / 2.0);
         splitPanel_.add(splitEditor_.asWidget());

         editorPanel_.add(splitPanel_);
      }

      splitState_ = type;

      editor_.onResize();
      if (splitEditor_ != null)
         splitEditor_.onResize();
      if (diffSplitWidget_ != null)
         diffSplitWidget_.onResize();
      syncDiffHeaderHeight();
   }

   // Gives the live side's header the height the base pane measures for its
   // own (the editor's font sets it; see GitDiffSplitWidget.getHeaderHeight).
   private void syncDiffHeaderHeight()
   {
      if (liveDiffPanel_ == null || diffSplitWidget_ == null)
         return;

      int height = diffSplitWidget_.getHeaderHeight();
      if (height == liveDiffHeaderHeight_)
         return;

      liveDiffHeaderHeight_ = height;
      liveDiffPanel_.setWidgetSize(liveDiffHeader_, height);
      liveDiffPanel_.forceLayout();
   }

   // The side-by-side diff pane; the editor inside it belongs to the editing
   // target's Git diff gutter, which fills it in once the pane exists.
   private void ensureDiffSplit()
   {
      if (diffSplitWidget_ != null)
         return;

      diffSplitWidget_ = new GitDiffSplitWidget();

      // route commands to this editing target when the base pane is focused,
      // as for a split view
      diffSplitWidget_.setFocusHandler(() ->
      {
         diffSplitFocusedLast_ = true;
         // the editor shortcuts dispatched to the last focused Ace editor
         // (Ctrl+K, the assignment and pipe operators) would otherwise edit
         // the document while the base pane has focus, as in visual mode
         AceEditor.clearLastFocusedEditor();
         events_.fireEvent(new EditingTargetSelectedEvent(target_));
         events_.fireEvent(new DocFocusedEvent(target_.getPath(), target_.getId()));
      });

      target_.diffSplitCreated(diffSplitWidget_);
   }

   private void destroyDiffSplit()
   {
      if (diffSplitWidget_ == null)
         return;

      target_.diffSplitRemoved();
      diffSplitWidget_ = null;
      diffSplitFocusedLast_ = false;
   }

   private void applyWrapMode(DocDisplay display, boolean wrap)
   {
      display.setUseWrapMode(wrap);
      if (wrap && userPrefs_.marginColumnSoftWrap().getValue())
      {
         int marginColumn = userPrefs_.marginColumn().getValue();
         display.setWrapLimitRange(marginColumn, marginColumn);
      }
      else
      {
         display.setWrapLimitRange(null, null);
      }
   }

   private void ensureSplitEditor()
   {
      if (splitEditor_ != null)
         return;

      splitEditor_ = new AceEditor((AceEditor) editor_);
      splitEditor_.setTextInputAriaLabel(constants_.textEditor());

      // mirror per-document display state the primary editor picked up from
      // document properties
      splitEditor_.setRainbowParentheses(editor_.getRainbowParentheses());
      splitEditor_.setRainbowFencedDivs(editor_.getRainbowFencedDivs());
      splitEditor_.setShowChunkOutputInline(editor_.showChunkOutputInline());

      // forward completion contexts from the editing target so completion
      // behaves the same in either view; contexts must be in place before
      // setFileType() constructs the completion manager
      splitEditor_.setRCompletionContext(target_.getRCompletionContext());
      splitEditor_.setCppCompletionContext(target_.getCppCompletionContext());
      splitEditor_.setRnwCompletionContext(target_.getRnwCompletionContext());
      splitEditor_.setFileType(editor_.getFileType(), false);

      // apply current editor preferences, and track subsequent changes
      TextEditingTargetPrefsHelper.registerPrefs(
            splitEditorRegistrations_,
            userPrefs_,
            docUpdateSentinel_.getDoc().getProjectConfig(),
            splitEditor_,
            docUpdateSentinel_.getDoc());

      // apply the document's soft wrap state last: both setFileType() and
      // the pref sync above reset the wrap limit range from preferences,
      // which would clobber the margin-column wrap applied here
      applyWrapMode(splitEditor_, editor_.getUseWrapMode());

      // route commands to this editing target when the split view is focused,
      // and check for changes on disk as focusing the primary view does
      splitEditorRegistrations_.add(splitEditor_.addFocusHandler(event ->
      {
         splitEditorFocusedLast_ = true;
         diffSplitFocusedLast_ = false;
         events_.fireEvent(new EditingTargetSelectedEvent(target_));
         events_.fireEvent(new DocFocusedEvent(target_.getPath(), target_.getId()));
         target_.splitEditorFocused();
      }));

      // the editor's own key bindings (Esc to interrupt R, Ctrl+Up/Down
      // between functions, continuing comments on Enter), as for the
      // primary view
      AceEditor splitEditor = splitEditor_;
      splitEditorRegistrations_.add(splitEditor.addKeyDownHandler(event ->
            target_.onEditorKeyDown(splitEditor, event)));

      // keep the status bar in sync with the split view's cursor
      splitEditorRegistrations_.add(splitEditor_.addCursorChangedHandler(event ->
            target_.splitEditorCursorChanged(event.getPosition())));

      // keep Chat's selection context in sync with the split view
      splitEditorRegistrations_.add(splitEditor_.addSelectionChangedHandler(event ->
            target_.splitEditorSelectionChanged()));

      // autosave on blur, as for the primary view
      splitEditorRegistrations_.add(splitEditor_.addEditorBlurHandler(event ->
            target_.splitEditorBlurred()));

      // record jumps made in the split view (e.g. Go to Line) in source
      // navigation history, as for the primary view
      TextEditingTarget.addRecordNavigationPositionHandler(
            splitEditorRegistrations_, splitEditor_, events_, target_);

      target_.splitEditorCreated(splitEditor_);
   }

   // Keep the split view's inline-chunk-output flag matching the primary
   // editor's, which the notebook maintains (see
   // TextEditingTarget.setShowChunkOutputInline).
   @Override
   public void syncSplitShowChunkOutputInline()
   {
      if (splitEditor_ != null)
         splitEditor_.setShowChunkOutputInline(editor_.showChunkOutputInline());
   }

   // Tear down any split editor view when the editing target is dismissed.
   // The pref bindings in splitEditorRegistrations_ hang off the UserPrefs
   // singleton, so they (and the editors they capture) would otherwise
   // outlive the closed tab.
   @Override
   public void destroyEditorSplit()
   {
      destroySplitEditor();
      destroyDiffSplit();
   }

   private void destroySplitEditor()
   {
      if (splitEditor_ == null)
         return;

      for (HandlerRegistration registration : splitEditorRegistrations_)
         registration.removeHandler();
      splitEditorRegistrations_.clear();

      splitEditor_.detachFromDocument();
      splitEditor_.getWidget().getEditor().destroy();
      splitEditor_ = null;
      splitEditorFocusedLast_ = false;

      target_.splitEditorRemoved();
   }

   public void toggleSoftWrapMode()
   {
      docUpdateSentinel_.setBoolProperty(
            TextEditingTarget.SOFT_WRAP_LINES, !editor_.getUseWrapMode());
   }

   public void toggleRainbowParens()
   {
      docUpdateSentinel_.setBoolProperty(
         TextEditingTarget.USE_RAINBOW_PARENS, !editor_.getRainbowParentheses());
   }

   public void toggleRainbowFencedDivs()
   {
      docUpdateSentinel_.setBoolProperty(
         TextEditingTarget.USE_RAINBOW_FENCED_DIVS, !editor_.getRainbowFencedDivs());
   }

   public void toggleDetectMissingPackages()
   {
      boolean isCurrentlyDisabled =
            docUpdateSentinel_.hasProperty(DISABLE_DEPENDENCY_DISCOVERY) &&
            StringUtil.equals(
                  docUpdateSentinel_.getProperty(DISABLE_DEPENDENCY_DISCOVERY), "1");

      if (isCurrentlyDisabled)
      {
         // Don't re-run discovery until the property write has been applied
         // to the local property bag (which only happens once the RPC
         // completes); the discovery response handler consults the local
         // property and suppresses the banner if it still reads "1".
         docUpdateSentinel_.setProperty(
               DISABLE_DEPENDENCY_DISCOVERY, "0",
               new NullProgressIndicator()
               {
                  @Override
                  public void onCompleted()
                  {
                     target_.getPackageDependencyHelper().discoverPackageDependencies();
                  }
               });
      }
      else
      {
         docUpdateSentinel_.setProperty(DISABLE_DEPENDENCY_DISCOVERY, "1");
         hideWarningBar();
      }
   }

   public void toggleDocumentOutline()
   {
      if (isVisualMode())
         toggleVisualModeOutlineButton_.click();
      else
         toggleDocOutlineButton_.click();
   }


   @Override
   public void toggleRmdVisualMode()
   {
      boolean visible = !isVisualMode();
      target_.recordCurrentNavigationPosition();
      docUpdateSentinel_.setBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, visible);
      markdownToolbar_.setVisualMode(visible);
      if (visible)
         onUserSwitchingToVisualMode();
   }

   private StatusBarWidget statusBar_;

   private void createTestToolbarButtons(Toolbar toolbar)
   {
      SourceColumnManager mgr = RStudioGinjector.INSTANCE.getSourceColumnManager();
      compareTestButton_ = new ToolbarButton(
            constants_.compareResults(),
            ToolbarButton.NoTitle,
            commands_.shinyCompareTest().getImageResource(),
            event -> {
               mgr.setActive(column_);
               commands_.shinyCompareTest().execute();
            });
      compareTestButton_.setTitle(commands_.shinyCompareTest().getDesc());

      toolbar.addRightWidget(compareTestButton_);
      compareTestButton_.setVisible(false);

      testThatButton_ = new ToolbarButton(
            constants_.runTests(),
            ToolbarButton.NoTitle,
            commands_.testTestthatFile().getImageResource(),
            event -> {
               mgr.setActive(column_);
               commands_.testTestthatFile().execute();
            });
      testThatButton_.setTitle(commands_.testTestthatFile().getDesc());

      toolbar.addRightWidget(testThatButton_);
      testThatButton_.setVisible(false);

      testShinyButton_ = new ToolbarButton(
            constants_.runTests(),
            ToolbarButton.NoTitle,
            commands_.testShinytestFile().getImageResource(),
            event -> {
               mgr.setActive(column_);
               commands_.testShinytestFile().execute();  
            });
      testShinyButton_.setTitle(commands_.testShinytestFile().getDesc());

      toolbar.addRightWidget(testShinyButton_);
      testShinyButton_.setVisible(false);
   }

   private Toolbar createToolbar(TextFileType fileType)
   {
      Toolbar toolbar = new EditingTargetToolbar(commands_, true, column_, target_.getId());

      // Buttons are unique to a source column so require SourceAppCommands
      SourceColumnManager mgr = RStudioGinjector.INSTANCE.getSourceColumnManager();

      toolbar.addLeftWidget(
         mgr.getSourceCommand(commands_.saveSourceDoc(), column_).createToolbarButton());
      sourceOnSave_.getElement().getStyle().setMarginRight(0, Unit.PX);
      toolbar.addLeftWidget(sourceOnSave_);
      srcOnSaveLabel_.getElement().getStyle().setMarginRight(9, Unit.PX);
      toolbar.addLeftWidget(srcOnSaveLabel_);

      toolbar.addLeftSeparator();
      toolbar.addLeftWidget(
         mgr.getSourceCommand(commands_.checkSpelling(), column_).createToolbarButton());

      toolbar.addLeftWidget(findReplaceButton_ = findReplace_.createFindReplaceButton());
      toolbar.addLeftWidget(createCodeTransformMenuButton());

      notebookSeparatorWidget_ = toolbar.addLeftSeparator();
      toolbar.addLeftWidget(notebookToolbarButton_ =
         mgr.getSourceCommand(commands_.compileNotebook(), column_).createToolbarButton());

      int mod = BrowseCap.hasMetaKey() ? KeyboardShortcut.META :
         KeyboardShortcut.CTRL;
      String cmdText =
        new KeyCombination("K", 'K', mod + KeyboardShortcut.SHIFT).toString(true);
      cmdText = DomUtils.htmlToText(cmdText);
      notebookToolbarButton_.setTitle(constants_.compileReport(cmdText));

      texSeparatorWidget_ = toolbar.addLeftSeparator();
      toolbar.addLeftWidget(texToolbarButton_ = createLatexFormatButton());

      toolbar.addLeftSeparator();
      toolbar.addLeftWidget(previewHTMLButton_ =
         mgr.getSourceCommand(commands_.previewHTML(), column_).createUnsyncedToolbarButton());
      toolbar.addLeftWidget(quartoRenderButton_ =
         mgr.getSourceCommand(commands_.quartoRenderDocument(), column_).createUnsyncedToolbarButton());
      knitDocumentButton_ =
         mgr.getSourceCommand(commands_.knitDocument(), column_).createUnsyncedToolbarButton();
      toolbar.addLeftWidget(knitDocumentButton_);
      
      toolbar.addLeftWidget(
         mgr.getSourceCommand(commands_.runDocumentFromServerDotR(), column_).createToolbarButton());

      ToolbarPopupMenu shinyTestMenu = shinyTestMenu_;
      if (fileType.canKnitToHTML())
      {
         shinyLaunchButton_ = new ToolbarMenuButton(
               ToolbarButton.NoText,
               constants_.shinyTestOptions(),
               shinyTestMenu, true);
         toolbar.addLeftWidget(shinyLaunchButton_);
      }

      toolbar.addLeftWidget(compilePdfButton_ =
         mgr.getSourceCommand(commands_.compilePDF(), column_).createToolbarButton());
      rmdFormatButton_ = new ToolbarPopupMenuButton(constants_.knitOptions(), true);
      rmdFormatButton_.getMenu().setAutoOpen(true);
      toolbar.addLeftWidget(rmdFormatButton_);

      runDocumentMenuButton_ = new ToolbarPopupMenuButton(constants_.runDocumentOptions(), true);
      addClearKnitrCacheMenu(runDocumentMenuButton_);
      runDocumentMenuButton_.addSeparator();
      runDocumentMenuButton_.addMenuItem(mgr.getSourceCommand(commands_.clearPrerenderedOutput(),
         column_).createMenuItem(), "");
      toolbar.addLeftWidget(runDocumentMenuButton_);
      runDocumentMenuButton_.addSeparator();
      runDocumentMenuButton_.addMenuItem(
         mgr.getSourceCommand(commands_.shinyRecordTest(), column_).createMenuItem(), "");
      runDocumentMenuButton_.addMenuItem(
         mgr.getSourceCommand(commands_.shinyRunAllTests(), column_).createMenuItem(), "");
      runDocumentMenuButton_.setVisible(false);

      ToolbarPopupMenu rmdOptionsMenu = new ToolbarPopupMenu();
      rmdOptionsMenu.addItem(
         mgr.getSourceCommand(commands_.editRmdFormatOptions(), column_).createMenuItem());

      rmdOptionsButton_ = new ToolbarMenuButton(
            ToolbarButton.NoText,
            commands_.editRmdFormatOptions().getTooltip(),
            new ImageResource2x(StandardIcons.INSTANCE.options2x()),
            rmdOptionsMenu,
            false);

      toolbar.addLeftWidget(rmdOptionsButton_);

      toolbar.addLeftSeparator();
      toolbar.addLeftWidget(
         mgr.getSourceCommand(commands_.synctexSearch(), column_).createToolbarButton());

      // create menu of chunk skeletons based on common engine types
      ToolbarPopupMenu insertChunksMenu = new ToolbarPopupMenu();
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkR(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkPython(), column_).createMenuItem());
      insertChunksMenu.addSeparator();
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkGraphViz(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkMermaid(), column_).createMenuItem());
      insertChunksMenu.addSeparator();
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkBash(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkJulia(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkRCPP(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkSQL(), column_).createMenuItem());
      insertChunksMenu.addItem(mgr.getSourceCommand(commands_.insertChunkStan(), column_).createMenuItem());

      insertChunkMenu_ = new ToolbarMenuButton(
                       "",
                       commands_.insertChunk().getTooltip(),
                       commands_.insertChunk().getImageResource(),
                       insertChunksMenu,
                       true);
      
      toolbar.addRightWidget(insertChunkMenu_);

      // create button that just runs default chunk insertion
      insertChunkButton_ = mgr.getSourceCommand(commands_.insertChunk(), column_).createUnsyncedToolbarButton();
      toolbar.addRightWidget(insertChunkButton_);

      toolbar.addRightWidget(runButton_ = 
         mgr.getSourceCommand(commands_.executeCode(), column_).createUnsyncedToolbarButton());
      toolbar.addRightSeparator();
      toolbar.addRightWidget(runLastButton_ = 
         mgr.getSourceCommand(commands_.executeLastCode(), column_).createUnsyncedToolbarButton());
      toolbar.addRightWidget(goToPrevButton_ = 
         mgr.getSourceCommand(commands_.goToPrevSection(), column_).createUnsyncedToolbarButton());
      toolbar.addRightWidget(goToNextButton_ = 
         mgr.getSourceCommand(commands_.goToNextSection(), column_).createUnsyncedToolbarButton());
      toolbar.addRightSeparator();
      final String SOURCE_BUTTON_TITLE = constants_.sourceButtonTitle();
      sourceButton_ = new ToolbarButton(
            constants_.source(),
            SOURCE_BUTTON_TITLE,
            commands_.sourceActiveDocument().getImageResource(),
            event -> {
               mgr.setActive(column_);
               if (userPrefs_.sourceWithEcho().getValue())
                  commands_.sourceActiveDocumentWithEcho().execute();
               else
                  commands_.sourceActiveDocument().execute();
            });
      toolbar.addRightWidget(sourceButton_);

      previewJsButton_ = 
         mgr.getSourceCommand(commands_.previewJS(), column_).createUnsyncedToolbarButton();
      toolbar.addRightWidget(previewJsButton_);

      previewSqlButton_ = 
         mgr.getSourceCommand(commands_.previewSql(), column_).createUnsyncedToolbarButton();
      toolbar.addRightWidget(previewSqlButton_);

      createTestToolbarButtons(toolbar);

      releaseOnDismiss_.add(userPrefs_.sourceWithEcho().addValueChangeHandler(
            event -> {
               if (event.getValue())
                  sourceButton_.setTitle(constants_.sourceButtonTitleWithEcho(SOURCE_BUTTON_TITLE));
               else
                  sourceButton_.setTitle(SOURCE_BUTTON_TITLE);
            }));

      ToolbarPopupMenu sourceMenu = new ToolbarPopupMenu();
      sourceMenu.addItem(
         mgr.getSourceCommand(commands_.sourceActiveDocument(), column_).createMenuItem());
      sourceMenu.addItem(
         mgr.getSourceCommand(commands_.sourceActiveDocumentWithEcho(), column_).createMenuItem());
      sourceMenu.addSeparator();
      sourceMenu.addItem(
         mgr.getSourceCommand(commands_.sourceAsWorkbenchJob(), column_).createMenuItem());
      sourceMenu.addItem(
         mgr.getSourceCommand(commands_.sourceAsJob(), column_).createMenuItem());

      sourceMenuButton_ = new ToolbarMenuButton(ToolbarButton.NoText, constants_.sourceOptions(), sourceMenu, true);
      toolbar.addRightWidget(sourceMenuButton_);

      //toolbar.addRightSeparator();

      ToolbarPopupMenu chunksMenu = new ToolbarPopupMenu();
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeCode(), column_).createMenuItem());
      chunksMenu.addSeparator();
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeCurrentChunk(), column_).createMenuItem());
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeNextChunk(), column_).createMenuItem());
      chunksMenu.addSeparator();
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeSetupChunk(), column_).createMenuItem());
      chunksMenu.addItem(runSetupChunkOptionMenu_= new UserPrefMenuItem<>(
            userPrefs_.autoRunSetupChunk(), true, constants_.runSetupChunkAuto(),
            userPrefs_));
      chunksMenu.addSeparator();
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executePreviousChunks(), column_).createMenuItem());
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeSubsequentChunks(), column_).createMenuItem());
      if (userPrefs_.rmdChunkOutputInline().getValue())
      {
         chunksMenu.addSeparator();
         chunksMenu.addItem(
               
         mgr.getSourceCommand(commands_.restartRRunAllChunks(), column_).createMenuItem());
         chunksMenu.addItem(
               
         mgr.getSourceCommand(commands_.restartRClearOutput(), column_).createMenuItem());
      }
      chunksMenu.addSeparator();
      chunksMenu.addItem(
         mgr.getSourceCommand(commands_.executeAllCode(), column_).createMenuItem());
      chunksButton_ = new ToolbarMenuButton(
                       constants_.run(),
                       ToolbarButton.NoTitle,
                       commands_.executeCode().getImageResource(),
                       chunksMenu,
                       true);
      toolbar.addRightWidget(chunksButton_);

      ToolbarPopupMenu shinyLaunchMenu = shinyViewerMenu_;
      if (!fileType.canKnitToHTML()) {
         shinyLaunchButton_ = new ToolbarMenuButton(
               ToolbarButton.NoText,
               constants_.runAppOptions(),
               shinyLaunchMenu,
               true);
         toolbar.addRightWidget(shinyLaunchButton_);
      }
      shinyLaunchButton_.setVisible(false);

      plumberLaunchButton_ = new ToolbarMenuButton(
            ToolbarButton.NoText,
            constants_.runApiOptions(),
            plumberViewerMenu_,
            true);
      toolbar.addRightWidget(plumberLaunchButton_);
      plumberLaunchButton_.setVisible(false);

      if (SessionUtils.showPublishUi(session_, userState_))
      {
         toolbar.addRightSeparator();
         publishButton_ = new RSConnectPublishButton(
               RSConnectPublishButton.HOST_EDITOR,
               RSConnect.CONTENT_TYPE_APP, true, null);
         publishButton_.onPublishInvoked(() ->
         {
            if (!StringUtil.isNullOrEmpty(target_.getPath()))
            {
              target_.save();
            }
         });
         toolbar.addRightWidget(publishButton_);
      }

      toggleDocOutlineButton_ = new LatchingToolbarButton(
            ToolbarButton.NoText,
            ToolbarButton.NoTitle,
            false, /* textIndicatesState */
            ClassIds.SOURCE_OUTLINE_TOGGLE,
            new ImageResource2x(StandardIcons.INSTANCE.outline2x()),
            event -> {
               final double initialSize = editorPanel_.getWidgetSize(docOutlineWidget_);

               // Clicking the icon toggles the outline widget's visibility. The
               // 'destination' below is the width we would like to set -- we
               // animate to that position for a slightly nicer visual treatment.
               final double destination = docOutlineWidget_.getOffsetWidth() > 5
                     ? 0
                     : Math.min(editorPanel_.getOffsetWidth(), target_.getPreferredOutlineWidgetSize());

               // Update tooltip ('Show'/'Hide' depending on current visibility)
               String title = toggleDocOutlineButton_.getTitle();
               if (destination != 0)
                  title = title.replace(constants_.show(), constants_.hide());
               else
                  title = title.replace(constants_.hide(), constants_.show());
               toggleDocOutlineButton_.setTitle(title);

               setDocOutlineLatchState(destination != 0);

               int duration = (userPrefs_.reducedMotion().getValue() ? 0 : 400);
               new Animation()
               {
                  @Override
                  protected void onUpdate(double progress)
                  {
                     progress = interpolate(progress);
                     double size =
                           destination * progress +
                           initialSize * (1 - progress);
                     editorPanel_.setWidgetSize(docOutlineWidget_, size);
                     editor_.onResize();
                  }

                  @Override
                  protected void onComplete()
                  {
                     editorPanel_.setWidgetSize(docOutlineWidget_, destination);
                     target_.setPreferredOutlineWidgetVisibility(destination != 0);
                     editor_.onResize();
                  }
               }.run(duration);
            });

      toggleDocOutlineButton_.addStyleName("rstudio-themes-inverts");

      // Time-out setting the latch just to ensure the document outline
      // has actually been appropriately rendered.
      new Timer()
      {
         @Override
         public void run()
         {
            // Rendering the outline must not change the active column. This
            // document may have been deselected or closed since scheduling.
            String title = commands_.toggleDocumentOutline().getTooltip();
            title = editorPanel_.getWidgetSize(docOutlineWidget_) > 0
                  ? title.replace(constants_.show(), constants_.hide())
                  : title.replace(constants_.hide(), constants_.show());
            toggleDocOutlineButton_.setTitle(title);
            setDocOutlineLatchState(docOutlineWidget_.getOffsetWidth() > 0);
         }
      }.schedule(100);

      ToolbarPopupMenu splitEditorMenu = new ToolbarPopupMenu();
      splitEditorMenu.addItem(mgr.getSourceCommand(commands_.splitEditorRight(), column_).createMenuItem());
      splitEditorMenu.addItem(mgr.getSourceCommand(commands_.splitEditorDown(), column_).createMenuItem());
      splitEditorMenu.addSeparator();
      splitEditorMenu.addItem(mgr.getSourceCommand(commands_.removeEditorSplit(), column_).createMenuItem());

      splitEditorButton_ = new ToolbarMenuButton(
            ToolbarButton.NoText,
            commands_.toggleEditorSplit().getTooltip(),
            commands_.toggleEditorSplit().getImageResource(),
            splitEditorMenu,
            false);

      // The side-by-side Git diff, which the gutter markers drive: shown, as
      // its command is, for a document in a Git project with the markers on.
      // A latching button rather than the command's own, to show the state,
      // with an icon of its own: a checkable command's image is its menu
      // check mark.
      diffSplitCommand_ = mgr.getSourceCommand(commands_.vcsShowChangesSideBySide(), column_);
      diffSplitButton_ = new LatchingToolbarButton(
            ToolbarButton.NoText,
            commands_.vcsShowChangesSideBySide().getLabel(),
            false, /* textIndicatesState */
            ClassIds.EDITOR_DIFF_VIEW_TOGGLE,
            diffSplitIcon(),
            event -> target_.toggleDiffSplit());

      // ApplicationThemes applies the new theme's classes in a handler of its
      // own, registered first, so the theme is current by the time this runs
      releaseOnDismiss_.add(events_.addHandler(ThemeChangedEvent.TYPE, event ->
            diffSplitButton_.setLeftImage(diffSplitIcon())));
      diffSplitButton_.setLatched(StringUtil.equals(getEditorSplit(), TextEditingTarget.EDITOR_SPLIT_DIFF));
      // Refitted, as the toolbar's own observer can't see the toggle come or
      // go while the fit has hidden it: the editor split button alone might
      // then fit.
      releaseOnDismiss_.add(diffSplitCommand_.addVisibleChangedHandler(event ->
      {
         if (StringUtil.equals(column_.getName(), event.getColumnName()))
         {
            syncDiffSplitButton();
            scheduleManageToolbarSizes();
         }
      }));
      releaseOnDismiss_.add(diffSplitCommand_.addEnabledChangedHandler(event ->
      {
         if (StringUtil.equals(column_.getName(), event.getColumnName()))
            syncDiffSplitButton();
      }));

      toolbar.addRightSeparator();
      toolbar.addRightWidget(diffSplitButton_);
      toolbar.addRightWidget(splitEditorButton_);

      toolbar.addRightSeparator();
      toolbar.addRightWidget(toggleDocOutlineButton_);

      showWhitespaceCharactersCheckbox_ = new CheckBox(constants_.showWhitespace());
      showWhitespaceCharactersCheckbox_.setVisible(false);
      showWhitespaceCharactersCheckbox_.setValue(userPrefs_.showInvisibles().getValue());
      releaseOnDismiss_.add(showWhitespaceCharactersCheckbox_.addValueChangeHandler((ValueChangeEvent<Boolean> event) ->
            editor_.setShowInvisibles(event.getValue())));

      if (docUpdateSentinel_ != null && docUpdateSentinel_.getPath() != null)
      {
         FileSystemItem item = FileSystemItem.createFile(docUpdateSentinel_.getPath());
         String ext = item.getExtension();
         if (".csv".equals(ext) || ".tsv".equals(ext))
            showWhitespaceCharactersCheckbox_.setVisible(true);
      }
      toolbar.addRightSeparator();
      toolbar.addRightWidget(showWhitespaceCharactersCheckbox_);

      return toolbar;
   }
   
   private MarkdownToolbar initMarkdownToolbar()
   {
      markdownToolbar_ = new MarkdownToolbar(commands_, event -> {
         toggleRmdVisualMode();
      });
      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(TextEditingTarget.RMD_VISUAL_MODE, (value) -> {
         markdownToolbar_.setVisualMode(isVisualMode());
         if (isVisualMode())
            findReplace_.hideFindReplace();
      }));
      markdownToolbar_.setVisualMode(isVisualMode());
      
      addVisualModeOutlineButton(markdownToolbar_);
      
      
      return markdownToolbar_;
   }

   private void addVisualModeOutlineButton(Toolbar toolbar)
   {
      // we add a separate outilne button for the visual mode outline b/c the
      // logic for the standard one is tied up in DOM visibility, and we didn't
      // want to refactor that code in a conservative release (v1.4). it's
      // expected that the whole 'visual mode' concept will go away in v1.5
      AppCommand cmdOutline = commands_.toggleDocumentOutline();
      toggleVisualModeOutlineButton_ = new LatchingToolbarButton(cmdOutline.getButtonLabel(),
            ToolbarButton.NoTitle, false, /* textIndicatesState */
            ClassIds.VISUAL_OUTLINE_TOGGLE,
            new ImageResource2x(StandardIcons.INSTANCE.outline2x()), event -> {
               target_.setPreferredOutlineWidgetVisibility(
                     !target_.getPreferredOutlineWidgetVisibility());
            });

      // stay in sync w/ doc property
      syncVisualModeOutlineLatchState();
      releaseOnDismiss_.add(docUpdateSentinel_.addPropertyValueChangeHandler(TextEditingTarget.DOC_OUTLINE_VISIBLE,
            (event) -> {
               syncVisualModeOutlineLatchState();
            }));

      // add to toolbar
      toggleVisualModeOutlineButton_.addStyleName("rstudio-themes-inverts");
      toolbar.addRightWidget(toggleVisualModeOutlineButton_);
   }

   private void syncVisualModeOutlineLatchState()
   {
      boolean visible = target_.getPreferredOutlineWidgetVisibility();
      toggleVisualModeOutlineButton_.setLatched(visible);
      String title = commands_.toggleDocumentOutline().getTooltip();
      title = visible ? title.replace(constants_.show(), constants_.hide()) : title.replace(constants_.hide(), constants_.show());
      toggleVisualModeOutlineButton_.setTitle(title);
   }

   private void setDocOutlineLatchState(boolean latched)
   {
      toggleDocOutlineButton_.setLatched(latched);
      docOutlineWidget_.setAriaVisible(latched);
      docOutlineWidget_.setTabIndex(latched ? 0 : -1);
   }

   private ToolbarButton createLatexFormatButton()
   {
      ToolbarPopupMenu texMenu = new TextEditingTargetLatexFormatMenu(editor_,
                                                                      userPrefs_);

      ToolbarMenuButton texButton = new ToolbarMenuButton(
                           constants_.format(),
                           ToolbarButton.NoTitle,
                           fileTypeRegistry_.getIconForFilename("foo.tex").getImageResource(),
                           texMenu,
                           false);
      return texButton;
   }

   private Widget createCodeTransformMenuButton()
   {
      if (codeTransform_ == null)
      {
         DocPropMenuItem reformatOnSaveMenuItem = new DocPropMenuItem(
               constants_.reformatDocumentOnSave(),
               docUpdateSentinel_,
               userPrefs_.reformatOnSave().getValue(),
               TextEditingTarget.REFORMAT_ON_SAVE,
               DocUpdateSentinel.PROPERTY_TRUE);
         
         SourceColumnManager mgr = RStudioGinjector.INSTANCE.getSourceColumnManager();
         ImageResource icon = new ImageResource2x(ThemeResources.INSTANCE.codeTransform2x());

         ToolbarPopupMenu menu = new ToolbarPopupMenu();
         menu.addItem(
         mgr.getSourceCommand(commands_.codeCompletion(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.goToHelp(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.goToDefinition(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.findUsages(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.extractFunction(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.extractLocalVariable(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.renameInScope(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.reflowComment(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.commentUncomment(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.insertRoxygenSkeleton(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.reindent(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.reformatCode(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.reformatDocument(), column_).createMenuItem());
         menu.addItem(reformatOnSaveMenuItem);
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.showDiagnosticsActiveDocument(), column_).createMenuItem());
         menu.addItem(
         mgr.getSourceCommand(commands_.showDiagnosticsProject(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
         mgr.getSourceCommand(commands_.profileCode(), column_).createMenuItem());
         codeTransform_ = new ToolbarMenuButton(ToolbarButton.NoText, constants_.codeTools(), icon, menu);
      }

      return codeTransform_;
   }

   public void adaptToExtendedFileType(String extendedType)
   {
      extendedType_ = extendedType;
      adaptToFileType(editor_.getFileType());
   }

   // file types are compared by id, as TextEditingTarget.onCompleted does
   private static boolean isSameFileType(TextFileType fileType, TextFileType other)
   {
      if (fileType == null || other == null)
         return false;

      return StringUtil.equals(fileType.getTypeId(), other.getTypeId());
   }

   public void adaptToFileType(TextFileType fileType)
   {
      // Re-applying the type the editor already has would reset its language,
      // completion and keyboard handlers and clear the lint markers that a
      // save just rendered (every save re-detects the extended type).
      if (!isSameFileType(fileType, editor_.getFileType()))
         editor_.setFileType(fileType);
      if (splitEditor_ != null && !isSameFileType(fileType, splitEditor_.getFileType()))
         splitEditor_.setFileType(fileType);

      boolean canCompilePdf = fileType.canCompilePDF();
      boolean canKnitToHTML = fileType.canKnitToHTML();
      boolean visualRmdMode = isVisualMode();
      boolean canCompileNotebook = fileType.canCompileNotebook();
      boolean canSource = fileType.canSource();
      boolean canSourceWithEcho = fileType.canSourceWithEcho();
      boolean isQuarto = extendedType_ != null && 
            extendedType_.equals(SourceDocument.XT_QUARTO_DOCUMENT);
      boolean canSourceOnSave = fileType.canSourceOnSave() &&
            !userPrefs_.autoSaveEnabled();
      if (canSourceOnSave && fileType.isJS())
         canSourceOnSave = (extendedType_.equals(SourceDocument.XT_JS_PREVIEWABLE));
      if (canSourceOnSave && fileType.isSql())
         canSourceOnSave = (extendedType_.equals(SourceDocument.XT_SQL_PREVIEWABLE));
      boolean canExecuteCode = fileType.canExecuteCode();
      boolean canExecuteChunks = fileType.canExecuteChunks();
      boolean isPlainMarkdown = fileType.isPlainMarkdown();
      boolean isCpp = fileType.isCpp();
      boolean isScript = fileType.isScript();
      boolean isRMarkdown = extendedType_ != null && 
            extendedType_.startsWith(SourceDocument.XT_RMARKDOWN_PREFIX);
      boolean isRMarkdown2 = isRMarkdown || isQuarto;
      boolean isMarkdown = editor_.getFileType().isMarkdown();
      boolean canPreviewFromR = fileType.canPreviewFromR();
      boolean terminalAllowed = session_.getSessionInfo().getAllowShell();
      
      panel_.showSecondaryToolbar(isMarkdown);

      if (isScript && !terminalAllowed)
      {
         commands_.executeCode().setEnabled(false);
         commands_.executeCodeWithoutFocus().setEnabled(false);
      }

      // don't show the run buttons for cpp files, or R files in Shiny/Tests/Plumber
      runButton_.setVisible(canExecuteCode && !canExecuteChunks && !isCpp &&
            !(isShinyFile() || isPyShinyFile() || isTestFile() || isPlumberFile()) && !(isScript && !terminalAllowed));
      runLastButton_.setVisible(runButton_.isVisible() && !canExecuteChunks && !isScript);

      insertChunkMenu_.setVisible(isQuarto || isRMarkdown);
      insertChunkButton_.setVisible(canExecuteChunks && !isQuarto && !isRMarkdown);

      goToPrevButton_.setVisible(fileType.canGoNextPrevSection());
      goToNextButton_.setVisible(fileType.canGoNextPrevSection());

      sourceOnSave_.setVisible(canSourceOnSave);
      srcOnSaveLabel_.setVisible(canSourceOnSave);
      String action = getSourceOnSaveAction();
      srcOnSaveLabel_.setText(constants_.actionOnSave(action));
      codeTransform_.setVisible(
            (canExecuteCode && !isScript && !fileType.canAuthorContent()) ||
            fileType.isC() || fileType.isStan());

      previewJsButton_.setVisible(fileType.isJS() && extendedType_.equals(SourceDocument.XT_JS_PREVIEWABLE));
      previewSqlButton_.setVisible(fileType.isSql() && extendedType_.equals(SourceDocument.XT_SQL_PREVIEWABLE));

      sourceButton_.setVisible(canSource && !isPlainMarkdown);
      sourceMenuButton_.setVisible(canSourceWithEcho &&
                                   !isPlainMarkdown &&
                                   !isScript &&
                                   !canPreviewFromR);

      texSeparatorWidget_.setVisible(canCompilePdf);
      texToolbarButton_.setVisible(canCompilePdf);
      compilePdfButton_.setVisible(canCompilePdf);
      chunksButton_.setVisible(canExecuteChunks);

      notebookSeparatorWidget_.setVisible(canCompileNotebook);
      notebookToolbarButton_.setVisible(canCompileNotebook);

      knitDocumentButton_.setVisible(canKnitToHTML && !isQuarto);
      previewHTMLButton_.setVisible(fileType.canPreviewHTML() && !isQuarto);
      quartoRenderButton_.setVisible(isQuarto);

      setRmdFormatButtonVisible(isRMarkdown2);
      rmdOptionsButton_.setVisible(isRMarkdown2);
      rmdOptionsButton_.setEnabled(isRMarkdown2);


      commands_.enableProsemirrorDevTools().setVisible(isMarkdown);

      if (isShinyFile() || isPyShinyFile() || isTestFile() || isPlumberFile())
      {
         sourceOnSave_.setVisible(false);
         srcOnSaveLabel_.setVisible(false);
         runButton_.setVisible(false);
         sourceMenuButton_.setVisible(false);
         chunksButton_.setVisible(false);
      }

      testShinyButton_.setVisible(false);
      testThatButton_.setVisible(false);
      compareTestButton_.setVisible(false);
      if (isShinyFile())
      {
         shinyLaunchButton_.setVisible(true);
         plumberLaunchButton_.setVisible(false);
         setSourceButtonFromShinyState();
      }
      else if (isPyShinyFile())
      {
         shinyLaunchButton_.setVisible(false);
         plumberLaunchButton_.setVisible(false);
         setSourceButtonFromShinyState();
      }
      else if (isTestThatFile())
      {
         shinyLaunchButton_.setVisible(false);
         plumberLaunchButton_.setVisible(false);
         sourceButton_.setVisible(false);
         testThatButton_.setVisible(true);
      }
      else if (isShinyTestFile())
      {
         shinyLaunchButton_.setVisible(false);
         plumberLaunchButton_.setVisible(false);
         sourceButton_.setVisible(false);
         testShinyButton_.setVisible(true);
         compareTestButton_.setVisible(true);
      }
      else if (isPlumberFile())
      {
         plumberLaunchButton_.setVisible(true);
         setSourceButtonFromPlumberState();
      }
      else
      {
         shinyLaunchButton_.setVisible(false);
         plumberLaunchButton_.setVisible(false);
         setSourceButtonFromScriptState(fileType,
                                        canPreviewFromR,
                                        fileType.getPreviewButtonText());
      }

      // set the content type based on the extended type
      setPublishPath(extendedType_, publishPath_);

      // make toggle outline visible if we have a scope tree
      toggleDocOutlineButton_.setVisible(fileType.canShowScopeTree() && !visualRmdMode);
      if (!fileType.canShowScopeTree())
      {
         editorPanel_.setWidgetSize(docOutlineWidget_, 0);
         setDocOutlineLatchState(false);
      }
      // relocate source outline button if necessary
      if (isMarkdown)
      {
         if (toolbar_.removeRightWidget(toggleDocOutlineButton_))
         {
            markdownToolbar_.addRightWidget(toggleDocOutlineButton_);
         }
         toggleDocOutlineButton_.setText(commands_.toggleDocumentOutline().getButtonLabel());         
      }
      else
      {
         if (markdownToolbar_.removeRightWidget(toggleDocOutlineButton_))
         {
            toolbar_.addRightWidget(toggleDocOutlineButton_);
            toggleDocOutlineButton_.setText(ToolbarButton.NoText);
         }
      }

      toggleVisualModeOutlineButton_.setVisible(visualRmdMode);

      // editor splits are a source-mode feature; no layout reads here, as
      // adaptToFileType runs before the widget is initialized -- the width
      // gate is manageToolbarSizes's, reapplied on every layout pass
      splitEditorButton_.setVisible(!visualRmdMode);
      syncDiffSplitButton();

      // update modes for filetype
      syncWrapMode();
      syncRainbowParenMode();
      syncRainbowFencedDivs();
      syncDetectMissingPackagesMode();

      toolbar_.invalidateSeparators();

      // A new type changes what the toolbar holds, so it's fitted again.
      // Deferred, as this can run before the toolbar is laid out.
      scheduleManageToolbarSizes();
   }

   private boolean isShinyFile()
   {
      return extendedType_ != null &&
             extendedType_.startsWith(SourceDocument.XT_SHINY_PREFIX);
   }

   private boolean isPyShinyFile()
   {
      return extendedType_ != null &&
             extendedType_.startsWith(SourceDocument.XT_PY_SHINY_PREFIX);
   }

   private boolean isVisualMode()
   {
      return docUpdateSentinel_.getBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false);
   }

   private boolean isPlumberFile()
   {
      return SourceDocument.isPlumberFile(extendedType_);
   }

   private boolean isTestFile()
   {
      return extendedType_ != null &&
             extendedType_.startsWith(SourceDocument.XT_TEST_PREFIX);
   }

   private boolean isTestThatFile()
   {
      return extendedType_ != null &&
             extendedType_.startsWith(SourceDocument.XT_TEST_TESTTHAT);
   }

   private boolean isShinyTestFile()
   {
      return extendedType_ != null &&
             extendedType_.startsWith(SourceDocument.XT_TEST_SHINYTEST);
   }

   @Override
   public void setNotebookUIVisible(boolean visible)
   {
      runSetupChunkOptionMenu_.setVisible(visible);
   }

   @Override
   public void setAccessibleName(String name)
   {
      if (StringUtil.isNullOrEmpty(name))
         name = constants_.untitledTextEditor();
      Roles.getTabpanelRole().setAriaLabelProperty(panel_.getElement(), name);
   }

   public HasValue<Boolean> getSourceOnSave()
   {
      return sourceOnSave_;
   }

   public void ensureVisible()
   {
      fireEvent(new EnsureVisibleEvent());
   }

   @Override
   public void onResize()
   {
      super.onResize();
      manageToolbarSizes();

      // apply any editor split requested before we were laid out
      if (desiredSplitState_ != null)
         manageEditorSplit(desiredSplitState_);

      syncDiffHeaderHeight();
      ResizeEvent.fire(this, getOffsetWidth(), getOffsetHeight());

   }

   private void manageToolbarSizes()
   {
      // sometimes width is passed in as 0 (not sure why)
      int width = getOffsetWidth();
      if (width == 0)
         return;

      
      if (editor_.getFileType().isMarkdown())
      {
         toggleDocOutlineButton_.setText(
          (!isVisualMode() || width >= 675) 
             ? commands_.toggleDocumentOutline().getButtonLabel() 
             : ToolbarButton.NoText
         );
         toggleVisualModeOutlineButton_.setText(width > 675 
             ? commands_.toggleDocumentOutline().getButtonLabel() 
             : ToolbarButton.NoText
         );
      }
      else
      {
         toggleDocOutlineButton_.setText(ToolbarButton.NoText);
         toggleVisualModeOutlineButton_.setText(ToolbarButton.NoText);
      }
      
      
      // Measured, as what the toolbar holds varies with the document, and
      // its labels' lengths with the language.
      toolbar_.fitWidgets(LAST_TOOLBAR_STEP, this::applyToolbarStep);
   }

   // Applies the first `step` of the ways the toolbar gives up width; step 0
   // shows everything.
   private void applyToolbarStep(int step)
   {
      goToNextButton_.setVisible(commands_.goToNextChunk().isVisible() && step < 1);
      goToPrevButton_.setVisible(commands_.goToPrevChunk().isVisible() && step < 1);

      // editor splits are a source-mode feature; in visual mode the button
      // would open a menu of uniformly disabled commands
      toolbarFitsSplitButtons_ = step < 2;
      splitEditorButton_.setVisible(toolbarFitsSplitButtons_ && !isVisualMode());
      syncDiffSplitButton();

      compilePdfButton_.setText(step < 3, constants_.compilePdf());
      previewHTMLButton_.setText(step < 3, previewCommandText_);
      knitDocumentButton_.setText(step < 3, knitCommandText_);
      quartoRenderButton_.setText(step < 3, quartoCommandText_);
      if (publishButton_ != null)
         publishButton_.setShowCaption(step < 4);
      texToolbarButton_.setText(step < 5, constants_.format());

      String action = getSourceOnSaveAction();
      srcOnSaveLabel_.setText(step < 6 ? constants_.actionOnSave(action) : action);
      runButton_.setText(step < 7 && !(isShinyFile() || isPyShinyFile()), constants_.run());
      chunksButton_.setText(step < 7, constants_.run());
      sourceButton_.setText(step < 8, sourceCommandText_);
   }

   // The toggle's icon has a variant for dark themes, whose toolbars only dim
   // their images; it is swapped in as the theme changes.
   private static ImageResource diffSplitIcon()
   {
      return new ImageResource2x(RStudioThemes.isDarkTheme()
            ? StandardIcons.INSTANCE.diffSideBySideDark2x()
            : StandardIcons.INSTANCE.diffSideBySide2x());
   }

   // Shown where its command is available for this column's document, and,
   // like the split editor button, in source mode on a toolbar wide enough.
   private void syncDiffSplitButton()
   {
      diffSplitButton_.setVisible(
            diffSplitCommand_.isButtonVisible() &&
            toolbarFitsSplitButtons_ &&
            !isVisualMode());
      diffSplitButton_.setEnabled(diffSplitCommand_.isButtonEnabled());
      toolbar_.invalidateSeparators();
   }
   
   private String getSourceOnSaveAction()
   {
      TextFileType fileType = editor_.getFileType();
      if (fileType.isRd() || fileType.isJS() || fileType.canPreviewFromR() || fileType.isSql())
      {
         return fileType.getPreviewButtonText();
      }
      else if (extendedType_ != null && 
            (extendedType_.startsWith(SourceDocument.XT_RMARKDOWN_PREFIX) || extendedType_.equals(SourceDocument.XT_QUARTO_DOCUMENT)) )
      {
         boolean isQuarto = extendedType_.equals(SourceDocument.XT_QUARTO_DOCUMENT);
         String commandText = (isQuarto ? quartoCommandText_ : knitCommandText_).split(" ")[0];
         return isQuarto || fileType.isRmd() ? commandText : fileType.getPreviewButtonText();
      }
      else
      {
         return constants_.source();
      }
   }
   


   private void showWarningImpl(final Command command)
   {
      if (warningBar_ == null)
      {
         warningBar_ = new InfoBar(InfoBar.WARNING, event -> hideWarningBar());
      }
      // the bar may already be showing, e.g. when saving finds the same problem
      warningBar_.updateKeepingFocus(() ->
      {
         command.execute();
         panel_.insertNorth(warningBar_, warningBar_.getHeight(), null);
      });
   }

   @Override
   public void showReadOnlyWarning(final List<String> alternatives)
   {
      showWarningImpl(() -> warningBar_.showReadOnlyWarning(alternatives));
   }

   @Override
   public void showRequiredPackagesMissingWarning(List<String> packages)
   {
      if (docUpdateSentinel_.hasProperty(DISABLE_DEPENDENCY_DISCOVERY))
      {
         String disableDependencyDiscovery = docUpdateSentinel_.getProperty(DISABLE_DEPENDENCY_DISCOVERY);
         if (StringUtil.equals(disableDependencyDiscovery, "1"))
         {
            return;
         }
      }

      Command onInstall = () -> {
         // Form a list of all the dependencies to install
         ArrayList<Dependency> deps = new ArrayList<>();
         for (String pkg: packages)
            deps.add(Dependency.cranPackage(pkg));

         String scriptName = StringUtil.isNullOrEmpty(docUpdateSentinel_.getPath()) ?
            constants_.rScript() :
            FilePathUtils.friendlyFileName(docUpdateSentinel_.getPath());

         // Install them using the dependency manager; provide a "prompt"
         // function that just accepts the list (since the user has already been
         // prompted here in the editor)
         RStudioGinjector.INSTANCE.getDependencyManager().withDependencies(
               constants_.showRequiredPackagesMissingWarningCaption(scriptName),
               (String dependencies, CommandWithArg<Boolean> result) -> result.execute(true),
               deps, false, null);
         hideWarningBar();
      };

      Command onDismiss = () -> {
         docUpdateSentinel_.setProperty(DISABLE_DEPENDENCY_DISCOVERY, "1");
         hideWarningBar();
      };

      showWarningImpl(() -> warningBar_.showRequiredPackagesMissingWarning(packages, onInstall, onDismiss));
   }

   @Override
   public void showTexInstallationMissingWarning(String message)
   {
      final Command install = () -> {
         target_.installTinyTeX();
         hideWarningBar();
      };

      showWarningImpl(() -> {
         warningBar_.showTexInstallationMissingWarning(message, install);
      });
   }


   @Override
   public void showPanmirrorFormatChanged(Command onReload)
   {
      showWarningImpl(() -> {
         warningBar_.showPanmirrorFormatChanged(onReload);
      });
   }

   @Override
   public void showWarningBar(final String warning)
   {
      showWarningImpl(() -> warningBar_.setText(warning));
   }

   @Override
   public void showWarningBar(String warning, String actionLabel, Command command)
   {
      showWarningImpl(() -> warningBar_.setTextWithAction(warning, actionLabel, command));
   }

   public void hideWarningBar()
   {
      if (warningBar_ != null)
      {
         // focus on one of the bar's controls would be lost with the bar
         boolean hadFocus = DomUtils.contains(
               warningBar_.getElement(), DomUtils.getActiveElement());

         panel_.remove(warningBar_);

         if (hadFocus)
            target_.focus();
      }
   }

   public boolean isFindReplaceShowing()
   {
      return findReplace_.isShowing();
   }

   public void showFindReplace(boolean defaultForward)
   {
      findReplace_.showFindReplace(defaultForward);
   }

   public void hideFindReplace()
   {
      findReplace_.hideFindReplace();
   }

   @Override
   public void findNext()
   {
      findReplace_.findNext();
   }

   @Override
   public void findSelectAll()
   {
      findReplace_.selectAll();
   }

   @Override
   public void findPrevious()
   {
      findReplace_.findPrevious();
   }

   @Override
   public void findFromSelection()
   {
      findReplace_.findFromSelection();
   }

   @Override
   public void findFromSelection(String selectionValue)
   {
      findReplace_.findFromSelection(selectionValue);
   }

   @Override
   public void replaceAndFind()
   {
      findReplace_.replaceAndFind();
   }

   public void onActivate()
   {
      editor_.onActivate();

      // sync the state of the command marking word wrap mode for this document
      syncWrapMode();
      syncRainbowParenMode();
      syncRainbowFencedDivs();
      syncDetectMissingPackagesMode();

      scheduleManageToolbarSizes();
   }

   private void scheduleManageToolbarSizes()
   {
      // avoid lambda here (makes gwt devmode sad)
      Scheduler.get().scheduleDeferred(new ScheduledCommand()
      {
         @Override
         public void execute()
         {
            manageToolbarSizes();
         }
      });
   }

   public void setFontSize(double size)
   {
      editor_.setFontSize(size);

      // (the diff headers take the new size from the stylesheet, once it is
      // updated)
      Scheduler.get().scheduleDeferred(() ->
      {
         if (diffSplitWidget_ != null)
            diffSplitWidget_.onResize();
         syncDiffHeaderHeight();
      });
   }

   public StatusBar getStatusBar()
   {
      return statusBar_;
   }

   @Override
   public void debug_dumpContents()
   {
      String dump = editor_.debug_getDocumentDump();
      new EditDialog(dump, Roles.getAlertdialogRole(), false, false, (input, indicator) ->
            indicator.onCompleted()).showModal();
   }

   @Override
   public void debug_importDump()
   {
      new EditDialog("", Roles.getAlertdialogRole(), false, false, (input, indicator) -> {
         indicator.onCompleted();
         if (input == null)
            return;

         input = input.replaceAll("[ \\r\\n]+", " ");
         String[] chars = input.split(" ");

         StringBuilder sb = new StringBuilder();
         for (String s : chars)
         {
            if (s == ".")
               sb.append('\n');
            else
               sb.append((char)Integer.parseInt(s));
         }

         editor_.debug_setSessionValueDirectly(sb.toString());
      }).showModal();
   }

   // Called by the owning TextEditingTarget to notify the widget that the
   // Shiny application associated with this widget has changed state.
   @Override
   public void onShinyApplicationStateChanged(String state)
   {
      shinyAppState_ = state;
      setSourceButtonFromShinyState();
   }

   // Called by the owning TextEditingTarget to notify the widget that the
   // Plumber API associated with this widget has changed state.
   @Override
   public void onPlumberAPIStateChanged(String state)
   {
      plumberAPIState_ = state;
      setSourceButtonFromPlumberState();
   }

   @Override
   public void setFormatOptions(TextFileType fileType,
                                boolean showRmdFormatMenu,
                                boolean canEditFormatOptions,
                                List<String> options,
                                List<String> values,
                                List<String> extensions,
                                String selectedOption)
   {
      if (!canEditFormatOptions)
      {
         setFormatText("");
      }

      setRmdFormatButtonVisible(showRmdFormatMenu);
      rmdFormatButton_.setEnabled(showRmdFormatMenu);
      rmdFormatButton_.clearMenu();

      int parenPos = selectedOption.indexOf('(');
      if (parenPos != -1)
          selectedOption = StringUtil.substring(selectedOption, 0, parenPos).trim();

      // don't show format text (but leave the code in for now in case
      // we change our mind)
      // setFormatText(selectedOption);
      setFormatText("");

      String prefix = fileType.isPlainMarkdown() ? constants_.preview() : constants_.knitTo();

      for (int i = 0; i < Math.min(options.size(), values.size()); i++)
      {
         String ext = extensions.get(i);
         ImageResource img = ext != null ?
               fileTypeRegistry_.getIconForFilename("output." + ext).getImageResource() :
               fileTypeRegistry_.getIconForFilename("Makefile").getImageResource();
         final String valueName = values.get(i);
         ScheduledCommand cmd = () -> handlerManager_.fireEvent(
               new RmdOutputFormatChangedEvent(valueName));
         String text = ext == ".nb.html" ? constants_.previewNotebook() :
            prefix + options.get(i);

         MenuItem item = ImageMenuItem.create(img, text, cmd, 2);
         rmdFormatButton_.addMenuItem(item, values.get(i));
      }

      if (session_.getSessionInfo().getKnitParamsAvailable())
      {
         final AppCommand knitWithParams = commands_.knitWithParameters();
         rmdFormatButton_.addSeparator();
         ScheduledCommand cmd = () -> knitWithParams.execute();
         MenuItem item = new MenuItem(knitWithParams.getMenuHTML(false),
                                      true,
                                      cmd);
         rmdFormatButton_.addMenuItem(item, knitWithParams.getMenuLabel(false));
      }

      if (session_.getSessionInfo().getKnitWorkingDirAvailable())
      {
         MenuBar knitDirMenu = new MenuBar(true);
         DocPropMenuItem knitInDocDir = new DocShadowPropMenuItem(
               constants_.documentDirectory(),
               docUpdateSentinel_,
               userPrefs_.knitWorkingDir(),
               RenderRmdEvent.WORKING_DIR_PROP,
               UserPrefs.KNIT_WORKING_DIR_DEFAULT);
         knitDirMenu.addItem(knitInDocDir);
         DocPropMenuItem knitInProjectDir = new DocShadowPropMenuItem(
               constants_.projectDirectory(),
               docUpdateSentinel_,
               userPrefs_.knitWorkingDir(),
               RenderRmdEvent.WORKING_DIR_PROP,
               UserPrefs.KNIT_WORKING_DIR_PROJECT);
         knitDirMenu.addItem(knitInProjectDir);
         DocPropMenuItem knitInCurrentDir = new DocShadowPropMenuItem(
               constants_.currentWorkingDirectory(),
               docUpdateSentinel_,
               userPrefs_.knitWorkingDir(),
               RenderRmdEvent.WORKING_DIR_PROP,
               UserPrefs.KNIT_WORKING_DIR_CURRENT);
         knitDirMenu.addItem(knitInCurrentDir);

         rmdFormatButton_.addSeparator();
         rmdFormatButton_.addMenuItem(knitDirMenu, constants_.knitDirectory());
      }

      addClearKnitrCacheMenu(rmdFormatButton_);

      showRmdViewerMenuItems(true, canEditFormatOptions, fileType.isRmd(), false);

      if (publishButton_ != null)
         publishButton_.setIsStatic(true);
   }
   
   @Override
   public void setQuartoFormatOptions(TextFileType fileType, 
                                      boolean showRmdFormatMenu,
                                      List<String> formats)
   {
      showRmdFormatMenu = showRmdFormatMenu && formats.size() > 1;
      setRmdFormatButtonVisible(showRmdFormatMenu);
      rmdFormatButton_.setEnabled(showRmdFormatMenu);
      rmdFormatButton_.clearMenu();
      
      for (int i = 0; i < formats.size(); i++)
      {
         String format = formats.get(i);
         ScheduledCommand cmd = () -> handlerManager_.fireEvent(
               new RmdOutputFormatChangedEvent(format, true));
         ImageResource img = fileTypeRegistry_.getIconForFilename("output." + format)
               .getImageResource();
         MenuItem item = ImageMenuItem.create(img, constants_.renderFormatName(formatName(format)), cmd, 2);
         rmdFormatButton_.addMenuItem(item, format);
      }
   }
   
   private String formatName(String format)
   {
      if (format == "html")
         return "HTML";
      else if (format == "pdf")
         return "PDF";
      else if (format == "docx")
         return "MS Word";
      else if (format == "epub")
         return "EPUB";
      else
         return format;
   }

   private void addClearKnitrCacheMenu(ToolbarPopupMenuButton menuButton)
   {
      final AppCommand clearKnitrCache = commands_.clearKnitrCache();
      menuButton.addSeparator();
      ScheduledCommand cmd = () -> clearKnitrCache.execute();
      MenuItem item = new MenuItem(clearKnitrCache.getMenuHTML(false),
                                   true,
                                   cmd);
      menuButton.addMenuItem(item, clearKnitrCache.getMenuLabel(false));
   }

   @Override
   public void setIsShinyFormat(boolean showOutputOptions,
                                boolean isPresentation,
                                boolean isShinyPrerendered)
   {
      setRmdFormatButtonVisible(false);

      showRmdViewerMenuItems(!isPresentation, showOutputOptions, true, true);

      String docType = isPresentation ? constants_.presentation() : constants_.document();

      if (!isPresentation && !isShinyPrerendered) {
         shinyLaunchButton_.setVisible(true);
      }

      knitCommandText_ = constants_.setIsShinyFormatKnitCommandText(docType);
      knitDocumentButton_.setTitle(constants_.setIsShinyFormatKnitDocumentButtonTitle(docType.toLowerCase(),
            DomUtils.htmlToText(
                  commands_.knitDocument().getShortcutPrettyHtml())));
      knitDocumentButton_.setText(knitCommandText_);
      knitDocumentButton_.setLeftImage(new ImageResource2x(StandardIcons.INSTANCE.run2x()));
      
      quartoCommandText_ = knitCommandText_;
      quartoRenderButton_.setTitle(knitDocumentButton_.getTitle());
      quartoRenderButton_.setText(quartoCommandText_);
      quartoRenderButton_.setLeftImage(new ImageResource2x(StandardIcons.INSTANCE.run2x()));

      runDocumentMenuButton_.setVisible(isShinyPrerendered);

      if (publishButton_ != null)
         publishButton_.setIsStatic(false);
   }

   @Override
   public void setIsNotShinyFormat()
   {
      runDocumentMenuButton_.setVisible(false);
   }

   @Override
   public void setIsNotebookFormat()
   {
      knitCommandText_ = constants_.preview();
      knitDocumentButton_.setTitle(constants_.setIsNotebookFormatButtonTitle(
            DomUtils.htmlToText(
                  commands_.knitDocument().getShortcutPrettyHtml())));
      knitDocumentButton_.setText(knitCommandText_);
      knitDocumentButton_.setLeftImage(
            commands_.newRNotebook().getImageResource());
      setRmdFormatButtonVisible(true);
      showRmdViewerMenuItems(true, true, true, false);
   }

   @Override
   public TextEditorContainer editorContainer()
   {
      return editorContainer_;
   }

   @Override
   public void manageCommandUI()
   {
      adaptToFileType(editor_.getFileType());
      showRmdViewerMenuItems(true, true, true,  isShinyFile());
   }

   private void setRmdFormatButtonVisible(boolean visible)
   {
      rmdFormatButton_.setVisible(visible);
   }

   @Override
   public void setPublishPath(String type, String publishPath)
   {
      publishPath_ = publishPath;
      if (publishButton_ != null)
      {
         if (type == SourceDocument.XT_SHINY_DIR)
         {
            publishButton_.setContentPath(publishPath, "");
            publishButton_.setContentType(RSConnect.CONTENT_TYPE_APP);
         }
         else if (type == SourceDocument.XT_SHINY_SINGLE_FILE)
         {
            publishButton_.setContentPath(publishPath, "");
            publishButton_.setContentType(RSConnect.CONTENT_TYPE_APP_SINGLE);
         }
         else if (type.startsWith(SourceDocument.XT_RMARKDOWN_PREFIX))
         {
            // don't publish markdown docs as static
            publishButton_.setRmd(publishPath,
                  false // not static
                  );
         }
         else if (type.equals(SourceDocument.XT_QUARTO_DOCUMENT))
         {
            publishButton_.setQmd(publishPath);
         }
         else if (type == SourceDocument.XT_PLUMBER_API ||
                  type == SourceDocument.XT_PLUMBER2_API)
         {
            publishButton_.setContentPath(publishPath, "");
            publishButton_.setContentType(RSConnect.CONTENT_TYPE_PLUMBER_API);
         }
         else
         {
            publishButton_.setContentType(RSConnect.CONTENT_TYPE_NONE);
         }
      }
   }

   @Override
   public void invokePublish()
   {
      if (publishButton_ == null)
      {
         // shouldn't happen in practice (we hide the publish button and
         // disable the command when a non-publishable item is showing in the
         // widget) but in case it does let the user know why nothing's
         // happening.
         RStudioGinjector.INSTANCE.getGlobalDisplay().showErrorMessage(
               constants_.invokePublishCaption(),
               constants_.invokePublishMessage());
      }
      else
      {
         publishButton_.invokePublish();
      }
   }

   private void setFormatText(String text)
   {
      if (text.length() > 0)
         text = " " + text;
      knitCommandText_ = constants_.setFormatTextKnitCommandText(text);
      knitDocumentButton_.setText(knitCommandText_);
      knitDocumentButton_.setLeftImage(
            commands_.knitDocument().getImageResource());
      knitDocumentButton_.setTitle(commands_.knitDocument().getTooltip());
      quartoCommandText_ = constants_.setFormatTextQuartoCommandText();
      quartoRenderButton_.setText(quartoCommandText_);
      quartoRenderButton_.setLeftImage(
            commands_.quartoRenderDocument().getImageResource());
      quartoRenderButton_.setTitle(commands_.quartoRenderDocument().getTooltip());
      previewCommandText_ = constants_.setFormatTextPreviewCommandText(text);
      previewHTMLButton_.setText(previewCommandText_);
   }
   
   private void setSourceButtonFromScriptState(TextFileType fileType,
                                               boolean canPreviewFromR,
                                               String previewButtonText)
   {
      sourceCommandText_ = commands_.sourceActiveDocument().getButtonLabel();
      String sourceCommandDesc = commands_.sourceActiveDocument().getDesc();
      if (fileType.isPython())
      {
         sourceCommandText_ = constants_.sourceScript();
         sourceCommandDesc = constants_.setSourceButtonFromScriptStatePythonDesc();
         sourceButton_.setLeftImage(
                           commands_.debugContinue().getImageResource());
      }
      else if (fileType.isScript())
      {
         sourceCommandText_ = constants_.runScript();
         sourceCommandDesc = constants_.setSourceButtonFromScriptStateDesc();
         sourceButton_.setLeftImage(
                           commands_.debugContinue().getImageResource());
      }
      else if (canPreviewFromR)
      {
         sourceCommandText_ = previewButtonText;
         sourceCommandDesc = constants_.setSourceButtonFromScriptStateSavePreview();
         sourceButton_.setLeftImage(
                           commands_.debugContinue().getImageResource());
      }

      sourceButton_.setTitle(sourceCommandDesc);
      sourceButton_.setText(sourceCommandText_);
      sourceButton_.setLeftImage(
            commands_.sourceActiveDocument().getImageResource());
   }

   public void setSourceButtonFromShinyState()
   {
      sourceCommandText_ = commands_.sourceActiveDocument().getButtonLabel();
      String sourceCommandDesc = commands_.sourceActiveDocument().getDesc();
      if (isShinyFile())
      {
         if (shinyAppState_ == ShinyApplicationParams.STATE_STARTED)
         {
            sourceCommandText_ = constants_.reloadApp();
            sourceCommandDesc = constants_.saveChangesAndReload();
            sourceButton_.setLeftImage(
                  commands_.reloadShinyApp().getImageResource());
         }
         else if (shinyAppState_ == ShinyApplicationParams.STATE_STOPPED)
         {
            sourceCommandText_ = constants_.runApp();
            sourceCommandDesc = constants_.runTheShinyApp();
            sourceButton_.setLeftImage(
                  commands_.debugContinue().getImageResource());
         }
      }
      else if (isPyShinyFile())
      {
         sourceCommandText_ = constants_.runApp();
         sourceCommandDesc = constants_.runTheShinyApp();
         sourceButton_.setLeftImage(
               commands_.debugContinue().getImageResource());
      }

      sourceButton_.setTitle(sourceCommandDesc);
      sourceButton_.setText(sourceCommandText_);
   }

   public void setSourceButtonFromPlumberState()
   {
      sourceCommandText_ = commands_.sourceActiveDocument().getButtonLabel();
      String sourceCommandDesc = commands_.sourceActiveDocument().getDesc();
      if (isPlumberFile())
      {
         if (plumberAPIState_ == PlumberAPIParams.STATE_STARTED)
         {
            sourceCommandText_ = constants_.reloadApi();
            sourceCommandDesc = constants_.saveChangesReloadPlumberApi();
            sourceButton_.setLeftImage(commands_.reloadPlumberAPI().getImageResource());
         }
         else if (plumberAPIState_ == PlumberAPIParams.STATE_STOPPED)
         {
            sourceCommandText_ = constants_.runApi();
            sourceCommandDesc = constants_.runPlumberApi();
            sourceButton_.setLeftImage(commands_.debugContinue().getImageResource());
         }
      }

      sourceButton_.setTitle(sourceCommandDesc);
      sourceButton_.setText(sourceCommandText_);
   }

   @Override
   public void addVisualModeFindReplaceButton(ToolbarButton findReplaceButton)
   {
      visualModeFindReplaceButton_ = findReplaceButton;
      visualModeFindReplaceButton_.setVisible(false);
      toolbar_.insertWidget(visualModeFindReplaceButton_, findReplaceButton_);
   }
   
   @Override
   public void showVisualModeFindReplaceButton(boolean show)
   {
      if (visualModeFindReplaceButton_ != null)
         visualModeFindReplaceButton_.setVisible(show);
      if (findReplaceButton_ != null)
         findReplaceButton_.setVisible(!show);
   }
   
   @Override
   public MarkdownToolbar getMarkdownToolbar()
   {
      return markdownToolbar_;
   }

   public HandlerRegistration addEnsureVisibleHandler(EnsureVisibleEvent.Handler handler)
   {
      return addHandler(handler, EnsureVisibleEvent.TYPE);
   }

   @Override
   public HandlerRegistration addEnsureHeightHandler(EnsureHeightEvent.Handler handler)
   {
      return addHandler(handler, EnsureHeightEvent.TYPE);
   }

   @Override
   public HandlerRegistration addResizeHandler(ResizeHandler handler)
   {
      return addHandler(handler, ResizeEvent.getType());
   }

   public void onVisibilityChanged(boolean visible)
   {
      editor_.onVisibilityChanged(visible);
   }

   @Override
   public HandlerRegistration addRmdFormatChangedHandler(
         RmdOutputFormatChangedEvent.Handler handler)
   {
      return handlerManager_.addHandler(
            RmdOutputFormatChangedEvent.TYPE, handler);
   }
   
   @Override
   public SourceColumn getSourceColumn()
   {
      return column_;
   }

   private void showRmdViewerMenuItems(boolean show, boolean showOutputOptions,
         boolean isRmd, boolean isShinyFile)
   {
      if (rmdViewerPaneMenuItem_ == null)
         rmdViewerPaneMenuItem_ = new UserPrefMenuItem<>(
            userPrefs_.rmdViewerType(),
            UserPrefs.RMD_VIEWER_TYPE_PANE,
            constants_.previewInViewerPane(), userPrefs_);
      if (rmdViewerWindowMenuItem_ == null)
         rmdViewerWindowMenuItem_ = new UserPrefMenuItem<>(
            userPrefs_.rmdViewerType(),
            UserPrefs.RMD_VIEWER_TYPE_WINDOW,
            constants_.previewInWindow(), userPrefs_);
      if (rmdViewerNoPreviewMenuItem_ == null)
         rmdViewerNoPreviewMenuItem_ = new UserPrefMenuItem<>(
            userPrefs_.rmdViewerType(),
            UserPrefs.RMD_VIEWER_TYPE_NONE,
            constants_.noPreviewParentheses(), userPrefs_);


      ToolbarPopupMenu menu = rmdOptionsButton_.getMenu();
      menu.clearItems();

      boolean visualMode = isVisualMode();
      DocPropMenuItem visualModeMenu = new DocPropMenuItem(
         constants_.useVisualEditor(), true, docUpdateSentinel_,
         visualMode,
         TextEditingTarget.RMD_VISUAL_MODE,
         DocUpdateSentinel.PROPERTY_TRUE
      )
      {
         @Override
         public void onUpdateComplete()
         {
            if (docUpdateSentinel_.getBoolProperty(TextEditingTarget.RMD_VISUAL_MODE, false))
               onUserSwitchingToVisualMode();
         }
        
         @Override
         public String getShortcut()
         {
            return commands_.toggleRmdVisualMode().getShortcutPrettyHtml();
         }

      };
      menu.addItem(visualModeMenu);
      menu.addSeparator();
      


      if (show)
      {
         menu.addItem(rmdViewerWindowMenuItem_);
         menu.addItem(rmdViewerPaneMenuItem_);
         menu.addItem(rmdViewerNoPreviewMenuItem_);
         menu.addSeparator();
      }

      menu.addSeparator();

      if (!visualMode)
      {
         String pref = userPrefs_.latexPreviewOnCursorIdle().getValue();
         menu.addItem(new DocPropMenuItem(
            constants_.previewImagesEquations(), docUpdateSentinel_,
            docUpdateSentinel_.getBoolProperty(
               TextEditingTargetNotebook.CONTENT_PREVIEW_ENABLED,
               pref != UserPrefs.LATEX_PREVIEW_ON_CURSOR_IDLE_NEVER),
            TextEditingTargetNotebook.CONTENT_PREVIEW_ENABLED,
            DocUpdateSentinel.PROPERTY_TRUE));
         menu.addItem(new DocPropMenuItem(
            constants_.showPreviewsInline(), docUpdateSentinel_,
            docUpdateSentinel_.getBoolProperty(
               TextEditingTargetNotebook.CONTENT_PREVIEW_INLINE,
               pref == UserPrefs.LATEX_PREVIEW_ON_CURSOR_IDLE_ALWAYS),
            TextEditingTargetNotebook.CONTENT_PREVIEW_INLINE,
            DocUpdateSentinel.PROPERTY_TRUE));
         menu.addSeparator();
      }

      if (!isShinyFile)
      {
         boolean inline = userPrefs_.rmdChunkOutputInline().getValue();
         menu.addItem(new DocPropMenuItem(
            constants_.chunkOutputInline(), docUpdateSentinel_,
            inline,
            TextEditingTargetNotebook.CHUNK_OUTPUT_TYPE,
            TextEditingTargetNotebook.CHUNK_OUTPUT_INLINE));
         menu.addItem(new DocPropMenuItem(
            constants_.chunkOutputInConsole(), docUpdateSentinel_,
            !inline,
            TextEditingTargetNotebook.CHUNK_OUTPUT_TYPE,
            TextEditingTargetNotebook.CHUNK_OUTPUT_CONSOLE));

         menu.addSeparator();

         SourceColumnManager mgr = RStudioGinjector.INSTANCE.getSourceColumnManager();
         menu.addItem(
            mgr.getSourceCommand(commands_.notebookExpandAllOutput(), column_).createMenuItem());
         menu.addItem(
            mgr.getSourceCommand(commands_.notebookCollapseAllOutput(), column_).createMenuItem());
         menu.addSeparator();
         menu.addItem(
            mgr.getSourceCommand(commands_.notebookClearOutput(), column_).createMenuItem());
         menu.addItem(
            mgr.getSourceCommand(commands_.notebookClearAllOutput(), column_).createMenuItem());
         menu.addSeparator();
      }

      if (showOutputOptions)
      {
         SourceColumnManager mgr = RStudioGinjector.INSTANCE.getSourceColumnManager();
         menu.addItem(
            mgr.getSourceCommand(commands_.editRmdFormatOptions(), column_).createMenuItem());
      }
   }

   @Override
   protected void onAttach()
   {
      super.onAttach();

      ElementIds.assignElementId(sourceButton_, ElementIds.TEXT_SOURCE_BUTTON);
      ElementIds.assignElementId(sourceMenuButton_, ElementIds.TEXT_SOURCE_BUTTON_DROPDOWN);
      ElementIds.assignElementId(sourceOnSave_, ElementIds.CB_SOURCE_ON_SAVE);
      ElementIds.assignElementId(toggleDocOutlineButton_, ElementIds.TOGGLE_DOC_OUTLINE_BUTTON);
   }

   private final TextEditorContainer.Editor sourceEditor_ = new TextEditorContainer.Editor()
   {
      @Override
      public void setVisible(boolean visible)
      {
         editorPanel_.setVisible(visible);
         panel_.showStatusBar(visible);
      }

      @Override
      public boolean isVisible()
      {
         return editorPanel_.isVisible();
      }

      @Override
      public void focus()
      {
         focusLastView();
         if (activationPending_)
         {
            activationPending_ = false;
            new Timer() {
               @Override
               public void run()
               {
                  editor_.moveCursorNearTop();
               }
            }.schedule(100);
         }
      }

      @Override
      public Widget asWidget()
      {
        return editorPanel_;
      }

      @Override
      public void setCode(String code)
      {
         editor_.setCode(code, true);
      }

      @Override
      public void applyChanges(TextEditorContainer.Changes changes, boolean activatingEditor)
      {
         // apply changes
         editor_.applyChanges(changes.changes);

         // additional actions when activating
         if (activatingEditor)
         {
            // call navigator if if one was provided
            if (changes.navigator != null)
               changes.navigator.onNavigate(editor_);

            // flag activation pending (triggers autoscroll)
            activationPending_ = true;
         }
      }

      @Override
      public String getCode()
      {
         return editor_.getCode();
      }

      private boolean activationPending_ = false;

   };

   private void syncWrapMode()
   {
      // set wrap mode from the file type (unless we have a wrap mode specified
      // explicitly)
      boolean wrapMode = editor_.getFileType().getWordWrap();
      if (docUpdateSentinel_.hasProperty(TextEditingTarget.SOFT_WRAP_LINES))
      {
         wrapMode = docUpdateSentinel_.getBoolProperty(TextEditingTarget.SOFT_WRAP_LINES, wrapMode);
      }

      editor_.setUseWrapMode(wrapMode);
      commands_.toggleSoftWrapMode().setChecked(wrapMode);
   }

   private void resetEditorWidth()
   {
      Element editorEl = editor_.asWidget().getElement();
      editorEl.getStyle().clearProperty("margin");
      editorEl.getStyle().clearProperty("maxWidth");
   }

   private void syncEditorWidth()
   {
      boolean enabled = userPrefs_.marginColumnEditorWidth().getValue();
      if (!enabled)
         return;
      
      Element editorEl = editor_.asWidget().getElement();
      Element gutterEl = DomUtils.querySelector(editorEl, ".ace_gutter");
      if (gutterEl == null)
         return;
      
      Element printMarginEl = DomUtils.querySelector(editorEl, ".ace_print-margin");
      if (printMarginEl == null)
         return;
      
      String gutterWidth = gutterEl.getStyle().getProperty("width");
      gutterWidth = gutterWidth.replaceAll("px$", "");
      
      String printMarginWidth = printMarginEl.getStyle().getProperty("left");
      printMarginWidth = printMarginWidth.replaceAll("px$", "");

      int editorWidth =
         StringUtil.parseInt(gutterWidth, 0) +
         StringUtil.parseInt(printMarginWidth, 0);

      int width = Math.max(editorWidth, 600);
      editorEl.getStyle().setProperty("margin", "0 auto");
      editorEl.getStyle().setPropertyPx("maxWidth", width + 32);
      printMarginEl.getStyle().setVisibility(Visibility.HIDDEN);
   }

   private void syncRainbowParenMode()
   {
      boolean rainbowMode = editor_.getRainbowParentheses();
      if (docUpdateSentinel_.hasProperty(TextEditingTarget.USE_RAINBOW_PARENS))
      {
         rainbowMode = docUpdateSentinel_.getBoolProperty(TextEditingTarget.USE_RAINBOW_PARENS, rainbowMode);
      }
      editor_.setRainbowParentheses(rainbowMode);
      commands_.toggleRainbowParens().setChecked(rainbowMode);
   }

   private void syncRainbowFencedDivs()
   {
      boolean rainbowMode = editor_.getRainbowFencedDivs();
      if (docUpdateSentinel_.hasProperty(TextEditingTarget.USE_RAINBOW_FENCED_DIVS))
      {
         rainbowMode = docUpdateSentinel_.getBoolProperty(TextEditingTarget.USE_RAINBOW_FENCED_DIVS, rainbowMode);
      }
      editor_.setRainbowFencedDivs(rainbowMode);
      commands_.toggleRainbowFencedDivs().setChecked(rainbowMode);
   }

   private void syncDetectMissingPackagesMode()
   {
      boolean disabled =
            docUpdateSentinel_.hasProperty(DISABLE_DEPENDENCY_DISCOVERY) &&
            StringUtil.equals(
                  docUpdateSentinel_.getProperty(DISABLE_DEPENDENCY_DISCOVERY), "1");
      commands_.toggleDetectMissingPackages().setChecked(!disabled);
   }

   private void onUserSwitchingToVisualMode()
   {
      target_.onUserSwitchingToVisualMode();
   }

   private final TextEditingTarget target_;
   private final DocUpdateSentinel docUpdateSentinel_;
   private final Commands commands_;
   @SuppressWarnings("unused")
   private final EventBus events_;
   private final UserPrefs userPrefs_;
   private final List<HandlerRegistration> releaseOnDismiss_;
   private final UserState userState_;
   private final Session session_;
   private final FileTypeRegistry fileTypeRegistry_;
   private final DocDisplay editor_;
   private final ShinyViewerTypePopupMenu shinyViewerMenu_;
   private final ShinyTestPopupMenu shinyTestMenu_;
   private final PlumberViewerTypePopupMenu plumberViewerMenu_;
   private SourceColumn column_;
   private String extendedType_;
   private String publishPath_;
   private CheckBox sourceOnSave_;
   private TextEditorContainer editorContainer_;
   private DockLayoutPanel editorPanel_;
   private NotifyingSplitLayoutPanel splitPanel_;
   // the live editor below its header, while the side-by-side diff is up
   private DockLayoutPanel liveDiffPanel_;
   private Widget liveDiffHeader_;
   private int liveDiffHeaderHeight_ = 0;
   private AceEditor splitEditor_;
   private GitDiffSplitWidget diffSplitWidget_;
   private final ArrayList<HandlerRegistration> splitEditorRegistrations_ = new ArrayList<>();
   private String splitState_ = TextEditingTarget.EDITOR_SPLIT_NONE;
   private String desiredSplitState_ = null;
   private boolean splitEditorFocusedLast_ = false;
   private boolean diffSplitFocusedLast_ = false;
   private static final int SPLITTER_SIZE = 7;
   private DocumentOutlineWidget docOutlineWidget_;
   private PanelWithToolbars panel_;
   private Toolbar toolbar_;
   private MarkdownToolbar markdownToolbar_;
   private InfoBar warningBar_;
   private final TextEditingTargetFindReplace findReplace_;
   private ToolbarButton visualModeFindReplaceButton_;
   private ToolbarButton findReplaceButton_;
   private ToolbarMenuButton codeTransform_;
   private ToolbarButton compilePdfButton_;
   private ToolbarButton previewHTMLButton_;
   private ToolbarButton knitDocumentButton_;
   private ToolbarButton quartoRenderButton_;
   private ToolbarMenuButton insertChunkMenu_;
   private ToolbarButton insertChunkButton_;
   private ToolbarButton goToPrevButton_;
   private ToolbarButton goToNextButton_;
   private ToolbarButton runButton_;
   private ToolbarButton runLastButton_;
   private ToolbarButton sourceButton_;
   private ToolbarButton previewJsButton_;
   private ToolbarButton previewSqlButton_;
   private ToolbarButton testThatButton_;
   private ToolbarButton testShinyButton_;
   private ToolbarButton compareTestButton_;
   private ToolbarMenuButton sourceMenuButton_;
   private UserPrefMenuItem<Boolean> runSetupChunkOptionMenu_;
   private ToolbarMenuButton chunksButton_;
   private ToolbarMenuButton shinyLaunchButton_;
   private ToolbarMenuButton plumberLaunchButton_;
   private ToolbarMenuButton rmdOptionsButton_;
   private LatchingToolbarButton toggleDocOutlineButton_;
   private LatchingToolbarButton toggleVisualModeOutlineButton_;
   private ToolbarMenuButton splitEditorButton_;
   private SourceAppCommand diffSplitCommand_;
   private LatchingToolbarButton diffSplitButton_;
   // the width gate shared by the split editor and diff toggle buttons
   private boolean toolbarFitsSplitButtons_ = true;
   private static final int LAST_TOOLBAR_STEP = 8;
   private CheckBox showWhitespaceCharactersCheckbox_;
   private ToolbarPopupMenuButton rmdFormatButton_;
   private ToolbarPopupMenuButton runDocumentMenuButton_;
   private RSConnectPublishButton publishButton_;
   private MenuItem rmdViewerPaneMenuItem_;
   private MenuItem rmdViewerWindowMenuItem_;
   private MenuItem rmdViewerNoPreviewMenuItem_;
   private HandlerManager handlerManager_;

   private Widget texSeparatorWidget_;
   private ToolbarButton texToolbarButton_;
   private Widget notebookSeparatorWidget_;
   private ToolbarButton notebookToolbarButton_;
   private Label srcOnSaveLabel_;

   private String shinyAppState_ = ShinyApplicationParams.STATE_STOPPED;
   private String plumberAPIState_ = PlumberAPIParams.STATE_STOPPED;
   private String sourceCommandText_ = constants_.source();
   private String knitCommandText_ = constants_.knit();
   private String quartoCommandText_ = constants_.render();
   private String previewCommandText_ = constants_.preview();

  
}
