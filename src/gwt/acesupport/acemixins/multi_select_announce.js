/*
 * find_all_selection.js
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

// Announces the selection that Ace's findAll() makes.
//
// findAll() selects each match by adding its range to the selection with
// change events blocked, and never says that the selection changed. Whatever
// follows the selection (the commands that are enabled by what is selected,
// for one) then goes on describing it as it was. It is reached through Ace's
// own Find All shortcut as well as through RStudio's command, so it is
// announced here rather than by each caller.

define("mixins/find_all_selection", ["require", "exports", "module"], function(require, exports, module) {

var Editor = require("ace/editor").Editor;

// Ensure ace/multi_select has augmented Editor.prototype before we wrap.
require("ace/multi_select");

(function() {

   var findAll = this.findAll;
   this.findAll = function(needle, options, additive) {

      var count = findAll.call(this, needle, options, additive);
      if (count > 0)
         this.selection._signal("changeSelection");

      return count;
   };

}).call(Editor.prototype);

});
