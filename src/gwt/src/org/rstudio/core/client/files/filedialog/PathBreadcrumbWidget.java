/*
 * PathBreadcrumbWidget.java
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
package org.rstudio.core.client.files.filedialog;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.Style;
import com.google.gwt.dom.client.Style.Unit;
import com.google.gwt.event.dom.client.ScrollEvent;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.user.client.ui.*;
import com.google.inject.Inject;
import com.google.inject.Provider;

import org.rstudio.core.client.CoreClientConstants;
import org.rstudio.core.client.a11y.A11y;
import org.rstudio.core.client.events.HasSelectionCommitHandlers;
import org.rstudio.core.client.events.SelectionCommitEvent;
import org.rstudio.core.client.files.FileSystemContext;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.resources.ImageResource2x;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.core.client.widget.HyperlinkLabel;
import org.rstudio.core.client.widget.ImageButton;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.core.client.widget.ProgressOperationWithInput;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.application.Desktop;
import org.rstudio.studio.client.workbench.model.Session;

public class PathBreadcrumbWidget
      extends Composite
   implements HasSelectionCommitHandlers<FileSystemItem>,
              RequiresResize
{
   public PathBreadcrumbWidget(FileSystemContext context)
   {
      RStudioGinjector.INSTANCE.injectMembers(this);

      context_ = context;

      pathPanel_ = new HorizontalPanel();
      pathPanel_.setStylePrimaryName(RES.styles().path());

      panel_ = new HorizontalPanel();
      panel_.setSize("100%", "100%");
      panel_.add(pathPanel_);

      outer_ = new SimplePanel();
      outer_.setWidget(panel_);
      outer_.setStylePrimaryName(RES.styles().breadcrumb());
      Roles.getNavigationRole().set(outer_.getElement());
      Roles.getNavigationRole().setAriaLabelProperty(outer_.getElement(), constants_.pathBreadCrumbSelectPath());

      Image fade = new Image(RES.fade());
      fade.setAltText("");
      fade.setStylePrimaryName(STYLES.fade());
      fade_ = fade.getElement();

      fadeWrapper_ = new HTMLPanel("");
      fadeWrapper_.setStylePrimaryName(STYLES.fadeWrapper());
      fadeWrapper_.getElement().appendChild(fade_);

      outer_.getElement().appendChild(fadeWrapper_.getElement());

      // The bar also scrolls when focus moves to a hidden crumb, so place
      // the fade on every scroll rather than only when we scroll it.
      outer_.addDomHandler(event -> updateFade(), ScrollEvent.getType());

      frame_ = new DockLayoutPanel(Unit.PX);
      eastFrame_ = new FlowPanel();

      Button browse = new Button("...");
      browse.setStyleName(STYLES.browse());
      browse.addStyleName(ThemeResources.INSTANCE.themeStyles().handCursor());
      browse.addClickHandler(event -> browse());
      String buttonTitle = constants_.pathBreadCrumbButtonTitle();
      browse.setTitle(buttonTitle);
      Roles.getButtonRole().setAriaLabelProperty(browse.getElement(), buttonTitle);
      eastFrame_.add(browse);
      frame_.addEast(eastFrame_, BUTTON_WIDTH);

      frame_.add(outer_);
      frame_.setStyleName(STYLES.breadcrumbFrame());
      initWidget(frame_);
   }

   @Inject
   public void initialize(Provider<Session> pSession)
   {
      pSession_ = pSession;
   }

   private void maybeAddProjectIcon()
   {
      if (projectIconsAdded_)
         return;

      if (pSession_ == null ||
          pSession_.get() == null)
         return;

      final FileSystemItem projDir =
            pSession_.get().getSessionInfo().getActiveProjectDir();

      if (projDir != null)
      {
         ImageButton projIcon = new ImageButton(constants_.projectIconDesc(), new ImageResource2x(RES.projectImage2x()));

         projIcon.addClickHandler(event -> SelectionCommitEvent.fire(PathBreadcrumbWidget.this, projDir));
         projIcon.addStyleName(RES.styles().projectButton());
         projIcon.setTitle(constants_.projectIconDesc());

         eastFrame_.insert(projIcon, 0);

         frame_.setWidgetSize(eastFrame_, 2 * BUTTON_WIDTH);
         // setWidgetSize only schedules the layout. Apply it now, so that
         // setDirectory scrolls the path to its end in the narrower space left
         // for it, and the current folder isn't hidden behind the buttons.
         frame_.forceLayout();
         projectIconsAdded_ = true;
      }
   }

   public void setDirectory(FileSystemItem[] pathElements,
         String lastBrowseable)
   {
      pathPanel_.clear();
      maybeAddProjectIcon();

      Widget lastAnchor = null;
      for (FileSystemItem item : pathElements)
      {
         boolean browseable = true;
         if (lastBrowseable != null)
            browseable = item.getPath().startsWith(lastBrowseable);

         lastAnchor = addAnchor(item, browseable);
      }

      if (lastAnchor != null)
      {
         lastAnchor.addStyleName(RES.styles().last());
         A11y.setARIACurrent(lastAnchor, "location");
      }

      pathWidthSnapped_ = false;
      onWidthsChanged();
   }

   private void onWidthsChanged()
   {
      if (!pathWidthSnapped_)
         snapPathWidth();

      outer_.getElement().setPropertyInt(
            "scrollLeft",
            outer_.getElement().getPropertyInt("scrollWidth"));
      updateFade();
   }

   /**
    * The path's natural width is fractional, but the bar's scroll range is in
    * whole CSS pixels, also at a fractional display scale (checked at 1.25),
    * so a width rounded down left up to 0.5px of the current folder past the
    * bar's edge, under the buttons. Round it up instead. A hidden bar
    * measures as 0; a resize retries.
    */
   private void snapPathWidth()
   {
      Style pathStyle = pathPanel_.getElement().getStyle();
      pathStyle.clearWidth();
      double pathWidth = Math.ceil(getSubpixelWidth(pathPanel_.getElement()));
      if (pathWidth > 0)
      {
         pathStyle.setWidth(pathWidth, Unit.PX);
         pathWidthSnapped_ = true;
      }
   }

   // DOMRect's accessors return int, so they can't carry the fraction.
   private static native double getSubpixelWidth(Element el) /*-{
      return el.getBoundingClientRect().width;
   }-*/;

   private void updateFade()
   {
      // Shown with a class rather than an inline display, so that themes
      // which hide the fade (e.g. dark file dialogs) can still hide it.
      int scrollPos = outer_.getElement().getPropertyInt("scrollLeft");
      fadeWrapper_.setStyleName(STYLES.fadeShown(), scrollPos > 0);
      if (scrollPos > 0)
         fadeWrapper_.getElement().getStyle().setLeft(scrollPos, Style.Unit.PX);
   }

   private Widget addAnchor(final FileSystemItem item, boolean browseable)
   {
      boolean isHome = context_.isRoot(item);
      boolean isCloudRoot = context_.isCloudRoot(item);
      String text;
      if (isHome)
         text = constants_.anchorHomeText();
      else if (isCloudRoot)
         text = constants_.cloudHomeText();
      else
         text = item.getName();
      Widget link;

      if (browseable || isHome)
      {
         HyperlinkLabel anchor = new HyperlinkLabel(
               text, () -> SelectionCommitEvent.fire(PathBreadcrumbWidget.this, item));
         anchor.addStyleName(ThemeResources.INSTANCE.themeStyles().handCursor());
         link = anchor;
      }
      else
      {
         link = new InlineLabel(text);
      }
      link.setTitle(item.getPath());
      if (isHome)
         link.addStyleName(RES.styles().home());
      else if (isCloudRoot)
         link.addStyleName(RES.styles().cloudHome());

      pathPanel_.add(link);
      return link;
   }

   /**
    * Navigation is requested through the selection-commit event, as for the
    * crumbs, so the host can track the listing it starts.
    */
   private void browse()
   {
      if (!Desktop.isUsingWebFileDialogs())
      {
         FileSystemContext tempContext =
               RStudioGinjector.INSTANCE.getRemoteFileSystemContext();

         RStudioGinjector.INSTANCE.getFileDialogs().chooseFolder(
               constants_.browseFolderCaption(),
               tempContext,
               pSession_.get().getSessionInfo().getActiveProjectDir(),
               new ProgressOperationWithInput<FileSystemItem>()
               {
                  public void execute(FileSystemItem input,
                                      ProgressIndicator indicator)
                  {
                     if (input == null)
                        return;
                     SelectionCommitEvent.fire(PathBreadcrumbWidget.this, input);
                     indicator.onCompleted();
                  }
               });
      }
      else
      {
         context_.messageDisplay().promptForText(
               constants_.browseFolderCaption(),
               constants_.browseFolderLabel(),
               "",
               new OperationWithInput<String>() {

                  @Override
                  public void execute(String input)
                  {
                     if (input == null)
                        return;

                     SelectionCommitEvent.fire(PathBreadcrumbWidget.this,
                                               FileSystemItem.createDir(input));
                  }

               });
      }

   }

   public HandlerRegistration addSelectionCommitHandler(
         SelectionCommitEvent.Handler<FileSystemItem> handler)
   {
      return addHandler(handler, SelectionCommitEvent.getType());
   }

   public void onResize()
   {
      onWidthsChanged();
   }

   private final HorizontalPanel panel_;
   private final HorizontalPanel pathPanel_;
   private final Element fade_;
   private final FileSystemContext context_;
   private FileDialogResources RES = FileDialogResources.INSTANCE;
   private FileDialogStyles STYLES = RES.styles();
   private SimplePanel outer_;
   private FlowPanel eastFrame_;

   // The width FileDialogStyles.css gives the project and browse buttons
   private static final int BUTTON_WIDTH = 24;
   private boolean projectIconsAdded_ = false;
   // Whether the path's width has been rounded up since the path last changed
   private boolean pathWidthSnapped_ = false;
   private final DockLayoutPanel frame_;
   private HTMLPanel fadeWrapper_;

   private Provider<Session> pSession_;
   private static final CoreClientConstants constants_ = GWT.create(CoreClientConstants.class);
}
