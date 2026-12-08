/*
 * StringUtil.java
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

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.rstudio.core.client.container.SafeMap;
import org.rstudio.core.client.dom.DomMetrics;
import org.rstudio.core.client.files.FileSystemItem;
import org.rstudio.core.client.regex.Match;
import org.rstudio.core.client.regex.Pattern;
import org.rstudio.studio.client.RStudioGinjector;
import org.rstudio.studio.client.workbench.prefs.model.UserPrefs;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArrayString;
import com.google.gwt.i18n.client.DateTimeFormat;
import com.google.gwt.i18n.client.NumberFormat;

public class StringUtil
{
   public static String padRight(String value, int minWidth)
   {
      if (value.length() >= minWidth)
         return value;

      StringBuilder out = new StringBuilder();
      for (int i = minWidth - value.length(); i > 0; i--)
         out.append(' ');
      out.append(value);
      return out.toString();
   }

   public static String create(String source)
   {
      if (source == null)
         return null;
      return new String(source);
   }

   public static int parseInt(String value, int defaultValue)
   {
      try
      {
         return Integer.parseInt(value);
      }
      catch (NumberFormatException nfe)
      {
         return defaultValue;
      }
   }

   public static double parseDouble(String value, double defaultValue)
   {
      try
      {
         return Double.parseDouble(value);
      }
      catch (NumberFormatException nfe)
      {
         return defaultValue;
      }
   }

   public static String formatDate(Date date)
   {
      if (date == null)
         return "";

      // By default dates are formatted according to the system region (via the
      // browser's Intl API) in the local time zone. Two user preferences can
      // override this: ISO-8601 formatting, and UTC time zone.
      boolean iso8601 = false;
      boolean utc = false;
      try
      {
         UserPrefs prefs = RStudioGinjector.INSTANCE.getUserPrefs();
         iso8601 = prefs.dateTimeUseIso8601().getValue();
         utc = prefs.dateTimeUseUtc().getValue();
      }
      catch (Throwable e)
      {
         // preferences unavailable; use the defaults
      }

      try
      {
         double millis = (double) date.getTime();
         return iso8601 ? formatDateIso8601(millis, utc) : formatDateLocale(millis, utc);
      }
      catch (Throwable e)
      {
         // the Intl API may be unavailable in some environments (e.g. certain
         // test harnesses); fall back to a fixed locale-independent format
         return FALLBACK_DATE_FORMAT.format(date);
      }
   }

   // Format a date according to the system region using the browser's Intl
   // API (medium date, short time). When utc is true the date is rendered in
   // the UTC time zone, with " UTC" appended (the short time style omits the
   // zone, and timeZoneName cannot be combined with dateStyle/timeStyle).
   private static native String formatDateLocale(double millis, boolean utc)
   /*-{
      var options = { dateStyle: "medium", timeStyle: "short" };
      if (utc)
         options.timeZone = "UTC";
      var result = new Intl.DateTimeFormat(undefined, options).format(new Date(millis));
      return utc ? result + " UTC" : result;
   }-*/;

   // Format a date as ISO-8601 ("YYYY-MM-DD HH:mm"), in the local time zone or,
   // when utc is true, in UTC (with a trailing "Z" designator).
   private static native String formatDateIso8601(double millis, boolean utc)
   /*-{
      var d = new Date(millis);
      var pad = function(n) { return (n < 10 ? "0" : "") + n; };
      var year, month, day, hours, minutes;
      if (utc)
      {
         year = d.getUTCFullYear();
         month = d.getUTCMonth() + 1;
         day = d.getUTCDate();
         hours = d.getUTCHours();
         minutes = d.getUTCMinutes();
      }
      else
      {
         year = d.getFullYear();
         month = d.getMonth() + 1;
         day = d.getDate();
         hours = d.getHours();
         minutes = d.getMinutes();
      }
      return year + "-" + pad(month) + "-" + pad(day) + " " +
             pad(hours) + ":" + pad(minutes) + (utc ? "Z" : "");
   }-*/;

   /**
    * Formats a datetime object according to how long ago it occurred; recent
    * datetimes are just shown as times, and less recent times are shown with
    * more complete information.
    *
    * @param date The datetime to format.
    * @return A string representing the datetime object.
    */
   public static String friendlyDateTime(Date date)
   {
      if (date == null)
         return "";
      Date now = new Date();

      String format = "";

      if (DateTimeFormat.getFormat("MMM d").format(date) ==
          DateTimeFormat.getFormat("MMM d").format(now))
      {
         // it's today, so just show the time
         format = "h:mm a";
      }
      else if (DateTimeFormat.getFormat("yyyy").format(date) ==
               DateTimeFormat.getFormat("yyyy").format(now))
      {
         // it's not today, but in the last year, so show the date too
         format = "MMM d, h:mm a";
      }
      else
      {
         // happened last year, probably don't care about the time
         format = "MMM d, yyyy";
      }

      return DateTimeFormat.getFormat(format).format(date);
   }

   public static String formatFileSize(long size)
   {
      return formatFileSize(Long.valueOf(size).intValue());
   }

   // return a friendly (not precise) elapsed time
   public static String formatElapsedTime(int seconds)
   {
      if (seconds < 60)
         return (seconds == 1 ? constants_.secondLabel(seconds)  : constants_.secondPluralLabel(seconds));
      else if (seconds < 3600)
         return (seconds / 60) == 1 ? constants_.minuteLabel(seconds / 60) : constants_.minutePluralLabel(seconds / 60);
      else
         return (seconds / 3600) == 1 ? constants_.hourLabel(seconds / 3600) : constants_.hourPluralLabel(seconds / 3600);
   }

   /**
    * Concisely formats an elapsed time. Displays minutes and seconds by
    * default; if hours or days are present, they will be displayed, too,
    * and subsequent units will be left-padded to two digits.
    *
    * @param seconds Number of seconds that have elapsed
    * @return String with formatted time
    */
   public static String conciseElaspedTime(int seconds)
   {
      int minutes = seconds / 60;
      int hours = minutes / 60;
      int days = hours / 24;
      seconds = seconds % 60;
      String elapsed = (seconds > 9 ? "" : "0") + seconds;
      if (hours < 1)
         return minutes + ":" + elapsed;
      minutes = minutes % 60;
      elapsed = ((minutes > 9) ? "" : "0") + minutes + ":" + elapsed;
      if (days < 1)
         return hours + ":" + elapsed;
      hours = hours % 24;
      return days + ":" + ((hours > 9) ? "" : "0") + hours + ":" + elapsed;
   }

   // Return current time as a timestamp (yyyy/m/d hh:mm:ss)
   public static native String getTimestamp() /*-{
      var now = new Date();
      var date = [ now.getFullYear(), now.getMonth() + 1, now.getDate() ];
      var time = [ now.getHours(), now.getMinutes(), now.getSeconds() ];
      for (var i = 1; i < 3; i++ ) {
         if (time[i] < 10) {
            time[i] = "0" + time[i];
         }
      }
      return date.join("/") + " " + time.join(":");
   }-*/;

   // Given a raw size, convert it to a human-readable value
   // (e.g. 11580 -> "11.3 KB"). Note that this routine must generally avoid
   // implicit casts and use only ints; GWT's JavaScript compiler will truncate
   // values it believes to be ints to Int32 max/min (+/- 2 billion) during
   // type checking, and this function deals in file and object sizes larger
   // than that.
   public static String formatFileSize(int size)
   {
      return formatFileSize(size, 1024);
   }

   public static String formatFileSize(int size, int bytesPerKilo)
   {
      int i = 0, divisor = 1;

      for (; nativeDivide(size, divisor) > bytesPerKilo && i < LABELS.length; i++)
      {
         divisor *= bytesPerKilo;
      }

      return FORMAT.format((double)size / divisor) + " " + LABELS[i];
   }

   // Perform an integer division and return the result. GWT's division operator
   // truncates the result to Int32 range.
   public static native int nativeDivide(int num, int denom)
   /*-{
      return num / denom;
   }-*/;

   public static String prettyFormatNumber(double number)
   {
      return PRETTY_NUMBER_FORMAT.format(number);
   }

   public static String formatGeneralNumber(long number)
   {
      String val = number + "";
      if (val.length() < 5 || (number < 0 && val.length() < 6))
         return val;
      return NumberFormat.getFormat("0,000").format(number);
   }

   public static String formatPercent(double number)
   {
      return NumberFormat.getPercentFormat().format(number);
   }

   public static Size characterExtent(String text)
   {
      // split into lines and find the maximum line width
      String[] lines = text.split("\n");
      int maxWidth = 0;
      for (String line : lines)
      {
         int width = line.length();
         if (width > maxWidth)
            maxWidth = width;
      }

      return new Size(maxWidth, lines.length);
   }

   public static String chomp(String string)
   {
      if (string.endsWith("\n"))
         return StringUtil.substring(string, 0, string.length()-1);
      return string;
   }

   public static boolean isNullOrEmpty(String val)
   {
      return val == null || val.length() == 0;
   }

   public static String textToRLiteral(String value)
   {
      String escaped = value.replaceAll("([\"\\n\\r\\t\\b\\f\\\\])", "\\\\$1");
      return '"' + escaped + '"';
   }

   private static String toHex(char c)
   {
      String table = "0123456789ABCDEF";
      return table.charAt((c >> 8) & 0xF) + "" + table.charAt(c & 0xF);
   }

   public static String toRSymbolName(String name)
   {
      if (!RegexUtil.isSyntacticRIdentifier(name) || isRKeyword(name))
         return "`" + name + "`";
      else
         return name;
   }

   private static boolean isRKeyword(String identifier)
   {
      String ALL_KEYWORDS = "|NULL|NA|TRUE|FALSE|T|F|Inf|NaN|NA_integer_|NA_real_|NA_character_|NA_complex_|function|while|repeat|for|if|in|else|next|break|...|";

      if (identifier.length() > 20 || identifier.contains("|"))
         return false;

      return ALL_KEYWORDS.contains("|" + identifier + "|");
   }

   public static String notNull(String s)
   {
      return s == null ? "" : s;
   }

   /**
    * Decodes the HTML entities produced by the server's
    * {@code core::string_utils::htmlEscape}. This is the inverse of that
    * specific escape function and is intended for unwrapping server-side
    * escaping when the resulting string will be displayed as plain text
    * (rather than via innerHTML).
    *
    * Decoding is performed in a single left-to-right pass so that an escaped
    * ampersand (e.g. {@code &amp;lt;}) decodes back to {@code &lt;} without
    * being double-decoded into a raw {@code <}.
    */
   public static String htmlUnescape(String s)
   {
      if (s == null || s.isEmpty())
         return s;

      // Fast path: nothing to decode
      if (s.indexOf('&') < 0)
         return s;

      StringBuilder out = new StringBuilder(s.length());
      int i = 0;
      int n = s.length();
      while (i < n)
      {
         char c = s.charAt(i);
         if (c == '&')
         {
            // Keep this entity table in sync with core::string_utils::htmlEscape
            // and its inverse core::string_utils::htmlUnescape
            // (src/cpp/core/StringUtils.cpp). Match is case-sensitive; the
            // server only emits the lowercase forms below.
            if (s.startsWith("&lt;", i))        { out.append('<');  i += 4; }
            else if (s.startsWith("&gt;", i))   { out.append('>');  i += 4; }
            else if (s.startsWith("&quot;", i)) { out.append('"');  i += 6; }
            else if (s.startsWith("&#x27;", i)) { out.append('\''); i += 6; }
            else if (s.startsWith("&#x2F;", i)) { out.append('/');  i += 6; }
            else if (s.startsWith("&amp;", i))  { out.append('&');  i += 5; }
            else                                 { out.append(c);    i += 1; }
         }
         else
         {
            out.append(c);
            i += 1;
         }
      }
      return out.toString();
   }

   public static String indent(String str, String indent)
   {
      if (isNullOrEmpty(str))
         return str;

      return indent + str.replaceAll("\n", "\n" + indent);
   }

   public static String join(String delimiter, String... strings)
   {
      return join(strings, delimiter);
   }

   public static String join(String[] collection, String delim)
   {
      return join(Arrays.asList(collection), delim);
   }

   public static String join(Collection<?> collection,
                             String delim)
   {
      String currDelim = "";
      StringBuilder output = new StringBuilder();
      for (Object el : collection)
      {
         output.append(currDelim).append(el == null ? "" : el.toString());
         currDelim = delim;
      }
      return output.toString();
   }

   public static String firstNotNullOrEmpty(String[] strings)
   {
      for (String s : strings)
         if (!isNullOrEmpty(s))
            return s;
      return null;
   }

   public static String shortPathName(FileSystemItem item, int maxWidth)
   {
      return shortPathName(item, "gwt-Label", maxWidth);
   }

   public static String shortPathName(FileSystemItem item,
                                      String styleName,
                                      int maxWidth)
   {
      // measure HTML and truncate if necessary
      String path = item.getPath();
      Size textSize = DomMetrics.measureHTML(path, styleName);
      if (textSize.width >= maxWidth)
      {
         // shortened directory nam
         if (item.getParentPath() != null &&
               item.getParentPath().getParentPath() != null)
         {
            path = ".../" +
            item.getParentPath().getName() + "/" +
            item.getName();
         }
      }
      return path;
   }

   public static Iterable<String> getLineIterator(final String text)
   {
      return new Iterable<String>()
      {
         @Override
         public Iterator<String> iterator()
         {
            return new Iterator<String>()
            {
               private int pos = 0;
               private final Pattern newline = Pattern.create("\\r?\\n");

               @Override
               public boolean hasNext()
               {
                  return pos < text.length();
               }

               @Override
               public String next()
               {
                  if (pos >= text.length())
                     return null;

                  Match match = newline.match(text, pos);
                  String result;
                  if (match == null)
                  {
                     result = StringUtil.substring(text, pos);
                     pos = text.length();
                  }
                  else
                  {
                     result = StringUtil.substring(text, pos, match.getIndex());
                     pos = match.getIndex() + match.getValue().length();
                  }
                  return result;
               }

               @Override
               public void remove()
               {
                  throw new UnsupportedOperationException();
               }
            };
         }
      };
   }

   /**
    * Removes empty or whitespace-only lines from the beginning and end of the
    * string.
    */
   public static String trimBlankLines(String data)
   {
      data = Pattern.create("^[\\r\\n\\t ]*\\n", "g").replaceAll(data, "");
      data = Pattern.create("\\r?\\n[\\r\\n\\t ]*$", "g").replaceAll(data, "");
      return data;
   }

   public static String trimLeft(String string)
   {
      return RE_LEADING_WHITESPACE.replaceAll(string, "");
   }

   public static String trimRight(String string)
   {
      return RE_TRAILING_WHITESPACE.replaceAll(string, "");
   }

   public static String getCommonPrefix(String[] lines,
                                        boolean allowPhantomWhitespace,
                                        boolean skipWhitespaceOnlyLines)
   {
      return getCommonPrefix(
         Arrays.asList(lines),
         allowPhantomWhitespace,
         skipWhitespaceOnlyLines);
   }

   /**
    * Returns the zero or more characters that prefix all of the lines (but see
    * allowPhantomWhitespace).
    * @param lines The lines from which to find a common prefix.
    * @param allowPhantomWhitespace See comment in function body
    * @return
    */
   public static String getCommonPrefix(List<String> lines,
                                        boolean allowPhantomWhitespace,
                                        boolean skipWhitespaceOnlyLines)
   {
      if (skipWhitespaceOnlyLines)
      {
         // Drop whitespace-only lines only when at least one line with content
         // remains. If every line is whitespace-only, keep them so callers can
         // still recover the common indent (e.g. commenting an empty indented
         // line -- https://github.com/rstudio/rstudio/issues/17493).
         List<String> filtered = lines.stream()
            .filter(line -> !line.trim().isEmpty())
            .collect(Collectors.toList());

         if (!filtered.isEmpty())
            lines = filtered;
      }

      if (lines.size() == 0)
         return "";

      if (lines.size() == 1)
         return lines.get(0);

      int offset = 0;
      StringBuilder prefix = new StringBuilder();

      while (true)
      {
         // Track whether the offset remained in-bounds
         // for some string in the provided list.
         boolean inBounds = false;

         // Get the first character at the current offset.
         char lhs;
         if (offset < lines.get(0).length())
         {
            inBounds = true;
            lhs = lines.get(0).charAt(offset);
         }
         else if (allowPhantomWhitespace)
         {
            lhs = ' ';
         }
         else
         {
            lhs = '\0';
         }

         // Now, iterate over the rest of the characters in each line,
         // and check if they match at the current offset.
         for (int i = 1, n = lines.size(); i < n; i++)
         {
            char rhs;
            if (offset < lines.get(i).length())
            {
               inBounds = true;
               rhs = lines.get(i).charAt(offset);
            }
            else if (allowPhantomWhitespace)
            {
               rhs = ' ';
            }
            else
            {
               rhs = '\0';
            }

            // If the characters do not match, then we bail.
            if (lhs != rhs)
            {
               return prefix.toString();
            }
         }

         // If the offset computed was out-of-bounds for all
         // of the provided lines, then we're done.
         if (!inBounds)
            return prefix.toString();

         // If we got here, all the characters at this offset matched.
         // Add it to the computed prefix, and keep looking.
         offset++;
         prefix.append(lhs);
      }
   }

   public static boolean isWhitespace(char c)
   {
      switch (c)
      {
         case ' ':
         case '\t':
         case '\u00A0':
         case '\r':
         case '\n':
            return true;
         default:
            return false;
      }
   }

   public static String pathToTitle(String path)
   {
      String val = FileSystemItem.createFile(path).getStem();
      val = Pattern.create("\\b[a-z]").replaceAll(val, match -> match.getValue().toUpperCase());
      val = Pattern.create("[-_]").replaceAll(val, " ");
      return val;
   }

   public static String joinStrings(List<String> strings, String separator)
   {
      String result = "";
      // GWT's exposed Strings.join often makes the compiler barf; do this
      // manually
      for (int i = 0; i < strings.size(); i++)
      {
         result += strings.get(i);
         if (i < strings.size() - 1)
            result += separator;
      }
      return result;
   }

   /**
    * Given a URL, attempt to infer and return the authority (host name and
    * port) from the URL. The URL is always presumed to have a hostname (if it
    * doesn't, the first component of the path will be treated as the host name
    *
    * @param url URL to parse
    * @return The authority (host name and port), as a string.
    */
   public static String getAuthorityFromUrl(String url)
   {
      // no work to do
      if (url.indexOf('/') == -1)
         return url;

      // presume no protocol; if present, skip those slashes
      int slashes = 0;
      if (url.contains("://"))
         slashes += 2;

      // split on slashes and return first component
      String[] parts = url.split("/");
      if (parts.length < slashes)
         return url;
      return parts[slashes];
   }

   /**
    * Given a URL, attempt to return the host portion (not including the port).
    *
    * @param url URL to parse.
    * @return The host, as a string.
    */
   public static String getHostFromUrl(String url)
   {
      String authority = getAuthorityFromUrl(url);

      // no port
      int idx = authority.indexOf(":");
      if (idx == -1)
         return authority;

      // port, return only the portion preceding the port
      return StringUtil.substring(authority, 0, idx);
   }

   public static String ensureSurroundedWith(String string, char chr)
   {
      if (isNullOrEmpty(string))
         return "" + chr + chr;
      String result = string;
      if (result.charAt(0) != chr)
         result = chr + result;
      if (result.charAt(result.length() - 1) != chr)
         result += chr;
      return result;
   }

   public static String capitalize(String input)
   {
      if (input == null || input.length() < 1)
         return input;
      return StringUtil.substring(input, 0, 1).toUpperCase() + StringUtil.substring(input, 1);
   }

   public static native String capitalizeAllWords(String input)
   /*-{
      return input.replace(
         /(?:^|\s)\S/g,
         function(x) { return x.toUpperCase(); }
      );
   }-*/;

   public static int countMatches(String line, char chr)
   {
      return line.length() - line.replace(String.valueOf(chr), "").length();
   }

   public static String stripRComment(String string)
   {
      boolean inSingleQuotes = false;
      boolean inDoubleQuotes = false;
      boolean inQuotes = false;

      char currentChar = '\0';
      char previousChar = '\0';

      int commentIndex = string.length();

      for (int i = 0; i < string.length(); i++)
      {
         currentChar = string.charAt(i);
         inQuotes = inSingleQuotes || inDoubleQuotes;

         if (i > 0)
         {
            previousChar = string.charAt(i - 1);
         }

         if (currentChar == '#' && !inQuotes)
         {
            commentIndex = i;
            break;
         }

         if (currentChar == '\'' && !inQuotes)
         {
            inSingleQuotes = true;
            continue;
         }

         if (currentChar == '\'' && previousChar != '\\' && inSingleQuotes)
         {
            inSingleQuotes = false;
            continue;
         }

         if (currentChar == '"' && !inQuotes)
         {
            inDoubleQuotes = true;
            continue;
         }

         if (currentChar == '"' && previousChar != '\\' && inDoubleQuotes)
         {
            inDoubleQuotes = false;
            continue;
         }
      }
      return StringUtil.substring(string, 0, commentIndex);
   }

   public static String stripBalancedQuotes(String string)
   {
      if (string == null)
         return null;

      if (string == "")
         return "";

      boolean inSingleQuotes = false;
      boolean inDoubleQuotes = false;
      boolean inQuotes = false;

      int stringStart = 0;

      char currentChar = '\0';
      char previousChar = '\0';

      StringBuilder result = new StringBuilder();

      for (int i = 0; i < string.length(); i++)
      {
         currentChar = string.charAt(i);
         inQuotes = inSingleQuotes || inDoubleQuotes;

         if (i > 0)
         {
            previousChar = string.charAt(i - 1);
         }

         if (currentChar == '\'' && !inQuotes)
         {
            inSingleQuotes = true;
            result.append(StringUtil.substring(string, stringStart, i));
            continue;
         }

         if (currentChar == '\'' && previousChar != '\\' && inSingleQuotes)
         {
            inSingleQuotes = false;
            stringStart = i + 1;
            continue;
         }

         if (currentChar == '"' && !inQuotes)
         {
            inDoubleQuotes = true;
            result.append(StringUtil.substring(string, stringStart, i));
            continue;
         }

         if (currentChar == '"' && previousChar != '\\' && inDoubleQuotes)
         {
            inDoubleQuotes = false;
            stringStart = i + 1;
            continue;
         }
      }
      result.append(StringUtil.substring(string, stringStart, string.length()));
      return result.toString();
   }

   public static String maskStrings(String string)
   {
      return maskStrings(string, 'x');
   }

   public static String maskStrings(String string,
                                    char ch)
   {
      if (string == null)
         return null;

      if (string.length() == 0)
         return "";

      boolean inSingleQuotes = false;
      boolean inDoubleQuotes = false;
      boolean inQuotes = false;

      char currentChar = '\0';
      char previousChar = '\0';

      StringBuilder result = new StringBuilder();

      for (int i = 0; i < string.length(); i++)
      {
         currentChar = string.charAt(i);
         inQuotes = inSingleQuotes || inDoubleQuotes;

         if (i > 0)
         {
            previousChar = string.charAt(i - 1);
         }

         if (currentChar == '\'' && !inQuotes)
         {
            inSingleQuotes = true;
            result.append(currentChar);
            continue;
         }
         else if (currentChar == '\'' && previousChar != '\\' && inSingleQuotes)
         {
            inSingleQuotes = false;
            result.append(currentChar);
            continue;
         }
         else if (currentChar == '"' && !inQuotes)
         {
            inDoubleQuotes = true;
            result.append(currentChar);
            continue;
         }
         else if (currentChar == '"' && previousChar != '\\' && inDoubleQuotes)
         {
            inDoubleQuotes = false;
            result.append(currentChar);
            continue;
         }

         if (inSingleQuotes || inDoubleQuotes)
            result.append(ch);
         else
            result.append(currentChar);

      }

      return result.toString();
   }


   public static boolean isEndOfLineInRStringState(String string, boolean allowInComment)
   {
      if (string == null)
         return false;

      if (string == "")
         return false;

      boolean inSingleQuotes = false;
      boolean inDoubleQuotes = false;
      boolean inQuotes = false;

      char currentChar = '\0';
      char previousChar = '\0';

      for (int i = 0; i < string.length(); i++)
      {
         currentChar = string.charAt(i);
         inQuotes = inSingleQuotes || inDoubleQuotes;

         if (i > 0)
         {
            previousChar = string.charAt(i - 1);
         }

         if (!allowInComment && currentChar == '#' && !inQuotes)
         {
            return false;
         }

         if (currentChar == '\'' && !inQuotes)
         {
            inSingleQuotes = true;
            continue;
         }

         if (currentChar == '\'' && previousChar != '\\' && inSingleQuotes)
         {
            inSingleQuotes = false;
            continue;
         }

         if (currentChar == '"' && !inQuotes)
         {
            inDoubleQuotes = true;
            continue;
         }

         if (currentChar == '"' && previousChar != '\\' && inDoubleQuotes)
         {
            inDoubleQuotes = false;
            continue;
         }
      }

      return inSingleQuotes || inDoubleQuotes;
   }

   public static boolean isSubsequence(String self,
         String other,
         boolean caseInsensitive)
   {
      return caseInsensitive ?
            isSubsequence(self.toLowerCase(), other.toLowerCase()) :
            isSubsequence(self, other)
      ;
   }

   public static boolean isSubsequence(String self,
         String other)
   {

      final int self_n = self.length();
      final int other_n = other.length();

      if (other_n > self_n)
         return false;

      int self_idx = 0;
      int other_idx = 0;

      while (self_idx < self_n)
      {
         char selfChar = self.charAt(self_idx);
         char otherChar = other.charAt(other_idx);

         if (otherChar == selfChar)
         {
            ++other_idx;
            if (other_idx == other_n)
            {
               return true;
            }
         }
         ++self_idx;
      }
      return false;
   }

   public static List<Integer> subsequenceIndices(String sequence, String query)
   {
      List<Integer> result = new ArrayList<>();
      int querySize = query.length();

      int prevMatchIndex = -1;
      for (int i = 0; i < querySize; i++)
      {
         int index = sequence.indexOf(query.charAt(i), prevMatchIndex + 1);
         if (index == -1)
            continue;

         result.add(index);
         prevMatchIndex = index;
      }

      return result;
   }

   public static String getExtension(String string, int dots)
   {
      assert dots > 0;
      int lastDotIndex = -1;

      if (dots == 1)
      {
         lastDotIndex = string.lastIndexOf('.');
      }
      else
      {
         String reversed = new StringBuilder(string).reverse().toString();
         for (int i = 0; i < dots; i++)
         {
            lastDotIndex = reversed.indexOf('.', lastDotIndex);
         }
         lastDotIndex = string.length() - lastDotIndex;
      }

      return lastDotIndex == -1 || lastDotIndex == string.length() - 1 ?
            "" :
            StringUtil.substring(string, lastDotIndex + 1, string.length());
   }

   public static String getExtension(String string)
   {
      return getExtension(string, 1);
   }

   public static String getCssIdentifier(String string)
   {
      // Each character must be one of the following:
      // alphanumeric, an ISO 10646 character U+00A0 or higher, a hyphen, or an underscore.
      // Identifiers cannot start with a hyphen, two hyphens, or a hyphen followed by a digit.
      // This implementation considers escaped characters invalid.
      // If an invalid character is found, it is replaced with an underscore.


      // return the string if it's already valid,
      // otherwise replace invalid characters with '_'
      Pattern pattern = Pattern.create("(^-?[a-zA-Z_][a-zA-Z0-9\\-_]+$)");
      if (pattern.test(string))
         return string;
      else
      {
         StringBuilder builder = new StringBuilder();
         for (int i = 0; i < string.length(); i++)
         {
            char c = string.charAt(i);
            if (c == '_' ||
                c > 0x00A0 ||
                (c >= 'a' && c <= 'z') ||
                (c >= 'A' && c <= 'Z') ||
                (i > 0 && (c == '-' || (c >= '0' && c <= '9'))))
               builder.append(c);
            else
               builder.append("_");
         }
         return builder.toString();
      }
   }

   public static String getToken(String string,
                                 int pos,
                                 String tokenRegex,
                                 boolean expandForward,
                                 boolean backOverWhitespace)
   {
      if (backOverWhitespace)
         while (pos > 0 && StringUtil.substring(string, pos - 1, pos).matches("\\s"))
            --pos;

      int startPos = Math.max(0, pos - 1);
      int endPos = Math.min(pos, string.length());

      while (startPos >= 0 &&
            StringUtil.substring(string, startPos, startPos + 1).matches(tokenRegex))
         --startPos;

      if (expandForward)
         while (endPos < string.length() &&
               StringUtil.substring(string, endPos, endPos + 1).matches(tokenRegex))
            ++endPos;

      if (startPos >= endPos)
         return "";

      return StringUtil.substring(string, startPos + 1, endPos);
   }

   public static String repeat(String string, int times)
   {
      StringBuilder builder = new StringBuilder();
      for (int i = 0; i < times; i++)
         builder.append(string);
      return builder.toString();
   }

   public static ArrayList<Integer> indicesOf(String string, char ch)
   {
      ArrayList<Integer> indices = new ArrayList<>();

      int matchIndex = string.indexOf(ch);
      while (matchIndex != -1)
      {
         indices.add(matchIndex);
         matchIndex = string.indexOf(ch, matchIndex + 1);
      }
      return indices;
   }

   @SuppressWarnings("deprecation") // GWT emulation only provides isSpace
   public static boolean isWhitespace(String string)
   {
      for (int i = 0; i < string.length(); i++)
         if (!Character.isSpace(string.charAt(i)))
            return false;
      return true;
   }

   private static final String[] LABELS = {
         "B",
         "KB",
         "MB",
         "GB",
         "TB"
   };

   public static boolean isComplementOf(String self, String other)
   {
      return COMPLEMENTS.get(self) == other;
   }

   private static HashMap<String, String> makeComplementsMap()
   {
      HashMap<String, String> map = new HashMap<>();

      map.put("[", "]");
      map.put("]", "[");

      map.put("<", ">");
      map.put(">", "<");

      map.put("{", "}");
      map.put("}", "{");

      map.put("(", ")");
      map.put(")", "(");
      return map;
   }

   public static String collapse(Map<String, String> map,
                                 String keyValueSeparator,
                                 String fieldSeparator)
   {
      StringBuilder builder = new StringBuilder();
      int count = 0;
      for (Map.Entry<String, String> cursor : map.entrySet())
      {
         if (count != 0) builder.append(fieldSeparator);
         builder.append(cursor.getKey());
         builder.append(keyValueSeparator);
         builder.append(cursor.getValue());
         count++;
      }
      return builder.toString();
   }

   /**
    * Given map of name/value pairs, collapse into a single string using specified
    * separators:
    *
    *    {prefix}key{keyValueSeparator}value{fieldSeparator}
    */
   public static String collapse(Map<String, String> map,
                                 String prefix,
                                 String keyValueSeparator,
                                 String fieldSeparator)
   {
      StringBuilder builder = new StringBuilder();
      int count = 0;
      for (Map.Entry<String, String> cursor : map.entrySet())
      {
         if (count != 0)
            builder.append(fieldSeparator);
         builder.append(prefix);
         builder.append(cursor.getKey());
         builder.append(keyValueSeparator);
         builder.append(cursor.getValue());
         count++;
      }
      return builder.toString();
   }


   public static String prettyCamel(String string)
   {
      if (isNullOrEmpty(string))
         return string;

      if (string.equals(string.toUpperCase()))
         return string;

      String result = string.replaceAll("\\s*([A-Z])", " $1");
      return StringUtil.substring(result, 0, 1).toUpperCase() +
             StringUtil.substring(result, 1);
   }

   public static native String escapeRegex(String regexString) /*-{
      var utils = $wnd.require("mode/utils");
      return utils.escapeRegExp(regexString);
   }-*/;

   public static String getIndent(String line)
   {
      return RE_INDENT.match(line, 0).getGroup(0);
   }

   public static String truncate(String string, int targetLength, String suffix)
   {
      if (string.length() <= targetLength)
         return string;

      int truncatedSize = targetLength - suffix.length();
      if (truncatedSize < 0)
         return string;

      return StringUtil.substring(string, 0, truncatedSize) + suffix;
   }

   public static String truncateLines(String output, int maxLineLength)
   {
      // If truncation isn't enabled, do nothing.
      if (maxLineLength == 0)
         return output;

      // If the size of the output we've received is already below the limit, return early.
      int n = output.length();
      if (n <= maxLineLength)
         return output;

      // Check for the first newline. If we don't find anything,
      // we can just substring the string itself.
      int rhs = output.indexOf("\n");
      if (rhs == -1)
         return output.substring(0, maxLineLength) + " ... <truncated>";

      // Iterate over all of the newlines within the output text.
      // For each string, pull out the relevant substring, and then
      // truncate it if appropriate. Build the result as an array
      // of strings which we'll later join into a final string.
      JsVectorString result = JsVectorString.createVector();

      int lhs = 0;
      while (rhs != -1)
      {
         // Grab the (possibly truncated) substring within.
         String value = (rhs - lhs > maxLineLength)
            ? output.substring(lhs, lhs + maxLineLength) + " ... <truncated>"
            : output.substring(lhs, rhs);
         result.push(value);

         // Look for the next newline.
         lhs = rhs + 1;
         rhs = output.indexOf("\n", lhs);
      }

      // Add the final bit of text following the last newline found in the line.
      String value = (n - lhs > maxLineLength)
         ? output.substring(lhs, lhs + maxLineLength) + " ... <truncated>"
         : output.substring(lhs);
      result.push(value);

      // Finally, join it all back together.
      return result.join("\n");
   }

   public static boolean isOneOf(String string, String... candidates)
   {
      for (String candidate : candidates)
         if (candidate == string)
            return true;
      return false;
   }

   public static boolean isOneOf(char ch, char... candidates)
   {
      for (char candidate : candidates)
         if (ch == candidate)
            return true;
      return false;
   }

   /**
    * A better implementation of isLetter -- the default GWT version doesn't support non-English characters.
    * Adapted from: https://github.com/gwtproject/gwt/issues/1989
    * @param c the character to check
    * @return whether the character represents an alphabetic symbol.
    */
   public static boolean isLetter(char c)
   {
      int val = (int) c;

      return MathUtil.inRange(val, 65, 90)     ||
             MathUtil.inRange(val, 97, 122)    ||
             MathUtil.inRange(val, 192, 687)   ||
             MathUtil.inRange(val, 900, 1159)  ||
             MathUtil.inRange(val, 1162, 1315) ||
             MathUtil.inRange(val, 1329, 1366) ||
             MathUtil.inRange(val, 1377, 1415) ||
             MathUtil.inRange(val, 1425, 1610);
   }

   public static String makeRandomId(int length)
   {
      String alphanum = "0123456789abcdefghijklmnopqrstuvwxyz";
      String id = "";
      for (int i = 0; i < length; i++)
      {
         id += alphanum.charAt((int)(Math.random() * alphanum.length()));
      }
      return id;
   }

   public static String ensureQuoted(String string)
   {
      String[] quotes = new String[] { "\"", "'", "`" };
      for (String quote : quotes)
         if (string.startsWith(quote) && string.endsWith(quote))
            return string;

      return "\"" + string.replaceAll("\"", "\\\\\"") + "\"";
   }

   public static String stringValue(String string)
   {
      String[] quotes = new String[] { "\"", "'", "`" };
      for (String quote : quotes)
      {
         if (string.startsWith(quote) && string.endsWith(quote))
         {
            String substring = StringUtil.substring(string, 1, string.length() - 1);
            return substring.replaceAll("\\\\" + quote, quote);
         }
      }

      return string;
   }

   public static native String encodeURI(String string) /*-{
      return $wnd.encodeURI(string);
   }-*/;

   public static native String encodeURIComponent(String string) /*-{
      return $wnd.encodeURIComponent(string);
   }-*/;


   public static native String normalizeNewLines(String string) /*-{
      return string.replace(/\r\n|\n\r|\r/g, "\n");
   }-*/;

   /**
    * Convert string line endings to carriage returns to mimic keyboard entry
    * of text on Windows.
    */
   public static native String normalizeNewLinesToCR(String string) /*-{
      return string.replace(/\r\n|\n\r|\n/g, "\r");
   }-*/;

   public static native JsArrayString split(String string, String delimiter) /*-{
      return string.split(delimiter);
   }-*/;

   public static final HashMap<String, String> COMPLEMENTS =
         makeComplementsMap();

   /**
    * Computes a 32-bit CRC checksum from an arbitrary string.
    *
    * @param str The string on which to compute the checksum
    * @return The checksum value, as a hexadecimal string
    */
   public static native String crc32(String str)/*-{
      // based on: https://stackoverflow.com/questions/18638900/javascript-crc32
      var genCrc32Table = function()
      {
         var c, crcTable = [];
         for (var n = 0; n < 256; n++)
         {
            c = n;
            for (var k = 0; k < 8; k++)
            {
                c = ((c&1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1));
            }
            crcTable[n] = c;
         }
         return crcTable;
      }

      var crcTable = $wnd.rs_crc32Table || ($wnd.rs_crc32Table = genCrc32Table());
      var crc = 0 ^ (-1);

      for (var i = 0; i < str.length; i++ )
      {
         crc = (crc >>> 8) ^ crcTable[(crc ^ str.charCodeAt(i)) & 0xFF];
      }

      return ((crc ^ (-1)) >>> 0).toString(16);
   }-*/;

   // Count newlines in a string
   public static native int newlineCount(String string)
   /*-{
      var count = 0;

      for (var index = string.indexOf('\n', 0);
           index !== -1;
           index = string.indexOf('\n', index + 1))
      {
          count++;
      }

      return count;
   }-*/;

   // Automatically detect the indent size within a document (for documents
   // indented with spaces). If the document appears to be use tabs for
   // indentation, this function will return -1.
   public static int detectIndent(JsArrayString lines)
   {
      // map indents -> counts
      SafeMap<Integer, Integer> indentMap = new SafeMap<>();

      // use the first 1000 lines in the document
      int end = Math.min(lines.length(), 1000);

      // detect tab counts separately
      int indentedLineCount = 0;
      int tabIndentCount = 0;

      for (int i = 0; i < end; i++)
      {
         String line = lines.get(i);
         String indent = StringUtil.getIndent(line);

         // detect tab indent separately
         if (indent.startsWith("\t"))
         {
            tabIndentCount++;
            continue;
         }

         // skip lines with no indent or unlikely indent
         int indentSize = indent.length();
         if (indentSize == 0 || indentSize > 8)
            continue;

         // update indent count
         if (!indentMap.containsKey(indentSize))
            indentMap.put(indentSize, 0);
         int count = indentMap.get(indentSize);
         indentMap.put(indentSize, count + 1);
         indentedLineCount++;
      }

      // if we only saw a few lines were indented, assume we don't
      // have enough information to provide a guess
      if (indentedLineCount < 5)
         return -1;

      // now, we want to try and detect what indentation pattern is most common.
      // for example, in a document with two-space indent, we should see indents
      // like '2, 4, 6, ...'; in a document with three-space indent, we should see
      // '3, 6, 9, ...'. note that we'll need to account for vertical alignment
      // in the detected indentation as well.

      int detectedIndentSize = 0;
      int detectedIndentScore = 0;
      for (int potentialIndent : new int[] { 2, 3, 4, 8 })
      {
         int score = 0;
         for (Map.Entry<Integer, Integer> entry : indentMap.entrySet())
         {
            int indentSize = entry.getKey();
            int indentCount = entry.getValue();

            if ((indentSize % potentialIndent) == 0)
               score += indentCount;
         }

         // record if this is the highest scoring indent
         if (score >= detectedIndentScore)
         {
            detectedIndentSize = potentialIndent;
            detectedIndentScore = score;
         }
      }

      if (tabIndentCount > detectedIndentSize)
         return -1;

      return detectedIndentSize;
   }

   // The width of a tab character in a document found to use mixed
   // indentation, unless tabs were given another width.
   public static final int MIXED_INDENT_TAB_WIDTH = 8;

   // Detect "mixed" indentation, the style of R's own sources: a tab character
   // is 8 columns wide but one level of indentation is narrower, so shallow
   // lines are indented with spaces and deeper ones with tabs, then spaces.
   // Returns the indent size, or -1 if the document doesn't look like that
   // when its tabs are 'tabWidth' columns wide.
   public static int detectMixedIndent(JsArrayString lines, int tabWidth)
   {
      // A level has to land on the tab stops for tabs to stand in for levels,
      // so only the widths that divide the tab are candidates. Spaces of any
      // other width align something, such as the arguments of a call.
      int narrowestIndent = -1;
      for (int size = 2; size < tabWidth && narrowestIndent == -1; size++)
      {
         if (tabWidth % size == 0)
            narrowestIndent = size;
      }

      if (narrowestIndent == -1)
         return -1;

      // use the first 1000 lines in the document
      int end = Math.min(lines.length(), 1000);

      // lines indented only with spaces, by indent size
      int[] spaceIndentCounts = new int[tabWidth];
      int wideSpaceIndentCount = 0;
      int tabIndentCount = 0;

      // lines indented with spaces right before or after a line indented with
      // one tab, by indent size
      int[] nextToTabCounts = new int[tabWidth];
      String previousIndent = "";

      for (int i = 0; i < end; i++)
      {
         String line = lines.get(i);

         // whitespace on a line of its own is not how anything is indented
         if (line.trim().isEmpty())
            continue;

         String indent = StringUtil.getIndent(line);
         if (indent.equals("\t") && isNarrowSpaceIndent(previousIndent, tabWidth))
            nextToTabCounts[previousIndent.length()]++;
         else if (previousIndent.equals("\t") && isNarrowSpaceIndent(indent, tabWidth))
            nextToTabCounts[indent.length()]++;

         previousIndent = indent;

         if (indent.isEmpty())
            continue;

         if (indent.startsWith("\t"))
            tabIndentCount++;
         else if (indent.indexOf('\t') != -1)
            continue;
         else if (indent.length() < tabWidth)
            spaceIndentCounts[indent.length()]++;
         else
            wideSpaceIndentCount++;
      }

      int commonIndent = narrowestIndent;
      for (int size = narrowestIndent; size < tabWidth; size++)
      {
         boolean isMoreCommon =
               tabWidth % size == 0 &&
               spaceIndentCounts[size] > spaceIndentCounts[commonIndent];

         if (isMoreCommon)
            commonIndent = size;
      }

      // The most common indent is one level, unless a good share of lines sit
      // at a fraction of it: then it is a deeper level, in a document that has
      // more lines inside its nested blocks than around them.
      int indentSize = commonIndent;
      for (int size = 2; size < commonIndent; size++)
      {
         boolean isLevel =
               commonIndent % size == 0 &&
               spaceIndentCounts[size] * 4 >= spaceIndentCounts[commonIndent];

         if (isLevel)
         {
            indentSize = size;
            break;
         }
      }

      int indentCount = 0;
      for (int size = indentSize; size < tabWidth; size += indentSize)
         indentCount += spaceIndentCounts[size];

      // need a reasonable number of both kinds of line to go on, with lines
      // at the first level itself: deeper ones alone could be alignment
      if (spaceIndentCounts[indentSize] < 5 || tabIndentCount < 5)
         return -1;

      // spaces across a whole tab stop mean tabs aren't used for indentation;
      // this is a document indented with spaces that has some stray tabs
      if (wideSpaceIndentCount * 10 > tabIndentCount)
         return -1;

      // few lines at the first level mean spaces are only used for alignment;
      // this is a document indented with one tab per level
      if (indentCount * 10 < tabIndentCount)
         return -1;

      // A tab has to be seen standing for the level after the last one that
      // is written in spaces. Tabs that only ever sit next to shallower lines
      // are something else, such as the lines of a string.
      if (nextToTabCounts[tabWidth - indentSize] < 2)
         return -1;

      return indentSize;
   }

   private static boolean isNarrowSpaceIndent(String indent, int tabWidth)
   {
      return indent.indexOf('\t') == -1 && indent.length() < tabWidth;
   }

   /**
    * Compare two strings, works if one or both strings are null.
    * @param str1
    * @param str2
    * @return true if non-null strings are equal, or both are null
    */
   public static native boolean equals(String str1, String str2) /*-{
      return str1 == str2;
   }-*/;

   /**
    * Compare two strings, ignoring case. Works if one or both strings are null.
    *
    * @param str1
    * @param str2
    * @return true if non-null strings are equal, ignoring case, or both are null.
    */
   public static boolean equalsIgnoreCase(String str1, String str2)
   {
      if (str1 == null)
         return (str2 == null);

      return str1.equalsIgnoreCase(str2);
   }

   public static String dequote(String string)
   {
      return dequote(string, "\\\\");
   }

   public static String dequote(String string, String escape)
   {
      for (String delimiter : new String[] { "\"", "'", "`" })
         if (string.startsWith(delimiter) && string.endsWith(delimiter))
            return StringUtil
                  .substring(string, 1, string.length() - 1)
                  .replaceAll(escape + delimiter, delimiter);

      return string;
   }

   /**
    * @param path string to encode
    * @param encodeLeadingTilde if false, don't encode leading ~
    * @return Escaped string that can be passed on bash command-line.
    *
    * Determined special characters to encode from bash manpage.
    *
    * Does not support embedded newlines. Posix only.
    */
   public static String escapeBashPath(String path, boolean encodeLeadingTilde)
   {
      if (StringUtil.isNullOrEmpty(path))
         return "";

      String prefix = "";
      if (!encodeLeadingTilde && path.startsWith("~"))
      {
         prefix = "~";
         path = StringUtil.substring(path, 1);
      }

      return prefix + BASH_RESERVED_CHAR.replaceAll(path, match -> "\\" + match.getValue());
   }

   /**
    * Checks if a character is at a given position in a string. Will not throw an exception
    * if attempting to look at an invalid index, or if the input string is null.
    * @param str String to examine
    * @param ch Character to find at given position
    * @param pos Position to check
    * @return true if ch is found at pos in str
    */
   public static boolean isCharAt(String str, char ch, int pos)
   {
      if (isNullOrEmpty(str))
         return false;

      if (pos < 0 || pos >= str.length())
         return false;

      return str.charAt(pos) == ch;
   }

   /**
    * Prior to GWT 2.8.2, the String.charAt method was not range-checked and would not
    * throw exceptions when invoked with an out-of-range position. We have code that assumes
    * this old behavior.
    *
    * Starting with 2.8.2 it will throw StringIndexOutOfBoundsException per Java standard.
    * In cases where it's not obvious how to safely switch to the new behavior, this method
    * can be substituted.
    */
   public static char charAt(String str, int pos)
   {
      if (pos < 0 || pos >= str.length())
         return '\0';

      return str.charAt(pos);
   }

   /**
    * GWT 2.10 changed String.substring to behave more like Java: it now throws an exception
    * if the start or end index is out of range. If you need the old behavior use the following
    * methods, instead.
    */
   public static native String substring(String str, int indexStart, int indexEnd) /*-{
      return str.substr(indexStart, indexEnd - indexStart);
   }-*/;

   public static native String substring(String str, int indexStart) /*-{
      return str.substr(indexStart);
   }-*/;

   public static String substring(StringBuilder str, int indexStart, int indexEnd)
   {
      return substring(str.toString(), indexStart, indexEnd - indexStart);
   }

   public static String substring(StringBuilder str, int indexStart)
   {
      return substring(str.toString(), indexStart);
   }

   /**
    * Convert a string "foo" to "f o o"
    * @param str
    * @return
    */
   public static native String spacedString(String str) /*-{
      return str.split('').join(' ');
   }-*/;

   public static String format(String fmt, Object... objects)
   {
      List<String> strings = new ArrayList<>();
      for (Object object : objects)
      {
         strings.add(object.toString());
      }

      String result = fmt;
      for (int i = 0; i < strings.size(); i += 2)
      {
         String target = "{" + strings.get(i) + "}";
         String replacement = strings.get(i + 1);
         result = result.replace(target, replacement);
      }

      return result;
   }

   public static final String nullCoalesce(String value, String defaultValue)
   {
      return value == null ? defaultValue : value;
   }

   public static final String ensureColonSuffix(String text)
   {
      if (text == null)
         return null;

      if (text.trim().isEmpty())
         return "";

      Match match = RE_TRAILING_COLON.match(text, 0);
      if (match == null)
         text = text + ":";

      return text;
   }

   /**
    * Perform a natural order comparison between two strings. Natural ordering
    * preserves ascending numbers, such that e.g. item10 comes after item9.
    *
    * @param str1 The source string
    * @param str2 The target string
    * @return
    */
   public static native int naturalOrderCompare(String str1, String str2) /*-{
      // Coerce null/undefined to empty
      var val1 = str1 ? str1 : "";
      var val2 = str2 ? str2 : "";
      return val1.localeCompare(val2, [], { "numeric": true });
   }-*/;

   private static final Pattern RE_LEADING_WHITESPACE  = Pattern.create("^\\s+", "");
   private static final Pattern RE_TRAILING_WHITESPACE = Pattern.create("\\s+$", "");

   private static final NumberFormat FORMAT = NumberFormat.getFormat("0.#");
   private static final NumberFormat PRETTY_NUMBER_FORMAT = NumberFormat.getFormat("#,##0.#####");
   private static final DateTimeFormat FALLBACK_DATE_FORMAT = DateTimeFormat.getFormat("MMM d, yyyy, h:mm a");
   private static final Pattern RE_INDENT = Pattern.create("^\\s*", "");
   private static final Pattern BASH_RESERVED_CHAR = Pattern.create("[^a-zA-Z0-9,._+@%/-]");
   private static final Pattern RE_TRAILING_COLON = Pattern.create(":\\s*$", "");
   private static final CoreClientConstants constants_ = GWT.create(CoreClientConstants.class);
}
