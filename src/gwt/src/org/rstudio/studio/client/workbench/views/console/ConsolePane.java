/*
 * ConsolePane.java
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

import java.util.Stack;

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.theme.res.ThemeStyles;
import org.rstudio.core.client.widget.CanFocus;
import org.rstudio.core.client.widget.SecondaryToolbar;
import org.rstudio.core.client.widget.Toolbar;
import org.rstudio.core.client.widget.ToolbarButton;
import org.rstudio.studio.client.application.AriaLiveService;
import org.rstudio.studio.client.application.events.AriaLiveStatusEvent.Severity;
import org.rstudio.studio.client.application.events.AriaLiveStatusEvent.Timing;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.SessionSerializationEvent;
import org.rstudio.studio.client.application.events.SessionSuspendBlockedEvent;
import org.rstudio.studio.client.application.model.SessionSerializationAction;
import org.rstudio.studio.client.renv.RenvConsoleNotice;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.ui.WorkbenchPane;
import org.rstudio.studio.client.workbench.views.console.Console.Language;
import org.rstudio.studio.client.workbench.views.console.shell.Shell;
import org.rstudio.studio.client.workbench.views.jobs.JobProgressPresenter;
import org.rstudio.studio.client.workbench.views.jobs.model.LocalJobProgress;
import org.rstudio.studio.client.workbench.views.source.SourceColumnManager;
import org.rstudio.studio.client.workbench.ui.PaneManager;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.FlowPanel;
import com.google.gwt.user.client.ui.HTML;
import com.google.gwt.user.client.ui.Image;
import com.google.gwt.user.client.ui.IsWidget;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.ProvidesResize;
import com.google.gwt.user.client.ui.RequiresResize;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;
import com.google.inject.Provider;

public class ConsolePane extends WorkbenchPane
   implements Console.Display, CanFocus
{

   enum ConsoleMode
   {
      Normal,     // typical R console mode
      Debug,      // ongoing debugging session
      Profiler,   // ongoing profile session
      Job         // ongoing asynchronous job
   }

   @Inject
   public ConsolePane(Provider<Shell> consoleProvider,
                      Provider<JobProgressPresenter> progressProvider,
                      EventBus events,
                      Commands commands,
                      Session session,
                      AriaLiveService ariaLive,
                      Provider<PaneManager> pPaneManager,
                      Provider<SourceColumnManager> pSourceColumnManager)
   {
      // We pass no event bus here to prevent ActivatePaneEvent from being fired.
      // ActivatePaneEvent isn't necessary and causes an exception for the Console Pane.
      super(constants_.consoleLabel());

      consoleProvider_ = consoleProvider;
      progressProvider_ = progressProvider;
      commands_ = commands;
      session_ = session;
      ariaLive_ = ariaLive;

      // the secondary toolbar can have several possible states that obscure
      // each other; we keep track of the stack here
      mode_ = new Stack<>();

      ElementIds.assignElementId(this, ElementIds.WORKBENCH_PANEL + "_console");

      setIsTabPanel(false);

      // console is interacted with immediately so we make sure it
      // is always created during startup
      ensureWidget();

      new Console(this, events, session, commands, pPaneManager, pSourceColumnManager);
   }

   public void setWorkingDirectory(String directory)
   {
      workingDir_.setText(directory);
      // The toolbar may shorten the path; the tooltip shows all of it
      workingDir_.setTitle(directory);
   }

   public void focus()
   {
      shell_.getDisplay().focus();
   }

   @Override
   public boolean isInputFocused()
   {
      return shell_ != null && shell_.getDisplay().getInputEditorDisplay().isFocused();
   }

   public void setIsTabPanel(boolean isTabPanel)
   {
      // only playing aria-tabpanel role when the console pane
      // has tabs (e.g. at least one other pane is being shown, such as Terminal)
      if (isTabPanel)
      {
         Roles.getTabpanelRole().set(this.getElement());
         Roles.getTabpanelRole().setAriaLabelProperty(this.getElement(), constants_.consoleLabel());
      }
      else
      {
         this.getElement().removeAttribute("role");
         this.getElement().removeAttribute("aria-label");
      }
   }

   @Override
   public void ensureCursorVisible()
   {
      shell_.getDisplay().ensureInputVisible();
   }

   @Override
   public IsWidget getConsoleInterruptButton()
   {
      return consoleInterruptButton_;
   }

   @Override
   public IsWidget getConsoleClearButton()
   {
      return consoleClearButton_;
   }

   @Override
   public IsWidget getProfilerInterruptButton()
   {
      return profilerInterruptButton_;
   }

   @Override
   public void onSerializationEvent(SessionSerializationEvent event) {
      int eventType = event.getAction().getType();
      switch (eventType) {
         case SessionSerializationAction.SUSPEND_SESSION:
            consoleSuspendBlockedIcon_.setVisible(false);
            consoleSuspendedIcon_.setVisible(true);
            break;
         case SessionSerializationAction.RESUME_SESSION:
            consoleSuspendBlockedIcon_.setVisible(false);
            consoleSuspendedIcon_.setVisible(false);
            break;
      }
   }

   @Override
   public void onSuspendedBlockedEvent(SessionSuspendBlockedEvent event) {
      consoleSuspendBlockedIcon_.setVisible(event.isBlocked());
      consoleSuspendBlockedIcon_.setTitle(event.getMsg());
      consoleSuspendBlockedIcon_.setAltText(event.getMsg());
   }

   public int getCharacterWidth()
   {
      // the shell is created alongside the pane's widget; a measurement can
      // be requested before then (e.g. a font-size change during startup),
      // and 0 means "no valid measurement yet" to consumers
      if (shell_ == null)
         return 0;

      return shell_.getDisplay().getCharacterWidth();
   }

   @Override
   protected Toolbar createMainToolbar()
   {
      Toolbar toolbar = new Toolbar(constants_.consoleTabLabel());
      
      toolbar.addLeftWidget(new ConsoleInterpreterVersion(true));
      
      HTML separator = new HTML("<span aria-hidden=\"true\">&centerdot;</span>");
      separator.addStyleName(ThemeStyles.INSTANCE.toolbarDotSeparator());
      toolbar.addLeftWidget(separator);
      
      ConsoleResources.ConsoleStyles styles = ConsoleResources.INSTANCE.consoleStyles();
      workingDir_ = new Label();
      workingDir_.setStyleName(ThemeStyles.INSTANCE.subtitle());
      workingDir_.addStyleName(styles.workingDir());

      // A long path shortens so the buttons after it stay in view
      FlowPanel workingDirPanel = new FlowPanel();
      workingDirPanel.addStyleName(styles.workingDirPanel());
      workingDirPanel.add(workingDir_);
      workingDirPanel.add(commands_.goToWorkingDir().createToolbarButton());
      toolbar.addLeftWidget(workingDirPanel);
      toolbar.setLeftWidgetShrinkable(workingDirPanel);
      
      consoleInterruptButton_ = commands_.interruptR().createToolbarButton();
      consoleClearButton_ = commands_.consoleClear().createToolbarButton();
      consoleClearButton_.addStyleName(ThemeStyles.INSTANCE.consoleClearButton());
      consoleClearButton_.setVisible(true);
      findButton_ = commands_.consoleFind().createToolbarButton();
      profilerInterruptButton_ = ConsoleInterruptProfilerButton.CreateProfilerButton();
      profilerInterruptButton_.setVisible(false);

      consoleSuspendBlockedIcon_ = new ConsoleSuspendBlockedIcon().getSuspendBlocked();
      consoleSuspendBlockedIcon_.setVisible(false);
      consoleSuspendedIcon_ = new ConsoleSuspendBlockedIcon().getSuspended();
      consoleSuspendedIcon_.setTitle(constants_.sessionSuspendedTitle());
      consoleSuspendedIcon_.setAltText(constants_.sessionSuspendedTitle());
      consoleSuspendedIcon_.setVisible(false);

      toolbar.addRightWidget(consoleSuspendedIcon_);
      toolbar.addRightWidget(consoleSuspendBlockedIcon_);
      toolbar.addRightWidget(profilerInterruptButton_);
      toolbar.addRightWidget(consoleInterruptButton_);
      toolbar.addRightWidget(findButton_);
      toolbar.addRightWidget(consoleClearButton_);

      return toolbar;
   }

   @Override
   protected SecondaryToolbar createSecondaryToolbar()
   {
      secondaryToolbar_ = new SecondaryToolbar(true, constants_.consoleTabSecondLabel());

      return secondaryToolbar_;
   }

   @Override
   protected Widget createMainWidget()
   {
      // initialize the debug toolbar--generally this hides it until debug state
      // is entered.
      syncSecondaryToolbar();

      shell_ = consoleProvider_.get();
      shell_.getDisplay().setTextInputAriaLabel(constants_.consoleLabel());

      mainPanel_ = new ConsoleContents();
      mainPanel_.setStyleName(ConsoleResources.INSTANCE.consoleStyles().contents());
      Widget shell = (Widget) shell_.getDisplay();
      shell.addStyleName(ConsoleResources.INSTANCE.consoleStyles().contentsShell());
      mainPanel_.add(shell);
      return mainPanel_;
   }

   @Override
   public void showRenvNotice(boolean severe, String message, String actionLabel, Command onAction,
                              String secondaryActionLabel, Command onSecondaryAction)
   {
      if (renvNotice_ != null)
         renvNotice_.removeFromParent();

      renvNotice_ = new RenvConsoleNotice(severe, message, actionLabel, onAction,
                                         secondaryActionLabel, onSecondaryAction, () ->
      {
         hideRenvNotice();
         focus();
      });
      mainPanel_.insert(renvNotice_, 0);
      mainPanel_.onResize();
      ariaLive_.announce(AriaLiveService.INFO_BAR, message,
                        Timing.DEBOUNCE, severe ? Severity.ALERT : Severity.STATUS);
   }

   @Override
   public void hideRenvNotice()
   {
      if (renvNotice_ == null)
         return;

      renvNotice_.removeFromParent();
      renvNotice_ = null;
      mainPanel_.onResize();
   }

   @Override
   public void onBeforeUnselected()
   {
      shell_.onBeforeUnselected();
   }

   @Override
   public void onBeforeSelected()
   {
      shell_.onBeforeSelected();
   }

   @Override
   public void onSelected()
   {
      shell_.onSelected(focusOnSelected_);
   }

   /**
    * Sets whether selecting the Console tab moves focus to the console input.
    */
   public void setFocusOnSelected(boolean focus)
   {
      focusOnSelected_ = focus;
   }

   @Override
   public void setFocus()
   {
      focus();
   }

   @Override
   public void enterMode(ConsoleMode mode)
   {
      // ignore if this mode is already in the stack
      if (mode_.contains(mode))
         return;

      // add to the node stack
      mode_.add(mode);

      // show the toolbar corresponding to the mode
      syncSecondaryToolbar();

      // if switching into debug mode, sync cursor state too
      if (mode == ConsoleMode.Debug)
      {
         Scheduler.get().scheduleFinally(() -> ensureCursorVisible());
      }
   }

   @Override
   public void leaveMode(ConsoleMode mode)
   {
      ConsoleMode prevMode = mode();

      // the mode may not be at the top of the stack, and at most one mode of
      // each type may be in the stack, so it's safe to just remove all
      // instances of the mode from the queue
      mode_.removeIf((ConsoleMode t) ->
      {
         return t == mode;
      });

      ConsoleMode newMode = mode();

      // this should not happen, but safely ignore it if it does
      if (prevMode == newMode)
         return;

      // clear progress event when exiting job mode
      if (prevMode == ConsoleMode.Job)
         lastProgress_ = null;

      // show the new topmost mode in the stack
      syncSecondaryToolbar();
   }

   @Override
   public ConsoleMode mode()
   {
      if (mode_.isEmpty())
         return ConsoleMode.Normal;
      return mode_.peek();
   }

   @Override
   public void showProgress(LocalJobProgress progress)
   {
      // show progress if we're in progress mode
      if (progress_ != null)
         progress_.showProgress(progress);
      lastProgress_ = progress;
   }
   
   @Override
   public void adaptToLanguage(Language language)
   {
      if (language == Language.R)
      {
         consoleInterruptButton_.setTitle(constants_.interruptRTitle());
      }
      else if (language == Language.PYTHON)
      {
         consoleInterruptButton_.setTitle(constants_.interruptPythonTitle());
      }
      else if (language == Language.JULIA)
      {
         consoleInterruptButton_.setTitle(constants_.interruptJuliaTitle());
      }
   }

   private void syncSecondaryToolbar()
   {      
      // show the toolbar if we're not in normal mode
      setSecondaryToolbarVisible(mode() != ConsoleMode.Normal);

      // clean up toolbar in preparation for switching modes
      secondaryToolbar_.removeAllWidgets();
      progress_ = null;

      switch(mode())
      {
        case Debug:
           initDebugToolbar();
           break;

        case Profiler:
           initProfilerToolbar();
           break;

        case Job:
           initJobToolbar();
           break;

        case Normal:
           // no work necessary here, we won't show the toolbar
           break;
      }
   }

   private void initDebugToolbar()
   {
      secondaryToolbar_.setLabel(constants_.consoleTabDebugLabel());
      secondaryToolbar_.addLeftWidget(commands_.debugStep().createToolbarButton()); 
      if (session_.getSessionInfo().getHaveAdvancedStepCommands())
      {
         secondaryToolbar_.addLeftSeparator();
         secondaryToolbar_.addLeftWidget(commands_.debugStepInto().createToolbarButton());
         secondaryToolbar_.addLeftSeparator();
         secondaryToolbar_.addLeftWidget(commands_.debugFinish().createToolbarButton());
      }
      secondaryToolbar_.addLeftSeparator();
      secondaryToolbar_.addLeftWidget(commands_.debugContinue().createToolbarButton());
      secondaryToolbar_.addLeftSeparator();
      secondaryToolbar_.addLeftWidget(commands_.debugStop().createToolbarButton());
   }

   private void initProfilerToolbar()
   {
      secondaryToolbar_.setLabel(constants_.consoleTabProfilerLabel());
      secondaryToolbar_.addLeftWidget(commands_.stopProfiler().createToolbarButton()); 
   }

   private void initJobToolbar()
   {
      progress_ = progressProvider_.get();
      secondaryToolbar_.setLabel(constants_.consoleJobProgress());
      secondaryToolbar_.addLeftWidget(progress_.asWidget());
      secondaryToolbar_.setLeftWidgetWidth(progress_.asWidget(), "100%");

      if (lastProgress_ != null)
         showProgress(lastProgress_);
   }

   // Let the notice wrap naturally, while forwarding the parent's resize
   // notifications to the console editor after layout has been updated.
   private class ConsoleContents extends FlowPanel implements RequiresResize, ProvidesResize
   {
      @Override
      public void onResize()
      {
         if (shell_.getDisplay() instanceof RequiresResize)
            ((RequiresResize) shell_.getDisplay()).onResize();
      }
   }

   private Provider<Shell> consoleProvider_;
   private Provider<JobProgressPresenter> progressProvider_;
   JobProgressPresenter progress_;
   LocalJobProgress lastProgress_;
   private final Commands commands_;
   private Shell shell_;
   private boolean focusOnSelected_ = true;
   private ConsoleContents mainPanel_;
   private RenvConsoleNotice renvNotice_;
   private final AriaLiveService ariaLive_;
   private Session session_;
   private Label workingDir_;
   private ToolbarButton consoleInterruptButton_;
   private ToolbarButton consoleClearButton_;
   private ToolbarButton findButton_;
   private Image profilerInterruptButton_;
   private Image consoleSuspendBlockedIcon_;
   private Image consoleSuspendedIcon_;
   private Stack<ConsoleMode> mode_;
   private SecondaryToolbar secondaryToolbar_;
   private static final ConsoleConstants constants_ = GWT.create(ConsoleConstants.class);
}
