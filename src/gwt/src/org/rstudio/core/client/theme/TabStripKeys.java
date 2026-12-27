/*
 * TabStripKeys.java
 *
 * Copyright (C) 2026 by Posit Software, PBC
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

import org.rstudio.core.client.BrowseCap;
import org.rstudio.core.client.command.KeyCombination;
import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.ToolbarPopupMenu;

import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.ContextMenuEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.safehtml.shared.SafeHtml;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.safehtml.shared.SafeHtmlUtils;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.MenuItem;

/**
 * The keys that close the focused tab of a pane or the editor, or open its menu.
 * Use one instance per tab strip.
 */
public class TabStripKeys
{
   /**
    * Takes the keydown and keyup events sent to a tab. Close keys act on release:
    * closing a tab moves focus, so a key still held would otherwise close the
    * next tab too, or erase text in the console or editor.
    *
    * @param tab The focused tab, or null if focus isn't on a tab.
    * @return true if the event is the release of a close key pressed on this
    *         tab, which should close it.
    */
   public boolean isCloseRelease(NativeEvent event, Element tab)
   {
      if (tab == null || !isCloseKey(event.getKeyCode()))
      {
         pressedOn_ = null;
         return false;
      }

      if (BrowserEvents.KEYDOWN.equals(event.getType()))
      {
         // A repeat leaves the first press as it is. One held since before
         // the tab had focus was never pressed here.
         if (!KeyboardShortcut.isRepeating(event))
         {
            boolean plain = KeyboardShortcut.getModifierValue(event) == KeyboardShortcut.NONE;
            pressedOn_ = plain ? tab : null;
         }
         return false;
      }

      if (BrowserEvents.KEYUP.equals(event.getType()))
      {
         boolean close = pressedOn_ == tab;
         pressedOn_ = null;
         return close;
      }

      return false;
   }

   /**
    * Whether a tab that just closed took focus with it, so that focus has to be
    * moved. The user can have moved it already, such as during a slow save.
    */
   public static boolean isFocusLost()
   {
      Element active = DomUtils.getActiveElement();
      return active == null || active == Document.get().getBody();
   }

   /**
    * Whether a keydown opens the focused tab's menu. Other platforms' browsers
    * send a contextmenu event for Shift+F10 instead, and all do for the Menu key.
    */
   public static boolean isMenuKey(NativeEvent event)
   {
      return BrowseCap.isMacintosh() &&
             BrowserEvents.KEYDOWN.equals(event.getType()) &&
             event.getKeyCode() == KeyCodes.KEY_F10 &&
             KeyboardShortcut.getModifierValue(event) == KeyboardShortcut.SHIFT;
   }

   /**
    * Whether a contextmenu event came from the keyboard. It is then sent to the
    * focused tab itself, and not to something inside it, and has no position.
    */
   public static boolean isKeyboardMenuEvent(ContextMenuEvent event, Element tab)
   {
      NativeEvent nativeEvent = event.getNativeEvent();
      return nativeEvent.getEventTarget().equals(tab) &&
             nativeEvent.getButton() != NativeEvent.BUTTON_RIGHT;
   }

   /**
    * Creates a menu for a tab, in which Enter and Space act on release. Closing a
    * tab moves focus or shows a prompt, so a key still held would otherwise run
    * what is typed in the console, or answer the prompt.
    */
   public static ToolbarPopupMenu createMenu()
   {
      ToolbarPopupMenu menu = new ToolbarPopupMenu();
      int[] pressed = { 0 };
      DomUtils.addEventListener(menu.getElement(), BrowserEvents.KEYDOWN, true, event ->
      {
         int keyCode = event.getKeyCode();
         if (keyCode != KeyCodes.KEY_ENTER && keyCode != KeyCodes.KEY_SPACE)
            return;
         if (!KeyboardShortcut.isRepeating(event))
         {
            // The menu then only selects its first item.
            if (!menu.hasSelectedItem())
               return;
            pressed[0] = keyCode;
         }
         event.preventDefault();
         event.stopPropagation();
      });
      DomUtils.addEventListener(menu.getElement(), BrowserEvents.KEYUP, true, event ->
      {
         if (pressed[0] == 0 || event.getKeyCode() != pressed[0])
            return;
         pressed[0] = 0;
         menu.activateSelectedItem();
      });
      return menu;
   }

   /**
    * Shows a menu opened from the keyboard: below the tab, and with focus, which
    * the tab gets back when the menu closes.
    */
   public static void showMenu(ToolbarPopupMenu menu, Element tab, String elementId)
   {
      menu.addCloseHandler(event ->
      {
         if (ToolbarPopupMenu.focusLostOnClose(event))
            tab.focus();
      });
      menu.showRelativeTo(tab.getAbsoluteLeft(), tab.getAbsoluteBottom(), elementId);
      menu.focus();
   }

   /**
    * Creates a menu item for closing a tab, which shows the key that does it.
    */
   public static MenuItem closeMenuItem(String label, Command command)
   {
      int keyCode = BrowseCap.isMacintosh() ? KeyCodes.KEY_BACKSPACE : KeyCodes.KEY_DELETE;
      String key = BrowseCap.isMacintosh() ? "Backspace" : "Delete";
      String shortcut = new KeyCombination(key, keyCode, KeyboardShortcut.NONE).toString(true);

      // Not AppCommand.formatMenuLabel, which leaves room for an icon: no other
      // item in these menus has one.
      SafeHtml html = new SafeHtmlBuilder()
         .appendHtmlConstant("<div role=\"presentation\" " +
                             "style=\"display: flex; justify-content: space-between\"><span>")
         .appendEscaped(label)
         .appendHtmlConstant("</span><span>&nbsp;&nbsp;&nbsp;&nbsp;")
         .append(SafeHtmlUtils.fromTrustedString(shortcut))
         .appendHtmlConstant("</span></div>")
         .toSafeHtml();
      return new MenuItem(html, command);
   }

   private static boolean isCloseKey(int keyCode)
   {
      // Mac keyboards label the Backspace key "delete", and many have no other.
      return keyCode == KeyCodes.KEY_DELETE ||
             (keyCode == KeyCodes.KEY_BACKSPACE && BrowseCap.isMacintosh());
   }

   private Element pressedOn_;
}
