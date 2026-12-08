/*
 * BuildMakeTargets.java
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
package org.rstudio.studio.client.workbench.views.buildtools.model;

import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.core.client.JsArrayString;

// What Make Target can offer for a Makefile project.
public class BuildMakeTargets extends JavaScriptObject
{
   protected BuildMakeTargets()
   {
   }

   // the targets found in the project's makefile
   public native final JsArrayString getTargets() /*-{
      return this.targets;
   }-*/;

   // what the user last asked make for, most recent first. an entry is
   // whatever was typed, so it may name several targets or set variables
   public native final JsArrayString getRecent() /*-{
      return this.recent;
   }-*/;
}
