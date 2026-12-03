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
import org.rstudio.core.client.widget.ModalReturnFocus;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.core.client.widget.UserPrefMenuItem;
import org.rstudio.studio.client.ResizableHeader;
import org.rstudio.studio.client.common.icons.StandardIcons;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.files.FilesConstants;

import com.google.gwt.cell.client.Cell.Context;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.builder.shared.ButtonBuilder;
import com.google.gwt.dom.client.BrowserEvents;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.user.cellview.client.AbstractCellTable;
import com.google.gwt.user.client.Window;

// The header of the Files pane's Modified column. Besides sorting and resizing
// the column, it owns the menu button for the date/time display format.
// FilesListHeaderBuilder renders that button after the header's sort button
// rather than inside it, where assistive technology would not expose it.
class ModifiedColumnHeader extends ResizableHeader
{
   ModifiedColumnHeader(AbstractCellTable<?> table, String text, UserPrefs prefs)
   {
      super(table, text, BrowserEvents.MOUSEDOWN, BrowserEvents.KEYDOWN);
      table_ = table;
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
         // Stays set until a mousedown on the button has seen it: that
         // mousedown closes the menu first, and must not then reopen it.
         Scheduler.get().scheduleDeferred(() -> menuShowing_ = false);

         Element button = findMenuButton();
         if (button != null)
            button.setAttribute("aria-expanded", "false");

         // the list's cells, if the header got too narrow for the button
         // while the menu was open
         if (ToolbarPopupMenu.focusLostOnClose(event) && !focusMenuButton())
            table_.setFocus(true);
      });

      // A dialog gives focus back to the element that had it when the dialog
      // opened. By then that button may have been hidden, or replaced.
      ModalReturnFocus.registerReturnFocusHandler(element ->
      {
         if (!isMenuButton(element))
            return false;

         if (!focusMenuButton())
            table_.setFocus(true);
         return true;
      });
   }

   static boolean isMenuButton(Element element)
   {
      return element != null && MENU_BUTTON_ID.equals(element.getId());
   }

   // False when there is no button to focus: the header is too narrow to show it.
   static boolean focusMenuButton()
   {
      Element button = getMenuButton();
      if (button == null || button.getPropertyBoolean("hidden"))
         return false;

      button.focus();
      return true;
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
      // from the button being replaced. Give it to the new one, unless focus
      // has gone elsewhere by then; or to the list's cells, if the header
      // has already got too narrow for the new one.
      if (isMenuButton(DomUtils.getActiveElement()))
      {
         Scheduler.get().scheduleDeferred(() ->
         {
            Element active = DomUtils.getActiveElement();
            if (active != null && active != Document.get().getBody())
               return;

            if (!focusMenuButton())
               table_.setFocus(true);
         });
      }

      // once the new header row is in the document
      Scheduler.get().scheduleFinally(this::observeHeaderCell);
   }

   private void observeHeaderCell()
   {
      if (headerCellObserver_ != null)
         disconnect(headerCellObserver_);

      Element button = findMenuButton();
      headerCellObserver_ = button == null ? null : observe(button.getParentElement());
   }

   private native JavaScriptObject observe(Element headerCell) /*-{
      var self = this;
      var observer = new ResizeObserver($entry(function() {
         self.@org.rstudio.studio.client.workbench.views.files.ui.ModifiedColumnHeader::onHeaderCellResized()();
      }));
      observer.observe(headerCell);
      return observer;
   }-*/;

   private static native void disconnect(JavaScriptObject observer) /*-{
      observer.disconnect();
   }-*/;

   // The header cell clips a button it has no room for, which would leave a
   // tab stop that can't be seen, or a button covering the sort button. Hide
   // the button then, and give its room back to the sort button.
   private void onHeaderCellResized()
   {
      // Only in the document: a listing in progress takes the list out of
      // it, where the header cell has no width to judge by.
      Element button = getMenuButton();
      if (button == null)
         return;

      Element headerCell = button.getParentElement();
      boolean fits = headerCell.getOffsetWidth() >= MIN_HEADER_WIDTH_PIXELS;
      boolean hadFocus = isMenuButton(DomUtils.getActiveElement());
      button.setPropertyBoolean("hidden", !fits);
      if (fits)
         headerCell.addClassName(STYLE.menuButtonHeader());
      else
         headerCell.removeClassName(STYLE.menuButtonHeader());

      // a hidden button drops its focus; keep it in the list
      if (!fits && hadFocus)
         table_.setFocus(true);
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
      toggleMenu(elem);
   }

   @Override
   public boolean onPreviewColumnSortEvent(Context context, Element elem, NativeEvent event)
   {
      return !isMenuButton(elem);
   }

   private void toggleMenu(Element button)
   {
      // The pane's glass (see AutoGlassPanel) usually takes a mousedown made
      // while the menu shows, but not once the Files tab has been moved.
      if (menuShowing_)
      {
         menu_.hide();
         button.focus();
         return;
      }

      menuShowing_ = true;

      // A popup is measured where it last showed, and ThemedPopupPanel clips
      // it to the window from there. The window may be shorter by now, so
      // have it measured at the window's top, where it is clipped least.
      menu_.setPopupPosition(0, 0);
      menu_.setPopupPositionAndShow((offsetWidth, offsetHeight) ->
      {
         // Below the button; or above it when the menu only fits there, as
         // it may in a short pane at the bottom of the window. Above, it
         // ends no lower than the margin it would otherwise be clipped to.
         int top = button.getAbsoluteBottom();
         int lowestBottom = Window.getScrollTop() + Window.getClientHeight() - POPUP_BOTTOM_MARGIN_PIXELS;
         int above = Math.min(button.getAbsoluteTop(), lowestBottom) - offsetHeight;
         if (top + offsetHeight > lowestBottom && above >= Window.getScrollTop())
            top = above;

         menu_.setPopupPosition(button.getAbsoluteRight() - offsetWidth, top);
      });
      button.setAttribute("aria-expanded", "true");
      menu_.focus();
   }

   // The button as focus can find it: in the document.
   private static Element getMenuButton()
   {
      return Document.get().getElementById(MENU_BUTTON_ID);
   }

   // The button in this header's table, which a listing in progress keeps
   // out of the document.
   private Element findMenuButton()
   {
      return DomUtils.querySelector(table_.getElement(), "#" + MENU_BUTTON_ID);
   }

   private final AbstractCellTable<?> table_;
   private final ToolbarPopupMenu menu_;
   private boolean menuShowing_ = false;
   private JavaScriptObject headerCellObserver_;

   // ThemedPopupPanel.sizeToWindow clips a popup to end this far above the
   // window's bottom edge
   private static final int POPUP_BOTTOM_MARGIN_PIXELS = 30;

   // room for the button and for a sort button that still shows some of its text
   private static final int MIN_HEADER_WIDTH_PIXELS = 72;

   private static final String MENU_BUTTON_ID = ElementIds.getMbFilesSettings();
   private static final ImageResource2x ICON =
         new ImageResource2x(StandardIcons.INSTANCE.options2x());
   private static final FilesListDataGridResources.FilesListDataGridStyle STYLE =
         FilesListDataGridResources.INSTANCE.dataGridStyle();
   private static final FilesConstants constants_ = GWT.create(FilesConstants.class);
}
