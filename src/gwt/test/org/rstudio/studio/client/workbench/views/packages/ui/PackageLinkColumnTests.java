/*
 * PackageLinkColumnTests.java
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
package org.rstudio.studio.client.workbench.views.packages.ui;

import java.util.List;

import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.studio.client.workbench.views.packages.model.PackageInfo;
import org.rstudio.studio.client.workbench.views.packages.model.PackageVulnerabilityTypes.PackageVulnerability;
import org.rstudio.studio.client.workbench.views.packages.model.PackageVulnerabilityTypes.RepositoryPackageVulnerabilityListMap;

import com.google.gwt.cell.client.Cell;
import com.google.gwt.core.client.GWT;
import com.google.gwt.dom.client.DivElement;
import com.google.gwt.dom.client.Document;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.junit.client.GWTTestCase;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.view.client.ListDataProvider;

public class PackageLinkColumnTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   public void testFiltersOutOtherVersions()
   {
      // each vuln carries its own versions map; only the records that apply to
      // the requested version should survive.
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      addVuln(vulns, "repo1", "foo", "CVE-2", "2.0");

      List<PackageVulnerability> result =
         PackageLinkColumn.PackageLinkCell.vulnerabilitiesForPackage(vulns, "foo", "1.0");

      assertEquals(1, result.size());
      assertEquals("CVE-1", result.get(0).id);
   }

   public void testEmptyWhenNoVersionMatches()
   {
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");

      assertTrue(PackageLinkColumn.PackageLinkCell
         .vulnerabilitiesForPackage(vulns, "foo", "9.9").isEmpty());
   }

   public void testEmptyWhenPackageAbsent()
   {
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");

      assertTrue(PackageLinkColumn.PackageLinkCell
         .vulnerabilitiesForPackage(vulns, "bar", "1.0").isEmpty());
   }

   public void testCombinesAcrossRepositories()
   {
      // the same package+version can appear under more than one repository key;
      // distinct CVEs from each should be merged into a single list.
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      addVuln(vulns, "repo2", "foo", "CVE-2", "1.0");

      List<PackageVulnerability> result =
         PackageLinkColumn.PackageLinkCell.vulnerabilitiesForPackage(vulns, "foo", "1.0");

      assertEquals(2, result.size());
      assertEquals("CVE-1", result.get(0).id);
      assertEquals("CVE-2", result.get(1).id);
   }

   public void testDeduplicatesCveAcrossRepositories()
   {
      // the same CVE surfacing under two repository keys must appear once.
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      addVuln(vulns, "repo2", "foo", "CVE-1", "1.0");

      List<PackageVulnerability> result =
         PackageLinkColumn.PackageLinkCell.vulnerabilitiesForPackage(vulns, "foo", "1.0");

      assertEquals(1, result.size());
      assertEquals("CVE-1", result.get(0).id);
   }

   public void testSortsById()
   {
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-9", "1.0");
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      addVuln(vulns, "repo1", "foo", "CVE-5", "1.0");

      List<PackageVulnerability> result =
         PackageLinkColumn.PackageLinkCell.vulnerabilitiesForPackage(vulns, "foo", "1.0");

      assertEquals(3, result.size());
      assertEquals("CVE-1", result.get(0).id);
      assertEquals("CVE-5", result.get(1).id);
      assertEquals("CVE-9", result.get(2).id);
   }

   public void testSkipsRepositorySerializedAsArray()
   {
      // empty R lists can serialize as JS arrays instead of objects; those
      // entries must be skipped rather than scanned via Array.prototype.
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      addArrayRepo(vulns, "repo2");

      List<PackageVulnerability> result =
         PackageLinkColumn.PackageLinkCell.vulnerabilitiesForPackage(vulns, "foo", "1.0");

      assertEquals(1, result.size());
      assertEquals("CVE-1", result.get(0).id);
   }

   private static PackageLinkColumn.PackageLinkCell cell(
      ListDataProvider<PackageInfo> data,
      RepositoryPackageVulnerabilityListMap vulns,
      String[] opened)
   {
      PackagesDataGridResources res = GWT.create(PackagesDataGridResources.class);
      return new PackageLinkColumn.PackageLinkCell(
         data, res.dataGridStyle(), vulns, pkg -> opened[0] = pkg.getName(), false);
   }

   private static DivElement render(PackageLinkColumn.PackageLinkCell cell, PackageInfo pkg)
   {
      SafeHtmlBuilder sb = new SafeHtmlBuilder();
      cell.render(new Cell.Context(0, 1, pkg), pkg, sb);
      DivElement parent = Document.get().createDivElement();
      parent.setInnerHTML(sb.toSafeHtml().asString());
      Document.get().getBody().appendChild(parent);
      return parent;
   }

   // The name and the vulnerability warning are the cell's two controls. Both
   // start out of the Tab order: the grid makes one control its tab stop.
   public void testRendersNameAsLinkAndVulnerabilityWarningAsButton()
   {
      RepositoryPackageVulnerabilityListMap vulns = emptyRepoMap();
      addVuln(vulns, "repo1", "foo", "CVE-1", "1.0");
      ListDataProvider<PackageInfo> data = new ListDataProvider<>();
      PackageInfo pkg = packageInfo("foo", "1.0");
      data.getList().add(pkg);

      DivElement parent = render(cell(data, vulns, new String[1]), pkg);
      try
      {
         Element button = parent.getElementsByTagName("button").getItem(0);
         assertEquals("Show vulnerabilities for foo", button.getAttribute("aria-label"));
         assertEquals("-1", button.getAttribute("tabindex"));
         assertTrue(button.getFirstChildElement().hasAttribute("alt"));
         assertEquals("", button.getFirstChildElement().getAttribute("alt"));

         Element link = DomUtils.querySelector(parent, "[role=\"link\"]");
         assertEquals("foo", link.getInnerText());
         assertEquals("-1", link.getAttribute("tabindex"));
      }
      finally
      {
         parent.removeFromParent();
      }
   }

   public void testNoVulnerabilityButtonWithoutVulnerabilities()
   {
      ListDataProvider<PackageInfo> data = new ListDataProvider<>();
      PackageInfo pkg = packageInfo("foo", "1.0");
      data.getList().add(pkg);

      DivElement parent = render(cell(data, emptyRepoMap(), new String[1]), pkg);
      try
      {
         assertEquals(0, parent.getElementsByTagName("button").getLength());
      }
      finally
      {
         parent.removeFromParent();
      }
   }

   // The name is not a native link, so the cell has to open it on Enter.
   public void testEnterOnNameOpensIt()
   {
      ListDataProvider<PackageInfo> data = new ListDataProvider<>();
      PackageInfo pkg = packageInfo("foo", "1.0");
      data.getList().add(pkg);
      String[] opened = { null };
      PackageLinkColumn.PackageLinkCell cell = cell(data, emptyRepoMap(), opened);

      DivElement parent = render(cell, pkg);
      try
      {
         Element link = DomUtils.querySelector(parent, "[role=\"link\"]");
         NativeEvent enter = Document.get().createKeyDownEvent(
            false, false, false, false, KeyCodes.KEY_ENTER);
         link.dispatchEvent(enter);
         cell.onBrowserEvent(new Cell.Context(0, 1, pkg), parent, pkg, enter, null);
         assertEquals("foo", opened[0]);

         opened[0] = null;
         NativeEvent shiftEnter = Document.get().createKeyDownEvent(
            false, false, true, false, KeyCodes.KEY_ENTER);
         link.dispatchEvent(shiftEnter);
         cell.onBrowserEvent(new Cell.Context(0, 1, pkg), parent, pkg, shiftEnter, null);
         assertNull(opened[0]);
      }
      finally
      {
         parent.removeFromParent();
      }
   }

   private static native PackageInfo packageInfo(String name, String version) /*-{
      return { name: name, version: version };
   }-*/;

   private static native RepositoryPackageVulnerabilityListMap emptyRepoMap() /*-{
      return {};
   }-*/;

   private static native void addVuln(
      RepositoryPackageVulnerabilityListMap vulns,
      String repo, String name, String id, String version) /*-{
      if (!vulns[repo])
         vulns[repo] = {};
      if (!vulns[repo][name])
         vulns[repo][name] = [];
      var versions = {};
      versions[version] = true;
      vulns[repo][name].push({
         id: id,
         summary: "",
         details: "",
         versions: versions,
         ranges: []
      });
   }-*/;

   private static native void addArrayRepo(
      RepositoryPackageVulnerabilityListMap vulns, String repo) /*-{
      vulns[repo] = [];
   }-*/;
}
