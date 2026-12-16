/*
 * FileTypeRegistryTests.java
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
package org.rstudio.studio.client.common.filetypes;

import java.util.Set;

import com.google.gwt.core.client.GWT;
import com.google.gwt.junit.client.GWTTestCase;

import org.rstudio.core.client.command.AppCommand;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.model.Session;
import org.rstudio.studio.client.workbench.model.SessionInfo;

public class FileTypeRegistryTests extends GWTTestCase
{
   @Override
   public String getModuleName()
   {
      return "org.rstudio.studio.RStudioTests";
   }

   @Override
   protected void gwtSetUp()
   {
      // file type and icon lookups don't use the injected dependencies
      registry_ = new FileTypeRegistry(null, null, null, null, null, null);
   }

   public void testContainerfileIsDockerfile()
   {
      FileSystemItem file = FileSystemItem.createFile("~/project/Containerfile");

      assertSame(FileTypeRegistry.DOCKERFILE, registry_.getTypeForFile(file));

      FileIcon dockerIcon =
            registry_.getIconForFile(FileSystemItem.createFile("~/project/Dockerfile"));
      assertEquals(dockerIcon.getImageResource().getName(),
                   registry_.getIconForFile(file).getImageResource().getName());
   }

   public void testCMakeScriptCanBeRun()
   {
      FileType type = registry_.getTypeForFile(FileSystemItem.createFile("~/project/helpers.cmake"));

      assertSame(FileTypeRegistry.CMAKE, type);
      assertTrue(FileTypeRegistry.CMAKE.isScript());
      assertTrue(FileTypeRegistry.CMAKE.canSource());
      assertEquals("cmake -P", FileTypeRegistry.CMAKE.getScriptInterpreter());
      assertTrue(FileTypeRegistry.CMAKE.runsScriptInTerminal());

      // unlike a shell script, which the R console runs
      assertFalse(FileTypeRegistry.SH.runsScriptInTerminal());

      // it is run as a whole: there is nowhere to send its lines
      assertFalse(FileTypeRegistry.CMAKE.canExecuteCode());
   }

   public void testCMakeListfileIsCMakeButCannotBeRun()
   {
      // by its name, ahead of its extension
      FileType type = registry_.getTypeForFile(FileSystemItem.createFile("~/project/CMakeLists.txt"));

      assertSame(FileTypeRegistry.CMAKE_LISTS, type);
      assertSame(FileTypeRegistry.CMAKE.getEditorLanguage(),
                 FileTypeRegistry.CMAKE_LISTS.getEditorLanguage());
      assertFalse(FileTypeRegistry.CMAKE_LISTS.isScript());
      assertFalse(FileTypeRegistry.CMAKE_LISTS.canSource());
      assertFalse(FileTypeRegistry.CMAKE_LISTS.runsScriptInTerminal());

      assertSame(FileTypeRegistry.TEXT,
                 registry_.getTypeForFile(FileSystemItem.createFile("~/project/notes.txt")));
   }

   public void testSasProgramsOpenWithSasHighlighting()
   {
      FileSystemItem file = fileWithMime("~/analysis.sas", "text/plain");
      TextFileType type = registry_.getTextTypeForFile(file);

      assertEquals("mode/sas", type.getEditorLanguage().getParserName());
      assertTrue(type.getEditorLanguage().useAceLanguageTools());
      assertTrue(type.canShowScopeTree());
      assertTrue(type.canAutoIndent());
      assertSame(type, registry_.getTypeForFile(FileSystemItem.createFile("~/analysis.SAS")));
      assertSame(type, registry_.getTypeByTypeName("sas"));
      String icon = FileIconResources.INSTANCE.iconSas2x().getName();
      assertEquals(icon, type.getDefaultFileIcon().getImageResource().getName());
      assertEquals(icon, registry_.getIconForFile(file).getImageResource().getName());
      assertFalse(type.canSourceOnSave());
      assertFalse(type.canExecuteCode());
      assertSame(FileTypeRegistry.SASS, registry_.getTypeForExt(".sass"));
      assertNull(registry_.getTypeForExt(".sas7bdat"));
   }

   public void testSasEditingCommands()
   {
      Commands commands = GWT.create(Commands.class);
      Set<AppCommand> supported = FileTypeRegistry.SAS.getSupportedCommands(commands);
      assertTrue(supported.contains(commands.commentUncomment()));
      assertTrue(supported.contains(commands.reindent()));
      assertTrue(supported.contains(commands.toggleDocumentOutline()));
      assertFalse(supported.contains(commands.executeCode()));
      assertFalse(supported.contains(commands.showDiagnosticsActiveDocument()));
   }

   public void testSasIsAvailableInTheLanguageMenu()
   {
      EventBus events = new EventBus(null, null);
      Session session = new Session(events);
      session.setSessionInfo(createSessionInfo());
      FileTypeCommands commands = new FileTypeCommands(session, events, null);

      assertTrue(commands.statusBarFileTypes().contains(registry_.getTypeForExt(".sas")));
   }

   private static native SessionInfo createSessionInfo() /*-{
      return {quarto_config: {enabled: false}};
   }-*/;

   public void testKnownExtensionTakesPrecedenceOverReportedPlainText()
   {
      assertSame(FileTypeRegistry.R,
                 registry_.getTypeForFile(fileWithMime("~/analysis.R", "text/plain")));
   }

   public void testSvgUsesReportedMimeTypeWhenNoEditorTypeIsRegistered()
   {
      assertNull(registry_.getTypeForFile(fileWithMime("~/diagram.svg", "image/svg+xml")));
      assertSame(FileTypeRegistry.TEXT,
                 registry_.getTypeForFile(fileWithMime("~/diagram.svg", "text/plain")));
   }

   private static native FileSystemItem fileWithMime(String path, String mimeType) /*-{
      return {path: path, dir: false, mime_type: mimeType};
   }-*/;

   private FileTypeRegistry registry_;
}
