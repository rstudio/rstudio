/*
 * ChatConsoleWaitEvent.java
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
package org.rstudio.studio.client.workbench.views.chat.events;

import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.event.shared.EventHandler;
import com.google.gwt.event.shared.GwtEvent;

/**
 * Whether Posit Assistant has code waiting for the R console while the
 * console runs the user's code, and whether that code is a Shiny app.
 */
public class ChatConsoleWaitEvent extends GwtEvent<ChatConsoleWaitEvent.Handler>
{
   public interface Handler extends EventHandler
   {
      void onChatConsoleWait(ChatConsoleWaitEvent event);
   }

   public static class Data extends JavaScriptObject
   {
      protected Data()
      {
      }

      public native final boolean getWaiting() /*-{
         return this.waiting;
      }-*/;

      public native final boolean getShinyApp() /*-{
         return this.shiny_app;
      }-*/;
   }

   public ChatConsoleWaitEvent(boolean waiting, boolean shinyApp)
   {
      waiting_ = waiting;
      shinyApp_ = shinyApp;
   }

   public boolean getWaiting()
   {
      return waiting_;
   }

   public boolean getShinyApp()
   {
      return shinyApp_;
   }

   @Override
   public Type<Handler> getAssociatedType()
   {
      return TYPE;
   }

   @Override
   protected void dispatch(Handler handler)
   {
      handler.onChatConsoleWait(this);
   }

   public static final Type<Handler> TYPE = new Type<>();

   private final boolean waiting_;
   private final boolean shinyApp_;
}
