/*
 * RenvRVersionManagerTests.java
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
package org.rstudio.studio.client.renv;

import java.util.Arrays;
import java.util.Collections;

import org.rstudio.studio.client.renv.model.RBuildAvailability;

import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.JsonUtils;
import com.google.gwt.junit.client.GWTTestCase;

// What rig says about each build of an R version, as the Install R dialog is
// then offered it.
public class RenvRVersionManagerTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testOffersEveryBuildCheckedButOnlyThoseRigHas()
   {
      RenvRVersionManager.BuildCheck check = check(
            "[{\"architecture\": \"arm64\", \"status\": \"unavailable\"}," +
            " {\"architecture\": \"x86_64\", \"status\": \"available\"}]");

      assertEquals(Arrays.asList("arm64", "x86_64"), check.offered);
      assertEquals(Arrays.asList("x86_64"), check.available);
      assertFalse(check.unknown);
   }

   public void testOffersRigsDefaultWhereThereIsNoChoiceOfBuild()
   {
      RenvRVersionManager.BuildCheck check = check(
            "[{\"architecture\": \"\", \"status\": \"available\"}]");

      assertEquals(Arrays.asList(""), check.offered);
      assertEquals(Arrays.asList(""), check.available);
      assertFalse(check.unknown);
   }

   public void testFindsNoBuildWhenRigHasNone()
   {
      RenvRVersionManager.BuildCheck check = check(
            "[{\"architecture\": \"arm64\", \"status\": \"unavailable\"}," +
            " {\"architecture\": \"x86_64\", \"status\": \"unavailable\"}]");

      assertEquals(Collections.emptyList(), check.available);
      assertFalse(check.unknown);
   }

   public void testNotesABuildRigCouldNotBeAskedAbout()
   {
      RenvRVersionManager.BuildCheck check = check(
            "[{\"architecture\": \"arm64\", \"status\": \"available\"}," +
            " {\"architecture\": \"x86_64\", \"status\": \"unknown\"}]");

      assertEquals(Arrays.asList("arm64"), check.available);
      assertTrue(check.unknown);
   }

   private static RenvRVersionManager.BuildCheck check(String json)
   {
      JsArray<RBuildAvailability> builds = JsonUtils.safeEval(json);
      return RenvRVersionManager.readBuildCheck(builds);
   }
}
