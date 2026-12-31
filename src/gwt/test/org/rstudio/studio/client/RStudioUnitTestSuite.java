/*
 * RStudioUnitTestSuite.java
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
package org.rstudio.studio.client;

import org.rstudio.core.client.AnsiCodeTests;
import org.rstudio.core.client.ConsoleOutputWriterTests;
import org.rstudio.core.client.DebouncedCommandTests;
import org.rstudio.core.client.DragDropReceiverTests;
import org.rstudio.core.client.ElementIdsTests;
import org.rstudio.core.client.SafeHtmlUtilTests;
import org.rstudio.core.client.StringUtilTests;
import org.rstudio.core.client.TextCursorTests;
import org.rstudio.core.client.URIUtilsTests;
import org.rstudio.core.client.VirtualConsoleTests;
import org.rstudio.core.client.cellview.ImageButtonColumnTests;
import org.rstudio.core.client.cellview.TriStateCheckboxCellTests;
import org.rstudio.core.client.command.AppCommandMenuImageTests;
import org.rstudio.core.client.command.BaseMenuBarTests;
import org.rstudio.core.client.command.EmbeddedKeyRoutingTests;
import org.rstudio.core.client.command.KeyMapDispatchTests;
import org.rstudio.core.client.dom.DomUtilsTests;
import org.rstudio.core.client.files.ConfigFileBackedTests;
import org.rstudio.core.client.files.FileSystemItemTests;
import org.rstudio.core.client.files.PosixFileSystemContextTests;
import org.rstudio.core.client.files.filedialog.DirectoryContentsWidgetTests;
import org.rstudio.core.client.files.filedialog.FileDialogNavigationTests;
import org.rstudio.core.client.layout.BinarySplitLayoutPanelTests;
import org.rstudio.core.client.widget.CommandShortcutReferenceTests;
import org.rstudio.core.client.widget.FastSelectTableTests;
import org.rstudio.core.client.widget.LayoutGridTests;
import org.rstudio.core.client.widget.MiniPopupPanelTests;
import org.rstudio.core.client.widget.ModalDialogTrackerTests;
import org.rstudio.core.client.widget.RadioMenuItemTests;
import org.rstudio.core.client.widget.RowTableTests;
import org.rstudio.core.client.widget.SearchWidgetTests;
import org.rstudio.core.client.widget.SlideLabelTests;
import org.rstudio.core.client.widget.ToolbarButtonTests;
import org.rstudio.core.client.widget.ToolbarKeyboardNavigationTests;
import org.rstudio.core.client.widget.ToolbarMenuButtonTests;
import org.rstudio.core.client.widget.WidgetListBoxTests;
import org.rstudio.core.client.widget.WizardTests;
import org.rstudio.studio.client.application.ApplicationUtilsTests;
import org.rstudio.studio.client.application.ui.WarningBarListTests;
import org.rstudio.studio.client.application.ui.ApplicationWindowTests;
import org.rstudio.studio.client.application.ui.LoadingBackgroundTests;
import org.rstudio.studio.client.workbench.WorkbenchWarningTests;
import org.rstudio.studio.client.workbench.codesearch.CodeSearchItemKindTests;
import org.rstudio.studio.client.workbench.codesearch.CodeSearchOracleTests;
import org.rstudio.studio.client.workbench.codesearch.CodeSearchSuggestionTests;
import org.rstudio.studio.client.application.QuitGateTests;
import org.rstudio.studio.client.application.model.UpdateCheckResultTests;
import org.rstudio.studio.client.application.model.SessionScopeTests;
import org.rstudio.studio.client.common.debugging.ErrorManagerTests;
import org.rstudio.studio.client.common.filetypes.FileIconRendererTests;
import org.rstudio.studio.client.common.filetypes.FileIconTests;
import org.rstudio.studio.client.common.filetypes.FileTypeRegistryTests;
import org.rstudio.studio.client.common.r.RTokenizerTests;
import org.rstudio.studio.client.common.rstudioapi.model.ChoiceListDialogTests;
import org.rstudio.studio.client.common.satellite.SatelliteManagerTests;
import org.rstudio.studio.client.common.shell.ConsoleErrorTrackerTests;
import org.rstudio.studio.client.common.sourcemarkers.SourceMarkerItemCodecTests;
import org.rstudio.studio.client.projects.PackageNamePatternTests;
import org.rstudio.studio.client.projects.ProjectMRUListTests;
import org.rstudio.studio.client.projects.model.ProjectMRUEntryTests;
import org.rstudio.studio.client.projects.model.ProjectTemplateDescriptionTests;
import org.rstudio.studio.client.projects.model.ProjectTemplateWidgetTests;
import org.rstudio.studio.client.projects.ui.prefs.ProjectPreferencesPaneTests;
import org.rstudio.studio.client.renv.RVersionChooserTests;
import org.rstudio.studio.client.renv.ui.ChooseRVersionDialogTests;
import org.rstudio.studio.client.rsconnect.ui.EnvironmentVariablesDialogTests;
import org.rstudio.studio.client.server.ServerErrorCauseTests;
import org.rstudio.studio.client.workbench.WorkbenchListManagerTests;
import org.rstudio.studio.client.workbench.model.EventBasedChangeTrackerTests;
import org.rstudio.studio.client.workbench.model.RemoteFileSystemContextTests;
import org.rstudio.studio.client.workbench.model.SessionOpenerTests;
import org.rstudio.studio.client.workbench.model.SessionTests;
import org.rstudio.studio.client.workbench.prefs.model.PrefsTests;
import org.rstudio.studio.client.workbench.views.environment.dataimport.model.DataImportPreviewResponseTests;
import org.rstudio.studio.client.workbench.views.jobs.model.JobManagerTests;
import org.rstudio.studio.client.workbench.views.jobs.view.JobsListTests;
import org.rstudio.studio.client.workbench.views.chat.AssistantComposerTests;
import org.rstudio.studio.client.workbench.views.chat.AssistantExplainerTests;
import org.rstudio.studio.client.workbench.views.chat.PositAiInstallManagerTests;
import org.rstudio.studio.client.workbench.views.output.lint.model.LintItemTests;
import org.rstudio.studio.client.workbench.views.packages.ui.PackageLinkColumnTests;
import org.rstudio.studio.client.workbench.views.packages.ui.PackagesDataGridTests;
import org.rstudio.studio.client.workbench.views.plots.ui.manipulator.ManipulatorControlTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.VimrcLoaderTests;
import org.rstudio.studio.client.workbench.views.console.shell.ConsoleLanguageTrackerTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.ace.AceCommandManagerTests;
import org.rstudio.studio.client.workbench.views.console.shell.assist.CompletionPopupPanelTests;
import org.rstudio.studio.client.workbench.views.console.shell.assist.PopupPositionerTests;
import org.rstudio.studio.client.workbench.views.console.shell.assist.QualifiedNameTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.assist.RChunkHeaderParserTests;
import org.rstudio.studio.client.workbench.views.vcs.common.diff.UnifiedParserTest;
import org.rstudio.studio.client.workbench.views.vcs.common.model.VcsStateTests;
import org.rstudio.studio.client.workbench.views.terminal.TerminalLocalEchoTests;
import org.rstudio.studio.client.workbench.views.terminal.TerminalSessionSocketTests;
import org.rstudio.studio.client.workbench.views.terminal.TerminalWebSocketTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.ChunkContextUiTests;
import org.rstudio.studio.client.rmarkdown.model.YamlTreeTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.DefaultChunkOptionsPopupPanelTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.display.ChunkOptionsPopupPanelTests;
import org.rstudio.studio.client.workbench.views.source.editors.text.status.StatusBarWidgetTests;
import org.rstudio.testrunner.TestRunnerTests;

import com.google.gwt.junit.tools.GWTTestSuite;

import junit.framework.Test;

public class RStudioUnitTestSuite extends GWTTestSuite
{
   public static Test suite()
   {
      GWTTestSuite suite = new GWTTestSuite("RStudio Unit Test Suite");
      suite.addTestSuite(RTokenizerTests.class);
      suite.addTestSuite(VirtualConsoleTests.class); // SLOW
      suite.addTestSuite(ConsoleOutputWriterTests.class); // SLOW
      suite.addTestSuite(StringUtilTests.class);
      suite.addTestSuite(DebouncedCommandTests.class);
      suite.addTestSuite(DragDropReceiverTests.class);
      suite.addTestSuite(EmbeddedKeyRoutingTests.class);
      suite.addTestSuite(KeyMapDispatchTests.class);
      suite.addTestSuite(BaseMenuBarTests.class);
      suite.addTestSuite(DomUtilsTests.class);
      suite.addTestSuite(MiniPopupPanelTests.class);
      suite.addTestSuite(PopupPositionerTests.class);
      suite.addTestSuite(CompletionPopupPanelTests.class);
      suite.addTestSuite(ConsoleLanguageTrackerTests.class);
      suite.addTestSuite(QualifiedNameTests.class);
      suite.addTestSuite(ModalDialogTrackerTests.class);
      suite.addTestSuite(SearchWidgetTests.class);
      suite.addTestSuite(ToolbarButtonTests.class);
      suite.addTestSuite(ToolbarKeyboardNavigationTests.class);
      suite.addTestSuite(ToolbarMenuButtonTests.class);
      suite.addTestSuite(LayoutGridTests.class);
      suite.addTestSuite(WidgetListBoxTests.class);
      suite.addTestSuite(FastSelectTableTests.class);
      suite.addTestSuite(RowTableTests.class);
      suite.addTestSuite(RadioMenuItemTests.class);
      suite.addTestSuite(SlideLabelTests.class);
      suite.addTestSuite(BinarySplitLayoutPanelTests.class);
      suite.addTestSuite(StatusBarWidgetTests.class);
      suite.addTestSuite(AnsiCodeTests.class);
      suite.addTestSuite(TerminalLocalEchoTests.class);
      suite.addTestSuite(TerminalSessionSocketTests.class);
      suite.addTestSuite(TerminalWebSocketTests.class);
      suite.addTestSuite(JobManagerTests.class);
      suite.addTestSuite(URIUtilsTests.class);
      suite.addTestSuite(RChunkHeaderParserTests.class);
      suite.addTestSuite(DefaultChunkOptionsPopupPanelTests.class);
      suite.addTestSuite(ChunkOptionsPopupPanelTests.class);
      suite.addTestSuite(EnvironmentVariablesDialogTests.class);
      suite.addTestSuite(ChoiceListDialogTests.class);
      suite.addTestSuite(ProjectTemplateWidgetTests.class);
      suite.addTestSuite(ProjectTemplateDescriptionTests.class);
      suite.addTestSuite(PackageNamePatternTests.class);
      suite.addTestSuite(WizardTests.class);
      suite.addTestSuite(TextCursorTests.class);
      suite.addTestSuite(SessionScopeTests.class);
      suite.addTestSuite(SessionTests.class);
      suite.addTestSuite(SessionOpenerTests.class);
      suite.addTestSuite(RemoteFileSystemContextTests.class);
      suite.addTestSuite(EventBasedChangeTrackerTests.class);
      suite.addTestSuite(FileDialogNavigationTests.class);
      suite.addTestSuite(DirectoryContentsWidgetTests.class);
      suite.addTestSuite(WorkbenchListManagerTests.class);
      suite.addTestSuite(ErrorManagerTests.class);
      suite.addTestSuite(ConsoleErrorTrackerTests.class);
      suite.addTestSuite(SatelliteManagerTests.class);
      suite.addTestSuite(JobsListTests.class);
      suite.addTestSuite(ElementIdsTests.class);
      suite.addTestSuite(FileSystemItemTests.class);
      suite.addTestSuite(PosixFileSystemContextTests.class);
      suite.addTestSuite(ConfigFileBackedTests.class);
      suite.addTestSuite(FileIconTests.class);
      suite.addTestSuite(FileIconRendererTests.class);
      suite.addTestSuite(FileTypeRegistryTests.class);
      suite.addTestSuite(ChunkContextUiTests.class);
      suite.addTestSuite(SafeHtmlUtilTests.class);
      suite.addTestSuite(CodeSearchItemKindTests.class);
      suite.addTestSuite(CodeSearchOracleTests.class);
      suite.addTestSuite(CodeSearchSuggestionTests.class);
      suite.addTestSuite(CommandShortcutReferenceTests.class);
      suite.addTestSuite(LintItemTests.class);
      suite.addTestSuite(AssistantComposerTests.class);
      suite.addTestSuite(AssistantExplainerTests.class);
      suite.addTestSuite(PositAiInstallManagerTests.class);
      suite.addTestSuite(PackageLinkColumnTests.class);
      suite.addTestSuite(PackagesDataGridTests.class);
      suite.addTestSuite(ManipulatorControlTests.class);
      suite.addTestSuite(SourceMarkerItemCodecTests.class);
      suite.addTestSuite(TestMocks.class);
      suite.addTestSuite(ApplicationUtilsTests.class);
      suite.addTestSuite(WarningBarListTests.class);
      suite.addTestSuite(ApplicationWindowTests.class);
      suite.addTestSuite(LoadingBackgroundTests.class);
      suite.addTestSuite(WorkbenchWarningTests.class);
      suite.addTestSuite(QuitGateTests.class);
      suite.addTestSuite(UpdateCheckResultTests.class);
      suite.addTestSuite(ProjectMRUEntryTests.class);
      suite.addTestSuite(ProjectMRUListTests.class);
      suite.addTestSuite(ProjectPreferencesPaneTests.class);
      suite.addTestSuite(YamlTreeTests.class);
      suite.addTestSuite(DataImportPreviewResponseTests.class);
      suite.addTestSuite(PrefsTests.class);
      suite.addTestSuite(VimrcLoaderTests.class);
      suite.addTestSuite(VcsStateTests.class);
      suite.addTestSuite(UnifiedParserTest.class);
      suite.addTestSuite(AppCommandMenuImageTests.class);
      suite.addTestSuite(ImageButtonColumnTests.class);
      suite.addTestSuite(TriStateCheckboxCellTests.class);
      suite.addTestSuite(ServerErrorCauseTests.class);
      suite.addTestSuite(RVersionChooserTests.class);
      suite.addTestSuite(ChooseRVersionDialogTests.class);
      suite.addTestSuite(AceCommandManagerTests.class);
      suite.addTestSuite(TestRunnerTests.class);

      return suite;
   }
}
