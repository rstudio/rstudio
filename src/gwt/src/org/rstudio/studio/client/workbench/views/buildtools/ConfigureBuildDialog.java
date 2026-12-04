/*
 * ConfigureBuildDialog.java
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

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.user.client.ui.TextBox;
import com.google.gwt.user.client.ui.VerticalPanel;
import com.google.gwt.user.client.ui.Widget;

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.DirectoryChooserTextBox;
import org.rstudio.core.client.widget.FormLabel;
import org.rstudio.core.client.widget.ModalDialog;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.VerticalSpacer;

public class ConfigureBuildDialog extends ModalDialog<ConfigureBuildDialog.Input>
{
   public static class Input
   {
      public Input(String buildDir, String args)
      {
         buildDir_ = buildDir;
         args_ = args;
      }

      public String getBuildDir()
      {
         return buildDir_;
      }

      public String getArgs()
      {
         return args_;
      }

      private final String buildDir_;
      private final String args_;
   }

   public ConfigureBuildDialog(String buildDir,
                               String args,
                               OperationWithInput<Input> operation)
   {
      super(constants_.configureProjectCaption(), Roles.getDialogRole(), operation);
      setThemeAware(true);

      setOkButtonCaption(constants_.configureButtonCaption());

      tbArgs_ = new TextBox();
      tbArgs_.setWidth("100%");
      tbArgs_.setValue(args);
      DomUtils.disableSpellcheck(tbArgs_);
      ElementIds.assignElementId(tbArgs_, ElementIds.CONFIGURE_BUILD_ARGS);

      dirBuild_ = new DirectoryChooserTextBox(
            constants_.configureBuildDirLabel(),
            ElementIds.TextBoxButtonId.CONFIGURE_BUILD_DIR,
            tbArgs_);
      dirBuild_.setText(buildDir);
      dirBuild_.addValueChangeHandler(event -> updateOkButton());

      // a build directory often doesn't exist yet, so let it be typed.
      // 'input' rather than a key handler, so that pasted text counts too
      dirBuild_.setReadOnly(false);
      DomUtils.disableSpellcheck(dirBuild_.getTextBox());
      DomUtils.addEventListener(
            dirBuild_.getTextBox().getElement(),
            "input",
            false,
            event -> updateOkButton());

      container_ = new VerticalPanel();
      container_.setWidth("450px");
      container_.add(dirBuild_);
      container_.add(new VerticalSpacer("10px"));
      container_.add(new FormLabel(constants_.configureArgsLabel(), tbArgs_));
      container_.add(tbArgs_);

      updateOkButton();
   }

   @Override
   protected Input collectInput()
   {
      return new Input(dirBuild_.getText().trim(), tbArgs_.getValue().trim());
   }

   @Override
   protected Widget createMainWidget()
   {
      return container_;
   }

   @Override
   public void focusFirstControl()
   {
      tbArgs_.setFocus(true);
   }

   private void updateOkButton()
   {
      enableOkButton(!StringUtil.isNullOrEmpty(dirBuild_.getText().trim()));
   }

   private final DirectoryChooserTextBox dirBuild_;
   private final TextBox tbArgs_;
   private final VerticalPanel container_;

   private static final ViewBuildtoolsConstants constants_ = GWT.create(ViewBuildtoolsConstants.class);
}
