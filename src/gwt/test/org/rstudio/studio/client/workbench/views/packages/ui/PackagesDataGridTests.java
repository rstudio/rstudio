/*
 * PackagesDataGridTests.java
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
package org.rstudio.studio.client.workbench.views.packages.ui;

import java.util.ArrayList;
import java.util.List;

import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.studio.client.workbench.views.packages.model.PackageInfo;

import com.google.gwt.cell.client.ButtonCell;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Element;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.user.client.ui.RootPanel;

public class PackagesDataGridTests extends GWTTestCase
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

   // GWT calls onFocus() as it redraws a grid that has asked for focus, even
   // if focus hasn't arrived or the pane has since replaced the grid. Taking
   // that for focus arriving would have the pane forget where to put it.
   // (Called directly: HtmlUnit doesn't deliver focus as browsers do.)
   public void testFocusHandlerRunsOnlyWithFocusInGrid()
   {
      PackagesDataGrid grid = grid("a", "b");
      int[] arrivals = { 0 };
      grid.setKeyboardFocusHandler(() -> arrivals[0]++);

      assertFalse(grid.hasKeyboardFocus());
      grid.onFocus();
      assertEquals(0, arrivals[0]);

      controlInRow(grid, 1).focus();
      assertTrue(grid.hasKeyboardFocus());
      grid.onFocus();
      assertEquals(1, arrivals[0]);
   }

   private static PackagesDataGrid grid(String... names)
   {
      List<PackageInfo> packages = new ArrayList<>();
      for (String name : names)
         packages.add(packageInfo(name));

      PackagesDataGridResources res = GWT.create(PackagesDataGridResources.class);
      PackagesDataGrid grid = new PackagesDataGrid(packages.size(), res);
      grid.addColumn(new Column<PackageInfo, String>(new ButtonCell())
      {
         @Override
         public String getValue(PackageInfo pkg)
         {
            return pkg.getName();
         }
      });
      RootPanel.get().add(grid);
      grid.setRowData(0, packages);
      grid.flush();
      return grid;
   }

   private static Element controlInRow(PackagesDataGrid grid, int row)
   {
      return DomUtils.querySelector(grid.getRowElement(row), "button");
   }

   private static native PackageInfo packageInfo(String name) /*-{
      return { name: name, library: "lib" };
   }-*/;
}
