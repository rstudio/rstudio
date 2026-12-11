/*
 * ProjectMRUListTests.java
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
package org.rstudio.studio.client.projects;

import java.util.ArrayList;
import java.util.Arrays;

import com.google.gwt.junit.client.GWTTestCase;

public class ProjectMRUListTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   private static ArrayList<String> labels(String... entries)
   {
      return ProjectMRUList.generateProjectLabels(
            new ArrayList<>(Arrays.asList(entries)));
   }

   private static String unnamedLabel(String projectFile, String... entries)
   {
      return ProjectMRUList.generateUnnamedLabel(
            Arrays.asList(entries),
            projectFile);
   }

   public void testUnnamedLabelOfUnlistedProject()
   {
      assertEquals(
            "analysis",
            unnamedLabel(
                  "~/work/analysis/analysis.Rproj",
                  "~/work/reports/reports.Rproj"));
   }

   public void testUnnamedLabelIgnoresOwnNamedEntry()
   {
      // the list still holds the project under a name that was just cleared
      assertEquals(
            "analysis",
            unnamedLabel(
                  "~/work/analysis/analysis.Rproj",
                  "~/work/analysis/analysis.Rproj\tForecast"));
   }

   public void testUnnamedLabelQualifiedAgainstAnotherProject()
   {
      assertEquals(
            "analysis \u2014 work",
            unnamedLabel(
                  "~/work/analysis/analysis.Rproj",
                  "~/work/analysis/analysis.Rproj\tForecast",
                  "~/other/analysis/analysis.Rproj"));
   }

   public void testUnnamedProjectShowsDirectory()
   {
      assertEquals(
            Arrays.asList("renv"),
            labels("~/projects/renv"));
   }

   public void testNamedProjectShowsDirectoryThenName()
   {
      assertEquals(
            Arrays.asList("renv (Project Environments)"),
            labels("~/projects/renv\tProject Environments"));
   }

   public void testWorktreeShowsProjectThenWorktree()
   {
      assertEquals(
            Arrays.asList("renv", "renv [bugfix--library-root]"),
            labels(
                  "~/projects/renv",
                  "~/projects/renv/.worktrees/bugfix--library-root\trenv [bugfix--library-root]"));
   }

   public void testWorktreeWithProjectInSubdirectory()
   {
      // the worktree root is "bceval", and the project is in its r-svn
      // subdirectory; the directory label would need disambiguating
      assertEquals(
            Arrays.asList("r-svn — r-devel", "r-svn [bceval]"),
            labels(
                  "~/r-devel/r-svn",
                  "~/r-devel/.worktrees/bceval/r-svn\tr-svn [bceval]"));
   }

   public void testBracketedNameNotNamingADirectoryIsNotAWorktree()
   {
      assertEquals(
            Arrays.asList("analysis (Analysis [2024])"),
            labels("~/work/analysis\tAnalysis [2024]"));
   }

   public void testBracketedDirectoryAloneIsNotAWorktree()
   {
      assertEquals(
            Arrays.asList("fix ([fix])"),
            labels("~/renv/.worktrees/fix\t[fix]"));
   }

   public void testCoincidingWorktreeLabelsShowFullLabels()
   {
      assertEquals(
            Arrays.asList(
                  "fix — a (renv [fix])",
                  "fix — b (renv [fix])",
                  "renv [other]"),
            labels(
                  "~/a/renv/.worktrees/fix\trenv [fix]",
                  "~/b/renv/.worktrees/fix\trenv [fix]",
                  "~/a/renv/.worktrees/other\trenv [other]"));
   }
}
