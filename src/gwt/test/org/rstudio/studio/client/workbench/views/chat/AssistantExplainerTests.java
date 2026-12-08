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
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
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

   public void testObjectContextNamesTheObjectAndWhereItIs()
   {
      JsObject context = AssistantExplainer.objectContext(
            "flights",
            "R",
            "R_GlobalEnv",
            "tbl_df",
            "336776 obs. of 19 variables");

      assertEquals("object", context.getString("kind"));
      assertEquals("flights", context.getString("text"));
      assertEquals("r", context.getString("language"));
      assertEquals("R_GlobalEnv", context.getString("environment"));
      assertEquals("tbl_df", context.getString("type"));
      assertEquals("336776 obs. of 19 variables", context.getString("description"));
   }

   public void testObjectContextAllowsAnObjectThePaneSaysLittleAbout()
   {
      JsObject context = AssistantExplainer.objectContext("x", "Python", null, null, null);

      assertEquals("python", context.getString("language"));
      assertEquals("", context.getString("environment"));
      assertEquals("", context.getString("type"));
      assertEquals("", context.getString("description"));
   }

   // Console output as ShellWidget writes it: a run of spans, where the ones
   // with the prompt class hold prompts, and an error is a box with buttons.
   private static final String PROMPT_CLASS = "test_prompt";

   private static final String R_OUTPUT =
         "<span id='scrollback'>[9] 9\n</span>" +
         "<span class='test_prompt'>&gt; </span><span id='assign'>x &lt;- c(1, 2)\n</span>" +
         "<span class='test_prompt'>&gt; </span><span>mean(\n</span>" +
         "<span class='test_prompt' id='continued'>+ </span><span>  x)\n</span>" +
         "<span id='result'>[1] 1.5\n</span>" +
         "<span class='test_prompt'>&gt; </span><span>stop(\"boom\")\n</span>" +
         "<div style='white-space: pre-line'>" +
         "<div><button>Show Traceback</button></div> " +
         "<div><button>Rerun with Debug</button></div> " +
         "<div style='display: inline; white-space: pre-wrap'><span id='error'>Error: boom\n</span></div> " +
         "<div id='traceback' style='display: none'>" +
         "<table><tr><td><div>2.</div></td><td><div>stop(\"boom\")</div></td></tr></table>" +
         "<table><tr><td><div>1.</div></td><td><div>f()</div></td></tr></table>" +
         "</div>" +
         "</div>" +
         "<span class='test_prompt'>&gt; </span><span>1\n</span>";

   private Element output_;

   private void showOutput(String html)
   {
      output_ = Document.get().createDivElement();
      output_.getStyle().setProperty("whiteSpace", "pre");
      output_.setInnerHTML(html);

      // in the page, so that what is hidden computes as hidden
      Document.get().getBody().appendChild(output_);
   }

   @Override
   protected void gwtTearDown()
   {
      if (output_ != null)
         output_.removeFromParent();

      output_ = null;
   }

   private String blockAt(String id)
   {
      Element element = Document.get().getElementById(id);
      return AssistantExplainer.consoleBlockAt(output_, element.getFirstChild(), PROMPT_CLASS);
   }

   public void testConsoleBlockIsACommandWithItsOutput()
   {
      showOutput(R_OUTPUT);
      assertEquals("> mean(\n+   x)\n[1] 1.5", blockAt("result"));
   }

   public void testConsoleBlockCanBeFoundFromAnyLineOfTheCommand()
   {
      showOutput(R_OUTPUT);
      assertEquals("> mean(\n+   x)\n[1] 1.5", blockAt("continued"));
   }

   public void testConsoleBlockOfACommandWithoutOutputIsTheCommand()
   {
      showOutput(R_OUTPUT);
      assertEquals("> x <- c(1, 2)", blockAt("assign"));
   }

   public void testConsoleBlockReadsAnErrorAsShown()
   {
      // without the box's buttons, the spaces that lay it out, or the
      // traceback it has yet to show
      showOutput(R_OUTPUT);
      assertEquals("> stop(\"boom\")\nError: boom", blockAt("error"));
   }

   public void testConsoleBlockReadsAShownTracebackACallToALine()
   {
      showOutput(R_OUTPUT);
      Document.get().getElementById("traceback").getStyle().setProperty("display", "block");

      assertEquals(
            "> stop(\"boom\")\nError: boom\n2. stop(\"boom\")\n1. f()",
            blockAt("error"));
   }

   public void testConsoleBlockKeepsTheIndentationOfOutput()
   {
      showOutput(
            "<span class='test_prompt'>&gt; </span><span>str(x)\n</span>" +
            "<span id='result'>List of 1\n</span><span> </span><span>$ a: num 1\n</span>");
      output_.getStyle().setProperty("whiteSpace", "pre-wrap");

      assertEquals("> str(x)\nList of 1\n $ a: num 1", blockAt("result"));
   }

   public void testConsoleBlockBeforeTheFirstCommandIsItsOutput()
   {
      // the command has scrolled out of the console's buffer
      showOutput(R_OUTPUT);
      assertEquals("[9] 9", blockAt("scrollback"));
   }

   public void testConsoleBlockKnowsPythonContinuationPrompts()
   {
      showOutput(
            "<span class='test_prompt'>&gt;&gt;&gt; </span><span>for i in range(2):\n</span>" +
            "<span class='test_prompt'>... </span><span>  print(i)\n</span>" +
            "<span class='test_prompt'>... </span><span>\n</span>" +
            "<span id='result'>0\n1\n</span>" +
            "<span class='test_prompt'>&gt;&gt;&gt; </span><span>2\n</span>");

      assertEquals(">>> for i in range(2):\n...   print(i)\n... \n0\n1", blockAt("result"));
   }

   public void testConsoleBlockIsNullOutsideTheOutput()
   {
      showOutput(R_OUTPUT);

      Element elsewhere = Document.get().createDivElement();
      assertNull(AssistantExplainer.consoleBlockAt(output_, elsewhere, PROMPT_CLASS));
      assertNull(AssistantExplainer.consoleBlockAt(output_, null, PROMPT_CLASS));
   }
}
