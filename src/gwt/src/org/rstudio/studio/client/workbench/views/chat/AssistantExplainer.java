/*
 * AssistantExplainer.java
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

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.widget.MessageDialog;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.debugging.model.ErrorFrame;
import org.rstudio.studio.client.common.debugging.model.UnhandledError;
import org.rstudio.studio.client.common.filetypes.DocumentMode;
import org.rstudio.studio.client.projects.ui.prefs.events.ProjectOptionsChangedEvent;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.chat.server.ChatServerOperations;
import org.rstudio.studio.client.workbench.views.console.ConsoleResources;
import org.rstudio.studio.client.workbench.views.console.shell.ConsoleLanguageTracker;
import org.rstudio.studio.client.workbench.views.console.shell.editor.InputEditorDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.EditingTargetCodeExecution;
import org.rstudio.studio.client.workbench.views.source.editors.text.DocDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Position;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.Range;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.Node;
import com.google.inject.Inject;
import com.google.inject.Provider;
import com.google.inject.Singleton;

/**
 * Asks Posit Assistant to explain something the user pointed at: code in an
 * editor, text in the console, or an error. This class describes what was
 * pointed at; the session words the request (.rs.chat.explainPrompt) and sees
 * that it reaches the chat input.
 */
@Singleton
public class AssistantExplainer
{
   @Inject
   public AssistantExplainer(Commands commands,
                             ChatServerOperations server,
                             GlobalDisplay globalDisplay,
                             PaiUtil paiUtil,
                             UserPrefs userPrefs,
                             EventBus events,
                             Provider<ConsoleLanguageTracker> pLanguageTracker)
   {
      commands_ = commands;
      server_ = server;
      globalDisplay_ = globalDisplay;
      paiUtil_ = paiUtil;
      pLanguageTracker_ = pLanguageTracker;

      userPrefs.chatProvider().addValueChangeHandler(event -> manageCommand());
      events.addHandler(ProjectOptionsChangedEvent.TYPE, event ->
      {
         // PaiUtil listens too, but handler order isn't guaranteed
         paiUtil_.updateProjectOptions(event.getData().getAssistantOptions());
         manageCommand();
      });

      manageCommand();
      trackConsoleSelection(ElementIds.getElementId(ElementIds.CONSOLE_OUTPUT));
   }

   /**
    * @return Whether there is a Posit Assistant chat to send a request to.
    */
   public boolean isAvailable()
   {
      return paiUtil_.isPositAssistantEnabled() && paiUtil_.isChatProviderPosit();
   }

   /**
    * Shows the chat and asks for an explanation of what the context describes.
    *
    * @param context A context from one of the *Context methods of this class.
    */
   public void explain(JavaScriptObject context)
   {
      // the chat lives in the main window; from a source window this raises it
      commands_.activateChat().execute();

      server_.chatExplain(context, new ServerRequestCallback<JsObject>()
      {
         @Override
         public void onResponseReceived(JsObject response)
         {
            // nothing more to do: a request that the session can't hand to
            // Posit Assistant comes back as a ChatComposerTextEvent
         }

         @Override
         public void onError(ServerError error)
         {
            Debug.logError(error);
            globalDisplay_.showErrorMessage(
                  constants_.chatTitle(),
                  constants_.explainFailedMessage(error.getUserMessage()));
         }
      });
   }

   /**
    * Tells the user that the command found nothing to act on.
    */
   public void showNothingToExplain()
   {
      globalDisplay_.showMessage(
            MessageDialog.INFO,
            constants_.chatTitle(),
            constants_.explainNothingSelectedMessage());
   }

   /**
    * Describes the code to explain in an editor: its selection, or with
    * nothing selected the statement (in R) or line the cursor is on.
    *
    * @param display The editor.
    * @param path The path of the editor's document; null or empty if it has
    *    never been saved.
    * @param rowsAreDocumentLines Whether the editor holds the whole document,
    *    so that its rows say where in the document the code is.
    * @return The context, or null when there is no code there to explain.
    */
   public static JsObject editorContext(DocDisplay display,
                                        String path,
                                        boolean rowsAreDocumentLines)
   {
      Range range = display.getSelectionRange();
      if (range.isEmpty())
         range = rangeAtCursor(display);

      String text = display.getTextForRange(range);
      if (StringUtil.isNullOrEmpty(text) || text.trim().isEmpty())
         return null;

      DocumentMode.Mode mode = DocumentMode.getModeForPosition(display, range.getStart());
      JsObject context = editorContext(text, path, languageName(mode));
      if (!rowsAreDocumentLines)
         return context;

      int startRow = range.getStart().getRow();
      int endRow = lastRowOf(startRow, range.getEnd().getRow(), range.getEnd().getColumn());

      context.setInteger("start_line", startRow + 1);
      context.setInteger("end_line", endRow + 1);
      return context;
   }

   /**
    * @return The last row holding any of a range's text. A selection of whole
    *    lines ends at the start of the row after them, which holds none.
    */
   public static int lastRowOf(int startRow, int endRow, int endColumn)
   {
      if (endRow > startRow && endColumn == 0)
         return endRow - 1;

      return endRow;
   }

   /**
    * @param text The code.
    * @param path The path of the code's document; null or empty if it has
    *    never been saved.
    * @param language The code's language as a Markdown code block names it,
    *    or empty when unknown.
    */
   public static JsObject editorContext(String text, String path, String language)
   {
      JsObject context = JsObject.createJsObject();
      context.setString("kind", "editor");
      context.setString("text", text);
      context.setString("path", StringUtil.notNull(path));
      context.setString("language", language);
      return context;
   }

   /**
    * Describes text selected in the console of this window.
    *
    * @return The context, or null when no console text is selected.
    */
   public JsObject consoleSelectionContext(InputEditorDisplay consoleInput)
   {
      String text = null;

      Element output = consoleOutput();
      if (output != null)
         text = selectedTextWithin(output);

      // the input counts only while it has focus: its selection outlives the
      // user's interest in it, where the page's selection is replaced by the
      // next one made anywhere
      boolean inputSelected =
            consoleInput != null &&
            consoleInput.isFocused() &&
            consoleInput.hasSelection();
      if (StringUtil.isNullOrEmpty(text) && inputSelected)
         text = consoleInput.getSelectionValue();

      if (StringUtil.isNullOrEmpty(text))
         text = lostConsoleSelection_;

      if (StringUtil.isNullOrEmpty(text) || text.trim().isEmpty())
         return null;

      return consoleContext(text, pLanguageTracker_.get().getLanguage());
   }

   /**
    * Describes what a right-click in the console's output is on: the text
    * the user had selected there, or else the command under the pointer
    * together with its output.
    *
    * @param event The contextmenu event.
    * @return The context, or null when there is nothing there to explain.
    */
   public JsObject consoleContextAt(NativeEvent event)
   {
      Element output = consoleOutput();
      if (output == null)
         return null;

      // some browsers select the word under the pointer as the menu opens,
      // and that selection is not one the user made
      String selected = selectedTextWithin(output);
      boolean selectedByClick =
            menuClickNoted_ &&
            !StringUtil.equals(selected, selectionBeforeMenuClick_);
      menuClickNoted_ = false;

      String text = selectedByClick ? null : selected;
      if (StringUtil.isNullOrEmpty(text))
      {
         String promptClass = ConsoleResources.INSTANCE.consoleStyles().prompt();
         text = consoleBlockAt(output, nodeAt(event), promptClass);
      }

      if (StringUtil.isNullOrEmpty(text) || text.trim().isEmpty())
         return null;

      return consoleContext(text, pLanguageTracker_.get().getLanguage());
   }

   private void noteConsoleMenuClick()
   {
      Element output = consoleOutput();
      selectionBeforeMenuClick_ = output == null ? null : selectedTextWithin(output);
      menuClickNoted_ = true;
   }

   /**
    * @return The node at the event's position: the text there if the browser
    *    can say, since a click beside a line of text lands on the element
    *    around all the lines. Otherwise the event's target.
    */
   private static native Node nodeAt(NativeEvent event) /*-{
      var node = null;
      var offset = 0;

      if ($doc.caretPositionFromPoint) {
         var position = $doc.caretPositionFromPoint(event.clientX, event.clientY);
         if (position) {
            node = position.offsetNode;
            offset = position.offset;
         }
      } else if ($doc.caretRangeFromPoint) {
         var range = $doc.caretRangeFromPoint(event.clientX, event.clientY);
         if (range) {
            node = range.startContainer;
            offset = range.startOffset;
         }
      }

      if (!node)
         return event.target;

      // a position between an element's children: take the child before it
      if (node.nodeType === 1 && node.childNodes.length > 0)
         node = node.childNodes[Math.max(0, Math.min(offset, node.childNodes.length) - 1)];

      return node;
   }-*/;

   /**
    * Finds the command that a place in the console's output belongs to.
    *
    * @param output The element holding the console's output.
    * @param node A node within it.
    * @param promptClass The class of the elements that hold prompts.
    * @return The text of the command and of the output up to the next
    *    command, as shown; null if the node is not in the output. Text before
    *    the first command counts as a command's output.
    */
   public static native String consoleBlockAt(Element output, Node node, String promptClass) /*-{
      if (!node || !output.contains(node))
         return null;

      // A command begins at a prompt, other than the prompt for another line
      // of the same command ("+ " in R, "... " in Python).
      var start = null;
      var end = null;
      var prompts = output.getElementsByClassName(promptClass);
      for (var i = 0; i < prompts.length; i++) {
         var prompt = prompts[i];
         if (/^\s*(\+|\.\.\.)\s*$/.test(prompt.textContent))
            continue;

         // 2: the node comes before the prompt
         if (prompt.compareDocumentPosition(node) & 2) {
            end = prompt;
            break;
         }

         start = prompt;
      }

      // Read the text as it is shown. Output is a run of inline text, but
      // an error's box is laid out: it holds buttons, a traceback that stays
      // hidden until asked for, and spaces that only separate its parts.
      var walker = $doc.createTreeWalker(output, 5, {
         acceptNode: function(candidate) {
            if (candidate.nodeType === 3)
               return 1;

            var hidden = $wnd.getComputedStyle(candidate).display === "none";
            return hidden || candidate.tagName === "BUTTON" ? 2 : 3;
         }
      });

      // Where a piece of text is laid out: the element that puts it on a
      // line of its own (a row of a table if it is in one, or else the
      // nearest block), and its cell within a row.
      var placeOf = function(textNode) {
         var block = null;
         var cell = null;
         for (var el = textNode.parentNode; el !== output; el = el.parentNode) {
            var display = $wnd.getComputedStyle(el).display;
            if (display === "table-row")
               return { line: el, cell: cell };

            if (display === "table-cell")
               cell = el;
            else if (block === null && !/^(inline|contents)/.test(display))
               block = el;
         }

         return { line: block === null ? output : block, cell: null };
      };

      if (start !== null)
         walker.currentNode = start;

      var text = "";
      var line = null;
      var cell = null;
      for (var next = walker.nextNode(); next !== null; next = walker.nextNode()) {
         // 4: the text comes after the start of the next command; 16: in it
         if (end !== null && (end.compareDocumentPosition(next) & (4 | 16)))
            break;

         var value = next.nodeValue;
         var preserved = /^(pre|pre-wrap|break-spaces)$/.test(
            $wnd.getComputedStyle(next.parentNode).whiteSpace);
         if (!preserved && /^[ \t]*$/.test(value))
            continue;

         // text that starts a new line, or a new cell of a row, would run on
         // from what came before it
         var place = placeOf(next);
         if (text !== "" && !/\s$/.test(text)) {
            if (place.line !== line)
               text += "\n";
            else if (place.cell !== cell)
               text += " ";
         }

         text += value;
         line = place.line;
         cell = place.cell;
      }

      return text.replace(/\s+$/, "");
   }-*/;

   private void rememberConsoleSelection()
   {
      Element output = consoleOutput();
      if (output == null)
         return;

      String text = selectedTextWithin(output);
      if (!StringUtil.isNullOrEmpty(text))
         lostConsoleSelection_ = text;
   }

   private void forgetConsoleSelection()
   {
      lostConsoleSelection_ = null;
   }

   private static Element consoleOutput()
   {
      return Document.get().getElementById(
            ElementIds.getElementId(ElementIds.CONSOLE_OUTPUT));
   }

   // Opening a menu or the Command Palette to run the command takes the page's
   // selection away from the console output, so the selection is remembered
   // until the user moves on: clicks in the output, or clicks or types in an
   // editor. Focus alone doesn't count, because closing the palette returns
   // focus to an editor before the command runs.
   private native void trackConsoleSelection(String outputId) /*-{
      var self = this;

      // not ".ace_editor": themed widgets such as the Command Palette have
      // that class too
      var inEditor = function(target) {
         return !!target &&
                !!target.closest &&
                target.closest(".ace_text-input, .ace_scroller") !== null;
      };

      $doc.addEventListener("selectionchange", $entry(function() {
         self.@org.rstudio.studio.client.workbench.views.chat.AssistantExplainer::rememberConsoleSelection()();
      }));

      $doc.addEventListener("mousedown", $entry(function(event) {
         var output = $doc.getElementById(outputId);
         var inOutput = output !== null && output.contains(event.target);

         // a right-click, or on a Mac a Ctrl+click, is about to open a menu
         if (inOutput && (event.button === 2 || event.ctrlKey))
            self.@org.rstudio.studio.client.workbench.views.chat.AssistantExplainer::noteConsoleMenuClick()();

         if (inOutput || inEditor(event.target))
            self.@org.rstudio.studio.client.workbench.views.chat.AssistantExplainer::forgetConsoleSelection()();
      }), true);

      // a shortcut pressed in an editor may be the one that runs the command
      $doc.addEventListener("keydown", $entry(function(event) {
         var shortcut = event.ctrlKey || event.metaKey || event.altKey;
         var modifier = /^(Shift|Control|Alt|Meta)$/.test(event.key);
         if (!shortcut && !modifier && inEditor(event.target))
            self.@org.rstudio.studio.client.workbench.views.chat.AssistantExplainer::forgetConsoleSelection()();
      }), true);
   }-*/;

   /**
    * @param text Text selected in the console.
    * @param language The language the console is running, e.g. "R".
    */
   public static JsObject consoleContext(String text, String language)
   {
      JsObject context = JsObject.createJsObject();
      context.setString("kind", "console");
      context.setString("text", text);
      context.setString("language", StringUtil.notNull(language).toLowerCase());
      return context;
   }

   /**
    * @param error The error, with its message and the calls that led to it.
    * @param command The code that raised the error; null if unknown.
    * @param path The path of the document whose chunk raised the error; null
    *    or empty if the error didn't come from a chunk.
    */
   public static JsObject errorContext(UnhandledError error, String command, String path)
   {
      // frames are outermost first, and the request lists them innermost first
      JsArrayString traceback = JavaScriptObject.createArray().cast();
      JsArray<ErrorFrame> frames = error.getErrorFrames();
      if (frames != null)
      {
         for (int i = frames.length() - 1; i >= 0; i--)
            traceback.push(describeFrame(frames.get(i)));
      }

      JsObject context = JsObject.createJsObject();
      context.setString("kind", "error");
      context.setString("text", StringUtil.notNull(error.getErrorMessage()));
      context.setString("command", StringUtil.notNull(command));
      context.setJSO("traceback", traceback);
      context.setString("path", StringUtil.notNull(path));
      return context;
   }

   /**
    * @param name The name of an object listed in the Environment pane.
    * @param language The language of the session the pane is showing, e.g. "R".
    * @param environment The name of the environment the pane is showing.
    * @param type The object's type, as the pane shows it.
    * @param description The pane's one-line summary of the object.
    */
   public static JsObject objectContext(String name,
                                        String language,
                                        String environment,
                                        String type,
                                        String description)
   {
      JsObject context = JsObject.createJsObject();
      context.setString("kind", "object");
      context.setString("text", name);
      context.setString("language", StringUtil.notNull(language).toLowerCase());
      context.setString("environment", StringUtil.notNull(environment));
      context.setString("type", StringUtil.notNull(type));
      context.setString("description", StringUtil.notNull(description));
      return context;
   }

   /**
    * @return The text selected within the element, or null if the page's
    *    selection is empty or reaches outside it.
    */
   public static native String selectedTextWithin(Element container) /*-{
      var selection = $wnd.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0)
         return null;

      var range = selection.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer))
         return null;

      return selection.toString();
   }-*/;

   private static Range rangeAtCursor(DocDisplay display)
   {
      // in R, what Run Current Statement would run, so a call spread over
      // several lines is explained whole
      if (DocumentMode.isCursorInRMode(display))
         return EditingTargetCodeExecution.getCurrentStatementRange(display);

      int row = display.getCursorPosition().getRow();
      return Range.fromPoints(
            Position.create(row, 0),
            Position.create(row, display.getLength(row)));
   }

   private static String languageName(DocumentMode.Mode mode)
   {
      switch (mode)
      {
         case R:
            return "r";
         case PYTHON:
            return "python";
         case C_CPP:
            return "cpp";
         case MARKDOWN:
            return "markdown";
         case SQL:
            return "sql";
         case STAN:
            return "stan";
         case YAML:
            return "yaml";
         case TEX:
            return "latex";
         default:
            return "";
      }
   }

   private static String describeFrame(ErrorFrame frame)
   {
      String call = frame.getFunctionName();
      String file = frame.getFileName();
      if (StringUtil.isNullOrEmpty(file))
         return call;

      return call + " at " + file + "#" + frame.getLineNumber();
   }

   private void manageCommand()
   {
      commands_.explainWithAssistant().setVisible(isAvailable());
   }

   private final Commands commands_;
   private final ChatServerOperations server_;
   private final GlobalDisplay globalDisplay_;
   private final PaiUtil paiUtil_;

   // a provider because the tracker belongs to the window with the console,
   // and this class is also created in source windows
   private final Provider<ConsoleLanguageTracker> pLanguageTracker_;

   private String lostConsoleSelection_ = null;

   // the console output's selection as a click that opens a menu found it
   private String selectionBeforeMenuClick_ = null;
   private boolean menuClickNoted_ = false;

   private static final ChatConstants constants_ = GWT.create(ChatConstants.class);
}
