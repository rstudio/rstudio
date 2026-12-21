/*
 * ToolbarButtonTests.java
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
package org.rstudio.core.client.widget;

import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.resources.client.ImageResource;

// A button's accessible name must contain its visible label (WCAG 2.5.3), so
// only buttons without one take their name from aria-label.
public class ToolbarButtonTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   private static ToolbarButton button(String text, String title)
   {
      return new ToolbarButton(text, title, (ImageResource) null);
   }

   private static void assertNoAriaLabel(ToolbarButton button)
   {
      assertFalse("aria-label: " + ariaLabel(button),
                  button.getElement().hasAttribute("aria-label"));
   }

   private static String ariaLabel(ToolbarButton button)
   {
      return button.getElement().getAttribute("aria-label");
   }

   public void testLabeledButtonIsNamedByItsLabelAndKeepsItsTooltip()
   {
      ToolbarButton button = button("Update", "Check for package updates");

      assertNoAriaLabel(button);
      assertEquals("Check for package updates", button.getTitle());
   }

   public void testIconOnlyButtonIsNamedByItsTitle()
   {
      ToolbarButton button = button(ToolbarButton.NoText, "Refresh");

      assertEquals("Refresh", ariaLabel(button));
   }

   public void testButtonWithNeitherHasNoAriaLabel()
   {
      assertNoAriaLabel(button(ToolbarButton.NoText, ToolbarButton.NoTitle));
   }

   public void testGainingALabelDropsTheAriaLabel()
   {
      ToolbarButton button = button(ToolbarButton.NoText, "Switch branch");

      button.setText("main");

      assertNoAriaLabel(button);
   }

   public void testLosingItsLabelNamesTheButtonByItsTitle()
   {
      ToolbarButton button = button("Update", "Check for package updates");

      button.setText("");

      assertEquals("Check for package updates", ariaLabel(button));
   }

   public void testTitleSetAfterTheLabelLeavesTheNameAlone()
   {
      ToolbarButton button = button("Update", ToolbarButton.NoTitle);

      button.setTitle("Check for package updates");

      assertNoAriaLabel(button);
      assertEquals("Check for package updates", button.getTitle());
   }

   public void testHiddenLabelNamesTheButtonUntilShownAgain()
   {
      ToolbarButton button = button("Import Dataset", "Import a dataset");

      button.setText(false, "Import Dataset");
      assertEquals("Import Dataset", ariaLabel(button));

      button.setTitle("Import a dataset");
      assertEquals("title doesn't replace the hidden label",
                   "Import Dataset", ariaLabel(button));

      button.setText(true, "Import Dataset");
      assertNoAriaLabel(button);
   }

   public void testShownLabelForgetsTheHiddenOne()
   {
      ToolbarButton button = button("Import Dataset", "Import a dataset");
      button.setText(false, "Import Dataset");
      button.setText(true, "Import Dataset");

      button.setText("");

      assertEquals("Import a dataset", ariaLabel(button));
   }

   // The Environment pane's List/Grid button changes view while narrow, then
   // restores its label from getText() when widened.
   public void testLabelChangedWhileHiddenIsShownWhenRestored()
   {
      ToolbarButton button = button("List", "Change view");
      button.setText(false, "List");

      button.setText(false, "Grid");
      assertEquals("Grid", button.getText());

      button.setText(true, button.getText());
      assertEquals("Grid", button.getText());
      assertNoAriaLabel(button);
   }

   public void testPlainLabelReplacesAHiddenOne()
   {
      ToolbarButton button = button("Import Dataset", "Import a dataset");
      button.setText(false, "Import Dataset");

      button.setText("Import");

      assertEquals("Import", button.getText());
      assertNoAriaLabel(button);
   }

   public void testHidingWithNoTextKeepsTheLabelToRestore()
   {
      ToolbarButton button = button("List", "Change view");

      button.setText(false, "");
      assertEquals("List", button.getText());
      assertEquals("Change view", ariaLabel(button));

      button.setText(true, button.getText());
      assertEquals("List", button.getText());
      assertNoAriaLabel(button);
   }

   // The Environment pane's View button shows "Grid" and is named "View: Grid".
   public void testAccessibleNameNamesALabeledButton()
   {
      ToolbarButton button = button("Grid", ToolbarButton.NoTitle);

      button.setAccessibleName("View: Grid");

      assertEquals("View: Grid", ariaLabel(button));
      assertEquals("Grid", button.getText());
   }

   public void testAccessibleNameSurvivesHidingAndShowingTheLabel()
   {
      ToolbarButton button = button("Grid", "Change view");
      button.setAccessibleName("View: Grid");

      button.setText(false, button.getText());
      assertEquals("View: Grid", ariaLabel(button));

      button.setText(true, button.getText());
      assertEquals("View: Grid", ariaLabel(button));
   }

   public void testClearingTheAccessibleNameRestoresTheLabelAsName()
   {
      ToolbarButton button = button("Grid", ToolbarButton.NoTitle);
      button.setAccessibleName("View: Grid");

      button.setAccessibleName(null);

      assertNoAriaLabel(button);
   }

   // ToolbarPopupMenuButton's setText records a value instead of showing it,
   // and both setText forms must reach that override.
   public void testPopupMenuButtonRecordsTextSetAsVisible()
   {
      ToolbarPopupMenuButton button = new ToolbarPopupMenuButton("Sort by", false);
      String[] changed = { null };
      button.addValueChangeHandler(event -> changed[0] = event.getValue());

      button.setText(true, "date");

      assertEquals("date", changed[0]);
      assertFalse("shows no label", button.hasLabel());
      assertEquals("Sort by", ariaLabel(button));
   }

   public void testPopupMenuButtonIsNamedByItsTitle()
   {
      // ToolbarPopupMenuButton overrides setText to show no label.
      ToolbarPopupMenuButton button = new ToolbarPopupMenuButton("Sort by", false);

      assertEquals("Sort by", ariaLabel(button));
   }
}
