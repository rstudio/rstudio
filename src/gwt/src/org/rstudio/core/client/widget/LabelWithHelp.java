/*
 * LabelWithHelp.java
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

import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.HasVerticalAlignment;
import com.google.gwt.user.client.ui.HorizontalPanel;
import com.google.gwt.user.client.ui.Widget;

public class LabelWithHelp extends Composite
{
   /**
    * @param text label text
    * @param helpTopic help topic identifier
    * @param title help button a11y title
    * @param labeledWidget what label is for
    */
   public LabelWithHelp(String text, String helpTopic, String title, Widget labeledWidget)
   {
      this(text, helpTopic, true, title, labeledWidget);
   }

   /**
    * @param text label text
    * @param helpTopic help topic identifier
    * @param includeVersionInfo
    * @param title help button a11y title
    * @param labeledWidget what label is for
    */
   public LabelWithHelp(String text, 
                        String helpTopic, 
                        boolean includeVersionInfo,
                        String title,
                        Widget labeledWidget)
   {
      HorizontalPanel labelPanel = new HorizontalPanel();
      labelPanel.setVerticalAlignment(HasVerticalAlignment.ALIGN_MIDDLE);
      FormLabel label = new FormLabel(text, labeledWidget);
      labelPanel.add(label);
      HelpButton helpButton =  new HelpButton(helpTopic, includeVersionInfo, title);
      labelPanel.add(helpButton);
      initWidget(labelPanel);
   }  
}
