/*
 * PaneManager.java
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
package org.rstudio.studio.client.workbench.ui;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;

import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.JsArrayUtil;
import org.rstudio.core.client.MathUtil;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.Triad;
import org.rstudio.core.client.a11y.A11y;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.command.ShortcutManager;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.events.EnsureVisibleEvent;
import org.rstudio.core.client.events.ManageLayoutCommandsEvent;
import org.rstudio.core.client.events.WindowEnsureVisibleEvent;
import org.rstudio.core.client.events.WindowStateChangeEvent;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.layout.DualWindowLayoutPanel;
import org.rstudio.core.client.layout.LogicalWindow;
import org.rstudio.core.client.layout.WindowState;
import org.rstudio.core.client.theme.MinimizedModuleTabLayoutPanel;
import org.rstudio.core.client.theme.MinimizedWindowFrame;
import org.rstudio.core.client.theme.PrimaryWindowFrame;
import org.rstudio.core.client.theme.WindowFrame;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.core.client.widget.ToolbarButton;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.events.ZoomPaneEvent;
import org.rstudio.studio.client.workbench.model.ClientState;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.helper.IntStateValue;
import org.rstudio.studio.client.workbench.model.helper.JSObjectStateValue;
import org.rstudio.studio.client.workbench.prefs.events.UserPrefsChangedEvent;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefsAccessor;
import org.rstudio.studio.client.workbench.prefs.views.PaneLayoutPreferencesPane;
import org.rstudio.studio.client.workbench.views.chat.PaiUtil;
import org.rstudio.studio.client.workbench.views.chat.events.ChatPaneActiveEvent;
import org.rstudio.studio.client.projects.ui.prefs.events.ProjectOptionsChangedEvent;
import org.rstudio.studio.client.workbench.views.console.ConsoleInterpreterVersion;
import org.rstudio.studio.client.workbench.views.console.ConsolePane;
import org.rstudio.studio.client.workbench.views.output.find.FindOutputTab;
import org.rstudio.studio.client.workbench.views.output.markers.MarkersOutputTab;
import org.rstudio.studio.client.workbench.views.source.Source;
import org.rstudio.studio.client.workbench.views.source.SourceColumn;
import org.rstudio.studio.client.workbench.views.source.SourceColumnManager;
import org.rstudio.studio.client.workbench.views.source.SourceColumnManager.ColumnName;
import org.rstudio.studio.client.workbench.views.source.SourceWindowManager;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTarget;
import org.rstudio.studio.client.workbench.views.source.model.SourceDocument;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.layout.client.Layout.AnimationCallback;
import com.google.gwt.layout.client.Layout.Layer;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.Window;
import com.google.gwt.user.client.ui.SplitterResizedEvent;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;
import com.google.inject.Provider;
import com.google.inject.Singleton;
import com.google.inject.name.Named;

import elemental2.dom.DomGlobal;

@Singleton
public class PaneManager
{
   public interface Binder extends CommandBinder<Commands, PaneManager> {}

   public enum Tab {
      History, Files, Plots, Packages, Help, VCS, Tutorial, Build, Connections,
      Presentation, Presentations, Environment, Viewer, Source, Console, SourceColumn, Chat
   }

   public static final String LEFT_COLUMN = "left";
   public static final String RIGHT_COLUMN = "right";
   public static final String SIDEBAR_COLUMN = "sidebar";

   class SelectedTabStateValue extends IntStateValue
   {
      SelectedTabStateValue(String name,
                            WorkbenchTabPanel tabPanel)
      {
         super("workbench-pane", name, ClientState.PROJECT_PERSISTENT,
               session_.getSessionInfo().getClientState(), true);
         tabPanel_ = tabPanel;
         finishInit(session_.getSessionInfo().getClientState());
      }

      /**
       * Point this state value at a replacement panel. A ClientStateValue
       * registers permanently on the event bus, so a panel that is recreated
       * (the sidebar) must reuse its instance rather than make another one.
       */
      void setTabPanel(WorkbenchTabPanel tabPanel)
      {
         tabPanel_ = tabPanel;
      }

      @Override
      protected void onInit(Integer value)
      {
         if (value != null && tabPanel_.getWidgetCount() > 0)
         {
            tabPanel_.selectTab(value);

            // Seed the fallback from the applied (clamped) selection, so a
            // panel disposed before the first client-state save still
            // persists this restored tab rather than -1.
            lastSelected_ = tabPanel_.getSelectedIndex();
         }
      }

      @Override
      protected Integer getValue()
      {
         // A disposed or empty panel reports -1 -- e.g. the sidebar's panel
         // is cleared while the sidebar is hidden. Keep persisting the last
         // real selection instead, so a reload in that window does not lose
         // the remembered tab (#18448).
         int selected = tabPanel_.getSelectedIndex();
         if (selected >= 0)
            lastSelected_ = selected;
         return lastSelected_;
      }

      private WorkbenchTabPanel tabPanel_;
      private int lastSelected_ = -1;
   }

   private class ZoomedTabStateValue extends JSObjectStateValue
   {
      public ZoomedTabStateValue()
      {
         super("workbench-pane", "TabZoom", ClientState.PROJECT_PERSISTENT,
               session_.getSessionInfo().getClientState(), true);
         finishInit(session_.getSessionInfo().getClientState());
      }

      @Override
      protected void onInit(final JsObject value)
      {
         if (value == null)
            return;

         if (!value.hasKey(MAXIMIZED_TAB_KEY))
            return;

         // A persisted zoom cannot come back correctly. MainSplitPanel refuses
         // to restore zoomed column widths (#16688). Replaying the zoom here
         // therefore left PaneManager tracking a zoom that the columns did not
         // show, and a stale zoom re-zooms the next pane that raises itself
         // (#18444).
         //
         // Undo the zoom instead. That includes its quadrant half, which
         // DualWindowLayoutPanel restores from its own persisted EXCLUSIVE or
         // HIDE state. Without that step the zoomed pane's sibling quadrant
         // stays hidden.
         //
         // Time-out action just to ensure all client state is ready.
         final String tabName = value.getString(MAXIMIZED_TAB_KEY);
         new Timer()
         {
            @Override
            public void run()
            {
               LogicalWindow window = null;
               try
               {
                  window = getWindowForTab(Tab.valueOf(tabName));
               }
               catch (Exception e)
               {
                  Debug.logWarning("Could not resolve persisted zoom state " +
                                   "for tab '" + tabName + "': " + e.toString());
               }

               // The quadrant half of the zoom is applied before we get here, so
               // it must be undone even when the tab name did not resolve.
               // Otherwise the zoomed pane's sibling stays hidden for no visible
               // reason. Normalizing every pane is the bounded fallback. It
               // costs a minimized empty tabset nothing, because
               // restorePaneStateToDefault keeps those minimized.
               if (window != null)
                  window.onWindowStateChange(
                        new WindowStateChangeEvent(WindowState.NORMAL, true));
               else
                  restorePaneStateToDefault();

               // Normalizing quadrants reveals a source window that is hidden
               // because it holds no documents. Re-assert that rule.
               syncSourceWindowVisibility();

               // Clear the bookkeeping, so the next client-state push also drops
               // the persisted zoom.
               invalidateSavedLayoutState(true);
            }
         }.schedule(200);
      }

      @Override
      protected boolean hasChanged()
      {
         if (lastValue_ == null)
            return true;

         JsObject oldValue = lastValue_;
         JsObject newValue = getValue();

         boolean oldHasKey = oldValue.hasKey(MAXIMIZED_TAB_KEY);
         boolean newHasKey = newValue.hasKey(MAXIMIZED_TAB_KEY);

         if (oldHasKey && newHasKey)
            return !StringUtil.equals(oldValue.getString(MAXIMIZED_TAB_KEY),
                   newValue.getString(MAXIMIZED_TAB_KEY));

         return oldHasKey != newHasKey;
      }

      @Override
      protected JsObject getValue()
      {
         // Record the zoomed tab so that onInit can undo it at startup. Such a
         // zoom cannot come back correctly.
         final JsObject object = JsObject.createJsObject();
         if (maximizedTab_ != null)
            object.setString(MAXIMIZED_TAB_KEY, maximizedTab_.toString());

         lastValue_ = object;
         return object;
      }

      private static final String MAXIMIZED_TAB_KEY = "MaximizedTab";

      private JsObject lastValue_ = null;

   }

   /**
    * The LogicalWindow that owns a tab, or null when the tab has no window.
    * Callers must handle null. Tab.SourceColumn names a quadrant, not a tabset
    * member, so it is never in tabToPanel_. A tab can also be absent while its
    * pane is rebuilt.
    */
   private LogicalWindow getWindowForTab(Tab tab)
   {
      switch (tab)
      {
      case Console: return getConsoleLogicalWindow();
      case Source:  return getSourceLogicalWindow();
      case SourceColumn: return null;
      default:
         WorkbenchTabPanel panel = getOwnerTabPanel(tab);
         return panel == null ? null : panel.getParentWindow();
      }
   }

   @Inject
   public PaneManager(Provider<MainSplitPanel> pSplitPanel,
                      EventBus eventBus,
                      Session session,
                      Binder binder,
                      Commands commands,
                      UserPrefs userPrefs,
                      PaiUtil paiUtil,
                      @Named(CONSOLE_PANE) final Widget consolePane,
                      FileTypeRegistry fileTypeRegistry,
                      Source source,
                      SourceColumnManager sourceColumnManager,
                      @Named(HISTORY_PANE) final WorkbenchTab historyTab,
                      @Named(FILES_PANE) final WorkbenchTab filesTab,
                      @Named(PLOTS_PANE) final WorkbenchTab plotsTab,
                      @Named(PACKAGES_PANE) final WorkbenchTab packagesTab,
                      @Named(HELP_PANE) final WorkbenchTab helpTab,
                      @Named(VCS_PANE) final WorkbenchTab vcsTab,
                      @Named(BUILD_PANE) final WorkbenchTab buildTab,
                      @Named(PRESENTATION_PANE) final WorkbenchTab presentationTab,
                      @Named(PRESENTATIONS_PANE) final WorkbenchTab presentation2Tab,
                      @Named(CONNECTIONS_PANE) final WorkbenchTab connectionsTab,
                      @Named(ENVIRONMENT_PANE) final WorkbenchTab environmentTab,
                      @Named(VIEWER_PANE) final WorkbenchTab viewerTab,
                      @Named(COMPILE_PDF_PANE) final WorkbenchTab compilePdfTab,
                      @Named(SOURCE_CPP_PANE) final WorkbenchTab sourceCppTab,
                      @Named(RMARKDOWN_PANE) final WorkbenchTab renderRmdTab,
                      @Named(DEPLOY_PANE) final WorkbenchTab deployContentTab,
                      @Named(TERMINAL_PANE) final WorkbenchTab terminalTab,
                      @Named(TESTS_PANE) final WorkbenchTab testsTab,
                      @Named(JOBS_PANE) final WorkbenchTab jobsTab,
                      @Named(LAUNCHER_PANE) final WorkbenchTab launcherJobsTab,
                      @Named(DATA_OUTPUT_PANE) final WorkbenchTab dataTab,
                      @Named(TUTORIAL_PANE) final WorkbenchTab tutorialTab,
                      @Named(CHAT_PANE) final WorkbenchTab chatTab,
                      final MarkersOutputTab markersTab,
                      final FindOutputTab findOutputTab,
                      OptionsLoader.Shim optionsLoader,
                      Provider<GlobalDisplay> pGlobalDisplay)
   {
      eventBus_ = eventBus;
      session_ = session;
      commands_ = commands;
      userPrefs_ = userPrefs;
      paiUtil_ = paiUtil;
      consolePane_ = (ConsolePane)consolePane;
      fileTypeRegistry_ = fileTypeRegistry;
      source_ = source;
      sourceColumnManager_ = sourceColumnManager;
      historyTab_ = historyTab;
      filesTab_ = filesTab;
      plotsTab_ = plotsTab;
      packagesTab_ = packagesTab;
      helpTab_ = helpTab;
      vcsTab_ = vcsTab;
      buildTab_ = buildTab;
      presentationTab_ = presentationTab;
      presentation2Tab_ = presentation2Tab;
      connectionsTab_ = connectionsTab;
      environmentTab_ = environmentTab;
      viewerTab_ = viewerTab;
      compilePdfTab_ = compilePdfTab;
      findOutputTab_ = findOutputTab;
      sourceCppTab_ = sourceCppTab;
      renderRmdTab_ = renderRmdTab;
      deployContentTab_ = deployContentTab;
      markersTab_ = markersTab;
      terminalTab_ = terminalTab;
      jobsTab_ = jobsTab;
      launcherJobsTab_ = launcherJobsTab;
      optionsLoader_ = optionsLoader;
      testsTab_ = testsTab;
      dataTab_ = dataTab;
      tutorialTab_ = tutorialTab;
      chatTab_ = chatTab;
      pGlobalDisplay_ = pGlobalDisplay;

      binder.bind(commands, this);
      source_.load();

      PaneConfig config = validateConfig(userPrefs.panes().getValue().cast());
      initPanes(config);
      previousPaneConfig_ = config;

      int splitterSize = 7;

      panes_ = createPanes(config);
      center_ = createSplitWindow(panes_.get(0), panes_.get(1), LEFT_COLUMN, 0.4, splitterSize);
      right_ = createSplitWindow(panes_.get(2), panes_.get(3), RIGHT_COLUMN, 0.6, splitterSize);
      panel_ = pSplitPanel.get();
      panel_.setFocusedColumnCollapsedHandler(this::onFocusedColumnCollapsed);

      // get the widgets for the extra source columns to be displayed
      additionalSourceCount_ = userPrefs_.panes().getValue().getAdditionalSourceColumns();
      if (additionalSourceCount_ != sourceColumnManager_.getSize() - 1)
         syncAdditionalColumnCount(additionalSourceCount_, false /* refreshDisplay */);
      if (additionalSourceCount_ > 0)
      {
         if (userPrefs_.allowSourceColumns().getGlobalValue())
         {
            for (int i = 0; i < sourceColumnManager_.getSize(); i++)
            {
               String name = sourceColumnManager_.get(i).getName();
               String accessibleName = sourceColumnManager_.get(i).getAccessibleName();
               if (!StringUtil.equals(name, SourceColumnManager.MAIN_SOURCE_NAME))
                  leftList_.add(0, createSourceColumnWindow(name, accessibleName));
            }
         }
         else
         {
            sourceColumnManager_.consolidateColumns(0);
            PaneConfig paneConfig = getCurrentConfig();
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
         }
      }
      // Initialize sidebar if configured
      Widget sidebarWidget = null;
      String sidebarLocation = config.getSidebarLocation();
      if (config.getSidebarVisible())
      {
         LogicalWindow sidebarWindow = getSidebarWindow();
         if (sidebarWindow != null)
         {
            // For sidebar, we use just the WindowFrame directly (no vertical split)
            // State already set in initPanes, but ensure it's NORMAL if visible
            if (sidebarWindow.getState() != WindowState.NORMAL)
               sidebarWindow.transitionToState(WindowState.NORMAL);
            sidebarWidget = sidebarWindow.getNormal();
            sidebar_ = sidebarWidget;
         }
         showSidebar(true);
      } else {
         showSidebar(false);
      }
      
      panel_.initialize(leftList_, center_, right_, sidebarWidget, sidebarLocation);

      syncSourceWindowVisibility();

      source_.loadDisplay();
      
      userPrefs.panes().addValueChangeHandler(evt ->
      {
         PaneConfig newConfig = validateConfig(evt.getValue().cast());

         // Short-circuit: if the config hasn't actually changed, skip everything.
         if (previousPaneConfig_ != null && previousPaneConfig_.isEqualTo(newConfig))
            return;

         // Short-circuit: if only sidebar visibility changed, skip the full
         // pane layout rebuild (replaceWindows, tab panel clear/repopulate).
         if (previousPaneConfig_ != null &&
             previousPaneConfig_.isOnlySidebarVisibilityChange(newConfig))
         {
            previousPaneConfig_ = newConfig;
            showSidebar(newConfig.getSidebarVisible());
            manageLayoutCommands();
            return;
         }

         boolean sidebarChanged = previousPaneConfig_ == null ||
            !previousPaneConfig_.isSidebarEqualTo(newConfig);
         boolean quadrantsChanged = previousPaneConfig_ == null ||
            !JsArrayUtil.jsArrayStringEqual(
               previousPaneConfig_.getQuadrants(), newConfig.getQuadrants());
         previousPaneConfig_ = newConfig;

         // A zoom would stay on the column while the zoomed pane leaves it.
         if (quadrantsChanged)
            endZoomBeforeRelayout();

         ArrayList<LogicalWindow> newPanes = createPanes(newConfig);
         panes_ = newPanes;
         center_.replaceWindows(newPanes.get(0), newPanes.get(1));
         right_.replaceWindows(newPanes.get(2), newPanes.get(3));

         tabs1_ = tabNamesToTabs(newConfig.getTabSet1());
         tabs2_ = tabNamesToTabs(newConfig.getTabSet2());

         WindowState oldTabSet1State = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1).getState();
         WindowState oldTabSet2State = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2).getState();
         WindowState tabSet1State = setWindowStateOnTabChange(panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1),
         tabSet1TabPanel_, tabs1_);
         WindowState tabSet2State = setWindowStateOnTabChange(panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2),
            tabSet2TabPanel_, tabs2_);

         // Additional checks when tab set panes are in the same column and either has had a
         // state change
         if (getCurrentConfig().getTabSet1Left() == getCurrentConfig().getTabSet2Left() &&
             (oldTabSet1State != tabSet1State || oldTabSet2State != tabSet2State))
         {
            if (tabSet1State == WindowState.MINIMIZE &&
                tabSet2State == WindowState.MINIMIZE)
            {
               double rightTargetSize = 0.0;
               if (getCurrentConfig().getTabSet1Left())
                  rightTargetSize = right_.getOffsetWidth() + center_.getOffsetWidth();
               resizeHorizontally(rightTargetSize, panel_.getLeftWidgetSizes());
            }
            else if (center_.getOffsetWidth() == 0 || right_.getOffsetWidth() == 0)
               resizeHorizontally(panel_.getDefaultSplitterWidth(), panel_.getLeftWidgetSizes());
         }

         // This remembers the sidebar's selected tab, so do it before a tab
         // moves to another panel, which shifts the selected index.
         if (sidebarChanged)
            disposeSidebarPanel(getSidebarWindow());

         populateTabPanel(tabs1_, tabSet1TabPanel_, tabSet1MinPanel_);
         populateTabPanel(tabs2_, tabSet2TabPanel_, tabSet2MinPanel_);
         hiddenTabs_ = tabNamesToTabs(newConfig.getHiddenTabSet());
         populateTabPanel(hiddenTabs_, hiddenTabSetTabPanel_, hiddenTabSetMinPanel_);

         // manage sidebar; recreating one that hasn't changed would reload
         // what its tabs show
         if (newConfig.getSidebarVisible() && sidebar_ != null && sidebarChanged)
            refreshSidebar();
         else
            showSidebar(newConfig.getSidebarVisible());
         if (!newConfig.getSidebarVisible())
            updateHiddenSidebar(newConfig);

         // manage source column commands
         boolean visible = userPrefs.allowSourceColumns().getValue() &&
            (userPrefs.panes().getValue().getAdditionalSourceColumns() < MAX_COLUMN_COUNT);

         commands_.newSourceColumn().setVisible(visible);
         commands_.openSourceDocNewColumn().setVisible(visible);

         manageLayoutCommands();
         manageChatCommands();
      });

      eventBus_.addHandler(ZoomPaneEvent.TYPE, event ->
      {
         String pane = event.getPane();
         LogicalWindow window = panesByName_.get(pane);
         assert window != null :
            "No pane with name '" + pane + "'";

         toggleWindowZoom(window, tabForName(event.getTab()));
      });

      eventBus_.addHandler(WindowEnsureVisibleEvent.TYPE, event ->
      {
         final LogicalWindow window = getLogicalWindow(event.getWindowFrame());
         if (window == null)
            return;

         // If we're currently zooming a pane, and we're now ensuring
         // a separate window is visible (e.g. a pane raising itself),
         // then transfer zoom to that window.
         // BUT: don't transfer zoom to an empty source window, as that corrupts the zoom state
         if (maximizedWindow_ != null && !maximizedWindow_.equals(window))
         {
            // Check if the target window is an empty source window
            if (sourceLogicalWindows_.contains(window))
            {
               int sourceIndex = sourceLogicalWindows_.indexOf(window);
               int tabCount = sourceColumnManager_.get(sourceIndex).getTabCount();
               if (tabCount == 0)
               {
                  return;
               }
            }

            fullyMaximizeWindow(window, lastSelectedTab_);
            return;
         }

         reopenCollapsedColumn(window, lastSelectedTab_, true);
      });

      eventBus_.addHandler(
            ManageLayoutCommandsEvent.TYPE,
            event -> manageLayoutCommands());

      eventBus.addHandler(UserPrefsChangedEvent.TYPE, new UserPrefsChangedEvent.Handler()
      {
         @Override
         public void onUserPrefsChanged(UserPrefsChangedEvent e)
         {
            if (!userPrefs_.showPanelFocusRectangle().getValue())
            {
               clearFocusIndicator();
            }
         }
      });

      // highlight pane containing keyboard focus
      DomGlobal.document.addEventListener("focusin", (Event) ->
      {
         if (!userPrefs_.showPanelFocusRectangle().getValue())
         {
            clearFocusIndicator();
            return;
         }

         Element activeEl = DomUtils.getActiveElement();
         if (activeEl == null)
         {
            clearFocusIndicator();
            return;
         }

         LogicalWindow activeWindow = getParentLogicalWindow(activeEl);
         if (activeWindow == lastFocusedWindow_)
            return;
         if (activeWindow == null)
         {
            clearFocusIndicator();
            return;
         }

         if (lastFocusedWindow_ != null)
            lastFocusedWindow_.showWindowFocusIndicator(false);
         lastFocusedWindow_ = activeWindow;
         activeWindow.showWindowFocusIndicator(true);
      });

      // Re-evaluate chat command visibility when the chat provider changes
      userPrefs.chatProvider().addValueChangeHandler(event -> manageChatCommands());
      eventBus.addHandler(ProjectOptionsChangedEvent.TYPE, event ->
      {
         paiUtil_.updateProjectOptions(event.getData().getAssistantOptions());
         manageChatCommands();
      });

      manageLayoutCommands();
      manageChatCommands();

      new ZoomedTabStateValue();

      // Fire initial chat pane state so the toolbar button latches correctly
      // on startup. Deferred so all event handlers are registered first.
      Scheduler.get().scheduleDeferred(() ->
            eventBus_.fireEvent(new ChatPaneActiveEvent(isChatActivatedInSidebar())));
   }

   /**
    * The quadrants, the sidebar while it is shown, and the source columns. A
    * hidden sidebar's window is left out: one hidden since page load is in
    * HIDE, with no widget to zoom or focus.
    */
   private ArrayList<LogicalWindow> getAllWindows()
   {
      ArrayList<LogicalWindow> windows = new ArrayList<>(panes_);
      if (sidebar_ != null && getSidebarWindow() != null)
         windows.add(getSidebarWindow());
      windows.addAll(sourceLogicalWindows_);
      return windows;
   }

   LogicalWindow getLogicalWindow(WindowFrame frame)
   {
      for (LogicalWindow window : getAllWindows())
         if (window.getNormal() == frame)
            return window;

      return null;
   }

   LogicalWindow getParentLogicalWindow(Element el)
   {
      LogicalWindow targetWindow = null;
      ArrayList<LogicalWindow> windowList = getAllWindows();

      while (el != null && targetWindow == null)
      {
         el = el.getParentElement();
         for (LogicalWindow window : windowList)
         {
            Widget activeWidget;
            if (window.getState() != null)
               activeWidget = window.getActiveWidget();
            else
               activeWidget = window.getNormal();
            if (activeWidget == null)
               continue;

            Element activeEl = activeWidget.getElement();
            if (el.equals(activeEl))
            {
               targetWindow = window;
               break;
            }
         }
      }
      return targetWindow;
   }

   public LogicalWindow getActiveLogicalWindow()
   {
      Element activeEl = DomUtils.getActiveElement();
      return getParentLogicalWindow(activeEl);
   }

   @Handler
   public void onActivateConsolePane()
   {
      // Ensure that the console window is activated
      LogicalWindow consoleWindow = getConsoleLogicalWindow();
      if (consoleWindow.getState().equals(WindowState.MINIMIZE))
      {
         WindowStateChangeEvent event =
               new WindowStateChangeEvent(WindowState.NORMAL);
         consoleWindow.onWindowStateChange(event);
      }
      consoleWindow.clearAutoRaisedFromMinimize();

      // The console tab panel is initialized lazily -- while a console
      // pane will always be available, the owning tab panel will only
      // be constructed once a neighbor (e.g. the Terminal) has been
      // created.
      if (consoleTabPanel_.isEmpty())
      {
         consolePane_.focus();
      }
      else
      {
         LogicalWindow activeWindow = getActiveLogicalWindow();
         if (consoleWindow.equals(activeWindow))
         {
            consoleTabPanel_.selectNextTab();
         }
         else
         {
            consoleTabPanel_.selectTab(consoleTabPanel_.getSelectedIndex());
         }
      }
   }

   @Handler
   public void onLayoutZoomConsolePane()
   {
      if (consoleTabPanel_.isEmpty())
         consolePane_.focus();
      else
         consoleTabPanel_.selectTab(consoleTabPanel_.getSelectedIndex());

      eventBus_.fireEvent(new ZoomPaneEvent(PaneManager.CONSOLE_PANE));
   }

   @Handler
   public void onLayoutZoomCurrentPane()
   {
      LogicalWindow activeWindow = getActiveLogicalWindow();
      if (activeWindow == null)
         return;
      toggleWindowZoom(activeWindow, null);
   }

   @Handler
   public void onLayoutEndZoom()
   {
      restoreLayout();
   }

   /**
    * End any active pane/window or column zoom, restoring the default layout;
    * no-op when nothing is zoomed. Runs {@code onComplete} once the restore has
    * settled (after the relayout animation completes), or immediately when
    * nothing was zoomed.
    *
    * Exposed for the automation bridge (window.rstudio.layout.reset). The
    * worker-scoped automation session means a test that zooms a pane and fails
    * before toggling it back leaves the layout maximized, squeezing the other
    * panes to near-zero so the next test can't reach its targets. The guard
    * matters because restoreLayout() resets column widths to default when no
    * zoom is tracked, so firing it unconditionally would clobber any custom
    * widths a non-zoomed test set up. Pane/window zoom is tracked by
    * maximizedWindow_ / maximizedTab_; column zoom is reflected by
    * getZoomedColumn().
    *
    * Quadrants can also be maximized without PaneManager's zoom tracking ever
    * knowing: the pane-header min/max buttons and EnsureHeightEvent.MAXIMIZED
    * (fired e.g. when an R Notebook preview opens in the Viewer) reach the
    * WindowFrame state machine in DualWindowLayoutPanel while no zoom is
    * tracked, and that state persists across sessions via client state
    * (windowlayoutstate). So
    * when no tracked zoom is active, restore any MAXIMIZE-state quadrant to
    * NORMAL -- which also restores its MINIMIZE-state sibling (see
    * DualWindowLayoutPanel.WindowStateChangeManager). HIDE/EXCLUSIVE pairs are
    * left alone; they encode the empty-source-pane layout owned by the
    * source-document count logic.
    *
    * The onComplete callback lets the bridge expose a Promise that resolves
    * only once the relayout has finished -- the relayout flushes on a later
    * animation frame (panel_.animate) even under reduced_motion, so a
    * fire-and-forget reset would otherwise return before the panes settle.
    */
   public void endZoomIfActive(Command onComplete)
   {
      if (maximizedWindow_ != null ||
          maximizedTab_ != null ||
          getZoomedColumn() != null)
      {
         restoreLayout(onComplete);
         return;
      }

      boolean restored = false;
      for (LogicalWindow window : panes_)
      {
         if (window.getState() == WindowState.MAXIMIZE)
         {
            window.onWindowStateChange(
                  new WindowStateChangeEvent(WindowState.NORMAL, true));
            restored = true;
         }
      }

      if (onComplete != null)
      {
         // The DualWindowLayoutPanel defers its relayout (and the client
         // state persist) to a scheduled command, so chain the callback
         // behind that rather than firing it synchronously.
         if (restored)
            Scheduler.get().scheduleDeferred(onComplete::execute);
         else
            onComplete.execute();
      }
   }

   /**
    * End any tracked zoom -- pane/window or column -- through restoreLayout();
    * no-op when nothing is tracked. For routes that lay the columns out again
    * outside the zoom machinery (sidebar visibility changes, adding a source
    * column). Any such route must end an active zoom first: bookkeeping that
    * outlives the drawn zoom re-zooms the next pane that raises itself
    * (#18444, #18448).
    *
    * "Tracked" means the zoom bookkeeping, not getZoomedColumn(): that method
    * reads widths, so a splitter dragged to the edge by hand looks the same
    * as a zoom command, and restoring would clobber the custom widths the
    * user chose. widgetSizePriorToZoom_ is recorded by every zoom command
    * (zoomColumn and fullyMaximizeWindow) and by nothing else, so it also
    * covers the column zooms getZoomedColumn() misreads -- with the sidebar
    * visible, collapsed columns hold 1px rather than 0.
    *
    * Ending a tracked zoom resets the quadrant states: restoreLayout() runs
    * restorePaneStateToDefault, which returns every non-empty quadrant to
    * NORMAL -- an untracked MAXIMIZE-state quadrant included. That is true of
    * endZoomIfActive too. The difference is what the two do when no zoom is
    * tracked: endZoomIfActive still hunts down MAXIMIZE-state quadrants and
    * restores them, while this is a strict no-op.
    */
   private boolean isZoomTracked()
   {
      return maximizedWindow_ != null || maximizedTab_ != null || widgetSizePriorToZoom_ >= 0;
   }

   private void endZoomBeforeRelayout()
   {
      endZoomBeforeRelayout(null);
   }

   /**
    * As endZoomBeforeRelayout(), then run onComplete: once the restored layout
    * has settled, or at once when no zoom is tracked.
    */
   private void endZoomBeforeRelayout(Command onComplete)
   {
      if (isZoomTracked())
      {
         restoreLayout(onComplete);
      }
      else if (onComplete != null)
      {
         onComplete.execute();
      }
   }

   @Handler
   public void onLayoutConsoleOnLeft()
   {
      if (!commands_.layoutConsoleOnLeft().isChecked())
      {
         PaneConfig paneConfig = getCurrentConfig();
         int consoleTargetIndex = paneConfig.getConsoleLeftOnTop() ? 0 : 1;
         swapConsolePane(paneConfig, consoleTargetIndex);
      }
   }

   @Handler
   public void onLayoutConsoleOnRight()
   {
      if (!commands_.layoutConsoleOnRight().isChecked())
      {
         PaneConfig paneConfig = getCurrentConfig();
         int consoleTargetIndex = paneConfig.getConsoleRightOnTop() ? 2 : 3;
         swapConsolePane(paneConfig, consoleTargetIndex);
      }
   }

   // The following commands need to be updated to fit the new layout with additional source
   // columns. The mismatched names/actions are temporarily intentional until this is handled.
   @Handler
   public void onFocusLeftSeparator()
   {
      center_.focusSplitter();
   }

   @Handler
   public void onFocusRightSeparator()
   {
      right_.focusSplitter();
   }

   @Handler
   public void onFocusCenterSeparator()
   {
      panel_.focusSplitter(right_);
   }

   @Handler
   public void onFocusSourceColumnSeparator()
   {
      LogicalWindow window = getParentLogicalWindow(sourceColumnManager_.getActiveElement());
      if (window == null ||
          window.getNormal() == null ||
          !window.getNormal().getName().contains(SourceColumnManager.COLUMN_PREFIX))
      {
         Debug.logWarning("Attempted focusSourceColumnSeparator when source column not active.");
         return;
      }
      panel_.focusSplitter(window.getNormal());
   }

   @Handler
   public void onFocusSidebarSeparator()
   {
      panel_.focusSplitter(sidebar_);
   }

   @Handler
   public void onFocusNextPane()
   {
      focusAdjacentWindow(false /* before */);
   }

   @Handler
   public void onFocusPreviousPane()
   {
      focusAdjacentWindow(true /* before */);
   }

   @Handler
   public void onNewSourceColumn()
   {
      if (validateNewColumnRequest())
         createAndDisplaySourceColumn();
   }

   @Handler
   public void onOpenSourceDocNewColumn()
   {
      if (validateNewColumnRequest())
      {
         // addLeftWidget rebuilds the split panel and re-applies persisted or
         // default column widths, undrawing any active zoom (#18448).
         endZoomBeforeRelayout();

         ColumnName name = createSourceColumn();
         SourceColumn column = sourceColumnManager_.getByName(name.getName());
         column.incrementNewTabPending();
         panel_.addLeftWidget(
            createSourceColumnWindow(name.getName(),
               name.getAccessibleName()));
         sourceColumnManager_.setActive(column);
         Command onCancelled = () ->
         {
            column.decrementNewTabPending();
            closeSourceWindow(name.getName());
         };
         Command onCompleted = () -> column.decrementNewTabPending();
         source_.openSourceDoc(onCancelled, onCompleted);
      }
   }

   public void openFileInNewColumn(FileSystemItem targetFile, Command onOpen)
   {
      if (targetFile != null && validateNewColumnRequest())
      {
         // addLeftWidget rebuilds the split panel and re-applies persisted or
         // default column widths, undrawing any active zoom (#18448).
         endZoomBeforeRelayout();

         ColumnName name = createSourceColumn();
         SourceColumn column = sourceColumnManager_.getByName(name.getName());
         column.incrementNewTabPending();
         panel_.addLeftWidget(
               createSourceColumnWindow(
                  name.getName(),
                  name.getAccessibleName()
                  )
               );
         sourceColumnManager_.openFile(
               targetFile, 
               fileTypeRegistry_.getTextTypeForFile(targetFile),
               column,
               new CommandWithArg<EditingTarget>() 
                  {
                     @Override
                     public void execute(EditingTarget target)
                     {
                        column.decrementNewTabPending();
                        if (onOpen != null) 
                           onOpen.execute();
                     }
                  });
      }
   }

   public void openFileInNewColumn(FileSystemItem targetFile) 
   {
      openFileInNewColumn(targetFile, null);
   }

   private boolean validateNewColumnRequest()
   {
      if (additionalSourceCount_ >= MAX_COLUMN_COUNT)
      {
         pGlobalDisplay_.get().showMessage(GlobalDisplay.MSG_INFO, constants_.cannotAddColumnText(),
            constants_.cannotAddMoreColumnsText(MAX_COLUMN_COUNT));
         return false;
      }
      return true;
   }

   /**
    * The panes Focus Next/Previous Pane cycles through: the quadrants, then the
    * sidebar unless it is hidden or shut by a zoom or splitter drag.
    */
   private ArrayList<LogicalWindow> getFocusCycle()
   {
      ArrayList<LogicalWindow> cycle = new ArrayList<>(panes_);
      LogicalWindow sidebarWindow = getSidebarWindow();
      if (sidebar_ != null && sidebarWindow != null && !panel_.isSidebarCollapsed())
         cycle.add(sidebarWindow);
      return cycle;
   }

   private String getAdjacentWindow(LogicalWindow window, boolean before)
   {
      if (window.getNormal() == null)
         return "";

      String name = window.getNormal().getName();
      ArrayList<LogicalWindow> panes = getFocusCycle();
      int lastIndex = panes.size() - 1;

      // if we're the last (!before or first (before) window in the display, wrap around to the
      // front
      if (!before && window == panes.get(lastIndex))
         return getFocusCycleEnd(panes, false /* before */);
      else if (before)
      {
         if ((additionalSourceCount_ > 0 &&
            StringUtil.equals(name, sourceColumnManager_.getLeftColumnName())) ||
            (additionalSourceCount_ == 0 && window == panes.get(0)))
            return getFocusCycleEnd(panes, true /* before */);
         else if (window == panes.get(0))
            return sourceColumnManager_.get(1).getName();
      }

      // source columns have special handling
      if (sourceColumnManager_.getByName(name) != null &&
         !StringUtil.equals(name, SourceColumnManager.MAIN_SOURCE_NAME))
      {
         if (before)
            return sourceColumnManager_.getPreviousColumnName();
         else
         {
            String nextName = sourceColumnManager_.getNextColumnName();
            if (!StringUtil.equals(nextName, SourceColumnManager.MAIN_SOURCE_NAME))
               return nextName;
            return panes.get(0).getNormal().getName();
         }
      }

      for (int i = 0; i < panes.size(); i++)
      {
         if (window.equals(panes.get(i)))
         {
            if (before)
               return panes.get(i - 1).getNormal().getName();
            return panes.get(i + 1).getNormal().getName();
         }
      }

      Debug.log("Couldn't locate adjacent pane for " + name);
      return "";
   }

   private WindowState setWindowStateOnTabChange(LogicalWindow window, WorkbenchTabPanel tabPanel,
                                                 ArrayList<Tab> tabs)
   {
      WindowState newState = window.getState();
      if (tabs.isEmpty() && window.getState() != WindowState.MINIMIZE)
         newState = WindowState.MINIMIZE;
      else if (tabs.size() == 1 && tabs.get(0) == Tab.Presentation)
      {
         if (!session_.getSessionInfo().getPresentationState().isActive() &&
             window.getState() != WindowState.MINIMIZE)
            newState = WindowState.MINIMIZE;
      }
      else if (tabPanel.isEmpty() && !tabs.isEmpty())
         newState = WindowState.NORMAL;

      if (newState != window.getState())
         window.onWindowStateChange(new WindowStateChangeEvent(newState));
      return newState;
   }

   @SuppressWarnings("rawtypes")
   private void focusWindow(String name)
   {
      if (StringUtil.isNullOrEmpty(name))
         return;

      // activate next pane
      if (name.contains(SourceColumnManager.COLUMN_PREFIX))
         sourceColumnManager_.activateColumn(name, null);
      else if (StringUtil.equals(UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR, name))
         focusPane(panesByName_.get(name));
      else
      {
         WorkbenchTab selected;
         if (StringUtil.equals(PaneManager.CONSOLE_PANE, name))
         {
            selected = consoleTabPanel_.getSelectedIndex() >= 0 ?
               consoleTabPanel_.getSelectedTab() :
               null;

            // Special handling for Console; Console does not have a WorkbenchTab when there are
            // no other Console tabs open on start up and none have been added.
            if (selected == null || selected == consolePane_)
            {
               commands_.activateConsole().execute();
               return;
            }

            // Raise the pane as a tab asking to be seen does -- out of minimized,
            // or taking over a zoom -- but don't select the tab again: that reruns
            // its onSelected(), and Terminal's starts a shell when none is open.
            LogicalWindow consoleWindow = getConsoleLogicalWindow();
            consoleWindow.getNormal().onEnsureVisible(new EnsureVisibleEvent(false));
            consoleWindow.clearAutoRaisedFromMinimize();
         }
         else
         {
            if (StringUtil.equals(UserPrefsAccessor.Panes.QUADRANTS_TABSET1, name))
               selected = tabSet1TabPanel_.getSelectedTab();
            else
               selected = tabSet2TabPanel_.getSelectedTab();
            activateTab(wbTabToTab_.get(selected));
            if (selected instanceof DelayLoadWorkbenchTab)
               ((DelayLoadWorkbenchTab)selected).ensureVisible(true);
         }
         selected.setFocus();
      }
   }

   /**
    * Where the focus cycle wraps to, and where it starts when no pane has focus.
    * Forward, that's the first pane in the cycle, or the leftmost source column
    * when extra columns are open, since those sit before the first pane.
    * Backward (before), it's the last pane in the cycle.
    */
   private String getFocusCycleEnd(ArrayList<LogicalWindow> panes, boolean before)
   {
      if (before)
         return panes.get(panes.size() - 1).getNormal().getName();
      return additionalSourceCount_ > 0 ? sourceColumnManager_.getLeftColumnName() :
         panes.get(0).getNormal().getName();
   }

   private void focusAdjacentWindow(boolean before)
   {
      // Focus can be outside every pane, such as on the page body or in the
      // main toolbar. Enter the cycle at an end.
      LogicalWindow currentFocus = getActiveLogicalWindow();
      String adjacent = currentFocus == null ?
         getFocusCycleEnd(getFocusCycle(), before) :
         getAdjacentWindow(currentFocus, before);

      while (isEmptyPane(adjacent))
         adjacent = getAdjacentWindow(panesByName_.get(adjacent), before);

      focusWindow(adjacent);
   }

   /**
    * Whether the focus cycle passes over a pane with nothing to focus. Focusing
    * an empty main Source pane would open a document (#19193). Extra columns
    * are empty only while loading, and stepping past one goes by the active
    * column, which could return that same column forever.
    */
   private boolean isEmptyPane(String name)
   {
      if (StringUtil.equals(UserPrefsAccessor.Panes.QUADRANTS_TABSET1, name))
         return tabSet1TabPanel_.isEmpty();
      if (StringUtil.equals(UserPrefsAccessor.Panes.QUADRANTS_TABSET2, name))
         return tabSet2TabPanel_.isEmpty();
      if (StringUtil.equals(SourceColumnManager.MAIN_SOURCE_NAME, name))
         return sourceColumnManager_.isEmpty(name);
      return false;
   }

   private void swapConsolePane(PaneConfig paneConfig, int consoleTargetIndex)
   {
      int consoleCurrentIndex = paneConfig.getConsoleIndex();
      if (consoleCurrentIndex != consoleTargetIndex)
      {
         JsArrayString panes = JsArrayUtil.copy(paneConfig.getQuadrants());
         panes.set(consoleCurrentIndex, panes.get(consoleTargetIndex));
         panes.set(consoleTargetIndex, PaneManager.CONSOLE_PANE);
         userPrefs_.panes().setGlobalValue(PaneConfig.create(
            panes,
            paneConfig.getTabSet1(),
            paneConfig.getTabSet2(),
            paneConfig.getHiddenTabSet(),
            paneConfig.getConsoleLeftOnTop(),
            paneConfig.getConsoleRightOnTop(),
            sourceColumnManager_.getSize() - 1,
            paneConfig.getSidebar(),
            paneConfig.getSidebarVisible(),
            paneConfig.getSidebarLocation()).cast());
         userPrefs_.writeUserPrefs();
      }
   }

   @Handler
   public void onPaneLayout()
   {
      optionsLoader_.showOptions(PaneLayoutPreferencesPane.class, true);
   }
   
   public void setSidebarPref(boolean showSidebar)
   {
      PaneConfig paneConfig = getCurrentConfig();

      if (showSidebar == paneConfig.getSidebarVisible())
         return;

      // Update the preference
      userPrefs_.panes().setGlobalValue(PaneConfig.create(
         JsArrayUtil.copy(paneConfig.getQuadrants()),
         paneConfig.getTabSet1(),
         paneConfig.getTabSet2(),
         paneConfig.getHiddenTabSet(),
         paneConfig.getConsoleLeftOnTop(),
         paneConfig.getConsoleRightOnTop(),
         paneConfig.getAdditionalSourceColumns(),
         paneConfig.getSidebar(),
         showSidebar,
         paneConfig.getSidebarLocation()));

      userPrefs_.writeUserPrefs();
   }

   @Handler
   public void onToggleSidebar()
   {
      // Toggle the preference value and update UI
      PaneConfig paneConfig = getCurrentConfig();
      boolean newVisibility = !paneConfig.getSidebarVisible();
     
      setSidebarPref(newVisibility);
   }

   @Handler
   public void onToggleSidebarLocation()
   {
      // Toggle the sidebar location between left and right
      PaneConfig paneConfig = getCurrentConfig();
      String currentLocation = paneConfig.getSidebarLocation();
      String newLocation = "left".equals(currentLocation) ? "right" : "left";
      
      // Update the preference
      userPrefs_.panes().setGlobalValue(PaneConfig.create(
         JsArrayUtil.copy(paneConfig.getQuadrants()),
         paneConfig.getTabSet1(),
         paneConfig.getTabSet2(),
         paneConfig.getHiddenTabSet(),
         paneConfig.getConsoleLeftOnTop(),
         paneConfig.getConsoleRightOnTop(),
         paneConfig.getAdditionalSourceColumns(),
         paneConfig.getSidebar(),
         paneConfig.getSidebarVisible(),
         newLocation));
      
      // Persist the preference change
      userPrefs_.writeUserPrefs();
   }

   public void showSidebar(boolean showSidebar)
   {
      boolean visibilityChanging = (showSidebar && sidebar_ == null) ||
                                   (!showSidebar && sidebar_ != null);

      // A sidebar show or hide lays out the columns again, which can undraw an
      // active zoom. On a first show, setSidebarWidget resets the other columns
      // to default widths. On a restore, its deferred center-collapse reclaim
      // can do the same. On a hide, removeSidebarWidget hands the sidebar's
      // width to the center column, so a zoomed sidebar's collapsed siblings
      // stay collapsed with nothing on screen zoomed (#18448). Clear the zoom
      // whenever visibility changes, instead of working out which path fired.
      // The width restore animates. Only the bookkeeping is cleared at once.
      if (visibilityChanging)
         endZoomBeforeRelayout();

      if (showSidebar && sidebar_ == null)
      {
         // Create sidebar configuration
         PaneConfig config = getCurrentConfig();
         JsArrayString sidebarTabs = config.getSidebar();

         // Always recreate sidebar to ensure tabs match current preference values
         // This handles cases where preferences change via API without triggering client refresh.
         // An unknown tab name throws, so read them while the old window is still in place.
         ArrayList<Tab> tabs = tabNamesToTabs(sidebarTabs);
         clearSidebarCache();
         Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel> sidebar = createTabSet(
               UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR,
               tabs);
         panesByName_.put(UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR, sidebar.first);
         LogicalWindow sidebarWindow = sidebar.first;

         if (sidebarWindow != null)
         {
            // For sidebar, we use just the WindowFrame directly (no vertical split)
            sidebarWindow.transitionToState(WindowState.NORMAL);
            sidebar_ = sidebarWindow.getNormal();
            String location = config.getSidebarLocation();
            panel_.setSidebarWidget(sidebar_, location);
         }
      }
      else if (!showSidebar && sidebar_ != null)
      {
         // Dispose the panel here too, not just on the recreation path: a
         // pane-layout change can replace panesByName_ wholesale while the
         // sidebar is hidden, and a panel still registered on the tabs would
         // then never be reached again (#18448). The window itself stays in
         // panesByName_ -- other code reads it while the sidebar is hidden.
         LogicalWindow sidebarWindow = getSidebarWindow();
         if (sidebarWindow != null)
            disposeSidebarPanel(sidebarWindow);

         panel_.removeSidebarWidget();
         sidebar_ = null;
      }

      commands_.toggleSidebar().setChecked(showSidebar);

      if (isChatInSidebar())
         eventBus_.fireEvent(new ChatPaneActiveEvent(isChatActivatedInSidebar()));
   }

   /**
    * Hides the sidebar if Chat is the only tab assigned to it.
    * No-op when Chat is not in the sidebar or other tabs are present.
    */
   public void hideSidebarIfOnlyChatTab()
   {
      PaneConfig config = getCurrentConfig();
      ArrayList<Tab> tabs = tabNamesToTabs(config.getSidebar());
      tabs.remove(Tab.Chat);
      if (tabs.isEmpty())
      {
         showSidebar(false);
         setSidebarPref(false);
      }
   }

   /**
    * Record which tabs a hidden sidebar holds, so that activating one shows the
    * sidebar (#20158). showSidebar() then replaces the panel recorded here.
    */
   private void updateHiddenSidebar(PaneConfig config)
   {
      recordTabs(tabNamesToTabs(config.getSidebar()),
                 (WorkbenchTabPanel) getSidebarWindow().getNormal().getFillWidget());
   }

   private void clearSidebarCache()
   {
      // Remove the cached sidebar window so it gets recreated with new tabs.
      LogicalWindow oldWindow =
            panesByName_.remove(UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR);
      if (oldWindow != null)
         disposeSidebarPanel(oldWindow);
   }

   /**
    * Tear down a sidebar window's tab panel, detaching its per-tab event
    * forwarding. The tabs are long-lived singletons, so a panel that stays
    * registered on them is retained forever and keeps forwarding their events
    * to a window that is no longer on screen (#18448). Every route that stops
    * showing the sidebar has to come through here.
    *
    * Safe to call twice on the same window: clearing an already-cleared panel
    * is a no-op, and the tab capture below skips a panel with no selection
    * rather than erasing what the first call recorded.
    */
   private void disposeSidebarPanel(LogicalWindow window)
   {
      if (window.getNormal() == null)
         return;

      Widget fill = window.getNormal().getFillWidget();
      if (!(fill instanceof WorkbenchTabPanel))
         return;

      WorkbenchTabPanel panel = (WorkbenchTabPanel) fill;

      // Remember which tab was selected so the replacement panel can restore
      // it -- by tab, not index, so a changed tab set degrades to no selection
      // rather than the wrong one. Clearing the panel is what loses the
      // selection, so capture it first.
      int selected = panel.getSelectedIndex();
      if (selected >= 0)
         sidebarSelectedTab_ = panel.getTab(selected);

      panel.clear();
   }

   private void refreshSidebar()
   {
      // If sidebar is visible, recreate it with its current tabs and location
      if (sidebar_ != null)
      {
         // Preserve the current sidebar width before destroying -- unless it
         // is a zoomed sidebar's width. The hide below ends the zoom, and
         // re-applying the captured width afterwards would hand the sidebar
         // nearly the whole panel again (#18448); the recreation falls back
         // to its saved or default width instead.
         int sidebarWidth = panel_.getSidebarWidth();
         if (panel_.isZoomedWidth(sidebarWidth))
            sidebarWidth = -1;

         showSidebar(false);
         showSidebar(true);

         // Restore the preserved width after recreation
         if (sidebarWidth > 0)
         {
            // Use a deferred command to ensure the sidebar is fully initialized
            final int restoredWidth = sidebarWidth;
            Scheduler.get().scheduleDeferred(new ScheduledCommand()
            {
               public void execute()
               {
                  panel_.setSidebarWidth(restoredWidth);
               }
            });
         }
      }
   }

   public void setSidebarLocation(String location)
   {
      PaneConfig paneConfig = getCurrentConfig();

      // Only update if location has changed
      if (!location.equals(paneConfig.getSidebarLocation()))
      {
         userPrefs_.panes().setGlobalValue(PaneConfig.create(
            JsArrayUtil.copy(paneConfig.getQuadrants()),
            paneConfig.getTabSet1(),
            paneConfig.getTabSet2(),
            paneConfig.getHiddenTabSet(),
            paneConfig.getConsoleLeftOnTop(),
            paneConfig.getConsoleRightOnTop(),
            paneConfig.getAdditionalSourceColumns(),
            paneConfig.getSidebar(),
            paneConfig.getSidebarVisible(),
            location));
         
         userPrefs_.writeUserPrefs();
      }
   }
   
   private <T> boolean equals(T lhs, T rhs)
   {
      if (lhs == null)
         return rhs == null;

      return lhs.equals(rhs);
   }

   public void toggleWindowZoom(LogicalWindow window, Tab tab)
   {
      boolean hasZoom = maximizedWindow_ != null;

      if (hasZoom)
      {
         if (equals(window, maximizedWindow_))
         {
            // If we're trying to maximize the same pane that is currently maximized, interpret
            // as a toggle off. There is only one tab per source column so always assume toggle off.
            if (tab == Tab.SourceColumn ||
                equals(tab, maximizedTab_))
               restoreLayout();

            // If we're zooming a different tab in the same window,
            // just activate that tab.
            else
            {
               final Element focusedBeforeSwitch = DomUtils.getActiveElement();
               maximizedTab_ = tab;
               manageLayoutCommands();
               activateTab(tab);

               // The tab panel hides the previous tab in a layout pass that
               // runs after this event, not during activateTab().
               Scheduler.get().scheduleDeferred(() ->
               {
                  if (zoomHidFocus(focusedBeforeSwitch))
                     focusPane(window);
               });
            }
         }
         else
         {
            // We're transferring zoom from one window to another --
            // maximize the new window.
            fullyMaximizeWindow(window, tab);
         }
      }
      else
      {
         // No zoom currently on -- just zoom the selected window + tab.
         fullyMaximizeWindow(window, tab);
      }
   }

   /**
    * Wire a pane's maximize gesture so that an escape from a zoom goes through
    * the zoom bookkeeping.
    *
    * While a pane is zoomed, a maximize means "restore", because LogicalWindow
    * remaps EXCLUSIVE + MAXIMIZE to NORMAL. Left to the frame, that drives only
    * DualWindowLayoutPanel. The vertical split comes back while
    * maximizedWindow_ stays set, so the layout looks normal but PaneManager
    * still holds a zoom, and a stale zoom re-zooms the next pane that raises
    * itself (#18444). Restore with restoreLayout() instead. It puts the columns
    * and the bookkeeping back together.
    */
   private void hookPaneMaximize(final WindowFrame frame,
                                 final LogicalWindow window)
   {
      frame.setMaximizeAction(() ->
      {
         if (equals(window, maximizedWindow_))
            restoreLayout();
         else
            frame.maximizeDefault();
      });
   }

   private void fullyMaximizeWindow(final LogicalWindow window, final Tab tab)
   {
      final Element focusedBeforeZoom = DomUtils.getActiveElement();

      if (window.equals(getSourceLogicalWindow()))
         maximizedTab_ = Tab.Source;
      else if (window.equals(getConsoleLogicalWindow()))
         maximizedTab_ = Tab.Console;
      else if (sourceLogicalWindows_.contains(window))
         maximizedTab_ = Tab.SourceColumn;
      else
         maximizedTab_ = tab;
      maximizedWindow_ = window;

      manageLayoutCommands();
      eventBus_.fireEvent(new ChatPaneActiveEvent(isChatActivatedInSidebar()));
      panel_.setSplitterEnabled(false);

      // Check if sidebar is visible and get its location (needed for correct size saving)
      PaneConfig config = getCurrentConfig();
      boolean sidebarOnRight = sidebar_ != null && panel_.hasSidebarWidget() &&
                               !"left".equals(config.getSidebarLocation());
      boolean sidebarOnLeft = sidebar_ != null && panel_.hasSidebarWidget() &&
                              "left".equals(config.getSidebarLocation());

      // Save right widget size - use getOffsetWidth() when sidebar is on right
      // because right_ is added with add() instead of addEast() in that configuration
      if (widgetSizePriorToZoom_ < 0)
      {
         if (sidebarOnRight)
            widgetSizePriorToZoom_ = right_.getOffsetWidth();
         else
            widgetSizePriorToZoom_ = panel_.getWidgetSize(right_);
         panelWidthPriorToZoom_ = panel_.getOffsetWidth();
      }

      // Put all of the panes in NORMAL mode, just to ensure an appropriate
      // transfer to EXCLUSIVE mode works. (It seems that 'exclusive' -> 'exclusive'
      // transfers don't always propagate as expected)
      for (LogicalWindow pane : panes_)
         pane.onWindowStateChange(new WindowStateChangeEvent(WindowState.NORMAL));
      for (LogicalWindow pane : sourceLogicalWindows_)
         pane.onWindowStateChange(new WindowStateChangeEvent(WindowState.NORMAL));

      boolean isRightWidget =
            DomUtils.contains(right_.getElement(), window.getActiveWidget().getElement());
      boolean isCenterWidget =
            DomUtils.contains(center_.getElement(), window.getActiveWidget().getElement());
      boolean isSidebarWidget = sidebar_ != null &&
            DomUtils.contains(sidebar_.getElement(), window.getActiveWidget().getElement());

      window.onWindowStateChange(new WindowStateChangeEvent(WindowState.EXCLUSIVE));

      ArrayList<Double> leftTargets = new ArrayList<>();
      {
         // Record the widths only when no zoom has: a zoom already in place
         // (moved to this pane, or a column zoom) holds the pre-zoom widths,
         // and the current ones are the zoomed widths.
         boolean recordWidths = leftWidgetSizePriorToZoom_.size() != leftList_.size();
         if (recordWidths)
            leftWidgetSizePriorToZoom_.clear();
         for (Widget column : leftList_)
         {
            if (recordWidths)
               leftWidgetSizePriorToZoom_.add(panel_.getWidgetSize(column));
            if (!isRightWidget &&
                !isCenterWidget &&
                DomUtils.contains(column.getElement(), window.getActiveWidget().getElement()))
               leftTargets.add((double) panel_.getOffsetWidth());
            else
               leftTargets.add(0.0);
         }
      }

      double rightTargetSize = isRightWidget ? panel_.getOffsetWidth() : 0;

      if (rightTargetSize < 0)
         rightTargetSize = 0;

      // Ensure focus is sent to Help iframe on activation.
      final boolean activateHelp = maximizedTab_.equals(Tab.Help);
      Command onActivation = () ->
      {
         if (zoomHidFocus(focusedBeforeZoom))
            focusPane(window);
         if (activateHelp)
            commands_.activateHelp().execute();
      };

      // If sidebar is visible, we need to handle it during zoom
      if (sidebarOnRight || sidebarOnLeft)
      {
         // Store sidebar's prior size if not already saved
         if (sidebarSizePriorToZoom_ < 0)
            sidebarSizePriorToZoom_ = sidebar_.getOffsetWidth();

         double sidebarTarget;
         if (isSidebarWidget)
         {
            // Zooming a sidebar widget - expand sidebar to fill entire UI
            sidebarTarget = panel_.getOffsetWidth();
            // Collapse all other columns
            rightTargetSize = 0.0;
            for (int i = 0; i < leftTargets.size(); i++)
               leftTargets.set(i, 0.0);
         }
         else
         {
            // Zooming a non-sidebar widget - collapse sidebar to 0
            sidebarTarget = 0.0;
         }

         if (sidebarOnRight)
            resizeHorizontallyWithSidebarOnRight(rightTargetSize, leftTargets, sidebarTarget, onActivation);
         else
            resizeHorizontallyWithSidebarOnLeft(rightTargetSize, leftTargets, sidebarTarget, onActivation);
      }
      else
      {
         // No sidebar visible - use original behavior
         resizeHorizontally(rightTargetSize, leftTargets, onActivation);
      }
   }

   private void resizeHorizontally(final double rightTarget,
                                   final ArrayList<Double> leftTargets)
   {
      resizeHorizontally(rightTarget, leftTargets, null);
   }

   private void resizeHorizontally(final double rightTarget,
                                   final ArrayList<Double> leftTargets,
                                   final Command afterComplete)
   {
      panel_.setWidgetSize(right_, rightTarget);
      for (int i = 0; i < leftList_.size(); i++)
         panel_.setWidgetSize(leftList_.get(i), leftTargets.get(i));

      animateToWidgetSizes(afterComplete);
   }

   /**
    * Animate the columns to the sizes already set on the panel, then report the
    * resize as a splitter drag would.
    */
   private void animateToWidgetSizes(final Command afterComplete)
   {
      int duration = (userPrefs_.reducedMotion().getValue() ? 0 : 300);
      panel_.animate(duration, new AnimationCallback()
      {
         public void onAnimationComplete()
         {
            panel_.onSplitterResized(new SplitterResizedEvent());
            if (afterComplete != null)
               afterComplete.execute();
         }

         public void onLayout(Layer layer, double progress)
         {
         }
      });
   }

   private void resizeHorizontallyWithSidebarOnRight(final double rightTarget,
                                                     final ArrayList<Double> leftTargets,
                                                     final double sidebarTarget,
                                                     final Command afterComplete)
   {
      // right_ is EAST and sidebar_ is EAST, so both can be sized directly.
      // center_ is CENTER and fills remaining space automatically.

      // Splitter width constant (each splitter is 7px wide)
      final double SPLITTER_WIDTH = 7.0;

      // Check if we're zooming the sidebar
      double leftTotal = 0.0;
      for (Double target : leftTargets)
         leftTotal += target;
      boolean isZoomingSidebar = sidebarTarget > 0 &&
                                 rightTarget == 0.0 &&
                                 leftTotal == 0.0 &&
                                 sidebarTarget > (panel_.getOffsetWidth() - 50);

      double sidebarWidth;
      double actualRightTarget = rightTarget;
      ArrayList<Double> actualLeftTargets = new ArrayList<>(leftTargets);

      if (isZoomingSidebar)
      {
         // When zooming sidebar, collapse all other columns
         int numSplitters = 1 + actualLeftTargets.size() + 1;
         double splitterSpace = numSplitters * SPLITTER_WIDTH;
         double minimalWidgetSpace = actualLeftTargets.size() * 1.0 + 1.0;
         sidebarWidth = panel_.getOffsetWidth() - splitterSpace - minimalWidgetSpace;
         for (int i = 0; i < actualLeftTargets.size(); i++)
            actualLeftTargets.set(i, 1.0);
         actualRightTarget = 1.0;
      }
      else
      {
         // Use sidebar target if provided, otherwise use current width
         sidebarWidth = sidebarTarget >= 0 ? sidebarTarget : sidebar_.getOffsetWidth();
      }

      if (sidebar_ != null)
         panel_.setWidgetSize(sidebar_, sidebarWidth);

      for (int i = 0; i < leftList_.size(); i++)
         panel_.setWidgetSize(leftList_.get(i), actualLeftTargets.get(i));

      panel_.setWidgetSize(right_, actualRightTarget);

      animateToWidgetSizes(afterComplete);
   }

   private void resizeHorizontallyWithSidebarOnLeft(final double rightTarget,
                                                     final ArrayList<Double> leftTargets,
                                                     final double sidebarTarget,
                                                     final Command afterComplete)
   {
      // When sidebar is on left, it's added with addWest() so setWidgetSize() works.
      // Layout: Sidebar + Left widgets + Center + Right = Panel width
      // Sidebar, left widgets, and right can be sized directly; center auto-fills.

      // Splitter width constant (each splitter is 7px wide)
      final double SPLITTER_WIDTH = 7.0;

      // Check if we're zooming the sidebar
      // Check that sidebar target is close to panel width to distinguish zooming from restoring
      double leftTotal = 0.0;
      for (Double target : leftTargets)
         leftTotal += target;
      boolean isZoomingSidebar = sidebarTarget > 0 &&
                                 rightTarget == 0.0 &&
                                 leftTotal == 0.0 &&
                                 sidebarTarget > (panel_.getOffsetWidth() - 50);

      double sidebarWidth;
      double actualRightTarget = rightTarget;
      ArrayList<Double> actualLeftTargets = new ArrayList<>(leftTargets);

      if (isZoomingSidebar)
      {
         // When zooming sidebar on left, we need special handling for splitters
         // Count total number of splitters (sidebar + left widgets + middle column)
         int numSplitters = 1 + actualLeftTargets.size() + 1;
         // Calculate space needed for splitters and minimal widget widths
         double splitterSpace = numSplitters * SPLITTER_WIDTH;
         double minimalWidgetSpace = actualLeftTargets.size() * 1.0 + 1.0; // 1px per widget
         // Sidebar gets remaining space
         sidebarWidth = panel_.getOffsetWidth() - splitterSpace - minimalWidgetSpace;
         // Give each collapsed widget 1px to maintain splitter separation
         for (int i = 0; i < actualLeftTargets.size(); i++)
            actualLeftTargets.set(i, 1.0);
         // Right widget gets 1px to maintain splitter visibility
         actualRightTarget = 1.0;
      }
      else
      {
         // Use sidebar target if provided, otherwise use current width
         sidebarWidth = sidebarTarget >= 0 ? sidebarTarget : sidebar_.getOffsetWidth();
      }

      if (sidebar_ != null)
         panel_.setWidgetSize(sidebar_, sidebarWidth);

      for (int i = 0; i < leftList_.size(); i++)
         panel_.setWidgetSize(leftList_.get(i), actualLeftTargets.get(i));

      panel_.setWidgetSize(right_, actualRightTarget);

      animateToWidgetSizes(afterComplete);
   }

   private void restoreLayout()
   {
      restoreLayout(null);
   }

   private void restoreLayout(Command afterComplete)
   {
      // Snapshot the zoom bookkeeping, then clear it before any window state
      // changes fire. Both restore paths call restorePaneStateToDefault, whose
      // state changes run onBeforeShow on the panes they reveal, and a tab
      // that raises itself from there re-enters the WindowEnsureVisibleEvent
      // handler. If maximizedWindow_ were still set, that handler would start
      // a new zoom in the middle of this restore (#18448).
      final LogicalWindow maximizedWindow = maximizedWindow_;
      final double scale = getZoomSnapshotScale();
      final double rightWidthPriorToZoom = widgetSizePriorToZoom_ * scale;
      final double sidebarWidthPriorToZoom = sidebarSizePriorToZoom_ * scale;
      final ArrayList<Double> leftWidthsPriorToZoom = new ArrayList<>();
      for (Double width : leftWidgetSizePriorToZoom_)
         leftWidthsPriorToZoom.add(width * scale);
      clearZoomBookkeeping();

      // If we were zoomed, the snapshot provides the previous 'non-zoom' state.
      // Pane and column zooms both record it. The default widths are no
      // substitute: they leave a zoom-collapsed sidebar shut, and ignore the
      // sidebar's width, which can shut the center column (#19201).
      if (rightWidthPriorToZoom >= 0 &&
          leftList_.size() == leftWidthsPriorToZoom.size())
      {
         restoreSavedLayout(maximizedWindow,
                            rightWidthPriorToZoom,
                            leftWidthsPriorToZoom,
                            sidebarWidthPriorToZoom,
                            afterComplete);
      }
      else
      {
         restorePaneLayout(leftWidthsPriorToZoom, afterComplete);
      }
   }

   private void clearZoomBookkeeping()
   {
      maximizedWindow_ = null;
      maximizedTab_ = null;
      widgetSizePriorToZoom_ = -1;
      sidebarSizePriorToZoom_ = -1;
      panelWidthPriorToZoom_ = -1;
      leftWidgetSizePriorToZoom_.clear();
   }

   /**
    * The factor by which the panel has grown or shrunk since the zoom recorded
    * the column widths. Those are pixel widths, so a window resized during the
    * zoom would get widths that no longer fit; scaling them is what the panel
    * does to unzoomed columns on a resize.
    */
   private double getZoomSnapshotScale()
   {
      double panelWidth = panel_.getOffsetWidth();
      if (panelWidthPriorToZoom_ <= 0 || panelWidth <= 0)
         return 1.0;
      return panelWidth / panelWidthPriorToZoom_;
   }

   private void invalidateSavedLayoutState(boolean enableSplitter)
   {
      clearZoomBookkeeping();
      panel_.setSplitterEnabled(enableSplitter);
      manageLayoutCommands();
      eventBus_.fireEvent(new ChatPaneActiveEvent(isChatActivatedInSidebar()));
   }

   private void restorePaneLayout(ArrayList<Double> leftWidthsPriorToZoom,
                                  Command afterComplete)
   {
      restorePaneStateToDefault();
      restoreColumnLayout(leftWidthsPriorToZoom);

      // restoreColumnLayout applies column widths via setWidgetSize, which only
      // records them on each widget's LayoutData and defers the layout pass that
      // makes them real. An afterComplete that measures the columns -- as
      // zoomColumn's re-entry does, recording the restored widths as the new
      // zoom's prior state -- would read the zoom-time geometry if it ran here.
      // Defer it, so it lands behind the layout the panel already scheduled.
      // (A zoom with a snapshot to restore goes through restoreSavedLayout,
      // which does animate and threads afterComplete into onAnimationComplete.)
      if (afterComplete != null)
         Scheduler.get().scheduleDeferred(afterComplete::execute);
   }

   private Double getValidColumnWidth(Widget w, boolean set)
   {
      return getValidColumnWidths(new ArrayList<> (Arrays.asList(w)),
         new ArrayList<>(Arrays.asList(panel_.getWidgetSize(w))), set).get(0);
   }

   private ArrayList<Double> getValidColumnWidths(final ArrayList<Widget> widgets, boolean set)
   {
      ArrayList<Double> currentWidths = new ArrayList<>();
      for (Widget widget : widgets)
         currentWidths.add(panel_.getWidgetSize(widget));
      return getValidColumnWidths(widgets, currentWidths, set);
   }

   /**
    * Calculate a visible width for each widget provided while attempting to keep each
    * widget as close to its requested size. The non-allocated portion of the total panel should
    * be enough to display columns not provided.
    * @param widgets List of widgets to set sizes of. These widgets must be part of panel_.
    * @param widths List of ideal widths for each widget. This can be empty.
    * @param set When true, sets the width on panel_.
    * @return The list of valid sizes
    */
   private ArrayList<Double> getValidColumnWidths(
      final ArrayList<Widget> widgets,
      final ArrayList<Double> widths,
      boolean set)
   {
      final double columnWidth = panel_.getOffsetWidth() / getColumnCount();

      // The pixels allocated for the widgets provided leave enough pixels so that each column
      // will have a width of at least half of columnWidth
      double minColumnWidth = columnWidth / 2;
      double maxColumnWidth = columnWidth * 2;

      // Calculate the min and max amount of pixels we must leave for columns not specified.
      int remainingColumns = getColumnCount() - widgets.size();
      double minAllocated = panel_.getOffsetWidth() - (remainingColumns * minColumnWidth);
      double maxAllocated = panel_.getOffsetWidth() - (remainingColumns * maxColumnWidth);

      // Because each panel cannot take up the max threshold, leave enough space so every
      // remaining column can at least contain the minimum threshold.
      if (maxAllocated < (widgets.size() * minColumnWidth))
        maxAllocated = Math.max((maxAllocated - (widgets.size() * minColumnWidth)), minAllocated);

      // Determine if each provided width is within our threshold.
      // If not, set it size to the min or max threshold.
      // If no width is provided, the width is set to the columnWidth calculated above.
      double minThreshold = minAllocated / widgets.size();
      double maxThreshold = maxAllocated / widgets.size();
      ArrayList<Double> result = new ArrayList<>();
      for (int i = 0; i < widgets.size(); i++)
      {
         double width = columnWidth;
         if (widths.size() > i)
         {
            width = widths.get(i);
            if (width < minThreshold)
               width = minThreshold;
            else if (width > maxThreshold)
               width = maxThreshold;
         }
         if (set)
            panel_.setWidgetSize(widgets.get(i), width);
         result.add(width);
      }
      return result;
   }

   private void restoreColumnLayout()
   {
      restoreColumnLayout(leftWidgetSizePriorToZoom_);
   }

   private void restoreColumnLayout(ArrayList<Double> leftWidthsPriorToZoom)
   {
      // A zoomed sidebar holds nearly the whole panel, and nothing below
      // resizes it -- the center column could never reclaim the width. Reset
      // it to the same default a fresh sidebar gets. Only in that state: a
      // custom sidebar width must survive an unrelated restore (#18448).
      if (sidebar_ != null && panel_.hasSidebarWidget() &&
          panel_.isZoomedWidth(sidebar_.getOffsetWidth()))
      {
         panel_.setWidgetSize(sidebar_, panel_.getDefaultSidebarWidth());
      }

      getValidColumnWidth(right_, true);
      getValidColumnWidths(leftList_, leftWidthsPriorToZoom, true);
      invalidateSavedLayoutState(true);
   }

   private void restoreSavedLayout(LogicalWindow maximizedWindow,
                                   double rightWidthPriorToZoom,
                                   ArrayList<Double> leftWidthsPriorToZoom,
                                   double sidebarWidthPriorToZoom,
                                   Command afterComplete)
   {
      restorePaneStateToDefault();

      if (maximizedWindow != null)
         maximizedWindow.onWindowStateChange(new WindowStateChangeEvent(WindowState.NORMAL, true));

      ArrayList<Double> leftTargets = new ArrayList<>();
      if (leftList_.size() > 0)
      {
         if (leftWidthsPriorToZoom.size() != leftList_.size())
            leftTargets = getValidColumnWidths(leftList_, leftWidthsPriorToZoom, false);
         else
            leftTargets.addAll(leftWidthsPriorToZoom);
      }

      // Check if sidebar is visible and get its location
      PaneConfig config = getCurrentConfig();
      boolean sidebarOnRight = sidebar_ != null && panel_.hasSidebarWidget() &&
                               !"left".equals(config.getSidebarLocation());
      boolean sidebarOnLeft = sidebar_ != null && panel_.hasSidebarWidget() &&
                              "left".equals(config.getSidebarLocation());

      // Restore with sidebar handling if sidebar was visible during zoom
      if ((sidebarOnRight || sidebarOnLeft) && sidebarWidthPriorToZoom >= 0)
      {
         if (sidebarOnRight)
            resizeHorizontallyWithSidebarOnRight(rightWidthPriorToZoom, leftTargets, sidebarWidthPriorToZoom, afterComplete);
         else
            resizeHorizontallyWithSidebarOnLeft(rightWidthPriorToZoom, leftTargets, sidebarWidthPriorToZoom, afterComplete);
      }
      else
      {
         // No sidebar or sidebar wasn't saved - use original behavior
         resizeHorizontally(rightWidthPriorToZoom, leftTargets, afterComplete);
      }

      invalidateSavedLayoutState(true);
   }

   /**
    * Hide each source window that owns no source documents, and show each one
    * that does. A source window with no documents is HIDE. That is also the
    * quadrant state a zoom gives the zoomed pane's sibling, so any code that
    * normalizes quadrant states must re-assert this rule afterwards. If it does
    * not, an empty Source pane stays on screen (#18444).
    */
   private void syncSourceWindowVisibility()
   {
      for (LogicalWindow window : sourceLogicalWindows_)
      {
         // count the number of source docs assigned to this window
         JsArray<SourceDocument> docs =
            session_.getSessionInfo().getSourceDocuments();
         String windowId = SourceWindowManager.getSourceWindowId();
         int numDocs = 0;
         for (int i = 0; i < docs.length(); i++)
         {
            String docWindowId = docs.get(i).getSourceWindowId();

            // Check the SourceColumn of the SourceDocument. If for some reason we cannot find
            // its column, default to the main source window.
            SourceColumn column =
               sourceColumnManager_.getByName(docs.get(i).getSourceDisplayName());
            boolean mainSourceWindow = (column == null ||
               StringUtil.equals(column.getName(), SourceColumnManager.MAIN_SOURCE_NAME)) ?
               true : false;

            LogicalWindow columnWindow = mainSourceWindow ?
                                         sourceLogicalWindows_.get(0) :
                                         getParentLogicalWindow(column.asWidget().getElement());

            if (StringUtil.equals(docWindowId, windowId) &&
                (columnWindow == null && mainSourceWindow ||
                 window == columnWindow))
            {
               numDocs++;
            }
         }

         if (numDocs == 0 && window.getState() != WindowState.HIDE)
         {
            window.onWindowStateChange(
                  new WindowStateChangeEvent(WindowState.HIDE));
         }
         else if (numDocs > 0 && window.getState() == WindowState.HIDE)
         {
            window.onWindowStateChange(
                  new WindowStateChangeEvent(WindowState.NORMAL));
         }
      }
   }

   private void restorePaneStateToDefault()
   {
      // Ensure that all windows are in the 'normal' state. This allows hidden windows to display
      // themselves, and so on. This also forces widgets to size themselves vertically.
      // TabSet Panes without any tabs should remain minimized.
      for (LogicalWindow window : panes_)
      {
         boolean shouldMinimize = false;

         // Check if this is an empty TabSet
         if ((window == panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1) && tabSet1TabPanel_.isEmpty()) ||
             (window == panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2) && tabSet2TabPanel_.isEmpty()))
         {
            shouldMinimize = true;
         }

         if (shouldMinimize)
         {
            if (window.getState() != WindowState.MINIMIZE)
               window.onWindowStateChange(new WindowStateChangeEvent(WindowState.MINIMIZE));
         }
         else
            window.onWindowStateChange(
               new WindowStateChangeEvent(WindowState.NORMAL, true));
      }
   }

   @Handler
   public void onMaximizeConsole()
   {
      // acts as a toggle (maximize/restore)
      getConsoleLogicalWindow().onWindowStateChange(new WindowStateChangeEvent(WindowState.MAXIMIZE));
   }

   @Handler
   public void onMaximizeSource()
   {
      // acts as a toggle (maximize/restore)
      getSourceLogicalWindow().onWindowStateChange(new WindowStateChangeEvent(WindowState.MAXIMIZE));
   }

   @Handler
   public void onMaximizeTabSet1()
   {
      // acts as a toggle (maximize/restore)
      LogicalWindow tabSet1 = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1);
      tabSet1.onWindowStateChange(new WindowStateChangeEvent(WindowState.MAXIMIZE));
   }

   @Handler
   public void onMaximizeTabSet2()
   {
      // acts as a toggle (maximize/restore)
      LogicalWindow tabSet2 = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2);
      tabSet2.onWindowStateChange(new WindowStateChangeEvent(WindowState.MAXIMIZE));
   }

   @Handler
   public void onMinimizeConsole()
   {
      toggleMinimized(getConsoleLogicalWindow());
   }

   @Handler
   public void onMinimizeSource()
   {
      toggleMinimized(getSourceLogicalWindow());
   }

   @Handler
   public void onMinimizeTabSet1()
   {
      toggleMinimized(panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1));
   }

   @Handler
   public void onMinimizeTabSet2()
   {
      toggleMinimized(panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2));
   }

   /**
    * Minimize a quadrant, or restore it when it is already minimized, through
    * whichever frame is on screen, as its Minimize and Restore buttons do
    * (LogicalWindow maps MINIMIZE on MINIMIZE to NORMAL).
    *
    * Focus stays where it is unless the frame that hides held it. A restored
    * pane takes it from its strip through hookMinimizedFocus; a minimized one
    * hands it to the sibling that expands. AnimationHelper's own focus change
    * is skipped: it would take focus from elsewhere, and reaches only panes
    * that implement CanFocus.
    *
    * A zoom hides the frame buttons, and a state change fired at the zoomed
    * pane or at the sibling the zoom hid leaves the zoom bookkeeping behind
    * (#18444), so the zoom ends before a pane is minimized.
    */
   private void toggleMinimized(final LogicalWindow window)
   {
      // Each repeat of a held shortcut would otherwise toggle the pane again.
      if (ShortcutManager.INSTANCE.isDispatchingKeyRepeat())
         return;

      // Restore before the zoom ends, not after: its end returns every quadrant
      // to NORMAL, where this pane would look like one to minimize. A minimized
      // pane is neither the zoomed one nor the sibling the zoom hid.
      if (window.getState() == WindowState.MINIMIZE)
      {
         window.getActiveWidget().fireEvent(new WindowStateChangeEvent(WindowState.MINIMIZE, true));
         endZoomBeforeRelayout();
         return;
      }

      endZoomBeforeRelayout(() ->
      {
         // Another toggle can minimize the pane while the zoom's end animates;
         // firing at it again would bring it back.
         WindowState state = window.getState();
         if (state == WindowState.MINIMIZE)
            return;

         // With no zoom, these states mean the Source quadrant has no
         // documents: it is HIDE and the Console EXCLUSIVE. Neither frame shows
         // Minimize then, and minimizing the Console would raise the empty
         // Source pane in its place.
         if (state == WindowState.HIDE || state == WindowState.EXCLUSIVE)
            return;

         Widget frame = window.getActiveWidget();
         boolean frameHadFocus = DomUtils.contains(frame.getElement(), DomUtils.getActiveElement());

         frame.fireEvent(new WindowStateChangeEvent(WindowState.MINIMIZE, true));

         if (frameHadFocus)
            focusPane(getQuadrantSibling(window));
      });
   }

   /**
    * With the focus_shortcut_minimizes_pane pref on, a pane's shortcut pressed
    * while focus is already where it puts focus minimizes the pane, as Toggle
    * Minimize does. Returns true when the caller should skip its usual
    * activation: after that press, and on a held key's repeats, which would
    * otherwise restore the pane and minimize it again in turn.
    *
    * @param command The pane's command. Only its shortcut counts: code and
    *    menus that run the command want the pane shown.
    * @param window The quadrant to minimize. Anything else, such as the
    *    sidebar or an additional source column, has no minimized state.
    * @param focusIsThere Whether focus is already where the command puts it.
    */
   public boolean minimizeFromFocusShortcut(AppCommand command,
                                            LogicalWindow window,
                                            boolean focusIsThere)
   {
      if (!userPrefs_.focusShortcutMinimizesPane().getValue() || !command.getExecutedFromShortcut())
         return false;

      if (ShortcutManager.INSTANCE.isDispatchingKeyRepeat())
         return true;

      if (!focusIsThere || !panes_.contains(window))
         return false;

      // A quadrant toggleMinimized() leaves alone, with no zoom to end, keeps
      // the shortcut's usual activation.
      WindowState state = window.getState();
      if (!isZoomTracked() && (state == WindowState.HIDE || state == WindowState.EXCLUSIVE))
         return false;

      toggleMinimized(window);
      return true;
   }

   /**
    * minimizeFromFocusShortcut() for a tab's Show command, which leaves focus
    * where it is (Help and History move it into the tab): focus is there when
    * it is anywhere in the tab.
    */
   public boolean minimizeTabFromFocusShortcut(AppCommand command, Tab tab)
   {
      WorkbenchTabPanel panel = getOwnerTabPanel(tab);
      WorkbenchTab wbTab = getTab(tab);
      if (panel == null || wbTab == null)
         return false;

      boolean focusIsThere =
            panel.getSelectedIndex() >= 0 &&
            panel.getSelectedTab() == wbTab &&
            DomUtils.contains(wbTab.asWidget().getElement(), DomUtils.getActiveElement());

      return minimizeFromFocusShortcut(command, panel.getParentWindow(), focusIsThere);
   }

   /**
    * The other quadrant in the same column: createSplitWindow pairs panes_ 0
    * and 1 in center_, and 2 and 3 in right_.
    */
   private LogicalWindow getQuadrantSibling(LogicalWindow window)
   {
      int index = panes_.indexOf(window);
      if (index < 0)
         return null;

      return panes_.get(index % 2 == 0 ? index + 1 : index - 1);
   }

   private ArrayList<LogicalWindow> createPanes(PaneConfig config)
   {
      ArrayList<LogicalWindow> results = new ArrayList<>();

      // Do not include hiddenTabSet in panes since it should never be displayed.
      // Leave out the sidebar too: only some layouts list it, and showSidebar()
      // replaces its window, so read the live one from panesByName_.
      JsArrayString panes = config.getQuadrants();
      for (int i = 0; i < panes.length(); i++)
      {
         if (StringUtil.equals(panes.get(i), UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET) ||
             StringUtil.equals(panes.get(i), UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR))
            continue;
         results.add(panesByName_.get(panes.get(i)));
      }
      return results;
   }

   private void initPanes(PaneConfig config)
   {
      panesByName_ = new HashMap<>();
      panesByName_.put(PaneManager.CONSOLE_PANE, createConsole());

      ArrayList<SourceColumn> columns = sourceColumnManager_.getColumnList();
      for (SourceColumn column : columns)
      {
         panesByName_.put(column.getName(), createSource(column.getName(), column.getAccessibleName(),
            column.asWidget()));
      }

      Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel> ts1 = createTabSet(
            UserPrefsAccessor.Panes.QUADRANTS_TABSET1,
            tabNamesToTabs(config.getTabSet1()));
      panesByName_.put(UserPrefsAccessor.Panes.QUADRANTS_TABSET1, ts1.first);
      tabSet1TabPanel_ = ts1.second;
      tabSet1MinPanel_ = ts1.third;

      Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel> ts2 = createTabSet(
            UserPrefsAccessor.Panes.QUADRANTS_TABSET2,
            tabNamesToTabs(config.getTabSet2()));
      panesByName_.put(UserPrefsAccessor.Panes.QUADRANTS_TABSET2, ts2.first);
      tabSet2TabPanel_ = ts2.second;
      tabSet2MinPanel_ = ts2.third;

      Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel> tsHide = createTabSet(
            UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET,
            tabNamesToTabs(config.getHiddenTabSet()));
      panesByName_.put(UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET, tsHide.first);
      hiddenTabSetTabPanel_ = tsHide.second;
      hiddenTabSetTabPanel_.setNeverVisible(true);
      hiddenTabSetMinPanel_ = tsHide.third;
      
      // Initialize sidebar (always create it, even if not initially visible)
      Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel> sidebar = createTabSet(
            UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR,
            tabNamesToTabs(config.getSidebar()));
      panesByName_.put(UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR, sidebar.first);

      // Initialize the sidebar window state (HIDE if not visible, NORMAL if visible)
      // This prevents null state_ in LogicalWindow.visible()
      sidebar.first.transitionToState(config.getSidebarVisible() ? WindowState.NORMAL : WindowState.HIDE);
   }

   private ArrayList<Tab> tabNamesToTabs(JsArrayString tabNames)
   {
      ArrayList<Tab> tabList = new ArrayList<>();
      // this is necessary to avoid issues when moving from 1.3 where hiddenTabSet did not exist
      if (tabNames != null)
      {
         for (int j = 0; j < tabNames.length(); j++)
         {
            Tab tab = Enum.valueOf(Tab.class, tabNames.get(j));
            if (tab == Tab.Chat && !paiUtil_.isPositAssistantEnabled())
               continue;
            tabList.add(tab);
         }
      }
      return tabList;
   }

   private PaneConfig validateConfig(PaneConfig config)
   {
      if (config == null)
         config = PaneConfig.createDefault();
      if (!config.validateAndAutoCorrect())
      {
         Debug.log("Pane config is not valid");
         config = PaneConfig.createDefault();
      }
      return config;
   }

   public MainSplitPanel getPanel()
   {
      return panel_;
   }

   public WorkbenchTab getTab(Tab tab)
   {
      switch (tab)
      {
         case History:
            return historyTab_;
         case Files:
            return filesTab_;
         case Plots:
            return plotsTab_;
         case Packages:
            return packagesTab_;
         case Help:
            return helpTab_;
         case VCS:
            return vcsTab_;
         case Tutorial:
            return tutorialTab_;
         case Chat:
            return chatTab_;
         case Build:
            return buildTab_;
         case Presentation:
            return presentationTab_;
         case Presentations:
            return presentation2Tab_;
         case Environment:
            return environmentTab_;
         case Viewer:
            return viewerTab_;
         case Connections:
            return connectionsTab_;
         case Source:
         case SourceColumn:
         case Console:
            // not 'real' tabs so should be an error to ask for their tabs
      }
      throw new IllegalArgumentException("Unknown tab");
   }

   public WorkbenchTab[] getAllTabs()
   {
      // Build list of tabs, conditionally including Chat based on preference
      ArrayList<WorkbenchTab> tabs = new ArrayList<>();
      tabs.add(historyTab_);
      tabs.add(filesTab_);
      tabs.add(plotsTab_);
      tabs.add(packagesTab_);
      tabs.add(helpTab_);
      tabs.add(vcsTab_);
      tabs.add(tutorialTab_);
      tabs.add(buildTab_);
      tabs.add(presentationTab_);
      tabs.add(presentation2Tab_);
      tabs.add(environmentTab_);
      tabs.add(viewerTab_);
      if (paiUtil_.isPositAssistantEnabled())
         tabs.add(chatTab_);
      tabs.add(connectionsTab_);
      tabs.add(jobsTab_);
      tabs.add(launcherJobsTab_);
      return tabs.toArray(new WorkbenchTab[tabs.size()]);
   }

   /**
    * How far activating a tab may change the layout to show the tab's pane.
    */
   private enum Reveal
   {
      /** Change nothing. A zoom about to start records the widths it restores
       *  when it ends, and those should be the user's. */
      NONE,
      /** Reopen a column a splitter drag has shut, but leave any zoom alone. */
      COLUMN,
      /** Also move a pane zoom to the tab's pane, or end a column zoom that
       *  shut its column, as a pane raising itself does. */
      ZOOM
   }

   public void activateTab(Tab tab)
   {
      activateTab(tab, Reveal.ZOOM);
   }

   private void activateTab(Tab tab, Reveal reveal)
   {
      lastSelectedTab_ = tab;
      WorkbenchTabPanel panel = getOwnerTabPanel(tab);
      LogicalWindow parent = panel.getParentWindow();

      // If the tab belongs to the hidden tabset, add it to one being displayed
      if (parent == panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET))
      {
         // Try to find a visible tabSet, if both are hidden - add to tabSet1
         LogicalWindow tabSet1 = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET1);
         LogicalWindow tabSet2 = panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_TABSET2);
         if (tabSet1.visible() || !tabSet2.visible())
         {
            parent = tabSet1;
            panel = tabSet1TabPanel_;
            moveHiddenTabToTabSet1(tab, tabs1_);
         }
         else
         {
            parent = tabSet2;
            panel = tabSet2TabPanel_;
            moveHiddenTabToTabSet2(tab, tabs2_);
         }

         // Refresh chat command visibility now that the tab is no longer hidden
         if (tab == Tab.Chat)
            manageChatCommands();
      }

      // Show the pane if it is minimized or hidden, so the selected tab can be seen.
      // During a pane zoom, the hidden pane is the zoomed one's partner, and
      // showing it would end the zoom without clearing its state (#18444), so
      // the tab is selected behind the zoom instead.
      boolean keepZoom = reveal == Reveal.COLUMN && maximizedWindow_ != null;
      if (!parent.visible() && !keepZoom)
      {
         parent.onWindowStateChange(new WindowStateChangeEvent(WindowState.NORMAL));
      }

      // If the tab is in the sidebar, ensure the sidebar is visible
      if (parent == getSidebarWindow())
      {
         // Check if sidebar is currently hidden and show it
         if (sidebar_ == null)
         {
            showSidebar(true);
            // Update the preference to persist the visibility
            setSidebarPref(true);
         }
      }

      // Re-fetch panel: showSidebar() recreates the sidebar's WorkbenchTabPanel,
      // which invalidates the reference captured above.
      panel = getOwnerTabPanel(tab);
      if (panel == null)
         return;

      if (reveal != Reveal.NONE)
         reopenCollapsedColumn(parent, tab, reveal == Reveal.ZOOM);

      if (tabToIndex_.containsKey(tab))
      {
         int index = tabToIndex_.get(tab);
         panel.selectTab(index);
      }
      else
      {
         // unexpected; why are we trying to activate a suppressed tab?
         Debug.logWarning("Attempt to activate suppressed or unavailable " +
                          "tab '" + tab.name() + "')");
      }
   }

   /**
    * Reopen the column holding window if a splitter drag or a zoom has shut it
    * (#19184), taking up to a default column's width from the column that can
    * give most. Uses target widths, so the repeat calls one pane raise makes,
    * or a call during a zoom's animation, see the widths being laid out.
    *
    * @param tab The tab to zoom if a zoom of another pane moves to window.
    * @param moveZoom Whether a zoom may move or end to show window.
    */
   private void reopenCollapsedColumn(LogicalWindow window, Tab tab, boolean moveZoom)
   {
      boolean zoomed = maximizedWindow_ != null || widgetSizePriorToZoom_ >= 0;
      if (zoomed && !moveZoom)
         return;

      // Another pane's zoom hides window, in a column the zoom shut or as the
      // zoomed pane's partner: move the zoom here, as the
      // WindowEnsureVisibleEvent handler does when a pane raises itself.
      if (maximizedWindow_ != null && !maximizedWindow_.equals(window))
      {
         fullyMaximizeWindow(window, tab);
         return;
      }

      Widget column = getColumn(window);
      if (column == null || isOpen(column))
         return;

      // A zoom tracked here is a column zoom (a zoomed pane's column is open),
      // which can't move to the pane, so end it. For a column zoom,
      // restoreLayout() sets the restored widths before it returns.
      if (widgetSizePriorToZoom_ >= 0)
      {
         restoreLayout();
         if (isOpen(column))
            return;
      }

      Widget donor = null;
      for (Widget candidate : panel_.getColumns())
      {
         if (candidate != column &&
             (donor == null || getGivableWidth(candidate) > getGivableWidth(donor)))
         {
            donor = candidate;
         }
      }
      // In a narrow window a default column is narrower than the sidebar's minimum.
      double target = Math.max(panel_.getDefaultSplitterWidth(),
                               panel_.getMinimumOpenWidth(column));
      double width = panel_.getTargetWidth(column);
      double growth = Math.min(target - width, getGivableWidth(donor));
      if (width + growth < panel_.getMinimumOpenWidth(column))
         return;

      // center_ fills the space the other columns leave and has no size of its
      // own, so it grows or shrinks as the other column changes.
      if (column != center_)
         panel_.setWidgetSize(column, width + growth);
      if (donor != center_)
         panel_.setWidgetSize(donor, panel_.getWidgetSize(donor) - growth);

      // Lay the window out at its new width once it is drawn there.
      animateToWidgetSizes(() -> window.getNormal().onResize());
   }

   private boolean isOpen(Widget column)
   {
      return panel_.getTargetWidth(column) >= panel_.getMinimumOpenWidth(column);
   }

   private Widget getColumn(LogicalWindow window)
   {
      Element frame = window.getNormal().getElement();
      for (Widget column : panel_.getColumns())
      {
         if (column.getElement().isOrHasChild(frame))
            return column;
      }
      return null;
   }

   /**
    * How much width a column can give to reopen another: at most half its
    * width, and none that would take it below the width it needs to stay open.
    */
   private double getGivableWidth(Widget column)
   {
      double width = panel_.getTargetWidth(column);
      return Math.max(0, Math.min(width / 2.0, width - panel_.getMinimumOpenWidth(column)));
   }

   /**
    * Activate the tab an ActivatePaneEvent names. Code fires these to show a
    * pane as a side effect (entering the debugger, history(), Packrat), so a
    * zoom stays as the user left it; a column dragged shut still reopens.
    */
   public void activateTabLeavingZoom(String tabName)
   {
      Tab tab = tabForName(tabName);
      if (tab != null)
         activateTab(tab, Reveal.COLUMN);
   }
   
   public void focusTab(Tab tab)
   {
      WorkbenchTab wbTab = getTab(tab);
      if (wbTab != null)
         wbTab.setFocus();
   }

   public void zoomTab(Tab tab)
   {
      activateTab(tab, Reveal.NONE);
      WorkbenchTabPanel tabPanel = getOwnerTabPanel(tab);
      LogicalWindow parentWindow = tabPanel.getParentWindow();
      if (parentWindow == null)
         return;

      toggleWindowZoom(parentWindow, tab);
   }

   private JsArrayString tabListToJsArrayString(ArrayList<Tab> tabs)
   {
      JsArrayString tabSet = JsArrayString.createArray().cast();
      for (Tab tab : tabs)
         tabSet.push(tab.name());
      return tabSet;
   }

   private void moveTabToVisiblePanel(Tab tab, ArrayList<Tab> tabs)
   {
      // Remove tab from hidden tabSet
      hiddenTabs_.remove(tab);

      // Add tab to the back of the new set
      if (StringUtil.equals(tabs.get(tabs.size() - 1).name(), PaneManager.PRESENTATION_PANE))
         tabs.add(tabs.size() - 1, tab);
      else
         tabs.add(tab);
   }

   private void moveHiddenTabToTabSet1(Tab tab, ArrayList<Tab> tabs)
   {
      moveTabToVisiblePanel(tab, tabs);

      PaneConfig paneConfig = getCurrentConfig();
      userPrefs_.panes().setGlobalValue(PaneConfig.create(
         JsArrayUtil.copy(paneConfig.getQuadrants()),
         tabListToJsArrayString(tabs),
         paneConfig.getTabSet2(),
         tabListToJsArrayString(hiddenTabs_),
         paneConfig.getConsoleLeftOnTop(),
         paneConfig.getConsoleRightOnTop(),
         sourceColumnManager_.getSize() - 1,
         paneConfig.getSidebar(),
         paneConfig.getSidebarVisible(),
         paneConfig.getSidebarLocation()).cast());
      userPrefs_.writeUserPrefs();
   }

   private void moveHiddenTabToTabSet2(Tab tab, ArrayList<Tab> tabs)
   {
      moveTabToVisiblePanel(tab, tabs);

      PaneConfig paneConfig = getCurrentConfig();
      userPrefs_.panes().setGlobalValue(PaneConfig.create(
         JsArrayUtil.copy(paneConfig.getQuadrants()),
         paneConfig.getTabSet1(),
         tabListToJsArrayString(tabs),
         tabListToJsArrayString(hiddenTabs_),
         paneConfig.getConsoleLeftOnTop(),
         paneConfig.getConsoleRightOnTop(),
         sourceColumnManager_.getSize() - 1,
         paneConfig.getSidebar(),
         paneConfig.getSidebarVisible(),
         paneConfig.getSidebarLocation()).cast());
      userPrefs_.writeUserPrefs();
   }

   /**
    * @return name of zoomed column, or null if no zoomed column; zoomed in this case means
    *         the splitter is dragged all the way to the left or right
    */
   private String getZoomedColumn()
   {
      // When sidebar is on the right, right_ is added with add() not addEast(),
      // so getWidgetSize() doesn't work. Use getOffsetWidth() instead.
      PaneConfig config = getCurrentConfig();
      boolean sidebarOnRight = sidebar_ != null && panel_.hasSidebarWidget() &&
                               !"left".equals(config.getSidebarLocation());
      boolean sidebarOnLeft = sidebar_ != null && panel_.hasSidebarWidget() &&
                              "left".equals(config.getSidebarLocation());

      double currentColumnSize;
      if (sidebarOnRight)
         currentColumnSize = right_.getOffsetWidth();
      else
         currentColumnSize = panel_.getWidgetSize(right_);

      // Check if sidebar is zoomed by seeing if it takes up (almost) the entire panel width
      if (sidebarOnRight || sidebarOnLeft)
      {
         double sidebarWidth = sidebar_.getOffsetWidth();
         double panelWidth = panel_.getOffsetWidth();

         // Check if we're in a transitional layout state (during initial layout or
         // sidebar show/hide). Don't report zoom state during transitions as widget
         // sizes may not be accurately calculated yet.
         if (panelWidth == 0)
            return null;

         // Allow for small rounding differences and splitter widths (2 splitters = 14px)
         // When zoomed, sidebar width should be approximately panelWidth - 14px
         if (MathUtil.isEqual(sidebarWidth, panelWidth, 20.0) ||
             sidebarWidth > panelWidth - 20.0)
         {
            return SIDEBAR_COLUMN;
         }
      }

      // Check if right column is zoomed by seeing if left/center are collapsed.
      // When sidebar is on right, we can't reliably check right column size due to splitters,
      // so instead check if all other columns are at 0.
      double centerSize = center_.getOffsetWidth();
      double leftSize = 0;
      for (Widget w : leftList_)
         leftSize += w.getOffsetWidth();

      boolean leftAndCenterCollapsed = MathUtil.isEqual(centerSize, 0.0, 0.0001) &&
                                       MathUtil.isEqual(leftSize, 0.0, 0.0001);

      if (MathUtil.isEqual(currentColumnSize, 0.0, 0.0001))
      {
         // If right column size is 0, check if we're in a transitional layout state.
         // When sidebar is being shown/hidden, or during initial layout, widgets are
         // temporarily at width 0. Don't report zoom state in this case.
         if (panel_.getOffsetWidth() == 0 || center_.getOffsetWidth() == 0)
            return null;
         return LEFT_COLUMN;
      }

      if (sidebarOnRight)
      {
         // When sidebar is on right, check if left/center are collapsed
         if (leftAndCenterCollapsed)
            return RIGHT_COLUMN;
      }
      else
      {
         // When no sidebar on right, use the original size-based check
         double rightZoomPosition = panel_.getOffsetWidth();
         if (MathUtil.isEqual(currentColumnSize, rightZoomPosition, 0.0001) ||
             MathUtil.isEqual(currentColumnSize, rightZoomPosition - 3, 0.0001))
            return RIGHT_COLUMN;
      }

      return null;
   }

   /**
    * Zoom (or unzoom if invoked on an already-zoomed) column
    *
    * @param columnId
    */
   public void zoomColumn(String columnId)
   {
      PaneConfig config = getCurrentConfig();
      boolean sidebarOnRight = sidebar_ != null && panel_.hasSidebarWidget() &&
                               !"left".equals(config.getSidebarLocation());
      boolean sidebarOnLeft = sidebar_ != null && panel_.hasSidebarWidget() &&
                              "left".equals(config.getSidebarLocation());

      double rightTargetSize;
      double sidebarTargetSize = -1;
      ArrayList<Double> leftTargetSize = new ArrayList<>();

      String currentZoomedColumn = getZoomedColumn();
      boolean unZooming = false;

      // A tracked pane zoom makes its column read as zoomed, and the
      // same-column branch below ends it through restoreLayout(). A request
      // for a different column would fall through to the per-column branches,
      // which never clear the pane-zoom bookkeeping -- leaving both a pane
      // zoom and a column zoom tracked at once, and a stale pane zoom re-zooms
      // the next pane that raises itself (#18448). End the pane zoom first and
      // re-apply the requested column zoom once the restore has settled, so
      // the column zoom records the restored widths as its prior state.
      if (maximizedWindow_ != null && !StringUtil.equals(currentZoomedColumn, columnId))
      {
         restoreLayout(() -> zoomColumn(columnId));
         return;
      }

      if (StringUtil.equals(currentZoomedColumn, columnId))
      {
         // A column can read as zoomed because a pane inside it is zoomed. Zoom
         // Chat goes through fullyMaximizeWindow, which makes the sidebar fill
         // the window, so getZoomedColumn() reports it. An un-zoom here puts the
         // widths back but leaves maximizedWindow_ set, and a stale zoom
         // re-zooms the next pane that raises itself (#18444). restoreLayout()
         // restores the same saved widths and clears the bookkeeping with them.
         if (maximizedWindow_ != null && widgetSizePriorToZoom_ >= 0)
         {
            restoreLayout();
            return;
         }

         if (widgetSizePriorToZoom_ < 0 ||
            (leftWidgetSizePriorToZoom_.size() != additionalSourceCount_))
         {
            // no prior position to restore to, just show defaults
            // (restoreColumnLayout also clears any zoom bookkeeping)
            restoreColumnLayout();
            return;
         }
         double scale = getZoomSnapshotScale();
         rightTargetSize = widgetSizePriorToZoom_ * scale;
         for (Double s : leftWidgetSizePriorToZoom_)
            leftTargetSize.add(s * scale);
         if ((sidebarOnRight || sidebarOnLeft) && sidebarSizePriorToZoom_ >= 0)
            sidebarTargetSize = sidebarSizePriorToZoom_ * scale;
         unZooming = true;
      }
      else if (StringUtil.equals(columnId, LEFT_COLUMN))
      {
         rightTargetSize = 0.0;
         if (sidebarOnRight || sidebarOnLeft)
            sidebarTargetSize = 0.0;
      }
      else if (StringUtil.equals(columnId, RIGHT_COLUMN))
      {
         rightTargetSize = panel_.getOffsetWidth();
         if (sidebarOnRight)
         {
            // When zooming right with sidebar on right, collapse sidebar to 0
            // and use 0 in the calculation (not the old sidebar width)
            sidebarTargetSize = 0.0;
            rightTargetSize -= sidebarTargetSize;  // Subtract 0, so full width
         }
         else if (sidebarOnLeft)
         {
            // When zooming right with sidebar on left, collapse sidebar to 0
            sidebarTargetSize = 0.0;
         }
      }
      else if (StringUtil.equals(columnId, SIDEBAR_COLUMN))
      {
         // When zooming sidebar, collapse all other columns
         rightTargetSize = 0.0;
         if (sidebarOnRight || sidebarOnLeft)
         {
            // Expand sidebar to full width
            sidebarTargetSize = panel_.getOffsetWidth();
         }
         else
         {
            // No sidebar visible, cannot zoom it
            Debug.logWarning("Cannot zoom sidebar when it is not visible");
            return;
         }
      }
      else
      {
         Debug.logWarning("Unexpected column identifier: " + columnId);
         return;
      }
      // Currently we cannot zoom on left widgets
      if (!unZooming)
      {
         for (int i=0; i<leftList_.size(); i++)
            leftTargetSize.add(0.0);
      }

      if (rightTargetSize < 0)
         rightTargetSize = 0.0;
      for (int i = 0; i < leftTargetSize.size(); i++)
      {
         if (leftTargetSize.get(i) < 0)
            leftTargetSize.set(i, 0.0);
      }

      if (unZooming)
      {
         widgetSizePriorToZoom_ = -1;
         sidebarSizePriorToZoom_ = -1;
         panelWidthPriorToZoom_ = -1;
         leftWidgetSizePriorToZoom_.clear();
      }
      else
      {
         if (widgetSizePriorToZoom_ < 0)
         {
            // right_ is always EAST, so getWidgetSize works in all cases
            widgetSizePriorToZoom_ = panel_.getWidgetSize(right_);
            panelWidthPriorToZoom_ = panel_.getOffsetWidth();
         }
         if ((sidebarOnRight || sidebarOnLeft) && sidebarSizePriorToZoom_ < 0)
            sidebarSizePriorToZoom_ = sidebar_.getOffsetWidth();
         if (leftWidgetSizePriorToZoom_.size() != leftList_.size())
         {
            for (Widget w : leftList_)
               leftWidgetSizePriorToZoom_.add(panel_.getWidgetSize(w));
         }
      }

      if (sidebarOnRight)
         resizeHorizontallyWithSidebarOnRight(rightTargetSize, leftTargetSize, sidebarTargetSize, () -> manageLayoutCommands());
      else if (sidebarOnLeft)
         resizeHorizontallyWithSidebarOnLeft(rightTargetSize, leftTargetSize, sidebarTargetSize, () -> manageLayoutCommands());
      else
         resizeHorizontally(rightTargetSize, leftTargetSize, () -> manageLayoutCommands());
   }

   /**
    * A layout pass made the column holding focus inert (#19181): a zoom, a
    * splitter drag, or a window resize. Move focus into the widest column,
    * unless something else has placed it by the time the layout settles.
    */
   private void onFocusedColumnCollapsed(Widget widestColumn)
   {
      Scheduler.get().scheduleDeferred(() ->
      {
         Element active = DomUtils.getActiveElement();
         if (active == null || active == Document.get().getBody() || A11y.isInert(active))
            focusPane(getFocusTargetIn(widestColumn));
      });
   }

   /**
    * The topmost pane showing in a column that has a tab to focus, else the
    * topmost pane showing at all, or null if none is. A tabset with no tabs
    * can be left open, e.g. by dragging its row splitter.
    */
   private LogicalWindow getFocusTargetIn(Widget column)
   {
      if (column == null)
         return null;

      LogicalWindow topmost = null;
      for (LogicalWindow window : getAllWindows())
      {
         if (window == null || !window.visible() ||
             !DomUtils.contains(column.getElement(), window.getNormal().getElement()))
         {
            continue;
         }

         Widget content = window.getNormal().getFillWidget();
         if (!(content instanceof WorkbenchTabPanel) ||
             ((WorkbenchTabPanel) content).getSelectedIndex() >= 0)
         {
            return window;
         }
         if (topmost == null)
            topmost = window;
      }
      return topmost;
   }

   /**
    * Whether a zoom hid the element that had focus when it began, so focus
    * should move into the zoomed pane: the columns a zoom collapses are inert
    * (#19181) and the quadrants it hides are not rendered, so the browser
    * would drop focus to the page body. False if anything has moved focus
    * since the zoom began.
    */
   private boolean zoomHidFocus(Element focusedBeforeZoom)
   {
      if (focusedBeforeZoom == null)
         return false;

      Element active = DomUtils.getActiveElement();
      if (active != focusedBeforeZoom && active != Document.get().getBody())
         return false;

      return A11y.isInert(focusedBeforeZoom) ||
             !DomUtils.isEffectivelyVisible(focusedBeforeZoom);
   }

   /**
    * Focus a pane that is already showing, without changing its selected tab.
    * focusWindow() handles source columns; it would switch the Console pane
    * to its Console tab, and takes any other pane, the sidebar included, for
    * TabSet2. A tabbed pane gets its selected tab focused.
    */
   private void focusPane(LogicalWindow window)
   {
      if (window == null)
         return;

      String name = window.getNormal().getName();
      if (name.contains(SourceColumnManager.COLUMN_PREFIX))
      {
         focusWindow(name);
         return;
      }

      // The Console pane has a tab bar only when it holds other tabs too.
      Widget content = window.getNormal().getFillWidget();
      if (window == getConsoleLogicalWindow() && !(content instanceof WorkbenchTabPanel))
      {
         consolePane_.focus();
         return;
      }
      if (!(content instanceof WorkbenchTabPanel))
         return;

      WorkbenchTabPanel panel = (WorkbenchTabPanel) content;
      if (panel.getSelectedIndex() >= 0)
      {
         // Some tabs take no focus here: Terminal focuses itself only when
         // its tab is selected. Those fall through to the selected tab.
         panel.getSelectedTab().setFocus();
         if (DomUtils.contains(window.getNormal().getElement(), DomUtils.getActiveElement()))
            return;
      }

      // A sidebar with no tabs (the default when Posit Assistant is off) shows
      // only its empty state; focus its Configure Panes button. An emptied
      // tabset shows nothing, but its frame still has its buttons.
      ArrayList<Element> controls = DomUtils.getFocusableElements(panel.getElement());
      if (controls.isEmpty())
         controls = DomUtils.getFocusableElements(window.getNormal().getElement());
      if (!controls.isEmpty())
         controls.get(0).focus();
   }

   public LogicalWindow getZoomedWindow()
   {
      return maximizedWindow_;
   }

   public ConsolePane getConsole()
   {
      return consolePane_;
   }

   public WorkbenchTabPanel getOwnerTabPanel(Tab tab)
   {
      return tabToPanel_.get(tab);
   }

   public boolean isChatInSidebar()
   {
      PaneConfig config = getCurrentConfig();
      JsArrayString sidebarTabs = config.getSidebar();
      if (sidebarTabs == null)
         return false;
      for (int i = 0; i < sidebarTabs.length(); i++)
      {
         if (sidebarTabs.get(i).equals(Tab.Chat.name()))
            return true;
      }
      return false;
   }

   /**
    * Returns true when the Chat pane is visible in the sidebar and is the
    * selected tab -- i.e., when a second click on the Assistant toolbar
    * button would dismiss it. Chat in a quadrant panel is not considered
    * "active" for this purpose because the button cannot dismiss it.
    */
   public boolean isChatActivatedInSidebar()
   {
      if (!isChatInSidebar())
         return false;

      if (sidebar_ == null)
         return false;

      if (!tabToIndex_.containsKey(Tab.Chat))
         return false;

      WorkbenchTabPanel panel = tabToPanel_.get(Tab.Chat);
      if (panel == null)
         return false;

      // If another window is maximized over the sidebar, Chat is not visible
      if (maximizedWindow_ != null)
      {
         LogicalWindow chatParent = panel.getParentWindow();
         if (chatParent != null && !chatParent.equals(maximizedWindow_))
            return false;
      }

      int chatIndex = tabToIndex_.get(Tab.Chat);
      return panel.getSelectedIndex() == chatIndex;
   }

   public LogicalWindow getSourceLogicalWindow()
   {
      return sourceLogicalWindows_.get(0);
   }

   /**
    * Puts the console pane back into MINIMIZE without moving focus. Called
    * when a background task that raised the pane for its own output (e.g.
    * Render) hands control back to the console after succeeding; a failed
    * task never gets here, so its output stays in view (#11622).
    */
   public void minimizeConsolePane()
   {
      LogicalWindow consoleWindow = getConsoleLogicalWindow();
      if (consoleWindow.getState() == WindowState.NORMAL)
      {
         consoleWindow.onWindowStateChange(
               new WindowStateChangeEvent(WindowState.MINIMIZE, true));
      }
   }

   public LogicalWindow getConsoleLogicalWindow()
   {
      return panesByName_.get(PaneManager.CONSOLE_PANE);
   }

   /**
    * The current sidebar window, kept while the sidebar is hidden. showSidebar()
    * replaces it when it shows a hidden sidebar, so look it up each time.
    */
   private LogicalWindow getSidebarWindow()
   {
      return panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR);
   }

   public int syncAdditionalColumnCount(int count, boolean refreshDisplay)
   {
      // make sure additionalSourceCount_ is up to date
      additionalSourceCount_ = sourceColumnManager_.getSize() - 1;

      if (count == additionalSourceCount_)
         return additionalSourceCount_;

      if (count > additionalSourceCount_)
      {
         int difference = count - additionalSourceCount_;
         for (int i = 0; i < difference; i++)
         {
            if (refreshDisplay)
               createAndDisplaySourceColumn();
            else
               sourceColumnManager_.add();
         }
      }
      else
      {
         ArrayList<String> removedColumns = sourceColumnManager_.consolidateColumns(count + 1);
         if (refreshDisplay)
         {
            for (String name : removedColumns)
               closeSourceWindow(name);
         }
      }
      additionalSourceCount_ = sourceColumnManager_.getSize() - 1;
      return additionalSourceCount_;
   }

   private void createAndDisplaySourceColumn()
   {
      // addLeftWidget rebuilds the split panel and re-applies persisted or
      // default column widths, undrawing any active zoom (#18448).
      endZoomBeforeRelayout();

      ColumnName name = createSourceColumn();
      Widget panel = createSourceColumnWindow(name.getName(), name.getAccessibleName());
      panel_.addLeftWidget(panel);
   }

   private ColumnName createSourceColumn()
   {
      PaneConfig.addSourcePane();
      ColumnName name = sourceColumnManager_.add();
      additionalSourceCount_ = sourceColumnManager_.getSize() - 1;
      return name;
   }

   private Widget createSourceColumnWindow(String name, String accessibleName)
   {
      if (panesByName_.get(name) != null)
         return panesByName_.get(name).getNormal();
      panesByName_.put(name, createSource(name, accessibleName, sourceColumnManager_.getWidget(name)));

      PaneConfig paneConfig = getCurrentConfig();
      userPrefs_.panes().setGlobalValue(PaneConfig.create(
         JsArrayUtil.copy(paneConfig.getQuadrants()),
         paneConfig.getTabSet1(),
         paneConfig.getTabSet2(),
         paneConfig.getHiddenTabSet(),
         paneConfig.getConsoleLeftOnTop(),
         paneConfig.getConsoleRightOnTop(),
         additionalSourceCount_,
         paneConfig.getSidebar(),
         paneConfig.getSidebarVisible(),
         paneConfig.getSidebarLocation()).cast());
      userPrefs_.writeUserPrefs();

      return panesByName_.get(name).getNormal();
   }

   @SuppressWarnings("unlikely-arg-type")
   public void closeSourceWindow(String name)
   {
      // hide the original source window
      if (StringUtil.equals(name, SourceColumnManager.MAIN_SOURCE_NAME))
         getSourceLogicalWindow().onWindowStateChange(
               new WindowStateChangeEvent(WindowState.HIDE));
      else
      {
         // removeLeftWidget rebuilds the split panel and re-applies persisted or
         // default column widths, undrawing any active zoom (#18448).
         endZoomBeforeRelayout();

         SourceColumn column = sourceColumnManager_.getByName(name);
         if (column != null)
            sourceColumnManager_.closeColumn(column, true);

         for (LogicalWindow window : sourceLogicalWindows_)
         {
            if (window.equals(panesByName_.get(name)))
            {
               leftList_.remove(window);
               panesByName_.remove(name);
               panel_.removeLeftWidget(window.getNormal());
               sourceLogicalWindows_.remove(window);
               break;
            }
         }

         additionalSourceCount_ = sourceColumnManager_.getSize() - 1;
         PaneConfig paneConfig = getCurrentConfig();
         userPrefs_.panes().setGlobalValue(PaneConfig.create(
            JsArrayUtil.copy(paneConfig.getQuadrants()),
            paneConfig.getTabSet1(),
            paneConfig.getTabSet2(),
            paneConfig.getHiddenTabSet(),
            paneConfig.getConsoleLeftOnTop(),
            paneConfig.getConsoleRightOnTop(),
            additionalSourceCount_,
            paneConfig.getSidebar(),
            paneConfig.getSidebarVisible(),
            paneConfig.getSidebarLocation()).cast());
         userPrefs_.writeUserPrefs();
      }
   }

   private DualWindowLayoutPanel createSplitWindow(LogicalWindow top,
                                                   LogicalWindow bottom,
                                                   String name,
                                                   double bottomDefaultPct,
                                                   int splitterSize)
   {
      return new DualWindowLayoutPanel(
            eventBus_,
            top,
            bottom,
            session_,
            name,
            WindowState.NORMAL,
            (int) (Window.getClientHeight()*bottomDefaultPct),
            splitterSize);
   }

   private LogicalWindow createConsole()
   {
      String frameName = PaneManager.CONSOLE_PANE;
      
      PrimaryWindowFrame frame = new PrimaryWindowFrame(frameName, null);
      frame.setTitleWidget(new ConsoleInterpreterVersion(false));

      ToolbarButton goToWorkingDirButton =
            commands_.goToWorkingDir().createToolbarButton();
      goToWorkingDirButton.addStyleName(
            ThemeResources.INSTANCE.themeStyles().windowFrameToolbarButton());

      LogicalWindow logicalWindow =
            new LogicalWindow(frame, new MinimizedWindowFrame(frameName, frameName));
      hookPaneMaximize(frame, logicalWindow);
      hookMinimizedFocus(logicalWindow);

      consoleTabPanel_ = new ConsoleTabPanel(
            frame,
            logicalWindow,
            consolePane_,
            compilePdfTab_,
            findOutputTab_,
            sourceCppTab_,
            renderRmdTab_,
            deployContentTab_,
            markersTab_,
            terminalTab_,
            eventBus_,
            goToWorkingDirButton,
            testsTab_,
            dataTab_,
            jobsTab_,
            launcherJobsTab_);

      consoleTabPanel_.addLayoutStyles(frame.getElement());

      return logicalWindow;
   }

   private LogicalWindow createSource(String frameName, String accessibleName, Widget display)
   {
      boolean showMinMaxButtons = StringUtil.equals(frameName, SourceColumnManager.MAIN_SOURCE_NAME);
      WindowFrame sourceFrame = new WindowFrame(frameName, accessibleName, showMinMaxButtons);
      sourceFrame.setFillWidget(display);
      LogicalWindow sourceWindow = new LogicalWindow(
            sourceFrame,
            new MinimizedWindowFrame(frameName, accessibleName));
      hookMinimizedFocus(sourceWindow);
      // Additional source columns have no maximize gesture. They have no
      // maximize button, no PrimaryWindowFrame title bar, and no
      // ModuleTabLayoutPanel tab bar to double-click. So there is nothing to
      // hook for them.
      if (showMinMaxButtons)
         hookPaneMaximize(sourceFrame, sourceWindow);
      sourceWindow.transitionToState(WindowState.NORMAL);
      sourceLogicalWindows_.add(sourceWindow);
      return sourceWindow;
   }

   private
         Triad<LogicalWindow, WorkbenchTabPanel, MinimizedModuleTabLayoutPanel>
         createTabSet(String persisterName, ArrayList<Tab> tabs)
   {
      // For sidebar, show maximize (for zoom) and close buttons; other tabsets show maximize and minimize
      boolean isSidebar = StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR);
      boolean showMaximizeButton = true;  // All tabsets get maximize button
      boolean showMinimizeButton = !isSidebar;  // Sidebar doesn't get minimize button
      final WindowFrame frame = new WindowFrame(persisterName, persisterName, showMaximizeButton, showMinimizeButton, isSidebar);
      final MinimizedModuleTabLayoutPanel minimized = new MinimizedModuleTabLayoutPanel(persisterName);
      final LogicalWindow logicalWindow = new LogicalWindow(frame, minimized);
      hookMinimizedFocus(logicalWindow);

      // Wire sidebar button handlers. The sidebar maximizes by a zoom of its
      // column, not its quadrant. But it can still be the pane-zoomed window,
      // because Zoom Chat goes through zoomTab and fullyMaximizeWindow. The
      // un-zoom branch of zoomColumn does not clear the pane-zoom bookkeeping,
      // so the sidebar needs the same zoom-aware dispatch as the other tabsets
      // (#18444).
      if (isSidebar)
      {
         frame.setMaximizeAction(() ->
         {
            if (equals(logicalWindow, maximizedWindow_))
               restoreLayout();
            else
               commands_.layoutZoomSidebar().execute();
         });
         frame.setCloseClickHandler(() -> setSidebarPref(false));
      }
      else
      {
         hookPaneMaximize(frame, logicalWindow);
      }

      // Only pass commands to sidebar for the empty state feature
      final WorkbenchTabPanel tabPanel = new WorkbenchTabPanel(frame, logicalWindow, persisterName,
         isSidebar, isSidebar ? commands_ : null);

      if (StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_TABSET1))
         tabs1_ = tabs;
      else if (StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_TABSET2))
         tabs2_ = tabs;
      else if (StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET))
         hiddenTabs_ = tabs;

      populateTabPanel(tabs, tabPanel, minimized);

      frame.setFillWidget(tabPanel);

      minimized.addSelectionHandler(integerSelectionEvent ->
      {
         int tab = integerSelectionEvent.getSelectedItem();
         tabPanel.selectTab(tab);
      });

      tabPanel.addSelectionHandler(integerSelectionEvent ->
      {
         int index = integerSelectionEvent.getSelectedItem();
         minimized.setSelectedIndex(index);
         WorkbenchTab selected = tabPanel.getTab(index);
         lastSelectedTab_ = workbenchTabToTab(selected);
         session_.persistClientState();
         eventBus_.fireEvent(new ChatPaneActiveEvent(isChatActivatedInSidebar()));
      });

      if (StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_SIDEBAR))
      {
         // The sidebar is the one tabset that gets recreated -- on every show
         // and on location changes. A ClientStateValue registers permanently
         // on the event bus, so a fresh instance per recreation would retain
         // every abandoned panel and could persist the cleared panel's
         // selected index (-1) over the live one's (#18448). Reuse one
         // instance and repoint it.
         if (sidebarTabStateValue_ == null)
         {
            sidebarTabStateValue_ = new SelectedTabStateValue(persisterName, tabPanel);
         }
         else
         {
            sidebarTabStateValue_.setTabPanel(tabPanel);

            // Reusing the state value skips onInit's selection restore, so
            // re-select the tab the outgoing panel had (captured by
            // clearSidebarCache). selectTab no-ops when the tab is no longer
            // in the sidebar.
            if (sidebarSelectedTab_ != null)
            {
               tabPanel.selectTab(sidebarSelectedTab_);
               sidebarSelectedTab_ = null;
            }
         }
      }
      else if (!StringUtil.equals(persisterName, UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET))
      {
         new SelectedTabStateValue(persisterName, tabPanel);
      }

      return new Triad<>(
         logicalWindow,
         tabPanel,
         minimized);
   }

   /**
    * A minimized pane's tabs and Restore and Maximize buttons hide the strip
    * they sit on, and with it the element that had focus, so the browser
    * would drop focus to the page body. Move focus into the pane instead,
    * unless focus is still elsewhere: clicking a minimized tab doesn't take it.
    */
   private void hookMinimizedFocus(LogicalWindow window)
   {
      MinimizedWindowFrame minimized = window.getMinimized();
      minimized.addWindowStateChangeHandler(event ->
         Scheduler.get().scheduleDeferred(() ->
         {
            // An animated layout also focuses the pane when it ends
            // (AnimationHelper), unconditionally but through WindowFrame.focus(),
            // which reaches only CanFocus widgets; most panes have none.
            Element active = DomUtils.getActiveElement();
            if (active == null || active == Document.get().getBody() ||
                minimized.getElement().isOrHasChild(active))
               focusPane(window);
         }));
   }

   private Tab workbenchTabToTab(WorkbenchTab tab)
   {
      return wbTabToTab_.get(tab);
   }

   private void populateTabPanel(ArrayList<Tab> tabs,
                                 WorkbenchTabPanel tabPanel,
                                 MinimizedModuleTabLayoutPanel minimized)
   {
      recordTabs(tabs, tabPanel);

      ArrayList<WorkbenchTab> tabList = new ArrayList<>();
      for (Tab tab : tabs)
         tabList.add(getTab(tab));
      tabPanel.setTabs(tabList);

      ArrayList<String> labels = new ArrayList<>();
      for (Tab tab : tabs)
      {
         if (!getTab(tab).isSuppressed())
            labels.add(getTabLabel(tab));
      }
      minimized.setTabs(labels.toArray(new String[labels.size()]), tabPanel.getSelectedIndex());
   }

   /**
    * Record the panel that each tab belongs to, and its index there.
    */
   private void recordTabs(ArrayList<Tab> tabs, WorkbenchTabPanel tabPanel)
   {
      int tabIdx = 0;
      for (Tab tab : tabs)
      {
         WorkbenchTab wbTab = getTab(tab);

         wbTabToTab_.put(wbTab, tab);
         tabToPanel_.put(tab, tabPanel);

         // exclude suppressed tabs from the index since they aren't added to
         // the panel
         if (!wbTab.isSuppressed())
            tabToIndex_.put(tab, tabIdx++);
      }
   }

   private String getTabLabel(Tab tab)
   {
      switch (tab)
      {
         case VCS:
         case Presentation:
         // The "Presentations" tab should always be displayed as "Presentation" (since 
         // the tab only shows a single presentation at a time. We named it "Presentations"
         // under the hood so it wouldn't conflict in config with the existing 
         // Presentation tab
         case Presentations:
         case Connections:
            return getTab(tab).getTitle();
         default:
            return tab.toString();
      }
   }

   private Tab tabForName(String name)
   {
      if (name.equalsIgnoreCase(HISTORY_PANE))
         return Tab.History;
      if (name.equalsIgnoreCase(FILES_PANE))
         return Tab.Files;
      if (name.equalsIgnoreCase(PLOTS_PANE))
         return Tab.Plots;
      if (name.equalsIgnoreCase(PACKAGES_PANE))
         return Tab.Packages;
      if (name.equalsIgnoreCase(HELP_PANE))
         return Tab.Help;
      if (name.equalsIgnoreCase(VCS_PANE))
         return Tab.VCS;
      if (name.equalsIgnoreCase(TUTORIAL_PANE))
         return Tab.Tutorial;
      if (name.equalsIgnoreCase(CHAT_PANE))
         return Tab.Chat;
      if (name.equalsIgnoreCase(BUILD_PANE))
         return Tab.Build;
      if (name.equalsIgnoreCase(PRESENTATION_PANE))
         return Tab.Presentation;
      if (name.equalsIgnoreCase(PRESENTATIONS_PANE))
         return Tab.Presentations;
      if (name.equalsIgnoreCase(ENVIRONMENT_PANE))
         return Tab.Environment;
      if (name.equalsIgnoreCase(VIEWER_PANE))
         return Tab.Viewer;
      if (name.equalsIgnoreCase(CONNECTIONS_PANE))
         return Tab.Connections;
      if (name.equalsIgnoreCase(UserPrefsAccessor.Panes.QUADRANTS_SOURCE))
         return Tab.Source;
      if (name.equalsIgnoreCase(CONSOLE_PANE))
         return Tab.Console;
      if (name.equalsIgnoreCase(SOURCE_COLUMN))
         return Tab.SourceColumn;

      return null;
   }

   private AppCommand getLayoutCommandForTab(Tab tab)
   {
      if (tab == null)
         return commands_.layoutEndZoom();

      switch (tab)
      {
      case Build:        return commands_.layoutZoomBuild();
      case Console:      return commands_.layoutZoomConsole();
      case Environment:  return commands_.layoutZoomEnvironment();
      case Files:        return commands_.layoutZoomFiles();
      case Help:         return commands_.layoutZoomHelp();
      case History:      return commands_.layoutZoomHistory();
      case Packages:     return commands_.layoutZoomPackages();
      case Plots:        return commands_.layoutZoomPlots();
      case Source:       return commands_.layoutZoomSource();
      case SourceColumn: return commands_.layoutZoomSource();
      case VCS:          return commands_.layoutZoomVcs();
      case Tutorial:     return commands_.layoutZoomTutorial();
      case Chat:         return commands_.layoutZoomChat();
      case Viewer:       return commands_.layoutZoomViewer();
      case Connections:  return commands_.layoutZoomConnections();
      case Presentations: return commands_.layoutZoomPresentation2();
      default:
         throw new IllegalArgumentException("Unexpected tab '" + tab.toString() + "'");
      }
   }

   private void manageLayoutCommands()
   {
      List<AppCommand> layoutCommands = getLayoutCommands();
      AppCommand activeCommand = getLayoutCommandForTab(maximizedTab_);

      for (AppCommand command : layoutCommands)
         command.setChecked(activeCommand.equals(command));

      // manage console left/right commands
      boolean maximized = maximizedTab_ != null;
      commands_.layoutConsoleOnLeft().setVisible(!maximized);
      commands_.layoutConsoleOnRight().setVisible(!maximized);
      if (!maximized)
      {
         PaneConfig config = getCurrentConfig();
         commands_.layoutConsoleOnLeft().setChecked(config.getConsoleLeft());
         commands_.layoutConsoleOnRight().setChecked(config.getConsoleRight());
      }
      else
      {
         commands_.layoutConsoleOnLeft().setVisible(false);
         commands_.layoutConsoleOnRight().setVisible(false);
      }

      manageSidebarCommands();
      manageZoomColumnCommands();
   }

   private void manageZoomColumnCommands()
   {
      boolean zoomLeftChecked = false;
      boolean zoomRightChecked = false;
      boolean zoomSidebarChecked = false;

      String column = getZoomedColumn();
      if (StringUtil.equals(column, LEFT_COLUMN))
         zoomLeftChecked = true;
      else if (StringUtil.equals(column, RIGHT_COLUMN))
         zoomRightChecked = true;
      else if (StringUtil.equals(column, SIDEBAR_COLUMN))
         zoomSidebarChecked = true;

      commands_.layoutZoomLeftColumn().setChecked(zoomLeftChecked);
      commands_.layoutZoomRightColumn().setChecked(zoomRightChecked);
      commands_.layoutZoomSidebar().setChecked(zoomSidebarChecked);

      PaneConfig config = getCurrentConfig();
      boolean isSidebarVisible = config.getSidebarVisible();
      commands_.layoutZoomSidebar().setEnabled(isSidebarVisible);

      // Update sidebar maximize button state to reflect zoom state
      LogicalWindow sidebarWindow = getSidebarWindow();
      if (sidebarWindow != null)
      {
         WindowFrame sidebarFrame = sidebarWindow.getNormal();
         if (sidebarFrame != null)
         {
            sidebarFrame.setMaximizedDependentState(
               zoomSidebarChecked ? WindowState.MAXIMIZE : WindowState.NORMAL);
         }
      }
   }

   private void manageSidebarCommands()
   {
      PaneConfig config = getCurrentConfig();
      boolean isSidebarVisible = config.getSidebarVisible();

      commands_.focusSidebarSeparator().setEnabled(isSidebarVisible);
   }

   private void manageChatCommands()
   {
      boolean paiEnabled = paiUtil_.isPositAssistantEnabled();
      boolean showPaiUi = paiEnabled && !isTabHidden(Tab.Chat);
      commands_.activateChat().setVisible(showPaiUi);
      commands_.layoutZoomChat().setVisible(showPaiUi);
      commands_.assistantPaneToggle().setVisible(
            showPaiUi && paiUtil_.isChatProviderPosit());

      // The chat window commands only apply to Posit Assistant; hide them when
      // it is unavailable (their enabled state is managed by ChatPresenter).
      commands_.popOutChat().setVisible(paiEnabled);
      commands_.returnChatToMain().setVisible(paiEnabled);

      // Administrator-managed installation hides the update check: the
      // backend refuses it, and any leftover user-level copy is inert.
      boolean installEnabled = paiUtil_.isPositAssistantInstallationEnabled();
      commands_.checkForPositAssistantUpdates().setVisible(
            paiEnabled && installEnabled);
   }

   private boolean isTabHidden(Tab tab)
   {
      WorkbenchTabPanel panel = getOwnerTabPanel(tab);
      if (panel == null)
         return true;
      LogicalWindow parent = panel.getParentWindow();
      if (parent == null)
         return true;
      return parent == panesByName_.get(UserPrefsAccessor.Panes.QUADRANTS_HIDDENTABSET);
   }

   private List<AppCommand> getLayoutCommands()
   {
      List<AppCommand> commands = new ArrayList<>();

      commands.add(commands_.layoutEndZoom());
      commands.add(commands_.layoutZoomBuild());
      commands.add(commands_.layoutZoomConsole());
      commands.add(commands_.layoutZoomEnvironment());
      commands.add(commands_.layoutZoomFiles());
      commands.add(commands_.layoutZoomHelp());
      commands.add(commands_.layoutZoomHistory());
      commands.add(commands_.layoutZoomPackages());
      commands.add(commands_.layoutZoomPlots());
      commands.add(commands_.layoutZoomSource());
      commands.add(commands_.layoutZoomVcs());
      commands.add(commands_.layoutZoomTutorial());
      commands.add(commands_.layoutZoomViewer());
      commands.add(commands_.layoutZoomConnections());
      commands.add(commands_.layoutZoomPresentation2());
      if (paiUtil_.isPositAssistantEnabled())
         commands.add(commands_.layoutZoomChat());

      return commands;
   }

   private int getColumnCount()
   {
      return additionalSourceCount_ + 2;
   }

   private PaneConfig getCurrentConfig()
   {
      PaneConfig config = userPrefs_.panes().getValue().cast();

      // use default config if pref isn't set yet
      if (config == null)
         return PaneConfig.createDefault();

      return config;
   }

   private void clearFocusIndicator()
   {
      if (lastFocusedWindow_ != null)
      {
         lastFocusedWindow_.showWindowFocusIndicator(false);
         lastFocusedWindow_ = null;
      }
   }

   private final EventBus eventBus_;
   private final Session session_;
   private final Commands commands_;
   private final UserPrefs userPrefs_;
   private final PaiUtil paiUtil_;
   private final FindOutputTab findOutputTab_;
   private final WorkbenchTab compilePdfTab_;
   private final WorkbenchTab sourceCppTab_;
   private final ConsolePane consolePane_;
   private final FileTypeRegistry fileTypeRegistry_;
   private final Source source_;
   private final SourceColumnManager sourceColumnManager_;
   private final WorkbenchTab historyTab_;
   private final WorkbenchTab filesTab_;
   private final WorkbenchTab plotsTab_;
   private final WorkbenchTab packagesTab_;
   private final WorkbenchTab helpTab_;
   private final WorkbenchTab vcsTab_;
   private final WorkbenchTab buildTab_;
   private final WorkbenchTab presentationTab_;
   private final WorkbenchTab presentation2Tab_;
   private final WorkbenchTab connectionsTab_;
   private final WorkbenchTab environmentTab_;
   private final WorkbenchTab viewerTab_;
   private final WorkbenchTab renderRmdTab_;
   private final WorkbenchTab deployContentTab_;
   private final MarkersOutputTab markersTab_;
   private final WorkbenchTab terminalTab_;
   private final WorkbenchTab testsTab_;
   private final WorkbenchTab jobsTab_;
   private final WorkbenchTab launcherJobsTab_;
   private final WorkbenchTab dataTab_;
   private final WorkbenchTab tutorialTab_;
   private final WorkbenchTab chatTab_;
   private final OptionsLoader.Shim optionsLoader_;
   private final Provider<GlobalDisplay> pGlobalDisplay_;
   private final MainSplitPanel panel_;
   private final ArrayList<LogicalWindow> sourceLogicalWindows_ = new ArrayList<>();
   private final HashMap<Tab, WorkbenchTabPanel> tabToPanel_ = new HashMap<>();
   private final HashMap<Tab, Integer> tabToIndex_ = new HashMap<>();
   private final HashMap<WorkbenchTab, Tab> wbTabToTab_ = new HashMap<>();
   private HashMap<String, LogicalWindow> panesByName_;
   private final DualWindowLayoutPanel center_;
   private final DualWindowLayoutPanel right_;
   private final ArrayList<Widget> leftList_ = new ArrayList<>();
   // The quadrants only; getAllWindows() adds the sidebar and source columns.
   private ArrayList<LogicalWindow> panes_;
   private ConsoleTabPanel consoleTabPanel_;
   private WorkbenchTabPanel tabSet1TabPanel_;
   private MinimizedModuleTabLayoutPanel tabSet1MinPanel_;
   private WorkbenchTabPanel tabSet2TabPanel_;
   private MinimizedModuleTabLayoutPanel tabSet2MinPanel_;
   private WorkbenchTabPanel hiddenTabSetTabPanel_;
   private MinimizedModuleTabLayoutPanel hiddenTabSetMinPanel_;
   private SelectedTabStateValue sidebarTabStateValue_;
   private WorkbenchTab sidebarSelectedTab_;
   private Widget sidebar_;
   private PaneConfig previousPaneConfig_;

   // Zoom-related members ----
   private Tab lastSelectedTab_ = null;
   private LogicalWindow maximizedWindow_ = null;
   private LogicalWindow lastFocusedWindow_ = null;
   private Tab maximizedTab_ = null;
   private double widgetSizePriorToZoom_ = -1;
   private double sidebarSizePriorToZoom_ = -1;
   private double panelWidthPriorToZoom_ = -1;
   private final ArrayList<Double> leftWidgetSizePriorToZoom_ = new ArrayList<>();

   private ArrayList<Tab> tabs1_;
   private ArrayList<Tab> tabs2_;
   private ArrayList<Tab> hiddenTabs_;

   private int additionalSourceCount_; // this does not include the main source
   public final static int MAX_COLUMN_COUNT = 3;
   private static final UIConstants constants_ = GWT.create(UIConstants.class);

   // Internal identifiers for the workbench tabs
   public static final String CONSOLE_PANE = "Console"; //$NON-NLS-1$
   public static final String HISTORY_PANE = "History"; //$NON-NLS-1$
   public static final String FILES_PANE = "Files"; //$NON-NLS-1$
   public static final String PLOTS_PANE = "Plots"; //$NON-NLS-1$
   public static final String PACKAGES_PANE = "Packages"; //$NON-NLS-1$
   public static final String HELP_PANE = "Help"; //$NON-NLS-1$
   public static final String VCS_PANE = "VCS"; //$NON-NLS-1$
   public static final String BUILD_PANE = "Build"; //$NON-NLS-1$
   public static final String PRESENTATION_PANE = "Presentation"; //$NON-NLS-1$
   public static final String PRESENTATIONS_PANE = "Presentations"; //$NON-NLS-1$
   public static final String CONNECTIONS_PANE = "Connections"; //$NON-NLS-1$
   public static final String ENVIRONMENT_PANE = "Environment"; //$NON-NLS-1$
   public static final String VIEWER_PANE = "Viewer"; //$NON-NLS-1$
   public static final String COMPILE_PDF_PANE = "Compile PDF"; //$NON-NLS-1$
   public static final String SOURCE_CPP_PANE = "Source Cpp"; //$NON-NLS-1$
   public static final String RMARKDOWN_PANE = "R Markdown"; //$NON-NLS-1$
   public static final String DEPLOY_PANE = "Deploy"; //$NON-NLS-1$
   public static final String TERMINAL_PANE = "Terminal"; //$NON-NLS-1$
   public static final String TESTS_PANE = "Tests"; //$NON-NLS-1$
   public static final String JOBS_PANE = "Jobs"; //$NON-NLS-1$
   public static final String LAUNCHER_PANE = "Launcher"; //$NON-NLS-1$
   public static final String DATA_OUTPUT_PANE = "Data Output"; //$NON-NLS-1$
   public static final String TUTORIAL_PANE = "Tutorial"; //$NON-NLS-1$
   public static final String CHAT_PANE = "Chat"; //$NON-NLS-1$
   public static final String SOURCE_COLUMN = "SourceColumn"; //$NON-NLS-1$
   public static final String FIND_PANE = "Find"; //$NON-NLS-1$
   public static final String MARKERS_PANE = "Markers"; //$NON-NLS-1$
}
