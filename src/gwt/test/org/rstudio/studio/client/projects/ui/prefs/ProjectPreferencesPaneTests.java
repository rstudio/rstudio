/*
 * ProjectPreferencesPaneTests.java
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
package org.rstudio.studio.client.projects.ui.prefs;

import org.rstudio.core.client.prefs.RestartRequirement;
import org.rstudio.studio.client.projects.model.RProjectOptions;

import com.google.gwt.dom.client.Element;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.TextBox;
import com.google.gwt.user.client.ui.Widget;

// Global Options panes share headerLabel() with these Project Options panes
public class ProjectPreferencesPaneTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testSectionHeaderLabelIsAHeading()
   {
      TestPane pane = new TestPane();
      Element header = pane.sectionHeader("Assistive Tools").getElement();

      assertEquals("Assistive Tools", header.getInnerText());
      assertHeading(header);
   }

   public void testAddedHeaderIsAHeading()
   {
      TestPane pane = new TestPane();
      pane.addHeader("Workspace");
      pane.addHeader("Saving", true);

      assertEquals(2, pane.getWidgetCount());
      assertEquals("Workspace", pane.getWidget(0).getElement().getInnerText());
      assertHeading(pane.getWidget(0).getElement());
      assertEquals("Saving", pane.getWidget(1).getElement().getInnerText());
      assertHeading(pane.getWidget(1).getElement());
   }

   public void testControlHeaderLabelIsNotAHeading()
   {
      TestPane pane = new TestPane();
      Element label = pane.controlHeader("Font size", new TextBox()).getElement();

      // it names a single control, so it must keep its label semantics
      assertEquals("label", label.getTagName().toLowerCase());
      assertFalse(label.hasAttribute("role"));
      assertFalse(label.hasAttribute("aria-level"));
   }

   private static void assertHeading(Element element)
   {
      assertEquals("heading", element.getAttribute("role"));
      assertEquals("2", element.getAttribute("aria-level"));
   }

   private static class TestPane extends ProjectPreferencesPane
   {
      Label sectionHeader(String caption)
      {
         return headerLabel(caption);
      }

      Widget controlHeader(String caption, Widget labeledWidget)
      {
         return headerLabel(caption, labeledWidget);
      }

      @Override
      public ImageResource getIcon()
      {
         return null;
      }

      @Override
      public String getName()
      {
         return "Test";
      }

      @Override
      protected void initialize(RProjectOptions options)
      {
      }

      @Override
      public RestartRequirement onApply(RProjectOptions options)
      {
         return new RestartRequirement();
      }
   }
}
