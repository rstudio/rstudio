/*
 * ChatTab.java
 *
 * Copyright (C) 2025 by Posit Software, PBC
 *
 * This program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */
package org.rstudio.studio.client.workbench.views.chat;

import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.ui.DelayLoadTabShim;
import org.rstudio.studio.client.workbench.ui.DelayLoadWorkbenchTab;
import org.rstudio.studio.client.workbench.views.chat.events.ChatComposerTextEvent;

import com.google.inject.Inject;

public class ChatTab extends DelayLoadWorkbenchTab<ChatPresenter>
{
   public interface Binder extends CommandBinder<Commands, Shim> {}

   public abstract static class Shim extends DelayLoadTabShim<ChatPresenter, ChatTab>
      implements ChatComposerTextEvent.Handler
   {
      @Handler
      public abstract void onActivateChat();

      @Handler
      public abstract void onAssistantPaneToggle();

      @Handler
      public abstract void onCheckForPositAssistantUpdates();
   }

   @Inject
   public ChatTab(Shim shim,
                  Binder binder,
                  Commands commands,
                  Session session,
                  EventBus events)
   {
      super(constants_.chatTitle(), shim);
      shim_ = shim;

      binder.bind(commands, shim_);

      // through the shim, so text that arrives before the presenter has
      // loaded is not lost
      events.addHandler(ChatComposerTextEvent.TYPE, shim_);

      // If chat was popped out in a previous session, force-load the
      // presenter eagerly so it can restore the satellite window even
      // when the sidebar is hidden (bypassing DelayLoad deferral).
      session.withSessionInfo(info ->
      {
         JsObject group = info.getClientState().peek("chat-window");
         if (group != null)
         {
            JsObject state = group.getObject("chatSatelliteState");
            if (state != null && Boolean.TRUE.equals(state.getBoolean("poppedOut")))
            {
               shim_.forceLoad(false, null);
            }
         }
      });
   }

   private final Shim shim_;
   private static final ChatConstants constants_ = com.google.gwt.core.client.GWT.create(ChatConstants.class);
}
