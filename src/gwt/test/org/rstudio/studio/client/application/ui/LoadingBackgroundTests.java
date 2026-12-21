/*
 * LoadingBackgroundTests.java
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
package org.rstudio.studio.client.application.ui;

import org.rstudio.core.client.ColorUtil.RGBColor;
import org.rstudio.studio.client.plumber.PlumberAPISatellite;
import org.rstudio.studio.client.shiny.ShinyApplicationSatellite;
import org.rstudio.studio.client.workbench.views.source.SourceSatellite;

import com.google.gwt.junit.client.GWTTestCase;

public class LoadingBackgroundTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   @Override
   protected void gwtTearDown()
   {
      removeStoredColor();
   }

   public void testThemedWindowsPaintTheRememberedColor()
   {
      LoadingBackground.set(RGBColor.fromHex(DARK_THEME_COLOR));

      assertEquals(DARK_THEME_COLOR, LoadingBackground.get(null).asHex());
      assertEquals(DARK_THEME_COLOR, LoadingBackground.get(SourceSatellite.NAME_PREFIX + "1").asHex());
   }

   public void testShinyAndPlumberWindowsPaintTheDefault()
   {
      LoadingBackground.set(RGBColor.fromHex(DARK_THEME_COLOR));

      assertEquals(DEFAULT_COLOR, LoadingBackground.get(ShinyApplicationSatellite.NAME_PREFIX + "1").asHex());
      assertEquals(DEFAULT_COLOR, LoadingBackground.get(PlumberAPISatellite.NAME).asHex());
   }

   private static native void removeStoredColor()
   /*-{
      $wnd.localStorage.removeItem("rstudio-loading-background");
   }-*/;

   private static final String DARK_THEME_COLOR = "#324c63";
   private static final String DEFAULT_COLOR = "#e1e2e5";
}
