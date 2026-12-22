/*
 * SatelliteManagerTests.java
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
package org.rstudio.studio.client.common.satellite;

import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.dom.WindowEx;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.workbench.events.UpdateWindowTitleEvent;

import com.google.gwt.junit.client.GWTTestCase;

public class SatelliteManagerTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testCrossWindowEventReachesOpenSatellites()
   {
      SatelliteManager manager = createManager();
      WindowEx first = openWindow();
      WindowEx second = openWindow();
      manager.addSatellite("first", first);
      manager.addSatellite("second", second);

      manager.dispatchCrossWindowEvent(new UpdateWindowTitleEvent("title"));

      assertEquals(1, eventCount(first));
      assertEquals(1, eventCount(second));
   }

   public void testCrossWindowEventSkipsClosedSatellite()
   {
      SatelliteManager manager = createManager();
      WindowEx closed = closedWindow();
      WindowEx open = openWindow();
      manager.addSatellite("closed", closed);
      manager.addSatellite("open", open);

      manager.dispatchCrossWindowEvent(new UpdateWindowTitleEvent("title"));

      assertEquals(0, eventCount(closed));
      assertEquals(1, eventCount(open));
   }

   public void testCrossWindowEventSkipsReloadingSatellite()
   {
      SatelliteManager manager = createManager();
      WindowEx open = openWindow();
      manager.addSatellite("reloading", reloadingWindow());
      manager.addSatellite("open", open);

      manager.dispatchCrossWindowEvent(new UpdateWindowTitleEvent("title"));

      assertEquals(1, eventCount(open));
   }

   public void testCommandReachesOnlyItsTarget()
   {
      SatelliteManager manager = createManager();
      WindowEx target = openWindow();
      WindowEx other = openWindow();
      manager.addSatellite("target", target);
      manager.addSatellite("other", other);

      manager.dispatchCommand(command("reload"), "target");

      assertEquals("reload", lastCommand(target));
      assertNull(lastCommand(other));
   }

   public void testCommandSkipsReloadingTarget()
   {
      SatelliteManager manager = createManager();
      manager.addSatellite("target", reloadingWindow());

      // throws if it calls the callback the page doesn't have yet
      manager.dispatchCommand(command("reload"), "target");
   }

   // the manager holds on to a closed satellite until the next client event, so
   // a window can be closed and opened again under the same name
   public void testCommandReachesReopenedTarget()
   {
      SatelliteManager manager = createManager();
      WindowEx closed = closedWindow();
      WindowEx reopened = openWindow();
      manager.addSatellite("target", closed);
      manager.addSatellite("target", reopened);

      manager.dispatchCommand(command("reload"), "target");

      assertNull(lastCommand(closed));
      assertEquals("reload", lastCommand(reopened));
   }

   private static SatelliteManager createManager()
   {
      return new SatelliteManager(null, new EventBus(null, null), null, null, null);
   }

   private static AppCommand command(String id)
   {
      AppCommand command = new AppCommand();
      command.setId(id);
      return command;
   }

   private static native WindowEx openWindow() /*-{
      var wnd = { closed: false, events: 0, command: null };
      wnd.fireRStudioEventExternal = function(data, name) { wnd.events++; };
      wnd.dispatchRStudioCommandExternal = function(id) { wnd.command = id; };
      return wnd;
   }-*/;

   // Chromium keeps what the page set on a window that closes
   private static WindowEx closedWindow()
   {
      WindowEx wnd = openWindow();
      markClosed(wnd);
      return wnd;
   }

   private static native void markClosed(WindowEx wnd) /*-{
      wnd.closed = true;
   }-*/;

   // a reload replaces everything the page set on the window
   private static native WindowEx reloadingWindow() /*-{
      return { closed: false };
   }-*/;

   private static native int eventCount(WindowEx wnd) /*-{
      return wnd.events;
   }-*/;

   private static native String lastCommand(WindowEx wnd) /*-{
      return wnd.command;
   }-*/;
}
