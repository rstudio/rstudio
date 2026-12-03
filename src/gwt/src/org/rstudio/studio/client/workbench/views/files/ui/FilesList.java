/*
 * FilesList.java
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
package org.rstudio.studio.client.workbench.views.files.ui;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.SafeHtmlUtil;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.cellview.AriaLabeledCheckboxCell;
import org.rstudio.core.client.cellview.ColumnSortInfo;
import org.rstudio.core.client.cellview.LabeledBoolean;
import org.rstudio.core.client.cellview.LinkColumn;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.VirtualizedDataGrid;
import org.rstudio.studio.client.ResizableHeader;
import org.rstudio.studio.client.common.filetypes.FileIcon;
import org.rstudio.studio.client.common.filetypes.FileIconResourceCell;
import org.rstudio.studio.client.common.filetypes.FileIconResources;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.files.Files;
import org.rstudio.studio.client.workbench.views.files.FilesConstants;
import org.rstudio.studio.client.workbench.views.files.model.FileChange;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.dom.client.Style.WhiteSpace;
import com.google.gwt.event.logical.shared.ResizeEvent;
import com.google.gwt.event.logical.shared.ResizeHandler;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.user.cellview.client.ColumnSortEvent;
import com.google.gwt.user.cellview.client.ColumnSortEvent.Handler;
import com.google.gwt.user.cellview.client.ColumnSortList;
import com.google.gwt.user.cellview.client.TextColumn;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.HasHorizontalAlignment;
import com.google.gwt.user.client.ui.ResizeLayoutPanel;
import com.google.gwt.view.client.CellPreviewEvent;
import com.google.gwt.view.client.DefaultSelectionEventManager;
import com.google.gwt.view.client.DefaultSelectionEventManager.SelectAction;
import com.google.gwt.view.client.ListDataProvider;
import com.google.gwt.view.client.MultiSelectionModel;
import com.google.gwt.view.client.ProvidesKey;


public class FilesList extends Composite
{
   public enum SortOrder
   {
      Lexicographic,
      Natural
   }

   public FilesList(final Files.Display.Observer observer,
                    final FileTypeRegistry fileTypeRegistry,
                    UserPrefs prefs,
                    SortOrder order)
   {
      observer_ = observer;
      prefs_ = prefs;
      order_ = order;

      // create data provider and sort handler
      dataProvider_ = new ListDataProvider<>();
      sortHandler_ = new ColumnSortEvent.ListHandler<>(dataProvider_.getList());

      // create cell table
      filesDataGrid_ = new VirtualizedDataGrid<FileSystemItem>(FilesListDataGridResources.INSTANCE, KEY_PROVIDER)
      {
         @Override
         public double getRowHeight()
         {
            // FilesListDataGridStyle.css sizes rows to 24px for WCAG 2.5.8
            return 24;
         }

         @Override
         public int getTotalNumberOfRows()
         {
            return dataProvider_.getList().size();
         }
         
         @Override
         public String getBorderColor()
         {
            return "transparent";
         }

         // The grid counts focus in its header as its own, and after a redraw
         // would move it to the keyboard-selected cell.
         @Override
         protected boolean resetFocusOnCell()
         {
            if (ModifiedColumnHeader.isMenuButton(DomUtils.getActiveElement()))
               return true;

            return super.resetFocusOnCell();
         }

         // The grid looks its keyboard-selected cell up by row index, and
         // finds none for a row far down a long listing. That cell is the
         // one tab stop among the rows drawn, so look for that.
         @Override
         public void setFocus(boolean focused)
         {
            Element cell = focused
                  ? DomUtils.querySelector(getTableBodyElement(), "[tabindex=\"0\"]")
                  : null;

            if (cell != null)
               cell.focus();
            else
               super.setFocus(focused);
         }
      };
      filesDataGrid_.setHeaderBuilder(new FilesListHeaderBuilder(filesDataGrid_));

      // No header here draws anything from the rows. Rebuilt with each redraw
      // of the rows, as is the default, the Modified header's menu button
      // would be replaced each time, and lost to whatever refers to it: its
      // focus, or a dialog that returns focus to it.
      filesDataGrid_.setAutoHeaderRefreshDisabled(true);
            
      // The ".." row is a navigation row, never a selectable file (#19493).
      // The selection model refuses it: the event manager below keeps its
      // shift anchor across listings, so a shift-click range can span from
      // a row anchored in an earlier listing down through the parent row.
      selectionModel_ = new MultiSelectionModel<FileSystemItem>(KEY_PROVIDER)
      {
         @Override
         public void setSelected(FileSystemItem item, boolean selected)
         {
            if (selected && parentPath_ != null && item == parentPath_)
               return;

            super.setSelected(item, selected);
         }
      };

      filesDataGrid_.setSelectionModel(
         selectionModel_,
         DefaultSelectionEventManager.createCustomManager(
            new DefaultSelectionEventManager.CheckboxEventTranslator<FileSystemItem>()
            {
               @Override
               public SelectAction translateSelectionEvent(CellPreviewEvent<FileSystemItem> event)
               {
                  // The ".." row has no checkbox, but the grid's keyboard
                  // handling would still treat Space on it as a selection
                  // gesture and make it the shift anchor. Ignore it instead.
                  if (parentPath_ != null && event.getValue() == parentPath_)
                     return SelectAction.IGNORE;

                  return super.translateSelectionEvent(event);
               }
            }));
      filesDataGrid_.setWidth("100%");
      filesDataGrid_.getElement().setAttribute("aria-label", constants_.fileBrowserLabel());

      filesDataGrid_.getElement().getStyle().setWhiteSpace(WhiteSpace.NOWRAP);

      // hook-up data provider
      dataProvider_.addDataDisplay(filesDataGrid_);

      // add columns
      addSelectionColumn();
      addIconColumn(fileTypeRegistry);
      nameColumn_ = addNameColumn();
      sizeColumn_ = addSizeColumn();
      modifiedColumn_ = addModifiedColumn();

      // initialize sorting
      addColumnSortHandler();

      // enclose in scroll panel
      layoutPanel_ = new ResizeLayoutPanel();
      initWidget(layoutPanel_);
      layoutPanel_.setWidget(filesDataGrid_);

      layoutPanel_.addResizeHandler(new ResizeHandler()
      {
         @Override
         public void onResize(ResizeEvent event)
         {
            FilesList.this.onResize(event.getWidth(), event.getHeight(), false);
         }
      });

      // Timer for debouncing redraws after file change events
      redrawTimer_ = new Timer()
      {
         @Override
         public void run()
         {
            // re-apply the active sort once per burst (rather than once per
            // ADD event) so a bulk add doesn't trigger a full re-sort per file
            if (resortPending_)
            {
               resortPending_ = false;
               applyColumnSortList();
            }

            filesDataGrid_.redraw();
         }
      };
   }

   private Column<FileSystemItem, LabeledBoolean> addSelectionColumn()
   {
      Column<FileSystemItem, LabeledBoolean> checkColumn =
         new Column<FileSystemItem, LabeledBoolean>(new AriaLabeledCheckboxCell(true, false) {
            @Override
            public void render(Context context, LabeledBoolean value, SafeHtmlBuilder sb)
            {
               // don't render the check box if its for the parent path
               if (parentPath_ == null || context.getIndex() > 0)
                  super.render(context, value, sb);
            }
         })
         {
            @Override
            public LabeledBoolean getValue(FileSystemItem item)
            {
               return new LabeledBoolean(item.getName(), selectionModel_.isSelected(item));
            }


         };
      // the column is too narrow for visible header text, so give its header
      // cell hidden text; an empty <th> leaves the column header unnamed
      filesDataGrid_.addColumn(checkColumn,
            SafeHtmlUtil.visuallyHiddenText(constants_.selectedHeaderText()));
      filesDataGrid_.setColumnWidth(checkColumn, CHECK_COLUMN_WIDTH_PIXELS, Unit.PX);

      return checkColumn;
   }


   private Column<FileSystemItem, FileIcon> addIconColumn(
                              final FileTypeRegistry fileTypeRegistry)
   {
      Column<FileSystemItem, FileIcon> iconColumn =
         new Column<FileSystemItem, FileIcon>(new FileIconResourceCell()) {

            @Override
            public FileIcon getValue(FileSystemItem object)
            {
               if (object == parentPath_)
                  return FileIcon.PARENT_FOLDER_ICON;

               FileIcon icon = fileTypeRegistry.getIconForFile(object);
               if (object.isLink())
                  icon = decorateLinkIcon(object, icon);
               return icon;
            }
         };
      iconColumn.setSortable(true);
      // the column is sized to fit its header, so it is wider than its icons
      iconColumn.setHorizontalAlignment(HasHorizontalAlignment.ALIGN_CENTER);
      filesDataGrid_.addColumn(iconColumn, constants_.fileTypeHeaderText());
      filesDataGrid_.setColumnWidth(iconColumn, ICON_COLUMN_WIDTH_PIXELS, Unit.PX);

      sortHandler_.setComparator(iconColumn, new FilesListComparator() {
         @Override
         public int doCompare(FileSystemItem arg0, FileSystemItem arg1)
         {
            if (arg0.isDirectory() && !arg1.isDirectory())
               return 1;
            else if (arg1.isDirectory() && !arg0.isDirectory())
               return -1;
            else
               return arg0.getExtension().compareTo(arg1.getExtension());
         }
      });

      return iconColumn;
   }

   // Decorates a file-type icon with the link badge (#9924) for a symlink,
   // macOS Finder alias, or Windows shortcut. The tooltip mimics `ls -l`
   // ("name -> target"), falling back to just the name when the target is
   // unavailable (e.g. a broken alias or shortcut). Returns a new FileIcon,
   // leaving the shared registry icon untouched.
   private static FileIcon decorateLinkIcon(FileSystemItem item, FileIcon icon)
   {
      ImageResource2x badge =
         new ImageResource2x(FileIconResources.INSTANCE.iconLinkBadge2x());

      String description = item.isSymlink()
         ? constants_.symbolicLinkBadgeLabel()
         : item.isShortcut()
            ? constants_.shortcutBadgeLabel()
            : constants_.aliasBadgeLabel();

      String target = item.getLinkTarget();
      String tooltip = target != null
         ? item.getName() + " -> " + target
         : item.getName();

      return icon.withLinkBadge(badge, description, tooltip);
   }

   private LinkColumn<FileSystemItem> addNameColumn()
   {
      LinkColumn<FileSystemItem> nameColumn = new LinkColumn<FileSystemItem>(
         dataProvider_,
         new OperationWithInput<FileSystemItem>()
         {
            public void execute(FileSystemItem input)
            {
               observer_.onFileNavigation(input);
            }
         })
         {
            @Override
            public String getValue(FileSystemItem item)
            {
               if (item == parentPath_)
                  return "..";
               else
                  return item.getName();
            }
         };
      nameColumn.setSortable(true);
      filesDataGrid_.addColumn(nameColumn, constants_.nameHeaderText());

      sortHandler_.setComparator(nameColumn, new FilesListComparator() {
         @Override
         public int doCompare(FileSystemItem arg0, FileSystemItem arg1)
         {
            if (order_ == SortOrder.Natural)
            {
               // Natural ordering (the default) preserves ascending sequences
               // in filenames
               return StringUtil.naturalOrderCompare(arg0.getName(), arg1.getName());
            }
            else
            {
               // Lexicographic ordering is simpler (just goes char by char)
               return arg0.getName().compareToIgnoreCase(arg1.getName());
            }
         }
      });

      return nameColumn;
   }


   private TextColumn<FileSystemItem>  addSizeColumn()
   {
      TextColumn<FileSystemItem> sizeColumn = new TextColumn<FileSystemItem>() {
         public String getValue(FileSystemItem file)
         {
            if (!file.isDirectory())
               return StringUtil.formatFileSize(file.getLength());
            else
               return "";
         }
      };
      sizeColumn.setSortable(true);
      sizeColumn.setCellStyleNames(ELLIPSIS_CELL);
      filesDataGrid_.addColumn(sizeColumn, new ResizableHeader(filesDataGrid_, constants_.sizeText()));
      filesDataGrid_.setColumnWidth(sizeColumn, SIZE_COLUMN_WIDTH_PIXELS, Unit.PX);

      sortHandler_.setComparator(sizeColumn, new FoldersOnBottomComparator() {
         @Override
         public int doItemCompare(FileSystemItem arg0, FileSystemItem arg1)
         {
            return Long.valueOf(arg0.getLength()).compareTo(
                                             Long.valueOf(arg1.getLength()));
         }
      });

      return sizeColumn;
   }


   private TextColumn<FileSystemItem> addModifiedColumn()
   {
      TextColumn<FileSystemItem> modColumn = new TextColumn<FileSystemItem>() {
         public String getValue(FileSystemItem file)
         {
            if (!file.isDirectory())
               return StringUtil.formatDate(file.getLastModified());
            else
               return "";
         }
      };
      modColumn.setSortable(true);
      modColumn.setCellStyleNames(ELLIPSIS_CELL);
      modifiedHeader_ = new ModifiedColumnHeader(filesDataGrid_, constants_.modifiedText(), prefs_);
      filesDataGrid_.addColumn(modColumn, modifiedHeader_);
      filesDataGrid_.setColumnWidth(modColumn, MODIFIED_COLUMN_WIDTH_PIXELS, Unit.PX);

      sortHandler_.setComparator(modColumn, new FoldersOnBottomComparator() {
         @Override
         public int doItemCompare(FileSystemItem arg0, FileSystemItem arg1)
         {
            return arg0.getLastModified().compareTo(arg1.getLastModified());
         }
      });

      return modColumn;
   }

   public void resetColumnWidths()
   {
      onResize(true);
   }

   private void addColumnSortHandler()
   {
      filesDataGrid_.addColumnSortHandler(new Handler() {
         @Override
         public void onColumnSort(ColumnSortEvent event)
         {
            ColumnSortList sortList = event.getColumnSortList();

            // insert the default initial sort order for size and modified
            if (!applyingProgrammaticSort_)
            {
               if (event.getColumn().equals(sizeColumn_) &&
                   forceSizeSortDescending)
               {
                  forceSizeSortDescending = false;
                  forceModifiedSortDescending = true;
                  sortList.insert(0,
                                  new com.google.gwt.user.cellview.client.ColumnSortList.ColumnSortInfo(event.getColumn(), false));
               }
               else if (event.getColumn().equals(modifiedColumn_) &&
                        forceModifiedSortDescending)
               {
                  forceModifiedSortDescending = false;
                  forceSizeSortDescending = true;
                  sortList.insert(0,
                                  new com.google.gwt.user.cellview.client.ColumnSortList.ColumnSortInfo(event.getColumn(), false));
               }
               else
               {
                  forceModifiedSortDescending = true;
                  forceSizeSortDescending = true;
               }
            }

            // record sort order and fire event to observer
            JsArray<ColumnSortInfo> sortOrder = newSortOrderArray();
            for (int i=0; i<sortList.size(); i++)
            {
               // match the column index
               com.google.gwt.user.cellview.client.ColumnSortList.ColumnSortInfo sortInfo = sortList.get(i);
               Object column = sortInfo.getColumn();

               for (int c=0; c<filesDataGrid_.getColumnCount(); c++)
               {
                  if (filesDataGrid_.getColumn(c).equals(column))
                  {
                     boolean ascending = sortInfo.isAscending();
                     sortOrder.push(ColumnSortInfo.create(c, ascending));
                     break;
                  }
               }
            }
            observer_.onColumnSortOrderChanaged(sortOrder);

            // record active sort column ascending state
            activeSortColumnAscending_ = event.isSortAscending();

            // delegate the sort
            sortHandler_.onColumnSort(event);

            // The table redraws the headers a sort has changed only when rows are pushed, and
            // sorting an empty list pushes none, so redraw them here or the sort icon and
            // aria-sort go stale. A sort the list applies itself changes no header.
            if (!applyingProgrammaticSort_)
               filesDataGrid_.redrawHeaders();
         }

         private native final JsArray<ColumnSortInfo> newSortOrderArray()
         /*-{
            return [];
         }-*/;
         private boolean forceSizeSortDescending = true;
         private boolean forceModifiedSortDescending = true;
      });
   }



   public void setColumnSortOrder(JsArray<ColumnSortInfo> sortOrder)
   {
      if (sortOrder != null)
      {
         ColumnSortInfo.setSortList(filesDataGrid_, sortOrder);
      }
      else
      {
         ColumnSortList columnSortList = filesDataGrid_.getColumnSortList();
         columnSortList.clear();
         columnSortList.push(nameColumn_);
      }
   }


   public void displayFiles(FileSystemItem containingPath,
                            JsArray<FileSystemItem> files)
   {
      // clear the selection
      selectNone();

      // A folder's keyboard focus starts on its first row's name, not in the
      // checkbox column, which the ".." row leaves empty. Showing the same
      // folder again, as a refresh does, keeps the focused cell.
      if (containingPath_ == null ||
          !containingPath_.getPath().equals(containingPath.getPath()))
      {
         filesDataGrid_.setKeyboardSelectedColumn(
               filesDataGrid_.getColumnIndex(nameColumn_), false);
         filesDataGrid_.setKeyboardSelectedRow(0, false);
      }

      // set containing path
      containingPath_ = containingPath;
      parentPath_ = containingPath_.getParentPath();

      // set page size (+1 for parent path)
      filesDataGrid_.setPageSize(files.length() + 1);

      // get underlying list
      List<FileSystemItem> fileList = dataProvider_.getList();
      fileList.clear();

      // add entry for parent path if we have one
      if (parentPath_ != null)
         fileList.add(parentPath_);

      // add files to table
      for (int i = 0, n = files.length(); i < n; i++)
         fileList.add(files.get(i));

      // apply sort list
      applyColumnSortList();
      
      // force redraw of data grid
      filesDataGrid_.redraw();

      // fire selection changed
      observer_.onFileSelectionChanged();
   }

   public void selectAll()
   {
      for (FileSystemItem item : dataProvider_.getList())
      {
         if (item != parentPath_)
            selectionModel_.setSelected(item, true);
      }
   }

   public boolean containsFocus()
   {
      Element active = DomUtils.getActiveElement();
      return active != null && DomUtils.isDescendant(active, getElement());
   }

   public boolean menuButtonHasFocus()
   {
      return isMenuButton(DomUtils.getActiveElement());
   }

   // The menu holds focus outside the list, and gives it to its button when
   // it closes.
   public boolean menuShowing()
   {
      return modifiedHeader_.isMenuShowing();
   }

   // Whether an element is the Modified header's menu button: the one now in
   // the header, or one a rebuilt header has since replaced.
   public boolean isMenuButton(Element element)
   {
      return ModifiedColumnHeader.isMenuButton(element);
   }

   // Focuses the Modified header's menu button, or the list's cells when the
   // header is too narrow to show the button.
   public void focusMenuButton()
   {
      if (!ModifiedColumnHeader.focusMenuButton())
         focus();
   }

   // Focuses the list's keyboard-selected cell as rendered now. Setting the
   // selected row instead would make the grid hold that row's position across
   // a listing of the same folder, rather than keep focus on the same file.
   public void focus()
   {
      filesDataGrid_.setFocus(true);
   }

   public void selectNone()
   {
      selectionModel_.clear();
   }


   public ArrayList<FileSystemItem> getSelectedFiles()
   {
      // first make sure there are no leftover items in the selected set
      Set<FileSystemItem> selectedSet = selectionModel_.getSelectedSet();
      selectedSet.retainAll(dataProvider_.getList());

      return new ArrayList<>(selectedSet);
   }

   public void updateWithAction(FileChange viewAction)
   {
      final FileSystemItem file = viewAction.getFile();
      final List<FileSystemItem> files = getFiles();
      switch(viewAction.getType())
      {
      case FileChange.ADD:
         if (file.getParentPath().equalTo(containingPath_))
         {
            int row = rowForFile(file);
            if (row == -1)
            {
               files.add(file);
               filesDataGrid_.setPageSize(files.size() + 1);

               // re-apply the active sort so the new file lands in its
               // sorted position rather than at the bottom of the list.
               // the sort is deferred onto the redraw timer so that a bulk
               // add (e.g. git pull) collapses into a single sort + redraw
               // rather than re-sorting the whole list on every ADD event.
               resortPending_ = true;
               scheduleRedraw();
            }
            else
            {
               // since we eagerly perform renames at the client UI
               // layer then sometimes an "added" file is really just
               // a rename. in this case the file already exists due
               // to the eager rename in the client but still needs its
               // metadata updated
               files.set(row, file);
            }
         }
         break;

      case FileChange.MODIFIED:
         {
            int row = rowForFile(file);
            if (row != -1)
            {
               // the selection model loses the selection state when we update
               // the row, so save and restore it manually.
               boolean selected = selectionModel_.isSelected(file);
               files.set(row, file);
               selectionModel_.setSelected(file, selected);
            }
         }
         break;

      case FileChange.DELETE:
         {
            int row = rowForFile(file);
            if (row != -1)
            {
               files.remove(row);

               // if a file is deleted and then re-added within the same
               // event loop (as occurs when gedit saves a text file) the
               // table doesn't always update correctly (it has a duplicate
               // of the item deleted / re-added). the call to flush overcomes
               // this issue
               dataProvider_.flush();
            }
         }
         break;

      default:
         Debug.log("Unexpected file change type: " + viewAction.getType());

         break;
      }
   }

   public void renameFile(FileSystemItem from, FileSystemItem to)
   {
      int index = getFiles().indexOf(from);
      if (index != -1)
      {
         selectNone();
         getFiles().set(index, to);
      }
   }

   private List<FileSystemItem> getFiles()
   {
      return dataProvider_.getList();
   }

   private int rowForFile(FileSystemItem file)
   {
      List<FileSystemItem> files = getFiles();
      for (int i=0; i<files.size(); i++)
         if (files.get(i).equalTo(file))
            return i;

      return -1;
   }

   private void applyColumnSortList()
   {
      applyingProgrammaticSort_ = true;
      ColumnSortEvent.fire(filesDataGrid_,
                           filesDataGrid_.getColumnSortList());
      applyingProgrammaticSort_ = false;
   }

   public void redraw()
   {
      onResize(false);

      // deferred to ensure that browser has responded to our
      // resize request
      Scheduler.get().scheduleDeferred(new ScheduledCommand()
      {
         @Override
         public void execute()
         {
            filesDataGrid_.redraw();
         }
      });
   }

   private void scheduleRedraw()
   {
      // Debounce redraws to avoid excessive rendering when multiple
      // file change events arrive in quick succession (e.g., after git pull)
      redrawTimer_.schedule(REDRAW_DELAY_MS);
   }

   public void onResize(boolean forceResize)
   {
      onResize(
            layoutPanel_.getOffsetWidth(),
            layoutPanel_.getOffsetHeight(),
            forceResize);
   }

   private void onResize(int width,
                         int height,
                         boolean forceResize)
   {
      // Enforce a minimum column width on the name column.
      int newState = width < BOUNDARY_WIDTH_PIXELS ? STATE_SMALL : STATE_LARGE;

      // Avoid over-eager updating of column widths.
      if (!forceResize && state_ == STATE_LARGE && state_ == newState)
         return;

      state_ = newState;

      // The name column takes the width the other columns leave. The widths
      // below are recomputed a frame after the pane resizes, so a name column
      // sized in pixels would leave the table wider than a pane that had just
      // narrowed, and the grid would flash a horizontal scrollbar (#19593).
      filesDataGrid_.setColumnWidth(nameColumn_, "auto");

      if (state_ == STATE_LARGE)
      {
         filesDataGrid_.setColumnWidth(sizeColumn_, SIZE_COLUMN_WIDTH_PIXELS, Unit.PX);
         filesDataGrid_.setColumnWidth(modifiedColumn_, MODIFIED_COLUMN_WIDTH_PIXELS, Unit.PX);
         return;
      }

      // Otherwise, we need to update column widths one by one.
      // The right-most columns lose width first.
      // TODO: Properly abstract this out into some kind of sizing
      // policy that DataGrids can adopt / use.
      int leftoverWidth = width
            - MINIMUM_NAME_COLUMN_WIDTH_PIXELS
            - CHECK_COLUMN_WIDTH_PIXELS
            - ICON_COLUMN_WIDTH_PIXELS;

      if (leftoverWidth < 0)
      {
         filesDataGrid_.setColumnWidth(sizeColumn_, 0, Unit.PX);
         filesDataGrid_.setColumnWidth(modifiedColumn_, 0, Unit.PX);
      }
      else if (leftoverWidth < SIZE_COLUMN_WIDTH_PIXELS)
      {
         filesDataGrid_.setColumnWidth(sizeColumn_, leftoverWidth, Unit.PX);
         filesDataGrid_.setColumnWidth(modifiedColumn_, 0, Unit.PX);
      }
      else if (leftoverWidth < SIZE_COLUMN_WIDTH_PIXELS + MODIFIED_COLUMN_WIDTH_PIXELS)
      {
         filesDataGrid_.setColumnWidth(sizeColumn_, SIZE_COLUMN_WIDTH_PIXELS, Unit.PX);
         filesDataGrid_.setColumnWidth(modifiedColumn_, leftoverWidth - SIZE_COLUMN_WIDTH_PIXELS, Unit.PX);
      }

   }

   private static final ProvidesKey<FileSystemItem> KEY_PROVIDER =
      new ProvidesKey<FileSystemItem>() {
         @Override
         public Object getKey(FileSystemItem item)
         {
            return item.getPath();
         }
    };

    // comparator which ensures that the parent path is always on top
    private abstract class FilesListComparator implements Comparator<FileSystemItem>
    {
       @Override
       public int compare(FileSystemItem arg0, FileSystemItem arg1)
       {
          int ascendingFactor = activeSortColumnAscending_ ? -1 : 1;

          if (arg0 == parentPath_)
             return 1 * ascendingFactor;
          else if (arg1 == parentPath_)
             return -1 * ascendingFactor;
          else
             return doCompare(arg0, arg1);
       }

       protected abstract int doCompare(FileSystemItem arg0, FileSystemItem arg1);
    }

    private abstract class SeparateFoldersComparator extends FilesListComparator
    {
       public SeparateFoldersComparator(boolean foldersOnBottom)
       {
          if (foldersOnBottom)
             sortFactor_ = 1;
          else
             sortFactor_ = -1;
       }

       protected int doCompare(FileSystemItem arg0, FileSystemItem arg1)
       {
          int ascendingResult = activeSortColumnAscending_ ? 1 : -1;

          if (arg0.isDirectory() && !arg1.isDirectory())
             return ascendingResult * sortFactor_;
          else if (arg1.isDirectory() && !arg0.isDirectory())
             return -ascendingResult * sortFactor_;
          else
             return doItemCompare(arg0, arg1);
       }

       protected abstract int doItemCompare(FileSystemItem arg0, FileSystemItem arg1);

       private final int sortFactor_;
    }

    private abstract class FoldersOnBottomComparator extends SeparateFoldersComparator
    {
       public FoldersOnBottomComparator()
       {
          super(true);
       }
    }

    @SuppressWarnings("unused")
    private abstract class FoldersOnTopComparator extends SeparateFoldersComparator
    {
       public FoldersOnTopComparator()
       {
          super(false);
       }
    }


   private FileSystemItem containingPath_ = null;
   private FileSystemItem parentPath_ = null;

   private final VirtualizedDataGrid<FileSystemItem> filesDataGrid_;
   private final LinkColumn<FileSystemItem> nameColumn_;
   private final TextColumn<FileSystemItem> sizeColumn_;
   private final TextColumn<FileSystemItem> modifiedColumn_;
   private ModifiedColumnHeader modifiedHeader_;
   private final UserPrefs prefs_;
   private final SortOrder order_;
   private boolean activeSortColumnAscending_ = true;
   private boolean applyingProgrammaticSort_ = false;
   private boolean resortPending_ = false;


   private final MultiSelectionModel<FileSystemItem> selectionModel_;
   private final ListDataProvider<FileSystemItem> dataProvider_;
   private final ColumnSortEvent.ListHandler<FileSystemItem> sortHandler_;

   private final Files.Display.Observer observer_;
   private final ResizeLayoutPanel layoutPanel_;
   private final Timer redrawTimer_;

   private static final int REDRAW_DELAY_MS = 100;
   // FilePathToolbar sizes its select-all checkbox layer to this column
   static final int CHECK_COLUMN_WIDTH_PIXELS = 30;
   // wide enough for the "Type" header beside its sort icon
   private static final int ICON_COLUMN_WIDTH_PIXELS = 56;
   private static final String ELLIPSIS_CELL =
         FilesListDataGridResources.INSTANCE.dataGridStyle().ellipsisCell();
   private static final int SIZE_COLUMN_WIDTH_PIXELS = 80;
   private static final int MODIFIED_COLUMN_WIDTH_PIXELS = 160;

   private static final int BOUNDARY_WIDTH_PIXELS = 500;
   private static final int MINIMUM_NAME_COLUMN_WIDTH_PIXELS =
         BOUNDARY_WIDTH_PIXELS -
         CHECK_COLUMN_WIDTH_PIXELS -
         ICON_COLUMN_WIDTH_PIXELS -
         SIZE_COLUMN_WIDTH_PIXELS -
         MODIFIED_COLUMN_WIDTH_PIXELS;

   private static final int STATE_UNKNOWN = 0;
   private static final int STATE_SMALL   = 1;
   private static final int STATE_LARGE   = 2;

   private int state_ = STATE_UNKNOWN;
   private static final FilesConstants constants_ = GWT.create(FilesConstants.class);

}
