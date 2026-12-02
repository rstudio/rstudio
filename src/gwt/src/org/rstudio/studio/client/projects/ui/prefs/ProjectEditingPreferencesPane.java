/*
 * ProjectEditingPreferencesPane.java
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
package org.rstudio.studio.client.projects.ui.prefs;

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.js.JsObject;
import org.rstudio.core.client.prefs.PreferencesDialogBaseResources;
import org.rstudio.core.client.prefs.RestartRequirement;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.widget.FormLabel;
import org.rstudio.core.client.widget.LayoutGrid;
import org.rstudio.core.client.widget.NumericValueWidget;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.TextBoxWithButton;
import org.rstudio.studio.client.common.SimpleRequestCallback;
import org.rstudio.studio.client.projects.StudioClientProjectConstants;
import org.rstudio.studio.client.projects.model.RProjectConfig;
import org.rstudio.studio.client.projects.model.RProjectOptions;
import org.rstudio.studio.client.workbench.prefs.model.ProjectPrefs;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefsAccessor;
import org.rstudio.studio.client.workbench.prefs.views.LineEndingsSelectWidget;
import org.rstudio.studio.client.workbench.views.source.editors.text.IconvListResult;
import org.rstudio.studio.client.workbench.views.source.editors.text.ui.ChooseEncodingDialog;
import org.rstudio.studio.client.workbench.views.source.model.SourceServerOperations;

import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.user.client.ui.CheckBox;
import com.google.gwt.user.client.ui.Label;
import com.google.inject.Inject;

public class ProjectEditingPreferencesPane extends ProjectPreferencesPane
{
   @Inject
   public ProjectEditingPreferencesPane(final SourceServerOperations server,
                                        UserPrefs userPrefs)
   {
      userPrefs_ = userPrefs;
      add(headerLabel(constants_.editingTitle()));

      Label infoLabel = new Label(constants_.projectGeneralInfoLabel());
      infoLabel.addStyleName(PreferencesDialogBaseResources.INSTANCE.styles().infoLabel());
      infoLabel.addStyleName(PreferencesDialogBaseResources.INSTANCE.styles().nudgeRightPlus());
      infoLabel.addStyleName(PreferencesDialogBaseResources.INSTANCE.styles().spaced());
      add(infoLabel);
      
      chkSpacesForTab_ = new CheckBox(constants_.chkSpacesForTabLabel(), false);
      chkSpacesForTab_.addStyleName(RESOURCES.styles().useSpacesForTab());
      add(chkSpacesForTab_);

      numSpacesForTab_ = new NumericValueWidget(constants_.tabWidthLabel(), 1, UserPrefs.MAX_TAB_WIDTH);
      numSpacesForTab_.addStyleName(RESOURCES.styles().numberOfTabs());
      numSpacesForTab_.setWidth("48px");
      numSpacesForTab_.getElement().getStyle().setMarginLeft(20, Unit.PX);
      add(numSpacesForTab_);

      tabCharacterWidth_ = new NumericValueWidget(constants_.tabCharacterWidthLabel(), 0, UserPrefs.MAX_TAB_WIDTH);
      tabCharacterWidth_.addStyleName(RESOURCES.styles().numberOfTabs());
      tabCharacterWidth_.setWidth("48px");
      tabCharacterWidth_.getElement().getStyle().setMarginLeft(20, Unit.PX);
      add(tabCharacterWidth_);
      
      LayoutGrid useNativePipeLabeled = new LayoutGrid(1, 2);
      useNativePipeOperator_ = new YesNoAskDefault(false);
      useNativePipeLabeled.setWidget(0, 0, new FormLabel(constants_.useNativePipeOperatorLabel(), useNativePipeOperator_));
      useNativePipeLabeled.setWidget(0, 1, useNativePipeOperator_);
      useNativePipeLabeled.addStyleName(RESOURCES.styles().useNativePipeOperator());
      add(spacedBefore(spaced(useNativePipeLabeled)));

      add(headerLabel(constants_.indexingTitle()));
      
      // source editing options
      enableCodeIndexing_ = new CheckBox(constants_.enableCodeIndexingLabel(), false);
      enableCodeIndexing_.addStyleName(RESOURCES.styles().enableCodeIndexing());
      add(enableCodeIndexing_);

      chkUseGitignore_ = new CheckBox(constants_.chkUseGitignoreLabel(), false);
      chkUseGitignore_.addStyleName(RESOURCES.styles().useGitignore());
      add(chkUseGitignore_);

      add(spacedBefore(headerLabel(constants_.savingTitle())));
      
      chkAutoAppendNewline_ = new CheckBox(constants_.chkAutoAppendNewlineLabel());
      chkAutoAppendNewline_.addStyleName(RESOURCES.styles().editingOption());
      add(chkAutoAppendNewline_);

      chkStripTrailingWhitespace_ = new CheckBox(constants_.chkStripTrailingWhitespaceLabel());
      chkStripTrailingWhitespace_.addStyleName(RESOURCES.styles().editingOption());
      add(chkStripTrailingWhitespace_);

      lineEndings_ = new LineEndingsSelectWidget(true);
      lineEndings_.addStyleName(RESOURCES.styles().editingOption());
      lineEndings_.addStyleName(RESOURCES.styles().lineEndings());
      add(lineEndings_);

      encoding_ = new TextBoxWithButton(
            constants_.textEncodingLabel(),
            "",
            constants_.changeLabel(),
            null,
            ElementIds.TextBoxButtonId.PROJECT_TEXT_ENCODING,
            true,
            new ClickHandler()
            {
               public void onClick(ClickEvent event)
               {
                  server.iconvlist(new SimpleRequestCallback<IconvListResult>()
                  {
                     @Override
                     public void onResponseReceived(IconvListResult response)
                     {
                        new ChooseEncodingDialog(
                              response.getCommon(),
                              response.getAll(),
                              encodingValue_,
                              false,
                              false,
                              new OperationWithInput<String>()
                              {
                                 public void execute(String encoding)
                                 {
                                    if (encoding == null)
                                       return;

                                    setEncoding(encoding);
                                 }
                              }).showModal();
                     }
                  });

               }
            });
      encoding_.setWidth("250px");
      encoding_.addStyleName(RESOURCES.styles().encodingChooser());

      add(encoding_);

      wrapWithPanel("project_editing_prefs");
   }

   @Override
   public ImageResource getIcon()
   {
      return new ImageResource2x(PreferencesDialogBaseResources.INSTANCE.iconCodeEditing2x());
   }

   @Override
   public String getName()
   {
      return constants_.codingEditingLabel();
   }

   @Override
   protected void initialize(RProjectOptions options)
   {
      initialConfig_ = options.getConfig();

      enableCodeIndexing_.setValue(initialConfig_.getEnableCodeIndexing());
      chkSpacesForTab_.setValue(initialConfig_.getUseSpacesForTab());
      numSpacesForTab_.setValue(initialConfig_.getNumSpacesForTab() + "");
      tabCharacterWidth_.setValue(initialConfig_.getTabCharacterWidth() + "");
      useNativePipeOperator_.setSelectedIndex(initialConfig_.getUseNativePipeOperator());
      chkAutoAppendNewline_.setValue(initialConfig_.getAutoAppendNewline());
      chkStripTrailingWhitespace_.setValue(initialConfig_.getStripTrailingWhitespace());
      lineEndings_.setValue(ProjectPrefs.prefFromLineEndings(initialConfig_.getLineEndings()));
      setEncoding(initialConfig_.getEncoding());

      // initialize gitignore checkbox from local project prefs, falling
      // back to the resolved user preference value
      JsObject localPrefs = options.getLocalProjectPrefs();
      if (localPrefs.hasKey(UserPrefsAccessor.FILE_MONITOR_USE_GITIGNORE))
      {
         initialUseGitignore_ = localPrefs.getBoolean(UserPrefsAccessor.FILE_MONITOR_USE_GITIGNORE);
      }
      else
      {
         initialUseGitignore_ = userPrefs_.fileMonitorUseGitignore().getValue();
      }
      chkUseGitignore_.setValue(initialUseGitignore_);
   }

   @Override
   public boolean validate()
   {
      return numSpacesForTab_.validate() && tabCharacterWidth_.validate();
   }

   @Override
   public RestartRequirement onApply(RProjectOptions options)
   {
      RProjectConfig config = options.getConfig();
      config.setEnableCodeIndexing(enableCodeIndexing_.getValue());
      config.setUseSpacesForTab(chkSpacesForTab_.getValue());
      config.setNumSpacesForTab(getTabWidth());
      config.setTabCharacterWidth(getTabCharacterWidth());
      config.setUseNativePipeOperator(useNativePipeOperator_.getSelectedIndex());
      config.setAutoAppendNewline(chkAutoAppendNewline_.getValue());
      config.setStripTrailingWhitespace(chkStripTrailingWhitespace_.getValue());
      config.setLineEndings(ProjectPrefs.lineEndingsFromPref(lineEndings_.getValue()));
      config.setEncoding(encodingValue_);

      RestartRequirement restartRequirement = new RestartRequirement();

      // write the gitignore pref into local project prefs
      boolean useGitignore = chkUseGitignore_.getValue();
      options.getLocalProjectPrefs().setBoolean(UserPrefsAccessor.FILE_MONITOR_USE_GITIGNORE, useGitignore);
      if (useGitignore != initialUseGitignore_)
      {
         restartRequirement.setSessionRestartRequired(true);
      }

      return restartRequirement;
   }

   private void setEncoding(String encoding)
   {
      encodingValue_ = encoding;
      encoding_.setText(encoding);
   }

   private int getTabWidth()
   {
      try
      {
        return Integer.parseInt(numSpacesForTab_.getValue());
      }
      catch (Exception e)
      {
         // should never happen since validate would have been called
         // prior to exiting the dialog. revert to original setting
         return initialConfig_.getNumSpacesForTab();
      }
   }

   private int getTabCharacterWidth()
   {
      try
      {
         return Integer.parseInt(tabCharacterWidth_.getValue());
      }
      catch (Exception e)
      {
         // as for the tab width: validate() has already accepted the value
         return initialConfig_.getTabCharacterWidth();
      }
   }

   private final UserPrefs userPrefs_;
   private CheckBox enableCodeIndexing_;
   private CheckBox chkUseGitignore_;
   private CheckBox chkSpacesForTab_;
   private NumericValueWidget numSpacesForTab_;
   private NumericValueWidget tabCharacterWidth_;
   private YesNoAskDefault useNativePipeOperator_;
   private CheckBox chkAutoAppendNewline_;
   private CheckBox chkStripTrailingWhitespace_;
   private LineEndingsSelectWidget lineEndings_;
   private TextBoxWithButton encoding_;
   private String encodingValue_;
   private boolean initialUseGitignore_;
   private RProjectConfig initialConfig_;
   private static final StudioClientProjectConstants constants_ = GWT.create(StudioClientProjectConstants.class);
}
