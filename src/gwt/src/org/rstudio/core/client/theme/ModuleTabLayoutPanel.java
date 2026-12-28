/*
 * ModuleTabLayoutPanel.java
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
package org.rstudio.core.client.theme;

import org.rstudio.core.client.ClassIds;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.Point;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.core.client.theme.res.ThemeStyles;
import org.rstudio.core.client.widget.DecorativeImage;
import org.rstudio.core.client.widget.DoubleClickState;
import org.rstudio.core.client.widget.ProgressSpinner;
import org.rstudio.core.client.widget.model.ProvidesBusy;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.workbench.events.BusyEvent;

import com.google.gwt.animation.client.Animation;
import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.Node;
import com.google.gwt.dom.client.Style;
import com.google.gwt.dom.client.Style.Overflow;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.event.dom.client.MouseDownEvent;
import com.google.gwt.event.dom.client.MouseDownHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.user.client.DOM;
import com.google.gwt.user.client.Event;
import com.google.gwt.user.client.EventListener;
import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.HTML;
import com.google.gwt.user.client.ui.HorizontalPanel;
import com.google.gwt.user.client.ui.Image;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.TabLayoutPanel;
import com.google.gwt.user.client.ui.Widget;

public class ModuleTabLayoutPanel extends TabLayoutPanel
{
   public static class ModuleTab extends Composite implements BusyEvent.Handler
   {
      public ModuleTab(String title, ThemeStyles styles, boolean canClose, boolean minimized)
      {
         HorizontalPanel layoutPanel = new HorizontalPanel();
         layoutPanel.setStylePrimaryName(styles.tabLayout());

         String minimized_id = "";
         if (minimized)
            minimized_id = "_minimized";

         // Determine a base element ID based on the tab's title; make available to be
         // associated with actual tab element when ModuleTab is attached to the tab layout panel
         tabId_ = ElementIds.WORKBENCH_TAB + minimized_id + "_" + ElementIds.idSafeString(title);

         HTML left = new HTML();
         left.setStylePrimaryName(styles.tabLayoutLeft());
         layoutPanel.add(left);

         HorizontalPanel center = new HorizontalPanel();
         center.setStylePrimaryName(styles.rstheme_tabLayoutCenter());
         Label label = new Label(title, false);
         // Electron's Chromium exposes a plain div in a tab as a group, which
         // VoiceOver announces after the tab's name
         Roles.getPresentationRole().set(label.getElement());
         center.add(label);
         if (canClose)
         {
            closeButton_ = new DecorativeImage(
                  new ImageResource2x(ThemeResources.INSTANCE.closeTabSolid2x()));
            closeButton_.setStylePrimaryName(styles.closeTabButton());
            closeButton_.addStyleName(ThemeStyles.INSTANCE.handCursor());
            ClassIds.assignClassId(closeButton_, ClassIds.TAB_CLOSE_BUTTON);
            center.add(closeButton_);
         }
         layoutPanel.add(center);

         HTML right = new HTML();
         right.setStylePrimaryName(styles.tabLayoutRight());
         layoutPanel.add(right);

         MouseDownHandler onMouseDown = mouseDownEvent ->
         {
            // Stop double-click of tab from selecting the tab title text
            mouseDownEvent.preventDefault();
         };
         addDomHandler(onMouseDown, MouseDownEvent.getType());

         initWidget(layoutPanel);
      }

      public Widget getWidget()
      {
         return super.getWidget();
      }

      public HandlerRegistration addClickHandler(ClickHandler handler)
      {
         return addDomHandler(handler, ClickEvent.getType());
      }

      public HandlerRegistration addCloseButtonClickHandler(ClickHandler handler)
      {
         return closeButton_.addClickHandler(event ->
         {
            // Otherwise the click also reaches the tab, or the strip once the
            // tab is gone, and changes which tab is selected.
            event.stopPropagation();
            handler.onClick(event);
         });
      }

      /**
       * @return Whether the tab has a close button now. While what it shows is
       *    busy, there is a spinner instead.
       */
      public boolean hasCloseButton()
      {
         return closeButton_ != null && closeButton_.isVisible();
      }

      @Override
      public void onBusy(BusyEvent event)
      {
         setBusy(event.isBusy());
      }

      private void setBusy(boolean isBusy)
      {
         if (isBusy)
         {
            if (busySpinner_ == null)
            {
               HorizontalPanel center = (HorizontalPanel)closeButton_.getParent();

               busySpinner_ = new ProgressSpinner(center.getElement());

               busySpinner_.setHeight("9px");
               busySpinner_.setWidth("9px");
               busySpinner_.getElement().getStyle().setMarginLeft(4, Unit.PX);
               busySpinner_.getElement().getStyle().setMarginTop(6, Unit.PX);

               if (center != null)
                  center.add(busySpinner_);
            }
            closeButton_.setVisible(false);
            busySpinner_.setVisible(true);
         }
         else
         {
            if (busySpinner_ != null) {
               busySpinner_.removeFromParent();
               busySpinner_ = null;
            }
            closeButton_.setVisible(true);
         }
      }

      public String getTabId()
      {
         return tabId_;
      }

      private Image closeButton_;
      private ProgressSpinner busySpinner_;
      private final String tabId_;
   }

   public ModuleTabLayoutPanel(final WindowFrame owner, String tabListName)
   {
      super(BAR_HEIGHT, Style.Unit.PX, tabListName);
      owner_ = owner;
      styles_ = ThemeResources.INSTANCE.themeStyles();
      setManualActivation(true);
      addStyleName(styles_.moduleTabPanel());

      MouseDownHandler onMouseDown = mouseDownEvent ->
      {
         if (!isWithinTopBand(mouseDownEvent.getNativeEvent()))
            return;

         // Stop click-drag selection from working in top band
         mouseDownEvent.preventDefault();
      };
      addDomHandler(onMouseDown, MouseDownEvent.getType());

      ClickHandler onClick = clickEvent ->
      {
         if (!isWithinTopBand(clickEvent.getNativeEvent()))
            return;

         clickEvent.preventDefault();
         clickEvent.stopPropagation();
         if (doubleClickState_.checkForDoubleClick(clickEvent.getNativeEvent()))
         {
            owner.maximize();
         }
      };
      addDomHandler(onClick, ClickEvent.getType());
   }

   @Override
   protected void onLoad()
   {
      super.onLoad();

      // Defer to ensure DOM is ready (same pattern as DocTabLayoutPanel)
      Scheduler.get().scheduleDeferred(new ScheduledCommand()
      {
         @Override
         public void execute()
         {
            Element tabBar = getTabBarElement();
            if (tabBar == null)
               return;

            Element tabBarParent = tabBar.getParentElement();
            if (tabBarParent == null)
               return;

            // Enable scroll container
            tabBarParent.getStyle().setOverflowX(Overflow.HIDDEN);

            // Update tab bar width
            updateTabBarWidth();

            // Sink wheel events (same pattern as DocTabLayoutPanel)
            DOM.sinkBitlessEvent(tabBar, "mousewheel");
            DOM.sinkBitlessEvent(tabBar, "wheel");
            wheelEventListener_ = new WheelEventListener();
            Event.setEventListener(tabBar, wheelEventListener_);
         }
      });
   }

   @Override
   protected void onUnload()
   {
      // Clean up wheel event listener to prevent memory leaks
      Element tabBar = getTabBarElement();
      if (tabBar != null && wheelEventListener_ != null)
      {
         Event.setEventListener(tabBar, null);
      }
      wheelEventListener_ = null;

      super.onUnload();
   }

   private boolean isWithinTopBand(NativeEvent event)
   {
      int clientPos = event.getClientY();
      int topBounds = getAbsoluteTop();
      int bottomBounds = topBounds + BAR_HEIGHT;
      return clientPos >= topBounds && clientPos <= bottomBounds;
   }

   private Element getTabBarElement()
   {
      return (Element) DomUtils.findNode(
            getElement(),
            true,
            false,
            new DomUtils.NodePredicate()
            {
               public boolean test(Node n)
               {
                  if (n.getNodeType() != Node.ELEMENT_NODE)
                     return false;
                  return ((Element) n).getClassName()
                        .contains("gwt-TabLayoutPanelTabs");
               }
            });
   }

   private void updateTabBarWidth()
   {
      Element tabBar = getTabBarElement();
      if (tabBar == null)
         return;

      Element tabBarParent = tabBar.getParentElement();
      if (tabBarParent == null)
         return;

      int contentWidth = getTabsContentWidth(tabBar);
      int parentWidth = tabBarParent.getOffsetWidth();

      // Tab bar must be at least as wide as parent (for background/border)
      // and have extra space so last tab can scroll into view
      int minWidth = parentWidth;
      int neededWidth = contentWidth + BUTTON_AREA_WIDTH;
      int tabBarWidth = Math.max(minWidth, neededWidth);

      tabBar.getStyle().setWidth(tabBarWidth, Unit.PX);
   }

   private int getTabsContentWidth(Element tabBar)
   {
      int width = 0;
      for (int i = 0; i < tabBar.getChildCount(); i++)
      {
         Node child = tabBar.getChild(i);
         if (child.getNodeType() == Node.ELEMENT_NODE)
            width += ((Element) child).getOffsetWidth();
      }
      return width;
   }

   private int getMaxScroll()
   {
      Element tabBar = getTabBarElement();
      if (tabBar == null)
         return 0;
      Element tabBarParent = tabBar.getParentElement();
      if (tabBarParent == null)
         return 0;
      int contentWidth = getTabsContentWidth(tabBar);
      int effectiveViewport = tabBarParent.getOffsetWidth() - BUTTON_AREA_WIDTH;
      return Math.max(0, contentWidth - effectiveViewport);
   }

   private void scrollBy(int delta, boolean animate)
   {
      Element tabBar = getTabBarElement();
      if (tabBar == null)
         return;
      Element tabBarParent = tabBar.getParentElement();
      if (tabBarParent == null)
         return;
      int currentScroll = tabBarParent.getScrollLeft();
      int targetScroll = currentScroll + delta;
      scrollTo(targetScroll, animate);
   }

   private void scrollTo(int targetScroll, boolean animate)
   {
      Element tabBar = getTabBarElement();
      if (tabBar == null)
         return;
      Element tabBarParent = tabBar.getParentElement();
      if (tabBarParent == null)
         return;

      int maxScroll = getMaxScroll();
      int newScroll = Math.max(0, Math.min(targetScroll, maxScroll));

      if (animate && !reducedMotion())
      {
         animateScrollTo(tabBarParent, newScroll);
      }
      else
      {
         tabBarParent.setScrollLeft(newScroll);
      }
   }

   private void cancelScrollAnimation()
   {
      if (currentAnimation_ != null)
      {
         currentAnimation_.cancel();
         currentAnimation_ = null;
      }
   }

   private void animateScrollTo(final Element tabBarParent, final int targetScroll)
   {
      cancelScrollAnimation();

      final int startScroll = tabBarParent.getScrollLeft();
      final int delta = targetScroll - startScroll;

      currentAnimation_ = new Animation()
      {
         @Override
         protected void onUpdate(double progress)
         {
            tabBarParent.setScrollLeft(startScroll + (int)(delta * progress));
         }

         @Override
         protected void onComplete()
         {
            tabBarParent.setScrollLeft(targetScroll);
            currentAnimation_ = null;
         }
      };

      currentAnimation_.run(200);  // 200ms duration
   }

   private boolean reducedMotion()
   {
      return RStudioGinjector.INSTANCE.getUserPrefs().reducedMotion().getValue();
   }

   @Override
   public void add(Widget child, String text)
   {
      add(child, text, false);
   }

   @Override
   public void add(Widget child, String text, boolean asHtml)
   {
      add(child, text, asHtml, null);
   }

   public void add(Widget child, String text, boolean asHtml, ClickHandler closeHandler)
   {
      add(child, text, asHtml, closeHandler, null);
   }

   public void add(final Widget child, String text, boolean asHtml,
                   ClickHandler closeHandler, ProvidesBusy providesBusy)
   {
      if (asHtml)
         throw new UnsupportedOperationException("HTML tab names not supported");

      ModuleTab tab = new ModuleTab(text, styles_, closeHandler != null, false /*minimized*/);
      super.add(child, tab);
      setTabId(child, ElementIds.getUniqueElementId(tab.getTabId()));

      if (closeHandler != null)
         tab.addCloseButtonClickHandler(closeHandler);

      if (providesBusy != null)
         providesBusy.addBusyHandler(tab);

      // Update tab bar width after adding
      Scheduler.get().scheduleDeferred(() -> updateTabBarWidth());
   }

   @Override
   public boolean remove(int index)
   {
      boolean result = super.remove(index);
      if (result)
      {
         Scheduler.get().scheduleDeferred(() -> {
            updateTabBarWidth();
            ensureCurrentTabIsVisible(!reducedMotion());
         });
      }
      return result;
   }

   @Override
   public void selectTab(int index)
   {
      // Cancel any ongoing scroll animation BEFORE selection to prevent timing conflicts
      cancelScrollAnimation();

      super.selectTab(Math.max(0, Math.min(index, getWidgetCount() - 1)));
      if (index == 0)
         owner_.addStyleName(styles_.firstTabSelected());
      else
         owner_.removeStyleName(styles_.firstTabSelected());

      // Use scheduleFinally to ensure scroll adjustment happens AFTER all
      // layout changes settle (runs later than scheduleDeferred)
      Scheduler.get().scheduleFinally(() -> ensureSelectedTabIsVisible(!reducedMotion()));
   }

   /**
    * Sets what happens when a tab is activated with Enter or Space. This is
    * called for the selected tab too, unlike a selection handler.
    */
   public void setActivateHandler(CommandWithArg<Integer> handler)
   {
      activateHandler_ = handler;
   }

   @Override
   protected void activateTab(int index)
   {
      if (activateHandler_ != null)
         activateHandler_.execute(index);
      else
         super.activateTab(index);
   }

   @Override
   public void focusTab(int index)
   {
      super.focusTab(index);
      ensureTabIsVisible(index, !reducedMotion());
   }

   /**
    * @return Whether the tab has a close button now; a busy one doesn't.
    */
   public boolean hasCloseButton(int index)
   {
      return ((ModuleTab) getTabWidget(index)).hasCloseButton();
   }

   private void ensureSelectedTabIsVisible(boolean animate)
   {
      int selectedIndex = getSelectedIndex();
      if (selectedIndex >= 0)
         ensureTabIsVisible(selectedIndex, animate);
   }

   /**
    * Scrolls to the tab that has focus, or to the selected one if none has.
    */
   private void ensureCurrentTabIsVisible(boolean animate)
   {
      int focusedIndex = getFocusedTabIndex();
      if (focusedIndex >= 0)
         ensureTabIsVisible(focusedIndex, animate);
      else
         ensureSelectedTabIsVisible(animate);
   }

   private void ensureTabIsVisible(int index, boolean animate)
   {
      Element tabBar = getTabBarElement();
      if (tabBar == null || !isVisible() || !isAttached())
         return;

      // A scroll still heading for another tab would carry this one out of view.
      cancelScrollAnimation();

      Widget tabWidget = getTabWidget(index);
      if (tabWidget == null)
         return;

      Element tab = tabWidget.getElement();
      Element tabBarParent = tabBar.getParentElement();
      if (tabBarParent == null)
         return;

      // Use getRelativePosition for more accurate positioning relative to scroll container
      // (matches the pattern used in DocTabLayoutPanel)
      Point tabPosition = DomUtils.getRelativePosition(tabBarParent, tab);
      int tabLeft = tabPosition.x;
      int tabRight = tabLeft + tab.getOffsetWidth();
      int scrollLeft = tabBarParent.getScrollLeft();
      int viewportWidth = tabBarParent.getOffsetWidth() - BUTTON_AREA_WIDTH;

      int newScroll = scrollLeft;

      // If tab is to the left of viewport, scroll left
      if (tabLeft < scrollLeft)
         newScroll = tabLeft;
      // If tab is to the right of viewport, scroll right
      else if (tabRight > scrollLeft + viewportWidth)
         newScroll = tabRight - viewportWidth;

      if (newScroll != scrollLeft)
         scrollTo(newScroll, animate);
   }

   private class WheelEventListener implements EventListener
   {
      @Override
      public void onBrowserEvent(Event event)
      {
         String type = event.getType();
         if ("mousewheel".equals(type) || "wheel".equals(type))
         {
            // Get scroll delta (positive = scroll down, negative = scroll up)
            double deltaY = event.getDeltaY();
            if (deltaY != 0)
            {
               scrollBy(deltaY > 0 ? SCROLL_AMOUNT : -SCROLL_AMOUNT, !reducedMotion());
               event.preventDefault();
            }
         }
      }
   }

   @Override
   public void onResize()
   {
      super.onResize();
      updateTabBarWidth();
      ensureCurrentTabIsVisible(false);  // No animation on resize
   }

   @Override
   public void add(Widget child, Widget tab)
   {
      throw new UnsupportedOperationException();
   }

   private final ThemeStyles styles_;

   private final DoubleClickState doubleClickState_ = new DoubleClickState();
   public static final int BAR_HEIGHT = 23;
   private static final int BUTTON_AREA_WIDTH = 55;  // Space for min/max buttons
   private static final int SCROLL_AMOUNT = 100;     // Pixels per scroll event
   private final WindowFrame owner_;
   private CommandWithArg<Integer> activateHandler_;
   private Animation currentAnimation_;
   private WheelEventListener wheelEventListener_;
}
