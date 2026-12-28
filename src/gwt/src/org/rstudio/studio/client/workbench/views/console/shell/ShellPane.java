/*
 * ShellPane.java
 *
 * Copyright (C) 2022 by Posit Software, PBC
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
package org.rstudio.studio.client.workbench.views.console.shell;

import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.studio.client.application.AriaLiveService;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.ResetEditorCommandsEvent;
import org.rstudio.studio.client.application.events.SetEditorCommandBindingsEvent;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.common.shell.ShellWidget;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.chat.AssistantExplainer;
import org.rstudio.studio.client.workbench.views.chat.ExplainContextMenu;
import org.rstudio.studio.client.workbench.views.console.ConsoleConstants;
import org.rstudio.studio.client.workbench.views.source.editors.text.AceEditor;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.EventTarget;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.ContextMenuEvent;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;

public class ShellPane extends ShellWidget implements Shell.Display
{
   @Inject
   public ShellPane(final AceEditor editor,
                    UserPrefs uiPrefs,
                    EventBus events,
                    AriaLiveService ariaLive,
                    final AssistantExplainer explainer,
                    final ExplainContextMenu explainMenu)
   {
      super(editor, uiPrefs, events, ariaLive, constants_.consoleOutputLabel());

      explainMenu_ = explainMenu;

      addDomHandler(event ->
      {
         NativeEvent nativeEvent = event.getNativeEvent();
         if (!isInOutput(nativeEvent))
            return;

         explainMenu.offer(
               nativeEvent,
               explainer.consoleContextAt(nativeEvent),
               outputSurface());
      }, ContextMenuEvent.getType());

      editor.setDisableOverwrite(true);

      editor.setFileType(FileTypeRegistry.R, true);
      
      // Setting file type to R changes the wrap mode to false. We want it to
      // be true so that the console input can wrap.
      editor.setUseWrapMode(true);

      // Custom "Editor" keybindings (e.g. Remove Word Left) are pushed to
      // source editors as events; apply them to the console input as well.
      events.addHandler(SetEditorCommandBindingsEvent.TYPE, event ->
      {
         editor.setEditorCommandBinding(event.getId(), event.getKeySequences());
      });

      events.addHandler(ResetEditorCommandsEvent.TYPE, event ->
      {
         editor.resetCommands();

         // resetCommands() reinstalls every Ace default, which replaces the
         // console-specific Home / End commands set up by ShellWidget.
         editor.useDocumentLineNavigation();
      });

      uiPrefs.syntaxColorConsole().bind(new CommandWithArg<Boolean>()
      {
         public void execute(Boolean arg)
         {
            Widget inputWidget = editor.getWidget();
            if (arg)
               inputWidget.removeStyleName("nocolor");
            else
               inputWidget.addStyleName("nocolor");
         }
      });

      uiPrefs.blinkingCursor().bind(new CommandWithArg<Boolean>()
      {
         public void execute(Boolean arg)
         {
            editor.setBlinkingCursor(arg);
         }
      });
   }

   @Override
   public void onBeforeUnselected()
   {
      scrollPanel_.saveScrollPosition();
   }

   @Override
   public void onBeforeSelected()
   {
   }

   @Override
   public void onSelected(boolean focus)
   {
      Scheduler.get().scheduleDeferred(() ->
      {
         doOnLoad();
         scrollPanel_.restoreScrollPosition();
         if (focus)
            input_.focus();
      });
   }

   @Override
   public void onErrorContextMenu(NativeEvent event, JsObject explainContext)
   {
      explainMenu_.offer(event, explainContext, outputSurface());
   }

   private boolean isInOutput(NativeEvent event)
   {
      EventTarget target = event.getEventTarget();
      return Element.is(target) && getOutputElement().isOrHasChild(Element.as(target));
   }

   // The clipboard commands of the output, for the menu shown in a browser.
   // The browser's own menu pastes there too; see ShellWidget.addPasteHook.
   private ExplainContextMenu.Surface outputSurface()
   {
      return new ExplainContextMenu.TextSurface()
      {
         @Override
         public boolean canPaste()
         {
            return true;
         }

         @Override
         public void paste(String text)
         {
            input_.focus();
            input_.insertCode(text);
         }
      };
   }

   private final ExplainContextMenu explainMenu_;

   private static final ConsoleConstants constants_ = GWT.create(ConsoleConstants.class);
}
