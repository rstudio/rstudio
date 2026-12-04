/*
 * MakeTargetDialog.java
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
package org.rstudio.studio.client.workbench.views.buildtools;

import java.util.LinkedHashSet;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.OptionElement;
import com.google.gwt.user.client.ui.TextBox;
import com.google.gwt.user.client.ui.VerticalPanel;
import com.google.gwt.user.client.ui.Widget;

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.FormLabel;
import org.rstudio.core.client.widget.ModalDialog;
import org.rstudio.core.client.widget.OperationWithInput;

public class MakeTargetDialog extends ModalDialog<String>
{
   public MakeTargetDialog(JsArrayString recent,
                           JsArrayString targets,
                           OperationWithInput<String> operation)
   {
      super(constants_.makeTargetCaption(), Roles.getDialogRole(), operation);
      setThemeAware(true);

      setOkButtonCaption(constants_.makeTargetButtonCaption());

      tbTarget_ = new TextBox();
      tbTarget_.setWidth("100%");
      DomUtils.disableSpellcheck(tbTarget_);
      ElementIds.assignElementId(tbTarget_, ElementIds.MAKE_TARGET);

      // 'input' rather than a key handler, so that text which is pasted,
      // or chosen from the suggestions, counts too
      DomUtils.addEventListener(
            tbTarget_.getElement(),
            "input",
            false,
            event -> updateOkButton());

      // the suggestions are a native list, which the browser filters as the
      // user types and reads out as the options of a combo box
      Element suggestions = Document.get().createElement("datalist");
      ElementIds.assignElementId(suggestions, ElementIds.MAKE_TARGET_SUGGESTIONS);
      for (String target : suggestedTargets(recent, targets))
      {
         OptionElement option = Document.get().createOptionElement();
         option.setValue(target);
         suggestions.appendChild(option);
      }
      tbTarget_.getElement().setAttribute("list", suggestions.getId());

      container_ = new VerticalPanel();
      container_.setWidth("350px");
      container_.add(new FormLabel(constants_.makeTargetLabel(), tbTarget_));
      container_.add(tbTarget_);
      container_.getElement().appendChild(suggestions);

      updateOkButton();
   }

   @Override
   protected String collectInput()
   {
      return tbTarget_.getValue().trim();
   }

   @Override
   protected Widget createMainWidget()
   {
      return container_;
   }

   @Override
   public void focusFirstControl()
   {
      tbTarget_.setFocus(true);
   }

   // The targets the user last made come first, each listed once.
   private static LinkedHashSet<String> suggestedTargets(JsArrayString recent,
                                                          JsArrayString targets)
   {
      LinkedHashSet<String> suggested = new LinkedHashSet<>();
      for (int i = 0; i < recent.length(); i++)
         suggested.add(recent.get(i));
      for (int i = 0; i < targets.length(); i++)
         suggested.add(targets.get(i));
      return suggested;
   }

   private void updateOkButton()
   {
      enableOkButton(!StringUtil.isNullOrEmpty(tbTarget_.getValue().trim()));
   }

   private final TextBox tbTarget_;
   private final VerticalPanel container_;

   private static final ViewBuildtoolsConstants constants_ = GWT.create(ViewBuildtoolsConstants.class);
}
