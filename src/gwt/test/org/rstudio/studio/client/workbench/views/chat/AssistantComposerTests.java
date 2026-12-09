/*
 * AssistantComposerTests.java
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

import org.rstudio.core.client.dom.WindowEx;

import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.junit.client.GWTTestCase;

/**
 * Covers how AssistantComposer picks the chat input out of a Posit Assistant
 * page. The markup here copies what Posit Assistant 1.15.1 renders
 * (packages/ui/src/ChatApp.tsx and TiptapInput.tsx in posit-dev/assistant).
 */
public class AssistantComposerTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   @Override
   protected void gwtSetUp()
   {
      page_ = Document.get().createDivElement();
      Document.get().getBody().appendChild(page_);
   }

   @Override
   protected void gwtTearDown()
   {
      page_.removeFromParent();
   }

   private static final String MAIN_INPUT =
      "<div class=\"chat-form\" data-chat-input-wrapper>" +
      "<div class=\"tiptap-input-editor\" data-testid=\"chat-input\"" +
      " id=\"main\" contenteditable=\"true\"><p></p></div>" +
      "</div>";

   private static final String EDIT_INPUT =
      "<div class=\"message\">" +
      "<div class=\"tiptap-input-editor\" data-testid=\"chat-input\"" +
      " id=\"edit\" contenteditable=\"true\"><p>old message</p></div>" +
      "</div>";

   private String foundInputId()
   {
      Element input = AssistantComposer.findInput(WindowEx.get());
      return input == null ? null : input.getId();
   }

   public void testFindsTheChatInput()
   {
      page_.setInnerHTML(MAIN_INPUT);
      assertEquals("main", foundInputId());
   }

   public void testPassesOverTheInputOfAMessageBeingEdited()
   {
      page_.setInnerHTML(EDIT_INPUT + MAIN_INPUT);
      assertEquals("main", foundInputId());

      page_.setInnerHTML(EDIT_INPUT);
      assertNull(foundInputId());
   }

   public void testFindsNothingInAPageThatIsNotPositAssistant()
   {
      page_.setInnerHTML("<p>Posit Assistant is not installed.</p>");
      assertNull(foundInputId());
   }

   public void testFindsNothingWithoutAWindow()
   {
      page_.setInnerHTML(MAIN_INPUT);
      assertNull(AssistantComposer.findInput(null));
   }

   public void testFindsNothingWhileTheChatInputIsDisabled()
   {
      page_.setInnerHTML(MAIN_INPUT.replace(
         "contenteditable=\"true\"",
         "contenteditable=\"false\""));
      assertNull(foundInputId());
   }

   public void testFindsNothingWhileTheSetupOverlayCoversTheChatInput()
   {
      page_.setInnerHTML(MAIN_INPUT.replace(
         "data-chat-input-wrapper",
         "data-chat-input-wrapper inert"));
      assertNull(foundInputId());
   }

   private Element page_;
}
