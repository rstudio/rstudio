/*
 * ChatPresenter.java
 *
 * Copyright (C) 2025 by Posit Software, PBC
 *
 * This program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */
package org.rstudio.studio.client.workbench.views.chat;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.Point;
import org.rstudio.core.client.Size;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.dom.Clipboard;
import org.rstudio.core.client.dom.WindowCloseMonitor;
import org.rstudio.core.client.dom.WindowEx;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.RestartStatusEvent;
import org.rstudio.studio.client.application.events.SessionSerializationEvent;
import org.rstudio.studio.client.application.model.SessionSerializationAction;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.satellite.SatelliteManager;
import org.rstudio.studio.client.common.satellite.events.SatelliteClosedEvent;
import org.rstudio.studio.client.common.satellite.model.SatelliteWindowGeometry;
import org.rstudio.studio.client.projects.ui.prefs.events.ProjectOptionsChangedEvent;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidServerRequestCallback;
import org.rstudio.studio.client.workbench.WorkbenchView;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.events.LastChanceSaveEvent;
import org.rstudio.studio.client.workbench.model.ClientState;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.helper.JSObjectStateValue;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.ui.PaneManager;
import org.rstudio.studio.client.workbench.views.BasePresenter;
import org.rstudio.studio.client.workbench.views.chat.events.ChatBackendExitEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatConsoleWaitEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatCheckForUpdatesEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatComposerTextEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatPaneActiveEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatReturnToMainEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatSatelliteActionEvent;
import org.rstudio.studio.client.workbench.views.chat.events.ChatSuspendedNoticeEvent;
import org.rstudio.studio.client.workbench.views.chat.model.ChatSatelliteParams;
import org.rstudio.studio.client.workbench.views.chat.server.ChatServerOperations;
import org.rstudio.studio.client.workbench.views.console.events.ConsolePromptEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleReadCompletedEvent;

import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.RepeatingCommand;
import com.google.gwt.http.client.URL;
import com.google.gwt.user.client.Command;
import com.google.inject.Inject;

public class ChatPresenter extends BasePresenter
   implements ConsolePromptEvent.Handler,
              ConsoleReadCompletedEvent.Handler,
              SatelliteClosedEvent.Handler,
              ChatReturnToMainEvent.Handler,
              ChatSatelliteActionEvent.Handler
{
   public interface Binder extends CommandBinder<Commands, ChatPresenter>
   {
   }

   public interface Display extends WorkbenchView
   {
      enum Status
      {
         STARTING,
         RESTARTING,
         NOT_INSTALLED,
         ERROR,
         READY,
         ASSISTANT_NOT_SELECTED
      }

      interface Observer
      {
         void onPaneReady();
         void onRestartBackend();
         void onRetryManifest();
         void onActivateChat();
         void onReturnChatToMain();
         void onIframeError(String message);
         void onIframeWarning(String message);
         void onIframeConnected();
      }

      interface UpdateObserver
      {
         void onUpdateNow();
         void onRemindLater();
         void onRetryUpdate();
      }

      void setObserver(Observer observer);
      void setUpdateObserver(UpdateObserver observer);
      void setStatus(Status status);
      void showError(String errorMessage);
      void loadUrl(String url);

      /**
       * @return The window of the frame showing the chat; null if it has none.
       */
      WindowEx getFrameWindow();
      void showNotInstalledWithInstall(String newVersion,
                                       boolean additionalProvidersAvailable);
      void showUpdateAvailableWithVersions(String currentVersion, String newVersion,
                                            boolean isDowngrade);
      void showUpdatingStatus();
      void showUpdateComplete();
      void showUpdateError(String errorMessage);
      void showUpdateCheckFailure();
      void hideUpdateNotification();
      void hideErrorNotification();
      void showCrashedMessage(int exitCode);
      void showSuspendedMessage(String notice);
      void showIncompatibleVersion();
      void showUnsupportedVersionUpgradeRequired(String currentVersion, String newVersion);
      void showUnsupportedVersionNoUpdate(String currentVersion);
      void showUnsupportedProtocol();
      void showManifestUnavailable(String errorMessage);
      void showInstallationManagedNotInstalled();
      void showConnectionLostNotification(String message);
      // The backend the page in the frame connects to is about to stop; its
      // reconnect failures are expected until the page is replaced
      void expectFrameDisconnect();
      void hideConnectionLostNotification();
      void showReadlineNotification();
      void hideReadlineNotification();
      void showConsoleWaitNotification(boolean shinyApp);
      void hideConsoleWaitNotification();

      void showPoppedOutPlaceholder();
      void hidePoppedOutPlaceholder();

      String getNotInstalledWithInstallHTML(String newVersion,
                                            boolean additionalProvidersAvailable);
      String getUpdateAvailableWithVersionsHTML(
         String currentVersion, String newVersion, boolean isDowngrade);
      String getMessageHTML(String message);
      String getIncompatibleVersionHTML();
      String getUnsupportedVersionUpgradeHTML(
         String currentVersion, String newVersion);
      String getUnsupportedVersionNoUpdateHTML(String currentVersion);
      String getUnsupportedProtocolHTML();
      String getManifestUnavailableHTML(String errorMessage);
      String getInstallationManagedNotInstalledHTML();
      String getErrorHTML(String errorMessage);
   }

   public static class Chat
   {
      public Chat()
      {
      }
   }

   @Inject
   protected ChatPresenter(
      Display display,
      EventBus events,
      Commands commands,
      Binder binder,
      ChatServerOperations server,
      PaiUtil paiUtil,
      UserPrefs prefs,
      SatelliteManager satelliteManager,
      PaneManager paneManager,
      Session session,
      GlobalDisplay globalDisplay)
   {
      super(display);
      binder.bind(commands, this);
      display_ = display;
      events_ = events;
      commands_ = commands;
      server_ = server;
      paiUtil_ = paiUtil;
      prefs_ = prefs;
      installManager_ = new PositAiInstallManager();
      lastEffectiveChatProvider_ = paiUtil_.getConfiguredChatProvider();
      satelliteManager_ = satelliteManager;
      paneManager_ = paneManager;
      globalDisplay_ = globalDisplay;

      // Set up observer
      display_.setObserver(new Display.Observer()
      {
         @Override
         public void onPaneReady()
         {
            if (poppedOut_)
            {
               if (cachedUrl_ != null)
               {
                  // Satellite already open — show placeholder now that
                  // the pane is in the DOM.
                  display_.showPoppedOutPlaceholder();
                  display_.setStatus(Display.Status.READY);
               }
               // else: backend still starting from eager init — let it
               // finish; initializing_ guard prevents re-entry
               return;
            }
            initializeChat();
         }

         @Override
         public void onRestartBackend()
         {
            restartBackend();
         }

         @Override
         public void onRetryManifest()
         {
            if (initializing_)
               return;
            initializing_ = true;
            checkForUpdates(true);
         }

         @Override
         public void onActivateChat()
         {
            ChatPresenter.this.onActivateChat();
         }

         @Override
         public void onReturnChatToMain()
         {
            returnChatToMain();
         }

         @Override
         public void onIframeError(String message)
         {
            Debug.log("Chat iframe error: " + message);
            display_.showConnectionLostNotification(message);
         }

         @Override
         public void onIframeWarning(String message)
         {
            Debug.log("Chat iframe warning: " + message);
         }

         @Override
         public void onIframeConnected()
         {
            display_.hideConnectionLostNotification();
         }
      });

      // Set up update observer
      display_.setUpdateObserver(new Display.UpdateObserver()
      {
         @Override
         public void onUpdateNow()
         {
            installUpdate();
         }

         @Override
         public void onRemindLater()
         {
            display_.hideUpdateNotification();
            // User wants to use current version - start backend now
            startBackend();
         }

         @Override
         public void onRetryUpdate()
         {
            installUpdate();
         }
      });

      // Listen for console prompt events (to detect when R is waiting for input)
      events_.addHandler(ConsolePromptEvent.TYPE, this);

      // Listen for console read completion (to dismiss notification after readline)
      events_.addHandler(ConsoleReadCompletedEvent.TYPE, this);

      // Listen for the agent's code waiting on the user's code in the Console,
      // then fetch the current state, which may have been sent before this
      // presenter loaded
      events_.addHandler(ChatConsoleWaitEvent.TYPE, (ChatConsoleWaitEvent event) ->
         showConsoleWait(event.getWaiting(), event.getShinyApp()));
      server_.chatGetConsoleWait(new ServerRequestCallback<ChatConsoleWaitEvent.Data>()
      {
         @Override
         public void onResponseReceived(ChatConsoleWaitEvent.Data data)
         {
            showConsoleWait(data.getWaiting(), data.getShinyApp());
         }

         @Override
         public void onError(ServerError error)
         {
            Debug.logError(error);
         }
      });

      // Listen for backend exit events (crashes)
      events_.addHandler(ChatBackendExitEvent.TYPE, new ChatBackendExitEvent.Handler()
      {
         @Override
         public void onChatBackendExit(ChatBackendExitEvent event)
         {
            display_.hideReadlineNotification();
            showConsoleWait(false, false);
            if (event.getCrashed())
            {
               cachedUrl_ = null;
               if (poppedOut_)
               {
                  updateSavedGeometry();
                  satelliteManager_.closeSatelliteWindow(ChatSatellite.NAME);
               }
               display_.showCrashedMessage(event.getExitCode());
               setAutomationChatState("crashed", true);
            }
         }
      });

      // Listen for Posit Assistant-initiated update checks (ui/checkForUpdates
      // JSON-RPC request). Runs the same modal flow as the Help menu command.
      events_.addHandler(ChatCheckForUpdatesEvent.TYPE, (ChatCheckForUpdatesEvent event) ->
         onCheckForPositAssistantUpdates());

      // Listen for session suspension/resume events
      events_.addHandler(SessionSerializationEvent.TYPE, new SessionSerializationEvent.Handler()
      {
         @Override
         public void onSessionSerialization(SessionSerializationEvent event)
         {
            int action = event.getAction().getType();
            if (action == SessionSerializationAction.SUSPEND_SESSION)
            {
               backendPollGeneration_++; // invalidate existing poll callbacks
               display_.hideReadlineNotification();
               showConsoleWait(false, false);

               // Keep the bounds in case the window is closed while suspended,
               // without dirtying client state: pushing it would resume the session
               if (poppedOut_)
                  captureSavedGeometry();

               // Only dim the chat UI if Posit Assistant was actually loaded and
               // running. If chat was never initialized (e.g., sidebar hidden at
               // startup) or another provider is selected, nothing will reconnect.
               if (cachedUrl_ != null && paiUtil_.isChatProviderPosit())
               {
                  String notice = restartingR_
                     ? constants_.chatRestartingRNotice()
                     : constants_.chatSessionSuspendedNotice();
                  display_.showSuspendedMessage(notice);
                  if (poppedOut_)
                     showSuspendedNoticeInSatellite(notice);
               }
            }
            else if (action == SessionSerializationAction.RESUME_SESSION)
            {
               backendPollGeneration_++; // new lifecycle generation

               // Persist the geometry now; suspend only captures it, since
               // pushing dirty client state to a suspended session resumes it.
               if (poppedOut_)
                  updateSavedGeometry();

               // Any pre-suspend initialization is stale — the server process
               // restarted, so all in-flight RPCs are dead. Reset the guard.
               boolean wasInitializing = initializing_;
               initializing_ = false;

               if (cachedUrl_ == null)
               {
                  // If startup was in progress pre-suspend (URL not cached
                  // yet), the generation bump killed the old poll chain.
                  // Re-trigger full initialization so the user isn't stuck
                  // on a "Starting..." screen. If chat was never started
                  // (e.g. sidebar hidden), wasInitializing is false and
                  // normal onPaneReady initialization handles first startup.
                  if (wasInitializing)
                  {
                     initializeChat();
                  }
                  return;
               }

               // Don't poll for backend if Posit Assistant isn't selected as chat provider
               if (!paiUtil_.isChatProviderPosit())
               {
                  display_.setStatus(Display.Status.ASSISTANT_NOT_SELECTED);
                  return;
               }

               initializing_ = true;
               pollForBackendUrl();
            }
         }
      });

      // Restart R stops the backend whether or not SUSPEND_SESSION reaches
      // the client (Desktop doesn't wait to deliver it). If the restart fails,
      // the expectation lasts until the page is next replaced.
      events_.addHandler(RestartStatusEvent.TYPE, (RestartStatusEvent event) ->
      {
         restartingR_ = event.getStatus() == RestartStatusEvent.RESTART_INITIATED;
         if (restartingR_)
            display_.expectFrameDisconnect();
      });

      // Listen for satellite closed events
      events_.addHandler(SatelliteClosedEvent.TYPE, this);

      // Track when the application is quitting so we don't reset poppedOut_
      // during shutdown. LastChanceSaveEvent fires early in the GWT quit flow,
      // before any windows close, so this flag is set regardless of which
      // window had focus when the user pressed Cmd+Q.
      events_.addHandler(LastChanceSaveEvent.TYPE,
         (LastChanceSaveEvent event) -> windowsClosing_ = true);

      // Listen for chat return-to-main events from satellite
      events_.addHandler(ChatReturnToMainEvent.TYPE, this);

      // Listen for satellite iframe action events (button clicks in
      // install/update/error views)
      events_.addHandler(ChatSatelliteActionEvent.TYPE, this);

      // Listen for chat provider preference changes (global setting)
      prefs_.chatProvider().addValueChangeHandler((event) ->
      {
         onChatProviderChanged();
      });

      // Listen for project options changes (project-level setting).
      // Explicitly update PaiUtil's cache before reading the provider so
      // we don't depend on EventBus handler registration order.
      events_.addHandler(ProjectOptionsChangedEvent.TYPE, (event) ->
      {
         paiUtil_.updateProjectOptions(event.getData().getAssistantOptions());
         onChatProviderChanged();
      });

      // Persist pop-out state and satellite geometry across sessions
      new JSObjectStateValue(
         "chat-window",
         "chatSatelliteState",
         ClientState.PROJECT_PERSISTENT,
         session.getSessionInfo().getClientState(),
         false)
      {
         @Override
         protected void onInit(JsObject value)
         {
            if (value != null)
            {
               poppedOut_ = Boolean.TRUE.equals(value.getBoolean("poppedOut"));
               if (value.hasKey("geometry"))
                  savedGeometry_ = value.getObject("geometry").cast();

               // Eagerly start the backend when popped out — the normal
               // trigger (the onPaneReady callback) won't fire if the
               // sidebar is hidden.
               if (poppedOut_)
               {
                  commands_.popOutChat().setEnabled(false);
                  Scheduler.get().scheduleDeferred(() -> initializeChat());
               }
            }
         }

         @Override
         protected JsObject getValue()
         {
            // Capture live geometry from the satellite window if it's open
            if (poppedOut_)
               updateSavedGeometry();

            stateDirty_ = false;

            JsObject state = JsObject.createJsObject();
            state.setBoolean("poppedOut", poppedOut_);
            if (savedGeometry_ != null)
               state.setObject("geometry", savedGeometry_);
            return state;
         }

         @Override
         protected boolean hasChanged()
         {
            return stateDirty_;
         }
      };
   }

   // When the console prompt fires while R is busy (i.e. executing code rather
   // than at the top-level REPL), it means something mid-execution is requesting
   // user input (e.g. readline, browser, scan). Show a notification so the user
   // knows to respond in the Console.
   //
   // NOTE: This intentionally triggers for all mid-execution prompts, not just
   // AI-initiated ones. A browser() or readline() call is worth surfacing even
   // if it wasn't triggered by the assistant, since the user may need to act.
   //
   // TODO: When Posit Assistant gains support for handling input requests
   // directly, we should signal the assistant here instead of (or in
   // addition to) showing a passive notification.
   // https://github.com/posit-dev/databot/issues/770
   @Override
   public void onConsolePrompt(ConsolePromptEvent event)
   {
      if (event.getPrompt().getBusy())
         display_.showReadlineNotification();
      else
         display_.hideReadlineNotification();
   }

   private void showConsoleWait(boolean waiting, boolean shinyApp)
   {
      consoleWaiting_ = waiting;
      consoleWaitShinyApp_ = shinyApp;
      if (waiting)
         display_.showConsoleWaitNotification(shinyApp);
      else
         display_.hideConsoleWaitNotification();

      if (poppedOut_)
         sendConsoleWaitToSatellite();
   }

   private void sendConsoleWaitToSatellite()
   {
      WindowEx window = satelliteManager_.getSatelliteWindowObject(ChatSatellite.NAME);
      if (window != null)
      {
         events_.fireEventToSatellite(
            new ChatConsoleWaitEvent(consoleWaiting_, consoleWaitShinyApp_), window);
      }
   }

   // When console input is received for a sub-prompt (readline, scan, etc.),
   // dismiss the notification immediately rather than waiting for R to return
   // to the top-level REPL. Browser prompts are not handled here because they
   // add to history; they are dismissed by onConsolePrompt() instead.
   @Override
   public void onConsoleReadCompleted(ConsoleReadCompletedEvent event)
   {
      if (!event.getHistory())
         display_.hideReadlineNotification();
   }

   @Override
   public void onSatelliteClosed(SatelliteClosedEvent event)
   {
      if (!ChatSatellite.NAME.equals(event.getName()) || !poppedOut_)
         return;

      // On Chrome, the satellite window is reloaded via window.open(url,
      // name) (see WebWindowOpener.doOpenWindow) instead of reactivated
      // in-place. The old content's pagehide handler fires a spurious
      // SatelliteClosedEvent even though the window is still open. Use
      // WindowCloseMonitor to poll the window and distinguish a real close
      // from a reload — the same pattern used by SourceWindowManager,
      // ShinyApplication, and PlumberAPI.
      //
      // The windowsClosing_ guard is still necessary: during Cmd+Q the
      // satellite closes for real and the callback fires, but
      // returnChatToMain() must be suppressed because the application is
      // shutting down (LastChanceSaveEvent sets windowsClosing_ early in
      // the quit flow).
      WindowCloseMonitor.monitorSatelliteClosure(
         ChatSatellite.NAME,
         () -> {
            if (!windowsClosing_)
               returnChatToMain();
            else
               events_.fireEvent(new ChatPaneActiveEvent(false));
         },
         null);
   }

   @Override
   public void onChatReturnToMain(ChatReturnToMainEvent event)
   {
      returnChatToMain();
   }

   @Override
   public void onChatSatelliteAction(ChatSatelliteActionEvent event)
   {
      String action = event.getAction();
      switch (action)
      {
         case "install-now":
            installUpdate();
            break;
         case "remind-later":
            display_.hideUpdateNotification();
            startBackend();
            break;
         case "restart-backend":
            restartBackend();
            break;
         case "open-global-options":
            commands_.showAssistantOptions().execute();
            break;
         case "console-wait-state":
            // The popped-out window asks once it can show the notice
            sendConsoleWaitToSatellite();
            break;
         case "interrupt-r":
            commands_.interruptR().execute();
            break;
         case "retry-manifest":
            if (initializing_)
               break;
            initializing_ = true;
            checkForUpdates(true);
            break;
         default:
            Debug.log("Unrecognized chat satellite action: " + action);
            break;
      }
   }

   @Handler
   void onPopOutChat()
   {
      if (poppedOut_)
      {
         return;
      }

      poppedOut_ = true;
      stateDirty_ = true;
      commands_.popOutChat().setEnabled(false);
      display_.showPoppedOutPlaceholder();
      events_.fireEvent(new ChatPaneActiveEvent(true));

      if (cachedUrl_ != null)
      {
         // Backend already running — open satellite immediately
         openChatSatellite(ChatSatelliteParams.create(
            cachedUrl_, cachedAuthToken_, true));

         paneManager_.hideSidebarIfOnlyChatTab();
      }
      else
      {
         // Backend not initialized (e.g. sidebar was hidden at startup).
         // Start initialization; loadChatUI() will open the satellite
         // because poppedOut_ is already true.
         initializeChat();

         // If still popped out after synchronous init checks, open the
         // satellite with a "checking" message so the user sees something
         // while the async update check runs.
         if (poppedOut_)
         {
            showHtmlInSatellite(display_.getMessageHTML(
               constants_.checkingInstallationMessage()));
            paneManager_.hideSidebarIfOnlyChatTab();
         }
      }
   }

   @Handler
   void onReturnChatToMain()
   {
      returnChatToMain();
   }

   // No @Handler: bound via ChatTab.Shim so the command works before the
   // presenter is delay-loaded. Also invoked when Posit Assistant sends a
   // ui/checkForUpdates JSON-RPC request (see ChatCheckForUpdatesEvent).
   //
   // Unlike the startup flow (checkForUpdates), every completed check ends in a
   // modal result dialog and this never starts or restarts the backend on its
   // own -- it only offers to update when an update is available.
   void onCheckForPositAssistantUpdates()
   {
      if (updateCheckInProgress_)
         return;

      // Set the guard only after the progress indicator is up, so a failure
      // creating it can't leave the command permanently disabled.
      final Command dismissProgress =
         globalDisplay_.showProgress(constants_.chatCheckingForUpdates());
      updateCheckInProgress_ = true;

      try
      {
         installManager_.checkForUpdates(true, new PositAiInstallManager.UpdateCheckCallback()
         {
            @Override
            public void onNoUpdateAvailable(String currentVersion,
                                            boolean reinstallAvailable)
            {
               finishUpdateCheck(dismissProgress);
               if (reinstallAvailable)
                  promptToReinstall(currentVersion);
               else
                  globalDisplay_.showMessage(
                     GlobalDisplay.MSG_INFO,
                     constants_.chatCheckForUpdatesCaption(),
                     constants_.chatNoUpdateAvailableMessage());
            }

            @Override
            public void onUpdateAvailable(String currentVersion, String newVersion,
                                          boolean isInitialInstall, boolean isDowngrade,
                                          boolean additionalProvidersAvailable)
            {
               finishUpdateCheck(dismissProgress);
               if (isInitialInstall)
               {
                  promptToInstallUpdate(
                     constants_.chatCheckForUpdatesCaption(),
                     constants_.chatInstallAvailableConfirmMessage(newVersion),
                     constants_.chatInstallButton());
               }
               else if (isDowngrade)
               {
                  // The recommended version is older than what's installed; make
                  // the downgrade explicit rather than presenting it as an update.
                  promptToInstallUpdate(
                     constants_.chatDowngradeAvailableTitle(),
                     constants_.chatDowngradeAvailableMessage(currentVersion, newVersion),
                     constants_.chatInstallVersionButton(newVersion));
               }
               else
               {
                  promptToInstallUpdate(
                     constants_.chatCheckForUpdatesCaption(),
                     constants_.chatUpdateAvailableConfirmMessage(currentVersion, newVersion),
                     constants_.chatUpdateButton());
               }
            }

            @Override
            public void onUnsupportedVersionUpgradeRequired(
                String currentVersion, String newVersion, boolean isDowngrade)
            {
               finishUpdateCheck(dismissProgress);
               if (isDowngrade)
               {
                  // Installed version is unsupported and the recommended version is
                  // older: warn about the downgrade while still explaining why the
                  // change is required.
                  promptToInstallUpdate(
                     constants_.chatDowngradeAvailableTitle(),
                     constants_.chatUnsupportedVersionDowngradeConfirmMessage(currentVersion, newVersion),
                     constants_.chatInstallVersionButton(newVersion));
               }
               else
               {
                  promptToInstallUpdate(
                     constants_.chatCheckForUpdatesCaption(),
                     constants_.chatUnsupportedVersionUpdateConfirmMessage(currentVersion, newVersion),
                     constants_.chatUpdateButton());
               }
            }

            @Override
            public void onIncompatibleVersion()
            {
               finishUpdateCheck(dismissProgress);
               showRStudioUpdateRequired(constants_.chatIncompatibleVersion());
            }

            @Override
            public void onUnsupportedVersionNoUpdate(String currentVersion)
            {
               finishUpdateCheck(dismissProgress);
               showRStudioUpdateRequired(
                  constants_.chatUnsupportedVersionNoUpdateMessage(currentVersion));
            }

            @Override
            public void onUnsupportedProtocol()
            {
               finishUpdateCheck(dismissProgress);
               showRStudioUpdateRequired(constants_.chatUnsupportedProtocolMessage());
            }

            @Override
            public void onInstallationManaged(boolean installed)
            {
               // Reachable only defensively: the command is hidden and the
               // assistant's ui/checkForUpdates capability is withdrawn when
               // installation is administrator-managed.
               finishUpdateCheck(dismissProgress);
               globalDisplay_.showMessage(
                  GlobalDisplay.MSG_INFO,
                  constants_.chatCheckForUpdatesCaption(),
                  installed
                     ? constants_.chatInstallationManagedMessage()
                     : constants_.chatInstallationManagedNotInstalledMessage());
            }

            @Override
            public void onManifestUnavailable(String errorMessage)
            {
               finishUpdateCheck(dismissProgress);
               Debug.log("Posit Assistant manifest unavailable: " + errorMessage);
               globalDisplay_.showErrorMessage(
                  constants_.chatCheckForUpdatesCaption(),
                  appendDetail(constants_.chatManifestUnavailableMessage(), errorMessage));
            }

            @Override
            public void onCheckFailed(String errorMessage)
            {
               finishUpdateCheck(dismissProgress);
               Debug.log("Posit Assistant update check failed: " + errorMessage);
               // Always show a framed, non-empty message: the backend error can
               // be empty or null (transport failures), which showErrorMessage
               // would otherwise render as an empty (or throwing) dialog.
               globalDisplay_.showErrorMessage(
                  constants_.chatCheckForUpdatesCaption(),
                  appendDetail(constants_.chatCheckFailedMessage(), errorMessage));
            }
         });
      }
      catch (Exception e)
      {
         // Defensive: a synchronous failure while dispatching the check must not
         // leave the progress indicator up or the guard stuck -- that would make
         // the command a silent no-op for the rest of the session.
         Debug.logException(e);
         finishUpdateCheck(dismissProgress);
         globalDisplay_.showErrorMessage(
            constants_.chatCheckForUpdatesCaption(),
            constants_.chatCheckFailedMessage());
      }
   }

   // Appends an optional backend detail to a base message when the detail is
   // non-empty, so error dialogs always have a meaningful body.
   private String appendDetail(String base, String detail)
   {
      if (detail == null || detail.isEmpty())
         return base;
      return base + "\n\n" + detail;
   }

   private void finishUpdateCheck(Command dismissProgress)
   {
      // Clear the guard first so a failure while dismissing the progress
      // indicator can't leave the command permanently disabled.
      updateCheckInProgress_ = false;
      if (dismissProgress != null)
         dismissProgress.execute();
   }

   // An update (or initial install) is available -- offer to install it.
   // Accepting reuses the existing install engine, which installs the new
   // version beside the running one, then stops the backend and agent so
   // they pick it up; the client then restarts the backend
   // (onInstallComplete -> initializeChat), preserving the in-progress
   // conversation via the existing resume mechanism.
   private void promptToInstallUpdate(String caption, String message, String confirmLabel)
   {
      // chat_install_update is also refused when the administrator manages the
      // installation. Nothing the user can do resolves that, so state it and
      // stop rather than offering an install that would fail.
      if (!paiUtil_.isPositAssistantInstallationEnabled())
      {
         globalDisplay_.showMessage(
            GlobalDisplay.MSG_INFO,
            constants_.chatCheckForUpdatesCaption(),
            constants_.chatInstallationManagedMessage());
         return;
      }

      // chat_install_update is refused unless Posit Assistant is selected as the
      // chat provider or assistant (isPositAssistantWanted). Offering an install
      // that would fail is confusing, so direct the user to select it instead.
      if (!paiUtil_.isPositAssistantWanted())
      {
         globalDisplay_.showMessage(
            GlobalDisplay.MSG_INFO,
            constants_.chatCheckForUpdatesCaption(),
            constants_.chatAssistantNotEnabledMessage());
         return;
      }

      globalDisplay_.showYesNoMessage(
         GlobalDisplay.MSG_QUESTION,
         caption,
         message,
         false,                          // no separate Cancel; No is the decline
         () -> {                         // yes: perform the update
            // installUpdate() renders progress/result feedback in the chat pane,
            // so surface it. When Posit Assistant is completions-only (not the
            // chat provider) the pane also shows a "not selected" screen once the
            // post-install restart bails -- acceptable, and better than silent
            // install feedback in a hidden pane.
            onActivateChat();
            installUpdate();
         },
         () -> {},                       // no: dismiss
         null,                           // cancel operation (unused)
         confirmLabel,
         constants_.chatCancelButton(),
         true);                          // confirm is the default button
   }

   // The installed version is current. Reinstalling is the recovery for an
   // install that verifies but misbehaves, so it is offered here, beside the
   // up-to-date report, rather than as its own command. The backend refuses
   // the install unless Posit Assistant is selected, so only the report is
   // shown then. (Managed installations never get here: dispatchUpdateCheck
   // routes them to onInstallationManaged.)
   private void promptToReinstall(String currentVersion)
   {
      if (!paiUtil_.isPositAssistantWanted())
      {
         globalDisplay_.showMessage(
            GlobalDisplay.MSG_INFO,
            constants_.chatCheckForUpdatesCaption(),
            constants_.chatNoUpdateAvailableMessage());
         return;
      }

      globalDisplay_.showYesNoMessage(
         GlobalDisplay.MSG_INFO,
         constants_.chatCheckForUpdatesCaption(),
         constants_.chatNoUpdateReinstallMessage(currentVersion),
         false,                          // no separate Cancel; OK is the decline
         () -> {                         // yes: reinstall
            onActivateChat();
            installUpdate(true);
         },
         () -> {},                       // OK: dismiss
         null,                           // cancel operation (unused)
         constants_.chatReinstallButton(),
         constants_.chatOkButton(),
         false);                         // OK is the default button
   }

   // A newer Posit Assistant needs a newer RStudio (protocol mismatch or no
   // compatible build). Informational only -- no action from this dialog.
   private void showRStudioUpdateRequired(String message)
   {
      globalDisplay_.showMessage(
         GlobalDisplay.MSG_WARNING,
         constants_.chatCheckForUpdatesCaption(),
         message);
   }

   // No @Handler: bound via ChatTab.Shim so the command works before the
   // presenter is delay-loaded (e.g. sidebar hidden at startup).
   void onActivateChat()
   {
      if (poppedOut_)
      {
         satelliteManager_.activateSatelliteWindow(ChatSatellite.NAME);
      }
      else
      {
         paneManager_.activateTab(PaneManager.Tab.Chat);
      }
   }

   // No @Handler: bound via ChatTab.Shim so the command works before the
   // presenter is delay-loaded.
   void onAssistantPaneToggle()
   {
      if (poppedOut_)
      {
         satelliteManager_.activateSatelliteWindow(ChatSatellite.NAME);
      }
      else if (paneManager_.isChatActivatedInSidebar())
      {
         // Chat is visible and selected in the sidebar — dismiss it.
         // Call PaneManager directly rather than executing the toggleSidebar
         // command, to avoid GWT $entry() re-entrancy when this method runs
         // inside a delay-load callback (causes Firefox assertion errors).
         paneManager_.setSidebarPref(false);
      }
      else
      {
         // Chat is not active — activate/focus it (works for sidebar,
         // quadrant, and hidden tab set cases).
         paneManager_.activateTab(PaneManager.Tab.Chat);
      }
   }

   // No handler registration here: ChatTab registers its shim, which passes
   // the event on once the presenter has loaded.
   public void onChatComposerText(ChatComposerTextEvent event)
   {
      String text = event.getText();

      AssistantComposer.paste(text, this::chatFrameWindow, pasted ->
      {
         if (!pasted)
            offerComposerTextCopy(text);
      });
   }

   private WindowEx chatFrameWindow()
   {
      if (!poppedOut_)
         return display_.getFrameWindow();

      WindowEx satellite = satelliteManager_.getSatelliteWindowObject(ChatSatellite.NAME);
      if (satellite == null)
         return null;

      return frameWindowIn(satellite, ElementIds.getElementId(ElementIds.CHAT_SATELLITE_FRAME));
   }

   private static native WindowEx frameWindowIn(WindowEx window, String frameId) /*-{
      try {
         var frame = window.document.getElementById(frameId);
         return frame ? frame.contentWindow : null;
      } catch (e) {
         // the window is closing
         return null;
      }
   }-*/;

   // The chat input took no text: Posit Assistant is not set up yet, shows
   // something other than a conversation, or marks up its chat input in a
   // way AssistantComposer does not know. The copy waits for a click because
   // browsers only let a page write to the clipboard right after one.
   private void offerComposerTextCopy(String text)
   {
      globalDisplay_.showYesNoMessage(
         GlobalDisplay.MSG_QUESTION,
         constants_.chatTitle(),
         constants_.composerTextCopyMessage(),
         false,
         () ->
         {
            if (Desktop.isDesktop())
               Desktop.getFrame().setClipboardText(text);
            else
               Clipboard.setText(text);
         },
         null,
         null,
         constants_.composerTextCopyButton(),
         constants_.chatCancelButton(),
         true);
   }

   private static final Size DEFAULT_SATELLITE_SIZE = new Size(500, 700);

   /**
    * Opens or reactivates the satellite window with the given parameters,
    * using saved geometry if available.
    */
   private void openChatSatellite(ChatSatelliteParams params)
   {
      Size size = (savedGeometry_ != null)
         ? savedGeometry_.getSize()
         : DEFAULT_SATELLITE_SIZE;
      Point position = (savedGeometry_ != null)
         ? savedGeometry_.getPosition()
         : null;
      boolean adjustSize = (savedGeometry_ == null);
      satelliteManager_.openSatellite(
         ChatSatellite.NAME,
         params,
         size,
         adjustSize,
         position);
   }

   /**
    * Opens or reactivates the satellite window with the given HTML content.
    */
   private void showHtmlInSatellite(String html)
   {
      openChatSatellite(ChatSatelliteParams.createWithHtml(html));
   }

   /**
    * Displays an error in the satellite (as HTML) or the main pane (via
    * display), and resets initialization state.
    */
   private void showErrorMessage(String errorMessage)
   {
      initializing_ = false;
      if (poppedOut_)
      {
         showHtmlInSatellite(display_.getErrorHTML(errorMessage));
      }
      else
      {
         display_.setStatus(Display.Status.ERROR);
         display_.showError(errorMessage);
      }
      setAutomationChatState("error", true);
   }

   /**
    * Displays content in the satellite (as HTML) or the main pane (via the
    * given action), and resets initialization state. Used for non-error
    * informational views (install prompts, version warnings, etc.).
    */
   private void showInDisplayOrSatellite(String satelliteHtml,
                                         Runnable displayAction)
   {
      initializing_ = false;
      if (poppedOut_)
      {
         showHtmlInSatellite(satelliteHtml);
      }
      else
      {
         displayAction.run();
      }
   }

   /**
    * Resets popped-out state when initialization fails before the satellite
    * could be opened (e.g. backend error, provider not selected).
    */
   private void cancelPopOut()
   {
      if (poppedOut_)
      {
         poppedOut_ = false;
         stateDirty_ = true;
         commands_.popOutChat().setEnabled(true);
         display_.hidePoppedOutPlaceholder();
      }
   }

   private void showSuspendedNoticeInSatellite(String notice)
   {
      WindowEx window = satelliteManager_.getSatelliteWindowObject(
         ChatSatellite.NAME);
      if (window != null)
         events_.fireEventToSatellite(new ChatSuspendedNoticeEvent(notice), window);
   }

   private void updateSavedGeometry()
   {
      if (captureSavedGeometry())
         stateDirty_ = true;
   }

   /** Copies the open satellite's bounds into savedGeometry_; false if it's closed. */
   private boolean captureSavedGeometry()
   {
      WindowEx window = satelliteManager_.getSatelliteWindowObject(
         ChatSatellite.NAME);
      if (window == null)
         return false;

      // In desktop mode, use outer dimensions because Electron's
      // setSize() sets the outer window size including title bar.
      // In web mode, use inner dimensions because window.open()
      // width/height set the content area size.
      int width = Desktop.hasDesktopFrame()
         ? window.getOuterWidth()
         : window.getInnerWidth();
      int height = Desktop.hasDesktopFrame()
         ? window.getOuterHeight()
         : window.getInnerHeight();
      savedGeometry_ = SatelliteWindowGeometry.create(
         0,
         window.getScreenX(),
         window.getScreenY(),
         width,
         height);
      return true;
   }

   private void returnChatToMain()
   {
      if (!poppedOut_)
      {
         return;
      }

      updateSavedGeometry();
      poppedOut_ = false;
      stateDirty_ = true;
      commands_.popOutChat().setEnabled(true);
      satelliteManager_.closeSatelliteWindow(ChatSatellite.NAME);
      display_.hidePoppedOutPlaceholder();

      // Reload chat in the main window
      if (cachedUrl_ != null)
      {
         display_.loadUrl(cachedUrl_);
         display_.setStatus(Display.Status.READY);
      }
      else
      {
         // Backend wasn't initialized yet (e.g. pop-out triggered before
         // backend was ready). Re-initialize to load chat in the main pane.
         initializeChat();
      }

      // Ensure the chat pane is visible — handles both sidebar and
      // quadrant configurations correctly
      onActivateChat();

      events_.fireEvent(new ChatPaneActiveEvent(paneManager_.isChatActivatedInSidebar()));
   }

   /**
    * Called when either global chat provider preference or project options change.
    * Re-evaluates whether chat should be enabled based on the effective provider.
    */
   private void onChatProviderChanged()
   {
      String currentProvider = paiUtil_.getConfiguredChatProvider();
      if (StringUtil.equals(currentProvider, lastEffectiveChatProvider_))
         return;
      lastEffectiveChatProvider_ = currentProvider;

      if (paiUtil_.isChatProviderPosit())
      {
         // Prevent concurrent initialization
         if (initializing_)
         {
            return;
         }

         // Posit Assistant is the effective chat provider, initialize chat
         initializing_ = true;
         checkForUpdates();
      }
      else
      {
         // If popped out, close the satellite first
         if (poppedOut_)
         {
            poppedOut_ = false;
            stateDirty_ = true;
            commands_.popOutChat().setEnabled(true);
            satelliteManager_.closeSatelliteWindow(ChatSatellite.NAME);
            display_.hidePoppedOutPlaceholder();
         }

         // Posit Assistant is not the effective chat provider, stop backend and show not-selected message
         initializing_ = false;  // Cancel any ongoing initialization
         stopBackend();
         display_.hideReadlineNotification();
         showConsoleWait(false, false);
         display_.hideUpdateNotification();
         display_.setStatus(Display.Status.ASSISTANT_NOT_SELECTED);
      }
   }

   /**
    * Initialize the Chat pane by checking for updates and starting the backend.
    *
    * This method initiates an async update check. Once the check completes
    * (whether successful or failed), the backend will be started automatically
    * via the checkForUpdates() callback.
    *
    * Flow: initializeChat() -> checkForUpdates() -> startBackend() -> pollForBackendUrl() -> loadChatUI()
    */
   public void initializeChat()
   {
      // Prevent concurrent initialization (e.g., from multiple event sources)
      if (initializing_)
      {
         return;
      }

      // Check if Posit Assistant is selected as chat provider before initializing
      if (!paiUtil_.isChatProviderPosit())
      {
         cancelPopOut();
         display_.setStatus(Display.Status.ASSISTANT_NOT_SELECTED);
         return;
      }

      initializing_ = true;
      checkForUpdates();
   }

   private void startBackend()
   {
      // Re-check preference before starting (guards against provider change
      // during the async update check)
      if (!paiUtil_.isChatProviderPosit())
      {
         initializing_ = false;
         cancelPopOut();
         display_.setStatus(Display.Status.ASSISTANT_NOT_SELECTED);
         setAutomationChatState("assistant-not-selected", true);
         return;
      }

      // Show loading state
      display_.setStatus(Display.Status.STARTING);
      setAutomationChatState("starting", false);

      // Start backend
      server_.chatStartBackend(new ServerRequestCallback<JsObject>()
      {
         @Override
         public void onResponseReceived(JsObject response)
         {
            if (response.getBoolean("success"))
            {
               // Poll for URL
               pollForBackendUrl();
            }
            else
            {
               String error = response.getString("error");
               showErrorMessage(
                  constants_.chatBackendStartFailed(error));
            }
         }

         @Override
         public void onError(ServerError error)
         {
            showErrorMessage(
               constants_.chatBackendStartError(error.getMessage()));
         }
      });
   }

   private void checkForUpdates()
   {
      checkForUpdates(false);
   }

   private void checkForUpdates(boolean forceRecheck)
   {
      installManager_.checkForUpdates(forceRecheck, new PositAiInstallManager.UpdateCheckCallback()
      {
         @Override
         public void onNoUpdateAvailable(String currentVersion,
                                         boolean reinstallAvailable)
         {
            // No update available - start backend normally
            startBackend();
         }

         @Override
         public void onUpdateAvailable(String currentVersion, String newVersion,
                                       boolean isInitialInstall, boolean isDowngrade,
                                       boolean additionalProvidersAvailable)
         {
            // Pausing for user action — do NOT start backend.
            // Backend starts after user clicks "Update/Install Now" and it
            // completes, or after user clicks "Ignore".
            if (isInitialInstall)
            {
               showInDisplayOrSatellite(
                  display_.getNotInstalledWithInstallHTML(
                     newVersion, additionalProvidersAvailable),
                  () -> display_.showNotInstalledWithInstall(
                     newVersion, additionalProvidersAvailable));
               setAutomationChatState("not-installed", true);
            }
            else
            {
               showInDisplayOrSatellite(
                  display_.getUpdateAvailableWithVersionsHTML(
                     currentVersion, newVersion, isDowngrade),
                  () -> display_.showUpdateAvailableWithVersions(
                     currentVersion, newVersion, isDowngrade));
               setAutomationChatState("update-available", true);
            }
         }

         @Override
         public void onIncompatibleVersion()
         {
            showInDisplayOrSatellite(
               display_.getIncompatibleVersionHTML(),
               () -> display_.showIncompatibleVersion());
            setAutomationChatState("incompatible-version", true);
         }

         @Override
         public void onUnsupportedVersionUpgradeRequired(
             String currentVersion, String newVersion, boolean isDowngrade)
         {
            // The chat pane's "Update Required" page is shared between upgrade and
            // downgrade variants. isDowngrade is accepted for signature consistency
            // but not currently reflected in the chat pane copy; the preferences
            // dialog (AssistantPreferencesPane) is where this distinction is shown.
            showInDisplayOrSatellite(
               display_.getUnsupportedVersionUpgradeHTML(
                  currentVersion, newVersion),
               () -> display_.showUnsupportedVersionUpgradeRequired(
                  currentVersion, newVersion));
            setAutomationChatState("version-update-required", true);
         }

         @Override
         public void onUnsupportedVersionNoUpdate(String currentVersion)
         {
            showInDisplayOrSatellite(
               display_.getUnsupportedVersionNoUpdateHTML(currentVersion),
               () -> display_.showUnsupportedVersionNoUpdate(currentVersion));
            setAutomationChatState("version-no-update", true);
         }

         @Override
         public void onUnsupportedProtocol()
         {
            showInDisplayOrSatellite(
               display_.getUnsupportedProtocolHTML(),
               () -> display_.showUnsupportedProtocol());
            setAutomationChatState("unsupported-protocol", true);
         }

         @Override
         public void onInstallationManaged(boolean installed)
         {
            // An administrator-managed installation behaves normally once it
            // resolves -- no update prompt can appear, since managed mode
            // fetches no manifest. With nothing installed there is nothing to
            // offer, so the pane says so rather than showing an install button.
            if (installed)
            {
               startBackend();
               return;
            }

            showInDisplayOrSatellite(
               display_.getInstallationManagedNotInstalledHTML(),
               () -> display_.showInstallationManagedNotInstalled());
            setAutomationChatState("installation-managed", true);
         }

         @Override
         public void onManifestUnavailable(String errorMessage)
         {
            showInDisplayOrSatellite(
               display_.getManifestUnavailableHTML(errorMessage),
               () -> display_.showManifestUnavailable(errorMessage));
            setAutomationChatState("manifest-unavailable", true);
         }

         @Override
         public void onCheckFailed(String errorMessage)
         {
            // Network failure or other error - show message but don't block
            display_.showUpdateCheckFailure();

            // Try to start backend anyway - if nothing is installed, backend will
            // return an error that we handle gracefully. This handles the case where
            // there IS an existing installation but the update check failed due to
            // network issues.
            startBackend();
         }
      });
   }

   private void installUpdate()
   {
      installUpdate(false);
   }

   private void installUpdate(boolean reinstall)
   {
      installManager_.installUpdate(reinstall, new PositAiInstallManager.InstallCallback()
      {
         @Override
         public void onInstallStarted()
         {
            display_.showUpdatingStatus();
            if (poppedOut_)
            {
               showHtmlInSatellite(display_.getMessageHTML(
                  constants_.chatUpdating()));
            }
         }

         @Override
         public void onInstallProgress(String status)
         {
            // Status is shown via showUpdatingStatus(), no additional action needed
         }

         @Override
         public void onInstallComplete()
         {
            // Update complete - restart backend and reload UI
            display_.showUpdateComplete();
            if (poppedOut_)
            {
               showHtmlInSatellite(display_.getMessageHTML(
                  constants_.chatUpdateComplete()));
            }

            // Give user a moment to see the success message
            Scheduler.get().scheduleFixedDelay(new RepeatingCommand()
            {
               @Override
               public boolean execute()
               {
                  // Set flag so we know to hide the notification after reload
                  reloadingAfterUpdate_ = true;
                  initializeChat();
                  return false;
               }
            }, 1000);
         }

         @Override
         public void onInstallFailed(String errorMessage)
         {
            display_.showUpdateError(errorMessage);
            if (poppedOut_)
            {
               showHtmlInSatellite(display_.getErrorHTML(errorMessage));
            }
         }
      });
   }

   private void pollForBackendUrl()
   {
      pollForBackendUrl(0, backendPollGeneration_);
   }

   private void pollForBackendUrl(final int attemptCount, final int pollGen)
   {
      if (pollGen != backendPollGeneration_)
         return; // stale callback from prior lifecycle

      if (attemptCount > 30) // 30 seconds timeout
      {
         showErrorMessage(constants_.chatBackendStartTimeout());
         return;
      }

      server_.chatGetBackendStatus(new ServerRequestCallback<JsObject>()
      {
         @Override
         public void onResponseReceived(JsObject response)
         {
            if (pollGen != backendPollGeneration_)
               return; // stale callback from prior lifecycle

            String status = response.getString("status");

            if (status.equals("ready"))
            {
               String wsUrl = response.getString("url");
               String authToken = response.hasKey("auth_token") ? response.getString("auth_token") : "";
               if (authToken.isEmpty())
               {
                  Debug.log("Chat backend reported ready but auth_token is missing");
               }
               boolean resumeChat = response.hasKey("resume_chat") && response.getBoolean("resume_chat");
               loadChatUI(wsUrl, authToken, resumeChat);
            }
            else
            {
               // Backend is still starting (could be "starting", "stopped", etc.)
               // Keep retrying until timeout or ready
               Scheduler.get().scheduleFixedDelay(new RepeatingCommand()
               {
                  @Override
                  public boolean execute()
                  {
                     pollForBackendUrl(attemptCount + 1, pollGen);
                     return false;
                  }
               }, 1000);
            }
         }

         @Override
         public void onError(ServerError error)
         {
            if (pollGen != backendPollGeneration_)
               return; // stale callback from prior lifecycle

            showErrorMessage(
               constants_.chatBackendStatusCheckFailed(error.getMessage()));
         }
      });
   }

   private void restartBackend()
   {
      // Prevent concurrent initialization
      if (initializing_)
      {
         return;
      }

      initializing_ = true;
      display_.hideConnectionLostNotification();
      display_.setStatus(Display.Status.RESTARTING);
      setAutomationChatState("restarting", false);

      server_.chatStartBackend(new ServerRequestCallback<JsObject>()
      {
         @Override
         public void onResponseReceived(JsObject response)
         {
            if (response.getBoolean("success"))
            {
               // Backend started - begin polling for URL
               pollForBackendUrl();
            }
            else
            {
               showErrorMessage(
                  constants_.chatRestartFailed(response.getString("error")));
            }
         }

         @Override
         public void onError(ServerError error)
         {
            showErrorMessage(
               constants_.chatRestartFailed(error.getMessage()));
         }
      });
   }

   private void stopBackend()
   {
      server_.chatStopBackend(new ServerRequestCallback<JsObject>()
      {
         @Override
         public void onResponseReceived(JsObject response)
         {
            // Backend stopped (or wasn't running) - nothing to do
         }

         @Override
         public void onError(ServerError error)
         {
            Debug.logError(error);
         }
      });
   }

   private void loadChatUI(String wsUrl, String authToken, boolean resumeChat)
   {
      // Re-check preference before loading (guards against preference change during polling)
      if (!paiUtil_.isChatProviderPosit())
      {
         initializing_ = false;
         cancelPopOut();
         display_.setStatus(Display.Status.ASSISTANT_NOT_SELECTED);
         setAutomationChatState("assistant-not-selected", true);
         return;
      }

      // In dev mode, GWT.getHostPageBaseURL() may not include session prefix
      // Try relative URL first, which should work in both dev and production
      String baseUrl = "ai-chat/index.html";

      // Append WebSocket URL and timestamp as query parameters to bust cache
      long timestamp = System.currentTimeMillis();
      String params = "?wsUrl=" + URL.encodeQueryString(wsUrl) + "&_t=" + timestamp;

      // In Desktop mode, pass the auth token as a URL parameter since the
      // WebSocket connects to localhost directly. In Server mode, the token
      // is delivered via an HTTP-only cookie set by the static file handler,
      // avoiding exposure in browser history, logs, and the Referer header.
      if (Desktop.hasDesktopFrame() && authToken != null && !authToken.isEmpty())
      {
         params += "&authToken=" + URL.encodeQueryString(authToken);
      }

      String loadUrl = baseUrl + params;
      if (resumeChat)
      {
         loadUrl += "&resume";
      }

      // Cache the URL and auth token for satellite use
      cachedUrl_ = loadUrl;
      cachedAuthToken_ = authToken;

      // If popped out, send URL to satellite instead of loading in ChatPane
      if (poppedOut_)
      {
         openChatSatellite(ChatSatelliteParams.create(
            loadUrl, authToken, resumeChat));

         display_.setStatus(Display.Status.READY);
         display_.showPoppedOutPlaceholder();
      }
      else
      {
         display_.loadUrl(loadUrl);
         display_.setStatus(Display.Status.READY);
      }

      // Mark the backend so subsequent status responses include resume_chat=true
      server_.chatNotifyUILoaded(new VoidServerRequestCallback());

      // Always include &resume in the cached URL so that satellite windows
      // and session-resume reloads signal resume, even if the initial load
      // was fresh
      cachedUrl_ = baseUrl + params + "&resume";

      // Reset initialization flag - we're done
      initializing_ = false;

      // Handle notifications after successful load
      if (reloadingAfterUpdate_)
      {
         // After update/install completion, hide all notifications
         display_.hideUpdateNotification();
         reloadingAfterUpdate_ = false;
      }
      else
      {
         // Hide error notifications since backend started successfully
         // Keep "Update available" notifications visible so user can update later
         display_.hideErrorNotification();
      }

      setAutomationChatState("ready", false);
   }

   /**
    * Push the current chat-pane lifecycle state into window.rstudio.chat for
    * automation tests to poll. No-op when window.rstudio is absent (i.e.,
    * outside --automation-agent mode), so production builds pay nothing.
    *
    * <ul>
    *   <li><b>state</b>: identifies the specific state, e.g. "ready",
    *     "starting", "restarting", "manifest-unavailable",
    *     "unsupported-protocol", "incompatible-version",
    *     "version-update-required", "version-no-update", "not-installed",
    *     "installation-managed", "update-available",
    *     "assistant-not-selected", "error", "crashed".</li>
    *   <li><b>blocked</b>: true when the iframe is showing a blocking page
    *     that prevents normal interaction (the user must take a setup action
    *     or RStudio cannot continue). Tests poll this when they only care
    *     whether the chat is unusable; the state field tells them why.</li>
    * </ul>
    */
   private native final void setAutomationChatState(String state, boolean blocked) /*-{
      if ($wnd.rstudio) {
         $wnd.rstudio.chat = $wnd.rstudio.chat || {};
         $wnd.rstudio.chat.state = state;
         $wnd.rstudio.chat.blocked = blocked;
         // History is bounded so a long-running session doesn't grow unbounded;
         // 50 transitions is plenty for any test, and lets us answer "what
         // states did the chat go through" after a failure.
         $wnd.rstudio.chat.history = $wnd.rstudio.chat.history || [];
         $wnd.rstudio.chat.history.push({ state: state, blocked: blocked, at: Date.now() });
         if ($wnd.rstudio.chat.history.length > 50) {
            $wnd.rstudio.chat.history.shift();
         }
      }
   }-*/;

   private final Display display_;
   private final EventBus events_;
   private final Commands commands_;
   private final ChatServerOperations server_;
   private final PaiUtil paiUtil_;
   private final UserPrefs prefs_;
   private final PositAiInstallManager installManager_;
   private final SatelliteManager satelliteManager_;
   private final PaneManager paneManager_;
   private final GlobalDisplay globalDisplay_;

   // Track whether we're reloading after an install/update completion
   private boolean reloadingAfterUpdate_ = false;

   // Guard against concurrent initialization (multiple polling loops)
   private boolean initializing_ = false;

   // Guard against overlapping user-initiated update checks (Help menu command
   // or Posit Assistant ui/checkForUpdates request)
   private boolean updateCheckInProgress_ = false;

   // Monotonic counter invalidating stale pollForBackendUrl callbacks
   private int backendPollGeneration_ = 0;

   // Last effective chat provider, used to suppress spurious change events
   private String lastEffectiveChatProvider_;

   // Satellite pop-out state
   private boolean windowsClosing_ = false;
   private boolean poppedOut_ = false;

   // The console-wait state last received, for the popped-out window
   private boolean consoleWaiting_ = false;
   private boolean consoleWaitShinyApp_ = false;
   private boolean stateDirty_ = false;
   private SatelliteWindowGeometry savedGeometry_ = null;
   private String cachedUrl_ = null;
   private String cachedAuthToken_ = null;

   // Session > Restart R is between RESTART_INITIATED and RESTART_COMPLETED
   private boolean restartingR_ = false;

   private static final ChatConstants constants_ = com.google.gwt.core.client.GWT.create(ChatConstants.class);
}
