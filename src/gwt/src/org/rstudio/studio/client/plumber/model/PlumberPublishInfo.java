/*
 * PlumberPublishInfo.java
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
package org.rstudio.studio.client.plumber.model;

import org.rstudio.studio.client.rsconnect.model.RSConnectDeploymentRecord;

import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.JsArray;

public class PlumberPublishInfo extends JavaScriptObject
{
   protected PlumberPublishInfo() {}

   // The directory that is deployed when the API is published. For a plumber2
   // API this is the directory of its _server.yml, which can be above the
   // route file being edited.
   public final native String getApiDir() /*-{
      return this.api_dir;
   }-*/;

   // Whether the API directory has a file rsconnect recognizes an API by
   // (plumber.R, entrypoint.R, or _server.yml).
   public final native boolean isPublishable() /*-{
      return !!this.publishable;
   }-*/;

   // The deployments recorded for the API directory.
   public final native JsArray<RSConnectDeploymentRecord> getDeployments() /*-{
      return this.deployments || [];
   }-*/;
}
