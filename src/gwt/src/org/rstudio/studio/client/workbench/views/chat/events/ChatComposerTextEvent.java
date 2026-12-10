/*
 * ChatComposerTextEvent.java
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
 * Text for Posit Assistant's chat input that the session could not hand to
 * Posit Assistant itself, because the running version does not accept
 * {@code chat/queueComposerText}. The client puts it in the chat input of the
 * page it shows.
 */
public class ChatComposerTextEvent extends GwtEvent<ChatComposerTextEvent.Handler>
{
   public interface Handler extends EventHandler
   {
      void onChatComposerText(ChatComposerTextEvent event);
   }

   public static class Data extends JavaScriptObject
   {
      protected Data()
      {
      }

      public native final String getText() /*-{
         return this.text;
      }-*/;
   }

   public ChatComposerTextEvent(String text)
   {
      text_ = text;
   }

   public String getText()
   {
      return text_;
   }

   @Override
   public Type<Handler> getAssociatedType()
   {
      return TYPE;
   }

   @Override
   protected void dispatch(Handler handler)
   {
      handler.onChatComposerText(this);
   }

   public static final Type<Handler> TYPE = new Type<>();

   private final String text_;
}
