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
import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.dom.DomUtils;

import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.user.client.ui.TabLayoutPanel;

/**
 * The keys that close the focused tab of a pane or the editor.
 *
 * They act on release. Closing a tab moves focus, so a key still held would
 * otherwise close the next tab too, or erase text in the console or editor.
 * Use one instance per tab strip.
 */
public class TabStripKeys
{
   /**
    * Takes the keydown and keyup events sent to a tab.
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
    * Whether focus can move to another tab after one was closed: not if the
    * user has moved it out of the strip since, such as during a slow save.
    */
   public static boolean canMoveFocus(TabLayoutPanel tabs)
   {
      Element active = DomUtils.getActiveElement();
      return active == null ||
             active == Document.get().getBody() ||
             tabs.getFocusedTabIndex() != -1;
   }

   private static boolean isCloseKey(int keyCode)
   {
      // Mac keyboards label the Backspace key "delete", and many have no other.
      return keyCode == KeyCodes.KEY_DELETE ||
             (keyCode == KeyCodes.KEY_BACKSPACE && BrowseCap.isMacintosh());
   }

   private Element pressedOn_;
}
