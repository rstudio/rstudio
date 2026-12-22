/*
 * Console.java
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
package org.rstudio.studio.client.workbench.views.console;

import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.dom.WindowEx;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.layout.DelayFadeInHelper;
import org.rstudio.core.client.widget.FocusContext;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.RestartStatusEvent;
import org.rstudio.studio.client.application.events.SessionSerializationEvent;
import org.rstudio.studio.client.application.events.SessionSuspendBlockedEvent;
import org.rstudio.studio.client.events.JuliaEvent;
import org.rstudio.studio.client.events.ReticulateEvent;
import org.rstudio.studio.client.renv.events.RenvConsoleNoticeEvent;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.events.BusyEvent;
import org.rstudio.studio.client.workbench.events.ZoomPaneEvent;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.core.client.layout.LogicalWindow;
import org.rstudio.core.client.layout.WindowState;
import org.rstudio.studio.client.workbench.ui.PaneManager;
import org.rstudio.studio.client.workbench.views.console.ConsolePane.ConsoleMode;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleActivateEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsolePromptEvent;
import org.rstudio.studio.client.workbench.views.console.events.SendToConsoleEvent;
import org.rstudio.studio.client.workbench.views.console.shell.ConsoleLanguageTracker;
import org.rstudio.studio.client.workbench.views.environment.events.DebugModeChangedEvent;
import org.rstudio.studio.client.workbench.views.jobs.events.JobProgressEvent;
import org.rstudio.studio.client.workbench.views.jobs.model.LocalJobProgress;
import org.rstudio.studio.client.workbench.views.source.SourceColumnManager;
import org.rstudio.studio.client.workbench.views.source.editors.profiler.RprofEvent;

import com.google.gwt.core.client.GWT;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.IsWidget;
import com.google.inject.Inject;
import com.google.inject.Provider;

public class Console
{
   enum Language { R, PYTHON, JULIA };
   
   interface Binder extends CommandBinder<Commands, Console> {}

   public interface Display
   {
      void bringToFront();
      void focus();
      boolean isInputFocused();
      void ensureCursorVisible();
      IsWidget getConsoleInterruptButton();
      IsWidget getConsoleClearButton();
      IsWidget getProfilerInterruptButton();
      void onSuspendedBlockedEvent(SessionSuspendBlockedEvent event);
      void onSerializationEvent(SessionSerializationEvent event);
      void enterMode(ConsolePane.ConsoleMode mode);
      void leaveMode(ConsolePane.ConsoleMode mode);
      ConsolePane.ConsoleMode mode();
      void showProgress(LocalJobProgress progress);
      void showRenvNotice(boolean severe, String message, String actionLabel, Command onAction,
                          String secondaryActionLabel, Command onSecondaryAction);
      void hideRenvNotice();
      
      void adaptToLanguage(Language language);
   }

   @Inject
   public Console(final Display view,
                  EventBus events,
                  Session session,
                  Commands commands,
                  Provider<PaneManager> pPaneManager,
                  Provider<SourceColumnManager> pSourceColumnManager)
   {
      view_ = view;
      events_ = events;
      commands_ = commands;
      pPaneManager_ = pPaneManager;
      pSourceColumnManager_ = pSourceColumnManager;
      
      session.withSessionInfo(info ->
      {
         if (info.getPythonReplActive())
         {
            view_.adaptToLanguage(Language.PYTHON);
         }
         else if (StringUtil.equals(info.getConsoleLanguage(), ConsoleLanguageTracker.LANGUAGE_JULIA))
         {
            view_.adaptToLanguage(Language.JULIA);
         }
      });

      events.addHandler(SendToConsoleEvent.TYPE, event ->
      {
         if (event.shouldRaise())
         {
            view.bringToFront();
            pPaneManager_.get().getConsoleLogicalWindow().clearAutoRaisedFromMinimize();
         }
      });

      ((Binder) GWT.create(Binder.class)).bind(commands, this);

      interruptFadeInHelper_ = new DelayFadeInHelper(
            view_.getConsoleInterruptButton().asWidget());
      
      events.addHandler(BusyEvent.TYPE, event ->
      {
         if (event.isBusy())
         {
            interruptFadeInHelper_.beginShow();
         }
      });
      
      events.addHandler(ReticulateEvent.TYPE, event ->
      {
         String type = event.getType();
         if (StringUtil.equals(type, ReticulateEvent.TYPE_REPL_INITIALIZED))
         {
            view.adaptToLanguage(Language.PYTHON);
         }
         else if (StringUtil.equals(type, ReticulateEvent.TYPE_REPL_TEARDOWN))
         {
            view.adaptToLanguage(Language.R);
         }
         else if (StringUtil.equals(type, ReticulateEvent.TYPE_REPL_BUSY))
         {
            JsObject data = event.getPayload().cast();
            onReplBusy(data.getBoolean("busy"), commands);
         }
      });

      events.addHandler(JuliaEvent.TYPE, event ->
      {
         String type = event.getType();
         if (StringUtil.equals(type, JuliaEvent.TYPE_REPL_INITIALIZED))
         {
            view.adaptToLanguage(Language.JULIA);
         }
         else if (StringUtil.equals(type, JuliaEvent.TYPE_REPL_TEARDOWN))
         {
            view.adaptToLanguage(Language.R);
         }
         else if (StringUtil.equals(type, JuliaEvent.TYPE_REPL_BUSY))
         {
            JsObject data = event.getPayload().cast();
            onReplBusy(data.getBoolean("busy"), commands);
         }
      });

      profilerFadeInHelper_ = new DelayFadeInHelper(
            view_.getProfilerInterruptButton().asWidget());
      events.addHandler(RprofEvent.TYPE, event ->
      {
         switch (event.getEventType())
         {
            case START:
               view.enterMode(ConsoleMode.Profiler);
               profilerFadeInHelper_.beginShow();
               break;
            case STOP:
               view.leaveMode(ConsoleMode.Profiler);
               profilerFadeInHelper_.hide();
               break;
            default:
               break;
         }
      });

      events.addHandler(ConsolePromptEvent.TYPE, event -> interruptFadeInHelper_.hide());

      events.addHandler(DebugModeChangedEvent.TYPE, event ->
      {
         if (event.debugging())
            view.enterMode(ConsoleMode.Debug);
         else
            view.leaveMode(ConsoleMode.Debug);
      });

      events.addHandler(ConsoleActivateEvent.TYPE, event -> activateConsole(event.getFocusWindow()));

      events.addHandler(RenvConsoleNoticeEvent.TYPE, event ->
      {
         if (event.getMessage() == null)
            view.hideRenvNotice();
         else
            view.showRenvNotice(event.isSevere(), event.getMessage(),
                                event.getActionLabel(), event.getAction(),
                                event.getSecondaryActionLabel(), event.getSecondaryAction());
      });

      events.addHandler(RestartStatusEvent.TYPE, event ->
      {
         if (event.getStatus() == RestartStatusEvent.RESTART_INITIATED)
            view.hideRenvNotice();
      });

      events.addHandler(JobProgressEvent.TYPE, (JobProgressEvent event) ->
      {
         if (event.hasProgress())
         {
            view.enterMode(ConsoleMode.Job);
            view.showProgress(event.progress());
         }
         else
            view.leaveMode(ConsoleMode.Job);
      });

      events.addHandler(SessionSerializationEvent.TYPE, event -> {
         view.onSerializationEvent(event);
      });

      events.addHandler(SessionSuspendBlockedEvent.TYPE, event -> {
         view.onSuspendedBlockedEvent(event);
      });
   }

   // R isn't busy at the top level while a REPL (reticulate's or Julia's) is
   // active, so the REPL says when it's evaluating input
   private void onReplBusy(boolean busy, Commands commands)
   {
      if (busy)
         interruptFadeInHelper_.beginShow();
      else
         interruptFadeInHelper_.hide();

      commands.interruptR().setEnabled(busy, true);
   }

   @Handler
   void onActivateConsole()
   {
      // Ahead of the Terminal redirect: minimizing can move focus into a
      // script, and a held key's next repeat must not open the Terminal.
      PaneManager paneManager = pPaneManager_.get();
      if (paneManager.minimizeFromFocusShortcut(
            commands_.activateConsole(),
            paneManager.getConsoleLogicalWindow(),
            view_.isInputFocused()))
      {
         return;
      }

      // A script's code runs in the terminal, so from its editor that is the
      // console the shortcut means. Only the shortcut is redirected: the menu
      // names the console, and code that executes this command wants it too.
      if (commands_.activateConsole().getExecutedFromShortcut() &&
          commands_.activateTerminal().isEnabled() &&
          pSourceColumnManager_.get().isScriptEditorFocused())
      {
         commands_.activateTerminal().execute();
         return;
      }

      activateConsole(true);
   }

   private void activateConsole(boolean focusWindow)
   {
      LogicalWindow consoleWindow = pPaneManager_.get().getConsoleLogicalWindow();

      // A task handing control back to a pane the user has since put away
      // leaves it there; raising it only to minimize it again would flash.
      if (!focusWindow && consoleWindow.getState() == WindowState.MINIMIZE)
         return;

      // Read before bringToFront(): the console tab surfacing counts as a
      // claim on the pane and clears the flag.
      boolean restoreMinimized =
            !focusWindow && consoleWindow.wasAutoRaisedFromMinimize();

      // ensure we don't leave focus in the console
      final FocusContext focusContext = new FocusContext();
      if (!focusWindow)
         focusContext.record();

      if (focusWindow)
         WindowEx.get().focus();

      view_.bringToFront();
      view_.focus();
      view_.ensureCursorVisible();

      // Explicit activation keeps the console open, even if bringToFront()
      // just raised it through an ensure-visible event.
      if (focusWindow)
         consoleWindow.clearAutoRaisedFromMinimize();
      // A task handing control back to the console should restore a pane
      // that it only opened for its own output.
      else if (restoreMinimized)
         pPaneManager_.get().minimizeConsolePane();

      // the above code seems to always leave focus in the console
      // (haven't been able to sort out why). this ensure it's restored
      // if that's what the caller requested.
      if (!focusWindow) 
      {
         new Timer() {

            @Override
            public void run()
            {
               focusContext.restore(); 
            }
         }.schedule(100);
      }
   }

   @Handler
   public void onLayoutZoomConsole()
   {
      activateConsole(true);
      events_.fireEvent(new ZoomPaneEvent(PaneManager.CONSOLE_PANE));
   }

   public Display getDisplay()
   {
      return view_;
   }

   private final DelayFadeInHelper interruptFadeInHelper_;
   private final DelayFadeInHelper profilerFadeInHelper_;
   private final EventBus events_;
   private final Display view_;
   private final Commands commands_;
   private final Provider<PaneManager> pPaneManager_;
   private final Provider<SourceColumnManager> pSourceColumnManager_;
}
