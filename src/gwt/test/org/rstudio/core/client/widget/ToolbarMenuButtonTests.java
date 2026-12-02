/*
 * ToolbarMenuButtonTests.java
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
package org.rstudio.core.client.widget;

import org.rstudio.core.client.theme.res.ThemeResources;

import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.user.client.ui.MenuItem;
import com.google.gwt.user.client.ui.RootPanel;

public class ToolbarMenuButtonTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   @Override
   protected void gwtTearDown()
   {
      RootPanel.get().clear();
   }

   // Stands in for a menu whose items come from the server, when the request
   // fails: such a menu never calls back.
   private static class UnloadedMenu extends ToolbarPopupMenu
   {
      @Override
      public void getDynamicPopupMenu(DynamicPopupMenuCallback callback)
      {
      }
   }

   private static ToolbarMenuButton attach(ToolbarPopupMenu menu)
   {
      ToolbarMenuButton button =
            new ToolbarMenuButton(ToolbarButton.NoText, "Options", menu, true);
      RootPanel.get().add(button);
      return button;
   }

   private static void mouseDown(ToolbarMenuButton button)
   {
      button.getElement().dispatchEvent(Document.get().createMouseDownEvent(
            1, 0, 0, 0, 0, false, false, false, false, NativeEvent.BUTTON_LEFT));
   }

   private static boolean isPushed(ToolbarMenuButton button)
   {
      return button.getElement().hasClassName(
            ThemeResources.INSTANCE.themeStyles().toolbarButtonPushed());
   }

   public void testButtonIsPushedWhileItsMenuIsOpen()
   {
      ToolbarPopupMenu menu = new ToolbarPopupMenu();
      menu.addItem(new MenuItem("Item", false, (ScheduledCommand) () -> {}));
      ToolbarMenuButton button = attach(menu);

      mouseDown(button);
      assertTrue("menu showing", menu.isShowing());
      assertTrue("pushed while open", isPushed(button));

      menu.hide();
      assertFalse("pushed after close", isPushed(button));
   }

   public void testButtonIsNotPushedWhenItsMenuNeverLoads()
   {
      ToolbarMenuButton button = attach(new UnloadedMenu());

      mouseDown(button);
      assertFalse(isPushed(button));
   }
}
