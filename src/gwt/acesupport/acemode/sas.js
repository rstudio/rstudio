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
var Range = require("ace/range").Range;
var TextMode = require("ace/mode/text").Mode;
var TokenIterator = require("ace/token_iterator").TokenIterator;
var SasCodeModel = require("mode/sas_code_model").SasCodeModel;
var rules = require("mode/sas_highlight_rules");

// Rank context-specific results ahead of Ace's ordinary document words.
var contextScore = 1000000;

// Put common choices first when the user hasn't typed a procedure name yet.
var procedures = [
   "print", "means", "sort", "freq", "contents", "sql", "format", "datasets",
   "summary", "transpose", "import", "export", "report", "tabulate", "sgplot",
   "anova", "append", "compare", "copy", "corr", "delete", "factor", "genmod",
   "glm", "lifetest", "logistic", "mixed", "options", "phreg", "printto",
   "rank", "reg", "sgpanel", "sgscatter", "surveyselect", "ttest", "univariate"
];

var functions = [
   "abs", "cat", "cats", "catt", "catx", "ceil", "coalesce", "coalescec",
   "compress", "count", "countw", "date", "datepart", "datetime", "day",
   "dif", "exp", "find", "floor", "ifc", "ifn", "index", "input", "int",
   "intck", "intnx", "lag", "left", "length", "log", "lowcase", "max",
   "mdy", "mean", "min", "missing", "month", "n", "nmiss", "propcase",
   "put", "rand", "round", "scan", "sqrt", "std", "strip", "substr",
   "sum", "timepart", "today", "tranwrd", "trim", "upcase", "year"
];

// Ace inserts the parens with the name. Leave the cursor between them.
var functionCompleter = {
   onInsert: function(editor) { editor.navigateLeft(1); }
};

// Ace's document words and completion prefixes both include hyphens.
// Split both at SAS operators so accepting netPay in gross-netP replaces
// just netP and never inserts a second copy of gross-.
var wordCompleter = {
   identifierRegexps: [/\w/],
   getCompletions: function(editor, session, pos, prefix, callback)
   {
      var words = Object.create(null);
      var text = session.getValue();
      var cursor = session.getDocument().positionToIndex(pos);
      var pattern = /\b[a-z_]\w*/ig;
      var match;
      while ((match = pattern.exec(text)))
      {
         var word = match[0];
         if (match.index === cursor - prefix.length || word === prefix)
            continue;
         var score = text.length - Math.abs(cursor - match.index);
         words[word] = Math.max(words[word] || 0, score);
      }
      callback(null, Object.keys(words).map(function(word) {
         return { value: word, meta: "local", score: words[word] };
      }));
   }
};

function isProc(token)
{
   return token && token.type === "keyword" && /^proc$/i.test(token.value);
}

function procedureCompletions(prefix)
{
   var uppercase = /^[A-Z]+$/.test(prefix);
   return procedures.map(function(word, index) {
      return { value: uppercase ? word.toUpperCase() : word, meta: "procedure",
               score: contextScore + procedures.length - index };
   });
}

var Mode = function() {
   this.HighlightRules = rules.SasHighlightRules;
};
oop.inherits(Mode, TextMode);

Mode.prototype.$id = "mode/sas";
Mode.prototype.blockComment = { start: "/*", end: "*/" };

// A macro call can be pending inside a quoted string. Check the whole
// tokenizer stack before changing text on the following line.
function insideLiteral(session, row, forComment)
{
   return row >= 0 && [].concat(session.getState(row)).some(function(state) {
      return /^(data4?|string\d*|str|bquote|nrstr)$/.test(state) ||
             (forComment && /^(blockComment|commentStatement|dataHeader4?)$/.test(state));
   });
}

// Ace's default block toggle treats a trailing comment as if the whole
// line were commented. Wrap each selected line, reopening the comment
// immediately after any existing terminator (even one inside a string).
Mode.prototype.toggleCommentLines = function(state, session, start, end)
{
   var doc = session.getDocument();
   this.codeModel.$buildScopeTreeUpToRow(end);
   // Only wrap whole literals, inline data and comments.
   if (insideLiteral(session, start - 1, true) || insideLiteral(session, end, true))
      return;

   var lines = doc.getLines(start, end);
   // A single block can span several lines. Strip just its outer pair,
   // leaving any whitespace around the selection intact.
   var block = lines.join("\n").trim();
   if (block.startsWith("/*") && block.includes("\n") &&
       block.indexOf("*/", 2) === block.length - 2)
   {
      var first = lines.findIndex(line => line.trim());
      var last = lines.length - 1;
      while (!lines[last].trim())
         last--;
      var open = lines[first].indexOf("/*");
      var close = lines[last].lastIndexOf("*/");
      doc.removeInLine(start + last, close, close + 2);
      doc.removeInLine(start + first, open, open + 2);
      return;
   }

   var remove = lines.every(function(line) {
      var text = line.trim();
      if (!text)
         return true;
      // Consume each escaped terminator as a unit. Adjacent comments
      // otherwise create overlapping delimiter matches.
      return text.length >= 4 && text.startsWith("/*") && text.endsWith("*/") &&
             !text.slice(2, -2).replace(/\*\/\/\*/g, " ").includes("*/");
   });

   lines.forEach(function(line, index) {
      var first = line.search(/\S/);
      if (first < 0)
         return;

      // Work right to left so the selection follows the original code.
      var row = start + index;
      var last = line.trimEnd().length;
      if (remove)
      {
         doc.removeInLine(row, last - 2, last);
         for (var i = last - 6; i >= first + 2; i--)
            if (line.substr(i, 4) === "*//*")
               doc.removeInLine(row, i + 2, i + 4);
         doc.removeInLine(row, first, first + 2);
      }
      else
      {
         doc.insertInLine({ row: row, column: last }, "*/");
         for (var i = last - 2; i >= first; i--)
            if (line.substr(i, 2) === "*/")
               doc.insertInLine({ row: row, column: i + 2 }, "/*");
         doc.insertInLine({ row: row, column: first }, "/*");
      }
   });
};

Mode.prototype.attachToSession = function(session)
{
   var mode = this;
   var model = new SasCodeModel(session);
   this.codeModel = model;
   this.foldingRules = model;
   var invalidate = model.invalidate.bind(model);
   var pending = null;

   var original;
   var local;
   function onCommand(event)
   {
      var editor = event.editor;
      // Ace's bulk indent (also Vim '=') calls getNextLineIndent without
      // the row, just like Enter. RStudio's reindent supplies the actual
      // row and preserves the contents of strings and inline data.
      if (event.command.name === "autoindent" && session.reindent)
      {
         event.preventDefault();
         var selection = editor.selection;
         if (selection.isEmpty())
            session.reindent(new Range(0, 0, session.getLength() - 1, 0));
         else
            selection.getAllRanges().forEach(range => session.reindent(range));
         return;
      }

      // Completion can be enabled after the session is attached.
      if (!editor.completers || editor.completers === local)
         return;
      var textCompleter = require("ace/autocomplete/text_completer");
      original = editor.completers;
      local = original.map(function(completer) {
         return completer === textCompleter ? wordCompleter : completer;
      });
      editor.completers = local;
   }

   function onChangeEditor(event)
   {
      if (event.editor)
         event.editor.commands.on("exec", onCommand);
      var editor = event.oldEditor;
      if (!editor)
         return;
      editor.commands.off("exec", onCommand);
      if (local && editor.completers === local)
         editor.completers = original;
      if (editor.completer && editor.completer.activated)
         editor.completer.detach();
   }

   function onEndOperation(event)
   {
      var matches = pending;
      pending = null;
      if (!event || !event.command || event.command.name !== "insertstring" ||
          !event.editor.getOption("enableLiveAutocompletion"))
         return;

      // Ace filters the original matches in place. Follow the first
      // letter typed after the trigger, preserving local spellings.
      if (matches && /^[a-z]$/i.test(event.args))
      {
         var uppercase = /^[A-Z]$/.test(event.args);
         matches.forEach(function(item) {
            if (uppercase)
               item.value = item.value.toUpperCase();
            else if (item.meta === "procedure")
               item.value = item.value.toLowerCase();
         });
      }

      // These triggers don't have the identifier prefix Ace waits for.
      if (event.args !== " " && event.args !== "&" && event.args !== "%")
         return;

      var pos = event.editor.getCursorPosition();
      if (event.args === " ")
      {
         var token = session.getTokenAt(pos.row, pos.column - 1);
         if (!isProc(token))
            return;
         matches = procedureCompletions(token.value);
      }
      else
         matches = mode.getCompletions(null, session, pos, "");

      if (matches.length)
      {
         event.editor.execCommand("startAutocomplete", { matches: matches });
         pending = matches;
      }
   }

   session.on("change", invalidate);
   onChangeEditor({ editor: session.$editor });
   session.on("changeEditor", onChangeEditor);
   session.on("endOperation", onEndOperation);
   session.on("changeMode", function detach(event) {
      if (event.oldMode === mode)
      {
         session.off("change", invalidate);
         session.off("changeEditor", onChangeEditor);
         session.off("endOperation", onEndOperation);
         session.off("changeMode", detach);
         onChangeEditor({ oldEditor: session.$editor });
      }
   });
};

Mode.prototype.getNextLineIndent = function(state, line, tab, row, reindent)
{
   var model = this.codeModel;
   var session = model.session;
   // On Enter, Ace has already moved the cursor to the following line.
   if (typeof row !== "number")
      row = session.getSelection().getCursor().row - 1;
   model.$buildScopeTreeUpToRow(row);
   var info = model.rows[row];
   if (!info)
      return this.$getIndent(line);

   // Leading whitespace is significant in inline records and literals.
   if (insideLiteral(session, row, false))
      return reindent ? this.$getIndent(session.getLine(row + 1)) : "";

   if (info.top)
      return this.$getIndent(session.getLine(info.top.pos.row)) + tab;
   if (info.align != null)
      return this.$getIndent(session.getLine(info.align));
   return reindent ? "" : this.$getIndent(line);
};

Mode.prototype.checkOutdent = function(state, line, input)
{
   return input === ";";
};

Mode.prototype.autoOutdent = function(state, session, row)
{
   this.codeModel.$buildScopeTreeUpToRow(row);
   var opener = this.codeModel.rows[row].align;
   if (opener == null)
      return;
   var indent = this.$getIndent(session.getLine(opener));
   var current = this.$getIndent(session.getLine(row));
   if (current !== indent)
      session.replace(new Range(row, 0, row, current.length), indent);
};

Mode.prototype.getCompletions = function(state, session, pos, prefix)
{
   this.codeModel.$buildScopeTreeUpToRow(pos.row);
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

   if (!token || token.type === "comment" || token.type === "string")
      return [];

   // Ace replaces only the identifier, leaving the sigil in the buffer.
   var column = pos.column - prefix.length;
   var before = line.charAt(column - 1);
   var uppercase = /^[A-Z]+$/.test(prefix);
   function items(words, meta, score)
   {
      return words.map(function(word) {
         return { value: uppercase ? word.toUpperCase() : word, meta: meta, score: score };
      });
   }

   if (before === "&" && token.type === "variable")
      return items(this.codeModel.macroNames(pos, true), "macro variable", contextScore);
   if (before === "&" || token.type === "variable")
      return [];
   if (before === "%")
      return items(this.codeModel.macroNames(pos, false), "macro", contextScore + 1)
         .concat(items(rules.macroKeywords, "keyword", contextScore));

   // Look before the prefix, skipping whitespace and comments even when
   // the procedure name starts on the line after PROC.
   var it = new TokenIterator(session, pos.row, column);
   var previous = column ? it.getCurrentToken() : it.stepBackward();
   while (previous && (previous.type === "comment" || /^\s+$/.test(previous.value)))
      previous = it.stepBackward();
   if (isProc(previous))
      return procedureCompletions(prefix || previous.value);

   var calls = items(functions, "function", -1);
   var hasParen = /^\s*\(/.test(line.slice(pos.column));
   calls.forEach(function(item) {
      item.caption = item.value + "()";
      if (!hasParen)
      {
         item.value = item.caption;
         item.completer = functionCompleter;
      }
   });
   return items(rules.keywords, "keyword", 0).concat(calls);
};

exports.Mode = Mode;

});
