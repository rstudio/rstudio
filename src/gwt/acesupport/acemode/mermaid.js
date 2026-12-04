/*
 * mermaid.js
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

define("mode/mermaid", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var TextMode = require("ace/mode/text").Mode;
var Tokenizer = require("ace/tokenizer").Tokenizer;
var MermaidHighlightRules = require("mode/mermaid_highlight_rules").MermaidHighlightRules;

var Mode = function() {
   this.$highlightRules = new MermaidHighlightRules();
   this.$tokenizer = new Tokenizer(this.$highlightRules.getRules());
};
oop.inherits(Mode, TextMode);

(function() {
    this.getNextLineIndent = function(state, line, tab) {
        return this.$getIndent(line);
    };

    // the depth of a mindmap node is the length of its leading whitespace
    this.allowsMixedIndent = function(state) {
        return false;
    };
}).call(Mode.prototype);

exports.Mode = Mode;
});
