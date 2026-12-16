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
var TokenIterator = require("ace/token_iterator").TokenIterator;
var rules = require("mode/sas_highlight_rules");

// Put common choices first when the user hasn't typed a procedure name yet.
var procedures = [
   "print", "means", "sort", "freq", "contents", "sql", "format", "datasets",
   "summary", "transpose", "import", "export", "report", "tabulate", "sgplot",
   "anova", "append", "compare", "copy", "corr", "delete", "factor", "genmod",
   "glm", "lifetest", "logistic", "mixed", "options", "phreg", "printto",
   "rank", "reg", "sgpanel", "sgscatter", "surveyselect", "ttest", "univariate"
];

function isProc(token)
{
   return token && token.type === "keyword" && /^proc$/i.test(token.value);
}

function procedureCompletions(prefix)
{
   var uppercase = /^[A-Z]+$/.test(prefix);
   return procedures.map(function(word, index) {
      return { value: uppercase ? word.toUpperCase() : word, meta: "procedure",
               score: procedures.length - index };
   });
}

var Mode = function() {
   this.HighlightRules = rules.SasHighlightRules;
};
oop.inherits(Mode, TextMode);

Mode.prototype.$id = "mode/sas";
Mode.prototype.blockComment = { start: "/*", end: "*/" };

// Ace normally waits for a nonempty prefix before opening the live popup.
Mode.prototype.attachToSession = function(session)
{
   var mode = this;
   var pending = null;

   function onEndOperation(event)
   {
      var matches = pending;
      pending = null;
      if (!event || !event.command || event.command.name !== "insertstring" ||
          !event.editor.getOption("enableLiveAutocompletion"))
         return;

      // Ace filters the original matches in place. Once the user starts
      // typing a name, follow its case instead of the case of PROC.
      if (matches && /^[a-z]$/i.test(event.args))
      {
         var uppercase = /^[A-Z]$/.test(event.args);
         matches.forEach(function(item) {
            item.value = uppercase ? item.value.toUpperCase() : item.value.toLowerCase();
         });
      }

      if (event.args !== " ")
         return;

      var pos = event.editor.getCursorPosition();
      var token = session.getTokenAt(pos.row, pos.column - 1);
      if (isProc(token))
      {
         matches = procedureCompletions(token.value);
         event.editor.execCommand("startAutocomplete", { matches: matches });
         pending = matches;
      }
   }

   session.on("endOperation", onEndOperation);
   session.on("changeMode", function detach(event) {
      if (event.oldMode === mode)
      {
         session.off("endOperation", onEndOperation);
         session.off("changeMode", detach);
         var editor = session.$editor;
         if (editor && editor.completer && editor.completer.activated)
            editor.completer.detach();
      }
   });
};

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

   // Look before the prefix, skipping whitespace and comments even when
   // the procedure name starts on the line after PROC.
   var column = pos.column - prefix.length;
   var it = new TokenIterator(session, pos.row, column);
   var previous = column ? it.getCurrentToken() : it.stepBackward();
   while (previous && (previous.type === "comment" || /^\s+$/.test(previous.value)))
      previous = it.stepBackward();
   if (isProc(previous))
      return procedureCompletions(prefix || previous.value);

   // Ace replaces just the identifier, leaving a leading '%' in the buffer.
   var before = line.charAt(column - 1);
   var words = before === "%" ? rules.macroKeywords : rules.keywords;
   var uppercase = /^[A-Z]+$/.test(prefix);
   return words.map(function(word) {
      return { value: uppercase ? word.toUpperCase() : word, meta: "keyword", score: 0 };
   });
};

exports.Mode = Mode;

});
