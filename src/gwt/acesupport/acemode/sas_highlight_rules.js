/*
 * sas_highlight_rules.js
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

define("mode/sas_highlight_rules", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var TextHighlightRules = require("ace/mode/text_highlight_rules").TextHighlightRules;
var RainbowParenHighlightRules = require("mode/rainbow_paren_highlight_rules").RainbowParenHighlightRules;

// Keep the words used for completion separate from the patterns that match
// numbered statements such as TITLE2 and FOOTNOTE10.
var statements = [
   "array", "attrib", "by", "call", "class", "data", "delete",
   "do", "drop", "end", "endsas", "error", "file", "filename",
   "footnote", "format", "freq", "goto", "id", "infile",
   "informat", "input", "keep", "label", "length", "libname", "link",
   "merge", "missing", "model", "modify", "ods", "options",
   "output", "proc", "put", "quit", "rename", "replace", "retain",
   "return", "run", "select", "set", "stop", "table", "tables", "title",
   "update", "value", "var", "weight", "where", "window"
];

var macroStatements = [
   "do", "else", "end", "global", "goto", "if", "include", "let", "local",
   "macro", "mend", "put", "return", "then", "to", "by", "until", "while"
];

var dataStatements = ["datalines", "cards", "lines", "parmcards"];
var binary = "and|or|in|eq|ne|lt|le|gt|ge";
var datasetOptions = "in|keep|drop|rename|where|firstobs|obs";

exports.keywords = statements.concat(
   ["if", "then", "else", "when", "otherwise", "to", "until", "while", "of",
    "out", "firstobs", "obs", "not"],
   binary.split("|"),
   dataStatements,
   dataStatements.map(function(word) { return word + "4"; })
);
exports.macroKeywords = macroStatements.concat(
   ["str", "nrstr", "quote", "nrquote", "bquote", "nrbquote"]
);

var SasHighlightRules = function() {

   // Most SAS keywords can also be variable names. Match statement names
   // only at a statement boundary, and leave assignments like 'data = 1' alone.
   var statement = "(?:" + statements.join("|") + "|(?:title|footnote)(?:10|[1-9]))\\b";
   var dataStatement = "(?:" + dataStatements.join("|") + ")";

   function paren(regex, transition)
   {
      var rule = RainbowParenHighlightRules.getParenRule();
      rule.regex = regex;
      return Object.assign(rule, transition);
   }

   // For WHEN and macro invocations, resume where we saw the keyword or
   // function once the matching ')' is reached (or if there are no arguments).
   function group(token, regex, contents, inString)
   {
      return {
         token : token,
         regex : regex + "\\b",
         push  : [
            // After a parameterless macro, leave comment markers to the
            // enclosing state. In "%dir/*.csv" the slash is string text.
            inString ? [] : { include : "comments" },
            paren("\\(", { next : contents }),
            { token : "empty", regex : "(?=\\S)", next : "pop" }
         ]
      };
   }

   // Ace applies caseInsensitive to the whole state.
   var name = "[a-z_][a-z0-9_]*";
   // SAS also spells NOT as U+00AC, OR as ! or U+00A6, and concatenation
   // as !! or two U+00A6.
   var negation = { token : "keyword.operator", regex : "not\\b|[~^\\u00ac](?!=)" };
   var operator = "(?:" + binary + ")\\b|" +
                  "\\*\\*|\\|\\||!!|\\u00a6\\u00a6|[<>~=^\\u00ac]=?|[-+*/|!\\u00a6:$]|&(?![&a-z_])";
   var macroStatement = "%(?:" + macroStatements.join("|") + ")\\b";

   // Keep statement heads distinct from options such as DATA= and END=,
   // and from macro references inside strings. The code model uses this
   // distinction without changing how the editor colors these tokens.
   function statementHead(value)
   {
      var parts = value.split(/(\s+)/);
      var tokens = [{ type: "keyword", value: parts[0], statement: true }];
      if (parts.length > 1)
      {
         tokens.push({ type: "text", value: parts[1] });
         var type = parts[0].charAt(0) === "%" ? "entity.name.function" : "support.function";
         tokens.push({ type: type, value: parts[2] });
      }
      return tokens;
   }

   function macroCalls(inString)
   {
      return [
         group("support.function", "%(?:str|(?:nr)?quote)", "str", inString),
         group("support.function", "%(?:nr)?bquote", "bquote", inString),
         group("support.function", "%nrstr", "nrstr", inString),
         group("support.function", "%" + name, "macroArguments", inString)
      ];
   }

   var references = [
      {
         token : "variable",
         regex : "&+" + name + "\\.?",
         merge : false,
         caseInsensitive : true
      }, {
         token : "keyword",
         regex : macroStatement
      }
   ];
   var calls = macroCalls(false);
   var macros = references.concat(calls);
   var stringMacros = references.concat(macroCalls(true));

   // Both strings and statement comments can contain quoted semicolons.
   // A doubled delimiter quotes itself.
   function quoted(quote, token, references, allowUnmatched)
   {
      // In %BQUOTE an unmatched quote is text. Only pair it with a
      // plausible literal terminator, not the start of a later literal.
      var close = quote + "(?:(?:dt|[bdntx])\\b)?";
      var opener = quote;
      if (allowUnmatched)
         opener += "(?=[^" + quote + "]*" + close + "(?![\\w(]))";

      return {
         token : token,
         regex : opener,
         push  : (references || []).concat([{
            token : token,
            regex : quote + quote
         }, {
            // Keep literal suffixes ('01jan2026'd, 'First Name'n, etc.)
            // with their strings.
            token : token,
            regex : close,
            caseInsensitive : true,
            next  : "pop"
         }, {
            defaultToken : token
         }])
      };
   }

   // Macro quoting masks semicolons. A percent sign escapes unmatched
   // quotes and parentheses. %NRSTR also masks references in its argument.
   function macroQuote(state)
   {
      var masked = state === "nrstr";
      var allowUnmatched = state === "bquote";
      return [
         { token : "string", regex : "%[%()'\"]" },
         // A following statement can have its own quoted operands.
         // Don't borrow its opening quote to close a possessive, an
         // abbreviated year or a measurement in the macro argument.
         allowUnmatched ? {
            token : "string",
            regex : "['\"](?=[^'\"()]*\\)\\s*;\\s*" + name + "\\s+['\"])"
         } : [],
         quoted("'", "string", [], allowUnmatched),
         quoted('"', "string", masked ? [] : stringMacros, allowUnmatched),
         paren("\\(", { push : state }),
         paren("\\)", { next : "pop" }),
         masked ? [] : macros,
         { defaultToken : "string" }
      ];
   }

   // A colon can turn even a statement keyword into a label. Wait for
   // the next significant token before consuming the statement body.
   var label = { token : "entity.name.label", regex : ":", next : "start" };
   function afterName(dataState)
   {
      return [
         { include : "comments" },
         label,
         dataState ? { token : "punctuation.operator", regex : ";", next : dataState } : [],
         { token : "empty", regex : "(?=\\S)", next : "statement" }
      ];
   }

   // Inline data is opaque, even if it contains unmatched quotes or
   // comment delimiters. DATALINES4 allows semicolons in the data.
   function dataLines(terminator)
   {
      return [{
         onMatch : function(value) {
            return [{ type: "punctuation.operator", value: value, dataEnd: true }];
         },
         regex : terminator,
         next  : "start"
      }, {
         defaultToken : "string"
      }];
   }

   // Recover at the statement boundary even when a condition is missing
   // a closing parenthesis while the user is typing.
   function endStatement(state, stack)
   {
      stack.length = 0;
      return "start";
   }

   // After IF, an opening bracket or a binary operator, words such as
   // THEN and NE can be variable names. Unary NOT still expects an operand.
   function operand(next)
   {
      return [
         { include : "comments" },
         next === "condition" ? label : [],
         negation,
         {
            token : "identifier",
            // Leave IN= and two-level names like NE.X to the token rules.
            regex : "(?!in\\s*=)(?:then|" + binary + ")\\b(?!\\.)",
            caseInsensitive : true,
            next  : next
         },
         { token : "empty", regex : "(?=\\S)", next : next }
      ];
   }

   this.$rules = {
      // A statement can span lines, and several can share a line. Only
      // at the beginning of a statement does '*' introduce a comment.
      "start" : [label, {
         include : "comments"
      }, {
         token : "comment",
         regex : "\\*",
         next  : "commentStatement"
      }, {
         token : "entity.name.label",
         regex : "(?!" + macroStatement + ")%?" + name + "\\s*:"
      }, {
         token : "identifier",
         regex : name + "(?=\\s*=)",
         caseInsensitive : true,
         next  : "statement"
      }, {
         token : "keyword",
         regex : dataStatement + "4\\b",
         next  : "dataHeader4"
      }, {
         token : "keyword",
         regex : dataStatement + "\\b",
         next  : "dataHeader"
      }, {
         onMatch : statementHead,
         regex   : "(?:proc|%macro)\\s+" + name,
         next    : "statement"
      }, {
         token : "keyword",
         regex : "if\\b",
         next  : operand("condition")
      }, {
         token : "keyword",
         regex : "(?:%?else|otherwise)\\b"
      }, {
         onMatch : statementHead,
         regex   : macroStatement,
         next    : "statement"
      }, {
         onMatch : statementHead,
         regex   : statement,
         next    : "afterName"
      },
      group("keyword", "when", "groupOperand"),
      // A standalone macro call needs no semicolon before the next statement.
      calls,
      {
         // A label's colon can follow a comment or start the next line.
         token : "identifier",
         regex : name + "(?=\\s*(?:$|/\\*|%\\*))",
         next  : "afterName"
      }, {
         token : "empty",
         regex : "(?=\\S)",
         next  : "statement"
      }],

      // THEN can end an IF condition only outside brackets. A nested
      // expression uses the ordinary statement rules until its closing bracket.
      "condition" : [
         { token : "keyword", regex : "then\\b", next : "start" },
         { include : "statement" }
      ],

      "groupOperand" : operand("statement"),
      "afterOperator" : operand("pop"),

      // Macro arguments can contain semicolons and literal brackets, as
      // in %scan(&text,1,[). Only parentheses nest here.
      "macroArguments" : [
         paren("\\(", { push : "macroArguments" }),
         paren("\\)", { next : "pop" }),
         { token : "punctuation.operator", regex : "[;\\[\\]{}]" },
         { include : "tokens" }
      ],

      "statement" : [
         paren("[[({]", { push : "groupOperand" }),
         paren("[\\])}]", { next : "pop" }),
         { token : "punctuation.operator", regex : ",", push : "afterOperator" },
         { token : "punctuation.operator", regex : ";", merge : false, next : endStatement },
         { token : "keyword", regex : "%then\\b", next : endStatement },
         { include : "tokens" }
      ],

      "tokens" : [{
         include : "comments"
      },
      quoted("'", "string"),
      quoted('"', "string", stringMacros),
      {
         // In work.x or &lib..x, .x isn't a missing value. The first
         // dot after a macro variable belongs to the reference itself.
         token : ["identifier", "variable", "punctuation.operator", "identifier"],
         regex : "(?:(" + name + ")|(&+" + name + "\\.))(\\.)(" + name + ")"
      },
      macros,
      {
         token : "punctuation.operator",
         regex : "\\.(?=[&'\"])"
      }, {
         // A character format can be only a width, as in $10.
         token : "support.type",
         regex : "(?:\\$\\d+|\\$?" + name + ")\\.\\d*(?![\\w&'\"])"
      }, {
         token : "keyword",
         regex : "(?:data|out|end|" + datasetOptions + ")(?=\\s*=)"
      }, {
         token : "keyword",
         regex : "(?:to|by|until|while|of)\\b"
      },
      negation,
      {
         token : "keyword.operator",
         regex : operator,
         push  : "afterOperator"
      }, {
         token : "constant.language",
         regex : "_(?:n|error|null|all|numeric|character|temporary)_\\b"
      }, {
         // Unlike a function call, a data set's options begin with a name and '='.
         token : "identifier",
         regex : name + "(?=\\s*\\(\\s*(?:" + datasetOptions + ")\\s*=)"
      }, {
         token : "support.function",
         regex : name + "(?=\\s*\\()"
      }, {
         token : "identifier",
         regex : name
      }, {
         token : "constant.numeric",
         regex : "\\d[0-9a-f]*x\\b|(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?"
      }, {
         token : "constant.language",
         regex : "\\.[a-z_]?(?!\\w)"
      }, {
         token : "text",
         regex : "\\s+"
      }],

      "comments" : [{
         token : "comment",
         regex : "/\\*",
         push  : "blockComment"
      }, {
         token : "comment",
         regex : "%\\*",
         push  : "commentStatement"
      }],

      "blockComment" : [{
         token : "comment",
         regex : "\\*/",
         next  : "pop"
      }, {
         defaultToken : "comment"
      }],

      "commentStatement" : [
         quoted("'", "comment"),
         quoted('"', "comment"),
         { token : "comment", regex : ";", next : "pop" },
         { defaultToken : "comment" }
      ],

      "str" : macroQuote("str"),
      "bquote" : macroQuote("bquote"),
      "nrstr" : macroQuote("nrstr"),
      "afterName" : afterName(),
      "dataHeader" : afterName("data"),
      "dataHeader4" : afterName("data4"),
      "data" : dataLines(";"),
      "data4" : dataLines("^;;;;")
   };

   this.normalizeRules();
};

oop.inherits(SasHighlightRules, TextHighlightRules);

exports.SasHighlightRules = SasHighlightRules;

});
