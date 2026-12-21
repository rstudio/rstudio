/*
 * LoadingBackground.java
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
import org.rstudio.core.client.StringUtil;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.application.DesktopInfo;
import org.rstudio.studio.client.plumber.PlumberAPISatellite;
import org.rstudio.studio.client.shiny.ShinyApplicationSatellite;

import com.google.gwt.core.client.JsArrayInteger;

/**
 * The background a window paints while it loads, before it knows the theme: that
 * of the theme it applied last.
 *
 * The desktop keeps it in its own options (theme-background.ts), since each launch
 * serves the IDE from a new port, and so a new origin with empty localStorage.
 * Elsewhere it is kept in localStorage, where index.htm also reads it to paint the
 * page before GWT starts.
 */
public class LoadingBackground
{
   /**
    * The background for the window showing `view`: the satellite view, or null for
    * the main window.
    */
   public static RGBColor get(String view)
   {
      if (!isThemedView(view))
         return RGBColor.fromHex(DEFAULT_COLOR);

      String color = Desktop.hasDesktopFrame()
         ? DesktopInfo.getBackgroundColor()
         : getStoredColor(STORAGE_KEY);

      return RGBColor.fromHex(isHexColor(color) ? color : DEFAULT_COLOR);
   }

   public static void set(RGBColor color)
   {
      if (Desktop.hasDesktopFrame())
      {
         JsArrayInteger rgb = JsArrayInteger.createArray(3).cast();
         rgb.set(0, color.red());
         rgb.set(1, color.green());
         rgb.set(2, color.blue());
         Desktop.getFrame().setBackgroundColor(rgb);
      }
      else
      {
         setStoredColor(STORAGE_KEY, color.asHex());
      }
   }

   // Shiny and Plumber windows don't take the theme (their SatelliteWindow keeps the
   // default supportsThemes()), so they load on the color their toolbar then shows.
   // index.htm makes the same test.
   private static boolean isThemedView(String view)
   {
      if (StringUtil.isNullOrEmpty(view))
         return true;

      return !view.startsWith(ShinyApplicationSatellite.NAME_PREFIX) &&
             !PlumberAPISatellite.NAME.equals(view);
   }

   private static boolean isHexColor(String color)
   {
      return color != null && color.matches("^#[0-9a-fA-F]{6}$");
   }

   private static native String getStoredColor(String key)
   /*-{
      try
      {
         return $wnd.localStorage.getItem(key);
      }
      catch (e)
      {
         // localStorage may be unavailable (private mode / blocked)
         return null;
      }
   }-*/;

   private static native void setStoredColor(String key, String color)
   /*-{
      try
      {
         $wnd.localStorage.setItem(key, color);
      }
      catch (e)
      {
         // localStorage may be unavailable (private mode / blocked); the next load
         // paints the default color
      }
   }-*/;

   // Matches the body background in themeStyles.css, and kDefaultBackgroundColor in
   // theme-background.ts.
   private static final String DEFAULT_COLOR = "#e1e2e5";

   // index.htm reads this key too.
   private static final String STORAGE_KEY = "rstudio-loading-background";
}
