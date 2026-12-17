/*
 * AccessibilityPreferencesPane.java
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
package org.rstudio.studio.client.workbench.prefs.views;

import java.util.Map;

import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.events.EnsureVisibleEvent;
import org.rstudio.core.client.prefs.RestartRequirement;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.DialogTabLayoutPanel;
import org.rstudio.core.client.theme.VerticalTabPanel;
import org.rstudio.core.client.widget.CheckBoxList;
import org.rstudio.core.client.widget.LayoutGrid;
import org.rstudio.core.client.widget.NumericValueWidget;
import org.rstudio.studio.client.application.AriaLiveService;
import org.rstudio.studio.client.common.HelpLink;
import org.rstudio.studio.client.workbench.prefs.PrefsConstants;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.dom.client.Style;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.user.client.ui.CheckBox;
import com.google.gwt.user.client.ui.Label;
import com.google.inject.Inject;

public class AccessibilityPreferencesPane extends PreferencesPane
{
   @Inject
   public AccessibilityPreferencesPane(UserPrefs prefs,
                                       AriaLiveService ariaLive,
                                       PreferencesDialogResources res)
   {
      res_ = res;
      ariaLive_ = ariaLive;

      VerticalTabPanel generalPanel = new VerticalTabPanel(ElementIds.A11Y_GENERAL_PREFS);
      VerticalTabPanel announcementsPanel = new VerticalTabPanel(ElementIds.A11Y_ANNOUNCEMENTS_PREFS);

      generalPanel.add(headerLabel(constants_.generalHeaderPanel()));
      chkScreenReaderEnabled_ = new CheckBox(constants_.chkScreenReaderLabel());
      generalPanel.add(chkScreenReaderEnabled_);

      typingStatusDelay_ = numericPref("", 1, 9999, prefs.typingStatusDelayMs());
      maxOutput_ = numericPref("", 0, UserPrefs.MAX_SCREEN_READER_CONSOLE_OUTPUT,
            prefs.screenreaderConsoleAnnounceLimit());

      LayoutGrid.TwoColumnLayoutGridBuilder assistiveTools =
            new LayoutGrid.TwoColumnLayoutGridBuilder();
      assistiveTools.add(constants_.typingStatusDelayLabel(), typingStatusDelay_);
      assistiveTools.add(constants_.maxOutputLabel(), maxOutput_);
      generalPanel.add(assistiveTools.get());

      Label keyboardLabel = headerLabel(constants_.keyboardLabel());
      generalPanel.add(keyboardLabel);
      keyboardLabel.getElement().getStyle().setMarginTop(8, Style.Unit.PX);
      chkTabMovesFocus_ = new CheckBox(constants_.chkTabMovesFocusLabel());
      generalPanel.add(lessSpaced(chkTabMovesFocus_));
      generalPanel.add(checkboxPref(
            constants_.focusShortcutMinimizesPaneLabel(),
            prefs.focusShortcutMinimizesPane()));

      Label displayLabel = headerLabel(constants_.displayLabel());
      generalPanel.add(displayLabel);
      displayLabel.getElement().getStyle().setMarginTop(8, Style.Unit.PX);
      generalPanel.add(checkboxPref(constants_.reducedMotionLabel(), prefs.reducedMotion()));
      generalPanel.add(checkboxPref(constants_.generalPanelLabel(), prefs.showPanelFocusRectangle()));

      HelpLink helpLink = new HelpLink(constants_.helpLinkLabel(), "rstudio_a11y", false);
      nudgeRight(helpLink);
      helpLink.addStyleName(res_.styles().newSection());
      generalPanel.add(helpLink);

      Label announcementsLabel = headerLabel(constants_.announcementsLabel());
      announcements_ = new CheckBoxList(announcementsLabel);
      announcementsPanel.add(announcementsLabel);
      announcementsLabel.getElement().getStyle().setMarginTop(8, Unit.PX);
      announcementsPanel.add(announcements_);
      announcements_.setHeight("380px");
      announcements_.setWidth("390px");
      announcements_.getElement().getStyle().setMarginBottom(15, Unit.PX);
      announcements_.getElement().getStyle().setMarginLeft(3, Unit.PX);

      tabPanel_ = new DialogTabLayoutPanel(constants_.tabHeaderPanel());
      setTabPanelSize(tabPanel_);
      tabPanel_.add(generalPanel, constants_.generalPanelText(), generalPanel.getBasePanelId());
      tabPanel_.add(announcementsPanel, constants_.announcementsPanelText(),
                    announcementsPanel.getBasePanelId());
      tabPanel_.selectTab(0);
      add(tabPanel_);
   }

   @Override
   public ImageResource getIcon()
   {
      return new ImageResource2x(res_.iconAccessibility2x());
   }

   @Override
   public String getName()
   {
      return constants_.tabHeaderPanel();
   }

   @Override
   protected void initialize(UserPrefs prefs)
   {
      initialScreenReaderEnabled_ = prefs.enableScreenReader().getValue();
      chkScreenReaderEnabled_.setValue(initialScreenReaderEnabled_);
      chkTabMovesFocus_.setValue(prefs.tabKeyMoveFocus().getValue());
      populateAnnouncementList();
   }

   @Override
   public RestartRequirement onApply(UserPrefs prefs)
   {
      RestartRequirement restartRequirement = super.onApply(prefs);

      boolean screenReaderEnabledSetting = chkScreenReaderEnabled_.getValue();
      if (screenReaderEnabledSetting != initialScreenReaderEnabled_)
      {
         initialScreenReaderEnabled_ = screenReaderEnabledSetting;
         prefs.setScreenReaderEnabled(screenReaderEnabledSetting);
         restartRequirement.setRestartRequired();
      }

      prefs.tabKeyMoveFocus().setGlobalValue(chkTabMovesFocus_.getValue());
      prefs.syncToggleTabKeyMovesFocusState(chkTabMovesFocus_.getValue());

      if (applyAnnouncementList(prefs))
         restartRequirement.setUiReloadRequired(true);

      return restartRequirement;
   }

   @Override
   public boolean validate()
   {
      if (typingStatusDelay_.validate() && maxOutput_.validate())
         return true;

      fireEvent(new EnsureVisibleEvent());
      tabPanel_.selectTab(0);
      return false;
   }

   private void populateAnnouncementList()
   {
      announcements_.clearItems();
      for (Map.Entry<String,String> entry : ariaLive_.getAnnouncements().entrySet())
      {
         CheckBox checkBox = new CheckBox(entry.getValue());
         checkBox.setFormValue(entry.getKey());
         announcements_.addItem(checkBox);

         // The preference tracks disabled announcements, but the UI shows enabled announcements.
         // Having the UI show disabled announcements is counter-intuitive, but tracking
         // disabled items in the preferences causes newly added announcements to be enabled
         // by default.
         checkBox.setValue(!ariaLive_.isDisabled(entry.getKey()));
      }
   }

   private boolean applyAnnouncementList(UserPrefs prefs)
   {
      boolean origConsoleLog = ariaLive_.isDisabled(AriaLiveService.CONSOLE_LOG);
      boolean origConsoleCommand = ariaLive_.isDisabled(AriaLiveService.CONSOLE_COMMAND);
      boolean restartNeeded = false;

      JsArrayString settings = prefs.disabledAriaLiveAnnouncements().getValue();
      settings.setLength(0);
      for (int i = 0; i < announcements_.getItemCount(); i++)
      {
         CheckBox chk = announcements_.getItemAtIdx(i);
         if (!chk.getValue()) // preference tracks disabled, UI tracks enabled
            settings.push(chk.getFormValue());

         if (StringUtil.equals(chk.getFormValue(), AriaLiveService.CONSOLE_LOG) &&
               origConsoleLog == chk.getValue())
         {
            restartNeeded = true;
         }
         else if (StringUtil.equals(chk.getFormValue(), AriaLiveService.CONSOLE_COMMAND) &&
               origConsoleCommand == chk.getValue())
         {
            restartNeeded = true;
         }
      }

      prefs.disabledAriaLiveAnnouncements().setGlobalValue(settings);
      return restartNeeded;
   }

   private final DialogTabLayoutPanel tabPanel_;
   private final CheckBox chkScreenReaderEnabled_;
   private final NumericValueWidget typingStatusDelay_;
   private final NumericValueWidget maxOutput_;
   private final CheckBox chkTabMovesFocus_;
   private final CheckBoxList announcements_;

   // initial values of prefs that can trigger reloads (to avoid unnecessary reloads)
   private boolean initialScreenReaderEnabled_;

   private final PreferencesDialogResources res_;
   private final AriaLiveService ariaLive_;
   private static final PrefsConstants constants_ = GWT.create(PrefsConstants.class);

}
