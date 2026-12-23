/*
 * ConsoleInterpreterVersion.java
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

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.HandlerRegistrations;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.widget.ToolbarButton;
import org.rstudio.core.client.widget.ToolbarMenuButton;
import org.rstudio.core.client.widget.ToolbarPopupMenu;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.model.ApplicationServerOperations;
import org.rstudio.studio.client.application.model.RVersionSpec;
import org.rstudio.studio.client.events.JuliaEvent;
import org.rstudio.studio.client.events.ReticulateEvent;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionInfo;
import org.rstudio.studio.client.workbench.prefs.views.PythonInterpreter;
import org.rstudio.studio.client.workbench.views.console.events.ConsolePromptEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleRestartRCompletedEvent;
import org.rstudio.studio.client.workbench.views.console.shell.ConsoleLanguageTracker;

import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.SpanElement;
import com.google.gwt.resources.client.ClientBundle;
import com.google.gwt.resources.client.CssResource;
import com.google.gwt.resources.client.DataResource;
import com.google.gwt.resources.client.DataResource.MimeType;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.user.client.ui.MenuItem;
import com.google.inject.Inject;

// Names the console's language and its version, and opens a menu to switch
// to another.
public class ConsoleInterpreterVersion
   extends ToolbarMenuButton
   implements ReticulateEvent.Handler,
              JuliaEvent.Handler,
              ConsoleRestartRCompletedEvent.Handler,
              ConsolePromptEvent.Handler

{
   // Lists the languages available now (Julia's preference can change), and
   // opens on the current one
   private static class LanguageMenu extends ToolbarPopupMenu
   {
      @Override
      public void getDynamicPopupMenu(DynamicPopupMenuCallback callback)
      {
         clearItems();
         Commands commands = RStudioGinjector.INSTANCE.getCommands();
         addLanguage(commands.consoleActivateR());
         addLanguage(commands.consoleActivatePython());
         addLanguage(commands.consoleActivateJulia());
         callback.onPopupMenu(this);
      }

      private void addLanguage(AppCommand command)
      {
         if (command.isVisible())
            addItem(command.createMenuItem(false));
      }

      @Override
      public void focus()
      {
         for (MenuItem item : getMenuItems())
         {
            if (StringUtil.equals(item.getElement().getAttribute("aria-checked"), "true"))
               selectItem(item);
         }
         super.focus();
      }
   }

   @Inject
   private void initialize(Session session,
                           EventBus events,
                           ApplicationServerOperations server)
   {
      session_ = session;
      events_ = events;
      server_ = server;
   }
   
   // isTabbedView is used to control styling based on whether
   // this widget is displayed in the "tabbed" version of the Console Pane
   // versus the "untabbed" version (when no other tabs are available)
   public ConsoleInterpreterVersion(boolean isTabbedView)
   {
      super(ToolbarButton.NoText,
            ToolbarButton.NoTitle,
            (ImageResource) null,
            new LanguageMenu());

      RStudioGinjector.INSTANCE.injectMembers(this);

      idSuffix_ = isTabbedView ? "_tabbed" : "";
      addStyleName(RES.styles().button());
      setLabelId(ElementIds.CONSOLE_INTERPRETER_VERSION + idSuffix_);

      // The logo is a CSS background image so the stylesheet can pick the
      // variant for the current theme. As with an <img>, the SVG is its own
      // document, so its internal ids can't collide with others in the page
      // (the console title exists in two variants, so inlining would duplicate
      // them). Being empty, the element is already hidden from screen readers.
      logo_ = Document.get().createSpanElement();
      leftImageCell_.removeAllChildren();
      leftImageCell_.appendChild(logo_);

      session_.withSessionInfo(info ->
      {
         // Seed only once: session info is a startup snapshot, while later
         // RPC responses can describe a different R after a restart.
         rVersion_ = info.getRVersionsInfo().getRVersion();
         showInitialLanguage(info);
      });
   }

   @Override
   protected void onLoad()
   {
      super.onLoad();
      handlers_.add(events_.addHandler(ReticulateEvent.TYPE, this));
      handlers_.add(events_.addHandler(JuliaEvent.TYPE, this));
      handlers_.add(events_.addHandler(ConsoleRestartRCompletedEvent.TYPE, this));
      handlers_.add(events_.addHandler(ConsolePromptEvent.TYPE, this));
   }

   @Override
   protected void onUnload()
   {
      super.onUnload();
      handlers_.removeHandler();
   }

   private void showInitialLanguage(SessionInfo info)
   {
      if (info.getPythonReplActive())
         showPython();
      else if (StringUtil.equals(info.getConsoleLanguage(), ConsoleLanguageTracker.LANGUAGE_JULIA))
         showJulia();
      else
         showR();
   }

   private void showR()
   {
      language_ = ConsoleLanguageTracker.LANGUAGE_R;
      showLogo(RES.styles().iconR(), ElementIds.CONSOLE_INTERPRETER_R_LOGO);
      showLabel(StringUtil.isNullOrEmpty(rVersion_)
            ? constants_.unknownLabel()
            : "R " + rVersion_);
   }

   private void showPython()
   {
      language_ = ConsoleLanguageTracker.LANGUAGE_PYTHON;
      showLogo(RES.styles().iconPython(), ElementIds.CONSOLE_INTERPRETER_PYTHON_LOGO);
      showLabel(pythonLabel_);
   }

   private void showJulia()
   {
      language_ = ConsoleLanguageTracker.LANGUAGE_JULIA;
      showLogo(RES.styles().iconJulia(), ElementIds.CONSOLE_INTERPRETER_JULIA_LOGO);
      showLabel(juliaLabel_);
   }

   private void showLogo(String languageClass, String elementId)
   {
      logo_.setClassName(RES.styles().icon() + " " + languageClass);

      // Its own current id would count as taken, and get a numbered suffix
      logo_.setId("");
      ElementIds.assignElementId(logo_, elementId + idSuffix_);
   }

   private void showLabel(String label)
   {
      setText(label);
      setAccessibleName(constants_.consoleLanguageButtonName(label));
   }

   private void adaptToR()
   {
      showR();
      refreshRVersion();
   }

   @Override
   public void onReticulate(ReticulateEvent event)
   {
      String type = event.getType();
      
      if (StringUtil.equals(type, ReticulateEvent.TYPE_REPL_INITIALIZED))
      {
         PythonInterpreter info = event.getPayload().cast();
         pythonLabel_ = "Python " + info.getVersion();
         showPython();
      }
      else if (StringUtil.equals(type, ReticulateEvent.TYPE_REPL_TEARDOWN))
      {
         adaptToR();
      }
   }

   @Override
   public void onJulia(JuliaEvent event)
   {
      String type = event.getType();

      if (StringUtil.equals(type, JuliaEvent.TYPE_REPL_INITIALIZED))
      {
         JuliaEvent.ReplInfo info = event.getPayload().cast();
         juliaLabel_ = "Julia " + StringUtil.notNull(info.getVersion());
         showJulia();
      }
      else if (StringUtil.equals(type, JuliaEvent.TYPE_REPL_TEARDOWN))
      {
         adaptToR();
      }
   }

   // A restarted session is back in R, without a teardown event from the
   // REPL it was in.
   @Override
   public void onRestartRCompleted(ConsoleRestartRCompletedEvent event)
   {
      adaptToR();
   }

   // Prompts correct the header where no REPL event did, as when a session
   // suspended in Python resumes in R, or R's debugger returns to Python.
   @Override
   public void onConsolePrompt(ConsolePromptEvent event)
   {
      String language = event.getPrompt().getLanguage();
      if (StringUtil.equals(language, language_))
         return;

      if (StringUtil.equals(language, ConsoleLanguageTracker.LANGUAGE_PYTHON))
         showPython();
      else if (StringUtil.equals(language, ConsoleLanguageTracker.LANGUAGE_JULIA))
         showJulia();
      else
         adaptToR();
   }

   private void refreshRVersion()
   {
      server_.getRVersion(new ServerRequestCallback<RVersionSpec>()
      {
         @Override
         public void onResponseReceived(RVersionSpec versionSpec)
         {
            rVersion_ = versionSpec.getVersion();

            // a REPL may have started again while this request was in
            // flight (e.g. a batch of chunks moving Python -> R -> Python);
            // the label then already names its language and must stay that way
            if (StringUtil.equals(language_, ConsoleLanguageTracker.LANGUAGE_R))
               showR();
         }

         @Override
         public void onError(ServerError error)
         {
            Debug.logError(error);

            // Preserve the last known version, including successful refreshes.
            if (StringUtil.isNullOrEmpty(rVersion_))
               showLabel("Error fetching R version");
         }
      });
   }

   private final String idSuffix_;
   private final SpanElement logo_;
   private final HandlerRegistrations handlers_ = new HandlerRegistrations();
   private String language_;
   private String rVersion_;

   // The version arrives with the start of the REPL, which has passed if the
   // page loads while the REPL is running.
   private String pythonLabel_ = "Python";
   private String juliaLabel_ = "Julia";

   // Injected ----
   private Session session_;
   private EventBus events_;
   private ApplicationServerOperations server_;
   
   // Resources ----
   
   public interface Styles extends CssResource
   {
      String button();

      String icon();
      String iconR();
      String iconPython();
      String iconJulia();
   }

   public interface Resources extends ClientBundle
   {
      @Source("ConsoleInterpreterVersion.css")
      Styles styles();

      @Source("org/rstudio/studio/client/common/icons/r_logo.svg")
      @MimeType("image/svg+xml")
      DataResource rLogo();

      // recolored for contrast against the dark-theme toolbar
      @Source("org/rstudio/studio/client/common/icons/r_logo_dark.svg")
      @MimeType("image/svg+xml")
      DataResource rLogoDark();

      @Source("org/rstudio/studio/client/common/icons/python_logo.svg")
      @MimeType("image/svg+xml")
      DataResource pythonLogo();

      @Source("org/rstudio/studio/client/common/icons/julia_logo.svg")
      @MimeType("image/svg+xml")
      DataResource juliaLogo();
   }

   private static Resources RES = GWT.create(Resources.class);
   static
   {
      RES.styles().ensureInjected();
   }
   private static final ConsoleConstants constants_ = GWT.create(ConsoleConstants.class);

}
