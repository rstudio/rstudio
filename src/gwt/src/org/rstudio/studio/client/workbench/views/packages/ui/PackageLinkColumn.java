/*
 * PackageLinkColumn.java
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
package org.rstudio.studio.client.workbench.views.packages.ui;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.rstudio.core.client.cellview.EnterOnRelease;
import org.rstudio.core.client.command.KeyboardShortcut;
import org.rstudio.core.client.dom.DomUtils;
import org.rstudio.core.client.widget.OperationWithInput;
import org.rstudio.studio.client.workbench.views.packages.PackagesConstants;
import org.rstudio.studio.client.workbench.views.packages.model.PackageInfo;
import org.rstudio.studio.client.workbench.views.packages.model.PackageVulnerabilityTypes.PackageVulnerability;
import org.rstudio.studio.client.workbench.views.packages.model.PackageVulnerabilityTypes.PackageVulnerabilityListMap;
import org.rstudio.studio.client.workbench.views.packages.model.PackageVulnerabilityTypes.RepositoryPackageVulnerabilityListMap;

import com.google.gwt.cell.client.AbstractCell;
import com.google.gwt.cell.client.ValueUpdater;
import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.dom.client.Element;
import com.google.gwt.dom.client.NativeEvent;
import com.google.gwt.event.dom.client.KeyCodes;
import com.google.gwt.resources.client.ClientBundle;
import com.google.gwt.resources.client.CssResource;
import com.google.gwt.resources.client.ImageResource;
import com.google.gwt.safehtml.client.SafeHtmlTemplates;
import com.google.gwt.safehtml.shared.SafeHtml;
import com.google.gwt.safehtml.shared.SafeHtmlBuilder;
import com.google.gwt.safehtml.shared.SafeUri;
import com.google.gwt.user.cellview.client.Column;
import com.google.gwt.view.client.ListDataProvider;


// package name column which includes a hyperlink to package docs
public abstract class PackageLinkColumn extends Column<PackageInfo, PackageInfo>
{
   public static class PackageLinkCell extends AbstractCell<PackageInfo>
   {
      public PackageLinkCell(final ListDataProvider<PackageInfo> dataProvider,
                             final PackagesDataGridStyle style,
                             final RepositoryPackageVulnerabilityListMap vulns,
                             final OperationWithInput<PackageInfo> onClicked,
                             final boolean alwaysUnderline)
      {
         super("click", "keydown", "keyup");

         dataProvider_ = dataProvider;
         style_ = style;
         vulns_ = vulns;
         onClicked_ = onClicked;
         alwaysUnderline_ = alwaysUnderline;
      }

      // render anchor using custom styles. detect selection and
      // add selected style to invert text color
      @Override
      public void render(Context context, PackageInfo value, SafeHtmlBuilder sb)
      {
         if (value == null)
            return;

         String classNames = alwaysUnderline_
               ? RESOURCES.styles().link() + " " + RESOURCES.styles().linkUnderlined()
               : RESOURCES.styles().link();

         sb.appendHtmlConstant("<div class=\"" + style_.packageColumn() + "\">");
         addVulnerabilityInfo(context, value, sb);
         sb.append(TEMPLATES.renderPackageName(classNames, value.getName()));
         sb.appendHtmlConstant("</div>");
      }

      private void addVulnerabilityInfo(Context context, PackageInfo value, SafeHtmlBuilder sb)
      {
         String name = value.getName();
         String version = value.getVersion();

         List<PackageVulnerability> pvList = vulnerabilitiesForPackage(vulns_, name, version);
         if (pvList.isEmpty())
         {
            sb.append(TEMPLATES.renderIconPlaceholder(RESOURCES.styles().iconPlaceholder()));
            return;
         }

         String vulnText = "";
         for (PackageVulnerability pvItem : pvList)
         {
            vulnText += "\n- " + pvItem.id + ": " + pvItem.summary;
         }

         String title =
            name + " " + version + " has the following known vulnerabilities:\n" + vulnText;

         SafeUri uri = RESOURCES.iconWarning().getSafeUri();
         sb.append(TEMPLATES.renderIcon(
               RESOURCES.styles().iconButton(), RESOURCES.styles().icon(),
               constants_.showPackageVulnerabilitiesLabel(name), title, uri));
      }

      // collect the vulnerabilities affecting this specific (name, version)
      // pair, sorted by id. the vulnerability data is keyed by repository, so
      // we merge matches across every repository key into a single list -- one
      // icon and dialog per row, rather than one per repository. each vuln
      // carries its own versions map, so we drop the ones that don't apply to
      // this row here; SessionPPM.R relies on this check when concatenating
      // cached vuln lists across libraries without deduping (see
      // ppm.aggregateVulnsByName). because the same CVE can surface under more
      // than one repository key, we also dedup by id so it appears only once.
      static List<PackageVulnerability> vulnerabilitiesForPackage(
         RepositoryPackageVulnerabilityListMap vulns, String name, String version)
      {
         List<PackageVulnerability> result = new ArrayList<>();
         Set<String> seenIds = new HashSet<>();

         vulns.forEach((String key) ->
         {
            PackageVulnerabilityListMap pvlMap = vulns.get(key);
            if (pvlMap == null || isArray(pvlMap) || !pvlMap.has(name))
               return;

            for (PackageVulnerability pvItem : pvlMap.get(name).asList())
            {
               if (pvItem.versions.has(version) && seenIds.add(pvItem.id))
               {
                  result.add(pvItem);
               }
            }
         });

         result.sort(new Comparator<PackageVulnerability>()
         {
            @Override
            public int compare(PackageVulnerability o1, PackageVulnerability o2)
            {
               return o1.id.compareToIgnoreCase(o2.id);
            }
         });

         return result;
      }

      // click event which occurs on the actual package link div
      // results in showing help for that package
      @Override
      public void onBrowserEvent(Context context, Element parent, PackageInfo value,
                                 NativeEvent event, ValueUpdater<PackageInfo> valueUpdater)
      {
         super.onBrowserEvent(context, parent, value, event, valueUpdater);

         JavaScriptObject target = event.getEventTarget().cast();
         if (!Element.is(target))
            return;
         Element targetEl = Element.as(target);

         // a click from the keyboard is on the button, not on its image
         Element button = DomUtils.findParentElement(targetEl, true,
               el -> el.hasClassName(RESOURCES.styles().iconButton()));

         if ("click".equals(event.getType()))
         {
            // verify that the click was on the package link
            if (targetEl.hasClassName(RESOURCES.styles().link()))
            {
               onPackageNameClicked(context);
               return;
            }

            if (button != null)
            {
               onIconClicked(context);
               return;
            }
         }
         else if (button != null)
         {
            // The button opens a dialog, so it acts when Enter is released:
            // a held key's repeats would go on to press the dialog's button.
            if (enterOnRelease_.isActivation(event, button))
               onIconClicked(context);
         }
         else if ("keydown".equals(event.getType()))
         {
            // The name isn't a native link, so Enter has to open it. A held
            // or modified Enter is left alone, as in the Files pane's list.
            if (event.getKeyCode() == KeyCodes.KEY_ENTER &&
                targetEl.hasClassName(RESOURCES.styles().link()) &&
                KeyboardShortcut.getModifierValue(event) == KeyboardShortcut.NONE &&
                !KeyboardShortcut.isRepeating(event))
            {
               event.preventDefault();
               onPackageNameClicked(context);
            }
         }
      }

      private void onPackageNameClicked(Context context)
      {
         int idx = context.getIndex();
         List<PackageInfo> data = dataProvider_.getList();
         if (idx >= 0 && idx < dataProvider_.getList().size())
         {
            onClicked_.execute(data.get(idx));
         }
      }

      private void onIconClicked(Context context)
      {
         int idx = context.getIndex();
         List<PackageInfo> data = dataProvider_.getList();
         if (idx >= 0 && idx < dataProvider_.getList().size())
         {
            PackageInfo info = data.get(idx);
            List<PackageVulnerability> pvList =
               vulnerabilitiesForPackage(vulns_, info.getName(), info.getVersion());
            if (pvList.isEmpty())
               return;

            PackageVulnerabilityModalDialog dialog = new PackageVulnerabilityModalDialog(info, pvList);
            dialog.showModal();
         }
      }

      // Guard against empty R lists serialized as JS arrays instead of objects.
      // The 'in' operator on arrays traverses Array.prototype, causing false
      // matches for package names like 'keys', 'pop', 'find', etc.
      private static native boolean isArray(Object obj) /*-{
         return Array.isArray(obj);
      }-*/;

      private final EnterOnRelease enterOnRelease_ = new EnterOnRelease();
      private final ListDataProvider<PackageInfo> dataProvider_;
      private final PackagesDataGridStyle style_;
      private final RepositoryPackageVulnerabilityListMap vulns_;
      private final OperationWithInput<PackageInfo> onClicked_;
      private final boolean alwaysUnderline_;
   }

   public PackageLinkColumn(final ListDataProvider<PackageInfo> dataProvider,
                            final PackagesDataGridStyle styles,
                            final RepositoryPackageVulnerabilityListMap vulns,
                            final OperationWithInput<PackageInfo> onClicked,
                            final boolean alwaysUnderline)
   {
      super(new PackageLinkCell(dataProvider, styles, vulns, onClicked, alwaysUnderline));
   }

   interface Templates extends SafeHtmlTemplates
   {
      // role="link" is how PackagesDataGrid recognizes the name as a control.
      @Template("<div class=\"{0}\" title=\"{1}\" role=\"link\" tabindex=\"-1\">{1}</div>")
      SafeHtml renderPackageName(String className, String title);

      @Template("<button type=\"button\" tabindex=\"-1\" class=\"{0}\" aria-label=\"{2}\" " +
                "title=\"{3}\"><img class=\"rstudio_vulnerability_icon {1}\" alt=\"\" " +
                "src=\"{4}\"></img></button>")
      SafeHtml renderIcon(String buttonClassName, String className, String label,
                          String hoverInfo, SafeUri imgUri);

      @Template("<div class=\"{0}\"></div>")
      SafeHtml renderIconPlaceholder(String className);
   }

   interface Styles extends CssResource
   {
      String icon();
      String iconButton();
      String iconPlaceholder();
      String link();
      String linkUnderlined();
   }

   interface Resources extends ClientBundle
   {
      @Source("iconOk.png")
      ImageResource iconOk();

      @Source("iconWarning.png")
      ImageResource iconWarning();

      @Source("iconError.png")
      ImageResource iconError();

      @Source("PackageLinkColumn.css")
      Styles styles();
   }

   static Resources RESOURCES = GWT.create(Resources.class);
   static
   {
      RESOURCES.styles().ensureInjected();
   }

   static Templates TEMPLATES = GWT.create(Templates.class);
   private static final PackagesConstants constants_ = GWT.create(PackagesConstants.class);
}
