/*
 * sas.js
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

define("mode/sas", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var TextMode = require("ace/mode/text").Mode;
var rules = require("mode/sas_highlight_rules");

var Mode = function() {
   this.HighlightRules = rules.SasHighlightRules;
};
oop.inherits(Mode, TextMode);

Mode.prototype.$id = "mode/sas";
Mode.prototype.blockComment = { start: "/*", end: "*/" };

Mode.prototype.getCompletions = function(state, session, pos, prefix)
{
   var line = session.getLine(pos.row);
   var token;
   if (prefix)
      token = session.getTokenAt(pos.row, pos.column);
   else
   {
      // With no prefix the token to the left may be absent or already
      // closed. Ask the tokenizer how it would treat a name at the cursor.
      var start = pos.row > 0 ? session.getState(pos.row - 1) : "start";
      var probe = line.slice(0, pos.column) + "x";
      token = this.getTokenizer().getLineTokens(probe, start).tokens.pop();
   }

   if (token && /^(comment|string|variable)$/.test(token.type))
      return [];

   // Ace replaces just the identifier, leaving a leading '%' in the buffer.
   var before = line.charAt(pos.column - prefix.length - 1);
   var words = before === "%" ? rules.macroKeywords : rules.keywords;
   var uppercase = /^[A-Z]+$/.test(prefix);
   return words.map(function(word) {
      return { value: uppercase ? word.toUpperCase() : word, meta: "keyword", score: 0 };
   });
};

exports.Mode = Mode;

});
