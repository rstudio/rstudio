/*
 * InstallRDialogTests.java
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
package org.rstudio.studio.client.renv.ui;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.rstudio.studio.client.renv.RenvConstants;

import com.google.gwt.core.client.GWT;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.user.client.ui.HasWidgets;
import com.google.gwt.user.client.ui.Label;
import com.google.gwt.user.client.ui.RadioButton;
import com.google.gwt.user.client.ui.Widget;

// Where both builds of R run, the dialog offers each one rig has, the native
// one first and chosen; elsewhere it installs rig's default build.
public class InstallRDialogTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testInstallsRigsDefaultWhereThereIsNoChoiceOfBuild()
   {
      InstallRDialog dialog = dialog(Arrays.asList(""), Arrays.asList(""));

      assertEquals("", dialog.collectInput().architecture);
      assertTrue(radioButtons(dialog).isEmpty());
   }

   public void testOffersBothBuildsWithTheNativeOneChosen()
   {
      InstallRDialog dialog = dialog(Arrays.asList("arm64", "x86_64"), Arrays.asList("arm64", "x86_64"));
      List<RadioButton> buttons = radioButtons(dialog);

      assertEquals(2, buttons.size());
      assertTrue(buttons.get(0).isEnabled());
      assertTrue(buttons.get(1).isEnabled());
      assertTrue(buttons.get(0).getValue());
      assertEquals("arm64", dialog.collectInput().architecture);
      assertFalse(labels(dialog).contains(constants_.rVersionX64OnlyNote(kVersion)));
   }

   public void testInstallsTheBuildChosen()
   {
      InstallRDialog dialog = dialog(Arrays.asList("arm64", "x86_64"), Arrays.asList("arm64", "x86_64"));
      List<RadioButton> buttons = radioButtons(dialog);
      buttons.get(0).setValue(false);
      buttons.get(1).setValue(true);

      assertEquals("x86_64", dialog.collectInput().architecture);
   }

   public void testOffersOnlyTheX64BuildWhenRigHasNoArm64One()
   {
      InstallRDialog dialog = dialog(Arrays.asList("arm64", "x86_64"), Arrays.asList("x86_64"));
      List<RadioButton> buttons = radioButtons(dialog);

      assertFalse(buttons.get(0).isEnabled());
      assertTrue(buttons.get(1).isEnabled());
      assertTrue(buttons.get(1).getValue());
      assertEquals("x86_64", dialog.collectInput().architecture);
      assertTrue(labels(dialog).contains(constants_.rVersionX64OnlyNote(kVersion)));
   }

   public void testKeepsAnUnavailableBuildUnavailableWhenControlsComeBack()
   {
      InstallRDialog dialog = dialog(Arrays.asList("arm64", "x86_64"), Arrays.asList("x86_64"));
      dialog.onEnableControls(false);
      dialog.onEnableControls(true);
      List<RadioButton> buttons = radioButtons(dialog);

      assertFalse(buttons.get(0).isEnabled());
      assertTrue(buttons.get(1).isEnabled());
   }

   public void testInstallsIntoTheFolderGivenWithoutSurroundingSpaces()
   {
      InstallRDialog dialog = new InstallRDialog(kVersion, "  C:/Users/me/R versions  ",
            Arrays.asList(""), Arrays.asList(""), (choice, indicator) -> {});

      assertEquals("C:/Users/me/R versions", dialog.collectInput().directory);
   }

   private static InstallRDialog dialog(List<String> offered, List<String> available)
   {
      return new InstallRDialog(kVersion, "C:/Users/me/AppData/Roaming/rig/data/r",
            offered, available, (choice, indicator) -> {});
   }

   private static List<RadioButton> radioButtons(InstallRDialog dialog)
   {
      List<RadioButton> buttons = new ArrayList<>();
      collect(dialog.createMainWidget(), buttons, new ArrayList<>());
      return buttons;
   }

   private static List<String> labels(InstallRDialog dialog)
   {
      List<String> labels = new ArrayList<>();
      collect(dialog.createMainWidget(), new ArrayList<>(), labels);
      return labels;
   }

   private static void collect(Widget widget, List<RadioButton> buttons, List<String> labels)
   {
      if (widget instanceof RadioButton)
         buttons.add((RadioButton) widget);
      else if (widget instanceof Label)
         labels.add(((Label) widget).getText());

      if (widget instanceof HasWidgets)
      {
         for (Widget child : (HasWidgets) widget)
            collect(child, buttons, labels);
      }
   }

   private static final String kVersion = "4.4.3";
   private static final RenvConstants constants_ = GWT.create(RenvConstants.class);
}
