/*
 * ChatServerOperations.java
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
package org.rstudio.studio.client.workbench.views.chat.server;

import org.rstudio.core.client.js.JsObject;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidResponse;
import org.rstudio.studio.client.workbench.views.chat.events.ChatConsoleWaitEvent;

import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.JsArray;

import jsinterop.annotations.JsPackage;
import jsinterop.annotations.JsType;

public interface ChatServerOperations
{
   @JsType(isNative = true, namespace = JsPackage.GLOBAL, name = "Object")
   public static class ChatVerifyInstalledResponse
   {
      public boolean installed;
      public String version;
   }

   public void chatVerifyInstalled(ServerRequestCallback<ChatVerifyInstalledResponse> requestCallback);
   public void chatStartBackend(ServerRequestCallback<JsObject> requestCallback);
   public void chatStopBackend(ServerRequestCallback<JsObject> requestCallback);
   public void chatGetBackendUrl(ServerRequestCallback<JsObject> requestCallback);
   public void chatGetBackendStatus(ServerRequestCallback<JsObject> requestCallback);
   public void chatGetConsoleWait(ServerRequestCallback<ChatConsoleWaitEvent.Data> requestCallback);
   public void chatGetVersion(ServerRequestCallback<String> requestCallback);

   public void chatCheckForUpdates(boolean forceRecheck,
                                   ServerRequestCallback<JsObject> requestCallback);

   /**
    * Install (non-null object) or clear (null) an automation-only override
    * that pins the next chat_check_for_updates response to a specific shape.
    * Used by Playwright tests to drive each blocking branch deterministically
    * -- Playwright route.fulfill produces status=0 in dev-mode Electron so an
    * in-rsession override is the only path that reliably reaches
    * ChatPresenter's blocking callbacks.
    */
   public void chatSetUpdateCheckOverride(JavaScriptObject override,
                                          ServerRequestCallback<JavaScriptObject> requestCallback);
   /**
    * Installs the available update, or with reinstall set, a fresh copy of
    * the installed version (offered when the check reports reinstallAvailable).
    */
   public void chatInstallUpdate(boolean reinstall,
                                 ServerRequestCallback<VoidResponse> requestCallback);
   public void chatGetUpdateStatus(ServerRequestCallback<JsObject> requestCallback);

   public void chatDocFocused(String documentId, ServerRequestCallback<VoidResponse> requestCallback);
   public void chatDocFocused(String documentId, JsArray<JavaScriptObject> selections,
                              ServerRequestCallback<VoidResponse> requestCallback);

   public void chatNotifyUILoaded(ServerRequestCallback<VoidResponse> requestCallback);

   /**
    * Asks Posit Assistant to explain what the context describes. The session
    * writes the request and sees that it reaches the chat input.
    *
    * @param context What to explain; see .rs.chat.explainPrompt in
    *    SessionChat.R for its fields.
    * @param requestCallback Receives "status": "sent", "pending" (held until
    *    the backend is ready) or "client" (the running Posit Assistant
    *    doesn't take text from the session, so a ChatComposerTextEvent asks
    *    the client to put it in the chat input).
    */
   public void chatExplain(JavaScriptObject context,
                           ServerRequestCallback<JsObject> requestCallback);
}
