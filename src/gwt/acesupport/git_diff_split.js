/*
 * git_diff_split.js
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

// Shows a document's changes side by side: a read-only editor holding the
// base version (the Git index) next to the live editor, with the lines of
// each change highlighted on both sides, padding inserted so that unchanged
// lines stay level, and scrolling kept in step. The diff itself comes from
// the GitDiffGutter on the live editor, so the two always agree.
//
// Built on Ace's SplitDiffView (ext/diff), which is written for a pair of
// editors it owns outright. The live editor here belongs to RStudio, so the
// parts that would take it over -- forcing editor options, replacing the
// scrollbar, and wiping its line widgets on every realignment -- are
// overridden below.

define("rstudio/git_diff_split", ["require", "exports", "module"], function(require, exports, module) {

var oop = require("ace/lib/oop");
var Range = require("ace/range").Range;
var Fold = require("ace/edit_session/fold").Fold;
var SplitDiffView = require("ace/ext/diff/split_diff_view").SplitDiffView;

var BASE_CLASS = "ace_git-diff-base";
var EMPTY_CLASS = "ace_git-diff-base-empty";

// Text shown to the user; the IDE passes its translations in (see
// GitDiffSplitNative), these stand in without them.
var DEFAULT_STRINGS = {
   baseEditor: "Staged or committed version, read-only",
   noBase: "This file has no staged or committed version to compare with."
};

// Renderer options the base editor copies from the live one, and keeps
// following (see syncRendererOptions), so that the two sides look alike.
var RENDERER_OPTIONS = [
   "showGutter",
   "showFoldWidgets",
   "fadeFoldWidgets",
   "fixedWidthGutter",
   "showInvisibles",
   "displayIndentGuides",
   "scrollPastEnd",
   "animatedScroll"
];

// The same, for the options Ace keeps on the editor rather than its
// renderer (asking the renderer for one of these gets a warning).
var EDITOR_OPTIONS = [
   "showLineNumbers",
   "enableKeyboardAccessibility"
];

// A nested fold's range in document coordinates, from the range Ace keeps
// relative to the enclosing fold's start (see Fold.restoreRange).
function absoluteRange(range, start) {
   var absolute = range.clone();
   [absolute.start, absolute.end].forEach(function(point) {
      point.row += start.row;
      if (point.row === start.row)
         point.column += start.column;
   });
   return absolute;
}

// Copies the options named that differ between two Ace option holders.
function syncOptions(from, to, options) {
   options.forEach(function(option) {
      var value = from.getOption(option);
      if (to.getOption(option) !== value)
         to.setOption(option, value);
   });
}

// The alignment padding is told from other line widgets (notebook chunk
// output, equation previews) by a mark of its own.
function isPadding(widget) {
   return !!(widget && widget.gitDiffPadding);
}

// A copy of a session's line widgets with those on the given rows that are
// not padding replaced by hidden stand-ins of the same height, or null when
// there are none to replace; see $restrictStripes.
function foreignWidgetsHidden(widgets, firstRow, lastRow) {
   var copy = null;
   var last = Math.min(lastRow, widgets.length - 1);
   for (var row = firstRow; row <= last; row++) {
      var w = widgets[row];
      if (!w || w.hidden || isPadding(w))
         continue;

      if (!copy)
         copy = widgets.slice();
      copy[row] = { rowCount: w.rowCount, rowsAbove: w.rowsAbove, hidden: true };
   }
   return copy;
}

// Walks a session's folds, nested ones included.
function eachFold(folds, callback) {
   folds.forEach(function(fold) {
      callback(fold);
      if (fold.subFolds && fold.subFolds.length > 0)
         eachFold(fold.subFolds, callback);
   });
}

// Unpairs folds (nested ones included) from their counterparts on the
// other side.
// Whether a range runs forward, with something in it. A fold's range mapped
// to the other side can come out empty or reversed (both ends land in the
// same changed stretch, say an added block's), and there is nothing there
// to fold.
function isForward(range) {
   return range.start.row < range.end.row ||
          (range.start.row === range.end.row && range.start.column < range.end.column);
}

// Whether a row exists and can take padding: it holds no line widget, or
// padding already.
function padFreeRow(session, row) {
   if (row < 0 || row >= session.getLength())
      return false;
   var widgets = session.lineWidgets;
   return !widgets || !widgets[row] || isPadding(widgets[row]);
}

// Has a line widget hold padding of its own: rows above its line, as Ace
// draws a widget's rowsAbove, and rows below its content, all counted in
// its rowCount as with Ace's own padding. The rows are given back as the
// padding is taken out (see $removeLineWidgets).
function lendRows(widget, above, below) {
   widget.gitDiffLentAbove = (widget.gitDiffLentAbove || 0) + above;
   widget.gitDiffLentRows = (widget.gitDiffLentRows || 0) + above + below;
   widget.rowsAbove = (widget.rowsAbove || 0) + above;
   widget.rowCount += above + below;
   widget.gitDiffOwnRowCount = widget.rowCount - widget.gitDiffLentRows;
}

function returnRows(widget) {
   // (a widget measured again since has a rowCount of its own already)
   if (widget.rowCount === widget.gitDiffOwnRowCount + widget.gitDiffLentRows)
      widget.rowCount = widget.gitDiffOwnRowCount;
   widget.rowsAbove -= widget.gitDiffLentAbove;
   widget.gitDiffLentAbove = 0;
   widget.gitDiffLentRows = 0;
}

// Measure a new layout without touching the editors' widgets or row caches.
// Ace's coordinate conversion can use the existing document, folds and wrap
// data, but needs its own caches and widgets as padding is accumulated.
// Keep aliases (a widget at both ends of a fold) and foreign widget identity
// so that planning can use the same placement rules as the live sessions.
function PaddingPlan() {
   this.copies = new Map();
   this.originals = new Map();
}

PaddingPlan.prototype.copyWidget = function(widget) {
   if (!widget)
      return widget;
   if (isPadding(widget))
      return this.copyWidget(widget.$oldWidget);
   if (this.copies.has(widget))
      return this.copies.get(widget);

   var copy = Object.assign({}, widget);
   this.copies.set(widget, copy);
   this.originals.set(copy, widget);
   copy.$oldWidget = this.copyWidget(widget.$oldWidget);
   if (copy.gitDiffLentRows)
      returnRows(copy);
   return copy;
};

PaddingPlan.prototype.copySession = function(session) {
   // Assumes Ace's screen/document conversion mutates only these two caches
   // (true of the bundled Ace; check after an upgrade). Anything else it
   // assigns lands on the copy, never on the session.
   var copy = Object.create(session);
   copy.lineWidgets = (session.lineWidgets || []).map(this.copyWidget.bind(this));
   copy.$docRowCache = [];
   copy.$screenRowCache = [];
   return copy;
};

PaddingPlan.prototype.sameWidget = function(current, planned) {
   if (!current || !planned)
      return !current && !planned;
   if (isPadding(current) !== isPadding(planned))
      return false;
   if (!isPadding(planned) && this.originals.get(planned) !== current)
      return false;

   return current.row === planned.row &&
          current.rowCount === planned.rowCount &&
          (current.rowsAbove || 0) === (planned.rowsAbove || 0) &&
          !!current.hidden === !!planned.hidden &&
          (current.gitDiffLentRows || 0) === (planned.gitDiffLentRows || 0) &&
          (current.gitDiffLentAbove || 0) === (planned.gitDiffLentAbove || 0) &&
          this.sameWidget(current.$oldWidget, planned.$oldWidget);
};

PaddingPlan.prototype.apply = function(session, planned) {
   var current = session.lineWidgets || [];
   var widgets = planned.lineWidgets;
   var length = Math.max(current.length, widgets.length);
   var row = 0;
   while (row < length && this.sameWidget(current[row], widgets[row]))
      row++;
   if (row === length)
      return;

   var self = this;
   var restore = function(widget) {
      if (!widget)
         return widget;
      if (isPadding(widget)) {
         widget.session = session;
         return widget;
      }

      var original = self.originals.get(widget);
      // Only the peek lends rows. Preserve the real widget, including its
      // element and manager bookkeeping, while applying that loan.
      if (original.gitDiffLentRows || widget.gitDiffLentRows) {
         original.rowCount = widget.rowCount;
         original.rowsAbove = widget.rowsAbove;
         original.gitDiffLentRows = widget.gitDiffLentRows;
         original.gitDiffLentAbove = widget.gitDiffLentAbove;
         original.gitDiffOwnRowCount = widget.gitDiffOwnRowCount;
      }
      original.$oldWidget = restore(widget.$oldWidget);
      return original;
   };
   session.lineWidgets = widgets.map(restore);
   session.$resetRowCache(0);
   session._emit("changeFold", { data: { start: { row: 0 } } });
};

// Has a planned layout (see PaddingPlan) go by the document, folds and
// wrapping as they are now, rather than as they were when it was planned.
function refreshRows(planned) {
   planned.$docRowCache = [];
   planned.$screenRowCache = [];
   return planned;
}

// The rows of padding above a line in a planned layout: the line's screen
// row there, less its screen row with the padding left out (as a plan
// starts out; see PaddingPlan).
function paddingAbove(planned, row) {
   if (!planned)
      return 0;

   var bare = new PaddingPlan().copySession(planned);
   return refreshRows(planned).documentToScreenRow(row, 0) - bare.documentToScreenRow(row, 0);
}

// Whether two fold lines hold a pair of mirrored folds (see mirrorFold).
function foldLinesPaired(a, b) {
   return a.folds.some(function(fold) {
      return fold.other && b.folds.indexOf(fold.other) !== -1;
   });
}

// Whether a fold is the one the mode's folding rules give for its first row
// (as against a folded selection, which has columns of its own).
function isStructuralFold(session, range) {
   if (typeof session.getFoldWidgetRange !== "function")
      return false;

   try {
      var own = session.getFoldWidgetRange(range.start.row);
      return !!own && own.isEqual(range);
   } catch (error) {
      return false;
   }
}

// Whether a fold is in a session, at the top level or nested in one that is.
function foldPresent(session, fold) {
   var present = false;
   eachFold(session.getAllFolds(), function(candidate) {
      if (candidate === fold)
         present = true;
   });
   return present;
}

var GitDiffSplitView = function(gutter, container, strings) {
   this.gutter = gutter;
   this.container = container;
   this.strings = strings || DEFAULT_STRINGS;
   this.$aligning = false;
   this.focusHandlers = [];
   this.baseFocusedLast = false;
   this.foldsStale = true;
   this.hasBase = false;
   this.scrollSynced = false;
   this.alignedLive = null;
   this.baseChanged = true;
   this.liveEdited = false;
   this.baseRowsReplaced = false;

   this.onBaseBeforeRender = this.onBaseBeforeRender.bind(this);
   this.onBaseFocus = this.onBaseFocus.bind(this);
   this.onLiveChange = this.onLiveChange.bind(this);
   this.onLiveFocus = this.onLiveFocus.bind(this);
   this.syncFont = this.syncFont.bind(this);
   this.syncMode = this.syncMode.bind(this);
   this.syncRendererOptions = this.syncRendererOptions.bind(this);
   this.syncTabSize = this.syncTabSize.bind(this);
   this.syncWrap = this.syncWrap.bind(this);

   this.liveEditor = gutter.editor;
   this.baseEditor = this.createBaseEditor();

   // SplitDiffView's constructor takes the diff model and wires up the two
   // editors (scroll, wheel, selection, fold, and wrap handlers, plus the
   // change-highlight markers); everything it would do to the editors beyond
   // that is turned off by the overrides below
   SplitDiffView.call(this, { editorA: this.baseEditor, editorB: this.liveEditor });

   this.$restrictStripes(this.markerA);
   this.$restrictStripes(this.markerB);
   this.$trackFoldOperations();
   this.attachLiveHandlers();
   gutter.setSplitView(this);
};

oop.inherits(GitDiffSplitView, SplitDiffView);

(function() {

   this.createBaseEditor = function() {
      var liveEditor = this.liveEditor;

      var editorEl = document.createElement("div");
      editorEl.className = BASE_CLASS;
      this.container.appendChild(editorEl);

      // a live region, so that the notice is announced when it appears
      var emptyEl = document.createElement("div");
      emptyEl.className = EMPTY_CLASS;
      emptyEl.setAttribute("role", "status");
      emptyEl.style.display = "none";
      this.container.appendChild(emptyEl);
      this.emptyEl = emptyEl;

      var loader = require("rstudio/loader");
      var editor = loader.loadEditor(editorEl);
      editor.setReadOnly(true);
      editor.renderer.theme = liveEditor.renderer.theme;
      editor.renderer.setHScrollBarAlwaysVisible(false);
      editor.setHighlightActiveLine(false);
      editor.setHighlightGutterLine(false);
      editor.setShowPrintMargin(false);
      editor.setOption("useResizeObserver", false);
      editor.on("focus", this.onBaseFocus);
      editor.renderer.on("beforeRender", this.onBaseBeforeRender);

      // The label of the read-only base, for assistive technology: on the
      // input itself, as the IDE labels its editors, and as the prefix Ace
      // puts ahead of "Cursor at row N" when its keyboard accessibility
      // mode relabels the input on focus.
      editor.setOption("textInputAriaLabel", this.strings.baseEditor);
      editor.textInput.getElement().setAttribute("aria-label", this.strings.baseEditor);

      this.baseEditor = editor;
      this.syncRendererOptions();
      this.syncFont();

      var session = editor.session;
      session.setUseSoftTabs(liveEditor.session.getUseSoftTabs());
      session.setUseWorker(false);
      this.syncTabSize();
      this.syncWrap();
      this.syncMode();

      return editor;
   };

   // ---- Kept in step with the live editor ---------------------------------

   // The base editor sits inside its pane rather than being the pane itself
   // (the notice shares the pane), so the editor font preferences, applied
   // to the live editor's own element, do not reach it, and Ace's stylesheet
   // would give it Ace's default font. It takes the live editor's size and
   // line height as they come out, and follows them: a change in either
   // shows up as a change in the live editor's character size. The view
   // can be created while the live editor is out of the document (the
   // layout switching from a regular split), with no computed style to
   // take; it is checked again as the pane is laid out and aligned.
   this.syncFont = function() {
      var live = window.getComputedStyle(this.liveEditor.container);
      var style = this.baseEditor.container.style;
      if (!live.fontSize || (style.fontSize === live.fontSize && style.lineHeight === live.lineHeight))
         return;

      style.fontSize = live.fontSize;
      style.lineHeight = live.lineHeight;
      this.baseEditor.renderer.updateFontSize();
   };

   // The display options have no change event of their own; they are
   // checked as the live editor renders, which a change to any of them
   // brings about.
   this.syncRendererOptions = function() {
      syncOptions(this.liveEditor.renderer, this.baseEditor.renderer, RENDERER_OPTIONS);
      syncOptions(this.liveEditor, this.baseEditor, EDITOR_OPTIONS);
   };

   // Tokenization and folding come from a mode of the live session's kind.
   // RStudio modes bind to the session they are built for, so the base
   // session gets one of its own rather than sharing the live one.
   this.syncMode = function() {
      var session = this.baseEditor.session;
      var liveMode = this.liveEditor.session.getMode();
      if (!liveMode)
         return;

      // the modes derive from one another (R from Text, say), so only the
      // very same kind will do
      var mode = session.getMode();
      if (!mode || mode.constructor !== liveMode.constructor)
         session.setMode(new liveMode.constructor(false, session));
   };

   this.syncTabSize = function() {
      this.baseEditor.session.setTabSize(this.liveEditor.session.getTabSize());
      this.baseEditor.session.setIndentSize(this.liveEditor.session.getOption("indentSize"));
   };

   // Both sides wrap at the live editor's effective wrap column, whether that
   // is the margin column or (with viewport-based wrapping) the live pane's
   // own width, so that an unchanged line takes the same number of screen
   // rows on each side however the splitter is placed. Left to its own
   // width, a narrower base would wrap unchanged lines onto more rows than
   // the document, and the two would fall out of step until the next change.
   this.syncWrap = function() {
      var live = this.liveEditor.session;
      var session = this.baseEditor.session;

      // RStudio turns Ace's indented soft wrap off for its editors (see
      // AceEditorWidget); left on in the base, an indented line can wrap
      // onto more rows there than in the document
      var indented = live.getOption("indentedSoftWrap");
      if (session.getOption("indentedSoftWrap") !== indented)
         session.setOption("indentedSoftWrap", indented);

      var wrap = live.getUseWrapMode();
      session.setUseWrapMode(wrap);
      if (!wrap)
         return;

      var limit = live.getWrapLimit();
      if (limit > 0)
         session.setWrapLimitRange(limit, limit);
   };

   this.attachLiveHandlers = function() {
      var session = this.liveEditor.session;
      session.on("change", this.onLiveChange);
      session.on("changeMode", this.syncMode);
      session.on("changeTabSize", this.syncTabSize);
      session.on("changeWrapMode", this.syncWrap);
      session.on("changeWrapLimit", this.syncWrap);
      this.liveEditor.renderer.on("changeCharacterSize", this.syncFont);
      this.liveEditor.renderer.on("afterRender", this.syncRendererOptions);
      this.liveEditor.on("focus", this.onLiveFocus);
   };

   this.detachLiveHandlers = function() {
      var session = this.liveEditor.session;
      session.off("change", this.onLiveChange);
      session.off("changeMode", this.syncMode);
      session.off("changeTabSize", this.syncTabSize);
      session.off("changeWrapMode", this.syncWrap);
      session.off("changeWrapLimit", this.syncWrap);
      this.liveEditor.renderer.off("changeCharacterSize", this.syncFont);
      this.liveEditor.renderer.off("afterRender", this.syncRendererOptions);
      this.liveEditor.off("focus", this.onLiveFocus);
   };

   // Ace keeps the two sides scrolling together from the moment the view is
   // created, but starts the base at the top; once the base has a size to
   // scroll within, and lines to scroll, it joins the document wherever
   // that is. Without a base (none yet, or none at all) the offset would
   // be clamped to the top, and Ace's scroll sync would take the document
   // there too.
   this.syncInitialScroll = function() {
      if (this.scrollSynced || !this.hasBase || this.baseEditor.renderer.$size.scrollerHeight <= 0)
         return;

      this.scrollSynced = true;
      this.baseEditor.session.setScrollTop(this.liveEditor.session.getScrollTop());
   };

   // ---- Folds --------------------------------------------------------------

   // Ace pairs a fold made on one side with one on the other (fold.other),
   // or, where the other side has nothing to fold, folds away the other
   // side's line widget (fold.lineWidget) -- and undoes both when the fold
   // goes. The base's folds are about to go without that (its text is being
   // replaced, or the view closed): unpair them, and hand back what they
   // hold, so that nothing on the live side follows them out.
   this.unlinkFolds = function() {
      var live = this.liveEditor.session;

      eachFold(this.baseEditor.session.getAllFolds(), function(fold) {
         if (fold.other) {
            fold.other.other = null;
            fold.other = null;
         }

         if (fold.lineWidget) {
            // alignment padding (no element) is laid out afresh anyway
            if (fold.lineWidget.el)
               live.widgetManager.addLineWidget(fold.lineWidget);
            fold.lineWidget = null;
         }
      });

      eachFold(live.getAllFolds(), function(fold) {
         fold.other = null;
      });
   };

   // Whether a range on the given side lies within a block of lines that the
   // other side has none of (added lines, seen from the document; removed
   // ones, from the base). A fold of such lines has nothing to pair with.
   this.$withinChange = function(range, isOrig) {
      var side = isOrig ? "old" : "new";
      var otherSide = isOrig ? "new" : "old";
      return this.chunks.some(function(chunk) {
         return chunk[otherSide].start.row === chunk[otherSide].end.row &&
                chunk[side].start.row <= range.start.row &&
                range.end.row < chunk[side].end.row;
      });
   };

   // Whether a range on the given side starts on a line that maps to before
   // the other side's first line: one of a block the other side has none of,
   // at its very top. Ace maps such a start onto the other side's first
   // line, so a fold from there would hide less than the fold it mirrors.
   this.$startsBeforeFirstLine = function(range, isOrig) {
      var side = isOrig ? "old" : "new";
      var otherSide = isOrig ? "new" : "old";
      return this.chunks.some(function(chunk) {
         return chunk[otherSide].end.row === 0 &&
                chunk[side].start.row <= range.start.row &&
                range.start.row < chunk[side].end.row;
      });
   };

   // The range a counterpart fold takes: for a structural fold, the other
   // side's own fold range for the mapped first row, when it spans the
   // mapped rows (Ace maps the columns of a changed line only roughly -- a
   // space added inside the line puts the mapped start past the end of the
   // base's); else, and for a folded selection, the mapped range, as long
   // as it runs forward and fits as it is (Ace would clip it into something
   // else, or nothing). Null when there is none.
   this.$counterpartRange = function(session, mapped, structural) {
      // (a range mapped past the last line has no place; one that starts
      // before the first is left out by mirrorFold)
      if (mapped.start.row < 0 || mapped.end.row >= session.getLength())
         return null;

      // The mode's own fold range is asked for the first row only where the
      // mode folds at all (Ace installs getFoldWidgetRange with the folding
      // rules; plain text has none), and taken only over the very rows
      // mapped: a structural fold that merely ends on the same row (a
      // comment ending where a folded selection starts) is not the fold.
      var own = null;
      if (structural && typeof session.getFoldWidgetRange === "function") {
         try {
            own = session.getFoldWidgetRange(mapped.start.row);
         } catch (error) {
            // the mode could not say
         }
      }
      if (own && own.start.row === mapped.start.row && own.end.row === mapped.end.row && isForward(own))
         return own;

      var clipped = session.$clipRangeToDocument(mapped.clone());
      return isForward(mapped) && clipped.isEqual(mapped) ? mapped : null;
   };

   // Pairs a fold (given with its range in document coordinates, and its
   // side: isOrig for the base) with a new fold of the same lines on the
   // other side, as Ace does for a fold made while the view is open -- or
   // with nothing, if the other side has none of those lines. Then the
   // folds nested in it, each as a fold of its own: Ace nests a fold added
   // within another, and keeps a nested fold's range relative to its
   // parent's start. Expanding the fold on either side then restores them
   // on both (see onChangeFold).
   this.mirrorFold = function(fold, range, isOrig) {
      var other = isOrig ? this.sessionB : this.sessionA;

      // A fold re-added by an expansion keeps its counterpart, which went
      // with the expanded fold's (see onChangeFold): that one comes back,
      // nested folds and all, rather than a new one.
      var counterpart = fold.other;
      if (counterpart && !foldPresent(other, counterpart)) {
         try {
            other.addFold(counterpart);
         } catch (error) {
            fold.other = null;
            counterpart.other = null;
            counterpart = null;
         }
      }

      if (!counterpart && !this.$withinChange(range, isOrig) && !this.$startsBeforeFirstLine(range, isOrig)) {
         var source = isOrig ? this.sessionA : this.sessionB;
         var otherRange = this.$counterpartRange(other, this.transformRange(range, isOrig), isStructuralFold(source, range));
         if (otherRange) {
            // Fold All folds the nested levels as they are expanded, and
            // drops the folds within as it is added; Ace reads that off the
            // range, so the counterpart gets it the same way
            otherRange.collapseChildren = fold.collapseChildren;
            try {
               counterpart = other.addFold(fold.placeholder, otherRange);
            } catch (error) {
               // no room for it there: the lines are changed, or already
               // folded another way
            }

            if (counterpart) {
               fold.other = counterpart;
               counterpart.other = fold;
            }
         }
      }

      var self = this;
      fold.subFolds.forEach(function(subFold) {
         self.mirrorFold(subFold, absoluteRange(subFold.range, range.start), isOrig);
      });
   };

   // A fresh base (the view just opened, or the index moved) has no folds,
   // while the document keeps its own; fold the base to match, so that
   // unchanged lines stay level.
   this.mirrorFolds = function() {
      var self = this;

      this.$syncingFold = true;
      try {
         this.liveEditor.session.getAllFolds().forEach(function(fold) {
            self.mirrorFold(fold, fold.range, false);
         });
      } finally {
         this.$syncingFold = false;
      }
   };

   // Ace's handler, with two differences. A fold added over folds already
   // there takes them in as nested folds (Ace removes them, which took their
   // counterparts with them, and re-adds them under it); the counterpart
   // made here gets nested folds of its own, so that expanding the fold on
   // either side -- a plain removal of the counterpart, nested folds and
   // all, followed by the re-adding of this side's nested folds -- brings
   // them back on both. And a fold whose counterpart would be empty folds
   // away the line widget on the row that follows on the other side only
   // if that widget is this view's alignment padding, never a notebook
   // chunk's output or an equation preview.
   this.onChangeFold = function(ev, session) {
      var fold = ev.data;
      if (this.$syncingFold || !fold)
         return;

      // A line widget being added, removed or resized (chunk output run,
      // collapsed or expanded) is reported as a changeFold without an
      // action, which Ace's handler ignores; it moves the rows below it,
      // so the sides are realigned -- unless it is this view's own
      // alignment at work (see align).
      if (!ev.action) {
         if (!this.$aligning)
            this.scheduleRealign();
         return;
      }

      this.scheduleRealign();
      var isOrig = session === this.sessionA;
      var other = isOrig ? this.sessionB : this.sessionA;

      if (ev.action === "remove") {
         var counterpart = fold.other;
         if (!counterpart) {
            // the padding, if any, comes back with the next alignment
            fold.lineWidget = null;
         } else if (this.$addingFold > 0 && !this.$addingCollapses) {
            // Taken into a fold being added around it: Ace puts it back
            // inside the new fold, nested folds and all. The counterpart
            // stays, paired; the new fold's counterpart takes it in the same
            // way (see mirrorFold). Not so for a fold that collapses its
            // levels afresh, which drops it: so does its counterpart, below.
         } else {
            // The counterpart goes too, with its nested folds; only the pair
            // itself is undone, and the nested folds' ranges are made
            // absolute, as Ace does for the folds it re-adds on expansion
            // (each of which brings its own counterpart back; see
            // mirrorFold). An expansion restores the rest of the
            // counterpart's; a removal outright (Ctrl-click, Unfold All)
            // leaves them removed.
            fold.other = null;
            counterpart.other = null;
            if (foldPresent(other, counterpart))
               other.removeFold(counterpart);
            counterpart.subFolds.forEach(function(sub) {
               counterpart.restoreRange(sub);
            });

            if (this.$expandingFold === fold)
               this.$expandCounterpart(counterpart, other);
         }
      } else if (ev.action === "add") {
         // A fold can follow an edit before the gutter has re-run the diff
         // (undo restores removed lines, folds and all, in one go); the
         // mapping below is only as good as the chunks it uses
         this.gutter.flushUpdate();
         if (!this.hasBase)
            return;

         var range = this.transformRange(fold.range, isOrig);
         if (!isForward(range)) {
            var widget = other.lineWidgets && other.lineWidgets[range.start.row + 1];
            if (isPadding(widget)) {
               fold.lineWidget = widget;
               other.widgetManager.removeLineWidget(widget);
               (isOrig ? this.editorB : this.editorA).renderer.updateBackMarkers();
            }
         } else {
            this.$syncingFold = true;
            try {
               this.mirrorFold(fold, fold.range, isOrig);
            } finally {
               this.$syncingFold = false;
            }
         }
      }
   };

   // A fold's removal is reported the same way whether the fold is being
   // expanded, taken into a fold being added around it, or removed outright,
   // and its counterpart is treated differently in each case (see
   // onChangeFold): the sessions' expandFold and addFold are wrapped to
   // tell which is under way.
   this.$trackFoldOperations = function() {
      var self = this;
      this.$expandingFold = null;
      this.$addingFold = 0;
      this.$addingCollapses = false;
      this.$untrackFoldOperations = [this.sessionA, this.sessionB].map(function(session) {
         var expandFold = session.expandFold;
         var addFold = session.addFold;

         session.expandFold = function(fold) {
            var previous = self.$expandingFold;
            self.$expandingFold = fold;
            try {
               return expandFold.apply(this, arguments);
            } finally {
               self.$expandingFold = previous;
            }
         };

         // (a fold added with collapseChildren set -- Fold All, a recursive
         // collapse -- discards the folds within its range instead of
         // nesting them, to fold them afresh as it is expanded)
         session.addFold = function(placeholder, range) {
            var collapses = placeholder instanceof Fold
               ? placeholder.collapseChildren
               : range && range.collapseChildren;
            var previous = self.$addingCollapses;
            self.$addingFold++;
            self.$addingCollapses = !!collapses;
            try {
               return addFold.apply(this, arguments);
            } finally {
               self.$addingFold--;
               self.$addingCollapses = previous;
            }
         };

         return function() {
            session.expandFold = expandFold;
            session.addFold = addFold;
         };
      });
   };

   // The counterpart of a fold being expanded has been removed (see
   // onChangeFold). Ace is about to add the expanded fold's nested folds
   // back, which brings back the counterparts of those; the rest of the
   // counterpart's nested folds -- those with no twin on the expanded
   // side, which has none of their lines -- come back here. So do the
   // nested levels that Fold All left to be folded on expansion
   // (collapseChildren), within the counterpart's own range: they are
   // mirrored, and the expanded side's own lazy folding then finds them in
   // place.
   this.$expandCounterpart = function(counterpart, session) {
      this.$syncingFold = true;
      try {
         counterpart.subFolds.forEach(function(sub) {
            if (sub.other || foldPresent(session, sub))
               return;
            try {
               session.addFold(sub);
            } catch (error) {
               // its lines are folded another way by now
            }
         });
      } finally {
         this.$syncingFold = false;
      }

      if (counterpart.collapseChildren > 0)
         session.foldAll(counterpart.start.row + 1, counterpart.end.row, counterpart.collapseChildren - 1);
   };

   // ---- SplitDiffView overrides ------------------------------------------

   // Ace's screen row of a change boundary. At the end of the document the
   // position is past the last line, which Ace measures by clipping to the
   // last line and adding one; a line widget below that line (chunk output
   // on the last line of a file without a trailing newline) lies between
   // the two and is counted here.
   this.$screenRow = function(pos, session) {
      var row = SplitDiffView.prototype.$screenRow.call(this, pos, session);
      if (pos.row >= session.getLength()) {
         var widgets = session.lineWidgets;
         var last = widgets && widgets[session.getLength() - 1];
         if (last && !last.hidden && last.rowCount)
            row += last.rowCount - (last.rowsAbove || 0);
      }
      return row;
   };

   // Ace's realign runs on the next render. A render asked for from within
   // a render -- as a line widget's height change is reported, say -- is
   // dropped by Ace's render loop after a few in a row (its recursion
   // limit), and the realign with it, until something else renders; so a
   // frame of its own is asked for from outside the loop.
   this.scheduleRealign = function() {
      SplitDiffView.prototype.scheduleRealign.call(this);
      if (this.$realignFrame)
         return;

      var self = this;
      this.$realignFrame = setTimeout(function() {
         self.$realignFrame = null;
         if (self.realignPending && !self.disposed)
            self.liveEditor.renderer.updateFull();
      }, 0);
   };

   // Compute padding before applying it: typing in an already changed line
   // often leaves it identical. Chunk ranges alone cannot tell us that,
   // since soft wrap and foreign widgets also affect the screen rows.
   // The planner runs the same placement rules on isolated widget data;
   // only a session whose resulting padding differs is reset and signalled.
   this.align = function() {
      this.$aligning = true;
      try {
         this.$initWidgets(this.editorA);
         this.$initWidgets(this.editorB);
         var plan = new PaddingPlan();
         var view = Object.create(this);
         view.sessionA = plan.copySession(this.sessionA);
         view.sessionB = plan.copySession(this.sessionB);
         var self = this;
         view.$isPeek = function(widget) {
            return self.$isPeek(plan.originals.get(widget));
         };
         if (view.hasBase) {
            view.$padForeignWidgets();
            view.$padWrapDifferences();
         }
         view.$padChanges();

         // (the line to keep in place is picked before the padding moves,
         // by the layout planned last; see $keepLiveView)
         var anchor = null;
         if (this.baseChanged && !this.liveEdited)
            anchor = this.$liveViewAnchor(this.alignedLive && refreshRows(this.alignedLive));
         plan.apply(this.sessionA, view.sessionA);
         plan.apply(this.sessionB, view.sessionB);
         if (anchor)
            this.$keepLiveView(anchor.row, view.sessionB);

         this.alignedLive = view.sessionB;
         this.baseChanged = false;
         this.liveEdited = false;
      } finally {
         this.$aligning = false;
      }
   };

   // A new base (a change staged or unstaged; the view opening) brings
   // padding or takes it away, and above the lines in view that moves them,
   // the scroll offset being kept in pixels. Ace's renderer makes up for it
   // only roughly: by document rows rather than screen rows, in its own
   // pane (the base pane is left behind when it has just scrolled), and not
   // for a view left past the end of a document grown shorter. So both
   // panes are scrolled by the rows of padding that came or went above a
   // line of the document in view (see $liveViewAnchor), which keeps that
   // line where it is. (Ace's own correction in the base pane, which would
   // go by the base's rows, is kept out; see onBaseBeforeRender.)
   //
   // The line is found, and the padding counted, in the layout planned
   // last (against the one planned now), not the one the document has: that
   // can be short of its padding for a moment (the action bar closes as the
   // base changes, with the padding it had taken on), with other lines in
   // view and padding that the new layout only puts back. An edit
   // since the last layout moves the rows it was planned for; the view is
   // left as it is then, as it is when the padding changes for any other
   // reason (a fold, a widget, the wrapping), where the lines move with
   // what changed.
   this.$keepLiveView = function(row, planned) {
      var rows = paddingAbove(planned, row) - paddingAbove(this.alignedLive, row);
      if (rows === 0)
         return;

      // Ace's scroll sync is kept out of it: it passes the document's
      // offset on to the base pane, but not within half a second of the
      // base pane scrolling (when it takes the document's scroll for an
      // echo), and would then pass over the base pane's next scroll
      // likewise. It is told where the two panes are instead.
      var lineHeight = this.liveEditor.renderer.layerConfig.lineHeight;
      var top = Math.max(this.sessionB.getScrollTop() + rows * lineHeight, 0);
      var syncing = this.$syncScroll;
      this.$syncScroll = false;
      try {
         this.sessionB.setScrollTop(top);
         if (this.hasBase) {
            this.sessionA.setScrollTop(top);
            this.scrollA = this.scrollB = top;
         }
      } finally {
         this.$syncScroll = syncing;
      }
   };

   // Ace's renderer keeps the line at the top of a view in place when the
   // rows above it change and the screen row it starts on does not
   // ($renderChanges in ace-uncompressed.js): it scrolls by the difference
   // in rows. In the base pane that is wrong for a new base, whose rows the
   // padding lines up with the document's afresh. An addition staged turns
   // the base pane's padding for it into lines of its own, on the same
   // screen rows, and Ace would scroll the base pane by their number,
   // leaving the document behind, or taking it along through the scroll
   // sync. The base pane's offset, kept with the document's (see
   // $keepLiveView), is the one wanted; so the first layout after a new
   // base is not compared with the one before.
   this.onBaseBeforeRender = function(changes) {
      var renderer = this.baseEditor.renderer;
      var relayout = renderer.CHANGE_FULL | renderer.CHANGE_SIZE | renderer.CHANGE_TEXT |
         renderer.CHANGE_LINES | renderer.CHANGE_SCROLL | renderer.CHANGE_H_SCROLL;
      if (!this.baseRowsReplaced || !(changes & relayout))
         return;

      this.baseRowsReplaced = false;

      // (on a copy, which the layout replaces: Ace's layers keep the one
      // they were drawn with; no screen row is -1)
      renderer.layerConfig = Object.assign({}, renderer.layerConfig, { firstRowScreen: -1 });
   };

   // Pads the base below the row that corresponds to each of the document's
   // line widgets, by the widget's height.
   this.$padForeignWidgets = function() {
      var widgets = this.sessionB.lineWidgets;
      if (!widgets)
         return;

      var lastRow = this.sessionA.getLength() - 1;
      for (var row = 0; row < widgets.length; row++) {
         var w = widgets[row];
         if (!w || w.hidden || isPadding(w) || !w.rowCount)
            continue;

         // (a widget on the last row of a fold is listed at the fold's first
         // row as well; it is padded for once, where it is)
         if (w.row !== row)
            continue;

         // a widget on an added line has no base row of its own: the
         // padding at the end of the addition takes it in (its rows count
         // toward the addition's screen rows), whereas a row of padding
         // here would sit outside that measure and be added again
         if (this.$withinChange(new Range(row, 0, row, 0), false))
            continue;

         var baseRow = this.transformRange(new Range(row, 0, row, 0), false).start.row;
         this.$addWidget(this.sessionA, {
            rowCount: w.rowCount,
            rowsAbove: 0,
            row: Math.min(baseRow, lastRow)
         });
      }
   };

   // With a whitespace-insensitive diff and soft wrap on, a line whose only
   // difference is whitespace is no change to pad at, yet it can wrap onto
   // a different number of rows on each side; the matched lines are
   // compared row by row and the shorter side padded below the line.
   this.$padWrapDifferences = function() {
      if (!this.ignoreWhitespace || !this.sessionB.getUseWrapMode())
         return;

      var self = this;
      var baseRow = 0;
      var liveRow = 0;

      // pads the side whose line (measured at the first rows) shows fewer
      // rows, below the given rows
      var pad = function(baseLine, liveLine, baseBelow, liveBelow) {
         var difference = self.sessionB.getRowLineCount(liveLine) - self.sessionA.getRowLineCount(baseLine);
         if (difference > 0)
            self.$addWidget(self.sessionA, { rowCount: difference, rowsAbove: 0, row: baseBelow });
         else if (difference < 0)
            self.$addWidget(self.sessionB, { rowCount: -difference, rowsAbove: 0, row: liveBelow });
      };
      var compareUpTo = function(baseEnd, liveEnd) {
         while (baseRow < baseEnd && liveRow < liveEnd) {
            var baseFold = self.sessionA.getFoldLine(baseRow);
            var liveFold = self.sessionB.getFoldLine(liveRow);
            if (!baseFold && !liveFold) {
               pad(baseRow, liveRow, baseRow, liveRow);
               baseRow++;
               liveRow++;
               continue;
            }

            // A fold line shows as one line, wrapped as a whole (its first
            // row carries the wrap count; the rows folded away show none).
            // It is compared when the two sides' fold lines hold a pair of
            // mirrored folds (which can span different rows, with a change
            // inside), with any padding below its last row, where Ace shows
            // a folded row's widget; folded on one side only, the rows are
            // passed over.
            var paired = baseFold && liveFold &&
                         baseFold.start.row === baseRow && liveFold.start.row === liveRow &&
                         foldLinesPaired(baseFold, liveFold);
            if (paired) {
               pad(baseRow, liveRow, baseFold.end.row, liveFold.end.row);
               baseRow = baseFold.end.row + 1;
               liveRow = liveFold.end.row + 1;
            } else {
               baseRow++;
               liveRow++;
            }
         }
      };

      this.chunks.forEach(function(chunk) {
         compareUpTo(chunk.old.start.row, chunk.new.start.row);
         // (a fold line can run on past a change within it)
         baseRow = Math.max(baseRow, chunk.old.end.row);
         liveRow = Math.max(liveRow, chunk.new.end.row);
      });
      compareUpTo(this.sessionA.getLength(), this.sessionB.getLength());
   };

   // Ace's alignment of the changes: where a change starts or ends lower
   // on one side than the other, the other is padded up to it.
   this.$padChanges = function() {
      var self = this;
      this.chunks.forEach(function(ch) {
         self.$padBoundary(ch.old.start, ch.new.start);
         self.$padBoundary(ch.old.end, ch.new.end);
      });
   };

   this.$padBoundary = function(oldPos, newPos) {
      var diff1 = this.$screenRow(oldPos, this.sessionA);
      var diff2 = this.$screenRow(newPos, this.sessionB);
      if (diff1 < diff2) {
         this.$addWidget(this.sessionA, {
            rowCount: diff2 - diff1,
            rowsAbove: oldPos.row === 0 ? diff2 - diff1 : 0,
            row: oldPos.row === 0 ? 0 : oldPos.row - 1
         });
      } else if (diff1 > diff2) {
         this.$addWidget(this.sessionB, {
            rowCount: diff1 - diff2,
            rowsAbove: newPos.row === 0 ? diff1 - diff2 : 0,
            row: newPos.row === 0 ? 0 : newPos.row - 1
         });
      }
   };

   // Ace's version applies a fixed set of editor options to both sides (no
   // active-line highlight, its custom scrollbar, and so on); the live editor
   // is RStudio's to configure, and the base editor was set up to match it.
   this.$setupModels = function(diffModel) {
      this.setProvider(diffModel.diffProvider || { compute: function() { return []; } });
      this.showSideA = true;
      this.editorA = diffModel.editorA;
      this.editorB = diffModel.editorB;
      this.setDiffSession({
         sessionA: this.editorA.session,
         sessionB: this.editorB.session,
         chunks: []
      });
   };

   // Scrollbar change zones need Ace's custom scrollbar, which RStudio does
   // not use.
   this.setupScrollbars = function() {};
   this.updateScrollBarDecorators = function() {};

   // The live editor's gutter is decorated by the GitDiffGutter already, and
   // the base side's highlighted lines speak for themselves.
   this.addGutterDecorators = function() {};

   // The diff arrives from the gutter (see setChunks); Ace's recompute on
   // every keystroke is not wanted on top of it.
   this.onInput = function() {};
   this.scheduleOnInput = function() {};

   // Ace's search-highlight sync assumes the other session has been through
   // a selection change already, which the base editor may not have.
   this.searchHighlight = function(selection) {
      if (!selection.session.$searchHighlight)
         return;
      SplitDiffView.prototype.searchHighlight.call(this, selection);
   };

   // Install Ace's widget support once. Alignment plans start without the
   // old padding, while the live widgets and caches stay intact until apply.
   this.$initWidgets = function(editor) {
      var session = editor.session;
      if (!session.widgetManager) {
         var LineWidgets = require("ace/line_widgets").LineWidgets;
         session.widgetManager = new LineWidgets(session);
         session.widgetManager.attach(editor);
      }

      if (!session.lineWidgets)
         session.lineWidgets = [];
   };

   this.$addWidget = function(session, w) {
      var existing = session.lineWidgets[w.row];
      if (existing) {
         if (!isPadding(existing)) {
            // The row holds another widget (chunk output), and Ace shows
            // one per row. The part of the padding meant below the line
            // goes above the next line instead, right below that widget;
            // the part meant above the line goes below the line before,
            // the same place. Neither moves onto another widget's row (nor
            // above the first line, or below the last) -- but for the
            // gutter's peek, which takes the rows on as its own until the
            // next alignment, as it does where padding cannot move off its
            // row: the action bar of a deletion, between chunk output and
            // the padding for the removed lines, say (see peekRow in
            // git_diff_gutter.js). Chunk output, whose height RStudio keeps
            // track of, is left alone.
            var above = w.rowsAbove || 0;
            var below = w.rowCount - above;
            var isPeek = this.$isPeek(existing);
            var lentAbove = 0;
            var lentBelow = 0;
            if (below > 0 && this.$canPad(session, w.row + 1, existing))
               this.$addWidget(session, { rowCount: below, rowsAbove: below, row: w.row + 1 });
            else if (below > 0 && isPeek)
               lentBelow = below;
            if (above > 0 && this.$canPad(session, w.row - 1, existing))
               this.$addWidget(session, { rowCount: above, rowsAbove: 0, row: w.row - 1 });
            else if (above > 0 && isPeek)
               lentAbove = above;

            if (lentAbove > 0 || lentBelow > 0) {
               lendRows(existing, lentAbove, lentBelow);
               session.$resetRowCache(w.row);
            }
            return;
         }

         // two paddings can land on one row (a change's start and end, as
         // an addition has an empty range on the base side; a widget's and
         // a change's); they add up, above the line and below it alike
         w.rowsAbove += existing.rowsAbove;
         w.rowCount += existing.rowCount;
      }

      w.gitDiffPadding = true;
      w.session = session;
      session.lineWidgets[w.row] = w;

      // Padding within a fold is hidden, or on its last row stands at its
      // first row instead where that is free, as Ace's fold handling has
      // it (updateOnFold in line_widgets.js) -- but for the padding alone:
      // run for the whole fold again, Ace's would hide the widget it has
      // already stood at the fold's first row (a folded change's action
      // bar, say), which is then on both of the rows it checks.
      var fold = session.getFoldAt(w.row, 0);
      var firstRow = w.row;
      if (fold && w.row > fold.start.row && w.row === fold.end.row && !session.lineWidgets[fold.start.row]) {
         session.lineWidgets[fold.start.row] = w;
         firstRow = fold.start.row;
      } else if (fold && (w.row > fold.start.row || w.row === fold.end.row)) {
         w.hidden = true;
      }
      session.$resetRowCache(firstRow);
   };

   this.$isPeek = function(widget) {
      return widget != null && this.gutter.peek != null && widget === this.gutter.peek.widget;
   };

   // Whether padding moved off a widget's row can go on another: one that
   // takes padding (see padFreeRow), or holds the gutter's peek -- unless
   // the padding is moving off the peek. Ace has a widget at the end of a
   // fold stand at the fold's start too, and the padding would go back and
   // forth between the two.
   this.$canPad = function(session, row, from) {
      if (padFreeRow(session, row))
         return true;

      return !this.$isPeek(from) &&
         session.lineWidgets != null && this.$isPeek(session.lineWidgets[row]);
   };

   // Takes the padding out of a session's line widgets. A widget added on
   // top of a padding chains to it ($oldWidget), and a fold ending on its
   // row aliases it at the fold's start; it is unlinked wherever found.
   // Padding lent to a widget (see $addWidget) is given back.
   this.$removeLineWidgets = function(session) {
      var widgets = session.lineWidgets;
      if (!widgets)
         return;

      var removed = false;
      for (var i = 0; i < widgets.length; i++) {
         var w = widgets[i];
         if (isPadding(w)) {
            widgets[i] = w.$oldWidget;
            w = widgets[i];
            removed = true;
         }

         if (w && w.gitDiffLentRows) {
            returnRows(w);
            removed = true;
         }

         while (w && w.$oldWidget) {
            if (isPadding(w.$oldWidget)) {
               w.$oldWidget = w.$oldWidget.$oldWidget;
               removed = true;
            } else {
               w = w.$oldWidget;
            }
         }
      }

      if (!removed)
         return;

      session.$resetRowCache(0);
      var aligning = this.$aligning;
      this.$aligning = true;
      try {
         session._signal("changeFold", { data: { start: { row: 0 } } });
      } finally {
         this.$aligning = aligning;
      }
   };

   // Ace's change highlighter stripes the rows of every line widget in a
   // session as alignment padding, not only ours: chunk output hides the
   // stripes under its own background, but a multi-line Assistant suggestion
   // has none. For the duration of a draw, a foreign widget on a row being
   // drawn (the only rows the highlighter looks at) is stood in for by a
   // hidden copy of the same height, which keeps its rows where they are
   // and has the highlighter pass it over.
   this.$restrictStripes = function(marker) {
      var update = marker.update;
      marker.update = function(html, markerLayer, session, config) {
         var widgets = session.lineWidgets;
         var swapped = widgets && foreignWidgetsHidden(widgets, config.firstRow, config.lastRow);
         if (swapped)
            session.lineWidgets = swapped;

         try {
            update.call(marker, html, markerLayer, session, config);
         } finally {
            session.lineWidgets = widgets;
         }
      };
   };

   // Ace's detach also restores the options it had forced (none here) and
   // collapses the selection in both editors, which the live one should keep.
   this.detach = function() {
      this.editorA.renderer.off("beforeRender", this.realign);
      this.editorB.renderer.off("beforeRender", this.realign);
      this.$detachEventHandlers();
      this.$removeLineWidgets(this.sessionA);
      this.$removeLineWidgets(this.sessionB);
   };

   // ---- Driven by the gutter ---------------------------------------------

   // The base lines as the gutter split them (null while there is no base:
   // not fetched yet, not fetchable, or none to fetch); the base session
   // shows them verbatim so that chunk rows line up.
   this.setBaseLines = function(lines) {
      var session = this.baseEditor.session;
      var text = lines ? lines.join("\n") : "";

      // Without a base (none yet, none at all, or one that could not be
      // re-fetched) the base pane has nothing to scroll: Ace clamps its
      // offset to the top and its scroll sync would take the document
      // there too, so the sync is off until a base is back, when the base
      // joins the document again (see syncInitialScroll).
      this.hasBase = lines != null;
      if (!this.hasBase) {
         this.$syncScroll = false;
         this.scrollSynced = false;
      }

      if (session.getValue() !== text) {
         this.baseChanged = true;
         this.baseRowsReplaced = true;

         // Replacing the text removes the base's folds, which Ace's fold
         // sync would carry over to their live counterparts; the document
         // keeps its folds, and the base gets them back once the diff
         // against the new base is in (see mirrorFolds).
         this.unlinkFolds();
         this.$syncingFold = true;
         try {
            session.setValue(text);
         } finally {
            this.$syncingFold = false;
         }
         this.foldsStale = true;
      }

      if (this.hasBase)
         this.$syncScroll = true;
      this.baseEditor.renderer.theme = this.liveEditor.renderer.theme;
   };

   // Whether the document is known to have no staged or committed version,
   // as opposed to a base that is not (yet) at hand: only then does the
   // pane say so, rather than sit empty.
   this.setUntracked = function(untracked) {
      this.emptyEl.textContent = untracked ? this.strings.noBase : "";
      this.emptyEl.style.display = untracked ? "" : "none";
   };

   // Whitespace-insensitive diffs were computed on lines with their
   // whitespace stripped, so their character ranges do not fit the text and
   // only the line ranges are kept.
   this.setChunks = function(chunks, ignoreWhitespace) {
      if (ignoreWhitespace) {
         chunks = chunks.map(function(chunk) {
            return { old: chunk.old, new: chunk.new };
         });
      }

      this.diffSession.chunks = this.chunks = chunks;
      this.ignoreWhitespace = !!ignoreWhitespace;

      // (an empty base has nothing to fold; the folds wait for one)
      if (this.foldsStale && this.hasBase) {
         this.foldsStale = false;
         this.mirrorFolds();
      }

      this.align();
      this.editorA.renderer.updateBackMarkers();
      this.editorB.renderer.updateBackMarkers();

      // the outline of the cursor line's counterpart was mapped through the
      // previous chunks (an edit above the cursor moves the line, not the
      // cursor); Ace redoes it only on a selection change, so it is redone
      // here from the pane holding the cursor
      this.selectionRangeA = null;
      this.selectionRangeB = null;
      this.syncSelect((this.baseFocusedLast ? this.editorA : this.editorB).selection);

      this.syncFont();
      this.syncInitialScroll();
   };

   this.resize = function() {
      this.baseEditor.resize();
      this.syncFont();
      this.syncInitialScroll();
   };

   this.isFocused = function() {
      return this.baseEditor.isFocused();
   };

   this.focus = function() {
      this.baseEditor.focus();
   };

   // Scrolls the base cursor into view (the document follows, the two
   // being kept in step), as the document's own cursor is when focus
   // returns to it.
   this.ensureCursorVisible = function() {
      this.baseEditor.renderer.scrollCursorIntoView(null, 0.5);
   };

   // Runs the handler whenever the base editor takes focus, so that the
   // owning document can be made current and its base re-fetched, as when
   // the live editor is clicked into.
   this.onFocus = function(handler) {
      this.focusHandlers.push(handler);
   };

   this.onBaseFocus = function() {
      this.baseFocusedLast = true;
      this.focusHandlers.forEach(function(handler) {
         handler();
      });
   };

   this.onLiveFocus = function() {
      this.baseFocusedLast = false;
   };

   // (see $keepLiveView)
   this.onLiveChange = function() {
      this.liveEdited = true;
   };

   // Whether the base pane, rather than the document, held the cursor last.
   // The gutter's cursor-driven commands go by this rather than by focus at
   // the time: a command chosen from a menu with the mouse has taken focus
   // to the menu (BaseMenuBar gives it back only for keyboard activation).
   this.heldFocusLast = function() {
      return this.baseFocusedLast;
   };

   // The base cursor's row, for the gutter's cursor-driven commands when the
   // base pane holds the cursor.
   this.baseCursorRow = function() {
      return this.baseEditor.getCursorPosition().row;
   };

   // Runs a pending realignment now rather than on the next render, for a
   // scroll about to be worked out from the aligned rows (see goToChange in
   // git_diff_gutter.js).
   this.realignNow = function() {
      if (this.realignPending && !this.disposed)
         this.realign();
   };

   this.goToBaseRow = function(row) {
      this.baseEditor.gotoLine(row + 1, 0, true);
   };

   // Where a line of the live editor sits in its view, to keep it there: the
   // cursor's line, when any of it shows, or else the first line that does.
   // A view inside a line widget that stays after the close (chunk output,
   // not padding or the action bar) keeps that widget's line where it was.
   // A view that is all padding keeps the line below it at its bottom edge,
   // or, with no line below, the last line at its top. The rows are those of
   // the layout given (see align), or else of the document as it is.
   this.$liveViewAnchor = function(layout) {
      var renderer = this.liveEditor.renderer;
      var session = layout || this.liveEditor.session;
      var lineHeight = renderer.layerConfig.lineHeight;
      var height = renderer.$size.scrollerHeight;

      // a view closed before its first render has nothing laid out to keep
      if (!(lineHeight > 0 && height > 0))
         return null;

      var top = session.getScrollTop();
      var offsetOf = function(row) {
         return session.documentToScreenRow(row, 0) * lineHeight - top;
      };
      var shows = function(row) {
         var lastScreenRow = session.documentToScreenRow(row, session.getLine(row).length);
         return offsetOf(row) < height && (lastScreenRow + 1) * lineHeight - top > 0;
      };

      var row = this.liveEditor.getCursorPosition().row;
      if (shows(row))
         return { row: row, offset: offsetOf(row) };

      var first = session.screenToDocumentRow(Math.floor(Math.max(top, 0) / lineHeight), 0);
      var candidate = first;
      for (; candidate < session.getLength() && offsetOf(candidate) < height; candidate++) {
         if (shows(candidate))
            return { row: candidate, offset: offsetOf(candidate) };
         candidate = session.getRowFoldEnd(candidate);
      }

      // (in a planned layout the action bar is a copy, and has often closed
      // since; it is known there by the rows it borrowed, as only it borrows)
      var widget = session.lineWidgets && session.lineWidgets[first];
      if (widget && !isPadding(widget) && !this.$isPeek(widget) && !widget.gitDiffLentRows)
         return { row: first, offset: offsetOf(first) };

      if (candidate < session.getLength())
         return { row: candidate, offset: Math.max(height - lineHeight, 0) };
      return { row: session.getLength() - 1, offset: 0 };
   };

   // Taking the padding out leaves the scroll offset as it was, which with
   // fewer rows above lands somewhere else (at the end of the document,
   // after a large deletion); the anchored line is put back where it was.
   this.$restoreLiveView = function(anchor) {
      if (!anchor)
         return;

      var session = this.liveEditor.session;
      var lineHeight = this.liveEditor.renderer.layerConfig.lineHeight;
      var top = session.documentToScreenRow(anchor.row, 0) * lineHeight - anchor.offset;
      session.setScrollTop(Math.max(top, 0));
   };

   this.dispose = function() {
      var anchor = this.$liveViewAnchor();
      this.disposed = true;
      this.alignedLive = null;
      this.gutter.setSplitView(null);
      this.detachLiveHandlers();
      this.$untrackFoldOperations.forEach(function(restore) {
         restore();
      });
      this.unlinkFolds();

      // unhooks both editors and restores the live one; the base editor is
      // ours to destroy (destroy() would take the live one with it)
      this.detach();
      this.$restoreLiveView(anchor);
      this.baseEditor.destroy();

      var editorEl = this.baseEditor.container;
      if (editorEl.parentNode)
         editorEl.parentNode.removeChild(editorEl);
      if (this.emptyEl.parentNode)
         this.emptyEl.parentNode.removeChild(this.emptyEl);
   };

}).call(GitDiffSplitView.prototype);

exports.GitDiffSplitView = GitDiffSplitView;

});
