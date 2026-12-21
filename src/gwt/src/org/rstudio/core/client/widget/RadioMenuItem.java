/*
 * RadioMenuItem.java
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
package org.rstudio.core.client.widget;

import java.util.function.BooleanSupplier;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.user.client.Command;

// One of a group of mutually exclusive choices in a menu: a menuitemradio
// that shows a check mark while its choice is the current one. Call
// onStateChanged() on every item of the group when the choice changes.
public class RadioMenuItem extends CheckableMenuItem
{
   public RadioMenuItem(String label, BooleanSupplier isChecked, Command onInvoked)
   {
      super("", false, false, Roles.getMenuitemradioRole());
      label_ = label;
      isChecked_ = isChecked;
      onInvoked_ = onInvoked;
      onStateChanged();
   }

   // The superclass constructor renders the item before the fields are set,
   // hence the null checks here and in isChecked.
   @Override
   public String getLabel()
   {
      return label_ == null ? "" : label_;
   }

   @Override
   public boolean isChecked()
   {
      return isChecked_ != null && isChecked_.getAsBoolean();
   }

   @Override
   public void onInvoked()
   {
      onInvoked_.execute();
   }

   private final String label_;
   private final BooleanSupplier isChecked_;
   private final Command onInvoked_;
}
