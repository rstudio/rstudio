/*
 * CMakeFileType.java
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

import java.util.HashSet;

import org.rstudio.core.client.command.AppCommand;
import org.rstudio.studio.client.common.reditor.EditorLanguage;
import org.rstudio.studio.client.workbench.commands.Commands;

import com.google.gwt.resources.client.ImageResource;

// CMake code. A script (*.cmake) can be run, with 'cmake -P' in the
// Terminal; the listfile of a project (CMakeLists.txt) can't, as the
// commands that describe a project aren't available to a script, so it can
// only be edited.
public class CMakeFileType extends TextFileType
{
   CMakeFileType(
         String id,
         String label,
         String defaultExtension,
         ImageResource defaultIcon,
         boolean isScript)
   {
      super(id,
            label,
            EditorLanguage.LANG_CMAKE,
            defaultExtension,
            defaultIcon,
            WordWrap.DEFAULT, // word wrap
            false, // source on save
            false, // execute code
            false, // execute all code
            false, // execute to current line
            false, // preview HTML
            false, // knit to HTML
            false, // compile PDF
            false, // execute chunks
            false, // auto-indent
            false, // check spelling
            false, // scope tree
            false  // preview from R
            );
      isScript_ = isScript;
   }

   @Override
   public boolean canSource()
   {
      return isScript_;
   }

   @Override
   public boolean canSourceWithEcho()
   {
      return canSource();
   }

   // A script is run as a whole: CMake has no interactive mode to send its
   // lines to, so no code is executed from the editor.
   @Override
   public boolean isScript()
   {
      return isScript_;
   }

   @Override
   public String getScriptInterpreter()
   {
      return isScript_ ? "cmake -P" : null;
   }

   // CMake has nothing to do with R, so its scripts are run in a shell: the
   // R session stays free, and the command can be edited and run again
   @Override
   public boolean runsScriptInTerminal()
   {
      return isScript_;
   }

   @Override
   public HashSet<AppCommand> getSupportedCommands(Commands commands)
   {
      HashSet<AppCommand> result = super.getSupportedCommands(commands);
      result.add(commands.commentUncomment());
      if (canSource())
         result.add(commands.sourceActiveDocument());
      if (canSourceWithEcho())
         result.add(commands.sourceActiveDocumentWithEcho());
      return result;
   }

   private final boolean isScript_;
}
