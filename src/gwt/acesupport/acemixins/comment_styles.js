/*
 * comment_styles.js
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

// Draws the Markdown styling of comments (see mode/comment_highlight).
//
// The styling is applied where a line is drawn, and not by the tokenizer.
// A session's tokens are read all over the IDE to understand code (scopes,
// bracket matching, statement ranges, reformatting), much of it by comparing
// token values, and a comment split into pieces by style would hand those
// readers a token that is just ')' or '{'. So a comment's text stays one
// token in the session, marked by the highlight rule that matched it, and
// only the text layer sees the pieces.
//
// The wrapper depends on Ace internals, which should be re-verified when
// updating Ace: Text.$renderLine() and what it calls ($getFoldLineTokens)
// read the tokens to draw from 'this.session.getTokens()', synchronously.

define("mixins/comment_styles", ["require", "exports", "module"], function(require, exports, module) {

var Text = require("ace/layer/text").Text;
var CommentHighlight = require("mode/comment_highlight");

(function() {

   var renderLine = this.$renderLine;
   this.$renderLine = function(parent, row, foldLine) {

      var session = this.session;
      var getTokens = session.getTokens;

      session.getTokens = function(row) {
         return CommentHighlight.styled(getTokens.call(this, row));
      };

      try
      {
         return renderLine.call(this, parent, row, foldLine);
      }
      finally
      {
         session.getTokens = getTokens;
      }
   };

}).call(Text.prototype);

});
