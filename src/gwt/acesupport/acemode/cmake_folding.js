/*
 * cmake_folding.js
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

// Folding for CMake: blocks from the command opening them to the one
// closing them, bracket comments, and arguments over several lines.
define("mode/cmake_folding", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var Range = require("ace/range").Range;
var BaseFoldMode = require("ace/mode/folding/fold_mode").FoldMode;
var CMakeCode = require("mode/cmake_code");

var FoldMode = exports.FoldMode = function() {};
oop.inherits(FoldMode, BaseFoldMode);

(function() {

   // The bracket closing the bracket comment that 'row' opens and doesn't
   // close, or null.
   function closingBracket(session, row)
   {
      var match = /^\s*#\[(=*)\[/.exec(session.getLine(row));
      if (!match)
         return null;

      var closing = "]" + match[1] + "]";
      return session.getLine(row).indexOf(closing, match[0].length) === -1 ? closing : null;
   }

   this.getFoldWidget = function(session, foldStyle, row)
   {
      if (CMakeCode.isOpener(CMakeCode.blockCommand(session, row)))
         return "start";

      if (CMakeCode.unclosedParen(session, row) !== -1)
         return "start";

      // a bracket comment begins a line only outside of a command, or of
      // another such comment
      var state = row > 0 ? session.getState(row - 1) : "start";
      if (CMakeCode.isTopLevel(state) && closingBracket(session, row))
         return "start";

      return "";
   };

   this.getFoldWidgetRange = function(session, foldStyle, row)
   {
      var line = session.getLine(row);

      // a block, from the end of its opening command
      var closer = CMakeCode.findCloser(session, row);
      if (closer !== -1)
      {
         var last = CMakeCode.lastRowOfCommand(session, row);
         if (last < closer)
         {
            var indent = /^\s*/.exec(session.getLine(closer))[0];
            return new Range(last, session.getLine(last).length, closer, indent.length);
         }
      }

      var column = CMakeCode.unclosedParen(session, row);
      if (column !== -1)
         return this.openingBracketBlock(session, "(", row, column);

      var closing = closingBracket(session, row);
      if (closing)
      {
         for (var r = row + 1; r < session.getLength(); r++)
         {
            var index = session.getLine(r).indexOf(closing);
            if (index !== -1)
               return new Range(row, line.length, r, index);
         }
      }

      return null;
   };

}).call(FoldMode.prototype);

});
