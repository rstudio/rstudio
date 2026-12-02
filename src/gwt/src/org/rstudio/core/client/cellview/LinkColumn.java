/*
 * LinkColumn.java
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

import java.util.List;

import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.widget.OperationWithInput;

import static com.google.gwt.dom.client.BrowserEvents.CLICK;
import static com.google.gwt.dom.client.BrowserEvents.KEYDOWN;

import com.google.gwt.cell.client.AbstractCell;
import com.google.gwt.cell.client.ValueUpdater;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.resources.client.ClientBundle;
import com.google.gwt.resources.client.CssResource;
import com.google.gwt.safehtml.client.SafeHtmlTemplates;
import com.google.gwt.safehtml.shared.SafeHtml;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.safehtml.shared.SafeUri;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.view.client.ListDataProvider;


// package name column which includes a hyperlink to package docs
public abstract class LinkColumn<T> extends Column<T, String>
{
   public LinkColumn(ListDataProvider<T> dataProvider,
                     OperationWithInput<T> onClicked)
   {
      this(dataProvider, onClicked, false);
   }

   public LinkColumn(final ListDataProvider<T> dataProvider,
                     final OperationWithInput<T> onClicked,
                     final boolean alwaysUnderline)
   {
      super(new AbstractCell<String>(CLICK, KEYDOWN)
      {
         // render anchor using custom styles. detect selection and
         // add selected style to invert text color
         @Override
         public void render(Context context,
                            String value,
                            SafeHtmlBuilder sb)
         {
            if (value != null)
            {
               String classNames = alwaysUnderline
                  ? RESOURCES.styles().link() + " " + RESOURCES.styles().linkUnderlined()
                  : RESOURCES.styles().link();

               sb.append(NAME_TEMPLATE.render(classNames, value));
            }
          }

         // click event which occurs on the actual package link div
         // results in showing help for that package
         @Override
         public void onBrowserEvent(Context context, Element parent,
                                    String value, NativeEvent event,
                                    ValueUpdater<String> valueUpdater)
         {
            super.onBrowserEvent(context, parent, value, event, valueUpdater);
            if ("click".equals(event.getType()))
            {
               // verify that the click was on the package link
               JavaScriptObject target = event.getEventTarget().cast();
               if (!Element.is(target))
                  return;
               
               Element targetEl = Element.as(target);
               if (!targetEl.hasClassName(RESOURCES.styles().link()))
                  return;

               open(context);
            }
         }

         // Enter on the focused cell does what a click on its link does. Only
         // a plain first press: a held Enter's repeats would go on to open
         // whatever has focus next, and a modifier makes it a shortcut.
         @Override
         protected void onEnterKeyDown(Context context, Element parent,
                                       String value, NativeEvent event,
                                       ValueUpdater<String> valueUpdater)
         {
            if (KeyboardShortcut.isRepeating(event) ||
                KeyboardShortcut.getModifierValue(event) != KeyboardShortcut.NONE)
               return;

            open(context);
         }

         private void open(Context context)
         {
            int idx = context.getIndex();
            List<T> data = dataProvider.getList();
            if (idx >= 0 && idx < data.size())
               onClicked.execute(data.get(idx));
         }
      });
   }

   interface NameTemplate extends SafeHtmlTemplates
   {
      @Template("<div class=\"{0}\" title=\"{1}\">{1}</div>")
      SafeHtml render(String className, String value);
   }

   interface IconTemplate extends SafeHtmlTemplates
   {
      @Template("<img class=\"{0}\" src=\"{1}\"></img>")
      SafeHtml render(String className, SafeUri imgUri);
   }

   interface Styles extends CssResource
   {
      String link();
      String linkUnderlined();
   }

   interface Resources extends ClientBundle
   {
      @Source("LinkColumn.css")
      Styles styles();
   }

   public static void ensureStylesInjected()
   {
      RESOURCES.styles().ensureInjected();
   }

   static Resources RESOURCES = GWT.create(Resources.class);
   static NameTemplate NAME_TEMPLATE = GWT.create(NameTemplate.class);
   static IconTemplate ICON_TEMPLATE = GWT.create(IconTemplate.class);

}
