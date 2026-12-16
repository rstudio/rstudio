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
var ScopeNode = require("mode/r_scope_tree").ScopeNode;

// RUN submits a group of statements without ending these procedures.
var runGroup = /^(catalog|datasets|glm|iml|plot|reg|sql)$/i;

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
      var row = delta.start.row;
      if (row >= this.rows.length)
         return;

      this.rows.length = row;
      // A step with no body can gain or lose its fold when the next
      // line starts a new step.
      if (row && this.session.foldWidgets)
         this.session.foldWidgets[row - 1] = null;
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
      if (previous && previous.pending && previous.pending.node)
      {
         previous.pending.name = "";
         previous.pending.node.label = previous.pending.word;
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

   // Names can follow a comment or a line break. Keep a two-level
   // data set name such as work.students together in the outline.
   this.$readName = function(header, tokens, i, pos)
   {
      var name = tokens[i].value;
      if (!/^[\w&]/.test(name))
         return;

      if (header.kind === "data" && tokens[i + 1] && tokens[i + 1].value === "." && tokens[i + 2])
         name += "." + tokens[i + 2].value;
      if (header.node)
      {
         header.name = name;
         header.node.label = header.word + " " + name;
      }

      if (header.kind === "%let" || header.kind === "%macro")
      {
         var owner = header.parent;
         while (owner && owner.kind !== "%macro")
            owner = owner.parent;
         this.definitions.push({
            name: name,
            pos: pos,
            owner: owner && owner.node,
            variable: header.kind === "%let"
         });
      }
   };

   // A new DATA or PROC ends the preceding step implicitly. A macro
   // definition or conditional may contain a step of its own.
   function closingBlock(top, kind, line, column)
   {
      var block = top;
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
          (!/^run\s+cancel\b/i.test(line.slice(column)) || /^sql$/i.test(block.name)))
         return null;
      return block;
   }

   this.$readRow = function(row)
   {
      var session = this.session;
      var tokens = session.getTokens(row);
      var previous = this.rows[row - 1] || {};
      var top = previous.top;
      var pending = previous.pending;
      var info = {};
      var first = true;

      function close(block, end)
      {
         if (first)
            info.align = block.pos.row;
         while (top !== block.parent)
         {
            top.end = end;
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
         if (pending)
         {
            this.$readName(pending, tokens, i, pos);
            pending = null;
         }

         if (token.statement)
         {
            var kind = token.value.toLowerCase();
            var step = kind === "data" || kind === "proc";
            var block = closingBlock(top, kind, session.getLine(row), pos.column);
            if (block)
               close(block, step ? pos : statementEnd(tokens, i, row));

            if (kind === "%let")
               pending = { kind: kind, parent: top };
            else if (step || kind === "%macro" || kind === "do" || kind === "%do" ||
                     (kind === "select" && top && top.kind !== "proc"))
            {
               top = { kind: kind, word: token.value, pos: pos, parent: top };
               if (step || kind === "%macro")
               {
                  var parent = top.parent;
                  while (parent && !parent.node)
                     parent = parent.parent;
                  top.node = new ScopeNode(token.value, pos, pos, ScopeNode.TYPE_SECTION);
                  top.node.parentScope = parent ? parent.node : this.root;
                  top.node.parentScope.$children.push(top.node);
                  pending = top;
               }
            }
         }
         first = false;
      }

      // The inline data terminator is itself a step boundary.
      if (previous.data && top && top.kind === "data" && session.getState(row) === "start")
      {
         close(top, { row: row, column: session.getLine(row).length });
         info.align = null;
      }
      var state = session.getState(row);
      info.data = state === "data" || state === "data4";
      info.top = top;
      // Several statements may share a line. Fold the outermost block
      // opened here that is still open at the end of this line.
      for (var open = top; open && open.pos.row === row; open = open.parent)
         info.open = open;
      info.pending = pending;
      this.rows.push(info);
   };

   function statementEnd(tokens, i, row)
   {
      while (i + 1 < tokens.length && tokens[i].value !== ";")
         i++;
      return { row: row, column: tokens[i].column + tokens[i].value.length };
   }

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
