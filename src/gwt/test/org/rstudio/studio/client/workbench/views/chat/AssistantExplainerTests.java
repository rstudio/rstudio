/*
 * AssistantExplainerTests.java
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

import org.rstudio.core.client.js.JsObject;
import org.rstudio.studio.client.common.debugging.model.UnhandledError;

import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.junit.client.GWTTestCase;

/**
 * Covers the contexts AssistantExplainer sends with chat_explain. Their field
 * names are a contract with .rs.chat.explainPrompt in SessionChat.R, whose
 * tests (test-chat.R) build the same shapes by hand.
 */
public class AssistantExplainerTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   private static native UnhandledError createError() /*-{
      return {
         message: "Error in f(1) : object 'scores' not found",
         frames: [
            { func: "f(1)", file: "", line_number: 0 },
            { func: "g(x)", file: "~/project/R/g.R", line_number: 12 }
         ]
      };
   }-*/;

   private static native UnhandledError createErrorWithoutFrames() /*-{
      return { message: "Error: boom" };
   }-*/;

   public void testEditorContextNamesTheCodeAndItsDocument()
   {
      JsObject context = AssistantExplainer.editorContext("x <- 1", "~/analysis.R", "r");

      assertEquals("editor", context.getString("kind"));
      assertEquals("x <- 1", context.getString("text"));
      assertEquals("~/analysis.R", context.getString("path"));
      assertEquals("r", context.getString("language"));

      // lines are added only by the caller that knows them
      assertFalse(context.hasKey("start_line"));
      assertFalse(context.hasKey("end_line"));
   }

   public void testEditorContextSendsAnEmptyPathForAnUnsavedDocument()
   {
      JsObject context = AssistantExplainer.editorContext("x <- 1", null, "r");
      assertEquals("", context.getString("path"));
   }

   public void testLastRowOfASelectionOfWholeLinesIsTheLastLineSelected()
   {
      // rows 3 and 4 in full: the selection ends at column 0 of row 5
      assertEquals(4, AssistantExplainer.lastRowOf(3, 5, 0));

      // part of row 5 is selected too
      assertEquals(5, AssistantExplainer.lastRowOf(3, 5, 2));

      // a range within one row, even one at its start
      assertEquals(3, AssistantExplainer.lastRowOf(3, 3, 7));
      assertEquals(3, AssistantExplainer.lastRowOf(3, 3, 0));
   }

   public void testConsoleContextLowerCasesTheLanguage()
   {
      JsObject context = AssistantExplainer.consoleContext("[1] 37000", "Python");

      assertEquals("console", context.getString("kind"));
      assertEquals("[1] 37000", context.getString("text"));
      assertEquals("python", context.getString("language"));
   }

   public void testErrorContextListsCallsInnermostFirstWithTheirSource()
   {
      JsObject context = AssistantExplainer.errorContext(createError(), "f(1)", null);

      assertEquals("error", context.getString("kind"));
      assertEquals("Error in f(1) : object 'scores' not found", context.getString("text"));
      assertEquals("f(1)", context.getString("command"));
      assertEquals("", context.getString("path"));

      JsArrayString traceback = context.getElement("traceback");
      assertEquals(2, traceback.length());
      assertEquals("g(x) at ~/project/R/g.R#12", traceback.get(0));
      assertEquals("f(1)", traceback.get(1));
   }

   public void testErrorContextAllowsAnErrorWithNoCommandOrCalls()
   {
      JsObject context = AssistantExplainer.errorContext(
            createErrorWithoutFrames(),
            null,
            "~/project/report.Rmd");

      assertEquals("", context.getString("command"));
      assertEquals("~/project/report.Rmd", context.getString("path"));

      JsArrayString traceback = context.getElement("traceback");
      assertEquals(0, traceback.length());
   }
}
