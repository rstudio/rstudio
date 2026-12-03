/*
 * ModifiedColumnHeader.java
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

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.core.client.widget.UserPrefMenuItem;
import org.rstudio.studio.client.ResizableHeader;
import org.rstudio.studio.client.common.icons.StandardIcons;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.files.FilesConstants;

import com.google.gwt.cell.client.Cell.Context;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.builder.shared.ButtonBuilder;
import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.user.cellview.client.AbstractCellTable;

// The header of the Files pane's Modified column. Besides sorting and resizing
// the column, it owns the menu button for the date/time display format.
// FilesListHeaderBuilder renders that button after the header's sort button
// rather than inside it, where assistive technology would not expose it.
class ModifiedColumnHeader extends ResizableHeader
{
   ModifiedColumnHeader(AbstractCellTable<?> table, String text, UserPrefs prefs)
   {
      super(table, text, BrowserEvents.MOUSEDOWN, BrowserEvents.KEYDOWN);
      setHeaderStyleNames(STYLE.menuButtonHeader());

      // By default dates are formatted according to the system region in the
      // local time zone; these toggles override that.
      menu_ = new ToolbarPopupMenu();
      menu_.addItem(new UserPrefMenuItem<>(
            prefs.dateTimeUseIso8601(),
            true,
            constants_.useIso8601Label(),
            prefs));
      menu_.addItem(new UserPrefMenuItem<>(
            prefs.dateTimeUseUtc(),
            true,
            constants_.useUtcTimeZoneLabel(),
            prefs));

      menu_.addCloseHandler(event ->
      {
         Element button = getMenuButton();
         if (button == null)
            return;

         button.setAttribute("aria-expanded", "false");
         if (ToolbarPopupMenu.focusLostOnClose(event))
            button.focus();
      });
   }

   static boolean isMenuButton(Element element)
   {
      return element != null && MENU_BUTTON_ID.equals(element.getId());
   }

   // Fills in the menu button the header builder has started.
   void buildMenuButton(ButtonBuilder button)
   {
      String label = constants_.fileDisplaySettingsLabel();
      button
         .id(MENU_BUTTON_ID)
         .className(STYLE.headerMenuButton())
         .title(label)
         .attribute("aria-label", label)
         .attribute("aria-haspopup", "menu")
         .attribute("aria-expanded", menu_.isShowing() ? "true" : "false")
         .html(ICON.getSafeHtml());

      // The table replaces the header row once it is built, which drops focus
      // from the button being replaced. Give it to the new one.
      if (isMenuButton(DomUtils.getActiveElement()))
      {
         Scheduler.get().scheduleDeferred(() ->
         {
            Element replacement = getMenuButton();
            if (replacement != null)
               replacement.focus();
         });
      }
   }

   @Override
   public void onBrowserEvent(Context context, Element elem, NativeEvent event)
   {
      if (!isMenuButton(elem))
      {
         super.onBrowserEvent(context, elem, event);
         return;
      }

      if (BrowserEvents.MOUSEDOWN.equals(event.getType()))
      {
         if (event.getButton() != NativeEvent.BUTTON_LEFT)
            return;
      }
      else
      {
         int keyCode = event.getKeyCode();
         if (keyCode != KeyCodes.KEY_ENTER && keyCode != KeyCodes.KEY_SPACE)
            return;
      }

      // The menu takes focus, not the button; and no click follows the key.
      event.preventDefault();
      showMenu(elem);
   }

   @Override
   public boolean onPreviewColumnSortEvent(Context context, Element elem, NativeEvent event)
   {
      return !isMenuButton(elem);
   }

   // While the menu shows, the pane's glass (see AutoGlassPanel) takes the
   // mouse, so the button is never asked to close it.
   private void showMenu(Element button)
   {
      menu_.setPopupPositionAndShow((offsetWidth, offsetHeight) ->
         menu_.setPopupPosition(
               button.getAbsoluteRight() - offsetWidth,
               button.getAbsoluteBottom()));
      button.setAttribute("aria-expanded", "true");
      menu_.focus();
   }

   private static Element getMenuButton()
   {
      return Document.get().getElementById(MENU_BUTTON_ID);
   }

   private final ToolbarPopupMenu menu_;

   private static final String MENU_BUTTON_ID = ElementIds.getMbFilesSettings();
   private static final ImageResource2x ICON =
         new ImageResource2x(StandardIcons.INSTANCE.options2x());
   private static final FilesListDataGridResources.FilesListDataGridStyle STYLE =
         FilesListDataGridResources.INSTANCE.dataGridStyle();
   private static final FilesConstants constants_ = GWT.create(FilesConstants.class);
}
