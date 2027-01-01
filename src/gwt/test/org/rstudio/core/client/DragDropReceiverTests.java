/*
 * DragDropReceiverTests.java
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
package org.rstudio.core.client;

import java.util.ArrayList;

import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.user.client.ui.FlowPanel;

import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.common.filetypes.events.OpenSourceFileEvent;

public class DragDropReceiverTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testDropFolderAndScript()
   {
      DragDropReceiver receiver = new DragDropReceiver(new FlowPanel())
      {
         @Override
         public void onDrop(NativeEvent event)
         {
            handleDroppedFiles(event);
         }
      };

      ArrayList<String> files = new ArrayList<>();
      HandlerRegistration handler = RStudioGinjector.INSTANCE.getEventBus().addHandler(
            OpenSourceFileEvent.TYPE, event -> files.add(event.getFile().getPath()));
      try
      {
         assertEquals("/data", dropFolderAndScript(receiver));
         assertEquals(1, files.size());
         assertEquals("/analysis.R", files.get(0));
      }
      finally
      {
         handler.removeHandler();
      }
   }

   // Stand in for Chromium's drop event and the two Electron calls it makes.
   private static native String dropFolderAndScript(DragDropReceiver receiver)
   /*-{
      // Elemental2 checks the DOM types of the transfer and its entries.
      function file(path) {
         return Object.create($wnd.File.prototype, {path: {value: path}});
      }
      function item(directory) {
         var entry = Object.create($wnd.DataTransferItem.prototype);
         entry.webkitGetAsEntry = function() { return {isDirectory: directory}; };
         return entry;
      }
      var data = Object.create($wnd.DataTransfer.prototype, {
         types: {value: ["Files"]},
         files: {value: [file("/data"), file("/analysis.R")]},
         items: {value: [item(true), item(false)]}
      });
      var desktop = $wnd.desktop;
      var folders = [];
      try {
         $wnd.desktop = {
            getPathForFile: function(file) { return file.path; },
            openSessionInNewWindow: function(path) { folders.push(path); }
         };
         receiver.@org.rstudio.core.client.DragDropReceiver::onDrop(*)({
            type: "drop",
            stopPropagation: function() {},
            preventDefault: function() {},
            dataTransfer: data
         });
         return folders.join(",");
      } finally {
         $wnd.desktop = desktop;
      }
   }-*/;
}
