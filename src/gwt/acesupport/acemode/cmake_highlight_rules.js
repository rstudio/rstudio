/*
 * cmake_highlight_rules.js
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

// Highlighting for CMake: listfiles (CMakeLists.txt) and scripts (*.cmake).
define("mode/cmake_highlight_rules", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var TextHighlightRules = require("ace/mode/text_highlight_rules").TextHighlightRules;
var RainbowParenHighlightRules = require("mode/rainbow_paren_highlight_rules").RainbowParenHighlightRules;

// the commands that control the flow of a listfile
var FLOW_COMMANDS = [
   "if", "elseif", "else", "endif", "foreach", "endforeach", "while",
   "endwhile", "function", "endfunction", "macro", "endmacro", "block",
   "endblock", "break", "continue", "return"
];

// the other commands CMake provides (as of CMake 4.5), less the deprecated
// ones
var COMMANDS = [
   "add_compile_definitions", "add_compile_options", "add_custom_command",
   "add_custom_rule", "add_custom_target", "add_definitions",
   "add_dependencies", "add_executable", "add_library", "add_link_options",
   "add_subdirectory", "add_test", "aux_source_directory", "build_command",
   "cmake_diagnostic", "cmake_file_api", "cmake_host_system_information",
   "cmake_instrumentation", "cmake_language", "cmake_minimum_required",
   "cmake_parse_arguments", "cmake_path", "cmake_pkg_config", "cmake_policy",
   "configure_file", "create_test_sourcelist", "ctest_build",
   "ctest_configure", "ctest_coverage", "ctest_empty_binary_directory",
   "ctest_memcheck", "ctest_read_custom_files", "ctest_run_script",
   "ctest_sleep", "ctest_start", "ctest_submit", "ctest_test", "ctest_update",
   "ctest_upload", "define_property", "discover_tests", "enable_language",
   "enable_testing", "execute_process", "export", "file", "find_file",
   "find_library", "find_package", "find_path", "find_program",
   "fltk_wrap_ui", "get_cmake_property", "get_directory_property",
   "get_filename_component", "get_property", "get_source_file_property",
   "get_target_property", "get_test_property", "include",
   "include_directories", "include_external_msproject", "include_guard",
   "include_regular_expression", "install", "link_directories",
   "link_libraries", "list", "load_cache", "mark_as_advanced", "math",
   "message", "option", "project", "remove_definitions",
   "separate_arguments", "set", "set_directory_properties", "set_property",
   "set_source_files_properties", "set_target_properties",
   "set_tests_properties", "site_name", "source_group", "string",
   "target_compile_definitions", "target_compile_features",
   "target_compile_options", "target_include_directories",
   "target_link_directories", "target_link_libraries", "target_link_options",
   "target_precompile_headers", "target_sources", "try_compile", "try_run",
   "unset", "variable_watch"
];

// the commands taking a condition; 'else' and the closing ones may repeat it
var CONDITION_COMMANDS = ["if", "elseif", "else", "endif", "while", "endwhile"];

// what a condition is written with
var OPERATORS = [
   "NOT", "AND", "OR",
   "COMMAND", "POLICY", "TARGET", "TEST", "DEFINED", "EXISTS",
   "IS_READABLE", "IS_WRITABLE", "IS_EXECUTABLE", "IS_NEWER_THAN",
   "IS_DIRECTORY", "IS_SYMLINK", "IS_ABSOLUTE", "IN_LIST", "MATCHES",
   "LESS", "GREATER", "EQUAL", "LESS_EQUAL", "GREATER_EQUAL",
   "STRLESS", "STRGREATER", "STREQUAL", "STRLESS_EQUAL", "STRGREATER_EQUAL",
   "VERSION_LESS", "VERSION_GREATER", "VERSION_EQUAL", "VERSION_LESS_EQUAL",
   "VERSION_GREATER_EQUAL", "PATH_EQUAL"
];

// the values CMake reads as true or false (in upper case, as they are
// conventionally written; 'Y' and 'N' are left out as likelier to be names)
var CONSTANTS = ["ON", "OFF", "TRUE", "FALSE", "YES", "NO", "IGNORE", "NOTFOUND"];

function toSet(words, type)
{
   var set = Object.create(null);
   words.forEach(function(word) { set[word] = type; });
   return set;
}

// A pattern matching any of the words in any case, as command names are
// case-insensitive (a rule can't be: the flag would apply to every rule of
// its state).
function anyCase(words)
{
   return "(?:" + words.map(function(word) {
      return word.replace(/[a-z]/g, function(ch) { return "[" + ch + ch.toUpperCase() + "]"; });
   }).join("|") + ")";
}

var CMakeHighlightRules = function() {

   var commandTypes = toSet(FLOW_COMMANDS, "keyword");
   COMMANDS.forEach(function(command) { commandTypes[command] = "support.function"; });

   var constantTypes = toSet(CONSTANTS, "constant.language");
   var conditionTypes = toSet(CONSTANTS, "constant.language");
   OPERATORS.forEach(function(operator) { conditionTypes[operator] = "keyword.operator"; });

   // offered as completions
   this.$keywordList = FLOW_COMMANDS.concat(COMMANDS, OPERATORS, CONSTANTS);

   function commandType(value)
   {
      return commandTypes[value.toLowerCase()] || "identifier";
   }

   // the type of an argument that is a single word
   function wordType(types)
   {
      return function(value)
      {
         return types[value] || (/-NOTFOUND$/.test(value) ? "constant.language" : "identifier");
      };
   }

   var identifier = "[A-Za-z_][A-Za-z0-9_]*";

   // a command name is one only where its arguments follow
   var beforeArguments = "(?=[ \\t]*\\()";

   // an argument ends at whitespace, a parenthesis, a separator, a quote or
   // a comment
   var endOfArgument = "(?=[\\s();\"#]|$)";

   // the characters of an unquoted argument that mean nothing more
   var unquoted = "[^\\s()#\"\\\\$@;]";

   var number = "[-+]?(?:0[xX][0-9a-fA-F]+|[0-9]+(?:\\.[0-9]+)*)";

   // \n and the like, and any escaped punctuation
   var escape = "\\\\(?:[^A-Za-z0-9]|[nrt])";

   // ${NAME}, $ENV{NAME} and $CACHE{NAME}
   var reference = "\\$(?:ENV|CACHE)?\\{";

   // @NAME@, as substituted by configure_file()
   var placeholder = "@" + identifier + "@";

   var parenRule = RainbowParenHighlightRules.getParenRule();

   // A parenthesis, which goes through the paren rule as that tracks the
   // rainbow nesting.
   function paren(regex, transition)
   {
      var rule = {
         regex   : regex,
         merge   : false,
         onMatch : function(value, state, stack, line, context) {
            return parenRule.onMatch(value, state, stack, line, context);
         }
      };

      for (var key in transition)
         rule[key] = transition[key];

      return rule;
   }

   // '[==[' opens a bracket argument and '#[==[' a bracket comment, which
   // only ']==]', with as many '=', closes; nothing is special inside. The
   // stack holds the state, the length of the closing bracket, and the
   // state to return to.
   function openBracket(token, prefix, state)
   {
      return {
         regex   : prefix + "\\[=*\\[",
         onMatch : function(value, currentState, stack) {
            stack.unshift(state, value.length - prefix.length, currentState);
            return token;
         },
         next    : state
      };
   }

   function closeBracket(token)
   {
      return {
         regex   : "\\]=*\\]",
         onMatch : function(value, currentState, stack) {
            // tell 'next', which doesn't see the value
            if (value.length === stack[1])
               stack[1] = 0;
            return token;
         },
         next    : function(currentState, stack) {
            if (stack[1] !== 0)
               return currentState;

            stack.shift();
            stack.shift();
            return stack.shift() || "start";
         }
      };
   }

   // A variable reference, up to its '}'. A name may hold further
   // references, as in ${${prefix}_FILES}. With 'tail', the rest of an
   // unquoted argument the reference is part of is consumed with it, as
   // otherwise the 'ON' in ${prefix}ON would read as an argument itself.
   function referenceRules(tail)
   {
      return [{
         token : "variable",
         regex : reference,
         push  : "reference"
      }, tail ? {
         token : ["variable", tail],
         regex : "(\\})(" + unquoted + "*)",
         next  : "pop"
      } : {
         token : "variable",
         regex : "\\}",
         next  : "pop"
      }, {
         token : "variable",
         regex : "[A-Za-z0-9_./+\\-]+"
      }, {
         token : "constant.language.escape",
         regex : escape
      }, {
         // nothing else belongs in a name: the reference was left open
         token : "empty",
         regex : "",
         next  : "pop"
      }];
   }

   // The arguments of a command, up to the parenthesis closing them. Nested
   // parentheses group arguments, and must balance.
   function argumentRules(state, types)
   {
      return [
         openBracket("comment", "#", "bracket_comment"),
         {
            token : "comment",
            regex : "#.*$"
         },
         openBracket("string", "", "bracket_argument"),
         {
            token : "string",
            regex : '"',
            push  : "qstring"
         }, {
            // ENV{NAME} and CACHE{NAME} name a variable to set() or test
            token : "variable",
            regex : "(?:\\$(?:ENV|CACHE)?|ENV|CACHE)\\{",
            push  : "argument_reference"
         }, {
            token : ["variable", "identifier"],
            regex : "(" + placeholder + ")(" + unquoted + "*)"
         }, {
            token : ["constant.language.escape", "identifier"],
            regex : "(" + escape + ")(" + unquoted + "*)"
         },
         paren("\\(", { push : state }),
         paren("\\)", { next : "pop" }),
         {
            token : "constant.numeric",
            regex : number + endOfArgument
         }, {
            token : wordType(types),
            regex : "[A-Za-z_][A-Za-z0-9_\\-]*" + endOfArgument
         }, {
            token : "identifier",
            regex : unquoted + "+"
         }, {
            // a '$', '@' or '\' that begins nothing
            token : "identifier",
            regex : "[$@\\\\]"
         }, {
            token : "text",
            regex : "[\\s;]+"
         }
      ];
   }

   this.$rules = {

      // between commands
      "start" : [
         openBracket("comment", "#", "bracket_comment"),
         {
            token : "comment",
            regex : "#.*$"
         }, {
            token : "keyword",
            regex : anyCase(["function", "macro"]) + beforeArguments,
            next  : "definition"
         }, {
            token : "keyword",
            regex : anyCase(CONDITION_COMMANDS) + beforeArguments,
            next  : "condition_start"
         }, {
            token : commandType,
            regex : identifier + beforeArguments
         },
         paren("\\(", { push : "arguments" }),
         paren("\\)", {}),
         {
            token : "text",
            regex : "\\s+"
         }, {
            token : "identifier",
            regex : "[^\\s()#]+"
         }
      ],

      // after 'function' or 'macro': the name being defined comes first
      "definition" : [{
         token : "text",
         regex : "\\s+"
      },
      paren("\\(", { next : "definition_name" }),
      {
         token : "empty",
         regex : "",
         next  : "start"
      }],

      "definition_name" : [{
         token : "text",
         regex : "\\s+"
      }, {
         token : "entity.name.function",
         regex : identifier + endOfArgument,
         next  : "arguments"
      }, {
         token : "empty",
         regex : "",
         next  : "arguments"
      }],

      // after 'if', 'while' and the like
      "condition_start" : [{
         token : "text",
         regex : "\\s+"
      },
      paren("\\(", { next : "condition" }),
      {
         token : "empty",
         regex : "",
         next  : "start"
      }],

      "arguments" : argumentRules("arguments", constantTypes),

      "condition" : argumentRules("condition", conditionTypes),

      "qstring" : [{
         token : "constant.language.escape",
         regex : escape
      }, {
         // a backslash continues the line
         token : "constant.language.escape",
         regex : "\\\\$"
      }, {
         token : "variable",
         regex : reference,
         push  : "reference"
      }, {
         token : "variable",
         regex : placeholder
      }, {
         token : "string",
         regex : '"',
         next  : "pop"
      }, {
         defaultToken : "string"
      }],

      "reference" : referenceRules(null),

      "argument_reference" : referenceRules("identifier"),

      "bracket_argument" : [
         closeBracket("string"),
         { defaultToken : "string" }
      ],

      "bracket_comment" : [
         closeBracket("comment"),
         { defaultToken : "comment" }
      ]
   };

   this.normalizeRules();
};

oop.inherits(CMakeHighlightRules, TextHighlightRules);

exports.CMakeHighlightRules = CMakeHighlightRules;
});
