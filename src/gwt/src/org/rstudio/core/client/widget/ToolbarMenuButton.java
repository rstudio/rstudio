/*
 * ToolbarMenuButton.java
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
package org.rstudio.core.client.widget;

import com.google.gwt.aria.client.ExpandedValue;
import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.safehtml.shared.SafeHtmlUtils;
import com.google.gwt.user.client.ui.PopupPanel.PositionCallback;
import org.rstudio.core.client.a11y.A11y;
import org.rstudio.core.client.command.ImageResourceProvider;
import org.rstudio.core.client.command.SimpleImageResourceProvider;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;

import elemental2.dom.UIEvent;
import jsinterop.base.Js;

public class ToolbarMenuButton extends ToolbarButton
{
   // The menu half of a split button, placed right after the button it
   // belongs to: a chevron, where a menu button of its own shows a caret.
   public ToolbarMenuButton(String text, String title, ToolbarPopupMenu menu, boolean rightAlignMenu)
   {
      super(text, title, (ImageResource) null, (ImageResource) null, (ClickHandler) null);

      // The chevron replaces the (empty) left image, so setLeftImage has
      // nothing to show on this button.
      leftImageCell_.setInnerSafeHtml(SafeHtmlUtils.fromSafeConstant(CHEVRON_DOWN));

      addMenuHandlers(menu, rightAlignMenu);

      addStyleName(styles_.toolbarButtonMenu());
      addStyleName(styles_.toolbarButtonMenuOnly());
   }

   public ToolbarMenuButton(String text,
                            String title,
                            ImageResource leftImage,
                            ToolbarPopupMenu menu)
   {
      this(text, title, leftImage, menu, false);
   }

   public ToolbarMenuButton(String text,
                            String title,
                            ImageResourceProvider leftImage,
                            ToolbarPopupMenu menu)
   {
      this(text, title, leftImage, menu, false);
   }

   public ToolbarMenuButton(String text,
                        String title,
                        ImageResource leftImage,
                        ToolbarPopupMenu menu,
                        boolean rightAlignMenu)
   {
      this(text,
           title,
           new SimpleImageResourceProvider(leftImage),
           menu,
           rightAlignMenu);
   }

   private ToolbarMenuButton(String text,
                             String title,
                             ImageResourceProvider leftImage,
                             ToolbarPopupMenu menu,
                             boolean rightAlignMenu)
   {
      super(text, title, leftImage, new ImageResource2x(ThemeResources.INSTANCE.menuDownArrow2x()), null);

      rightImageWidget_.addStyleName("rstudio-themes-inverts");
      addMenuHandlers(menu, rightAlignMenu);
      addStyleName(styles_.toolbarButtonMenu());
   }

   private void setMenuShowing(boolean showing)
   {
      if (showing)
         Roles.getMenuRole().setAriaExpandedState(getElement(), ExpandedValue.TRUE);
      else
         A11y.setARIANotExpanded(getElement());

      menuShowing_ = showing;
   }

   private void addMenuHandlers(final ToolbarPopupMenu popupMenu,
                                final boolean rightAlignMenu)
   {
      Roles.getButtonRole().setAriaHaspopupProperty(getElement(), true);
      setMenuShowing(false);

      menu_ = popupMenu;
      rightAlignMenu_ = rightAlignMenu;

      /*
       * We want clicks on this button to toggle the visibility of the menu,
       * as well as having the menu auto-hide itself as it normally does.
       * It's necessary to manually track the visibility (menuShowing_) because
       * in the case where the menu is showing, clicking on this button first
       * causes the menu to auto-hide and then our mouseDown handler is called
       * (so we can't rely on menu.isShowing(), it'll always be false by the
       * time you get into the mousedown handler).
       */

      addMouseDownHandler(event ->
      {
         event.preventDefault();
         event.stopPropagation();
         pressed_ = true;
         Scheduler.get().scheduleDeferred(() -> pressed_ = false);
         menuClick();
      });
      // Assistive technology may press the button with a click alone. A mouse's
      // click has a count in 'detail'; one simulated along with a mousedown
      // may not, but follows it at once, before pressed_ is cleared.
      addDomHandler(event ->
      {
         UIEvent click = Js.uncheckedCast(event.getNativeEvent());
         if (click.detail == 0 && !pressed_)
         {
            menuClick();
            click();
         }
      }, ClickEvent.getType());
      popupMenu.addCloseHandler(popupPanelCloseEvent ->
      {
         removeStyleName(styles_.toolbarButtonPushed());
         // Not expanded before focus may return below; menuShowing_ stays set
         // until a mousedown on this button that closed the menu has seen it.
         A11y.setARIANotExpanded(getElement());
         Scheduler.get().scheduleDeferred(() -> menuShowing_ = false);
         if (ToolbarPopupMenu.focusLostOnClose(popupPanelCloseEvent))
            setFocus(true);
      });
      // Down Arrow opens the menu too (APG menu button). Like Enter, it also
      // clicks the button, which is when some fill their menu. No key asks for
      // the menu again while it loads its items: that would close it as soon
      // as it opened.
      addKeyDownHandler(event ->
      {
         if (event.isDownArrow() && !event.isAnyModifierKeyDown() && !menuShowing_)
         {
            event.preventDefault();
            event.stopPropagation();
            if (!menuLoading_)
            {
               menuLoading_ = true;
               menuClick();
               click();
            }
         }
      });
      // A menu whose items fail to load never says so; let the keys try again
      // once focus has been elsewhere.
      addBlurHandler(event -> menuLoading_ = false);
      addKeyPressHandler(event ->
      {
         char charCode = event.getCharCode();
         if (charCode == KeyCodes.KEY_ENTER || charCode == KeyCodes.KEY_SPACE)
         {
            event.preventDefault();
            event.stopPropagation();
            if (!menuLoading_)
            {
               menuLoading_ = true;
               menuClick();
            }
         }
      });
      // Releasing Space clicks a button, which would count as another press
      addKeyUpHandler(event ->
      {
         if (event.getNativeKeyCode() == KeyCodes.KEY_SPACE)
            event.preventDefault();
      });
   }

   private void menuClick()
   {
      // Some menus are rebuilt on every invocation. Ask the menu for
      // the most up-to-date version before proceeding.
      menu_.getDynamicPopupMenu(menu ->
      {
         menuLoading_ = false;
         if (menuShowing_)
         {
            removeStyleName(styles_.toolbarButtonPushed());
            menu.hide();
            setMenuShowing(false);
            setFocus(true);
         }
         else
         {
            // Pressed once its menu shows: a menu whose items fail to load
            // never calls back, and only closing the menu unpresses it.
            addStyleName(styles_.toolbarButtonPushed());
            if (rightAlignMenu_)
            {
               menu.setPopupPositionAndShow(new PositionCallback()
               {
                  @Override
                  public void setPosition(int offsetWidth,
                                          int offsetHeight)
                  {
                     // A split button's menu half has no caret image; its
                     // menu lines up with its right edge.
                     int right = rightImageWidget_ != null ?
                           rightImageWidget_.getAbsoluteLeft() + 20 :
                           ToolbarMenuButton.this.getAbsoluteLeft() +
                                 ToolbarMenuButton.this.getOffsetWidth();
                     menu.setPopupPosition(
                           right - offsetWidth,
                           ToolbarMenuButton.this.getAbsoluteTop() +
                                 ToolbarMenuButton.this.getOffsetHeight());
                  }
               });
            }
            else
            {
               menu.showRelativeTo(ToolbarMenuButton.this);
            }
            setMenuShowing(true);
            menu_.focus();
         }
      });
   }

   public void setRightAlignMenu(boolean rightAlignMenu)
   {
      rightAlignMenu_ = rightAlignMenu;
   }

   public ToolbarPopupMenu getMenu()
   {
      return menu_;
   }

   private ToolbarPopupMenu menu_;
   private boolean rightAlignMenu_;
   private boolean menuShowing_;
   private boolean menuLoading_; // since a key press
   private boolean pressed_; // by a mousedown, in this turn of the event loop

   // Drawn in the text colour, so that it follows the theme
   private static final String CHEVRON_DOWN =
         "<svg width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"" +
         " aria-hidden=\"true\" focusable=\"false\">" +
         "<path d=\"M1.5 3.5L5 7L8.5 3.5\" fill=\"none\"" +
         " stroke=\"currentColor\" stroke-width=\"1.25\"/>" +
         "</svg>";
}
