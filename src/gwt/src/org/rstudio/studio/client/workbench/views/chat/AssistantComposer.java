/*
 * AssistantComposer.java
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
package org.rstudio.studio.client.workbench.views.chat;

import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.dom.WindowEx;

import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.client.Element;

/**
 * Puts text in the chat input of a Posit Assistant page by handing the page a
 * paste. This is for Posit Assistant releases that don't take the text from
 * the session (chat/queueComposerText), so it relies on how those releases
 * mark up their chat input: 1.11.0 through 1.15.1 were checked. A release
 * that changes the markup is expected to take the text from the session.
 */
public class AssistantComposer
{
   /**
    * Finds the window of the frame showing Posit Assistant, which can change
    * while a paste waits for the page to load.
    */
   public interface FrameWindow
   {
      /**
       * @return The window, or null when there is none.
       */
      WindowEx get();
   }

   /**
    * Adds text to the end of the chat input once the page has one ready, and
    * moves focus there. Nothing is sent to the model.
    *
    * @param text The text.
    * @param frameWindow The window of the frame showing Posit Assistant.
    * @param onDone Receives whether the text is in the chat input; false when
    *    no chat input took it in time.
    */
   public static void paste(String text,
                            FrameWindow frameWindow,
                            CommandWithArg<Boolean> onDone)
   {
      int[] attemptsLeft = { READY_TIMEOUT_MS / READY_POLL_MS };

      Scheduler.get().scheduleFixedDelay(() ->
      {
         Element input = findInput(frameWindow.get());
         if (input != null)
         {
            pasteInto(input, text, onDone);
            return false;
         }

         attemptsLeft[0]--;
         if (attemptsLeft[0] > 0)
            return true;

         onDone.execute(false);
         return false;
      }, READY_POLL_MS);
   }

   /**
    * @return The chat input of the page in a window, or null when the page has
    *    none that would take text now: it is still loading, is not Posit
    *    Assistant, or has its chat input disabled or covered.
    */
   public static native Element findInput(WindowEx frameWindow) /*-{
      try {
         var doc = frameWindow ? frameWindow.document : null;
         if (!doc)
            return null;

         // a message being edited has a chat input of its own, outside the
         // wrapper
         var input = doc.querySelector('[data-chat-input-wrapper] [data-testid="chat-input"]');
         if (input === null)
            return null;

         if (input.getAttribute("contenteditable") !== "true")
            return null;

         // the setup overlay covers the chat input and makes it inert
         for (var el = input; el !== null && el.nodeType === 1; el = el.parentNode) {
            if (el.hasAttribute("inert"))
               return null;
         }

         return input;
      } catch (e) {
         // the frame shows a page from another origin
         return null;
      }
   }-*/;

   private static void pasteInto(Element input, String text, CommandWithArg<Boolean> onDone)
   {
      focusAtEnd(input);

      // the editor reads the caret's new place from a selectionchange event,
      // which the browser delivers after this turn
      Scheduler.get().scheduleFixedDelay(() ->
      {
         onDone.execute(dispatchPaste(input, hasText(input) ? "\n\n" + text : text));
         return false;
      }, CARET_SETTLE_MS);
   }

   private static native boolean hasText(Element input) /*-{
      return (input.textContent || "").trim().length > 0;
   }-*/;

   private static native void focusAtEnd(Element input) /*-{
      var doc = input.ownerDocument;
      var win = doc.defaultView;

      win.focus();
      input.focus();

      var range = doc.createRange();
      range.selectNodeContents(input);
      range.collapse(false);

      var selection = win.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
   }-*/;

   /**
    * @return Whether the page took the paste.
    */
   private static native boolean dispatchPaste(Element input, String text) /*-{
      try {
         if (!input.isConnected)
            return false;

         // the event and its data have to come from the page's own window
         var win = input.ownerDocument.defaultView;
         var data = new win.DataTransfer();
         data.setData("text/plain", text);

         // Firefox's constructor takes the text as dataType and data and
         // ignores clipboardData; other browsers do the reverse
         var event = new win.ClipboardEvent("paste", {
            clipboardData: data,
            dataType: "text/plain",
            data: text,
            bubbles: true,
            cancelable: true
         });

         // the editor would take an event without the text as an empty paste
         var carried = event.clipboardData;
         if (!carried || !carried.getData("text/plain"))
            return false;

         // the editor cancels a paste it has handled itself
         return !input.dispatchEvent(event);
      } catch (e) {
         return false;
      }
   }-*/;

   // a backend that has only just started takes a few seconds to show its page
   private static final int READY_TIMEOUT_MS = 10000;
   private static final int READY_POLL_MS = 250;

   private static final int CARET_SETTLE_MS = 50;
}
