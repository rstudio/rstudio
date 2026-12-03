/*
 * RenvRVersionManager.java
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
package org.rstudio.studio.client.renv;

import java.util.ArrayList;
import java.util.List;

import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.renv.events.ProjectRVersionMismatchEvent;
import org.rstudio.studio.client.renv.events.RInstallCompletedEvent;
import org.rstudio.studio.client.renv.events.RenvConsoleNoticeEvent;
import org.rstudio.studio.client.renv.events.RenvRestorePromptEvent;
import org.rstudio.studio.client.renv.model.RBuildAvailability;
import org.rstudio.studio.client.renv.model.RVersionInstall;
import org.rstudio.studio.client.renv.model.RenvServerOperations;
import org.rstudio.studio.client.renv.ui.InstallRDialog;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.workbench.views.console.events.SendToConsoleEvent;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.user.client.Command;
import com.google.inject.Inject;
import com.google.inject.Singleton;

/**
 * Warns when a project asks for a version of R other than the running one,
 * and offers to install it (via rig) and restart the session with it.
 */
@Singleton
public class RenvRVersionManager
      implements ProjectRVersionMismatchEvent.Handler,
                 RInstallCompletedEvent.Handler,
                 RenvRestorePromptEvent.Handler
{
   @Inject
   public RenvRVersionManager(EventBus events,
                              GlobalDisplay globalDisplay,
                              RVersionSwitcher switcher,
                              RenvServerOperations server)
   {
      events_ = events;
      globalDisplay_ = globalDisplay;
      switcher_ = switcher;
      server_ = server;

      events_.addHandler(ProjectRVersionMismatchEvent.TYPE, this);
      events_.addHandler(RInstallCompletedEvent.TYPE, this);
      events_.addHandler(RenvRestorePromptEvent.TYPE, this);
   }

   @Override
   public void onProjectRVersionMismatch(ProjectRVersionMismatchEvent event)
   {
      ProjectRVersionMismatchEvent.Data data = event.getData();
      String requested = StringUtil.notNull(data.requested_version);
      String current = StringUtil.notNull(data.current_version);

      String message = StringUtil.equals(data.source, "project")
            ? constants_.projectRVersionMismatch(requested, current)
            : constants_.lockfileRVersionMismatch(requested, current);

      if (!data.supported)
      {
         showNotice(false, message + " " + constants_.rVersionUnsupported(requested));
         return;
      }

      // switching R is only possible on the desktop, where the session can be
      // relaunched with a different R
      if (!Desktop.isDesktop())
      {
         showNotice(false, message);
         return;
      }

      RVersionInstall installed = data.installed;
      if (StringUtil.equals(data.installing_version, data.requested_version))
      {
         // this page was loaded while R installs (e.g. after a refresh), so
         // it takes over waiting for the installation to finish
         pendingInstall_ = data.requested_version;
         showNotice(false, constants_.rInstallInProgress(requested));
      }
      else if (data.can_install &&
               (installed == null ||
                (!StringUtil.equals(installed.version, requested) &&
                 !installed.version.startsWith(requested + "."))))
      {
         // A nearby patch release can be used immediately, but also offer
         // the exact requested version. A major.minor request is already
         // satisfied by any installed patch release in that series.
         showInstallOffer(requested, message, installed, null);
      }
      else if (installed != null)
      {
         showNotice(
               false,
               message,
               constants_.switchToRVersion(installed.version),
               () -> switchToR(installed));
      }
      else
      {
         showNotice(false, message);
      }
   }

   @Override
   public void onRInstallCompleted(RInstallCompletedEvent event)
   {
      RInstallCompletedEvent.Data data = event.getData();
      if (!StringUtil.equals(data.version, pendingInstall_))
         return;

      pendingInstall_ = null;

      if (data.success && data.installed != null)
      {
         // the offer stays up should the switch not go ahead
         RVersionInstall installed = data.installed;
         showNotice(
               false,
               constants_.rInstalled(StringUtil.notNull(installed.version)),
               constants_.switchToRVersion(installed.version),
               () -> switchToR(installed));

         switchToR(installed);
      }
      else
      {
         String version = StringUtil.notNull(data.version);
         String error = StringUtil.isNullOrEmpty(data.error)
               ? constants_.rInstallFailed(version)
               : constants_.rInstallFailedWithError(version, data.error);
         showNotice(true, error);
      }
   }

   // The offer to install the requested version, with a nearby installed
   // patch release offered as well; 'note' (if any) follows the message.
   private void showInstallOffer(String version, String message, RVersionInstall installed, String note)
   {
      showNotice(
            false,
            note == null ? message : message + " " + note,
            constants_.installRVersion(version),
            () -> installR(version, message, installed),
            installed == null ? null : constants_.switchToRVersion(installed.version),
            installed == null ? null : () -> switchToR(installed));
   }

   // Ask rig which builds of the version it has before anything else, so that
   // one it has no installer for is reported here rather than failing in rig.
   private void installR(String version, String message, RVersionInstall installed)
   {
      if (installDialogPending_)
         return;

      installDialogPending_ = true;
      server_.rigCheckRVersion(version, new ServerRequestCallback<JsArray<RBuildAvailability>>()
      {
         @Override
         public void onResponseReceived(JsArray<RBuildAvailability> builds)
         {
            onRVersionChecked(version, message, installed, builds);
         }

         @Override
         public void onError(ServerError error)
         {
            installDialogPending_ = false;
            showInstallOffer(version, message, installed, constants_.rVersionCheckFailed(version));
         }
      });
   }

   // The builds rig was asked about (native first), those it has an installer
   // for, and those it couldn't be asked about.
   static class BuildCheck
   {
      final List<String> offered = new ArrayList<>();
      final List<String> available = new ArrayList<>();
      final List<String> unchecked = new ArrayList<>();
   }

   enum CheckOutcome { CHOOSE_BUILD, CHECK_FAILED, UNAVAILABLE }

   // A build that couldn't be checked doesn't hold up one rig has.
   static CheckOutcome outcome(BuildCheck check)
   {
      if (!check.available.isEmpty())
         return CheckOutcome.CHOOSE_BUILD;
      return check.unchecked.isEmpty() ? CheckOutcome.UNAVAILABLE : CheckOutcome.CHECK_FAILED;
   }

   static BuildCheck readBuildCheck(JsArray<RBuildAvailability> builds)
   {
      BuildCheck check = new BuildCheck();
      for (int i = 0; i < builds.length(); i++)
      {
         String architecture = builds.get(i).getArchitecture();
         String status = builds.get(i).getStatus();
         check.offered.add(architecture);
         if (StringUtil.equals(status, "available"))
            check.available.add(architecture);
         else if (!StringUtil.equals(status, "unavailable"))
            check.unchecked.add(architecture);
      }
      return check;
   }

   private void onRVersionChecked(String version,
                                  String message,
                                  RVersionInstall installed,
                                  JsArray<RBuildAvailability> builds)
   {
      BuildCheck check = readBuildCheck(builds);
      CheckOutcome outcome = outcome(check);

      // a build rig couldn't be asked about might still exist, so the offer
      // stays up to try again
      if (outcome == CheckOutcome.CHECK_FAILED)
      {
         installDialogPending_ = false;
         showInstallOffer(version, message, installed, constants_.rVersionCheckFailed(version));
         return;
      }

      if (outcome == CheckOutcome.UNAVAILABLE)
      {
         installDialogPending_ = false;
         showNotice(
               false,
               message + " " + constants_.rVersionUnavailable(version),
               installed == null ? null : constants_.switchToRVersion(installed.version),
               installed == null ? null : () -> switchToR(installed));
         return;
      }

      server_.rigGetInstallDir(new ServerRequestCallback<String>()
      {
         @Override
         public void onResponseReceived(String directory)
         {
            installDialogPending_ = false;
            new InstallRDialog(version, directory, check.offered, check.available, check.unchecked,
                  (choice, indicator) -> installR(version, choice, indicator)).showModal();
         }

         @Override
         public void onError(ServerError error)
         {
            installDialogPending_ = false;
            globalDisplay_.showErrorMessage(constants_.installRCaption(version), error.getUserMessage());
         }
      });
   }

   @Override
   public void onRenvRestorePrompt(RenvRestorePromptEvent event)
   {
      showNotice(false, constants_.renvPackagesNotInstalled(), constants_.renvRestoreAction(), () ->
      {
         hideNotice();
         events_.fireEvent(new SendToConsoleEvent("renv::restore()", true));
      });
   }

   private void installR(String version, InstallRDialog.Choice choice, ProgressIndicator indicator)
   {
      indicator.onProgress(constants_.rInstallStarting());

      // the job can finish (e.g. fail to start) before the response arrives,
      // so be ready for its completion event before asking
      pendingInstall_ = version;

      server_.rigInstallRVersion(version, choice.directory, choice.architecture, new ServerRequestCallback<String>()
      {
         @Override
         public void onResponseReceived(String jobId)
         {
            indicator.onCompleted();
            if (StringUtil.equals(pendingInstall_, version))
               showNotice(false, constants_.rInstallInProgress(StringUtil.notNull(version)));
         }

         @Override
         public void onError(ServerError error)
         {
            pendingInstall_ = null;
            indicator.onError(error.getUserMessage());
         }
      });
   }

   // The Console notice (and its offer) stays up until the quit is going
   // ahead, as the user can still back out of it.
   private void switchToR(RVersionInstall installed)
   {
      // the version the lockfile asks for, as an installation (not the default R)
      switcher_.switchTo(new RVersionChooser.Choice(installed, false), new RVersionSwitcher.Observer()
      {
         @Override
         public void onSwitchStarted()
         {
            hideNotice();
         }

         @Override
         public void onSwitchFailed(String error)
         {
            RenvRVersionManager.this.onSwitchFailed(installed, error);
         }
      });
   }

   private void onSwitchFailed(RVersionInstall installed, String error)
   {
      showNotice(
            true,
            constants_.rSwitchFailed(StringUtil.notNull(installed.version), StringUtil.notNull(error)),
            constants_.switchToRVersion(installed.version),
            () -> switchToR(installed));
   }

   private void showNotice(boolean severe, String message)
   {
      showNotice(severe, message, null, null);
   }

   private void showNotice(boolean severe, String message, String actionLabel, Command action)
   {
      showNotice(severe, message, actionLabel, action, null, null);
   }

   private void showNotice(boolean severe, String message, String actionLabel, Command action,
                           String secondaryActionLabel, Command secondaryAction)
   {
      // The notice renders the message and action labels as plain text.
      events_.fireEvent(new RenvConsoleNoticeEvent(severe, message, actionLabel, action,
                                                  secondaryActionLabel, secondaryAction));
   }

   private void hideNotice()
   {
      events_.fireEvent(new RenvConsoleNoticeEvent(false, null, null, null));
   }

   private String pendingInstall_ = null;
   private boolean installDialogPending_ = false;

   private final EventBus events_;
   private final GlobalDisplay globalDisplay_;
   private final RVersionSwitcher switcher_;
   private final RenvServerOperations server_;

   private static final RenvConstants constants_ = GWT.create(RenvConstants.class);
}
