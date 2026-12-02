/*
 * RSConnectDeploy.java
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
package org.rstudio.studio.client.rsconnect.ui;

import java.util.ArrayList;
import java.util.List;

import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import org.rstudio.core.client.CommandWithArg;
import org.rstudio.core.client.Debug;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.JsArrayUtil;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.js.JsUtil;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.widget.FormLabel;
import org.rstudio.core.client.widget.HyperlinkLabel;
import org.rstudio.core.client.widget.ModalDialog;
import org.rstudio.core.client.widget.Operation;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.core.client.widget.ProgressOperation;
import org.rstudio.core.client.widget.ProgressOperationWithInput;
import org.rstudio.core.client.widget.ThemedButton;
import org.rstudio.core.client.widget.VerticalSpacer;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.common.FileDialogs;
import org.rstudio.studio.client.common.FilePathUtils;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.HelpLink;
import org.rstudio.studio.client.rsconnect.RSConnect;
import org.rstudio.studio.client.rsconnect.RsconnectConstants;
import org.rstudio.studio.client.rsconnect.model.RSConnectAccount;
import org.rstudio.studio.client.rsconnect.model.RSConnectAppName;
import org.rstudio.studio.client.rsconnect.model.RSConnectApplicationInfo;
import org.rstudio.studio.client.rsconnect.model.RSConnectApplicationResult;
import org.rstudio.studio.client.rsconnect.model.RSConnectDeploymentFiles;
import org.rstudio.studio.client.rsconnect.model.RSConnectDeploymentRecord;
import org.rstudio.studio.client.rsconnect.model.RSConnectPublishResult;
import org.rstudio.studio.client.rsconnect.model.RSConnectPublishSettings;
import org.rstudio.studio.client.rsconnect.model.RSConnectPublishSource;
import org.rstudio.studio.client.rsconnect.model.RSConnectServerOperations;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.workbench.prefs.model.UserState;

import com.google.gwt.aria.client.Id;
import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.core.client.Scheduler.ScheduledCommand;
import com.google.gwt.dom.client.Style.FontWeight;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.event.dom.client.ChangeEvent;
import com.google.gwt.event.dom.client.ChangeHandler;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.resources.client.ClientBundle;
import com.google.gwt.resources.client.CssResource;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.uibinder.client.UiBinder;
import com.google.gwt.uibinder.client.UiField;
import com.google.gwt.user.client.Command;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.ui.Anchor;
import com.google.gwt.user.client.ui.Composite;
import com.google.gwt.user.client.ui.HTMLPanel;
import com.google.gwt.user.client.ui.HorizontalPanel;
import com.google.gwt.user.client.ui.Image;
import com.google.gwt.user.client.ui.InlineLabel;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.ListBox;
import com.google.gwt.user.client.ui.VerticalPanel;
import com.google.gwt.user.client.ui.Widget;
import com.google.inject.Inject;

public class RSConnectDeploy extends Composite
                             implements AppNameTextbox.Host
{
   private static RSConnectDeployUiBinder uiBinder = GWT
         .create(RSConnectDeployUiBinder.class);

   interface RSConnectDeployUiBinder extends UiBinder<Widget, RSConnectDeploy>
   {
   }
   
   public interface DeployStyle extends CssResource
   {
      String accountAnchor();
      String accountEntry();
      String accountList();
      String accountListCondensed();
      String appDetailsPanel();
      String appErrorMessage();
      String appErrorPanel();
      String appWarningIcon();
      String controlLabel();
      String deployIllustration();
      String deployLabel();
      String descriptionPanel();
      String envVarsLabel();
      String fileList();
      String firstControlLabel();
      String gridControl();
      String launchCheck();
      String normalStatus();
      String otherStatus();
      String progressPanel();
      String rootCell();
      String source();
      String sourceDestLabels();
      String statusLabel();
      String transferArrow();
      String urlAnchor();
      String wizard();
      String wizardDeployPage();
      String wizardMainWidget();
   }
   
   public interface DeployResources extends ClientBundle
   {
      @Source("publishShinyIllustration_2x.png")
      ImageResource publishShinyIllustration2x();

      @Source("publishShinyIllustrationDark_2x.png")
      ImageResource publishShinyIllustrationDark2x();

      @Source("publishRmdIllustration_2x.png")
      ImageResource publishRmdIllustration2x();

      @Source("publishRmdIllustrationDark_2x.png")
      ImageResource publishRmdIllustrationDark2x();

      @Source("publishPlotIllustration_2x.png")
      ImageResource publishPlotIllustration2x();

      @Source("publishPlotIllustrationDark_2x.png")
      ImageResource publishPlotIllustrationDark2x();

      @Source("publishPresentationIllustration_2x.png")
      ImageResource publishPresentationIllustration2x();

      @Source("publishPresentationIllustrationDark_2x.png")
      ImageResource publishPresentationIllustrationDark2x();

      @Source("publishHTMLIllustration_2x.png")
      ImageResource publishHTMLIllustration2x();

      @Source("publishHTMLIllustrationDark_2x.png")
      ImageResource publishHTMLIllustrationDark2x();

      @Source("RSConnectDeploy.css")
      DeployStyle style();
   }
   
   public static DeployResources RESOURCES = GWT.create(DeployResources.class);

   public enum ServerType {
      RSCONNECT,
      CONNECT_CLOUD,
      RSPUBS,
      POSITCLOUD_DEPRECATED,
      SHINYAPPS
   }
   
   public static class EnvironmentVariablesDialog extends ModalDialog<List<String>>
   {
      public EnvironmentVariablesDialog(String contentType,
                                        List<String> envVars,
                                        OperationWithInput<List<String>> onClosed,
                                        Operation onCancel)
      {
         super(
               constants_.environmentVariablesDialogTitle(),
               Roles.getDialogRole(),
               onClosed,
               onCancel);
         setThemeAware(true);

         HelpLink publishLink = HelpLink.createExternal(
               constants_.environmentVariablesHelpLinkLabel(),
               "https://docs.posit.co/connect/admin/process-management/index.html#environment-variables");
         publishLink.getElement().getStyle().setMarginTop(4, Unit.PX);
         addLeftWidget(publishLink);
         
         container_ = new VerticalPanel();
         container_.setWidth("100%");
         container_.setHeight("100%");
         
         listBox_ = new ListBox();
         if (envVars.isEmpty())
         {
            setOkButtonVisible(false);
            setCancelButtonCaption(constants_.close());
            
            VerticalPanel containerPanel = new VerticalPanel();
            containerPanel.setWidth("360px");
            Label noEnvVarsLabel = new Label(constants_.noEnvVarsAvailable());
            containerPanel.add(noEnvVarsLabel);
            containerPanel.add(new VerticalSpacer("12px"));
            container_.add(containerPanel);
         }
         else
         {
            setWidth("360px");
            setHeight("300px");
         
            container_.add(new FormLabel(constants_.envVarsSelectMessage(contentType), listBox_));
            container_.add(new VerticalSpacer("12px"));

            listBox_.setHeight("200px");
            listBox_.setMultipleSelect(true);
            listBox_.setWidth("100%");

            for (String envVar : envVars)
            {
               listBox_.addItem(envVar);
            }

            container_.add(listBox_);
         }
         
      }

      @Override
      protected Widget createMainWidget()
      {
         return container_;
      }
      
      @Override
      protected List<String> collectInput()
      {
         List<String> values = new ArrayList<String>();
         
         for (int i = 0, n = listBox_.getItemCount(); i < n; i++)
         {
            if (listBox_.isItemSelected(i))
            {
               values.add(listBox_.getItemText(i));
            }
         }
         
         return values;
      }
      
      public void setItemSelected(String item)
      {
         for (int i = 0, n = listBox_.getItemCount(); i < n; i++)
         {
            if (StringUtil.equals(listBox_.getItemText(i), item))
            {
               listBox_.setItemSelected(i, true);
               break;
            }
         }
      }
      
      private final VerticalPanel container_;
      private final ListBox listBox_;
   }
   
   public RSConnectDeploy(RSConnectPublishSource source,
                          final int contentType,
                          RSConnectDeploymentRecord fromPrevious,
                          boolean asWizard)
   {
      if (source != null)
      {
         forDocument_ = source.isDocument();
      }
      else
      {
         forDocument_ = asWizard;
      }
      
      contentType_ = contentType;
      fromPrevious_ = fromPrevious;
      
      // import static/code and single/multiple settings from previous
      // deployment, if we have one
      if (fromPrevious != null)
      {
         asMultipleRmd_ = fromPrevious.getAsMultiple();
         asStatic_ = fromPrevious.getAsStatic();
      }
      
      // inject dependencies 
      RStudioGinjector.INSTANCE.injectMembers(this);
      
      // create UI
      initWidget(uiBinder.createAndBindUi(this));
      style_ = RESOURCES.style();
      nameLabel_.setFor(appName_.getTextBox());
      accountList_.setLabelledBy(accountListLabel_.getElement());
      ElementIds.assignElementId(fileListLabel_, ElementIds.RSC_FILES_LIST_LABEL);
      Roles.getListboxRole().set(fileListPanel_.getElement());
      Roles.getListboxRole().setAriaLabelledbyProperty(fileListPanel_.getElement(),
         Id.of(fileListLabel_.getElement()));

      if (asWizard)
      {
         deployIllustration_.setVisible(false);
         rootPanel_.addStyleName(style_.wizard());
         hideCheckUncheckAllButton();
      }

      final boolean rsConnectEnabled = 
         userState_.enableRsconnectPublishUi().getGlobalValue();
      
      // Invoke the "add account" wizard if either Shiny app or Connect enabled
      if (contentType == RSConnect.CONTENT_TYPE_APP || rsConnectEnabled)
      {
         addAccountAnchor_.setClickHandler(() ->
         {
            OperationWithInput<Boolean> onCompleted = (successful) ->
            {
               if (successful)
               {
                  accountList_.refreshAccountList();
               }
            };

            if (serverType_ != null)
            {
               connector_.showAccountWizard(false, serverType_, onCompleted);
            }
            else
            {
               boolean withCloudOption =
                     contentType == RSConnect.CONTENT_TYPE_APP ||
                     contentType == RSConnect.CONTENT_TYPE_APP_SINGLE;
               connector_.showAccountWizard(false, withCloudOption, onCompleted);
            }
         });
      }
      else
      {
         // if not deploying a Shiny app and RSConnect UI is not enabled, then
         // there's no account we can add suitable for this content
         addAccountAnchor_.setVisible(false);
      }
      
      createNewAnchor_.setClickHandler(() ->
      {
         display_.showMessage(GlobalDisplay.MSG_INFO, 
               constants_.createNewAccount(),
               constants_.createNewAccountMessage());
      });

      checkUncheckAllButton_.getElement().getStyle().setMarginLeft(0, Unit.PX);
      checkUncheckAllButton_.addClickHandler(new ClickHandler()
      {
         @Override
         public void onClick(ClickEvent arg0)
         {
            checkUncheckAll();
         }
      });

      addFileButton_.setVisible(forDocument_);
      addFileButton_.addClickHandler(new ClickHandler()
      {
         @Override
         public void onClick(ClickEvent arg0)
         {
            onAddFileClick();
         }
      });
      
      envVarsButton_.addClickHandler(new ClickHandler()
      {
         @Override
         public void onClick(ClickEvent arg0)
         {
            server_.getDeploymentEnvVars(new ServerRequestCallback<JsArrayString>()
            {
               @Override
               public void onResponseReceived(JsArrayString envVars)
               {
                  EnvironmentVariablesDialog dialog = new EnvironmentVariablesDialog(
                        appContentType(),
                        JsUtil.toList(envVars),
                        new OperationWithInput<List<String>>()
                        {
                           @Override
                           public void execute(List<String> envVars)
                           {
                              appEnvVars_ = envVars;
                              updateEnvVarsLabel();
                           }
                        },
                        new Operation()
                        {
                           @Override
                           public void execute()
                           {
                              appEnvVars_.clear();;
                              updateEnvVarsLabel();
                           }
                        });
                  
                  for (String envVar : appEnvVars_)
                  {
                     dialog.setItemSelected(envVar);
                  }
                  
                  dialog.showModal();
               }
               
               @Override
               public void onError(ServerError error)
               {
                  Debug.logError(error);
               }
            });
         }
      });
      
      previewButton_.getElement().getStyle().setMarginLeft(0, Unit.PX);
      previewButton_.addClickHandler(new ClickHandler()
      {
         @Override
         public void onClick(ClickEvent arg0)
         {
            if (display_ != null && !StringUtil.isNullOrEmpty(
                  source_.getDeployFile()))
            {
               display_.showHtmlFile(source_.getDeployFile());
            }
         }
      });
      
      // If we're loading a previous deployment, hide new app name fields
      if (fromPrevious_ != null)
      {
         newAppPanel_.setVisible(false);
      }
      
      // If we already know the source, apply it
      if (source_ != null)
      {
         applySource();
      }
   }
   
   @Inject
   public void initialize(RSConnectServerOperations server, 
                          RSAccountConnector connector,    
                          GlobalDisplay display,
                          UserState state)
   {
      server_ = server;
      connector_ = connector;
      display_ = display;
      userState_ = state;
      // posit.cloud should be enabled for static and non-static content
      accountList_ = new RSConnectAccountList(server_, display_, false, 
            !asStatic_, true, constants_.publishFromAccount());
      appName_ = new AppNameTextbox(this);
      
      // when the account list finishes populating, select the account from the
      // previous deployment if we have one
      accountList_.setOnRefreshCompleted(new Operation() {
         @Override
         public void execute()
         {
            if (fromPrevious_ != null)
            {
               // when re-deploying, select the account used the last time 
               // around
               accountList_.selectAccount(fromPrevious_.getAccount());
            }
            else
            {
               // when doing a first-time publish, select the account the user
               // prefers (currently this just tracks the last account used)
               RSConnectAccount preferred = 
                     userState_.publishAccount().getGlobalValue().cast();
               if (preferred != null)
               {
                  accountList_.selectAccount(preferred);
               }
               
               // validate the app name now that we have an account selected
               appName_.validateAppName();
            }

            if (onAccountChanged_ != null)
               onAccountChanged_.execute();
         }
      });
      
      // when the user selects a different account, show the appropriate UI
      addAccountChangeHandler(new ChangeHandler()
      {
         @Override
         public void onChange(ChangeEvent arg0)
         {
            if (fromPrevious_ != null)
            {
               // re-fetch based on new account (maybe the other account has access)
               setPreviousInfo();
            }
            else
            {
               // re-validate app name as different accounts have different
               // name restrictions
               appName_.validateAppName();
            }
            updateEnvVarsUI();

            if (onAccountChanged_ != null)
               onAccountChanged_.execute();
         }
      });
   }
    
   public void setSourceDir(String dir)
   {
      dir = StringUtil.shortPathName(FileSystemItem.createDir(dir), 250);
      deployLabel_.setText(dir);
   }
   
   public void setDefaultAccount(RSConnectAccount account)
   {
      accountList_.selectAccount(account);
   }
   
   public int setAccountList(JsArray<RSConnectAccount> accounts)
   {
      return accountList_.setAccountList(accounts);
   }
   
   public void addFileToList(String path)
   {
      addFile(path, true);
   }
   
   public ArrayList<String> getFileList()
   {
      return getCheckedFileList(true);
   }
   
   public ArrayList<String> getIgnoredFileList()
   {
      return getCheckedFileList(false);
   }
   
   public void showAppInfo(RSConnectApplicationInfo info)
   {
      if (info != null)
      {
         String url = info.getConfigUrl();
         if (StringUtil.isNullOrEmpty(url))
            url = info.getUrl();
         
         urlAnchor_.setText(url);
         urlAnchor_.setHref(url);
         // appEnvVars_ = JsUtil.toList(info.getEnvVars());
         updateEnvVarsLabel();
      }
      
      appDetailsPanel_.setVisible(true);

      if (isUpdate())
      {
         appInfoPanel_.setVisible(true);
         newAppPanel_.setVisible(false);
         if (onDeployEnabled_ != null)
            onDeployEnabled_.execute();
      }
   }
   
   public HandlerRegistration addAccountChangeHandler(ChangeHandler handler)
   {
      return accountList_.addChangeHandler(handler);
   }

   public void setOnDeployEnabled(Command cmd)
   {
      appName_.setOnNameIsValid(cmd);
      onDeployEnabled_ = cmd;
   }
   
   public void setOnDeployDisabled(Command cmd)
   {
      appName_.setOnNameIsInvalid(cmd);
      onDeployDisabled_ = cmd;
   }
   
   public DeployStyle getStyle()
   {
      return style_;
   }
   
   public void onActivate(ProgressIndicator indicator)
   {
      populateAccountList(indicator, false);
      populateDeploymentFiles(indicator);
   }
   
   public void setPublishSource(RSConnectPublishSource source,
                                int contentType, boolean asMultipleRmd, boolean asStatic,
                                ServerType serverType)
   {
      source_ = source;
      contentType_ = contentType;
      asMultipleRmd_ = asMultipleRmd;
      serverType_ = serverType;

      boolean rsConnectEnabled =
         userState_.enableRsconnectPublishUi().getGlobalValue() &&
            (serverType == ServerType.RSCONNECT || serverType == null);

      boolean connectCloudEnabled =
         serverType == ServerType.CONNECT_CLOUD || serverType == null;

      boolean needsRefresh = false;

      if (rsConnectEnabled != accountList_.getShowConnectAccounts())
      {
         accountList_.setShowConnectAccounts(rsConnectEnabled);
         needsRefresh = true;
      }

      if (connectCloudEnabled != accountList_.getShowConnectCloudAccounts())
      {
         accountList_.setShowConnectCloudAccounts(connectCloudEnabled);
         needsRefresh = true;
      }

      // we want to show ShinyApps.io accounts only for Shiny content
      if (source.isShiny() != accountList_.getShowShinyAppsAccounts())
      {
         accountList_.setShowShinyAppsAccounts(source.isShiny());
         needsRefresh = true;
      }

      if (needsRefresh)
         accountList_.refreshAccountList();
      
      asStatic_ = asStatic;

      applySource();
   }
   
   public void focus()
   {
      appName_.setFocus(true);
   }

   /**
    * Whether an account to publish to is selected.
    */
   public boolean hasAccount()
   {
      return getSelectedAccount() != null;
   }

   /**
    * Set a command to run when the selected account may have changed.
    */
   public void setOnAccountChanged(Command cmd)
   {
      onAccountChanged_ = cmd;
   }
   
   public RSConnectPublishResult getResult() 
   {
      // compose the list of files that have been manually added; we want to
      // include all the ones the user added but didn't later uncheck, so
      // cross-reference the list we kept with the one returned by the dialog
      ArrayList<String> deployFiles = getFileList();
      ArrayList<String> additionalFiles = new ArrayList<>();
      for (String filePath: filesAddedManually_)
      {
         if (deployFiles.contains(filePath))
         {
            additionalFiles.add(filePath);
         }
      }
      
      String appTitle = appName_.getTitle();
      
      // if we're redeploying to the same account, use the previous app name;
      // otherwise, read the new name the user's entered
      String appName = isUpdate() ?
            fromPrevious_.getName() : appName_.getName();
            
      // if this was new content, set this account as the default to use for 
      // new content
      if (fromPrevious_ == null && 
          !getSelectedAccount().equals(
                userState_.publishAccount().getGlobalValue()))
      {
         userState_.publishAccount().setGlobalValue(getSelectedAccount());
         userState_.writeState();
      }
      
      return new RSConnectPublishResult(
            appName, 
            isUpdate() ? null : appTitle,
            isUpdate() ? fromPrevious_.getAppId() : null,
            getSelectedAccount(), 
            source_,
            new RSConnectPublishSettings(deployFiles, 
               additionalFiles, 
               getIgnoredFileList(),
               appEnvVars_,
               asMultipleRmd_,
               asStatic_),
            isUpdate());
   }
   
   public void validateResult(final OperationWithInput<Boolean> onComplete)
   {
      if (isUpdate())
      {
         // no need to validate names for updates
         onComplete.execute(true);
      }
      else
      {
         // if the name isn't valid to begin with, we know the result immediately
         if (!appName_.isValid())
         {
            appName_.validateAppName();
            onComplete.execute(false);
            focus();
            return;
         }
      
         // see if there's an app with this name before running the deploy
         checkForExistingApp(getSelectedAccount(), appName_.getName(), 
               new OperationWithInput<Boolean>()
               {
                  @Override
                  public void execute(Boolean valid)
                  {
                     onComplete.execute(valid);
                     if (!valid)
                        focus();
                  }
               });
      }
   }
   
   public void setUnsanitizedAppName(String name)
   {
      appName_.setTitle(name);
      appName_.validateAppName();
   }

   @Override
   public boolean supportsTitle()
   {
      if (getSelectedAccount() == null)
         return true;
      else
         return !getSelectedAccount().isShinyAppsAccount();
   }

   @Override
   public void generateAppName(String title,
         final CommandWithArg<RSConnectAppName> result)
   {
      // don't generate a name if no source or account is present (we'll
      // generate one once the source has been acquired)
      if (source_ == null || getSelectedAccount() == null)
         return;
      
      server_.generateAppName(title, 
            source_.getDeployKey(), 
            getSelectedAccount().getName(), 
            new ServerRequestCallback<RSConnectAppName>()
            {
               @Override
               public void onResponseReceived(RSConnectAppName name)
               {
                  result.execute(name);
               }

               @Override
               public void onError(ServerError error)
               {
                  Debug.logError(error);
                  result.execute(null);
               }
            });
   }

   // Private methods --------------------------------------------------------
   
   private void setFileList(ArrayList<String> files,
         ArrayList<String> additionalFiles, ArrayList<String> ignoredFiles)
   {
      fileChecks_ = new ArrayList<>();
      
      // clear existing file list
      fileListPanel_.clear(); 
      for (int i = 0; i < files.size(); i++)
      {
         boolean checked = true;
         boolean add = true;
         
         // if this file is marked ignored, uncheck it
         if (ignoredFiles != null)
         {
            for (int j = 0; j < ignoredFiles.size(); j++)
            {
               if (ignoredFiles.get(j) == files.get(i))
               {
                  checked = false; 
                  break;
               }
            }
         }

         // if this file is marked additional, don't add it twice (we're about
         // to add the additional files separately below)
         if (additionalFiles != null)
         {
            for (int j = 0; j < additionalFiles.size(); j++)
            {
               if (additionalFiles.get(j) == files.get(i))
               {
                  add = false; 
                  break;
               }
            }
         }

         if (add)
         {
            addFile(files.get(i), checked);
         }
      }

      // add any additional files 
      if (additionalFiles != null)
      {
         for (int i = 0; i < additionalFiles.size(); i++)
         {
            addFile(additionalFiles.get(i), true);
         }
      }
      
      // hide check/uncheck all button if there are only a few files
      if (fileChecks_.size() < 3)
      {
         hideCheckUncheckAllButton();
      }
   }
   
   private RSConnectAccount getSelectedAccount()
   {
      if (accountList_.isVisible())
         return accountList_.getSelectedAccount();
      else if (accountEntryPanel_.isVisible())
         return accountEntry_.getAccount();
      else
         return null;
   }
   
   private void hideCheckUncheckAllButton()
   {
      checkUncheckAllButton_.setVisible(false);
      addFileButton_.getElement().getStyle().setMarginLeft(0, Unit.PX);
   }
   
   private void setPreviousInfo()
   {
      // when the dialog is servicing a redeploy, find information on the
      // content as currently deployed
      if (fromPrevious_ != null)
      {
         appProgressName_.setText(fromPrevious_.getName());
         appExistingName_.setText(fromPrevious_.getDisplayName());
         appProgressPanel_.setVisible(true);
         appInfoPanel_.setVisible(true);
         appErrorPanel_.setVisible(false);
         
         // default to details supplied by record, but use selected account instead if we know it
         String accountName = fromPrevious_.getAccountName();
         String server = fromPrevious_.getServer();
         RSConnectAccount account = accountList_.getSelectedAccount();
         if (account != null)
         {
            accountName = account.getName();
            server = account.getServer();
         }

         if (!StringUtil.isNullOrEmpty(fromPrevious_.getAppId()))
         {
            // we know this app's ID, so get its details directly
            server_.getRSConnectApp(
                  fromPrevious_.getAppId(),
                  accountName,
                  server,
                  fromPrevious_.getHostUrl(),
                  new ServerRequestCallback<RSConnectApplicationResult>()
                  {
                     @Override
                     public void onResponseReceived(
                           RSConnectApplicationResult info)
                     {
                        appProgressPanel_.setVisible(false);
                        if (info.getApp() != null)
                        {
                           // we found the app by ID; show its info directly
                           // without requiring a name match (the app's name on
                           // the server may differ from the local record, e.g.
                           // on Connect Cloud where the API doesn't return a
                           // name field)
                           showAppInfo(info.getApp());
                        }
                        else if (!StringUtil.isNullOrEmpty(info.getError()))
                        {
                           onAppsReceived_.onError(info.getError());
                        }
                        else
                        {
                           onAppsReceived_.onError(constants_.errorRetrievingApplicationAppId(
                             fromPrevious_.getAppId()));
                        }
                     }

                     @Override
                     public void onError(ServerError error)
                     {
                        onAppsReceived_.onError(error);
                     }
                  });
         }
         else
         {
            // we don't know the app ID, get the apps by name
            server_.getRSConnectAppList(
                  fromPrevious_.getAccountName(), 
                  fromPrevious_.getServer(), 
                  onAppsReceived_);
            }
      }
   }
   
   private void setSingleAccount(RSConnectAccount account)
   {
      accountEntry_.setAccount(account);
      accountEntryPanel_.setVisible(true);
   }
   
   private void populateAccountList(final ProgressIndicator indicator,
         final boolean isRetry,
         JsArray<RSConnectAccount> accounts)
   {
      // if we're updating a deployment, check to see if there's a match
      if (fromPrevious_ != null)
      {
         boolean matched = false;
         JsArray<RSConnectAccount> serverList = JsArray.createArray().cast();
         for (int i = 0; i < accounts.length(); i++)
         {
            if (accounts.get(i).equals(fromPrevious_.getAccount()))
            {
               // show just this account, and hide the account list
               setSingleAccount(accounts.get(i));
               accountList_.setVisible(false);
               publishFromPanel_.setVisible(false);
               
               // populate app info
               matched = true;
               break;
            }
            
            // if we haven't found a match yet, remember the account if it matches the server
            // used to deploy the app
            if (fromPrevious_.getServer() == accounts.get(i).getServer())
            {
               serverList.push(accounts.get(i));
            }
         }
         
         if (!matched)
         {
            // we're updating a deployment, but we don't have a corresponding account
            setSingleAccount(fromPrevious_.getAccount());
            publishToLabel_.setStyleName(style_.controlLabel());
            accountList_.addStyleName(style_.accountListCondensed());

            // filter to only those matching the given server
            accountList_.setAccountList(serverList);
         }
         setPreviousInfo();
         updateEnvVarsUI();

         // the account now comes from the previous deployment
         if (onAccountChanged_ != null)
            onAccountChanged_.execute();
         return;
      }

      // populate the accounts in the UI (the account display widget filters
      // based on account criteria)
      accountEntryPanel_.setVisible(false);
      publishToLabel_.setVisible(false);
      int numAccounts = setAccountList(accounts);

      // if this is our first try, ask the user to connect an account
      // since none are currently connected
      if (numAccounts == 0 && !isRetry)
      {
         OperationWithInput<Boolean> onCompleted = new OperationWithInput<Boolean>()
         {
            @Override
            public void execute(Boolean input)
            {
               populateAccountList(indicator, true);
            }
         };

         if (serverType_ != null)
         {
            connector_.showAccountWizard(accounts.length() == 0,
                  serverType_, onCompleted);
         }
         else
         {
            connector_.showAccountWizard(accounts.length() == 0,
                  source_.isShiny(), onCompleted);
         }
      }
      else
      {
         setPreviousInfo();
      }
      updateEnvVarsUI();
   }
   
   private void populateAccountList(final ProgressIndicator indicator,
                                    final boolean isRetry)
   {
       server_.getRSConnectAccountList(
            new ServerRequestCallback<JsArray<RSConnectAccount>>()
       {
         @Override
         public void onResponseReceived(JsArray<RSConnectAccount> accounts)
         {
            populateAccountList(indicator, isRetry, accounts);
         }
         
         @Override
         public void onError(ServerError error)
         {
            indicator.onError(constants_.errorRetrievingAccountsWithMessage(error.getMessage()));
            indicator.onCompleted();
         }
      });
   }
   
   private void populateDeploymentFiles(final ProgressIndicator indicator)
   {
      if (source_ == null)
         return;
      
      // if this is a self-contained document, we don't need to scrape it for
      // dependencies; just inject it directly into the list.
      if (source_.isSelfContained() && source_.isStatic() && 
          !source_.isWebsiteRmd())
      {
         if (StringUtil.isNullOrEmpty(source_.getDeployFile()))
         {
            // Make sure the dialog (e.g. publish wizard) dismisses before the message
            // is shown. In some scenarios, varying both by dialog and by platform (desktop vs.
            // server), the message is showing while the dialog is still visible but not fully
            // initialized. In another scenario, the dialog does not dismiss when
            // indicator.onCompleted() is invoked unless we delay the invocation a bit.
            Scheduler.get().scheduleDeferred(() -> {
               indicator.onCompleted();
      
               // On Desktop (macOS, at least), trying to show message here leaves the
               // publish wizard visible in an incomplete state and it doesn't dismiss
               // until the message is dismissed. A scheduleDeferred did not help, but
               // a timer works.
               Timer showMessageTimer = new Timer()
               {
                  @Override
                  public void run()
                  {
                     RStudioGinjector.INSTANCE.getGlobalDisplay().showMessage(
                           GlobalDisplay.MSG_INFO,
                           constants_.finishedDocumentNotFound(),
                           constants_.finishedDocumentNotFoundMessage());
                  }
               };
               showMessageTimer.schedule(100);
            });
            return;
         }
         ArrayList<String> files = new ArrayList<>();
         FileSystemItem selfContained = FileSystemItem.createFile(
                     source_.getDeployFile());
         files.add(selfContained.getName());
         setFileList(files, null, null);
         setPrimaryFile(selfContained.getName());
         return;
      }

      // ternary operator maps to appropriate files to list for deployment:
      // website code    - website code directory 
      // static website  - website build directory
      // document        - R Markdown document
      // non-document    - Shiny app directory
      final String fileSource = source_.isDocument() ? 
            source_.isWebsiteRmd() ? 
                  source_.isStatic() ? 
                     source_.getDeployDir() :
                     source_.getWebsiteDir() :
                  source_.getDeployFile() : 
            source_.getDeployDir();

      // getDeploymentFiles fails if we don't give it a source -- this should
      // never happen, but if it does this error message will be more useful
      if (StringUtil.isNullOrEmpty(fileSource))
      {
         indicator.onError(constants_.couldNotDetermineListToDeployReRender());
         indicator.onCompleted();
         return;
      }

      indicator.onProgress(constants_.collectingFiles());
      server_.getDeploymentFiles(
            fileSource,
            asMultipleRmd_,
            source_.isQuarto() ? source_.getSourceFile() : "",
            new ServerRequestCallback<RSConnectDeploymentFiles>()
            {
               @Override 
               public void onResponseReceived(RSConnectDeploymentFiles files)
               {
                  if (files.getDirSize() > files.getMaxSize())
                  {
                     indicator.onError(constants_.itemExceedsDeploymentSize(fileSource,
                           StringUtil.formatFileSize(files.getMaxSize())));

                  }
                  else
                  {
                     if (files.getDirList() == null || 
                         files.getDirList().length() == 0)
                     {
                        indicator.onError(constants_.couldNotDetermineListToDeploy());
                        indicator.onCompleted();
                     }
                     setFileList(
                           JsArrayUtil.fromJsArrayString(files.getDirList()), 
                           fromPrevious_ != null ?
                                 fromPrevious_.getAdditionalFiles() : null, 
                           fromPrevious_ != null ? 
                                 fromPrevious_.getIgnoredFiles() : null);
                     if (!source_.isWebsiteRmd())
                        setPrimaryFile(
                              FileSystemItem.createFile(
                                    source_.getDeployFile()).getName());
                  }
                  
                  Scheduler.get().scheduleDeferred(new ScheduledCommand()
                  {
                     @Override
                     public void execute()
                     {
                        indicator.clearProgress();
                     }
                  });
               }
               @Override
               public void onError(ServerError error)
               {
                  // we need to have a list of files to deploy to proceed
                  indicator.onError(constants_.couldNotFindFilesToDeploy(error.getMessage()));
                  indicator.onCompleted();
               }
            });
      
   }

   private void addFile(String path, boolean checked)
   {
      DirEntryCheckBox fileCheck = new DirEntryCheckBox(path);
      fileCheck.setValue(checked);
      fileListPanel_.add(fileCheck);
      fileChecks_.add(fileCheck);
   }
   
   private ArrayList<String> getCheckedFileList(boolean checked)
   {
      ArrayList<String> files = new ArrayList<>();
      if (fileChecks_ == null)
         return files;
      for (int i = 0; i < fileChecks_.size(); i++)
      {
         if (fileChecks_.get(i).getValue() == checked)
         {
            files.add(fileChecks_.get(i).getPath());
         }
      }
      return files;
   }
   
   private void onAddFileClick()
   {
      FileDialogs dialogs = RStudioGinjector.INSTANCE.getFileDialogs();
      final FileSystemItem sourceDir = 
            FileSystemItem.createDir(source_.getDeployDir());
      dialogs.openFile(constants_.selectFile(),
            RStudioGinjector.INSTANCE.getRemoteFileSystemContext(), 
            sourceDir, 
            new ProgressOperationWithInput<FileSystemItem>()
            {
               @Override
               public void execute(FileSystemItem input, 
                                   ProgressIndicator indicator)
               {
                  if (input != null)
                  {
                     String path = input.getPathRelativeTo(sourceDir);
                     if (path == null)
                     {
                        display_.showMessage(GlobalDisplay.MSG_INFO, 
                              constants_.cannotAddFile(),
                              constants_.onAddFileClickMessage(sourceDir.getPath()));
                        return;
                     }
                     else
                     {
                        // see if the file is already in the list (we don't 
                        // want to duplicate an existing entry)
                        ArrayList<String> files = getFileList();
                        for (String file: files)
                        {
                           if (file == path)
                           {
                              indicator.onCompleted();
                              return;
                           }
                        }
                        addFileToList(path);
                        filesAddedManually_.add(path);
                     }
                  }
                  indicator.onCompleted();
               }
            });
   }

   private void setPrimaryFile(String path)
   {
      if (fileChecks_ == null)
         return;

      for (int i = 0; i < fileChecks_.size(); i++)
      {
         DirEntryCheckBox fileCheck = fileChecks_.get(i);
         if (fileCheck.getPath() == path)
         {
            // don't allow the user to unselect the primary file
            fileCheck.setEnabled(false);
            
            // make this bold and move it to the top
            fileCheck.getElement().getStyle().setFontWeight(FontWeight.BOLD);
            fileListPanel_.remove(fileCheck);
            fileListPanel_.insert(fileCheck, 0);
         }
      }
   }
   
   private void applySource()
   {
      // If this is a self-contained file, don't show the file list; instead, 
      // show the description of what we're about to publish
      if (source_.isSelfContained() && source_.isStatic() && 
          !source_.isWebsiteRmd()) 
      {
         filePanel_.setVisible(false);
         descriptionPanel_.setVisible(true);
         if (contentType_ == RSConnect.CONTENT_TYPE_PLOT ||
             contentType_ == RSConnect.CONTENT_TYPE_HTML)
         {
            descriptionImage_.setResource(
                  new ImageResource2x(RSConnectResources.INSTANCE.previewPlot2x()));
         }
         else if (contentType_ == RSConnect.CONTENT_TYPE_PRES)
         {
            descriptionImage_.setResource(
                  new ImageResource2x(RSConnectResources.INSTANCE.previewPresentation2x()));
         }
         else
         {
            descriptionImage_.setResource(
                  new ImageResource2x(RSConnectResources.INSTANCE.previewDoc2x()));
         }
      }
      
      // if the app name textbox isn't populated, derive from the filename
      // (for apps, APIs, and documents--other content types use temporary filenames)
      if (appName_.getTitle().isEmpty())
      {
         if (contentType_ == RSConnect.CONTENT_TYPE_APP || 
             contentType_ == RSConnect.CONTENT_TYPE_APP_SINGLE || 
             contentType_ == RSConnect.CONTENT_TYPE_DOCUMENT ||
             contentType_ == RSConnect.CONTENT_TYPE_PLUMBER_API)
         {
            // set the app name to the filename
            String appTitle = 
                  FilePathUtils.fileNameSansExtension(source_.getSourceFile());

            // if this is a document with the name "index", guess the directory
            // as the content name rather than the file
            if (contentType_ == RSConnect.CONTENT_TYPE_DOCUMENT &&
                appTitle.toLowerCase().equals("index"))
            {
               appTitle = FilePathUtils.fileNameSansExtension(
                     source_.getDeployDir());
            }

            setUnsanitizedAppName(appTitle);
         }
         else if (contentType_ == RSConnect.CONTENT_TYPE_WEBSITE ||
            contentType_ == RSConnect.CONTENT_TYPE_QUARTO_WEBSITE)
         {
            setUnsanitizedAppName(FilePathUtils.fileNameSansExtension(
                  source_.getWebsiteDir()));
         }
      }
      
      boolean dark = useDarkDialogTheme();
      ImageResource illustration = null;
      if (contentType_ == RSConnect.CONTENT_TYPE_APP || contentType_ == RSConnect.CONTENT_TYPE_PLUMBER_API)
         illustration = new ImageResource2x(dark ?
               RESOURCES.publishShinyIllustrationDark2x() : RESOURCES.publishShinyIllustration2x());
      else if (contentType_ == RSConnect.CONTENT_TYPE_PLOT)
         illustration = new ImageResource2x(dark ?
               RESOURCES.publishPlotIllustrationDark2x() : RESOURCES.publishPlotIllustration2x());
      else if (contentType_ == RSConnect.CONTENT_TYPE_DOCUMENT)
         illustration = new ImageResource2x(dark ?
               RESOURCES.publishRmdIllustrationDark2x() : RESOURCES.publishRmdIllustration2x());
      else if (contentType_ == RSConnect.CONTENT_TYPE_HTML || contentType_ == RSConnect.CONTENT_TYPE_WEBSITE ||
               contentType_ == RSConnect.CONTENT_TYPE_QUARTO_WEBSITE)
         illustration = new ImageResource2x(dark ?
               RESOURCES.publishHTMLIllustrationDark2x() : RESOURCES.publishHTMLIllustration2x());
      else if (contentType_ == RSConnect.CONTENT_TYPE_PRES)
         illustration = new ImageResource2x(dark ?
               RESOURCES.publishPresentationIllustrationDark2x() : RESOURCES.publishPresentationIllustration2x());
      if (illustration != null)
         deployIllustration_.setResource(illustration);
   }
   
   private static boolean useDarkDialogTheme()
   {
      Element container = Document.get().getElementById("rstudio_container");
      return RStudioGinjector.INSTANCE.getUserPrefs()
                  .useDarkThemeModalDialogs().getValue() &&
             container != null &&
             container.hasClassName("rstudio-themes-dark");
   }

   private boolean isUpdate()
   {
      return fromPrevious_ != null;
   }
   
   private void checkForExistingApp(final RSConnectAccount account, 
         final String appName,
         final OperationWithInput<Boolean> onValidated)
   {
      server_.getRSConnectAppList(account.getName(), account.getServer(), 
            new ServerRequestCallback<JsArray<RSConnectApplicationInfo>>()
            {
               @Override
               public void onResponseReceived(
                     JsArray<RSConnectApplicationInfo> apps)
               {
                  String url = null;
                  for (int i = 0; i < apps.length(); i++)
                  {
                     if (apps.get(i).getName().equalsIgnoreCase(appName)) 
                     {
                        url = apps.get(i).getUrl();
                        break;
                     }
                  }
                  
                  if (url == null)
                  {
                     // no name conflicts
                     onValidated.execute(true);
                  }
                  else
                  {
                     display_.showYesNoMessage(
                           GlobalDisplay.MSG_QUESTION, 
                           constants_.overwriteAppName(appName),
                           constants_.checkForExistingAppMessage(appName,account.getServer(),url), false,
                           new ProgressOperation()
                           {
                              @Override
                              public void execute(ProgressIndicator indicator)
                              {
                                 indicator.onCompleted();
                                 onValidated.execute(true);
                              }
                           }, 
                           new ProgressOperation()
                           {
                              @Override
                              public void execute(ProgressIndicator indicator)
                              {
                                 indicator.onCompleted();
                                 onValidated.execute(false);
                              }
                           }, 
                           constants_.replace(),
                           constants_.cancel(),
                           true);
                  }
               }

               @Override
               public void onError(ServerError error)
               {
                  // just treat it as valid--the alternative is to show an error
                  // message that says "hey, we couldn't figure out what apps
                  // are already on the server, so we have no idea whether or
                  // not this name is taken--publish anyway?", which does not
                  // inspire confidence
                  onValidated.execute(true);
               }
            });
   }
   
   private void forgetPreviousDeployment()
   {
      // set the UI state to creating a new app with the same name as the one
      // that was removed
      appName_.setVisible(true);
      if (fromPrevious_ != null)
         appName_.setDetails(fromPrevious_.getTitle(), fromPrevious_.getName());
      
      appInfoPanel_.setVisible(false);
      newAppPanel_.setVisible(true);

      // pretend we're creating a brand-new app
      fromPrevious_ = null;
      appEnvVars_.clear();
   }
   
   private void checkUncheckAll()
   {
      allChecked_ = !allChecked_;
      for (DirEntryCheckBox box: fileChecks_)
      {
         // don't toggle state for disabled boxes, or common Shiny .R filenames
         String file = box.getPath().toLowerCase();
         if (box.isEnabled() &&
             file != "ui.r" &&
             file != "server.r" &&
             file != "app.r")
         {
            box.setValue(allChecked_);
         }
      }
      checkUncheckAllButton_.setText(allChecked_ ? constants_.uncheckAll() : constants_.checkAll());
   }
   
   private class OnAppsReceived extends ServerRequestCallback<JsArray<RSConnectApplicationInfo>>
   {
      @Override
      public void onResponseReceived(
            JsArray<RSConnectApplicationInfo> infos)
      {
         // hide server progress
         appProgressPanel_.setVisible(false);

         // find an app with the same account, server, and name; when found,
         // populate the UI with app details
         boolean found = false;
         if (infos != null)
         {
            for (int i = 0; i < infos.length(); i++)
            {
               RSConnectApplicationInfo info = infos.get(i);
               if (info.getName() == fromPrevious_.getName())
               {
                  showAppInfo(info);
                  found = true;
                  break;
               }
            }
         }

         if (!found)
         {
            forgetPreviousDeployment();
         }
      }
      
      public void onError(String error)
      {
         // it's okay if we fail here, since the application info display is
         // purely informative
         appProgressPanel_.setVisible(false);
         showAppInfo(null);
         if (!StringUtil.isNullOrEmpty(error))
         {
            showAppError(error);
            if (onDeployDisabled_ != null)
               onDeployDisabled_.execute();
         }
      }

      @Override
      public void onError(ServerError error)
      {
         onError(error.getMessage());
      }
   }
   
   private void showAppError(String error)
   {
      appErrorPanel_.setVisible(true);
      appDetailsPanel_.setVisible(false);
      String[] lines = error.split("\n");
      
      // show just the last line, but show all the content on hover
      appErrorMessage_.setText(lines[lines.length - 1]);
      appErrorMessage_.setTitle(error);
   }
   
   private void updateEnvVarsUI()
   {
      RSConnectAccount account = getSelectedAccount();
      boolean supportsEnvVars = account != null &&
            !account.isConnectCloudAccount();
      envVarsButton_.setVisible(supportsEnvVars);
      if (!supportsEnvVars)
      {
         envVarsLabel_.setVisible(false);
      }
      else
      {
         updateEnvVarsLabel();
      }
   }

   private void updateEnvVarsLabel()
   {
      if (appEnvVars_.isEmpty())
      {
         envVarsLabel_.setText("");
         envVarsLabel_.setVisible(false);
      }
      else
      {
         envVarsLabel_.setText(constants_.envVarsPublishMessage(appEnvVars_.size(), appContentType()));
         envVarsLabel_.setVisible(true);
      }
   }
   
   private String appContentType()
   {
      switch (contentType_)
      {
      case RSConnect.CONTENT_TYPE_NONE:
      case RSConnect.CONTENT_TYPE_APP:
      case RSConnect.CONTENT_TYPE_APP_SINGLE:
         return "application";
      case RSConnect.CONTENT_TYPE_PLOT:
      case RSConnect.CONTENT_TYPE_HTML:
         return "plot";
      case RSConnect.CONTENT_TYPE_PRES:
         return "presentation";
      case RSConnect.CONTENT_TYPE_DOCUMENT:
         return "document";
      case RSConnect.CONTENT_TYPE_PLUMBER_API:
         return "plumber API";
      case RSConnect.CONTENT_TYPE_QUARTO_WEBSITE:
         return "Quarto website";
      default:
         return "application";
      }
   }

   @UiField HyperlinkLabel addAccountAnchor_;
   @UiField HyperlinkLabel createNewAnchor_;
   @UiField Anchor urlAnchor_;
   @UiField HTMLPanel appDetailsPanel_;
   @UiField HTMLPanel appInfoPanel_;
   @UiField HTMLPanel appProgressPanel_;
   @UiField HTMLPanel newAppPanel_;
   @UiField HTMLPanel rootPanel_;
   @UiField HTMLPanel appErrorPanel_;
   @UiField HTMLPanel accountEntryPanel_;
   @UiField Image deployIllustration_;
   @UiField Image descriptionImage_;
   @UiField InlineLabel fileListLabel_;
   @UiField InlineLabel deployLabel_;
   @UiField Label appErrorMessage_;
   @UiField Label appExistingName_;
   @UiField Label appProgressName_;
   @UiField FormLabel nameLabel_;
   @UiField Label publishToLabel_;
   @UiField ThemedButton addFileButton_;
   @UiField ThemedButton envVarsButton_;
   @UiField Label envVarsLabel_;
   @UiField ThemedButton checkUncheckAllButton_;
   @UiField ThemedButton previewButton_;
   @UiField VerticalPanel fileListPanel_;
   @UiField VerticalPanel filePanel_;
   @UiField VerticalPanel descriptionPanel_;
   @UiField HorizontalPanel publishFromPanel_;
   @UiField RSConnectAccountEntry accountEntry_;
   @UiField FormLabel accountListLabel_;
   
   // provided fields
   @UiField(provided=true) RSConnectAccountList accountList_;
   @UiField(provided=true) AppNameTextbox appName_;
   
   private ArrayList<DirEntryCheckBox> fileChecks_;
   private ArrayList<String> filesAddedManually_ = new ArrayList<>();
   private List<String> appEnvVars_ = new ArrayList<String>();
   
   private RSConnectServerOperations server_;
   private GlobalDisplay display_;
   private RSAccountConnector connector_;
   private UserState userState_;
   
   private RSConnectPublishSource source_;
   private boolean asMultipleRmd_;
   private boolean asStatic_;
   private int contentType_;
   private ServerType serverType_;
   private Command onDeployEnabled_;
   private Command onDeployDisabled_;
   private Command onAccountChanged_;
   private RSConnectDeploymentRecord fromPrevious_;
   private boolean allChecked_ = true;

   private final OnAppsReceived onAppsReceived_ = new OnAppsReceived();

   private final DeployStyle style_;
   private final boolean forDocument_;
   private static final RsconnectConstants constants_ = GWT.create(RsconnectConstants.class);
}
