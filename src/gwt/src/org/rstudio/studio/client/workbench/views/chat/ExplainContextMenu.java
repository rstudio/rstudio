/*
 * ExplainContextMenu.java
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

import org.rstudio.core.client.BrowseCap;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.dom.Clipboard;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.widget.MessageDialog;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.views.source.editors.text.AceEditor;
import org.rstudio.studio.client.workbench.views.source.editors.text.DocDisplay;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.AceEditorNative;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.MenuItem;
import com.google.inject.Inject;
import com.google.inject.Singleton;

/**
 * Puts Explain with Posit Assistant on the menu a right-click opens.
 *
 * RStudio Desktop builds that menu natively and asks, through DesktopHooks,
 * whether to add the command. A browser's own menu can't be added to, so
 * there this class shows a menu in its place, with the clipboard commands
 * the browser's menu would have had.
 */
@Singleton
public class ExplainContextMenu
{
   /**
    * What was right-clicked, as far as the clipboard commands of the menu go.
    * The defaults describe text that can't be edited or selected.
    */
   public static class Surface
   {
      /**
       * @return The text Cut and Copy take; null or empty when there is none.
       */
      public String getSelectedText()
      {
         return null;
      }

      public boolean canCut()
      {
         return false;
      }

      /**
       * Removes the selected text, which is already on the clipboard.
       */
      public void cut()
      {
      }

      public boolean canPaste()
      {
         return false;
      }

      public void paste(String text)
      {
      }

      public boolean canSelectAll()
      {
         return false;
      }

      public void selectAll()
      {
      }

      /**
       * Takes keyboard focus back when the menu is done with it.
       */
      public void focus()
      {
      }
   }

   @Inject
   public ExplainContextMenu(Commands commands,
                             AssistantExplainer explainer,
                             GlobalDisplay globalDisplay)
   {
      commands_ = commands;
      explainer_ = explainer;
      globalDisplay_ = globalDisplay;

      forgetPendingOnContextMenu();
   }

   /**
    * Offers the command for a right-click. Does nothing, leaving the menu the
    * click would otherwise open, when Posit Assistant isn't available.
    *
    * @param event The contextmenu event.
    * @param context What Explain would be asked about there, from one of the
    *    *Context methods of AssistantExplainer; null when there is nothing.
    * @param surface What was clicked.
    */
   public void offer(NativeEvent event, JsObject context, Surface surface)
   {
      if (!explainer_.isAvailable())
         return;

      // another menu has taken this click (spelling suggestions, say)
      if (DomUtils.isDefaultPrevented(event))
         return;

      // a surface within another (an error's box in the console) hears the
      // event first, and its answer stands
      if (event == offered_)
         return;

      offered_ = event;

      if (Desktop.isDesktop())
      {
         pending_ = context;
         return;
      }

      // Shift asks for the browser's own menu, as it does in other web
      // applications; the menu key's event (Shift+F10) is not a right-click
      boolean rightClick = event.getButton() == NativeEvent.BUTTON_RIGHT;
      if (rightClick && event.getShiftKey())
         return;

      event.preventDefault();
      event.stopPropagation();
      show(event.getClientX(), event.getClientY(), context, surface);
   }

   /**
    * @return Whether the right-click now being handled can be explained. For
    *    the menu RStudio Desktop builds; see DesktopHooks.
    */
   public boolean canExplainPending()
   {
      return pending_ != null && explainer_.isAvailable();
   }

   /**
    * Asks for an explanation of what the last right-click was on.
    */
   public void explainPending()
   {
      JsObject context = pending_;
      pending_ = null;

      if (context != null)
         explainer_.explain(context);
   }

   /**
    * @return The clipboard commands of a code editor.
    */
   public static Surface forEditor(DocDisplay display)
   {
      // every editor is one of these, outside of tests
      if (!(display instanceof AceEditor))
         return new Surface();

      final AceEditor editor = (AceEditor) display;
      final AceEditorNative ace = editor.getWidget().getEditor();

      return new Surface()
      {
         @Override
         public String getSelectedText()
         {
            return editor.getSelectionValue();
         }

         @Override
         public boolean canCut()
         {
            return !ace.getReadOnly();
         }

         @Override
         public void cut()
         {
            ace.execCommand("cut");
         }

         @Override
         public boolean canPaste()
         {
            return !ace.getReadOnly();
         }

         @Override
         public void paste(String text)
         {
            ace.onPaste(text);
         }

         @Override
         public boolean canSelectAll()
         {
            return true;
         }

         @Override
         public void selectAll()
         {
            ace.execCommand("selectall");
         }

         @Override
         public void focus()
         {
            editor.focus();
         }
      };
   }

   /**
    * The clipboard commands of text that can be selected but not edited:
    * Copy, for whatever the page has selected, as in a browser's own menu.
    */
   public static class TextSurface extends Surface
   {
      @Override
      public String getSelectedText()
      {
         return pageSelection();
      }
   }

   private static native String pageSelection() /*-{
      var selection = $wnd.getSelection();
      return selection ? selection.toString() : null;
   }-*/;

   private void show(int clientX, int clientY, final JsObject context, final Surface surface)
   {
      // taken now: the menu can take the selection away from the page
      final String selected = surface.getSelectedText();
      boolean hasSelection = !StringUtil.isNullOrEmpty(selected);

      ToolbarPopupMenu menu = new ToolbarPopupMenu();

      if (surface.canCut())
      {
         menu.addItem(item(commands_.cutDummy(), hasSelection, () ->
         {
            Clipboard.setText(selected);
            surface.cut();
            surface.focus();
         }));
      }

      menu.addItem(item(commands_.copyDummy(), hasSelection, () ->
      {
         // copying can move focus, to a text box it copies from
         Clipboard.setText(selected);
         surface.focus();
      }));

      if (surface.canPaste())
         menu.addItem(item(commands_.pasteDummy(), true, () -> paste(surface)));

      if (surface.canSelectAll())
      {
         menu.addItem(item(commands_.selectAllDummy(), true, () ->
         {
            surface.selectAll();
            surface.focus();
         }));
      }

      menu.addSeparator();

      String explainLabel = AppCommand.formatMenuLabel(
            null,
            commands_.explainWithAssistant().getLabel(),
            null);
      MenuItem explain = new MenuItem(explainLabel, true, () -> explainer_.explain(context));
      setEnabled(explain, context != null);
      menu.addItem(ElementIds.EXPLAIN_CONTEXT_MENU_ITEM, explain);

      menu.addCloseHandler(event ->
      {
         // before a chosen item's command runs, which may move focus on
         surface.focus();

         // A click elsewhere that closes the menu goes no further, but the
         // browser still takes focus away for it, unless what was clicked
         // takes focus itself.
         if (event.isAutoClosed())
         {
            Scheduler.get().scheduleDeferred(() ->
            {
               Element active = DomUtils.getActiveElement();
               if (active == null || active == Document.get().getBody())
                  surface.focus();
            });
         }
      });

      menu.showRelativeTo(clientX, clientY, ElementIds.EXPLAIN_CONTEXT_MENU);
   }

   private static MenuItem item(AppCommand labelled, boolean enabled, final Command command)
   {
      // only the label and shortcut of these commands are used: run from a
      // menu they can do no more than tell the user to use the keyboard
      MenuItem item = new MenuItem(labelled.getMenuHTML(false), true, () -> command.execute());
      setEnabled(item, enabled);
      return item;
   }

   private static void setEnabled(MenuItem item, boolean enabled)
   {
      item.setEnabled(enabled);

      // the class the themes dim, as on a command's menu item (AppMenuItem)
      item.setStyleName("disabled", !enabled);
   }

   private void paste(final Surface surface)
   {
      readClipboard(
            text ->
            {
               surface.focus();
               if (!StringUtil.isNullOrEmpty(text))
                  surface.paste(text);
            },
            () ->
            {
               String shortcut = BrowseCap.isMacintosh() ? "Cmd+V" : "Ctrl+V";
               globalDisplay_.showMessage(
                     MessageDialog.INFO,
                     commands_.pasteDummy().getMenuLabel(false),
                     constants_.pasteBlockedMessage(shortcut));
            });
   }

   /**
    * Reads the clipboard's text, which browsers allow only on secure pages
    * and may first ask the user about.
    *
    * @param onText Receives the text.
    * @param onBlocked Run when the browser won't let this page read the
    *    clipboard at all.
    */
   private static native void readClipboard(CommandWithArg<String> onText, Command onBlocked) /*-{
      var gotText = $entry(function(text) {
         onText.@org.rstudio.core.client.CommandWithArg::execute(*)(text);
      });

      var blocked = $entry(function() {
         onBlocked.@com.google.gwt.user.client.Command::execute()();
      });

      var clipboard = $wnd.navigator.clipboard;
      if (!clipboard || !clipboard.readText) {
         blocked();
         return;
      }

      clipboard.readText().then(gotText, function(error) {
         // Turning down the browser's question is the user's answer, and
         // needs no comment. A standing refusal is different: without a
         // word, Paste would look broken every time.
         try {
            $wnd.navigator.permissions.query({ name: "clipboard-read" }).then(
               function(status) {
                  if (status.state === "denied")
                     blocked();
               },
               function() {});
         } catch (e) {
            // this browser has no such permission to ask about
         }
      });
   }-*/;

   // A right-click anywhere starts afresh, so that the command is offered
   // only for the click a surface has just described. Surfaces hear the
   // event after this, on its way back up from where it happened.
   private native void forgetPendingOnContextMenu() /*-{
      var self = this;
      $doc.addEventListener("contextmenu", $entry(function() {
         self.@org.rstudio.studio.client.workbench.views.chat.ExplainContextMenu::pending_ = null;
         self.@org.rstudio.studio.client.workbench.views.chat.ExplainContextMenu::offered_ = null;
      }), true);
   }-*/;

   private final Commands commands_;
   private final AssistantExplainer explainer_;
   private final GlobalDisplay globalDisplay_;

   private JsObject pending_ = null;

   // the event last offered for
   private NativeEvent offered_ = null;

   private static final ChatConstants constants_ = GWT.create(ChatConstants.class);
}
