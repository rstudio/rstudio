/*
 * multi_select_announce.js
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

// Announces that an editor has come to hold several selections.
//
// Ace tells an editor's 'changeSelection' listeners when it goes back to a
// single selection ($onSingleSelect), but not when it comes to have several,
// if their ranges were added with change events blocked: findAll() adds them
// that way, as does a snippet with a repeated tab stop. Whatever follows the
// selection (the commands that are enabled by what is selected, for one)
// then goes on describing it as it was.

define("mixins/multi_select_announce", ["require", "exports", "module"], function(require, exports, module) {

var Editor = require("ace/editor").Editor;

// Ensure ace/multi_select has augmented Editor.prototype before we wrap.
require("ace/multi_select");

(function() {

   var $onMultiSelect = this.$onMultiSelect;
   this.$onMultiSelect = function(e) {

      var entering = !this.inMultiSelectMode;
      $onMultiSelect.call(this, e);

      if (!entering)
         return;

      // This runs as the second range is added, and whoever is adding them
      // may have more to add: listeners are told once that is done, so that
      // they find the whole selection.
      var editor = this;
      Promise.resolve().then(function() {
         editor._emit("changeSelection");
      });
   };

}).call(Editor.prototype);

});
