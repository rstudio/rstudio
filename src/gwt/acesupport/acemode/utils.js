/*
 * utils.js
 *
 * Copyright (C) 2022 by Posit Software, PBC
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

define("mode/utils", ["require", "exports", "module"], function(require, exports, module) {

var Range = require("ace/range").Range;
var TokenIterator = require("ace/token_iterator").TokenIterator;
var unicode = require("ace/unicode");
var YamlHighlightRules = require("mode/yaml_highlight_rules").YamlHighlightRules;

(function() {

   var that = this;
   var reWordCharacter = new RegExp("^[" + unicode.wordChars + "._]+", "");

   // Warn (once per key) when a highlight rule expected tokenizer context
   // that isn't there. The affected rules degrade gracefully rather than
   // crash, but a missing context usually means some caller isn't threading
   // a context object through getLineTokens() -- surface that instead of
   // mis-tokenizing silently.
   var $missingContextWarnings = {};
   this.warnMissingContext = function(key)
   {
      if ($missingContextWarnings[key])
         return;

      $missingContextWarnings[key] = true;
      if (typeof console !== "undefined" && console.warn)
         console.warn("tokenizer context is missing '" + key + "' state; using fallback (highlighting may be degraded)");
   };

   // Simulate 'new Foo([args])'; ie, construction of an
   // object from an array of arguments
   this.construct = function(constructor, args)
   {
      function F() {
         return constructor.apply(this, args);
      }

      F.prototype = constructor.prototype;
      return new F();
   };

   this.contains = function(array, object)
   {
      for (var i = 0; i < array.length; i++)
         if (array[i] === object)
            return true;

      return false;
   };

   this.isArray = function(object)
   {
      return Object.prototype.toString.call(object) === '[object Array]';
   };

   this.asArray = function(object)
   {
      return that.isArray(object) ? object : [object];
   };

   this.getPrimaryState = function(session, row)
   {
      return that.primaryState(session.getState(row));
   };

   this.primaryState = function(states)
   {
      if (that.isArray(states))
      {
         for (var i = 0; i < states.length; i++)
         {
            var state = states[i];
            if (state === "#tmp")
               continue;
            return state || "start";
         }
      }

      return states || "start";
   };

   this.activeMode = function(state, major)
   {
      var primary = that.primaryState(state);
      var modeIdx = primary.lastIndexOf("-");
      if (modeIdx === -1)
         return major;
      return primary.substring(0, modeIdx).toLowerCase();
   };

   this.endsWith = function(string, suffix)
   {
      return string.indexOf(suffix, string.length - suffix.length) !== -1;
   };

   this.escapeRegExp = function(string)
   {
      return string.replace(/[\-\[\]\/\{\}\(\)\*\+\?\.\\\^\$\|]/g, "\\$&");
   };

   this.embedRules = function(HighlightRules, EmbedRules,
                              prefix, reStart, reEnd,
                              startStates, endState)
   {
      if (typeof startStates === "undefined")
         startStates = ["start"];

      if (typeof endState === "undefined")
         endState = "start";

      startStates = that.asArray(startStates);
      var rules = HighlightRules.$rules;

      HighlightRules.embedRules(EmbedRules, prefix + "-", [{
         regex: reEnd,
         onMatch: function(value, state, stack, line, context) {

            // If we have no chunk information -- most likely because this
            // line was tokenized without a context -- assume this fence
            // closes the chunk, rather than crashing below.
            var chunk = context.chunk;
            if (chunk == null) {
               that.warnMissingContext("chunk");
               stack.splice(0);
               this.next = endState;
               return "support.function.codeend";
            }

            // Check whether the width of this chunk tail matches
            // the width of the chunk header that started this chunk.
            var match = /^\s*((?:`|-|\.)+)/.exec(value);
            var width = match[1].length;
            if (chunk.width !== width) {
               this.next = state;
               return "text";
            }

            // Discard any entries the embedded mode left on the tokenizer
            // stack (e.g. an unterminated R raw string or sh heredoc); the
            // host mode doesn't use the stack, and a non-empty stack would
            // become the saved state (an array, rather than a string) for
            // every following row.
            stack.splice(0);

            // Update the next state and return the matched token.
            this.next = chunk.state || endState;
            delete context.chunk;
            return "support.function.codeend";
         }
      }]);

      for (var i = 0; i < startStates.length; i++) {
         rules[startStates[i]].unshift({
            regex: reStart,
            onMatch: function(value, state, stack, line, context) {

               // Check whether we're already within a chunk. If so,
               // skip this chunk header -- assume that it's embedded
               // within another active chunk.
               var chunk = context.chunk;
               if (chunk != null && chunk.state != null) {
                  this.next = state;
                  return "text";
               }

               // A chunk header was found; record the state we entered
               // from, and also the width of the chunk header. Store a fresh
               // object: the per-row context snapshots (TokenUtils'
               // $tokenizeUpToRow, BackgroundTokenizer's $tokenizeRow) are
               // shallow copies, so shared objects must not be mutated.
               // (An inherited chunk can't actually reach this point -- see
               // the guard above -- but keep this consistent with the quarto
               // and yaml rules, where in-place mutation was a real bug.)
               var match = /^\s*((?:`|-|\.)+)/.exec(value);
               context.chunk = { width: match[1].length, state: state };

               // Update the next state and return the matched token.
               this.next = prefix + "-start";
               return "support.function.codebegin";
            }
         });
      }
   };

   this.isSingleLineString = function(string)
   {
      if (string.length < 2)
         return false;

      var firstChar = string[0];
      if (firstChar !== "'" && firstChar !== "\"")
         return false;

      var lastChar = string[string.length - 1];
      if (lastChar !== firstChar)
         return false;

      var isEscaped = string[string.length - 2] === "\\" &&
                      string[string.length - 3] !== "\\";

      if (isEscaped)
         return false;

      return true;
   };

   this.createTokenIterator = function(editor)
   {
      var position = editor.getSelectionRange().start;
      var session = editor.getSession();
      return new TokenIterator(session, position.row, position.column);
   };

   this.isWordCharacter = function(string)
   {
      return reWordCharacter.test(string);
   };

   // The default set of complements is R-centric.
   var $complements = {

      "'" : "'",
      '"' : '"',
      "`" : "`",

      "{" : "}",
      "(" : ")",
      "[" : "]",
      "<" : ">",

      "}" : "{",
      ")" : "(",
      "]" : "[",
      ">" : "<"
   };

   this.isBracket = function(string, allowArrow)
   {
      if (!!allowArrow && (string === "<" || string === ">"))
         return true;

      return string === "{" || string === "}" ||
             string === "(" || string === ")" ||
             string === "[" || string === "]";

   };

   // Whether a token is part of a comment. What such a token's value is says
   // nothing about code: a comment is split into tokens wherever its styling
   // changes, so one of them can be just ')' or '{'. Check this before taking
   // a token found in the session's own (unfiltered) tokens for a bracket.
   this.isCommentToken = function(token)
   {
      return /\bcomment\b/.test(token.type);
   };

   this.isOpeningBracket = function(string, allowArrow)
   {
      return string === "{" ||
             string === "(" ||
             string === "[" ||
             (!!allowArrow && string === "<");
   };

   this.isClosingBracket = function(string, allowArrow)
   {
      return string === "}" ||
             string === ")" ||
             string === "]" ||
             (!!allowArrow && string === ">");
   };

   this.getComplement = function(string, complements)
   {
      if (typeof complements === "undefined")
         complements = $complements;

      var complement = complements[string];
      if (typeof complement === "undefined")
         return string;

      return complement;
   };

   this.stripEnclosingQuotes = function(string)
   {
      var n = string.length;
      if (n < 2)
         return string;

      var firstChar = string[0];
      var isQuote =
             firstChar === "'" ||
             firstChar === "\"" ||
             firstChar === "`";

      if (!isQuote)
         return string;

      var lastChar = string[n - 1];
      if (lastChar !== firstChar)
         return string;

      return string.substr(1, n - 2);
   };

   this.startsWith = function(string, prefix)
   {
      if (typeof string !== "string") return false;
      if (typeof prefix !== "string") return false;
      if (string.length < prefix.length) return false;

      for (var i = 0; i < prefix.length; i++)
         if (string[i] !== prefix[i])
            return false;

      return true;
   };

   this.getTokenTypeRegex = function(type)
   {
      return new RegExp("(?:^|[.])" + type + "(?:$|[.])", "");
   }

   this.embedQuartoHighlightRules = function(self)
   {
      // Embed YAML highlighting rules
      var prefix = "quarto-yaml-";
      self.embedRules(YamlHighlightRules, prefix);

      // When the quarto context is missing, exit to the enclosing mode's
      // start state, derived from the current state name. A dynamically
      // assigned 'this.next' is not rewritten when these rules are embedded
      // under another prefix (Ace's addRules() only prefixes static 'next'
      // values), so a hardcoded "start" would escape to the outermost mode:
      // e.g. 'r-quarto-yaml-start' must exit to 'r-start', not 'start'.
      var reQuartoFallback = new RegExp(that.escapeRegExp(prefix) + ".*$");

      // allow Quarto YAML comments within each kind of chunk
      for (var state in self.$rules) {

         // add rules for highlighting YAML comments
         if (state === "start" || state.indexOf("-start") !== -1) {
            self.$rules[state].unshift({
               token: "comment.doc.tag",
               regex: "^\\s*#[|]",
               next: prefix + "start",
               onMatch: function(value, state, stack, line, context) {
                  // Store a fresh object: the per-row context snapshots
                  // (TokenUtils' $tokenizeUpToRow, BackgroundTokenizer's
                  // $tokenizeRow) are shallow copies, and this object is not
                  // deleted on exit, so mutating an inherited one would
                  // retroactively corrupt the snapshots saved for a previous
                  // #| block's rows.
                  context.quarto = { state: state };
                  return this.token;
               }
            });
         }

         // allow Quarto YAML highlight rules to consume leading comments
         if (state.indexOf(prefix) === 0) {

            // make sure YAML rules can consume a leading #|
            self.$rules[state].unshift({
               token: ["whitespace", "comment.doc.tag"],
               regex: "^(\\s*)(#[|])",
               next: state
            });

            // make sure YAML rules exit when there's no leading #|
            self.$rules[state].unshift({
               token: "whitespace",
               regex: "^\\s*(?!#)",
               onMatch: function(value, state, stack, line, context) {
                  var quarto = context.quarto;
                  if (quarto == null)
                     that.warnMissingContext("quarto");
                  this.next = (quarto && quarto.state) || state.replace(reQuartoFallback, "start");
                  return this.token;
               }
            });

         }

         // make sure YAML rules exit when there's no leading #|
         self.$rules[prefix + "start"].unshift({
            token: "text",
            regex: "^\\s*(?!#)",
            onMatch: function(value, state, stack, line, context) {
               var quarto = context.quarto;
               if (quarto == null)
                  that.warnMissingContext("quarto");
               this.next = (quarto && quarto.state) || state.replace(reQuartoFallback, "start");
               return this.token;
            }
         });

         // allow for multi-line strings in YAML comments
         self.$rules[prefix + "multiline-string"].unshift({
            regex: /^(#[|])(\s*)/,
            onMatch: function(value, state, stack, line, context) {

               // apply token splitter regex
               var tokens = this.splitRegex.exec(value);

               // if we matched the whole line, continue in the multi-string state
               if (line === tokens[1] + tokens[2]) {
                  this.next = state;
               } else {
                  // if the indent has decreased relative to what
                  // was used to start the multiline string, then
                  // exit multiline string state
                  var indent = tokens[2].length;
                  var yaml = context.yaml;
                  if (yaml == null)
                     that.warnMissingContext("yaml");
                  if (yaml == null || yaml.indent >= indent) {
                     // the fallback derives the multiline opener's state from
                     // this one, preserving any embed prefix (see above)
                     this.next = (yaml && yaml.state) || state.replace(/multiline-string$/, "start");
                  } else {
                     this.next = state + "-rest";
                  }
               }

               // retrieve tokens for the matched value
               return [
                  { type: "comment.doc.tag", value: tokens[1] },
                  { type: "indent", value: tokens[2] }
               ];
            }
         });

      }
   }


}).call(exports);

});
