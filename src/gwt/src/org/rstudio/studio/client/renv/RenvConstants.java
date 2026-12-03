/*
 * DataViewerConstants.java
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
package org.rstudio.studio.client.renv;
import com.google.gwt.i18n.client.Messages;

public interface RenvConstants extends Messages {
    String libraryCaption();
    String packageColumnText();
    String libraryVersionColumnText();
    String lockfileVersionColumnText();
    String actionVersionColumnText();
    String snapshotHeaderLabel();
    String restoreHeaderLabel();
    String libraryVersionNotInstalled();
    String lockfileVersionNotRecorded();
    String installAction(String packageName, String libraryVersion);
    String removeAction(String packageName, String lockfileVersion);
    String updateAction(String packageName, String lockfileVersion, String libraryVersion);
    String restoreInstallAction(String packageName, String lockfileVersion);
    String restoreRemoveAction(String packageName, String libraryfileVersion);
    String lockfileRVersionMismatch(String requested, String current);
    String projectRVersionMismatch(String requested, String current);
    String rVersionUnsupported(String requested);
    String switchToRVersion(String version);
    String installRVersion(String version);
    String installRCaption(String version);
    String rInstallDirectory();
    String rInstallDescription(String version);
    String rInstallStarting();
    String rInstallInProgress(String version);
    String rInstallFailed(String version);
    String rInstallFailedWithError(String version, String error);
    String switchRVersionCaption();
    String switchingRVersionProgress(String version);
    String rSwitchFailed(String version, String error);
    String quitAlreadyInProgress();
    String rInstalled(String version);
    String updateRCaption();
    String updateRMessage(String version);
    String renvPackagesNotInstalled();
    String renvRestoreAction();
    String renvDismissNotice();
    String rInstallBuild();
    String arm64BuildLabel();
    String x64BuildLabel();
    String rVersionX64OnlyNote(String version);
    String rVersionArm64CheckFailedNote(String version);
    String rVersionUnavailable(String version);
    String rVersionCheckFailed(String version);
    String chooseRVersionCaption();
    String chooseRVersionLabel();
    String findingRInstallations();
    String browseForR();
    String browseForRCaption();
    String browseForRButton();
    String notAnRInstallation(String path);
    String rInstallationLabel(String version, String location);
    String rExecutableLabel(String location);
    String defaultRLabel(String description);
    String rInUseLabel(String description);
    String rEmulatedLabel(String description);
    String switchRVersionButton();
    String restartWithChosenRCaption();
    String restartWithChosenRMessage(String description);
}
