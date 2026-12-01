/*
 * RSConnectServiceIcons.java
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
package org.rstudio.studio.client.rsconnect.ui;

import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;

import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.resources.client.ImageResource;

/**
 * Icons for the publishing services. The brand colors have too little contrast
 * on dark dialog backgrounds, and there are no dark variants of the logos, so
 * dark dialogs get the logos on a white tile instead.
 */
public class RSConnectServiceIcons
{
   public static ImageResource connectSmall()
   {
      return pick(RES.localAccountIconSmall2x(), RES.localAccountIconSmallDark2x());
   }

   public static ImageResource connect()
   {
      return pick(RES.localAccountIcon2x(), RES.localAccountIconDark2x());
   }

   public static ImageResource connectLarge()
   {
      return pick(RES.localAccountIconLarge2x(), RES.localAccountIconLargeDark2x());
   }

   public static ImageResource connectCloudSmall()
   {
      return pick(RES.connectCloudAccountIconSmall2x(),
                  RES.connectCloudAccountIconSmallDark2x());
   }

   public static ImageResource connectCloud()
   {
      return pick(RES.connectCloudAccountIcon2x(), RES.connectCloudAccountIconDark2x());
   }

   public static ImageResource connectCloudLarge()
   {
      return pick(RES.connectCloudAccountIconLarge2x(),
                  RES.connectCloudAccountIconLargeDark2x());
   }

   public static ImageResource shinyAppsSmall()
   {
      return pick(RES.cloudAccountIconSmall2x(), RES.cloudAccountIconSmallDark2x());
   }

   public static ImageResource shinyApps()
   {
      return pick(RES.cloudAccountIcon2x(), RES.cloudAccountIconDark2x());
   }

   public static ImageResource shinyAppsLarge()
   {
      return pick(RES.cloudAccountIconLarge2x(), RES.cloudAccountIconLargeDark2x());
   }

   private static ImageResource pick(ImageResource light, ImageResource dark)
   {
      return new ImageResource2x(useDarkDialogTheme() ? dark : light);
   }

   private static boolean useDarkDialogTheme()
   {
      UserPrefs prefs = RStudioGinjector.INSTANCE.getUserPrefs();
      Element container = Document.get().getElementById("rstudio_container");
      return prefs != null &&
             prefs.useDarkThemeModalDialogs().getValue() &&
             container != null &&
             container.hasClassName("rstudio-themes-dark");
   }

   private static final RSConnectResources RES = RSConnectResources.INSTANCE;
}
