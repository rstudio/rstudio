/*
 * comment_highlight.js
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

// A small subset of Markdown for comments: **bold** (or __bold__) and
// *italic* (or _italic_), nested or combined (***both***). A span never
// crosses a line, and nothing is styled inside a `code span`.
//
// A highlight rule opts a comment's text in by marking its token 'markdown'.
// The styling is only drawn (see mixins/comment_styles): the token itself
// stays whole.
//
// The rules are stricter than CommonMark's, because comments are mostly not
// Markdown, and often hold code. A delimiter only opens at the start of a
// word or of something quoted or bracketed, and only closes at the end of
// one (see parse). So 'a*b*c', '2 * 3 * 4', 'snake_case', '*.R', 'x[*, 1]'
// and paste0("*", x, "*") are all left alone, as are names written with
// underscores at their ends: '_R_CHECK_FORCE_SUGGESTS_', '__init__.py'.
define("mode/comment_highlight", ["require", "exports", "module"], function(require, exports, module)
{
  var Range = require("ace/range").Range;

  var BOLD = 1;
  var ITALIC = 2;

  var OPEN = 1;
  var CLOSE = 2;

  var reSpace = /\s/;
  // a combining mark is part of the letter before it
  var word = "[\\p{L}\\p{N}\\p{M}]";
  var reWord = new RegExp(word, "u");

  // a name written with underscores at its ends: words joined by underscores
  // ('_R_CHECK_FORCE_SUGGESTS_', '__my_var__'), or the stem of a file's name
  // ('__init__.py', '__my_module-v2__.py'). '__main__' by itself can't be
  // told from bold text, and is bold.
  var reName = new RegExp(
    "_+(?:" +
      word + "+(?:_+" + word + "+)+_+(?!" + word + "|_)" +
      "|" +
      "[^\\s*`/]*[^\\s_*`/]_+(?=\\." + word + ")" +
    ")",
    "uy"
  );

  // what may come before an opening delimiter (besides whitespace, or
  // another opening delimiter), and what may come after one (besides a word
  // or another delimiter)
  var beforeOpen = "([{";
  var afterOpen = "`\"'([{";

  function isSpace(ch)
  {
    return ch != null && reSpace.test(ch);
  }

  function isWord(ch)
  {
    return ch != null && reWord.test(ch);
  }

  function isDelimiter(ch)
  {
    return ch === "*" || ch === "_";
  }

  function flagNamed(name)
  {
    if (name === "bold")
      return BOLD;
    else if (name === "italic")
      return ITALIC;

    throw new Error("unknown comment style '" + name + "'");
  }

  // Closes as much of a delimiter run as the open delimiters allow, innermost
  // first. Returns how many of the run's characters were used.
  function closeRun(text, start, length, openers, spans)
  {
    var position = start;
    var remaining = length;

    while (remaining > 0)
    {
      // a run of 3 is two delimiters, and pairs with a run of any length;
      // otherwise the lengths have to agree ('*' can't close '**')
      var index = openers.length - 1;
      for (; index >= 0; index--)
      {
        var opener = openers[index];
        if (opener.ch !== text[start])
          continue;

        if (opener.end - opener.start === remaining ||
            opener.end - opener.start === 3 ||
            remaining === 3)
        {
          break;
        }
      }

      if (index < 0)
        break;

      // delimiters opened after this one were never closed, so they're text
      opener = openers[index];
      openers.length = index + 1;

      // both runs give up characters from the end nearer the content, which
      // for a pair of 3 puts bold inside italic, as in CommonMark
      var count = Math.min(opener.end - opener.start, remaining);
      var inner = count === 3 ? 2 : count;

      spans.push({
        flag: inner === 2 ? BOLD : ITALIC,
        openStart: opener.end - inner,
        openEnd: opener.end,
        closeStart: position,
        closeEnd: position + inner
      });

      if (count === 3)
      {
        spans.push({
          flag: ITALIC,
          openStart: opener.end - 3,
          openEnd: opener.end - 2,
          closeStart: position + 2,
          closeEnd: position + 3
        });
      }

      opener.end -= count;
      if (opener.end === opener.start)
        openers.pop();

      position += count;
      remaining -= count;
    }

    return length - remaining;
  }

  // Finds the styled spans in a piece of text. Returns the spans (each with
  // its flag and where its opening and closing delimiters are) along with,
  // for each character, the styles in effect ('styles', a set of flags) and
  // whether it is part of a delimiter ('markers': 0, OPEN or CLOSE).
  function parse(text)
  {
    var spans = [];
    var openers = [];
    var index = 0;

    // where the last delimiter run ended, and what it turned out to be
    var lastEnd = -1;
    var lastRole = 0;

    while (index < text.length)
    {
      var ch = text[index];
      if (ch !== "`" && ch !== "*" && ch !== "_")
      {
        index++;
        continue;
      }

      // a name is text, all of it: none of its underscores is a delimiter
      if (ch === "_" && !isWord(text[index - 1]))
      {
        reName.lastIndex = index;
        var name = reName.exec(text);
        if (name != null)
        {
          index += name[0].length;

          // a delimiter right after the name can close, as after any word
          lastEnd = index;
          lastRole = CLOSE;
          continue;
        }
      }

      var end = index + 1;
      while (text[end] === ch)
        end++;

      if (ch === "`")
      {
        // skip a code span whole; it closes at the next run of as many
        // backticks. An unclosed run is just backticks.
        var close = end;
        while (close !== -1)
        {
          close = text.indexOf("`", close);
          if (close === -1)
            break;

          var closeEnd = close + 1;
          while (text[closeEnd] === "`")
            closeEnd++;

          if (closeEnd - close === end - index)
          {
            end = closeEnd;
            break;
          }

          close = closeEnd;
        }

        index = end;
        continue;
      }

      var length = end - index;
      var role = 0;

      if (length <= 3)
      {
        var prev = text[index - 1];
        var next = text[end];

        // a delimiter of the other kind only counts as a neighbor if it is
        // doing the same job: '_' in 'map_*' is a letter, so '*' can't close
        var afterRole = index === lastEnd ? lastRole : 0;

        var canOpen =
          (prev == null || isSpace(prev) || beforeOpen.indexOf(prev) !== -1 || afterRole === OPEN) &&
          (isWord(next) || isDelimiter(next) || (next != null && afterOpen.indexOf(next) !== -1));

        var canClose =
          prev != null &&
          !isSpace(prev) &&
          beforeOpen.indexOf(prev) === -1 &&
          (!isDelimiter(prev) || afterRole === CLOSE) &&
          !isWord(next);

        if (canClose && closeRun(text, index, length, openers, spans) > 0)
        {
          role = CLOSE;
        }
        else if (canOpen)
        {
          openers.push({ ch: ch, start: index, end: end });
          role = OPEN;
        }
      }

      lastEnd = end;
      lastRole = role;
      index = end;
    }

    var styles = new Array(text.length).fill(0);
    var markers = new Array(text.length).fill(0);

    for (var i = 0; i < spans.length; i++)
    {
      var span = spans[i];
      for (var j = span.openEnd; j < span.closeStart; j++)
        styles[j] |= span.flag;

      for (j = span.openStart; j < span.openEnd; j++)
        markers[j] = OPEN;

      for (j = span.closeStart; j < span.closeEnd; j++)
        markers[j] = CLOSE;
    }

    return { spans: spans, styles: styles, markers: markers };
  }

  // For each '/' in a piece of text, whether it ends a block comment ('*/').
  function blockEnds(text)
  {
    var result = [];
    for (var i = text.indexOf("/"); i !== -1; i = text.indexOf("/", i + 1))
      result.push(text[i - 1] === "*");

    return result;
  }

  // The characters a reader sees as text (not delimiters, not whitespace),
  // each with its style: what an edit of the delimiters must leave as it
  // intends, and nothing else.
  function visible(text, parsed)
  {
    var result = [];
    for (var i = 0; i < text.length; i++)
    {
      if (parsed.markers[i] === 0 && !isSpace(text[i]))
        result.push({ ch: text[i], style: parsed.styles[i], index: i });
    }

    return result;
  }

  // Toggles a style on the part of a comment between two offsets: off if all
  // the text there has it already, on otherwise. 'comment' runs from its '#'
  // to the end of the line. Returns null if this isn't a selection of comment
  // text; otherwise the new text and where the same characters are in it.
  //
  // Only delimiters of the toggled style are added or removed, so other
  // markup on the line is left as written. Some requests can't be met that
  // way (say, a span that would have to overlap one of the other style
  // without nesting); the result is checked by parsing it again, and the
  // comment is returned unchanged if it doesn't say what was asked for.
  function toggle(comment, start, end, name)
  {
    var flag = flagNamed(name);

    // a span of this style next to the selection is across a delimiter of the
    // other style when it can't be joined, as with 'two' in '**one** _two
    // three_'; the selection then gets a span of its own
    var result = toggleSpans(comment, start, end, flag, true);
    if (result != null && result.text === comment)
      result = toggleSpans(comment, start, end, flag, false);

    return result;
  }

  // 'join' is whether a new span takes in the spans of its style that are
  // next to the selection (see below).
  function toggleSpans(comment, start, end, flag, join)
  {
    var parsed = parse(comment);
    var markers = parsed.markers;

    // a selection reaching back to (or before) the '#' is a selection of the
    // line, not of some words in the comment
    var prefix = /^#*/.exec(comment)[0].length;
    if (start < prefix)
      return null;

    var unchanged = { text: comment, start: start, end: end };

    // work on the text within the selection: drop whitespace at its ends, and
    // delimiters that were selected along with the text next to them
    while (start < end && (isSpace(comment[start]) || markers[start] !== 0))
      start++;

    while (end > start && (isSpace(comment[end - 1]) || markers[end - 1] !== 0))
      end--;

    if (start === end)
      return null;

    // a delimiter can't open or close inside a word, so take whole words
    while (start > prefix && isWord(comment[start - 1]) && isWord(comment[start]))
      start--;

    while (end < comment.length && isWord(comment[end - 1]) && isWord(comment[end]))
      end++;

    var expected = visible(comment, parsed);
    var first = -1;
    var last = -1;
    var styled = true;

    for (var i = 0; i < expected.length; i++)
    {
      if (expected[i].index < start || expected[i].index >= end)
        continue;

      if (first === -1)
        first = i;

      last = i;
      styled = styled && (expected[i].style & flag) !== 0;
    }

    if (first === -1)
      return null;

    for (i = first; i <= last; i++)
    {
      if (styled)
        expected[i].style &= ~flag;
      else
        expected[i].style |= flag;
    }

    // the spans of this style that the selection overlaps. When adding the
    // style, a span with only whitespace and delimiters between it and the
    // selection counts too, so that the result is one span rather than two
    // side by side.
    var low = start;
    var high = end;

    if (!styled && join)
    {
      while (low > prefix && (isSpace(comment[low - 1]) || markers[low - 1] !== 0))
        low--;

      while (high < comment.length && (isSpace(comment[high]) || markers[high] !== 0))
        high++;
    }

    var spans = [];
    for (i = 0; i < parsed.spans.length; i++)
    {
      var span = parsed.spans[i];
      if (span.flag === flag && span.openStart < high && span.closeEnd > low)
        spans.push(span);
    }

    // each edit replaces 'remove' characters at 'index' with 'insert'
    var edits = [];

    if (styled)
    {
      // cut the selection out of each span: a delimiter is dropped if no text
      // is left on its side of the selection, and otherwise one is added to
      // end (or restart) the span next to the text that keeps the style
      for (i = 0; i < spans.length; i++)
      {
        span = spans[i];
        var marker = comment.substring(span.openStart, span.openEnd);

        var left = Math.max(start, span.openEnd);
        while (left > span.openEnd && (isSpace(comment[left - 1]) || markers[left - 1] === OPEN))
          left--;

        if (left > span.openEnd)
          edits.push({ index: left, remove: 0, insert: marker });
        else
          edits.push({ index: span.openStart, remove: marker.length, insert: "" });

        var right = Math.min(end, span.closeStart);
        while (right < span.closeStart && (isSpace(comment[right]) || markers[right] === CLOSE))
          right++;

        if (right < span.closeStart)
          edits.push({ index: right, remove: 0, insert: marker });
        else
          edits.push({ index: span.closeStart, remove: marker.length, insert: "" });
      }
    }
    else
    {
      // one span over the selection and the spans it touches: keep the
      // delimiters of a span that reaches past the selection, and drop the rest
      var leftSpan = null;
      var rightSpan = null;

      for (i = 0; i < spans.length; i++)
      {
        if (spans[i].openEnd <= start)
          leftSpan = spans[i];

        if (spans[i].closeStart >= end)
          rightSpan = spans[i];
      }

      // a new span that closes before a '/' is written with underscores:
      // '**path**/to' would hold a '*/' (see below)
      marker = flag === BOLD ? "**" : "*";
      if (leftSpan != null)
        marker = comment.substring(leftSpan.openStart, leftSpan.openEnd);
      else if (rightSpan != null)
        marker = comment.substring(rightSpan.openStart, rightSpan.openEnd);
      else if (comment[end] === "/")
        marker = flag === BOLD ? "__" : "_";

      if (leftSpan == null)
        edits.push({ index: start, remove: 0, insert: marker });

      // '__' doesn't close '**'
      var closes = rightSpan != null &&
        comment.substring(rightSpan.closeStart, rightSpan.closeEnd) === marker;

      for (i = 0; i < spans.length; i++)
      {
        span = spans[i];
        if (span !== leftSpan)
          edits.push({ index: span.openStart, remove: span.openEnd - span.openStart, insert: "" });

        if (span !== rightSpan)
          edits.push({ index: span.closeStart, remove: span.closeEnd - span.closeStart, insert: "" });
        else if (!closes)
          edits.push({ index: span.closeStart, remove: span.closeEnd - span.closeStart, insert: marker });
      }

      if (rightSpan == null)
        edits.push({ index: end, remove: 0, insert: marker });
    }

    edits.sort(function(lhs, rhs) {
      return lhs.index - rhs.index;
    });

    var text = "";
    var offset = 0;

    // 'shifts[i]' is how far the character at i moves
    var shifts = new Array(comment.length + 1).fill(0);
    var shift = 0;

    for (i = 0; i < edits.length; i++)
    {
      var edit = edits[i];
      if (edit.index < offset)
        return unchanged;

      shifts.fill(shift, offset, edit.index);
      shift += edit.insert.length - edit.remove;

      text += comment.substring(offset, edit.index) + edit.insert;
      offset = edit.index + edit.remove;
    }

    shifts.fill(shift, offset);
    text += comment.substring(offset);

    // R code in a C++ file sits in a block comment ('/*** R'), which ends
    // at the first '*/': none may be added, and none taken away. The edits
    // leave each '/' where it is among the others.
    var endsBefore = blockEnds(comment);
    var endsAfter = blockEnds(text);
    for (i = 0; i < endsAfter.length; i++)
    {
      if (endsAfter[i] !== endsBefore[i])
        return unchanged;
    }

    var actual = visible(text, parse(text));
    if (actual.length !== expected.length)
      return unchanged;

    for (i = 0; i < actual.length; i++)
    {
      if (actual[i].ch !== expected[i].ch || actual[i].style !== expected[i].style)
        return unchanged;
    }

    // select the text that was toggled, without its delimiters, so that
    // toggling again puts things back
    var from = expected[first].index;
    var to = expected[last].index;

    return {
      text: text,
      start: from + shifts[from],
      end: to + shifts[to] + 1
    };
  }

  // The column at which a row's comment starts, or -1 if the row has no
  // comment that takes Markdown. The highlight rule that matched a comment
  // says whether it does, by marking its tokens (see styled); the first of
  // them starts at the comment's '#'.
  function commentColumn(session, row)
  {
    // a row's tokens depend on the state the row above ends in, which the
    // background tokenizer may not have got to yet
    session.$tokenizeAbove(row);

    var tokens = session.getTokens(row);
    var column = 0;

    for (var i = 0; i < tokens.length; i++)
    {
      if (tokens[i].markdown)
        return column;

      // a preview shown within the row (a next edit suggestion) is among
      // its tokens, but is not text in the document
      if (!tokens[i].synthetic)
        column += tokens[i].value.length;
    }

    return -1;
  }

  // Tokens for comment text: 'type' for plain text, with '.md_bold' and
  // '.md_italic' appended for styled text, and 'type.md_marker' for the
  // delimiters.
  exports.tokenize = function(value, type)
  {
    // the common case: nothing here could be a delimiter
    if (value.indexOf("*") === -1 && value.indexOf("_") === -1)
      return value.length > 0 ? [{ type: type, value: value }] : [];

    var parsed = parse(value);
    var tokens = [];
    var start = 0;

    for (var i = 1; i <= value.length; i++)
    {
      var marker = parsed.markers[start] !== 0;
      if (i < value.length &&
          marker === (parsed.markers[i] !== 0) &&
          (marker || parsed.styles[i] === parsed.styles[start]))
      {
        continue;
      }

      var styled = type;
      if (marker)
      {
        styled += ".md_marker";
      }
      else
      {
        if ((parsed.styles[start] & BOLD) !== 0)
          styled += ".md_bold";

        if ((parsed.styles[start] & ITALIC) !== 0)
          styled += ".md_italic";
      }

      tokens.push({ type: styled, value: value.substring(start, i) });
      start = i;
    }

    return tokens;
  };

  // The pieces to draw for a token a highlight rule marked 'markdown': those
  // tokenize() makes of it, with the '#'s that start a comment drawn apart
  // from its text (see 'ace_md_hash' in themeStyles.css).
  function pieces(token)
  {
    var result = exports.tokenize(token.value, token.type);

    var hashes = /^#*/.exec(token.value)[0];
    if (hashes.length === 0)
      return result;

    // Nothing before the '#'s can open a span, so the first piece is plain
    // comment and holds them all.
    var first = result[0];
    var rest = first.value.substring(hashes.length);
    var split = [{ type: token.type + ".md_hash", value: hashes }];
    if (rest.length > 0)
      split.push({ type: first.type, value: rest });

    return split.concat(result.slice(1));
  }

  // The tokens to draw for a row: the row's own, but with each token that a
  // highlight rule marked 'markdown' (a plain comment, or part of one)
  // replaced by the pieces made of it.
  exports.styled = function(tokens)
  {
    var result = tokens;

    for (var i = 0; i < tokens.length; i++)
    {
      var token = tokens[i];
      if (token.markdown)
      {
        if (result === tokens)
          result = tokens.slice(0, i);

        result = result.concat(pieces(token));
      }
      else if (result !== tokens)
      {
        result.push(token);
      }
    }

    return result;
  };

  exports.toggle = toggle;

  // The comment that the editor's selection is on the line of (where it is,
  // and its text), with the selection as offsets into that text; null if
  // there is no selection within a single line, or no comment on that line.
  function selectedComment(editor)
  {
    if (editor.getReadOnly() || editor.inMultiSelectMode)
      return null;

    var selection = editor.getSelectionRange();
    if (selection.isEmpty() || selection.isMultiLine())
      return null;

    var row = selection.start.row;
    var column = commentColumn(editor.getSession(), row);
    if (column === -1)
      return null;

    return {
      row: row,
      column: column,
      text: editor.getSession().getLine(row).substring(column),
      start: selection.start.column - column,
      end: selection.end.column - column
    };
  }

  // Whether the editor's selection is some text within a single comment,
  // which is what toggleSelection() works on.
  exports.canToggleSelection = function(editor)
  {
    var selected = selectedComment(editor);
    return selected != null &&
           toggle(selected.text, selected.start, selected.end, "bold") != null;
  };

  // Toggles a style ("bold" or "italic") on the editor's selection, if that
  // is some text within a single comment. Returns whether it was; if not, the
  // document is untouched.
  exports.toggleSelection = function(editor, name)
  {
    var selected = selectedComment(editor);
    if (selected == null)
      return false;

    var session = editor.getSession();
    var row = selected.row;
    var column = selected.column;
    var comment = selected.text;

    var result = toggle(comment, selected.start, selected.end, name);
    if (result == null)
      return false;

    // replace only what changed, so that anchors elsewhere on the line
    // (markers, other cursors) stay where they are
    var text = result.text;
    var head = 0;
    while (head < comment.length && head < text.length && comment[head] === text[head])
      head++;

    var tail = 0;
    while (tail < comment.length - head &&
           tail < text.length - head &&
           comment[comment.length - 1 - tail] === text[text.length - 1 - tail])
    {
      tail++;
    }

    var backwards = editor.selection.isBackwards();

    if (text !== comment)
    {
      session.replace(
        new Range(row, column + head, row, column + comment.length - tail),
        text.substring(head, text.length - tail)
      );
    }

    editor.selection.setSelectionRange(
      new Range(row, column + result.start, row, column + result.end),
      backwards
    );

    return true;
  };
});
