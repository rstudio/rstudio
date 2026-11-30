/*
 * RenvServerOperations.java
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
package org.rstudio.studio.client.renv.model;

import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidResponse;
import org.rstudio.studio.client.workbench.projects.RenvAction;
import org.rstudio.studio.client.workbench.views.buildtools.model.BuildServerOperations;

import com.google.gwt.core.client.JsArray;

import jsinterop.base.JsArrayLike;

public interface RenvServerOperations extends BuildServerOperations
{
   void renvInit(String projDir, ServerRequestCallback<VoidResponse> requestCallback);
   void renvActions(String action, ServerRequestCallback<JsArray<RenvAction>> requestCallback);

   // installs the requested version of R (via rig) in a background job, into
   // 'directory', the build for 'architecture' when it's not empty;
   // completion is reported through RInstallCompletedEvent
   void rigInstallRVersion(String version,
                           String directory,
                           String architecture,
                           ServerRequestCallback<String> requestCallback);

   void rigGetInstallDir(ServerRequestCallback<String> requestCallback);

   // asks rig, for each build of R this machine runs, whether it has an
   // installer for the requested version
   void rigCheckRVersion(String version,
                         ServerRequestCallback<JsArray<RBuildAvailability>> requestCallback);
   // the installed versions of R RStudio can use, newest first (desktop only)
   void rigListRInstallations(ServerRequestCallback<JsArrayLike<RVersionInstall>> requestCallback);

   // the R installation the given R executable launches, with 'supported'
   // set, or null when it isn't one (desktop only)
   void rigDescribeRInstallation(String binary, ServerRequestCallback<RVersionInstall> requestCallback);
}
