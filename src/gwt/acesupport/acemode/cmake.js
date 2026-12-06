/*
 * cmake.js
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

// The editor mode for CMake: highlighting, indentation, folding, comments.
define("mode/cmake", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var TextMode = require("ace/mode/text").Mode;
var Range = require("ace/range").Range;
var CMakeHighlightRules = require("mode/cmake_highlight_rules").CMakeHighlightRules;
var CMakeFoldMode = require("mode/cmake_folding").FoldMode;
var CMakeCode = require("mode/cmake_code");

var Mode = function(suppressHighlighting, session) {
   this.$session = session;
   this.HighlightRules = CMakeHighlightRules;
   this.foldingRules = new CMakeFoldMode();
};
oop.inherits(Mode, TextMode);

(function() {

   this.lineCommentStart = "#";
   this.blockComment = { start: "#[[", end: "]]" };

   // The indent for the line after 'line', which is the text of 'row' up to
   // the cursor.
   this.getNextLineIndent = function(state, line, tab, row)
   {
      var session = this.$session;

      // Ace's Enter doesn't pass the row; by then the cursor is on the new
      // line below it (as in r_code_model.js)
      if (typeof row !== "number" && session)
         row = session.getSelection().getCursor().row - 1;

      var known = session && typeof row === "number";
      var indent = this.$getIndent(line);

      // 'state' is the one that the whole of the row ends in: what matters
      // is the one that the text up to the cursor does
      var startState = known && row > 0 ? session.getState(row - 1) : "start";
      var endState = this.getTokenizer().getLineTokens(line, startState).state;

      if (!CMakeCode.isTopLevel(endState))
      {
         // arguments carrying on are indented from the command, once; and
         // a string or a bracket argument left open is left alone
         var opensArguments = CMakeCode.isTopLevel(startState) && CMakeCode.inArguments(endState);
         return opensArguments ? indent + tab : indent;
      }

      // the line ends a command (if it holds one at all): go by the line
      // that the command began on
      var first = known ? CMakeCode.firstRowOfCommand(session, row) : row;
      var firstLine = first === row ? line : session.getLine(first);
      var command = CMakeCode.commandName(firstLine);
      indent = this.$getIndent(firstLine);

      // 'endif' or 'else' (say) may be about to be outdented (see
      // autoOutdent); follow where it is going rather than where it is
      if (known && (CMakeCode.isCloser(command) || CMakeCode.isMiddle(command)))
      {
         var opener = CMakeCode.findOpener(session, first, command);
         if (opener !== -1)
            indent = this.$getIndent(session.getLine(opener));
      }

      if (CMakeCode.isOpener(command) || CMakeCode.isMiddle(command))
         indent += tab;

      return indent;
   };

   // Outdent 'endif', 'else' and the like as their arguments are opened,
   // and a closing parenthesis typed first on a line.
   this.checkOutdent = function(state, line, input)
   {
      if (/^\s*$/.test(line) && /^\)/.test(input))
         return true;

      return /^\(/.test(input) && CMakeCode.reClosing.test(line);
   };

   this.autoOutdent = function(state, session, row)
   {
      var line = session.getLine(row);
      var current = this.$getIndent(line);
      var indent = null;

      if (line.charAt(current.length) === ")")
      {
         // a closing parenthesis goes where the line with its opening one
         // starts
         var opening = session.findMatchingBracket({ row: row, column: current.length + 1 });
         if (opening && opening.row !== row)
            indent = this.$getIndent(session.getLine(opening.row));
      }
      else
      {
         // and a closing or continuing command where its opening one does
         // (it is one only at the start of a command, and so a keyword)
         var command = CMakeCode.blockCommand(session, row);
         if (CMakeCode.isCloser(command) || CMakeCode.isMiddle(command))
         {
            var opener = CMakeCode.findOpener(session, row, command);
            if (opener !== -1)
               indent = this.$getIndent(session.getLine(opener));
         }
      }

      if (indent !== null && indent !== current)
         session.replace(new Range(row, 0, row, current.length), indent);
   };

   // brackets and quotes are paired as typed by auto_brace_insert.js
   this.transformAction = function(state, action, editor, session, param)
   {
      return false;
   };

   this.$id = "mode/cmake";

}).call(Mode.prototype);

exports.Mode = Mode;

});
