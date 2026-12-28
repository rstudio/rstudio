/*
 * ClassIds.java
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
package org.rstudio.core.client;

import com.google.gwt.dom.client.Element;
import com.google.gwt.user.client.ui.Widget;

/**
 * Element classes that are displayed by the Help / Diagnostics / Show DOM Elements command.
 *
 * Should remain stable as they may be used via external automation/scripting.
 *
 * These are intended for use on User Interface elements which can occur multiple times in
 * the UI. For example, the same command button might be seen at same time in multiple
 * toolbars, or exist multiple times due to being part of the editor UI and having several
 * open documents.
 *
 * For elements guaranteed to only exist once, it is more suitable to use elementIds as in ElementIds.java.
 */
public class ClassIds
{
   public static void assignClassId(Element ele, String classId)
   {
      ele.addClassName(getClassId(classId));
   }

   public static void assignClassId(Widget widget, String classId)
   {
      assignClassId(widget.getElement(), classId);
   }

   public static String getClassId(String classId)
   {
      return CLASS_PREFIX + classId;
   }

   public static String idSafeString(String text)
   {
      return ElementIds.idSafeString(text);
   }

   public static void removeClassId(Element ele, String classId)
   {
      ele.removeClassName(getClassId(classId));
   }

   public static void removeClassId(Widget widget, String classId)
   {
      removeClassId(widget.getElement(), classId);
   }

   public final static String CLASS_PREFIX = "rstudio_";

   // Source Panel
   public final static String SOURCE_PANEL = "source_panel";
   public final static String DOC_OUTLINE_CONTAINER = "doc_outline_container";

   // The secondary editor view created by splitting a document (Pane > Split)
   public final static String EDITOR_SPLIT_VIEW = "editor_split_view";

   // The pane holding the base version in a side-by-side Git diff
   public final static String EDITOR_DIFF_VIEW = "editor_diff_view";

   // The editor toolbar's toggle for the side-by-side Git diff
   public final static String EDITOR_DIFF_VIEW_TOGGLE = "editor_diff_view_toggle";

   // WindowFrameButton (combined with unique suffix for each panel)
   public final static String PANEL_MIN_BTN = "panel_min_btn";
   public final static String PANEL_MAX_BTN = "panel_max_btn";
   public final static String PANEL_CLOSE_BTN = "panel_close_btn";
   public final static String TAB_CLOSE_BUTTON = "tab_close_button";

   // Chunk Context (combined with unique suffix for each panel)
   public final static String CHUNK = "chunk";
   public final static String CHUNK_OUTPUT = "chunk_output";
   public final static String MODIFY_CHUNK = "modify_chunk";
   public final static String RUN_CHUNK = "run_chunk";
   public final static String PREVIEW_CHUNK = "preview_chunk";

   // ToolbarButton
   public final static String TOOLBAR_BTN = "tlbr_btn";

   // LeftRightToggleButton
   public final static String LEFT_RIGHT_TOGGLE_BTN = "lr_tg_btn";
   public final static String LEFT_TOGGLE_BTN = "left_tg_btn";
   public final static String RIGHT_TOGGLE_BTN = "right_tg_btn";

   // FastSelectTable
   public final static String FAST_SELECT_TABLE = "fast_select_tbl";

   // EnvironmentList
   public final static String ENV_LIST_DATA_HDR = "env_list_data_hdr";
   public final static String ENV_LIST_FUNCTIONS_HDR = "env_list_functions_hdr";
   public final static String ENV_LIST_VALUES_HDR = "env_list_values_hdr";

   // VersionsPopupMenu
   public final static String VERSIONS_POPUP_VALUE = "versions_popup_value";
   public final static String VERSIONS_POPUP_CHECKED = "versions_popup_checked";

   // Visual Editor mode switch buttons
   public final static String VISUAL_MD_TOGGLE_OFF = "visual_md_off";
   public final static String VISUAL_MD_TOGGLE_ON = "visual_md_on";

   // Data Table filter button
   public final static String DATA_TABLE_FILTER_TOGGLE = "dt_filter_toggle";

   // Data Table sidebar toggle button
   public final static String DATA_TABLE_SIDEBAR_TOGGLE = "dt_sidebar_toggle";

   // Data Table options (gear) button
   public final static String DATA_TABLE_OPTIONS = "dt_options";

   // Document outline toggle button
   public final static String VISUAL_OUTLINE_TOGGLE = "visual_md_outline_toggle";
   public final static String SOURCE_OUTLINE_TOGGLE = "source_outline_toggle";
}