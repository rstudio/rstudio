/*
 * EnvironmentObjectsObserver.java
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
package org.rstudio.studio.client.workbench.views.environment.view;

import org.rstudio.core.client.widget.Operation;

import com.google.gwt.dom.client.NativeEvent;
import org.rstudio.studio.client.workbench.views.environment.model.RObject;

public interface EnvironmentObjectsObserver
{
   void viewObject(String action, String objectName);
   void setObjectExpanded(String objectName);
   void setObjectCollapsed(String objectName);
   void setPersistedScrollPosition(int scrollPosition);
   void changeContextDepth(int newDepth);
   void setViewDirty();
   boolean getShowInternalFunctions();
   void setShowInternalFunctions(boolean show);
   void fillObjectContents(RObject object, Operation onCompleted);

   /**
    * @param event A contextmenu event on an object's row.
    * @param object The object.
    * @param displayValue The value or description the row shows for it.
    */
   void onObjectContextMenu(NativeEvent event, RObject object, String displayValue);
}
