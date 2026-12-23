/*
 * ToolbarButton.java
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

import org.rstudio.core.client.ClassIds;
import org.rstudio.core.client.ElementIds;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.command.ImageResourceProvider;
import org.rstudio.core.client.command.SimpleImageResourceProvider;
import org.rstudio.core.client.theme.res.ThemeResources;
import org.rstudio.core.client.theme.res.ThemeStyles;

import com.google.gwt.aria.client.Roles;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.DivElement;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.dom.client.Style.Display;
import com.google.gwt.dom.client.TableCellElement;
import com.google.gwt.dom.client.TableElement;
import com.google.gwt.event.dom.client.ClickEvent;
import com.google.gwt.event.dom.client.ClickHandler;
import com.google.gwt.event.dom.client.DomEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.event.shared.EventHandler;
import com.google.gwt.event.shared.GwtEvent;
import com.google.gwt.event.shared.HandlerManager;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.uibinder.client.UiBinder;
import com.google.gwt.uibinder.client.UiField;
import com.google.gwt.user.client.ui.FocusWidget;
import com.google.gwt.user.client.ui.Widget;

public class ToolbarButton extends FocusWidget
{
   // button with no visible text
   public static String NoText = null;
   
   // button with no tooltip/accessibility text
   public static String NoTitle = null;
   
   private class SimpleHasHandlers extends HandlerManager
   {
      private SimpleHasHandlers()
      {
         super(null);
      }
   }
   
   public <T extends EventHandler> ToolbarButton(
                                      String text,
                                      String title,
                                      ImageResource leftImg,
                                      final HandlerManager eventBus,
                                      final GwtEvent<? extends T> targetEvent)
   {
      this(text, title, leftImg, event -> eventBus.fireEvent(targetEvent));
   }
   
   public ToolbarButton(String text,
                        String title,
                        ImageResourceProvider leftImageProvider,
                        ClickHandler clickHandler)
   {
      this(text, title, leftImageProvider, null, clickHandler);
   }
   
   public ToolbarButton(String text,
                        String title,
                        ImageResource leftImage)
   {
      this(text, title, new SimpleImageResourceProvider(leftImage), null);
   }
   
   public ToolbarButton(String text,
                        String title,
                        ImageResource leftImage,
                        ClickHandler clickHandler)
   {
      this(text, title, new SimpleImageResourceProvider(leftImage), clickHandler);
   }
   
   public ToolbarButton(String text,
                        String title,
                        ImageResource leftImage,
                        ImageResource rightImage,
                        ClickHandler clickHandler)
   {
      this(text,
           title,
           new SimpleImageResourceProvider(leftImage),
           rightImage,
           clickHandler);
   }
   
   public ToolbarButton(String text, // visible text
                        String title, // a11y / tooltip text
                        DecorativeImage leftImage,
                        ImageResource rightImage,
                        ClickHandler clickHandler)
   {
      super();

      setElement(binder.createAndBindUi(this));
      setClassId(null);

      this.setStylePrimaryName(styles_.toolbarButton());
      this.addStyleName(styles_.handCursor());

      setText(text);
      setTitle(title);
      setInfoText(null);
      leftImageWidget_ = leftImage == null ? new DecorativeImage() : leftImage;
      leftImageWidget_.setStylePrimaryName(styles_.toolbarButtonLeftImage());
      leftImageCell_.appendChild(leftImageWidget_.getElement());
      if (rightImage != null)
      {
         rightImageWidget_ = new DecorativeImage(rightImage);
         rightImageWidget_.setStylePrimaryName(styles_.toolbarButtonRightImage());
         rightImageCell_.appendChild(rightImageWidget_.getElement());
      }

      if (clickHandler != null)
         addClickHandler(clickHandler);

      Roles.getPresentationRole().set(wrapper_);
   }
   
   public ToolbarButton(String text,
                        String title,
                        ImageResourceProvider leftImage,
                        ImageResource rightImage,
                        ClickHandler clickHandler)
   {
      this(text,
           title,
           // extract the supplied left image 
           leftImage != null && leftImage.getImageResource() != null ?
               new DecorativeImage(leftImage.getImageResource()) :
               new DecorativeImage(), 
           rightImage, 
           clickHandler);

      // let the image provider know it has a rendered copy if we made one
      if (leftImage != null && leftImageWidget_ != null)
         leftImage.addRenderedImage(leftImageWidget_);
   }

   @Override
   public HandlerRegistration addClickHandler(ClickHandler clickHandler)
   {
      /*
       * When we directly subscribe to this widget's ClickEvent, sometimes the
       * click gets ignored (inconsistent repro but it happens enough to be
       * annoying). Doing it this way fixes it.
       */
      
      hasHandlers_.addHandler(ClickEvent.getType(), clickHandler);

      final HandlerRegistration mouseDown = addMouseDownHandler(event ->
      {
         event.preventDefault();
         event.stopPropagation();

         addStyleName(styles_.toolbarButtonPushed());
         down_ = true;
      });

      final HandlerRegistration mouseOut = addMouseOutHandler(event ->
      {
         event.preventDefault();
         event.stopPropagation();

         removeStyleName(styles_.toolbarButtonPushed());
         down_ = false;
      });

      final HandlerRegistration mouseUp = addMouseUpHandler(event ->
      {
         event.preventDefault();
         event.stopPropagation();

         if (down_)
         {
            down_ = false;
            removeStyleName(styles_.toolbarButtonPushed());

            NativeEvent clickEvent = Document.get().createClickEvent(
                  1,
                  event.getScreenX(),
                  event.getScreenY(),
                  event.getClientX(),
                  event.getClientY(),
                  event.getNativeEvent().getCtrlKey(),
                  event.getNativeEvent().getAltKey(),
                  event.getNativeEvent().getShiftKey(),
                  event.getNativeEvent().getMetaKey());
            DomEvent.fireNativeEvent(clickEvent, hasHandlers_);
         }
      });

      final HandlerRegistration keyPress = addKeyPressHandler(event ->
      {
         char charCode = event.getCharCode();
         if (charCode == KeyCodes.KEY_ENTER || charCode == KeyCodes.KEY_SPACE)
         {
            event.preventDefault();
            event.stopPropagation();
            click();
         }
      });

      return () ->
      {
         mouseDown.removeHandler();
         mouseOut.removeHandler();
         mouseUp.removeHandler();
         keyPress.removeHandler();
      };
   }
   
   public void click()
   {
      NativeEvent clickEvent = Document.get().createClickEvent(
            1,
            0,
            0,
            0,
            0,
            false,
            false,
            false,
            false);
      DomEvent.fireNativeEvent(clickEvent, hasHandlers_); 
   }

   protected Toolbar getParentToolbar()
   {
      Widget parent = getParent();
      while (parent != null)
      {
         if (parent instanceof Toolbar)
            return (Toolbar) parent;
         parent = parent.getParent();
      }

      return null;
   }

   public void setLeftImage(ImageResource imageResource)
   {
      leftImageWidget_.setResource(imageResource);
   }

   public void setClassId(String name)
   {
      if (!StringUtil.isNullOrEmpty(displayClassId_))
         ClassIds.removeClassId(getElement(), displayClassId_);

      displayClassId_ = ClassIds.TOOLBAR_BTN + "_" + ClassIds.idSafeString(getTitle());
      if (!StringUtil.isNullOrEmpty(name))
         displayClassId_ += "_" + ClassIds.idSafeString(name);

      ClassIds.assignClassId(getElement(), displayClassId_);
   }

   // Both cases go through setText(String), which subclasses may override.
   public void setText(boolean visible, String text)
   {
      if (visible)
      {
         setText(text);
         return;
      }

      // setText(String) forgets any hidden label, so record this one after it
      setText("");
      hiddenLabel_ = StringUtil.isNullOrEmpty(text) ? null : text;
      updateAriaLabel();
   }

   public void setText(String label)
   {
      hiddenLabel_ = null;
      if (!StringUtil.isNullOrEmpty(label))
      {
         label_.setInnerText(label);
         label_.getStyle().setDisplay(Display.BLOCK);
         removeStyleName(styles_.noLabel());
      }
      else
      {
         label_.getStyle().setDisplay(Display.NONE);
         addStyleName(styles_.noLabel());
      }
      updateAriaLabel();
   }

   public boolean hasLabel()
   {
      return !getStyleName().contains(styles_.noLabel());
   }

   public void setInfoText(String infoText)
   {
      if (!StringUtil.isNullOrEmpty(infoText))
      {
         infoLabel_.setInnerText(infoText);
         infoLabel_.getStyle().setDisplay(Display.BLOCK);
      }
      else
      {
         infoLabel_.getStyle().setDisplay(Display.NONE);
      }
   }
   
   public String getText()
   {
      return hiddenLabel_ != null ? hiddenLabel_ : StringUtil.notNull(label_.getInnerText());
   }
   
   public void setTitle(String title)
   {
      super.setTitle(title);
      updateAriaLabel();
   }

   // Names the button in place of its label, for a label that needs context:
   // "View: Grid" on a button showing "Grid". The name must contain the label
   // (WCAG 2.5.3 Label in Name), so set it again whenever the label changes.
   public void setAccessibleName(String name)
   {
      accessibleName_ = name;
      updateAriaLabel();
   }

   // A visible label must be in the button's name (WCAG 2.5.3 Label in Name),
   // so only a button without one, or with an accessible name of its own, gets
   // an aria-label. The title stays as the accessible description either way.
   private void updateAriaLabel()
   {
      String name = !StringUtil.isNullOrEmpty(accessibleName_) ? accessibleName_
                  : hasLabel() ? null
                  : !StringUtil.isNullOrEmpty(hiddenLabel_) ? hiddenLabel_
                  : getTitle();

      if (StringUtil.isNullOrEmpty(name))
         Roles.getButtonRole().removeAriaLabelProperty(getElement());
      else
         Roles.getButtonRole().setAriaLabelProperty(getElement(), name);
   }

   /**
    * Set an ElementId for the label part of the button (for automation).
    * @param id identifier constant from ElementIds
    */
   public void setLabelId(String id)
   {
      ElementIds.assignElementId(label_, id);
   }

   // Class name displayed by Help / Diagnostics / Show DOM Elements command. A default value is
   // set in the constructor, but this can be updated to be more specific.
   private String displayClassId_;

   // Label text hidden by setText(false, text). It names the button instead of
   // its title, and getText returns it so the label can be shown again.
   private String hiddenLabel_;

   // Set by setAccessibleName; names the button whether or not its label shows.
   private String accessibleName_;

   private boolean down_;
   
   private final SimpleHasHandlers hasHandlers_ = new SimpleHasHandlers();
   
   interface Binder extends UiBinder<Element, ToolbarButton> { }

   private static final Binder binder = GWT.create(Binder.class);

   protected static final ThemeStyles styles_ = ThemeResources.INSTANCE.themeStyles();

   @UiField
   protected TableCellElement leftImageCell_;
   @UiField
   TableCellElement rightImageCell_;
   @UiField
   DivElement label_;
   @UiField
   DivElement infoLabel_;
   @UiField
   TableElement wrapper_;
   protected DecorativeImage leftImageWidget_;
   protected DecorativeImage rightImageWidget_;
}
