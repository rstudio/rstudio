/*
 * RadioMenuItemTests.java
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

import com.google.gwt.junit.client.GWTTestCase;

public class RadioMenuItemTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   private RadioMenuItem item(String choice)
   {
      return new RadioMenuItem(choice, () -> choice.equals(current_), () -> current_ = choice);
   }

   private static String attribute(RadioMenuItem item, String name)
   {
      return item.getElement().getAttribute(name);
   }

   private static boolean showsCheckMark(RadioMenuItem item)
   {
      return item.getElement().getElementsByTagName("img").getLength() > 0;
   }

   public void testCurrentChoiceIsACheckedRadioWithACheckMark()
   {
      current_ = "Grid";

      RadioMenuItem grid = item("Grid");

      assertEquals("menuitemradio", attribute(grid, "role"));
      assertEquals("true", attribute(grid, "aria-checked"));
      assertTrue(showsCheckMark(grid));
      assertEquals("Grid", grid.getElement().getInnerText().trim());
   }

   public void testOtherChoiceIsAnUncheckedRadioWithoutACheckMark()
   {
      current_ = "Grid";

      RadioMenuItem list = item("List");

      assertEquals("menuitemradio", attribute(list, "role"));
      assertEquals("false", attribute(list, "aria-checked"));
      assertFalse(showsCheckMark(list));
   }

   public void testStateChangeMovesTheCheck()
   {
      current_ = "List";
      RadioMenuItem list = item("List");
      RadioMenuItem grid = item("Grid");

      grid.getScheduledCommand().execute();
      list.onStateChanged();
      grid.onStateChanged();

      assertEquals("Grid", current_);
      assertEquals("false", attribute(list, "aria-checked"));
      assertFalse(showsCheckMark(list));
      assertEquals("true", attribute(grid, "aria-checked"));
      assertTrue(showsCheckMark(grid));
   }

   private String current_;
}
