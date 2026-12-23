/*
 * HorizontalCenterPanel.java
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

package org.rstudio.core.client.widget;

import com.google.gwt.user.client.ui.DockPanel;
import com.google.gwt.user.client.ui.VerticalPanel;
import com.google.gwt.user.client.ui.Widget;

public class HorizontalCenterPanel extends DockPanel
{
   public HorizontalCenterPanel(Widget widget, int verticalOffset)
   {
      widget_ = widget;
      verticalPadWidget_ = new VerticalPanel();
      add(verticalPadWidget_, DockPanel.NORTH);
      setCellHeight(verticalPadWidget_, verticalOffset + "px");
      add(widget_, DockPanel.CENTER);
      setCellHorizontalAlignment(widget, DockPanel.ALIGN_CENTER);   
   }
   
   /**
    * Center the widget vertically too, instead of placing it at the vertical
    * offset. The panel needs a height of its own for this to have an effect.
    */
   public void centerVertically()
   {
      remove(verticalPadWidget_);
      setCellVerticalAlignment(widget_, DockPanel.ALIGN_MIDDLE);
   }
   
   protected Widget getWidget()
   {
      return widget_;
   }
   
   private final Widget widget_;
   private final VerticalPanel verticalPadWidget_;
}
