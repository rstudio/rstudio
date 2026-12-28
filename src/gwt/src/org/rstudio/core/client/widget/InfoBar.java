/*
 * InfoBar.java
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
package org.rstudio.core.client.widget;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.dom.client.Style.WhiteSpace;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.uibinder.client.UiBinder;
import com.google.gwt.uibinder.client.UiField;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.DockLayoutPanel;
import com.google.gwt.user.client.ui.HorizontalPanel;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.Widget;

import java.util.List;

import org.rstudio.core.client.CoreClientConstants;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.a11y.A11y;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.AriaLiveService;
import org.rstudio.studio.client.common.Timers;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistry;
import org.rstudio.studio.client.workbench.model.Session;

public class InfoBar extends Composite 
{
   public static final int INFO = 0;
   public static final int WARNING = 1;
   public static final int ERROR = 2;
   
   public InfoBar(int mode)
   {
      this(mode, null);
   }
   
   public InfoBar(int mode, ClickHandler dismissHandler)
   {
      switch (mode)
      {
      case WARNING:
         icon_ = new DecorativeImage(new ImageResource2x(ThemeResources.INSTANCE.warningSmall2x()));
         modeLabel_ = constants_.dialogWarningText();
         break;
      case ERROR:
         icon_ = new DecorativeImage(new ImageResource2x(ThemeResources.INSTANCE.errorSmall2x()));
         modeLabel_ = constants_.dialogErrorText();
         break;
      case INFO:
      default:
         icon_ = new DecorativeImage(new ImageResource2x(ThemeResources.INSTANCE.infoSmall2x()));
         modeLabel_ = constants_.dialogInfoText();
         break;
      }
     
      labelRight_ = new HorizontalPanel();
      initWidget(binder.createAndBindUi(this));

      // The dock needs its center added last, which puts the dismiss button before
      // the actions in the tab order. Reorder the elements to match the layout;
      // they are absolutely positioned, so this doesn't move them on screen.
      Element dismissLayer = container_.getWidgetContainerElement(dismiss_);
      dismissLayer.getParentElement().appendChild(dismissLayer);

      A11y.setARIAHidden(label_);
      if (!RStudioGinjector.INSTANCE.getAriaLiveService().isDisabled(AriaLiveService.INFO_BAR))
      {
         if (mode == ERROR)
            Roles.getAlertRole().set(live_.getElement());
         else
            Roles.getStatusRole().set(live_.getElement());
      }
      dismiss_.addStyleName(ThemeResources.INSTANCE.themeStyles().handCursor());
      
      if (dismissHandler != null)
         dismiss_.addClickHandler(dismissHandler);
      else
         dismiss_.setVisible(false);
   }
   
  
   public String getText()
   {
      return label_.getText();
   }

   public void setText(String text)
   {
      label_.setText(text);

      // Screen readers read this instead of the label. It names the mode, so that
      // they convey what the icon does; the icon itself has no alt text, which
      // would repeat it.
      String announcement = constants_.infoBarAnnouncement(modeLabel_, text);
      Timers.singleShot(AriaLiveService.UI_ANNOUNCEMENT_DELAY, () -> live_.setText(announcement));
      labelRight_.clear();
   }

   /**
    * Runs an update that replaces or reattaches this bar's controls. If one of
    * them has focus, focus moves to the action with the same label afterwards, or
    * to the dismiss button if there is none.
    */
   public void updateKeepingFocus(Command update)
   {
      Element focused = DomUtils.getActiveElement();
      boolean hadFocus = DomUtils.contains(getElement(), focused);
      String focusedLabel = hadFocus ? focused.getInnerText() : null;

      update.execute();

      if (!hadFocus)
         return;

      for (Widget action : labelRight_)
      {
         if (StringUtil.equals(action.getElement().getInnerText(), focusedLabel))
         {
            action.getElement().focus();
            return;
         }
      }
      dismiss_.setFocus(true);
   }

   public int getHeight()
   {
      return 19;
   }
   
   public void setTextWithAction(String text, String actionLabel, Command command)
   {
      setText(text);
      labelRight_.add(label(actionLabel, command));
   }
   
   public void showRequiredPackagesMissingWarning(List<String> packages,
                                                  Command onInstall,
                                                  Command onDismiss)
   {
      String message;
      
      int n = packages.size();
      if (n == 1)
      {
         message = constants_.package1Message(packages.get(0));
      }
      else if (n == 2)
      {
         message = constants_.packages2Message(packages.get(0),packages.get(1));
      }
      else if (n == 3)
      {
         message = constants_.packages3Message(packages.get(0),packages.get(1),packages.get(2));
      }
      else
      {
         message = constants_.otherPackagesMessage(packages.get(0),packages.get(1),packages.get(2));
      }
      
      setText(message);

      labelRight_.add(label(constants_.installText(), () -> {
         onInstall.execute();
      }));

      labelRight_.add(label(constants_.dontShowForThisFile(), () -> {
         onDismiss.execute();
      }));
   }
   
   public void showPanmirrorFormatChanged(Command onReload)
   {
      setText(constants_.showPanmirrorText());
      labelRight_.clear();
      labelRight_.add(label(constants_.reloadNowText(), () -> {
         onReload.execute();
      }));
   }
   
   public void showTexInstallationMissingWarning(String message,
                                                 Command onInstall)
   {
      setText(message);
      labelRight_.add(label(constants_.installTinyTexText(), () -> { onInstall.execute(); }));
   }
   
   public void showReadOnlyWarning(List<String> alternatives)
   {
      if (alternatives.size() == 0)
      {
         setText(constants_.showReadOnlyWarningText());
      }
      else
      {
         setText(constants_.showReadOnlyWarningGeneratedText());
         for (String alternative : alternatives)
         {
            labelRight_.add(label(alternative, () -> {
               Session session = RStudioGinjector.INSTANCE.getSession();
               FileTypeRegistry registry = RStudioGinjector.INSTANCE.getFileTypeRegistry();
               FileSystemItem projDir = session.getSessionInfo().getActiveProjectDir();
               FileSystemItem targetItem = FileSystemItem.createFile(projDir.completePath(alternative));
               registry.editFile(targetItem);
            }));
         }
      }
   }
   
   private Label label(String text, Command onClick)
   {
      HyperlinkLabel label = new HyperlinkLabel(text, onClick);
      label.setAlwaysUnderline(true);

      // match the message's color, which suits both light and dark themes
      label.getElement().getStyle().setColor("inherit");
      label.getElement().getStyle().setMarginLeft(5, Unit.PX);
      label.getElement().getStyle().setWhiteSpace(WhiteSpace.NOWRAP);
      return label;
   }

   private final String modeLabel_;

   @UiField
   protected DockLayoutPanel container_;
   @UiField(provided = true)
   protected DecorativeImage icon_;
   @UiField
   protected Label label_;
   @UiField
   protected Label live_;
   @UiField(provided = true)
   protected HorizontalPanel labelRight_;
   @UiField
   ImageButton dismiss_;

   interface MyBinder extends UiBinder<Widget, InfoBar>{}
   private static MyBinder binder = GWT.create(MyBinder.class);
   private static final CoreClientConstants constants_ = GWT.create(CoreClientConstants.class);
}
