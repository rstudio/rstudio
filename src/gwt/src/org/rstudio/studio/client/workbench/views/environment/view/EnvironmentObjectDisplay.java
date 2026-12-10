/*
 * EnvironmentObjectDisplay.java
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

package org.rstudio.studio.client.workbench.views.environment.view;

import java.util.List;

import org.rstudio.core.client.SafeHtmlUtil;
import org.rstudio.core.client.cellview.ScrollingDataGrid;
import org.rstudio.core.client.theme.res.ThemeStyles;
import org.rstudio.studio.client.workbench.views.environment.EnvironmentPane;

import com.google.gwt.cell.client.FieldUpdater;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.EventTarget;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.TableRowElement;
import com.google.gwt.event.dom.client.ContextMenuEvent;
import com.google.gwt.safehtml.shared.SafeHtml;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.text.shared.AbstractSafeHtmlRenderer;
import com.google.gwt.user.cellview.client.AbstractCellTableBuilder;
import com.google.gwt.user.cellview.client.Column;

public abstract class EnvironmentObjectDisplay 
                      extends ScrollingDataGrid<RObjectEntry>
{
   public interface Host
   {
      public boolean enableClickableObjects();
      public boolean useStatePersistence();
      public String getFilterText();
      public int getSortColumn();
      public void setSortColumn(int col);
      public void toggleAscendingSort();
      boolean getAscendingSort();
      boolean getShowInternalFunctions();
      void setShowInternalFunctions(boolean hide);
      public void fillEntryContents(RObjectEntry entry, int idx, 
                                    boolean drawProgress);
   }

   public EnvironmentObjectDisplay(Host host, 
                                   EnvironmentObjectsObserver observer,
                                   String environmentName)
   {
      super(EnvironmentObjects.MAX_ENVIRONMENT_OBJECTS, 
            RObjectEntry.KEY_PROVIDER);

      observer_ = observer;
      host_ = host;
      environmentStyle_ = EnvironmentResources.INSTANCE.environmentStyle();
      environmentStyle_.ensureInjected();
      environmentName_ = environmentName;
      filterRenderer_ = new AbstractSafeHtmlRenderer<String>()
      {
         @Override
         public SafeHtml render(String str)
         {
            SafeHtmlBuilder sb = new SafeHtmlBuilder();
            SafeHtmlUtil.highlightSearchMatch(sb, str, host_.getFilterText(), 
                  ThemeStyles.INSTANCE.filterMatch());
            return sb.toSafeHtml();
         }
      };

      addDomHandler(event ->
      {
         NativeEvent nativeEvent = event.getNativeEvent();
         RObjectEntry entry = entryAt(nativeEvent.getEventTarget());
         if (entry != null)
            observer_.onObjectContextMenu(nativeEvent, entry.rObject, entry.getDisplayValue());
      }, ContextMenuEvent.getType());
   }

   // Installs the builder of the table's rows, which is also what can say
   // which object a row belongs to.
   protected void setRowBuilder(AbstractCellTableBuilder<RObjectEntry> builder)
   {
      rowBuilder_ = builder;
      setTableBuilder(builder);
   }

   /**
    * @return Whether a row shows an object, or part of one, and not a heading.
    */
   protected boolean isObjectRow(TableRowElement row)
   {
      return true;
   }

   private RObjectEntry entryAt(EventTarget target)
   {
      if (rowBuilder_ == null || !Element.is(target))
         return null;

      Element element = Element.as(target);
      while (element != null && element != getElement() && !TableRowElement.is(element))
         element = element.getParentElement();

      if (element == null || !TableRowElement.is(element))
         return null;

      TableRowElement row = TableRowElement.as(element);
      if (!isObjectRow(row))
         return null;

      // -1 for a row the builder didn't write, such as a header's
      int index = rowBuilder_.getRowValueIndex(row) - getPageStart();
      if (index < 0 || index >= getVisibleItemCount())
         return null;

      return getVisibleItem(index);
   }
   
   public abstract List<String> getSelectedObjects();
   public abstract void clearSelection();

   public void setEnvironmentName(String environmentName)
   {
      environmentName_ = environmentName;
   }
   
   // attaches a handler to a column that invokes the associated object
   protected void attachClickToInvoke(Column<RObjectEntry, String> column)
   {
      column.setFieldUpdater(new FieldUpdater<RObjectEntry, String>()
      {
         @Override
         public void update(int index, RObjectEntry object, String value)
         {
            boolean isClickable =
                  host_.enableClickableObjects() &&
                  (object.isPromise() ||
                   object.getCategory() != RObjectEntry.Categories.Value);
            
            if (isClickable)
               observer_.viewObject(object.isPromise() ?
                  "force" : "View", object.rObject.getName());
         }
      });
   }
   
   protected boolean selectionEnabled()
   {
      return environmentName_ == EnvironmentPane.GLOBAL_ENVIRONMENT_NAME;
   }

   protected AbstractSafeHtmlRenderer<String> filterRenderer_;
   protected EnvironmentObjectsObserver observer_;
   protected Host host_;
   protected EnvironmentStyle environmentStyle_;
   protected String environmentName_ = "";

   private AbstractCellTableBuilder<RObjectEntry> rowBuilder_;
}
