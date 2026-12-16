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

// Resolve the identifier at acceptance. A stored range goes stale as
// the cursor moves, and different cursors can have different suffixes.
var sasCompleter = {
   insertMatch: function(editor, item)
   {
      editor.forEachSelection(function(ed) {
         var pos = ed.getCursorPosition();
         var line = ed.session.getLine(pos.row);
         var begin = pos.column - /\w*$/.exec(line.slice(0, pos.column))[0].length;
         var end = pos.column + /^\w*/.exec(line.slice(pos.column))[0].length;
         var value = item.value;
         var addParens = item.meta === "function" && !/^\s*\(/.test(line.slice(end));
         if (item.meta === "function")
            value = value.replace(/\(\)$/, "") + (addParens ? "()" : "");
         var after = ed.session.replace(new Range(pos.row, begin, pos.row, end), value);
         ed.moveCursorTo(after.row, after.column - (addParens ? 1 : 0));
      });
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
               completer: sasCompleter, score: contextScore + procedures.length - index };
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
function insideLiteral(state, forComment)
{
   return [].concat(state).some(function(state) {
      return /^(data4?|string\d*|str|bquote|nrstr)$/.test(state) ||
             (forComment && /^(blockComment|commentStatement|dataHeader4?)$/.test(state));
   });
}

// Ace's default block toggle treats a trailing comment as if the whole
// line were commented. Wrap each selected line, escaping embedded
// terminators so they cannot be confused with adjacent comments.
Mode.prototype.toggleCommentLines = function(state, session, start, end)
{
   var doc = session.getDocument();
   this.codeModel.$buildScopeTreeUpToRow(end);
   // Only wrap whole literals, inline data and comments.
   if ((start && insideLiteral(session.getState(start - 1), true)) ||
       insideLiteral(session.getState(end), true))
      return;

   // Remove the delimiters of every complete block if there's only
   // whitespace between them. Edit from right to left so Ace keeps the
   // selection anchored to the original code.
   var range = new Range(start, 0, end, doc.getLine(end).length);
   var text = doc.getTextRange(range);
   var blocks = /\/\*[\s\S]*?\*\//g;
   if (!text.replace(blocks, "").trim())
   {
      var edits = [];
      var match;
      while ((match = blocks.exec(text)))
      {
         var block = match[0];
         // Only wrappers marked by this command use backslash escaping.
         var escaped = block.startsWith("/*~") && !/[\r\n]/.test(block) && /\*\\+\//.test(block);
         edits.push([match.index, escaped ? 3 : 2]);
         if (escaped)
         {
            var escape = /\*\\+\//g;
            var token;
            while ((token = escape.exec(block)))
               edits.push([match.index + token.index + 1, 1]);
         }
         edits.push([blocks.lastIndex - 2, 2]);
      }
      edits.reverse().forEach(function(edit) {
         var pos = doc.indexToPosition(edit[0], start);
         doc.removeInLine(pos.row, pos.column, pos.column + edit[1]);
      });
      return;
   }

   doc.getLines(start, end).forEach(function(line, index) {
      var first = line.search(/\S/);
      if (first < 0)
         return;
      var row = start + index;
      var selection = session.getSelection();
      var endpoint = selection.isBackwards() ? selection.anchor : selection.lead;
      var insertRight = endpoint.$insertRight;
      if (!selection.isEmpty())
         endpoint.$insertRight = true;
      doc.insertInLine({ row: row, column: line.trimEnd().length }, "*/");
      endpoint.$insertRight = insertRight;
      var escape = /\*\\*\//.test(line);
      if (escape)
      {
         // Escape a terminator even inside a string. Double any existing
         // escapes in the same wrapper so that removal is lossless.
         for (var i = line.length - 1; i >= first; i--)
            if (line[i] === "*" && /^\\*\//.test(line.slice(i + 1)))
               doc.insertInLine({ row: row, column: i + 1 }, "\\");
      }
      doc.insertInLine({ row: row, column: first }, escape ? "/*~" : "/*");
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

      // Explicit completion after subtraction has an empty prefix.
      // Otherwise Ace falls back to its hyphen-inclusive word rules.
      if (event.command.name === "startAutocomplete" && !(event.args && event.args.matches))
      {
         var pos = editor.getCursorPosition();
         if (session.getLine(pos.row).charAt(pos.column - 1) === "-")
         {
            var matches = mode.getCompletions(null, session, pos, "");
            if (matches.length)
               event.args = { matches: matches };
            else
               event.preventDefault();
         }
      }

      // Use one provider for SAS keywords and document identifiers so
      // both respect the same context and replacement boundaries.
      if (!editor.completers || editor.completers === local)
         return;
      var tools = require("ace/ext/language_tools");
      var keywords = Object.create(tools.keyWordCompleter);
      // Keep the operator separate even for a delayed live request
      // that runs after the explicit operand popup has opened.
      keywords.identifierRegexps = [/\w/, /-/];
      original = editor.completers;
      local = original.filter(c => c !== tools.textCompleter).map(function(completer) {
         return completer === tools.keyWordCompleter ? keywords : completer;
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

      // A bare & can mean AND and a bare % can be ordinary text.
      // Leave Enter alone until the user starts typing a name.
      var pos = event.editor.getCursorPosition();
      if (event.args !== " ")
      {
         if (/^[a-z_]$/i.test(event.args) &&
             /[&%]/.test(session.getLine(pos.row).charAt(pos.column - 2)))
            event.editor.execCommand("startAutocomplete");
         return;
      }

      var token = session.getTokenAt(pos.row, pos.column - 1);
      if (!isProc(token))
         return;
      matches = procedureCompletions(token.value);
      event.editor.execCommand("startAutocomplete", { matches: matches });
      pending = matches;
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

   // Shift+Enter asks before splitting the line. The text following the
   // cursor may close a string that is still open at the insertion point.
   var endState = session.getState(row);
   var top = info.top;
   if (!reindent && line !== session.getLine(row))
   {
      var previous = row ? session.getState(row - 1) : "start";
      endState = this.getTokenizer().getLineTokens(line, previous).state;
      if (info.changes)
      {
         top = row ? model.rows[row - 1].top : null;
         for (var change of info.changes)
            if (change.column <= line.length)
               top = change.top;
      }
   }
   if (insideLiteral(endState, false))
      return reindent ? this.$getIndent(session.getLine(row + 1)) : "";

   if (top)
      return this.$getIndent(session.getLine(top.pos.row)) + tab;
   if (info.closed != null)
      return this.$getIndent(session.getLine(info.closed));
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

   var column = pos.column - prefix.length;
   var before = line.charAt(column - 1);
   var uppercase = /^[A-Z]+$/.test(prefix);
   function items(words, meta, score)
   {
      return words.map(function(word) {
         return { value: uppercase ? word.toUpperCase() : word, meta: meta, score: score,
                  completer: sasCompleter };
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
   calls.forEach(function(item) {
      item.value += "()";
   });
   // Only suggest identifiers from preceding code. Raw document words
   // also include comments, inline records and parts of strings.
   var names = Object.create(null);
   for (var row = 0; row <= pos.row; row++)
   {
      var tokens = session.getTokens(row);
      for (var i = 0; i < tokens.length; i++)
      {
         var t = tokens[i];
         if (row === pos.row && t.column >= column)
            break;
         if (t.type === "identifier" && t.value !== prefix)
            names[t.value.toLowerCase()] = t.value;
      }
   }
   return items(rules.keywords, "keyword", 0).concat(calls, items(Object.values(names), "local", 1));
};

exports.Mode = Mode;

});
