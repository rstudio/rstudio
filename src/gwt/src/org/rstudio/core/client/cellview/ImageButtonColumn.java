/*
 * ImageButtonColumn.java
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
package org.rstudio.core.client.cellview;

import static com.google.gwt.dom.client.BrowserEvents.CLICK;
import static com.google.gwt.dom.client.BrowserEvents.KEYDOWN;
import static com.google.gwt.dom.client.BrowserEvents.KEYUP;

import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.widget.OperationWithInput;

import com.google.gwt.cell.client.AbstractCell;
import com.google.gwt.cell.client.ValueUpdater;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.EventTarget;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.safehtml.client.SafeHtmlTemplates;
import com.google.gwt.safehtml.shared.SafeHtml;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.safehtml.shared.SafeUri;
import com.google.gwt.user.cellview.client.Column;

public class ImageButtonColumn<T> extends Column<T, T>
{
   public interface TitleProvider<U>
   {
      String get(U object);
   }

   public interface RenderTemplates extends SafeHtmlTemplates
   {
      // The grid decides which one control is its tab stop, so the button
      // starts out of the Tab order. The button carries the name and the image
      // is hidden: Electron's Chromium exposes a named image in a button as a
      // group, which VoiceOver announces after the button's name.
      @Template("<button type=\"button\" tabindex=\"-1\" title=\"{3}\" aria-label=\"{4}\" " +
                "style=\"cursor: pointer; border: none; background: none; padding: 0; margin: 0;\">" +
                "<img src=\"{0}\" width=\"{1}\" height=\"{2}\" alt=\"\" aria-hidden=\"true\">" +
                "</button>")
      SafeHtml render(SafeUri image, int width, int height, String title, String label);
   }

   private static class ImageButtonCell<U> extends AbstractCell<U>
   {
      public ImageButtonCell(final ImageResource2x image,
                             final TitleProvider<U> labelProvider,
                             final TitleProvider<U> tooltipProvider)
      {
         super(CLICK, KEYDOWN, KEYUP);

         image_ = image;
         labelProvider_ = labelProvider;
         tooltipProvider_ = tooltipProvider;
      }

      @Override
      public void render(Context context,
                         U value,
                         SafeHtmlBuilder sb)
      {
         if (value != null)
         {
            String label = labelProvider_.get(value);
            String tooltip = tooltipProvider_ == labelProvider_ ? label : tooltipProvider_.get(value);
            sb.append(TEMPLATES.render(image_.getSafeUri(), image_.getWidth(),
                  image_.getHeight(), tooltip, label));
         }
      }

      @Override
      public void onBrowserEvent(Context context,
                                 Element parent,
                                 U value,
                                 NativeEvent event,
                                 ValueUpdater<U> valueUpdater)
      {
         // A null value means the button is hidden and the cell is empty.
         if (value == null)
            return;

         boolean isKey = KEYDOWN.equals(event.getType()) || KEYUP.equals(event.getType());
         if (isKey && isOnButton(parent, event))
         {
            // The focused button acts when Enter is released on it.
            if (enterOnRelease_.isActivation(event, parent.getFirstChildElement()))
               onEnterKeyDown(context, parent, value, event, valueUpdater);
            return;
         }

         // A grid that focuses the cell, not its button, acts on the key
         // press, though not on the repeats of a held key.
         if (isKey && KeyboardShortcut.isRepeating(event))
            return;

         super.onBrowserEvent(context, parent, value, event, valueUpdater);

         if (CLICK.equals(event.getType()))
         {
            if (isOnButton(parent, event)) {
               // Ignore clicks that occur outside of the main element.
               onEnterKeyDown(context, parent, value, event, valueUpdater);
            }
         }
      }

      private boolean isOnButton(Element parent, NativeEvent event)
      {
         EventTarget eventTarget = event.getEventTarget();
         return Element.is(eventTarget) &&
               parent.getFirstChildElement().isOrHasChild(Element.as(eventTarget));
      }

      @Override
      protected void onEnterKeyDown(Context context,
                                    Element Parent,
                                    U value,
                                    NativeEvent event,
                                    ValueUpdater<U> valueUpdater)
      {
         if (valueUpdater != null)
            valueUpdater.update(value);
      }

      private final EnterOnRelease enterOnRelease_ = new EnterOnRelease();
      private final ImageResource2x image_;
      private final TitleProvider<U> labelProvider_;
      private final TitleProvider<U> tooltipProvider_;
   }

   // The label is what screen readers announce, so it should name the
   // action; the tooltip can carry extra detail, such as the target URL.
   public ImageButtonColumn(final ImageResource2x image,
                            final OperationWithInput<T> onClick,
                            final TitleProvider<T> labelProvider,
                            final TitleProvider<T> tooltipProvider)
   {
      super(new ImageButtonCell<>(image, labelProvider, tooltipProvider));

      setFieldUpdater((index, object, value) -> {
         if (value != null)
            onClick.execute(object);
      });
   }

   // The title is both the label and the tooltip, so it must name the
   // action; use the four-argument constructor to show extra detail on hover.
   public ImageButtonColumn(final ImageResource2x image,
                            final OperationWithInput<T> onClick,
                            final TitleProvider<T> titleProvider)
   {
      this(image, onClick, titleProvider, titleProvider);
   }

   public ImageButtonColumn(final ImageResource2x image,
                            final OperationWithInput<T> onClick,
                            final String title)
   {
      this(image, onClick, object -> title);
   }

   @Override
   public T getValue(T object)
   {
      if (showButton(object))
         return object;
      else
         return null;
   }

   protected boolean showButton(T object)
   {
      return true;
   }

   private static final RenderTemplates TEMPLATES = GWT.create(RenderTemplates.class);
}
