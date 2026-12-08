/*
 * cmake_code.js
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

// The block structure of CMake code, read from its tokens and tokenizer
// states (so that words in arguments, strings and comments don't count):
// indentation and folding use it.
define("mode/cmake_code", ["require", "exports", "module"], function(require, exports, module) {

// the commands opening a block
var OPENERS = {
   "if": true, "foreach": true, "while": true, "function": true,
   "macro": true, "block": true
};

// the commands closing a block, with the command that opened it
var CLOSERS = {
   "endif": "if", "endforeach": "foreach", "endwhile": "while",
   "endfunction": "function", "endmacro": "macro", "endblock": "block"
};

// the commands continuing an open block, with the command that opened it
var MIDDLES = { "elseif": "if", "else": "if" };

// the tokenizer states within a command's arguments (and not, say, within a
// string in them)
var ARGUMENT_STATES = { "arguments": true, "condition": true, "definition_name": true };

exports.isOpener = function(command) { return OPENERS.hasOwnProperty(command); };
exports.isCloser = function(command) { return CLOSERS.hasOwnProperty(command); };
exports.isMiddle = function(command) { return MIDDLES.hasOwnProperty(command); };

// a line that is a closing or continuing command, as far as it is typed
exports.reClosing = /^\s*(?:else|elseif|endif|endforeach|endwhile|endfunction|endmacro|endblock)\s*$/i;

// Is this tokenizer state, as a line ends in, outside of any command? (So
// that the next line begins a command, if anything.)
exports.isTopLevel = function(state)
{
   return state === "start";
};

// Is this tokenizer state directly within a command's arguments?
exports.inArguments = function(state)
{
   var name = typeof state === "string" ? state : state[0];
   return ARGUMENT_STATES.hasOwnProperty(name);
};

// The command a line invokes, in lower case, or null. The line must begin
// outside of any command.
exports.commandName = function(line)
{
   var match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
   return match ? match[1].toLowerCase() : null;
};

// The block command (an opening, closing or continuing one, in lower case)
// that 'row' invokes, or null. Only the name of such a command is a
// keyword.
exports.blockCommand = function(session, row)
{
   var tokens = session.getTokens(row);
   for (var i = 0; i < tokens.length; i++)
   {
      var token = tokens[i];
      if (/^\s*$/.test(token.value))
         continue;

      if (token.type !== "keyword")
         return null;

      var command = token.value.toLowerCase();
      return OPENERS[command] || CLOSERS[command] || MIDDLES[command] ? command : null;
   }
   return null;
};

// The row of the command opening the block that the closing or continuing
// 'command' on 'row' belongs to, or -1. Only blocks of its own kind are
// counted, so that an unfinished block of another kind is passed over.
exports.findOpener = function(session, row, command)
{
   var opener = CLOSERS[command] || MIDDLES[command];
   var depth = 0;
   for (var r = row - 1; r >= 0; r--)
   {
      var other = exports.blockCommand(session, r);
      if (other === opener)
      {
         if (depth === 0)
            return r;
         depth--;
      }
      else if (CLOSERS[other] === opener)
      {
         depth++;
      }
   }
   return -1;
};

// The row of the command closing the block that the command on 'row'
// opens, or -1.
exports.findCloser = function(session, row)
{
   var opener = exports.blockCommand(session, row);
   if (!OPENERS[opener])
      return -1;

   var depth = 0;
   var n = session.getLength();
   for (var r = row + 1; r < n; r++)
   {
      var other = exports.blockCommand(session, r);
      if (other === opener)
      {
         depth++;
      }
      else if (CLOSERS[other] === opener)
      {
         if (depth === 0)
            return r;
         depth--;
      }
   }
   return -1;
};

// The first row from 'row' on that ends outside of any command: where the
// command that 'row' begins has all of its arguments.
exports.lastRowOfCommand = function(session, row)
{
   var n = session.getLength();
   for (var r = row; r < n; r++)
   {
      if (exports.isTopLevel(session.getState(r)))
         return r;
   }
   return n - 1;
};

// The row on which the command that 'row' is part of begins.
exports.firstRowOfCommand = function(session, row)
{
   var r = row;
   while (r > 0 && !exports.isTopLevel(session.getState(r - 1)))
      r--;
   return r;
};

// The column of the first parenthesis that 'row' opens and doesn't close,
// or -1.
exports.unclosedParen = function(session, row)
{
   var open = [];
   var column = 0;
   var tokens = session.getTokens(row);
   for (var i = 0; i < tokens.length; i++)
   {
      var token = tokens[i];
      if (/\bparen\b/.test(token.type || ""))
      {
         if (token.value === "(")
            open.push(column);
         else if (token.value === ")")
            open.pop();
      }
      column += token.value.length;
   }
   return open.length ? open[0] : -1;
};

});
