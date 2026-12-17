/*
 * PackagesDataGrid.java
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

import com.google.gwt.core.client.Duration;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.RStudioDataGrid;
import org.rstudio.studio.client.workbench.views.packages.model.PackageInfo;

import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.user.client.Command;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.EventTarget;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.NodeList;
import com.google.gwt.dom.client.TableCellElement;
import com.google.gwt.dom.client.TableRowElement;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.user.cellview.client.DataGrid;
import com.google.gwt.user.cellview.client.Header;
import com.google.gwt.user.client.ui.CustomScrollPanel;
import com.google.gwt.user.client.ui.HeaderPanel;
import com.google.gwt.user.client.ui.IsWidget;
import com.google.gwt.view.client.CellPreviewEvent;

/**
 * The Packages pane's package list. Keyboard focus lands on the controls in
 * its rows (the load checkbox, the package name, and the buttons) and not on
 * the cells holding them, and the arrow keys move between those controls.
 */
public class PackagesDataGrid extends RStudioDataGrid<PackageInfo>
{
   /** Marks the row holding a library's heading, which isn't a package's row. */
   public static final String LIBRARY_HEADER_ATTRIBUTE = "data-library-header";

   /** Marks a package name, which is a link without being an anchor. */
   public static final String LINK_ROLE = "link";

   public PackagesDataGrid(int max, DataGrid.Resources res)
   {
      super(max, res);
      setKeyboardSelectionHandler(new KeyboardHandler());

      HeaderPanel panel = (HeaderPanel) getWidget();
      CustomScrollPanel scroller = (CustomScrollPanel) panel.getContentWidget();
      removeFromTabOrder(scroller.getHorizontalScrollbar());
      removeFromTabOrder(scroller.getVerticalScrollbar());
   }

   // Browsers make a scrolling element with nothing focusable inside it a tab
   // stop, which a scrollbar that's always shown is. The list scrolls to
   // whichever control has focus, so its scrollbars needn't be tab stops.
   private static void removeFromTabOrder(IsWidget scrollbar)
   {
      if (scrollbar == null)
         return;

      Element scrollable = scrollbar.asWidget().getElement().getFirstChildElement();
      if (scrollable != null)
         scrollable.setTabIndex(-1);
   }

   @Override
   protected Element getKeyboardSelectedElement(TableCellElement td)
   {
      Element control = td == null ? null : controlIn(td, controlOffset_);
      return control != null ? control : super.getKeyboardSelectedElement(td);
   }

   @Override
   protected void setFocusable(Element elem, boolean focusable)
   {
      if (focusable || !isControl(elem))
      {
         super.setFocusable(elem, focusable);
         return;
      }

      // The base class removes the tabindex, which would make a button or
      // checkbox a tab stop again, and would drop focus from a package name
      // reselected while it has focus. Every control in the cell gets -1.
      NodeList<Element> controls = controlsIn(cellOf(elem));
      for (int i = 0; i < controls.getLength(); i++)
         controls.getItem(i).setTabIndex(-1);
   }

   /** Where keyboard focus is in the list, to carry over to a rebuilt list. */
   public static class KeyboardPosition
   {
      private KeyboardPosition(PackageInfo pkg, int row, PackagesDataGrid grid)
      {
         name_ = pkg.getName();
         library_ = pkg.getLibrary();
         row_ = row;
         column_ = grid.getKeyboardSelectedColumn();
         offset_ = grid.controlOffset_;
         preferredColumn_ = grid.preferredColumn_;
         preferredOffset_ = grid.preferredOffset_;
      }

      private boolean isAt(PackageInfo pkg)
      {
         return StringUtil.equals(name_, pkg.getName()) &&
               StringUtil.equals(library_, pkg.getLibrary());
      }

      private final String name_;
      private final String library_;
      private final int row_;
      private final int column_;
      private final int offset_;

      // The control Up and Down return to, which the selected one isn't when
      // its row lacks that control.
      private final int preferredColumn_;
      private final int preferredOffset_;
   }

   /**
    * @return the focused control's position, or null if focus isn't in the list
    */
   public KeyboardPosition getKeyboardPosition()
   {
      int row = getKeyboardSelectedRow();
      if (!hasKeyboardFocus() || row < 0 || row >= getVisibleItemCount())
         return null;

      return new KeyboardPosition(getVisibleItem(row), row, this);
   }

   /** @return whether keyboard focus is on one of the list's controls */
   public boolean hasKeyboardFocus()
   {
      Element active = DomUtils.getActiveElement();
      return active != null && getElement().isOrHasChild(active);
   }

   /**
    * Selects the control at a position recorded from an earlier list showing
    * these packages, and focuses it unless something else has taken focus.
    * A package that is gone (it was removed) gives its place to the package
    * now in its row.
    *
    * @return whether focus was asked for; it arrives after this returns
    */
   public boolean restoreKeyboardPosition(KeyboardPosition position)
   {
      int count = getVisibleItemCount();
      // TEMPORARY diagnostics for the Fedora focus-restore failure.
      PackagesDataGrid.diag("grid restore: count=" + count + " savedRow=" + position.row_ +
            " attached=" + isAttached());
      if (count == 0)
         return false;

      int row = Math.min(position.row_, count - 1);
      for (int i = 0; i < count; i++)
      {
         if (position.isAt(getVisibleItem(i)))
         {
            row = i;
            break;
         }
      }

      // Asking for a row makes the list render any rows it has yet to.
      getRowElement(row);

      Element active = DomUtils.getActiveElement();
      boolean focusIsFree = active == null || active.hasTagName("body");
      PackagesDataGrid.diag("grid restore: row=" + row + " active=" +
            (active == null ? "null" : active.getTagName()) + " focusIsFree=" + focusIsFree +
            " column=" + position.column_);
      preferredColumn_ = position.column_;
      preferredOffset_ = position.offset_;
      moveToRow(row, focusIsFree);
      PackagesDataGrid.diag("grid restore: after moveToRow selectedRow=" +
            getKeyboardSelectedRow() + " selectedColumn=" + getKeyboardSelectedColumn());

      if (position.preferredColumn_ >= 0)
      {
         preferredColumn_ = position.preferredColumn_;
         preferredOffset_ = position.preferredOffset_;
      }
      return focusIsFree;
   }

   /** Sets what to run each time keyboard focus arrives on one of the controls. */
   public void setKeyboardFocusHandler(Command handler)
   {
      keyboardFocusHandler_ = handler;
   }

   @Override
   protected void onFocus()
   {
      super.onFocus();
      if (keyboardFocusHandler_ != null)
         keyboardFocusHandler_.execute();
   }

   // The saved column is an index, which stops naming the same column when
   // one is added or removed (the Source column can be, on a live list).
   @Override
   public void insertColumn(int beforeIndex, Column<PackageInfo, ?> col,
                            Header<?> header, Header<?> footer)
   {
      preferredColumn_ = -1;
      super.insertColumn(beforeIndex, col, header, footer);
   }

   @Override
   public void removeColumn(int index)
   {
      preferredColumn_ = -1;
      super.removeColumn(index);
   }

   // The table builder emits a library's heading as the first sub-row of that
   // library's first package, so the package's own row is its second. Keyboard
   // selection always wants the package's row, whatever sub-row it asks for.
   @Override
   protected TableRowElement getSubRowElement(int absRow, int subrow)
   {
      TableRowElement row = super.getSubRowElement(absRow, 0);
      if (row == null || !row.hasAttribute(LIBRARY_HEADER_ATTRIBUTE))
         return row;

      Element next = row.getNextSiblingElement();
      return next == null ? null : next.<TableRowElement>cast();
   }

   // Replacing rows starts at this element, so it has to be a package's first
   // sub-row, heading included, or a redraw would leave the old heading behind.
   @Override
   protected TableRowElement getChildElement(int row)
   {
      return super.getSubRowElement(row + getPageStart(), 0);
   }

   private TableRowElement packageRow(int row)
   {
      return getSubRowElement(row + getPageStart(), 0);
   }

   // TEMPORARY diagnostics for the Fedora focus-restore failure. The time
   // lets the test order these among the focus changes it records.
   public static void diag(String message)
   {
      Debug.logToConsole("[pkgfocus] t=" + (long) Duration.currentTimeMillis() + " " + message);
   }

   private static boolean isControl(Element el)
   {
      return el.hasTagName("button") || el.hasTagName("input") ||
            LINK_ROLE.equals(el.getAttribute("role"));
   }

   private static NodeList<Element> controlsIn(Element el)
   {
      return DomUtils.querySelectorAll(el, CONTROLS);
   }

   // The cell's control that is `offset` places before its last one. A package
   // name follows its vulnerability button, so offset 0 is the name.
   private static Element controlIn(Element td, int offset)
   {
      NodeList<Element> controls = controlsIn(td);
      int count = controls.getLength();
      return count == 0 ? null : controls.getItem(Math.max(0, count - 1 - offset));
   }

   private static Element cellOf(Element control)
   {
      return DomUtils.findParentElement(control, el -> el.hasTagName(TableCellElement.TAG_TD));
   }

   private static int indexOf(NodeList<Element> elements, Element el)
   {
      for (int i = 0; i < elements.getLength(); i++)
      {
         if (elements.getItem(i) == el)
            return i;
      }
      return -1;
   }

   private void selectControl(int row, Element control, boolean stealFocus)
   {
      TableCellElement td = cellOf(control).cast();
      NodeList<Element> controls = controlsIn(td);
      controlOffset_ = controls.getLength() - 1 - indexOf(controls, control);

      if (td.getCellIndex() != getKeyboardSelectedColumn())
         setKeyboardSelectedColumn(td.getCellIndex(), false);
      setKeyboardSelectedRow(row, stealFocus);
   }

   // Moves along the row, on to the next or previous row at its end.
   private void moveAcross(int direction)
   {
      int row = getKeyboardSelectedRow();
      TableRowElement tr = packageRow(row);
      if (tr == null)
         return;

      NodeList<Element> controls = controlsIn(tr);
      int target = indexOf(controls, getKeyboardSelectedElement()) + direction;
      if (target < 0 || target >= controls.getLength())
      {
         row += direction;
         if (row < 0 || row >= getVisibleItemCount())
            return;

         controls = controlsIn(packageRow(row));
         target = direction > 0 ? 0 : controls.getLength() - 1;
      }

      Element control = controls.getItem(target);
      selectControl(row, control, true);
      preferControl(cellOf(control).<TableCellElement>cast().getCellIndex());
   }

   // Records the selected control as the one Up and Down try to stay on.
   private void preferControl(int column)
   {
      preferredColumn_ = column;
      preferredOffset_ = controlOffset_;
   }

   // Moves to another row, keeping the control the user last chose. A row
   // with no vulnerability button takes focus on its name, and one with an
   // empty column (a base package has no Remove button) on the nearest
   // earlier column's control. The next row that has the control gets it.
   private void moveToRow(int row)
   {
      moveToRow(row, true);
   }

   private void moveToRow(int row, boolean stealFocus)
   {
      row = Math.max(0, Math.min(row, getVisibleItemCount() - 1));
      TableRowElement tr = packageRow(row);
      PackagesDataGrid.diag("moveToRow: row=" + row + " stealFocus=" + stealFocus +
            " tr=" + (tr != null) + " bodyRows=" + getTableBodyElement().getRows().getLength() +
            " preferredColumn=" + preferredColumn_);
      if (tr == null)
         return;

      if (preferredColumn_ < 0)
         preferControl(getKeyboardSelectedColumn());

      NodeList<TableCellElement> cells = tr.getCells();
      int column = Math.min(preferredColumn_, cells.getLength() - 1);
      int offset = column == preferredColumn_ ? preferredOffset_ : 0;
      for (; column >= 0; column--)
      {
         Element control = controlIn(cells.getItem(column), offset);
         if (control != null)
         {
            PackagesDataGrid.diag("moveToRow: selecting control <" + control.getTagName() +
                  "> in column " + column);
            selectControl(row, control, stealFocus);
            return;
         }
         offset = 0;
      }
      PackagesDataGrid.diag("moveToRow: no control found in row " + row);
   }

   private int rowsPerPage()
   {
      TableRowElement tr = packageRow(getKeyboardSelectedRow());
      int rowHeight = tr == null ? 0 : tr.getOffsetHeight();
      return rowHeight <= 0 ? 1 : Math.max(1, viewportHeight() / rowHeight - 1);
   }

   // The height of the element the rows scroll in: the nearest one around
   // them that is shorter than its content.
   private int viewportHeight()
   {
      Element grid = getElement();
      for (Element el = getTableBodyElement(); el != null && el != grid; el = el.getParentElement())
      {
         if (el.getClientHeight() > 0 && el.getScrollHeight() > el.getClientHeight())
            return el.getClientHeight();
      }
      return grid.getClientHeight();
   }

   // Replaces the grid's own handler, which moves between cells, consumes the
   // space key a checkbox or button needs, and reselects a row on every focus.
   private class KeyboardHandler implements CellPreviewEvent.Handler<PackageInfo>
   {
      @Override
      public void onCellPreview(CellPreviewEvent<PackageInfo> event)
      {
         NativeEvent nativeEvent = event.getNativeEvent();
         String type = nativeEvent.getType();

         if (BrowserEvents.KEYDOWN.equals(type))
         {
            if (!event.isCellEditing() &&
                KeyboardShortcut.getModifierValue(nativeEvent) == KeyboardShortcut.NONE &&
                handleKey(nativeEvent.getKeyCode()))
            {
               event.setCanceled(true);
               nativeEvent.preventDefault();
            }
            return;
         }

         if (BrowserEvents.CLICK.equals(type) || BrowserEvents.FOCUS.equals(type))
            selectTarget(event);
      }

      private boolean handleKey(int keyCode)
      {
         int row = getKeyboardSelectedRow();
         switch (keyCode)
         {
         case KeyCodes.KEY_LEFT:      moveAcross(-1);                  return true;
         case KeyCodes.KEY_RIGHT:     moveAcross(1);                   return true;
         case KeyCodes.KEY_UP:        moveToRow(row - 1);              return true;
         case KeyCodes.KEY_DOWN:      moveToRow(row + 1);              return true;
         case KeyCodes.KEY_PAGEUP:    moveToRow(row - rowsPerPage());  return true;
         case KeyCodes.KEY_PAGEDOWN:  moveToRow(row + rowsPerPage());  return true;
         case KeyCodes.KEY_HOME:      moveToRow(0);                    return true;
         case KeyCodes.KEY_END:       moveToRow(Integer.MAX_VALUE);    return true;
         default:                                                      return false;
         }
      }

      // A click or focus on a control makes it the keyboard selected one. The
      // browser has focused it already. A click elsewhere in a row changes
      // nothing, since a cell with no control can't be the tab stop.
      private void selectTarget(CellPreviewEvent<PackageInfo> event)
      {
         EventTarget target = event.getNativeEvent().getEventTarget();
         if (!Element.is(target))
            return;

         Element control = DomUtils.findParentElement(
               Element.as(target), true, PackagesDataGrid::isControl);
         if (control == null)
            return;

         // Focus arriving on the control the arrow keys just selected changes
         // nothing, least of all the column Up and Down are staying in.
         int row = event.getIndex() - getPageStart();
         if (row == getKeyboardSelectedRow() && control == getKeyboardSelectedElement())
            return;

         selectControl(row, control, false);
         preferControl(event.getColumn());
      }
   }

   private static final String CONTROLS = "button, input, [role=\"" + LINK_ROLE + "\"]";

   private Command keyboardFocusHandler_;

   // Which of a cell's controls is keyboard selected, counted from its last.
   private int controlOffset_ = 0;

   // The column Up and Down try to stay in, or -1 until the user chooses one,
   // and which of that column's controls, counted like controlOffset_.
   private int preferredColumn_ = -1;
   private int preferredOffset_ = 0;
}
