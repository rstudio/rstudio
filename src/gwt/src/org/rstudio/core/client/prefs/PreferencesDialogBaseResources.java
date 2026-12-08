/*
 * PreferencesDialogBaseResources.java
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
package org.rstudio.core.client.prefs;

import com.google.gwt.core.client.GWT;
import com.google.gwt.resources.client.ClientBundle;
import com.google.gwt.resources.client.CssResource;
import com.google.gwt.resources.client.ImageResource;

public interface PreferencesDialogBaseResources extends ClientBundle
{
   public interface Styles extends CssResource
   {
      String preferencesDialog();

      String sectionChooser();
      String sectionChooserInner();
      String section();
      String activeSection();
      String indent();
      String fieldRow();
      String tight();
      String nudgeRight();
      String nudgeRightPlus();
      String nudgeDown();
      String spaced();
      String lessSpaced();
      String mediumSpaced();
      String extraSpaced();
      String textBoxWithChooser();
      String infoLabel();
      String headerLabel();
      String spacedBefore();
      String extraSpacedBefore();
   }

   @Source("PreferencesDialogBase.css")
   Styles styles();
   
   @Source("iconCodeEditing_2x.png")
   ImageResource iconCodeEditing2x();

   @Source("iconCompilePdf_2x.png")
   ImageResource iconCompilePdf2x();

   @Source("iconR_2x.png")
   ImageResource iconR2x();

   @Source("iconSpelling_2x.png")
   ImageResource iconSpelling2x();

   @Source("iconSourceControl_2x.png")
   ImageResource iconSourceControl2x();

   @Source("iconPublishing_2x.png")
   ImageResource iconPublishing2x();

   @Source("iconAssistant_2x.png")
   ImageResource iconAssistant2x();

   @Source("iconAssistantDark_2x.png")
   ImageResource iconAssistantDark2x();

   static PreferencesDialogBaseResources INSTANCE = (PreferencesDialogBaseResources)GWT.create(PreferencesDialogBaseResources.class);
}
