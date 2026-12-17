/*
 * sas_code_model.js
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

// One incremental pass over the highlighter's statement tokens drives the
// outline, folding, indentation and document-local macro completions.
define("mode/sas_code_model", ["require", "exports", "module"], function(require, exports, module) {

var Range = require("ace/range").Range;
var TokenIterator = require("ace/token_iterator").TokenIterator;
var ScopeNode = require("mode/r_scope_tree").ScopeNode;

// RUN submits a group of statements without ending these procedures.
var runGroup = /^(anova|arima|catalog|datasets|gchart|glm|gplot|iml|plot|reg|sql)$/i;

var SasCodeModel = function(session)
{
   this.session = session;
   this.root = new ScopeNode(null, { row: 0, column: 0 }, null, ScopeNode.TYPE_ROOT);
   this.rows = [];
   this.definitions = [];
};

(function() {

   // Each row remembers the innermost open block. Follow its parent links
   // to resume parsing after an edit, keeping the unaffected prefix intact.
   this.invalidate = function(delta)
   {
      // A statement head can read its name or terminator across lines.
      // Restart at the preceding statement boundary if that text changed.
      var row = Math.min(delta.start.row, this.rows.length);
      while (row && !this.rows[row - 1].boundary)
         row--;
      // Ace clears widgets from the edit itself. Also clear earlier
      // statement heads that read this row and the preceding step, which
      // might gain or lose its body.
      if (this.session.foldWidgets)
         this.session.foldWidgets.fill(null, Math.max(0, row - 1), delta.start.row);
      if (row === this.rows.length)
         return;

      this.rows.length = row;
      var previous = this.rows[row - 1];
      var scope = this.root;
      for (var block = previous && previous.top; block; block = block.parent)
      {
         block.end = null;
         if (block.node)
         {
            block.node.end = null;
            if (scope === this.root)
               scope = block.node;
         }
      }
      while (scope)
      {
         var children = scope.$children;
         while (children.length && children[children.length - 1].preamble.row >= row)
            children.pop();
         scope = scope.parentScope;
      }
      var names = this.definitions;
      while (names.length && names[names.length - 1].pos.row >= row)
         names.pop();
   };

   this.$buildScopeTreeUpToRow = function(row)
   {
      var last = Math.min(row, this.session.getLength() - 1);
      while (this.rows.length <= last)
         this.$readRow(this.rows.length);
      return last;
   };

   function nextToken(it)
   {
      var token;
      do
         token = it.stepForward();
      while (token && (token.type === "comment" || token.synthetic || !/\S/.test(token.value)));
      return token && token.value;
   }

   // Only the first name in each parameter is a declaration. Commas
   // inside a default value's nested macro calls don't separate names.
   function macroParameters(it)
   {
      var params = [];
      var depth = 1;
      var first = true;
      var word;
      while (depth && (word = nextToken(it)))
      {
         if (word === "(")
            depth++;
         else if (word === ")")
            depth--;
         else if (depth === 1)
         {
            if (word === ";")
               break;
            if (first && /^[a-z_]\w*$/i.test(word))
               params.push({ name: word, pos: it.getCurrentTokenPosition(), variable: true });
            first = word === ",";
         }
      }
      return params;
   }

   // Resolve a statement before acting on it. The next token can turn
   // RUN into an assignment, name a step, or terminate a closing statement.
   function readHead(session, pos, word)
   {
      var kind = word.toLowerCase();
      if (!/^(data|proc|do|select|end|run|quit|endsas|%do|%end|%macro|%mend|%let)$/.test(kind))
         return null;

      var it = new TokenIterator(session, pos.row, pos.column + word.length);
      var arg = nextToken(it);
      if (arg && (/^[:=\[{]/.test(arg) || (arg === "(" && kind !== "select")))
         return null;
      // SELECT (expr) starts a group, but select(i) = ... sets an array element.
      if (arg === "(" && it.fwdToMatchingToken() && /^=/.test(nextToken(it)))
         return null;

      var head = { kind: kind, pos: pos };
      if (/^(end|run|quit|endsas|%end|%mend)$/.test(kind))
      {
         if (kind === "run" && /^cancel$/i.test(arg))
            head.cancel = true;
         if (head.cancel || (kind === "%mend" && arg !== ";"))
            arg = nextToken(it);
         if (arg !== ";")
            return null;
         head.end = { row: it.getCurrentTokenRow(), column: it.getCurrentTokenColumn() + 1 };
      }
      else if (arg && (/^[\w&]/.test(arg) || (kind === "data" && /^(['"]).*\1n$/i.test(arg))))
      {
         head.name = arg;
         if (kind === "data" && nextToken(it) === ".")
            head.name += "." + (nextToken(it) || "");
         if (kind === "%macro" && nextToken(it) === "(")
            head.params = macroParameters(it);
      }
      return head;
   }

   // A new DATA or PROC ends the preceding step implicitly. A macro
   // definition or conditional may contain a step of its own.
   function closingBlock(block, head)
   {
      var kind = head.kind;
      if (kind === "end")
         return block && (block.kind === "do" || block.kind === "select") ? block : null;

      if (kind === "%end" || kind === "%mend")
      {
         while (block && block.kind !== "%do" && block.kind !== "%macro")
            block = block.parent;
         return block && block.kind === (kind === "%end" ? "%do" : "%macro") ? block : null;
      }

      if (!/^(data|proc|run|quit|endsas)$/.test(kind))
         return null;
      while (block && (block.kind === "do" || block.kind === "select"))
         block = block.parent;
      if (!block || (block.kind !== "data" && block.kind !== "proc"))
         return null;

      if (kind === "run" && block.kind === "proc" && runGroup.test(block.name) &&
          (!head.cancel || /^sql$/i.test(block.name)))
         return null;
      return block;
   }

   this.$readRow = function(row)
   {
      var session = this.session;
      var tokens = session.getTokens(row);
      var previous = this.rows[row - 1] || {};
      var top = previous.top;
      var info = {};
      var first = true;

      function close(block, end)
      {
         info.closed = block.pos.row;
         if (first)
            info.align = block.pos.row;
         while (top !== block.parent)
         {
            top.end = end;
            // The closing keyword can share the opener's line even when
            // the semicolon is on a later line.
            if (top.pos.row === row && end.row > row)
               info.open = top;
            if (top.node)
               top.node.end = end;
            top = top.parent;
         }
      }

      for (var i = 0; i < tokens.length; i++)
      {
         var token = tokens[i];
         if (token.type === "comment" || token.synthetic || !/\S/.test(token.value))
            continue;

         var pos = { row: row, column: token.column };
         var before = top;
         // Inline data ends the step at the terminator itself. Anything
         // following it, even a multiline comment, is outside the step.
         if (token.dataEnd && top && top.kind === "data")
         {
            close(top, { row: row, column: token.column + token.value.length });
            info.align = null;
         }
         var head = token.statement && readHead(session, pos, token.value);
         if (head)
         {
            var kind = head.kind;
            var block = closingBlock(top, head);
            if (block)
               close(block, head.end || pos);

            if ((kind === "%let" || kind === "%macro") && head.name && /^\w+$/.test(head.name))
            {
               var owner = top;
               while (owner && owner.kind !== "%macro")
                  owner = owner.parent;
               this.definitions.push({ name: head.name, pos: pos, owner: owner && owner.node,
                                       variable: kind === "%let" });
            }

            // Look through control blocks for the enclosing step. A
            // SELECT inside a PROC SQL macro conditional is still SQL.
            var parent = top;
            while (parent && !parent.node)
               parent = parent.parent;
            if (kind === "data" || kind === "proc" || kind === "%macro")
            {
               var label = token.value + (head.name ? " " + head.name : "");
               head.node = new ScopeNode(label, pos, pos, ScopeNode.TYPE_SECTION);
               head.node.parentScope = parent ? parent.node : this.root;
               head.node.parentScope.$children.push(head.node);
               if (head.params)
               {
                  for (var param of head.params)
                  {
                     param.owner = head.node;
                     this.definitions.push(param);
                  }
               }
            }

            if (head.node || kind === "do" || kind === "%do" ||
                (kind === "select" && parent && parent.kind !== "proc"))
            {
               head.parent = top;
               top = head;
            }
         }
         // Shift+Enter can split a line between two statements. Retain
         // only the points at which the enclosing block changed.
         if (before !== top)
         {
            if (!info.changes)
               info.changes = [];
            info.changes.push({ column: token.column + token.value.length, top: top });
         }
         first = false;
      }

      var state = session.getState(row);
      info.top = top;
      // Several statements may share a line. Fold the outermost block
      // opened here that is still open at the end of this line.
      for (var open = top; open && open.pos.row === row; open = open.parent)
         info.open = open;
      info.boundary = state === "start" || state === "data" || state === "data4";
      this.rows.push(info);
   };

   this.getScopeTree = function()
   {
      this.$buildScopeTreeUpToRow(this.session.getLength() - 1);
      return this.root.$children;
   };

   this.getCurrentScope = function(pos, filter)
   {
      this.$buildScopeTreeUpToRow(pos.row);
      var path = this.root.findNode(pos) || [];
      for (var i = path.length - 1; i >= 0; i--)
         if (!filter || filter(path[i]))
            return path[i];
      return null;
   };

   this.macroNames = function(pos, variable)
   {
      this.$buildScopeTreeUpToRow(pos.row);
      var names = Object.create(null);
      this.definitions.forEach(function(def) {
         if (def.variable === variable && (def.pos.row < pos.row ||
             (def.pos.row === pos.row && def.pos.column < pos.column)) &&
             (!def.owner || def.owner.comparePosition(pos) === 0))
            names[def.name.toLowerCase()] = def.name;
      });
      return Object.keys(names).map(function(key) { return names[key]; });
   };

   this.getFoldWidget = function(session, style, row)
   {
      this.$buildScopeTreeUpToRow(row + 1);
      var block = this.rows[row] && this.rows[row].open;
      return block && foldRange(session, block) ? "start" : "";
   };

   this.getFoldWidgetRange = function(session, style, row)
   {
      this.$buildScopeTreeUpToRow(row);
      var block = this.rows[row] && this.rows[row].open;
      if (!block)
         return null;
      while (!block.end && this.rows.length < session.getLength())
         this.$readRow(this.rows.length);

      return foldRange(session, block);
   };

   function foldRange(session, block)
   {
      var row = block.pos.row;
      var last = block.end ? block.end.row : session.getLength() - 1;
      var column = block.end ? block.end.column : session.getLine(last).length;
      if (last > row && !/\S/.test(session.getLine(last).slice(0, column)))
         column = session.getLine(--last).length;
      if (last > row)
         return new Range(row, session.getLine(row).length, last, column);
      return null;
   }

}).call(SasCodeModel.prototype);

exports.SasCodeModel = SasCodeModel;

});
