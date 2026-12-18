/*
 * EnterOnRelease.java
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
package org.rstudio.core.client.cellview;

import org.rstudio.core.client.command.KeyboardShortcut;

import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;

/**
 * Makes Enter act on a cell's button when the key is released, as Space does.
 *
 * A browser clicks a focused button on every Enter keydown, repeats included.
 * A button that opens a dialog moves focus to the dialog's default button, so
 * holding Enter a moment too long would press that as well, and confirm
 * whatever the dialog asked.
 */
public class EnterOnRelease
{
   /**
    * Takes a key event whose target is the button. A cell using this has to
    * consume both keydown and keyup.
    *
    * @return true if the event is the release of an Enter pressed on this
    *         button, which should run the button's action
    */
   public boolean isActivation(NativeEvent event, Element button)
   {
      if (event.getKeyCode() != KeyCodes.KEY_ENTER)
      {
         pressedOn_ = null;
         return false;
      }

      if (BrowserEvents.KEYDOWN.equals(event.getType()))
      {
         // Stops the browser's click. A repeat leaves the first press as it is.
         event.preventDefault();
         if (!KeyboardShortcut.isRepeating(event))
         {
            boolean plain = KeyboardShortcut.getModifierValue(event) == KeyboardShortcut.NONE;
            pressedOn_ = plain ? button : null;
         }
         return false;
      }

      if (BrowserEvents.KEYUP.equals(event.getType()))
      {
         // The release of an Enter pressed elsewhere, such as on the button
         // that closed a dialog and returned focus here, is not a press.
         boolean activate = pressedOn_ == button;
         pressedOn_ = null;
         return activate;
      }

      return false;
   }

   private Element pressedOn_;
}
