/*
 * WorkbenchTabPanel.java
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
import java.util.HashMap;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.HandlerRegistrations;
import org.rstudio.core.client.events.EnsureHeightEvent;
import org.rstudio.core.client.events.EnsureVisibleEvent;
import org.rstudio.core.client.events.HasEnsureHeightHandlers;
import org.rstudio.core.client.events.HasEnsureVisibleHandlers;
import org.rstudio.core.client.layout.LogicalWindow;
import org.rstudio.core.client.theme.ModuleTabLayoutPanel;
import org.rstudio.core.client.theme.TabStripKeys;
import org.rstudio.core.client.theme.WindowFrame;
import org.rstudio.core.client.theme.res.ThemeStyles;
import org.rstudio.core.client.widget.ThemedButton;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.core.client.widget.model.ProvidesBusy;
import org.rstudio.studio.client.workbench.commands.Commands;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.Style;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.event.dom.client.KeyDownEvent;
import com.google.gwt.event.dom.client.KeyUpEvent;
import com.google.gwt.event.logical.shared.HasSelectionHandlers;
import com.google.gwt.event.logical.shared.SelectionHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.FlowPanel;
import com.google.gwt.user.client.ui.HTML;
import com.google.gwt.user.client.ui.LayoutPanel;
import com.google.gwt.user.client.ui.ProvidesResize;
import com.google.gwt.user.client.ui.RequiresResize;
import com.google.gwt.user.client.ui.Widget;

class WorkbenchTabPanel
      extends Composite
      implements RequiresResize,
                 ProvidesResize,
                 HasSelectionHandlers<Integer>,
                 HasEnsureVisibleHandlers,
                 HasEnsureHeightHandlers
{
   public WorkbenchTabPanel(WindowFrame owner, LogicalWindow parentWindow, String tabListName,
                            boolean showTitleWhenNoTabs, Commands commands)
   {
      final int UTILITY_AREA_SIZE = 52;
      panel_ = new LayoutPanel();

      parentWindow_ = parentWindow;

      tabPanel_ = new ModuleTabLayoutPanel(owner, tabListName);
      tabPanel_.setActivateHandler(index -> selectTab(index.intValue()));
      tabPanel_.addDomHandler(event -> onTabKey(event.getNativeEvent()), KeyDownEvent.getType());
      tabPanel_.addDomHandler(event -> onTabKey(event.getNativeEvent()), KeyUpEvent.getType());
      panel_.add(tabPanel_);
      panel_.setWidgetTopBottom(tabPanel_, 0, Unit.PX, 0, Unit.PX);
      panel_.setWidgetLeftRight(tabPanel_, 0, Unit.PX, 0, Unit.PX);

      tabPanel_.setSize("100%", "100%");
      tabPanel_.addStyleDependentName("Workbench");

      utilPanel_ = new HTML();
      utilPanel_.setStylePrimaryName(ThemeStyles.INSTANCE.multiPodUtilityArea());
      utilPanel_.addStyleName(ThemeStyles.INSTANCE.rstheme_multiPodUtilityTabArea());
      panel_.add(utilPanel_);
      panel_.setWidgetRightWidth(utilPanel_,
                                 0, Unit.PX,
                                 UTILITY_AREA_SIZE, Unit.PX);
      panel_.setWidgetTopHeight(utilPanel_, 0, Unit.PX, 22, Unit.PX);

      // Create title for when there are no tabs
      if (showTitleWhenNoTabs)
      {
         sidebarTitlePanel_ = new HTML(constants_.sidebarTitleText());
         sidebarTitlePanel_.setStylePrimaryName(ThemeStyles.INSTANCE.multiPodUtilityArea());
         sidebarTitlePanel_.addStyleName(ThemeStyles.INSTANCE.title());
         Style titleStyle = sidebarTitlePanel_.getElement().getStyle();
         titleStyle.setLineHeight(22, Unit.PX);
         titleStyle.setPaddingLeft(8, Unit.PX);
         titleStyle.setProperty("display", "flex");
         titleStyle.setProperty("alignItems", "center");
         panel_.add(sidebarTitlePanel_);
         panel_.setWidgetLeftRight(sidebarTitlePanel_, 0, Unit.PX, UTILITY_AREA_SIZE, Unit.PX);
         panel_.setWidgetTopHeight(sidebarTitlePanel_, 0, Unit.PX, 22, Unit.PX);
      }

      // Create empty state widget for when there are no tabs
      if (commands != null)
      {
         // Outer container that fills the entire space
         FlowPanel emptyStateContainer = new FlowPanel();

         // Inner content with text and button
         FlowPanel emptyStateContent = new FlowPanel();
         Style contentStyle = emptyStateContent.getElement().getStyle();
         contentStyle.setProperty("display", "flex");
         contentStyle.setProperty("flexDirection", "column");
         contentStyle.setProperty("alignItems", "center");
         contentStyle.setTextAlign(Style.TextAlign.CENTER);

         // Add explanatory text
         HTML noTabsText = new HTML(constants_.noTabsAssignedText());
         noTabsText.getElement().getStyle().setMarginBottom(12, Unit.PX);
         noTabsText.addStyleName(ThemeStyles.INSTANCE.subtitle());
         emptyStateContent.add(noTabsText);

         ThemedButton configureButton = new ThemedButton(constants_.configurePanesButtonText(), event -> {
            commands.paneLayout().execute();
         });
         ElementIds.assignElementId(configureButton, ElementIds.CUSTOMIZE_PANES_BUTTON);
         emptyStateContent.add(configureButton);

         emptyStateContainer.add(emptyStateContent);

         emptyStatePanel_ = emptyStateContainer;
         panel_.add(emptyStatePanel_);
         panel_.setWidgetTopBottom(emptyStatePanel_, 0, Unit.PX, 0, Unit.PX);
         panel_.setWidgetLeftRight(emptyStatePanel_, 0, Unit.PX, 0, Unit.PX);
      }

      initWidget(panel_);
      updateEmptyStateVisibility();
   }

   @Override
   protected void onLoad()
   {
      super.onLoad();

      releaseOnUnload_.add(tabPanel_.addBeforeSelectionHandler(beforeSelectionEvent ->
      {
         if (clearing_)
            return;

         if (getSelectedIndex() >= 0)
         {
            int unselectedTab = getSelectedIndex();
            if (unselectedTab < tabs_.size())
            {
               WorkbenchTab lastTab = tabs_.get(unselectedTab);
               lastTab.onBeforeUnselected();
            }
         }

         int selectedTab = beforeSelectionEvent.getItem().intValue();
         if (selectedTab < tabs_.size())
         {
            WorkbenchTab tab = tabs_.get(selectedTab);
            tab.onBeforeSelected();
         }
      }));
      releaseOnUnload_.add(tabPanel_.addSelectionHandler(selectionEvent ->
      {
         if (clearing_)
            return;

         WorkbenchTab pane = tabs_.get(selectionEvent.getSelectedItem().intValue());
         pane.onSelected();
      }));

      int selectedIndex = tabPanel_.getSelectedIndex();
      if (selectedIndex >= 0)
      {
         WorkbenchTab tab = tabs_.get(selectedIndex);
         tab.onBeforeSelected();
         tab.onSelected();
      }
   }

   @Override
   protected void onUnload()
   {
      releaseOnUnload_.removeHandler();

      super.onUnload();
   }

   public void setTabs(ArrayList<WorkbenchTab> tabs)
   {
      if (areTabsIdentical(tabs))
         return;

      if (!removeMissingTab(tabs))
      {
         removeAllTabs();
         for (WorkbenchTab tab : tabs)
            add(tab);
      }

      updateEmptyStateVisibility();
   }

   private void removeAllTabs()
   {
      clearing_ = true;
      for (HandlerRegistrations registrations : tabEventRegistrations_.values())
         registrations.detach();
      tabEventRegistrations_.clear();
      tabPanel_.clear();
      tabs_.clear();
      clearing_ = false;
   }

   /**
    * If the given tabs are the current ones less one, removes that one and
    * leaves the rest alone, which keeps the selection, focus, and iframes in
    * other tabs loaded.
    *
    * @return Whether that was the change to make.
    */
   private boolean removeMissingTab(ArrayList<WorkbenchTab> tabs)
   {
      // In case tab panels were removed implicitly (such as Console)
      if (tabPanel_.getWidgetCount() != tabs_.size())
         return false;

      ArrayList<WorkbenchTab> remaining = new ArrayList<>(tabs_);
      remaining.retainAll(tabs);
      if (remaining.size() != tabs_.size() - 1 || !remaining.equals(tabs))
         return false;

      int index = 0;
      while (index < remaining.size() && tabs_.get(index) == remaining.get(index))
         index++;

      // Update the list first: removing the selected tab selects another, and
      // the selection handlers look that up in the list.
      WorkbenchTab removed = tabs_.remove(index);
      tabEventRegistrations_.remove(removed).detach();
      tabPanel_.remove(index);
      return true;
   }

   private boolean areTabsIdentical(ArrayList<WorkbenchTab> tabs)
   {
      if (tabs_.size() != tabs.size())
         return false;

      // In case tab panels were removed implicitly (such as Console)
      if (tabPanel_.getWidgetCount() != tabs.size())
         return false;

      for (int i = 0; i < tabs.size(); i++)
         if (tabs_.get(i) != tabs.get(i))
            return false;

      return true;
   }

   @SuppressWarnings("unused")
   private void add(final WorkbenchTab tab)
   {
      if (tab.isSuppressed())
         return;

      tabs_.add(tab);
      final Widget widget = tab.asWidget();
      tabPanel_.add(widget, tab.getTitle(), false, !tab.closeable() ? null : new ClickHandler()
      {
         @Override
         public void onClick(ClickEvent event)
         {
            closeTab(tab, false);
         }
      },
      tab instanceof ProvidesBusy ? (ProvidesBusy) tab : null);

      int widgetIndex = tabPanel_.getWidgetIndex(tab);
      if (widgetIndex >= 0)
      {
         if (tab.closeable())
            tabPanel_.getTabElement(widgetIndex).setAttribute("aria-haspopup", "menu");

         // add context menu to the Tab
         tabPanel_.setTabContextMenuHandler(widgetIndex, contextMenuEvent ->
         {
            Element tabElement = tabPanel_.getTabElement(tabPanel_.getWidgetIndex(widget));
            NativeEvent nativeEvent = contextMenuEvent.getNativeEvent();
            if (TabStripKeys.isKeyboardMenuEvent(contextMenuEvent, tabElement))
               showMenuFromKeyboard(tab, tabElement);
            else if (tab.closeable())
               createTabMenu(tab, false).showRelativeTo(nativeEvent.getClientX(),
                                                        nativeEvent.getClientY(),
                                                        ElementIds.FEATURE_TAB_CONTEXT);

            // a tab that isn't closable will no-op when right-clicked, seems
            // preferable to bringing up the browser context menu
            contextMenuEvent.preventDefault();
            contextMenuEvent.stopPropagation();
         });
      }

      // Retain these registrations so removing the tab can detach them. Tabs
      // are long-lived singletons that a pane-layout change can move to a
      // different panel; without the detach, this panel keeps forwarding the
      // moved tab's events to its old quadrant's window -- e.g. a Viewer
      // moved to the sidebar still maximized the TabSet2 quadrant on a
      // height = "maximize" request (#18448).
      HandlerRegistrations registrations = new HandlerRegistrations();
      tabEventRegistrations_.put(tab, registrations);
      registrations.add(tab.addEnsureVisibleHandler(ensureVisibleEvent ->
      {
         if (!neverVisible_)
         {
            // First ensure that we ourselves are visible
            fireEvent(new EnsureVisibleEvent(ensureVisibleEvent.getActivate()));
            if (ensureVisibleEvent.getActivate())
               tabPanel_.selectTab(widget);
         }
      }));

      registrations.add(
            tab.addEnsureHeightHandler(ensureHeightEvent -> fireEvent(ensureHeightEvent)));
   }

   private void onTabKey(NativeEvent event)
   {
      // The panel also contains what the tabs show, so keys typed there get here.
      int index = tabPanel_.getFocusedTabIndex();
      Element tabElement = index == -1 ? null : tabPanel_.getTabElement(index);
      if (tabKeys_.isCloseRelease(event, tabElement) && tabPanel_.hasCloseButton(index))
         closeTab(tabs_.get(index), true);

      if (tabElement != null && TabStripKeys.isMenuKey(event))
      {
         event.preventDefault();
         showMenuFromKeyboard(tabs_.get(index), tabElement);
      }
   }

   private void showMenuFromKeyboard(WorkbenchTab tab, Element tabElement)
   {
      if (tab.closeable())
         TabStripKeys.showMenu(createTabMenu(tab, true), tabElement, ElementIds.FEATURE_TAB_CONTEXT);
   }

   private ToolbarPopupMenu createTabMenu(WorkbenchTab tab, boolean fromKeyboard)
   {
      ToolbarPopupMenu menu = TabStripKeys.createMenu();
      menu.addItem(ElementIds.TAB_CLOSE,
                   TabStripKeys.closeMenuItem(constants_.closeText(), () -> closeTab(tab, fromKeyboard)));
      return menu;
   }

   /**
    * Closes a tab, unless it refuses to or the user cancels. After a close from
    * the keyboard, focus moves to a neighboring tab.
    */
   private void closeTab(WorkbenchTab tab, boolean fromKeyboard)
   {
      // With the mouse, focus is lost only if it was on an unselected tab: when
      // the selected one closes, the tab selected instead takes focus.
      int index = tabs_.indexOf(tab);
      boolean moveFocus = fromKeyboard ||
            (index == tabPanel_.getFocusedTabIndex() && index != getSelectedIndex());
      int neighborIndex = moveFocus ? tabPanel_.getAdjacentTabIndex(index) : -1;
      WorkbenchTab neighbor = neighborIndex == -1 ? null : tabs_.get(neighborIndex);

      tab.confirmClose(new Command()
      {
         @Override
         public void execute()
         {
            // some tabs confirm twice
            if (closed_)
               return;
            closed_ = true;

            hideTab(tab, moveFocus);
            if (!moveFocus)
               return;

            // Deferred because a dialog that asked about closing runs this
            // before it closes, and then restores focus itself.
            Scheduler.get().scheduleDeferred(() ->
            {
               if (TabStripKeys.isFocusLost())
                  focusAfterClose(neighbor);
            });
         }

         private boolean closed_ = false;
      });
   }

   /**
    * @param movingFocus Whether focus is about to move to a neighboring tab, so
    *    that nothing shown instead of this one should take it.
    */
   protected void hideTab(WorkbenchTab tab, boolean movingFocus)
   {
      tab.ensureHidden();
   }

   /**
    * @param neighbor The tab that was next to the closed one; may be gone too.
    */
   protected void focusAfterClose(WorkbenchTab neighbor)
   {
      int index = tabs_.indexOf(neighbor);
      if (index == -1)
         index = getSelectedIndex();
      if (index != -1)
         tabPanel_.focusTab(index);
   }

   public void selectNextTab()
   {
      selectTabRelative(1);
   }

   public void selectPreviousTab()
   {
      selectTabRelative(-1);
   }

   public void selectTabRelative(int offset)
   {
      int index = (getSelectedIndex() + offset) % tabs_.size();
      selectTab(index);
   }

   public void selectTab(int tabIndex)
   {
      if (tabPanel_.getSelectedIndex() == tabIndex)
      {
         // if it's already selected then we still want to fire the
         // onBeforeSelected and onSelected methods (so that actions
         // like auto-focus are always taken)
         int selected = getSelectedIndex();
         if (selected != -1)
         {
            WorkbenchTab tab = tabs_.get(selected);
            tab.onBeforeSelected();
            tab.onSelected();
         }

         return;
      }

      // deal with migrating from n+1 to n tabs, and with -1 values
      int safeIndex = Math.min(Math.max(0, tabIndex), tabs_.size() - 1);
      if (safeIndex >= 0)
         tabPanel_.selectTab(safeIndex);
      else
         Debug.logToConsole("Attempted to select tab in empty tab panel.");
   }

   public void selectTab(WorkbenchTab pane)
   {
      int index = tabs_.indexOf(pane);
      if (index != -1)
         selectTab(index);
      else
      {
         String title = pane.getTitle();
         for (int i = 0; i < tabs_.size(); i++)
         {
            WorkbenchTab tab = tabs_.get(i);
            if (tab.getTitle() == title)
            {
               selectTab(i);
               return;
            }
         }
      }
   }

   public boolean isEmpty()
   {
      return tabs_.isEmpty();
   }

   public WorkbenchTab getTab(int index)
   {
      return tabs_.get(index);
   }

   public WorkbenchTab getSelectedTab()
   {
      return tabs_.get(getSelectedIndex());
   }

   public int getSelectedIndex()
   {
      return tabPanel_.getSelectedIndex();
   }

   public int getWidgetCount()
   {
      return tabPanel_.getWidgetCount();
   }

   public HandlerRegistration addSelectionHandler(SelectionHandler<Integer> integerSelectionHandler)
   {
      return tabPanel_.addSelectionHandler(integerSelectionHandler);
   }

   public void onResize()
   {
      Widget w = getWidget();
      if (w instanceof RequiresResize)
         ((RequiresResize)w).onResize();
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

   public void clear()
   {
      removeAllTabs();
      updateEmptyStateVisibility();
   }

   public LogicalWindow getParentWindow()
   {
      return parentWindow_;
   }

   public void setNeverVisible(boolean value)
   {
      neverVisible_ = value;
   }

   private void updateEmptyStateVisibility()
   {
      // Control visibility of sidebar title
      if (sidebarTitlePanel_ != null)
      {
         // Get the wrapper element created by LayoutPanel
         com.google.gwt.dom.client.Element wrapper = panel_.getWidgetContainerElement(sidebarTitlePanel_);

         if (tabs_.isEmpty())
         {
            // Show the sidebar title and allow it to be visible
            sidebarTitlePanel_.setVisible(true);
            sidebarTitlePanel_.getElement().getStyle().clearProperty("pointerEvents");
            sidebarTitlePanel_.getElement().getStyle().clearProperty("display");
            sidebarTitlePanel_.getElement().getStyle().clearZIndex();

            // Also clear pointer-events on the wrapper
            if (wrapper != null)
            {
               wrapper.getStyle().clearProperty("pointerEvents");
            }
         }
         else
         {
            // Hide the sidebar title and prevent it from blocking clicks
            sidebarTitlePanel_.setVisible(false);
            setStyleProperty(sidebarTitlePanel_.getElement(), "pointer-events", "none", "important");
            setStyleProperty(sidebarTitlePanel_.getElement(), "display", "none", "important");
            setStyleProperty(sidebarTitlePanel_.getElement(), "z-index", "-1", "");

            // Also set pointer-events: none on the wrapper to prevent it from blocking clicks
            if (wrapper != null)
            {
               setStyleProperty(wrapper, "pointer-events", "none", "important");
            }
         }
      }

      if (emptyStatePanel_ != null)
      {
         // Get the wrapper element created by LayoutPanel
         com.google.gwt.dom.client.Element wrapper = panel_.getWidgetContainerElement(emptyStatePanel_);

         if (tabs_.isEmpty())
         {
            // Show the empty state with flex layout and allow pointer events for the button
            setStyleProperty(emptyStatePanel_.getElement(), "display", "flex", "important");
            setStyleProperty(emptyStatePanel_.getElement(), "align-items", "center", "");
            setStyleProperty(emptyStatePanel_.getElement(), "justify-content", "center", "");
            emptyStatePanel_.getElement().getStyle().clearProperty("pointerEvents");
            emptyStatePanel_.getElement().getStyle().clearZIndex();

            // Also clear pointer-events on the wrapper
            if (wrapper != null)
            {
               wrapper.getStyle().clearProperty("pointerEvents");
            }
         }
         else
         {
            // Hide the empty state behind the tab panel to prevent blocking clicks
            setStyleProperty(emptyStatePanel_.getElement(), "display", "none", "important");
            setStyleProperty(emptyStatePanel_.getElement(), "pointer-events", "none", "important");
            setStyleProperty(emptyStatePanel_.getElement(), "z-index", "-1", "");

            // Also set pointer-events: none on the wrapper to prevent it from blocking clicks
            if (wrapper != null)
            {
               setStyleProperty(wrapper, "pointer-events", "none", "important");
            }
         }
      }
   }

   private native void setStyleProperty(com.google.gwt.dom.client.Element element, String property, String value, String priority) /*-{
      element.style.setProperty(property, value, priority);
   }-*/;

   private ModuleTabLayoutPanel tabPanel_;
   private final TabStripKeys tabKeys_ = new TabStripKeys();
   private ArrayList<WorkbenchTab> tabs_ = new ArrayList<>();
   private final LogicalWindow parentWindow_;
   private final HandlerRegistrations releaseOnUnload_ = new HandlerRegistrations();
   // Per-tab event forwarding, detached when the tab is removed -- not on
   // unload, because a panel that is detached and re-attached by a layout
   // change keeps its tabs and must keep forwarding their events.
   private final HashMap<WorkbenchTab, HandlerRegistrations> tabEventRegistrations_ = new HashMap<>();
   private boolean clearing_ = false;
   private boolean neverVisible_ = false;
   private LayoutPanel panel_;
   private HTML utilPanel_;
   private HTML sidebarTitlePanel_;
   private Widget emptyStatePanel_;
   private static final UIConstants constants_ = GWT.create(UIConstants.class);
}
