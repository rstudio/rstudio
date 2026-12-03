/*
 * FilesListHeaderBuilder.java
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
package org.rstudio.studio.client.workbench.views.files.ui;

import org.rstudio.core.client.files.FileSystemItem;

import com.google.gwt.cell.client.Cell.Context;
import com.google.gwt.dom.builder.shared.ButtonBuilder;
import com.google.gwt.dom.builder.shared.DivBuilder;
import com.google.gwt.dom.builder.shared.TableCellBuilder;
import com.google.gwt.dom.builder.shared.TableRowBuilder;
import com.google.gwt.user.cellview.client.AbstractCellTable;
import com.google.gwt.user.cellview.client.AbstractCellTable.Style;
import com.google.gwt.user.cellview.client.AbstractHeaderOrFooterBuilder;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.user.cellview.client.ColumnSortList;
import com.google.gwt.user.cellview.client.ColumnSortList.ColumnSortInfo;
import com.google.gwt.user.cellview.client.Header;

// Builds the Files pane's header row as GWT's DefaultHeaderOrFooterBuilder
// does, and adds the Modified column's menu button to its header cell. The
// default builder renders everything a header draws inside the sort button,
// and a button nested in that one would not be exposed as a control.
class FilesListHeaderBuilder extends AbstractHeaderOrFooterBuilder<FileSystemItem>
{
   FilesListHeaderBuilder(AbstractCellTable<FileSystemItem> table)
   {
      super(table, false);
   }

   @Override
   protected boolean buildHeaderOrFooterImpl()
   {
      AbstractCellTable<FileSystemItem> table = getTable();
      Style style = table.getResources().style();

      ColumnSortList sortList = table.getColumnSortList();
      ColumnSortInfo sortInfo = sortList.size() == 0 ? null : sortList.get(0);

      TableRowBuilder tr = startRow();
      for (int i = 0, n = table.getColumnCount(); i < n; i++)
      {
         Column<FileSystemItem, ?> column = table.getColumn(i);
         Header<?> header = getHeader(i);
         boolean isSorted = sortInfo != null && sortInfo.getColumn() == column;
         boolean isSortAscending = isSorted && sortInfo.isAscending();

         StringBuilder classes = new StringBuilder(style.header());
         if (i == 0)
            classes.append(" ").append(style.firstColumnHeader());
         if (i == n - 1)
            classes.append(" ").append(style.lastColumnHeader());
         if (column.isSortable())
            classes.append(" ").append(style.sortableHeader());
         if (isSorted)
            classes.append(" ").append(isSortAscending ? style.sortedHeaderAscending() : style.sortedHeaderDescending());
         if (header.getHeaderStyleNames() != null)
            classes.append(" ").append(header.getHeaderStyleNames());

         TableCellBuilder th = tr.startTH().className(classes.toString());
         enableColumnHandlers(th, column);

         // A header cell is named by its content, and the menu button's label
         // would otherwise become part of the column's name.
         ModifiedColumnHeader menuHeader =
               header instanceof ModifiedColumnHeader ? (ModifiedColumnHeader) header : null;
         if (menuHeader != null)
            th.attribute("aria-label", menuHeader.getValue());

         Context context = new Context(0, i, header.getKey());
         if (column.isSortable())
         {
            // The th keeps its columnheader role, which carries aria-sort, so
            // the sort control is a button inside it. An unsorted header also
            // takes the events on the th's own padding.
            if (isSorted)
               th.attribute("aria-sort", isSortAscending ? "ascending" : "descending");
            else
               enableHeaderHandlers(th, header);

            DivBuilder sortButton = th.startDiv().attribute("role", "button").tabIndex(-1);
            renderSortableHeader(sortButton, context, header, isSorted, isSortAscending);
            sortButton.endDiv();
         }
         else
         {
            renderSortableHeader(th, context, header, false, false);
         }

         if (menuHeader != null)
         {
            ButtonBuilder menuButton = th.startPushButton();
            enableHeaderHandlers(menuButton, header);
            menuHeader.buildMenuButton(menuButton);
            menuButton.endButton();
         }

         th.endTH();
      }
      tr.endTR();

      return true;
   }
}
