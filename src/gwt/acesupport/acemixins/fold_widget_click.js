/*
 * fold_widget_click.js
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

// Keeps a click on a fold widget from being ignored just after the background
// tokenizer has run.
//
// A session caches each row's fold widget in 'session.foldWidgets'. The
// background tokenizer, which starts some 700ms after the text or the mode
// last changed, reports the rows it went over as a 'tokenizerUpdate', and the
// session then drops the cache from the first of those rows on. The gutter
// puts the entries back as it renders its cells -- on the next animation
// frame. Ace's gutter click handler reads the cache without filling it in, so
// until that frame a row looks as if it had no widget and the click does
// nothing: no fold, no error.
//
// The listener below renders the editor at once when the clicked row has no
// entry, so that the gutter has put the entries back by the time Ace's handler
// reads them: the click is handled as it would have been a frame later. It
// depends on these Ace internals, which should be re-verified when updating
// Ace (the tests in e2e/rstudio/tests/panes/editor/code-folding.test.ts fail
// if they stop working):
//
// - the 'editor' event that 'ace/config' signals for each new Editor;
// - the 'gutterclick' handler that 'ace/mouse/fold_handler' registers before
//   that event, which a capturing listener runs ahead of;
// - the gutter layer's 'getRegion', which that handler goes by;
// - the renderer's 'updateFull(true)' rendering the gutter before it returns.
//
// Do not fill in the clicked row's entry from 'session.getFoldWidget(row)'
// instead. The indentation-based fold modes (YAML's among them) also write
// the entries of the rows next to the one they are asked about, and are right
// only when asked row by row from the top, as the gutter asks. An entry
// written out of turn keeps the gutter from working that row out as it
// renders, and a widget that only that row would have found is then missing.
//
// Ace's keyboard gutter handler reads the cache the same way; it is left
// alone here. This can go once Ace's own handler fills in the cache:
//
//   https://github.com/ajaxorg/ace/issues/6035

define("mixins/fold_widget_click", ["require", "exports", "module"], function(require, exports, module) {

var config = require("ace/config");

config.on("editor", function(editor) {
   editor.on("gutterclick", function(e) {
      // (a session whose mode does not fold has no cache)
      var session = editor.session;
      var foldWidgets = session && session.foldWidgets;
      if (!foldWidgets)
         return;

      if (editor.renderer.$gutterLayer.getRegion(e) != "foldWidgets")
         return;

      var row = e.getDocumentPosition().row;
      if (foldWidgets[row] == null)
         editor.renderer.updateFull(true);
   }, true);
});

});
