/*
 * HelpInfoPanel.java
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
package org.rstudio.studio.client.workbench.views.console.shell.assist;

import java.util.Map;

import org.rstudio.core.client.BrowseCap;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.MathUtil;
import org.rstudio.core.client.SafeHtmlUtil;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.RStudioFrame;
import org.rstudio.studio.client.application.ui.RStudioThemes;
import org.rstudio.studio.client.common.codetools.RCompletionType;
import org.rstudio.studio.client.workbench.views.console.ConsoleConstants;
import org.rstudio.studio.client.workbench.views.console.ConsoleResources;
import org.rstudio.studio.client.workbench.views.help.model.HelpInfo;

import com.google.gwt.core.client.GWT;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.FlowPanel;
import com.google.gwt.user.client.ui.HTML;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.PopupPanel;
import com.google.gwt.user.client.ui.ScrollPanel;
import com.google.gwt.user.client.ui.VerticalPanel;

public class HelpInfoPopupPanel extends PopupPanel
{
   public HelpInfoPopupPanel()
   {
      super();
      consoleStyles_ = ConsoleResources.INSTANCE.consoleStyles();

      FlowPanel outer = new FlowPanel();

      scrollPanel_.add(vpanel_);
      vpanel_.setStylePrimaryName(consoleStyles_.functionInfo());
      vpanel_.setWidth("100%");
      outer.add(scrollPanel_);
      
      f1prompt_ = new Label(constants_.f1prompt());
      f1prompt_.setStylePrimaryName(consoleStyles_.promptFullHelp());
      outer.add(f1prompt_);

      setWidget(outer);
      // Every help popup gets the same element id, so give the content a
      // unique one for the list item that it describes to point at.
      DomUtils.ensureHasId(outer.getElement());
      descriptionId_ = outer.getElement().getId();
      setVisible(false);
      setStylePrimaryName(RES.styles().helpPopup());
      ElementIds.assignElementId(this, ElementIds.POPUP_COMPLETIONS_HELP);
      
      if (RStudioThemes.usesScrollbars())
         addStyleName("rstudio-themes-scrollbars");
      
      // Normally, I'd apply this via CSS styles, but Safari refuses to
      // acknowledge my attempts to do so and so I must hack it in here
      // https://github.com/rstudio/rstudio/issues/10821
      if (BrowseCap.isSafari())
      {
         outer.getElement().getStyle().setProperty("transform", "translateZ(0)");
         getElement().getStyle().setProperty("transform", "translateZ(0)");
      }
      
      timer_ = new Timer() {
         public void run()
         {
            scrollPanel_.setVisible(false);
            f1prompt_.setVisible(false);
            vpanel_.clear();
            setVisible(false);
         }
      };
   }

   public void displayHelp(HelpInfo.ParsedInfo help)
   {
      timer_.cancel();
      vpanel_.clear();

      int type = help.getType();
      boolean titleShown = false;
      if (type != RCompletionType.DATAFRAME)
      {
         Label lblSig;
         String signature = help.getFunctionSignature();
         if (StringUtil.isNullOrEmpty(signature))
         {
            lblSig = new Label(help.getTitle());
            lblSig.setStylePrimaryName(consoleStyles_.packageName());
            vpanel_.add(lblSig);
            titleShown = true;
         }
         else if (!StringUtil.equals(signature, "-"))
         {
            lblSig = new Label(signature);
            lblSig.setStylePrimaryName(consoleStyles_.functionInfoSignature());
            vpanel_.add(lblSig);
         }
      }
      
      // without a signature, the title already heads the help
      String title = help.getTitle();
      if (!titleShown && !StringUtil.isNullOrEmpty(title))
      {
         Label lblTitle = new Label(title);
         lblTitle.setStylePrimaryName(RES.styles().helpTitleText());
         vpanel_.add(lblTitle);
      }
      
      String description = help.getDescription();
      if (!StringUtil.isNullOrEmpty(description))
      {
         HTML htmlDesc = new HTML(description);
         if (type == RCompletionType.COLUMN)
            htmlDesc.setStylePrimaryName(RES.styles().helpGlimpseText());
         else
            htmlDesc.setStylePrimaryName(RES.styles().helpBodyText());

         vpanel_.add(htmlDesc);
      }
   
      String viewUrl = help.getViewUrl();
      if (viewUrl != null)
      {
         RStudioFrame frame = new RStudioFrame(constants_.dataPreviewTitle(), viewUrl);
         frame.setWidth("100%");
         frame.getIFrame().setFrameBorder(0);
         vpanel_.add(frame);
      }

      doDisplay(help.hasHelp());
   }
   
   public void displayParameterHelp(String name, String description)
   {
      displayParameterHelp(name, description, true);
   }
   
   public void displayParameterHelp(String name, String description, boolean showF1Help)
   {
      timer_.cancel();
      vpanel_.clear();
      
      if (name != null)
      {
         Label lblSig = new Label(name);
         lblSig.setStylePrimaryName(consoleStyles_.paramInfoName());
         vpanel_.add(lblSig);
      }
      
      HTML htmlDesc = new HTML(description);
      htmlDesc.setStylePrimaryName(RES.styles().helpBodyText());
      vpanel_.add(htmlDesc);
      
      doDisplay(showF1Help);
   }
   
   public void displayParameterHelp(Map<String, String> help, String name)
   {
      String description = help.get(name);
      if (description == null)
      {
         clearHelp(false);
         return;
      }
      
      displayParameterHelp(name, description);
   }
   
   
   public void displayPackageHelp(HelpInfo.ParsedInfo help)
   {
      timer_.cancel();
      vpanel_.clear();

      String title = help.getTitle();
      if (title != null)
      {
         Label label = new Label(title);
         label.setStylePrimaryName(consoleStyles_.packageName());
         vpanel_.add(label);
      }
      
      HTML htmlDesc = new HTML(help.getDescription());
      htmlDesc.setStylePrimaryName(RES.styles().helpBodyText());
      vpanel_.add(htmlDesc);

      doDisplay();
   }
   
   
   public void displaySnippetHelp(String contents)
   {
      timer_.cancel();
      vpanel_.clear();

      // contents can be null when the snippet is missing for the active mode
      // (#18425); the caller hides the popup for null or empty contents
      Label contentsLabel = new Label(StringUtil.notNull(contents).replace("\t", "  "));
      contentsLabel.addStyleName(RES.styles().snippetText());
      vpanel_.add(contentsLabel);
      
      doDisplay(false);
   }

   public void displayRoxygenHelp(String title, String description, boolean hasVignette)
   {
      timer_.cancel();
      vpanel_.clear();
      
      HTML label = new HTML(
         SafeHtmlUtil.highlightSnippet(title, RES.styles().roxygenSnippet())
      );
      label.setStylePrimaryName(RES.styles().roxygenTitle());
      vpanel_.add(label);
      
      HTML contents = new HTML(description);
      contents.addStyleName(RES.styles().roxygenText());
      vpanel_.add(contents);
      
      doDisplay(hasVignette);
   }

   public void clearHelp(boolean downloadOperationPending)
   {
      f1prompt_.setVisible(false);
      timer_.cancel();
      if (downloadOperationPending)
         timer_.schedule(170);
      else
         timer_.run();
   }
   
   private void doDisplay()
   {
      doDisplay(true);
   }
   
   private void doDisplay(boolean showF1Prompt)
   {
      vpanel_.setVisible(true);
      f1prompt_.setVisible(showF1Prompt);
      scrollPanel_.setVisible(true);
      
      int height = MathUtil.clamp(vpanel_.getOffsetHeight(), 40, 240);
      scrollPanel_.setHeight(height + "px");
   }
   
   /**
    * The id of the element holding the help, for aria-describedby.
    */
   public String getDescriptionId()
   {
      return descriptionId_;
   }

   private final ScrollPanel scrollPanel_ = new ScrollPanel();
   private final String descriptionId_;
   private final VerticalPanel vpanel_ = new VerticalPanel();
   private final Timer timer_;
   private final ConsoleResources.ConsoleStyles consoleStyles_;
   private Label f1prompt_;
   
   private static HelpInfoPopupPanelResources RES =
         HelpInfoPopupPanelResources.INSTANCE;
   
   static {
      RES.styles().ensureInjected();
   }
   private static final ConsoleConstants constants_ = GWT.create(ConsoleConstants.class);
}
