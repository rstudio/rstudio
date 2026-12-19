/*
 * AceBackgroundHighlighter.java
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
package org.rstudio.studio.client.workbench.views.source.editors.text.ace;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.rstudio.core.client.JsVector;
import org.rstudio.core.client.JsVectorInteger;
import org.rstudio.core.client.ListUtil;
import org.rstudio.core.client.StringUtil;
import org.rstudio.core.client.regex.Match;
import org.rstudio.core.client.regex.Pattern;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;
import org.rstudio.studio.client.workbench.views.source.editors.text.AceEditor;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.DocumentChangedEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.events.EditorModeChangedEvent;

import com.google.gwt.core.client.JavaScriptObject;
import com.google.gwt.event.logical.shared.ValueChangeEvent;
import com.google.gwt.event.logical.shared.ValueChangeHandler;
import com.google.gwt.event.shared.HandlerRegistration;
import com.google.gwt.user.client.Timer;
import com.google.inject.Inject;

public class AceBackgroundHighlighter
      implements EditorModeChangedEvent.Handler,
                 DocumentChangedEvent.Handler
{
   private static class HighlightPattern
   {
      public HighlightPattern(String begin, String end)
      {
         this(
               Pattern.create(begin, ""),
               Pattern.create(end, ""),
               -1);
      }
      
      public HighlightPattern(Pattern begin,
                              Pattern end,
                              int matchLength)
      {
         begin_ = begin;
         end_ = end;
         matchLength_ = matchLength;
      }
      
      public HighlightPattern applyBeginPattern(String line)
      {
         Match match = begin_.match(line, 0);
         if (match == null)
            return null;
         
         int matchLength = match.getGroupOrDefault(1, "").length();
         return new HighlightPattern(begin_, end_, matchLength);
      }
      
      public boolean applyEndPattern(String line)
      {
         Match match = end_.match(line, 0);
         if (match == null)
            return false;
         
         int matchLength = match.getGroupOrDefault(1, "").length();
         return matchLength_ == matchLength;
      }
      
      private Pattern begin_;
      private Pattern end_;
      private int matchLength_;
   }
  
   private class Worker
   {
      public Worker()
      {
         timer_ = new Timer()
         {
            @Override
            public void run()
            {
               work();
            }
         };
      }
      
      private void work()
      {
         if (!enabled_)
            return;
         
         // determine range to update
         int n = editor_.getRowCount();
         int startRow = row_;
         int endRow = Math.min(startRow + CHUNK_SIZE, editor_.getRowCount());
         
         activeHighlightPattern_ = findActiveHighlightPattern(startRow);
         
         // first, update local background state for each row
         //
         // a row whose cached state survives recomputation leaves the cached
         // rows after it valid, so those are skipped. don't end the pass
         // there: several document changes can arrive before the worker
         // runs, and a later one may have left rows without state further
         // down (https://github.com/rstudio/rstudio/issues/20073)
         boolean isCleanRun = false;
         for (int row = startRow; row < endRow; row++)
         {
            boolean isCached =
                  rowStates_.isSet(row) &&
                  rowPatterns_.isSet(row);

            if (isCleanRun && isCached)
               continue;

            // the rows just skipped didn't track the active pattern
            if (isCleanRun)
               activeHighlightPattern_ = findActiveHighlightPattern(row);

            // determine what state this row is in
            int state = computeState(row);

            isCleanRun =
                  isCached &&
                  (rowStates_.get(row) == state) &&
                  (rowPatterns_.get(row) == activeHighlightPattern_);

            if (isCleanRun)
               continue;

            // update state for this row
            rowStates_.set(row, state);
            rowPatterns_.set(row, activeHighlightPattern_);
         }

         // a batch that ends partway through a change leaves the rows after
         // it cached but out of date. drop the state of the first of them, so
         // that an earlier edit restarting the worker before the next batch
         // doesn't skip them as valid
         if (!isCleanRun && endRow < n)
         {
            rowStates_.unset(endRow);
            rowPatterns_.unset(endRow);
         }

         // then, notify Ace and perform actual rendering of markers
         for (int row = startRow; row < endRow; row++)
         {
            int state = rowStates_.get(row);
            int marker = markerIds_.get(row, MARKER_UNKNOWN);

            // rows with unknown state should not have markers
            if (state == STATE_UNKNOWN)
            {
               if (marker != MARKER_UNKNOWN)
               {
                  session_.removeMarker(marker);
                  markerIds_.set(row, MARKER_UNKNOWN);
               }
               continue;
            }

            // bail early if no action is necessary
            boolean isConsistentState =
                  (state == STATE_TEXT && marker == MARKER_UNKNOWN) ||
                  (state != STATE_TEXT && marker != MARKER_UNKNOWN);

            if (isConsistentState)
               continue;

            // clear a pre-existing marker if necessary
            if (marker != MARKER_UNKNOWN)
            {
               session_.removeMarker(marker);
               markerIds_.set(row, MARKER_UNKNOWN);
            }

            // if this is a non-text state, then draw a marker
            if (state != STATE_TEXT)
            {
               int markerId = session_.addMarker(
                     Range.create(row, 0, row, Integer.MAX_VALUE),
                     MARKER_CLASS,
                     MARKER_TYPE,
                     false);

               markerIds_.set(row, markerId);
            }
         }
         
         // update worker state and reschedule if there's
         // more work to be done
         row_ = endRow;
         if (endRow != n)
            timer_.schedule(DELAY_MS);
      }
      
      public void start(int row)
      {
         row_ = Math.min(row, row_);
         timer_.schedule(0);
      }

      public void cancel()
      {
         timer_.cancel();
      }

      private final Timer timer_;
      private int row_;
      
      private static final int DELAY_MS = 5;
      private static final int CHUNK_SIZE = 200;
   }
   
   public AceBackgroundHighlighter(AceEditor editor)
   {
      RStudioGinjector.INSTANCE.injectMembers(this);

      editor_ = editor;
      session_ = editor.getSession();

      highlightPatterns_ = new ArrayList<>();
      modeChangedReg_ = editor.addEditorModeChangedHandler(this);

      int n = editor.getRowCount();
      rowStates_ = JavaScriptObject.createArray(n).cast();
      rowPatterns_ = JavaScriptObject.createArray(n).cast();
      markerIds_ = JavaScriptObject.createArray(n).cast();
      worker_ = new Worker();

      enabled_ = prefs_.highlightCodeChunks().getGlobalValue();
      prefsReg_ = prefs_.highlightCodeChunks().addValueChangeHandler(new ValueChangeHandler<Boolean>()
      {
         @Override
         public void onValueChange(ValueChangeEvent<Boolean> event)
         {
            boolean value = event.getValue();
            if (value)
            {
               enabled_ = true;
               synchronizeFrom(0);
            }
            else
            {
               enabled_ = false;
               clearMarkers();
            }
         }
      });

      activeModeId_ = editor.getSession().getMode().getId();
      refreshHighlighters();
   }

   public void attach()
   {
      // re-register mode changed handler
      if (modeChangedReg_ != null)
         modeChangedReg_.removeHandler();
      modeChangedReg_ = editor_.addEditorModeChangedHandler(this);

      // re-register prefs handler
      if (prefsReg_ != null)
         prefsReg_.removeHandler();
      prefsReg_ = prefs_.highlightCodeChunks().addValueChangeHandler(new ValueChangeHandler<Boolean>()
      {
         @Override
         public void onValueChange(ValueChangeEvent<Boolean> event)
         {
            boolean value = event.getValue();
            if (value)
            {
               enabled_ = true;
               synchronizeFrom(0);
            }
            else
            {
               enabled_ = false;
               clearMarkers();
            }
         }
      });

      // re-register document changed handler if we have active highlight patterns
      if (documentChangedHandler_ != null)
         documentChangedHandler_.removeHandler();
      documentChangedHandler_ = null;

      if (!highlightPatterns_.isEmpty())
      {
         documentChangedHandler_ = editor_.addDocumentChangedHandler(this);
      }

      // re-synchronize if enabled and we have active highlight patterns
      if (enabled_ && !highlightPatterns_.isEmpty())
         synchronizeFrom(0);
   }

   public void detach()
   {
      if (modeChangedReg_ != null)
      {
         modeChangedReg_.removeHandler();
         modeChangedReg_ = null;
      }

      if (prefsReg_ != null)
      {
         prefsReg_.removeHandler();
         prefsReg_ = null;
      }

      if (documentChangedHandler_ != null)
      {
         documentChangedHandler_.removeHandler();
         documentChangedHandler_ = null;
      }

      worker_.cancel();
   }
   
   @Inject
   private void initialize(UserPrefs prefs)
   {
      prefs_ = prefs;
   }
   
   // Handlers ----
   @Override
   public void onEditorModeChanged(EditorModeChangedEvent event)
   {
      // nothing to do if mode did not change
      if (event.getMode() == activeModeId_)
         return;
      
      activeModeId_ = event.getMode();
      clearMarkers();
      clearRowState();
      refreshHighlighters();
      
      if (documentChangedHandler_ != null)
      {
         documentChangedHandler_.removeHandler();
         documentChangedHandler_ = null;
      }
      
      if (!highlightPatterns_.isEmpty())
      {
         documentChangedHandler_ = editor_.addDocumentChangedHandler(this);
         synchronizeFrom(0);
      }
   }
   
   @Override
   public void onDocumentChanged(DocumentChangedEvent event)
   {
      AceDocumentChangeEventNative nativeEvent = event.getEvent();
      
      String action = nativeEvent.getAction();
      
      Range range = nativeEvent.getRange();
      int startRow = range.getStart().getRow();
      int endRow = range.getEnd().getRow();
      
      // NOTE: this will need to change with the next version of Ace,
      // as the layout of document changed events will have changed there
      rowStates_.unset(startRow);
      rowPatterns_.unset(startRow);
      if (action.startsWith("insert"))
      {
         int newlineCount = endRow - startRow;
         rowStates_.insert(startRow, JsVectorInteger.ofLength(newlineCount));
         rowPatterns_.insert(startRow, JsVector.<HighlightPattern>ofLength(newlineCount));
      }
      else if (action.startsWith("remove"))
      {
         int newlineCount = endRow - startRow;
         if (newlineCount > 0)
         {
            rowStates_.remove(startRow, newlineCount);
            rowPatterns_.remove(startRow,newlineCount);

            // that shifted the state cached for the last removed row into
            // this row, which now holds what's left of the first and last
            rowStates_.unset(startRow);
            rowPatterns_.unset(startRow);
         }
      }
      
      synchronizeFrom(startRow);
   }
   
   // Private Methods ----
   HighlightPattern selectBeginPattern(String line)
   {
      for (HighlightPattern pattern : highlightPatterns_)
      {
         HighlightPattern matchedPattern = pattern.applyBeginPattern(line);
         if (matchedPattern != null)
         {
            return matchedPattern;
         }
      }
      
      return null;
   }
   
   // The pattern in force on entering a row is the one the row above left
   // active: that of the chunk it opens or continues, or none. Read it from
   // that row alone; the cached pattern of any other row, the row being
   // entered included, may predate an edit the row above has since absorbed.
   private HighlightPattern findActiveHighlightPattern(int row)
   {
      return row > 0 ? rowPatterns_.get(row - 1) : null;
   }
   
   private int computeState(int row)
   {
      String line = editor_.getLine(row);
      int state = (row > 0)
            ? rowStates_.get(row - 1, STATE_TEXT)
            : STATE_TEXT;
            
      switch (state)
      {
      case STATE_UNKNOWN:
      case STATE_TEXT:
      case STATE_CHUNK_END:
      {
         HighlightPattern pattern = selectBeginPattern(line);
         if (pattern != null)
         {
            activeHighlightPattern_ = pattern;
            return STATE_CHUNK_START;
         }
         
         return STATE_TEXT;
      }
      case STATE_CHUNK_START:
      case STATE_CHUNK_BODY:
      {
         assert activeHighlightPattern_ != null
               : "Unexpected null highlight pattern";
         
         if (activeHighlightPattern_.applyEndPattern(line))
         {
            activeHighlightPattern_ = null;
            return STATE_CHUNK_END;
         }
         
         return STATE_CHUNK_BODY;
      }
      }
      
      // shouldn't be reached
      return STATE_TEXT;
   }
   
   private void synchronizeFrom(int startRow)
   {
      if (!enabled_ || highlightPatterns_.isEmpty())
         return;
      
      // if this row has no state, then we need to look
      // back until we find a row with cached state
      while (startRow > 0 && !rowStates_.isSet(startRow - 1))
         startRow--;
      
      // start the worker that will update ace
      worker_.start(startRow);
   }
   
   private void refreshHighlighters()
   {
      highlightPatterns_.clear();
      
      String modeId = editor_.getModeId();
      if (StringUtil.isNullOrEmpty(modeId))
         return;
      
      if (HIGHLIGHT_PATTERN_REGISTRY.containsKey(modeId))
      {
         highlightPatterns_.addAll(HIGHLIGHT_PATTERN_REGISTRY.get(modeId));
      }
   }
   
   private void clearRowState()
   {
      rowStates_.fill(STATE_UNKNOWN);
      rowPatterns_.fill((HighlightPattern) null);
   }
   
   private void clearMarkers()
   {
      for (int i = 0, n = markerIds_.length(); i < n; i++)
      {
         int markerId = markerIds_.get(i);
         if (markerId != MARKER_UNKNOWN)
            session_.removeMarker(markerId);
      }
      
      markerIds_.fill(MARKER_UNKNOWN);
   }
   
   private static List<HighlightPattern> cStyleHighlightPatterns()
   {
      return ListUtil.create(
            new HighlightPattern(
                  "^\\s*[/][*]{3,}\\s*[Rr]\\s*$",
                  "^\\s*[*]+[/]")
      );
   }
   
   private static List<HighlightPattern> htmlStyleHighlightPatterns()
   {
      return ListUtil.create(
            new HighlightPattern(
                  "^<!--\\s*begin[.]rcode\\s*(?:.*)",
                  "^\\s*end[.]rcode\\s*-->")
      );
   }
   
   private static List<HighlightPattern> sweaveHighlightPatterns()
   {
      return ListUtil.create(
            new HighlightPattern(
                  "^\\s*<<.*>>=\\s*$",
                  "^\\s*@\\s*$")
      );
   }
   
   private static final List<HighlightPattern> rMarkdownHighlightPatterns()
   {
      return ListUtil.create(
            
            // code chunks
            new HighlightPattern(
                  "^(?:[ ]{4})?(`{3,})\\s*\\{.*\\}\\s*$",
                  "^(?:[ ]{4})?(`{3,})\\s*$"),
            
            // latex blocks
            new HighlightPattern(
                  "^[$][$]\\s*$",
                  "^[$][$].*$")
            
      );
            
   }
   
   private final AceEditor editor_;
   private final EditSession session_;
   private final List<HighlightPattern> highlightPatterns_;
   
   private HighlightPattern activeHighlightPattern_;
   private String activeModeId_;
   private HandlerRegistration documentChangedHandler_;
   private HandlerRegistration modeChangedReg_;
   private HandlerRegistration prefsReg_;
   private boolean enabled_;
   
   private final JsVectorInteger rowStates_;
   private final JsVectorInteger markerIds_;
   private final JsVector<HighlightPattern> rowPatterns_;
   
   private final Worker worker_;
   
   private static final String MARKER_CLASS = "ace_foreign_line background_highlight";
   private static final String MARKER_TYPE = "fullLine";
   private static final Map<String, List<HighlightPattern>> HIGHLIGHT_PATTERN_REGISTRY;
   
   // Injected ----
   private UserPrefs prefs_;
   
   // Static Members ----
   
   static {
      HIGHLIGHT_PATTERN_REGISTRY = new HashMap<>();
      HIGHLIGHT_PATTERN_REGISTRY.put("mode/rmarkdown", rMarkdownHighlightPatterns());
      HIGHLIGHT_PATTERN_REGISTRY.put("mode/c_cpp", cStyleHighlightPatterns());
      HIGHLIGHT_PATTERN_REGISTRY.put("mode/sweave", sweaveHighlightPatterns());
      HIGHLIGHT_PATTERN_REGISTRY.put("mode/rhtml", htmlStyleHighlightPatterns());
   }

   private static final int MARKER_UNKNOWN     = 0;
   
   private static final int STATE_UNKNOWN      = 0;
   private static final int STATE_TEXT         = 1;
   private static final int STATE_CHUNK_START  = 2;
   private static final int STATE_CHUNK_BODY   = 3;
   private static final int STATE_CHUNK_END    = 4;
}
