/*
 * ConsoleLanguageTracker.java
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

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.RestartStatusEvent;
import org.rstudio.studio.client.common.dependencies.DependencyManager;
import org.rstudio.studio.client.common.satellite.Satellite;
import org.rstudio.studio.client.events.JuliaEvent;
import org.rstudio.studio.client.events.ReticulateEvent;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidResponse;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.events.SessionInitEvent;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionInfo;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.console.ConsoleConstants;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleInputEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsolePromptEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleRestartRCompletedEvent;
import org.rstudio.studio.client.workbench.views.console.model.ConsoleServerOperations;

import com.google.gwt.core.client.GWT;
import com.google.gwt.user.client.Command;
import com.google.inject.Inject;
import com.google.inject.Singleton;

@Singleton
public class ConsoleLanguageTracker
      implements SessionInitEvent.Handler,
                 ConsolePromptEvent.Handler,
                 ConsoleInputEvent.Handler,
                 RestartStatusEvent.Handler,
                 ConsoleRestartRCompletedEvent.Handler,
                 ReticulateEvent.Handler,
                 JuliaEvent.Handler
{
   public interface Binder extends CommandBinder<Commands, ConsoleLanguageTracker> {}
   
   public static final String LANGUAGE_R      = "R";
   public static final String LANGUAGE_PYTHON = "Python";
   public static final String LANGUAGE_JULIA  = "Julia";

   // Console input that enters the reticulate REPL or the Julia REPL from R,
   // and that leaves either for R. The first entry of each is what the
   // session enqueues in adaptToLanguage() and what batches of chunks embed
   // to switch part-way; the rest are the other spellings the REPLs honor,
   // which the projection has to follow too. Mirrors isPythonReplEnter(),
   // isJuliaReplEnter() and isReplExit() in SessionConsoleInput.cpp.
   private static final String[] PYTHON_REPL_ENTER_INPUTS = { "reticulate::repl_python()", "repl_python()" };
   private static final String[] JULIA_REPL_ENTER_INPUTS  = { ".rs.julia.repl()" };
   private static final String[] REPL_EXIT_INPUTS         = { "quit", "exit", "quit()", "exit()" };
   
   @Inject
   public ConsoleLanguageTracker(Session session,
                                 Commands commands,
                                 Binder binder,
                                 EventBus events,
                                 DependencyManager depman,
                                 ConsoleServerOperations server,
                                 UserPrefs prefs)
   {
      session_ = session;
      prefs_ = prefs;
      commands_ = commands;
      events_ = events;
      depman_ = depman;
      server_ = server;

      binder.bind(commands_, this);
      
      events_.addHandler(SessionInitEvent.TYPE, this);
      events_.addHandler(ConsolePromptEvent.TYPE, this);
      events_.addHandler(ConsoleInputEvent.TYPE, this);
      events_.addHandler(RestartStatusEvent.TYPE, this);
      events_.addHandler(ConsoleRestartRCompletedEvent.TYPE, this);
      events_.addHandler(ReticulateEvent.TYPE, this);
      events_.addHandler(JuliaEvent.TYPE, this);
      
      init();
   }
   
   @Handler
   public void onConsoleActivateR()
   {
      activateLanguage(LANGUAGE_R);
   }
   
   @Handler
   public void onConsoleActivatePython()
   {
      activateLanguage(LANGUAGE_PYTHON);
   }

   @Handler
   public void onConsoleActivateJulia()
   {
      activateLanguage(LANGUAGE_JULIA);
   }

   private void activateLanguage(String language)
   {
      // Desktop's native menu flips an item's check mark when it is chosen,
      // whether or not the console then changes language, so set it back.
      checkActiveLanguage();

      adaptToLanguage(language, () -> commands_.activateConsole().execute());
   }

   public void adaptToLanguage(final String language,
                               final Command command)
   {
      Command adaptCommand = () ->
      {
         server_.adaptToLanguage(
               language,
               new ServerRequestCallback<VoidResponse>()
               {
                  @Override
                  public void onResponseReceived(VoidResponse response)
                  {
                     // the session projected over everything queued, so
                     // this is where the console ends up once that drains
                     setLanguage(language);
                     
                     if (command != null)
                        command.execute();
                  }

                  @Override
                  public void onError(ServerError error)
                  {
                     Debug.logError(error);
                     
                     if (command != null)
                        command.execute();
                  }
               });
      };
      
      // the local copy is only trusted while the last prompt confirmed it;
      // otherwise the session decides, projecting over its pending input
      // (adaptToLanguage() in SessionModuleContext.cpp)
      if (!confirmed_ || !StringUtil.equals(language, language_))
      {
         if (language.equals(LANGUAGE_PYTHON))
         {
            depman_.withReticulate(
                  CONSTANTS.executingPythonCodeProgressCaption(),
                  CONSTANTS.executingPythonCodeProgressCaption(),
                  adaptCommand::execute);
         }
         else if (language.equals(LANGUAGE_JULIA))
         {
            depman_.withJuliaConnectoR(
                  CONSTANTS.executingJuliaCodeProgressCaption(),
                  CONSTANTS.executingJuliaCodeProgressCaption(),
                  adaptCommand::execute);
         }
         else
         {
            adaptCommand.execute();
         }
      }
      else
      {
         if (command != null)
            command.execute();
      }
   }
   
   public void adaptToLanguage(final String language)
   {
      adaptToLanguage(language, null);
   }

   public String getLanguage()
   {
      return language_;
   }

   // Console input that moves the console from language 'from' to 'to': the
   // same input the session enqueues in adaptToLanguage()
   // (languageSwitchInput() in SessionConsoleInput.cpp). The REPLs aren't
   // nested, so one non-R language is reached from another by way of R.
   public static String consoleLanguageSwitch(String from, String to)
   {
      if (StringUtil.equals(from, to))
         return "";

      String enter = "";
      if (StringUtil.equals(to, LANGUAGE_PYTHON))
         enter = PYTHON_REPL_ENTER_INPUTS[0];
      else if (StringUtil.equals(to, LANGUAGE_JULIA))
         enter = JULIA_REPL_ENTER_INPUTS[0];
      else if (!StringUtil.equals(to, LANGUAGE_R))
         return "";

      if (StringUtil.equals(from, LANGUAGE_R))
         return enter;
      else if (enter.isEmpty())
         return REPL_EXIT_INPUTS[0];
      else
         return REPL_EXIT_INPUTS[0] + "\n" + enter;
   }

   // The language the console is in once 'input' has run, starting from
   // 'language'. Follows the REPLs through the input's lines the same way
   // the session does in fixupPendingConsoleInput() (SessionConsoleInput.cpp).
   public static String languageAfterInput(String language, String input)
   {
      String result = StringUtil.isNullOrEmpty(language) ? LANGUAGE_R : language;
      for (String line : StringUtil.notNull(input).split("\n"))
      {
         if (!StringUtil.equals(result, LANGUAGE_R))
         {
            if (isOneOf(line, REPL_EXIT_INPUTS))
               result = LANGUAGE_R;
         }
         else if (isOneOf(line, PYTHON_REPL_ENTER_INPUTS))
         {
            result = LANGUAGE_PYTHON;
         }
         else if (isOneOf(line, JULIA_REPL_ENTER_INPUTS))
         {
            result = LANGUAGE_JULIA;
         }
      }

      return result;
   }

   private static boolean isOneOf(String line, String[] candidates)
   {
      for (String candidate : candidates)
      {
         if (line.equals(candidate))
            return true;
      }

      return false;
   }

   private void init()
   {
   }

   @Override
   public void onSessionInit(SessionInitEvent event)
   {
      setLanguage(session_.getSessionInfo().getConsoleLanguage());
      setActiveLanguage(session_.getSessionInfo().getConsoleLanguage());

      // (bind() also runs the handler now)
      prefs_.juliaConsoleEnabled().bind((Boolean enabled) ->
      {
         commands_.consoleActivateJulia().setVisible(isJuliaEnabled());
      });
   }

   // Does the Console run Julia? Not where the user turned the Julia console
   // off (julia_console_enabled; it is experimental), nor where the
   // administrator doesn't allow Julia (julia-enabled). Julia is then treated
   // as it was before the Console could run it.
   public static boolean isJuliaEnabled()
   {
      SessionInfo info = RStudioGinjector.INSTANCE.getSession().getSessionInfo();
      UserPrefs prefs = RStudioGinjector.INSTANCE.getUserPrefs();
      return info != null && info.getJuliaAllowed() && prefs.juliaConsoleEnabled().getValue();
   }

   @Override
   public void onConsolePrompt(ConsolePromptEvent event)
   {
      // a prompt can arrive before input the client already sent is
      // buffered: the session enqueues the switch adaptToLanguage() asks for
      // itself, and the REPL it starts (or returns to) prompts if the input
      // queued behind it has not landed yet. that prompt reports where the
      // input starts, not where it ends, so until a later prompt agrees with
      // the projection the local copy is not a safe basis for skipping the
      // RPC. an error or interrupt that cut the input short reads the same.
      language_ = event.getPrompt().getLanguage();
      confirmed_ = StringUtil.equals(language_, expected_);

      // a session that was suspended resumes in R, with no event from the
      // REPL it was in
      if (!StringUtil.equals(language_, activeLanguage_))
         setActiveLanguage(language_);
   }

   @Override
   public void onConsoleInput(ConsoleInputEvent event)
   {
      // no prompt arrives while queued input drains, so follow the language
      // through the input itself: code queued behind a batch that switches
      // languages part-way has to be judged against where that batch ends.
      // the next prompt corrects any drift.
      //
      // input typed into the console gets here without going through
      // adaptToLanguage(), so it must not re-trust a copy the last prompt
      // disagreed with. the two readings are followed separately: the
      // console may be idle where that prompt left it (language_), or still
      // draining input that ends at expected_. while they agree (confirmed_)
      // this is the same as updating both; while they disagree, confirmed_
      // stays false and the next prompt or RPC response settles it.
      if ((event.getFlags() & (ConsoleInputEvent.FLAG_CANCEL | ConsoleInputEvent.FLAG_EOF)) != 0)
         return;

      String input = event.getInput();
      language_ = languageAfterInput(language_, input);
      expected_ = languageAfterInput(expected_, input);
   }
   
   @Override
   public void onRestartStatus(RestartStatusEvent event)
   {
      // on session restart, the console will return to R mode
      if (event.getStatus() == RestartStatusEvent.RESTART_COMPLETED)
      {
         setLanguage(LANGUAGE_R);
      }
   }

   // Unlike RESTART_COMPLETED, this doesn't follow a restart that failed and
   // left the REPL running; the console's header uses it too.
   @Override
   public void onRestartRCompleted(ConsoleRestartRCompletedEvent event)
   {
      setActiveLanguage(LANGUAGE_R);
   }

   @Override
   public void onReticulate(ReticulateEvent event)
   {
      if (StringUtil.equals(event.getType(), ReticulateEvent.TYPE_REPL_INITIALIZED))
         setActiveLanguage(LANGUAGE_PYTHON);
      else if (StringUtil.equals(event.getType(), ReticulateEvent.TYPE_REPL_TEARDOWN))
         setActiveLanguage(LANGUAGE_R);
   }

   @Override
   public void onJulia(JuliaEvent event)
   {
      if (StringUtil.equals(event.getType(), JuliaEvent.TYPE_REPL_INITIALIZED))
         setActiveLanguage(LANGUAGE_JULIA);
      else if (StringUtil.equals(event.getType(), JuliaEvent.TYPE_REPL_TEARDOWN))
         setActiveLanguage(LANGUAGE_R);
   }

   private void setActiveLanguage(String language)
   {
      activeLanguage_ = language;
      checkActiveLanguage();
   }

   // Checks the active language's command, last: with screen reader support
   // on, Desktop's items are Electron radio items, and setting 'checked' on
   // one selects it whatever the value.
   private void checkActiveLanguage()
   {
      // Satellites share the main window's native menu, but not the events
      // that keep activeLanguage_ current.
      if (Satellite.isCurrentWindowSatellite())
         return;

      AppCommand active = StringUtil.equals(activeLanguage_, LANGUAGE_PYTHON)
            ? commands_.consoleActivatePython()
            : StringUtil.equals(activeLanguage_, LANGUAGE_JULIA)
                  ? commands_.consoleActivateJulia()
                  : commands_.consoleActivateR();

      commands_.consoleActivateR().setChecked(false);
      commands_.consoleActivatePython().setChecked(false);
      commands_.consoleActivateJulia().setChecked(false);
      active.setChecked(true);
   }

   // record where the console is (or will be, once pending input drains)
   // and that the next prompt is expected to report the same language
   private void setLanguage(String language)
   {
      language_ = language;
      expected_ = language;
      confirmed_ = true;
   }

   // the console's language, as far as the client can tell
   private String language_;

   // the language the next prompt should report, i.e. where the input the
   // client sent leaves the console
   private String expected_;

   // the language of the REPL now running, which the console's header names.
   // unlike language_, this doesn't run ahead of input still queued
   private String activeLanguage_ = LANGUAGE_R;

   // whether the last prompt agreed with expected_
   private boolean confirmed_ = true;
   
   private static final ConsoleConstants CONSTANTS = GWT.create(ConsoleConstants.class);

   // Injected ----
   private final Session session_;
   private final UserPrefs prefs_;
   private final Commands commands_;
   private final EventBus events_;
   private final DependencyManager depman_;
   private final ConsoleServerOperations server_;
}
