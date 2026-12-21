/*
 * ImageButtonColumnTests.java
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
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;

import com.google.gwt.cell.client.Cell;
import com.google.gwt.dom.client.DivElement;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;

public class ImageButtonColumnTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   private static String render(ImageButtonColumn<String> column, String value)
   {
      SafeHtmlBuilder sb = new SafeHtmlBuilder();
      column.getCell().render(new Cell.Context(0, 0, value), value, sb);
      return sb.toSafeHtml().asString();
   }

   // One ImageResource2x serves every row of a column, so each render must
   // carry its own row's label rather than the first row's.
   public void testEachRowGetsItsOwnLabel()
   {
      ImageButtonColumn<String> column = new ImageButtonColumn<>(
            new ImageResource2x(ThemeResources.INSTANCE.helpSmall2x()),
            value -> {},
            value -> "Help for " + value);

      String first = render(column, "dplyr");
      String second = render(column, "ggplot2");

      assertTrue(first, first.contains("aria-label=\"Help for dplyr\""));
      assertTrue(first, first.contains("title=\"Help for dplyr\""));
      assertTrue(second, second.contains("aria-label=\"Help for ggplot2\""));
      assertFalse(second, second.contains("dplyr"));
   }

   public void testTooltipCanDifferFromLabel()
   {
      ImageButtonColumn<String> column = new ImageButtonColumn<>(
            new ImageResource2x(ThemeResources.INSTANCE.helpSmall2x()),
            value -> {},
            value -> "Open " + value + " website",
            value -> "https://" + value + ".org");

      String html = render(column, "dplyr");

      assertTrue(html, html.contains("aria-label=\"Open dplyr website\""));
      assertTrue(html, html.contains("title=\"https://dplyr.org\""));
      assertFalse(html, html.contains("aria-label=\"https://"));
   }

   // Dispatching sets the event's target, which the cell reads.
   private static NativeEvent clickOn(Element target)
   {
      NativeEvent click = Document.get().createClickEvent(
            0, 0, 0, 0, 0, false, false, false, false);
      target.dispatchEvent(click);
      return click;
   }

   private static ImageButtonColumn<String> helpColumn()
   {
      return new ImageButtonColumn<>(
            new ImageResource2x(ThemeResources.INSTANCE.helpSmall2x()),
            value -> {},
            value -> "Help for " + value);
   }

   // A row whose button is hidden renders an empty cell; clicking it must
   // not throw or act on the row.
   public void testClickOnEmptyCellIsIgnored()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      String[] updated = { null };

      column.getCell().onBrowserEvent(new Cell.Context(0, 0, null), parent, null,
            clickOn(parent), value -> updated[0] = "updated");

      assertNull(updated[0]);
   }

   public void testClickOnButtonUpdatesValue()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));

      // Click the image inside the rendered button, as a user would.
      String[] updated = { null };

      column.getCell().onBrowserEvent(new Cell.Context(0, 0, "dplyr"), parent, "dplyr",
            clickOn(parent.getFirstChildElement().getFirstChildElement()),
            value -> updated[0] = value);

      assertEquals("dplyr", updated[0]);
   }

   // Dispatching sets the event's target, which the cell reads.
   private static NativeEvent enterOn(Element target)
   {
      NativeEvent keyDown = Document.get().createKeyDownEvent(
            false, false, false, false, KeyCodes.KEY_ENTER);
      target.dispatchEvent(keyDown);
      return keyDown;
   }

   // The grid makes one control its tab stop; the rest stay out of the Tab
   // order, which a button with no tabindex would not.
   public void testRendersButtonOutOfTabOrder()
   {
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(helpColumn(), "dplyr"));

      Element button = parent.getFirstChildElement();
      assertEquals("button", button.getTagName().toLowerCase());
      assertEquals("button", button.getAttribute("type"));
      assertEquals("-1", button.getAttribute("tabindex"));
   }

   private static NativeEvent enterUpOn(Element target)
   {
      NativeEvent keyUp = Document.get().createKeyUpEvent(
            false, false, false, false, KeyCodes.KEY_ENTER);
      target.dispatchEvent(keyUp);
      return keyUp;
   }

   // The focused button acts when Enter is released, once however long the
   // key was held: acting on each keydown would let a held key's repeats go
   // on to press the default button of a dialog the first one opened.
   public void testEnterOnFocusedButtonActsOnRelease()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));
      Document.get().getBody().appendChild(parent);
      Element button = parent.getFirstChildElement();
      Cell.Context context = new Cell.Context(0, 0, "dplyr");
      int[] updates = { 0 };

      column.getCell().onBrowserEvent(context, parent, "dplyr",
            enterOn(button), value -> updates[0]++);
      column.getCell().onBrowserEvent(context, parent, "dplyr",
            enterOn(button), value -> updates[0]++);
      assertEquals(0, updates[0]);

      column.getCell().onBrowserEvent(context, parent, "dplyr",
            enterUpOn(button), value -> updates[0]++);
      assertEquals(1, updates[0]);

      parent.removeFromParent();
   }

   // Enter that closes a dialog returns focus to the button before the key
   // is released, and that release must not press the button again.
   public void testEnterReleasedOnButtonWithoutPressIsIgnored()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));
      Document.get().getBody().appendChild(parent);
      String[] updated = { null };

      column.getCell().onBrowserEvent(new Cell.Context(0, 0, "dplyr"), parent, "dplyr",
            enterUpOn(parent.getFirstChildElement()), value -> updated[0] = value);

      parent.removeFromParent();
      assertNull(updated[0]);
   }

   // A grid that focuses the cell and not its button gets no click from Enter.
   public void testEnterOnFocusedCellUpdatesValue()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));
      Document.get().getBody().appendChild(parent);
      String[] updated = { null };

      column.getCell().onBrowserEvent(new Cell.Context(0, 0, "dplyr"), parent, "dplyr",
            enterOn(parent), value -> updated[0] = value);

      parent.removeFromParent();
      assertEquals("dplyr", updated[0]);
   }

   // A keydown the browser sends for a held Enter. Dispatching sets its target.
   private static native NativeEvent repeatedEnterOn(Element target) /*-{
      var event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true });
      Object.defineProperty(event, "keyCode", { get: function() { return 13; } });
      target.dispatchEvent(event);
      return event;
   }-*/;

   // Enter held on a dialog button returns focus here while still down. Its
   // repeats and its release arrive on this button, which was never pressed.
   public void testRepeatOfEnterPressedElsewhereDoesNotArmButton()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));
      Document.get().getBody().appendChild(parent);
      Element button = parent.getFirstChildElement();
      Cell.Context context = new Cell.Context(0, 0, "dplyr");
      int[] updates = { 0 };

      NativeEvent repeat = repeatedEnterOn(button);
      assertTrue(KeyboardShortcut.isRepeating(repeat));
      column.getCell().onBrowserEvent(context, parent, "dplyr", repeat, value -> updates[0]++);
      column.getCell().onBrowserEvent(context, parent, "dplyr",
            enterUpOn(button), value -> updates[0]++);

      parent.removeFromParent();
      assertEquals(0, updates[0]);
   }

   public void testHeldEnterOnFocusedCellUpdatesValueOnce()
   {
      ImageButtonColumn<String> column = helpColumn();
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(render(column, "dplyr"));
      Document.get().getBody().appendChild(parent);
      Cell.Context context = new Cell.Context(0, 0, "dplyr");
      int[] updates = { 0 };

      column.getCell().onBrowserEvent(context, parent, "dplyr",
            enterOn(parent), value -> updates[0]++);
      column.getCell().onBrowserEvent(context, parent, "dplyr",
            repeatedEnterOn(parent), value -> updates[0]++);
      column.getCell().onBrowserEvent(context, parent, "dplyr",
            repeatedEnterOn(parent), value -> updates[0]++);

      parent.removeFromParent();
      assertEquals(1, updates[0]);
   }
}
