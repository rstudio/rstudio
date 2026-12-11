#
# GlobalCallingHandlers.R
#
# Copyright (C) 2025 by Posit Software, PBC
#
# Unless you have received this program directly from Posit Software pursuant
# to the terms of a commercial license agreement with Posit Software, then
# this program is licensed to you under the terms of version 3 of the
# GNU Affero General Public License. This program is distributed WITHOUT
# ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
# MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
# AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
#
#


# Make sure these are in sync with AnsiEscapes.hpp.
.rs.setVar("ansiEscapeGroup", list(
   error   = "\033G1;",
   warning = "\033G2;",
   message = "\033G3;",
   end     = "\033g"
))

.rs.setVar("ansiEscapeHighlight", list(
   error   = "\033H1;",
   warning = "\033H2;",
   message = "\033H3;",
   end     = "\033h"
))


.rs.addFunction("globalCallingHandlers.handlers", function()
{
   pref <- .rs.uiPrefs$consoleHighlightConditions$get()
   if (identical(pref, "errors_warnings_messages"))
   {
      list(
         error   = .rs.globalCallingHandlers.onError,
         warning = .rs.globalCallingHandlers.onWarning,
         message = .rs.globalCallingHandlers.onMessage
      )
   }
   else if (identical(pref, "errors_warnings"))
   {
      list(
         error   = .rs.globalCallingHandlers.onError,
         warning = .rs.globalCallingHandlers.onWarning
      )
   }
   else if (identical(pref, "errors"))
   {
      list(
         error   = .rs.globalCallingHandlers.onError
      )
   }
   else
   {
      list()
   }
})

.rs.addFunction("globalCallingHandlers.initialize", function()
{
   # NOTE: The body of this function is evaluated directly at the top level
   # (see installGlobalCallingHandlers() in SessionInit.cpp), as global calling
   # handlers must attach to R's top-level context. An error raised here would
   # escape as a longjmp through the C++ frames of session initialization, so
   # resolve handlers inside tryCatch() first. Registration itself must run
   # outside of it, since globalCallingHandlers() refuses to run with local
   # condition handlers on the stack. It can still fail if a caller installed
   # handlers, so the C++ side does this last, after deferred initialization.
   # As the body runs in the restored global environment, it must not create
   # bindings or rely on unqualified base functions that the workspace can mask.
   base::do.call(
      base::globalCallingHandlers,
      base::tryCatch(
         .rs.globalCallingHandlers.handlers(),
         error = function(cnd)
         {
            # Reporting the failure must not let another error escape.
            base::tryCatch(
               .rs.logWarningMessage(
                  "Failed to initialize global calling handlers: %s",
                  base::conditionMessage(cnd)
               ),
               error = function(cnd) NULL
            )
            base::list()
         }
      )
   )
})

.rs.addFunction("globalCallingHandlers.initializeCall", function()
{
   body(.rs.globalCallingHandlers.initialize)
})

.rs.addFunction("globalCallingHandlers.onError", function(cnd)
{
   .rs.globalCallingHandlers.onErrorImpl(cnd)
})

.rs.addFunction("globalCallingHandlers.onErrorImpl", function(cnd)
{
   .Call("rs_errorOutputPending", PACKAGE = "(embedding)")

   # rlang prints an error's message itself, unless error messages are turned
   # off, and then stops with an empty one; keep the text it prints, which is
   # what the error box has to replace (#19995)
   if (inherits(cnd, "rlang_error") && !identical(getOption("show.error.messages"), FALSE))
      .Call("rs_captureErrorOutput", PACKAGE = "(embedding)")
})

.rs.addFunction("globalCallingHandlers.onWarning", function(cnd)
{
   .rs.globalCallingHandlers.onWarningImpl(cnd)
})

.rs.addFunction("globalCallingHandlers.onWarningImpl", function(cnd)
{
   if (.rs.globalCallingHandlers.shouldHandleWarning(cnd))
   {
      msg <- .rs.globalCallingHandlers.formatCondition(cnd, "Warning", "warning")
      writeLines(msg, con = stderr())
      invokeRestart("muffleWarning")
   }
})

.rs.addFunction("globalCallingHandlers.onMessage", function(cnd)
{
   .rs.globalCallingHandlers.onMessageImpl(cnd)
})

.rs.addFunction("globalCallingHandlers.onMessageImpl", function(cnd)
{
   if (.rs.globalCallingHandlers.shouldHandleMessage(cnd))
   {
      msg <- .rs.globalCallingHandlers.formatCondition(cnd, NULL, "message")
      cat(msg, file = stderr())
      invokeRestart("muffleMessage")
   }
})

.rs.addFunction("globalCallingHandlers.shouldHandleWarning", function(cnd)
{
   pref <- .rs.uiPrefs$consoleHighlightConditions$get()
   if (!grepl("warnings", pref, fixed = TRUE))
      return(FALSE)
   
   # If the user is opting into bundling warnings, just let the default
   # R warning handler take over. We also need to ignore if warnings are
   # disabled entirely (via a negative value for the option).
   #
   # Similarly, this handler will be invoked for warnings even when warn >= 2,
   # but in this scenario we want treat warnings as errors, and so we should
   # avoid invoking the handler here.
   warn <- getOption("warn", default = 0L)
   if (warn <= 0L || warn >= 2L)
      return(FALSE)
   
   # I can't imagine anyone is actually using this in the wild, but...
   expr <- getOption("warning.expression", default = NULL)
   if (!is.null(expr))
      return(FALSE)
   
   # rlang doesn't apply any custom styles to emitted warnings,
   # so handle warnings even if they have custom classes
   TRUE
})

.rs.addFunction("globalCallingHandlers.shouldHandleMessage", function(cnd)
{
   pref <- .rs.uiPrefs$consoleHighlightConditions$get()
   if (!grepl("messages", pref, fixed = TRUE))
      return(FALSE)
   
   !inherits(cnd, "rlang_message")
})

.rs.addFunction("globalCallingHandlers.formatCondition", function(cnd, label, type)
{
   msg <- conditionMessage(cnd)
   text <- if (is.null(label))
   {
      msg
   }
   else if (is.null(conditionCall(cnd)))
   {
      # Hacky way to respect R's available translations while only colouring
      # the first word in the prefix
      prefix <- gettext(sprintf("%s: ", label), domain = "R")
      colonIndex <- regexpr(":", prefix, fixed = TRUE)
      lhs <- substr(prefix, 1L, colonIndex - 1L)
      rhs <- substr(prefix, colonIndex, .Machine$integer.max)
      prefix <- paste0(.rs.globalCallingHandlers.highlight(lhs, type), rhs)
      sprintf("%s%s", prefix, msg)
   }
   else
   {
      # Hacky way to respect R's available translations while only colouring
      # the first word in the prefix
      prefix <- gettext(sprintf("%s in ", label), domain = "R")
      parts <- strsplit(prefix, " ", fixed = TRUE)[[1L]]
      parts[[1L]] <- .rs.globalCallingHandlers.highlight(parts[[1L]], type)
      prefix <- paste(parts, collapse = " ")
      
      # R seems to just use the first line of the deparsed call?
      cll <- .rs.deparseCall(conditionCall(cnd))[[1L]]
      header <- sprintf("%s %s :", prefix, cll)
      if (nchar(header) + nchar(msg) >= 77L)
         sprintf("%s\n  %s", header, msg)
      else
         sprintf("%s %s", header, msg)
   }
   
   .rs.globalCallingHandlers.group(text, type)
})

.rs.addFunction("globalCallingHandlers.group", function(text, type)
{
   paste0(.rs.ansiEscapeGroup[[type]], text, .rs.ansiEscapeGroup[["end"]])
})

.rs.addFunction("globalCallingHandlers.highlight", function(text, type = "error")
{
   paste0(.rs.ansiEscapeHighlight[[type]], text, .rs.ansiEscapeHighlight[["end"]])
})


.rs.addFunction("globalCallingHandlers.makePrefixRegex", function(prefixes, type)
{
   # We construct a regular expression by taking the input prefix, translating
   # it into the user's current language, and then formatting / escaping that
   # as a Boost regular expression (intended as a PCRE regex). Note that we use
   # \Q and \E escapes to support quoting of the translated text, just to avoid
   # potential issues if the translation were to also have characters that had
   # a special interpretation in a regular expression.
   
   patterns <- vapply(prefixes, function(prefix)
   {
      # translate into the user's current language
      translated <- gettext(prefix$sourceText, domain = "R")
      
      # check for a highlight rule; if we have one, apply it
      if (!is.null(prefix$highlightUntil))
      {
         index <- regexpr(prefix$highlightUntil, translated, fixed = TRUE)
         if (index > 0)
         {
            translated <- sprintf(
               "\\E(\\Q%s\\E)\\Q%s",
               substr(translated, 1L, index - 1L),
               substr(translated, index, nchar(translated))
            )
         }
      }
      
      # return translated text, with potential highlights inserted
      translated
      
   }, FUN.VALUE = character(1), USE.NAMES = FALSE)
   
   # replace '%d' -- a sequence of digits
   patterns <- gsub("%d", "\\E\\d+\\Q", patterns, fixed = TRUE)

   # replace '%s' -- %s' is usually intended to be a placeholder for
   # a deparsed call, so in theory can be just about anything...
   patterns <- gsub("%s", "\\E\\S+\\Q", patterns, fixed = TRUE)

   # put it all together
   patterns <- paste0("\\Q", patterns, "\\E")
   
   # put it together into a single regex
   sprintf("^(?:%s)", paste(patterns, collapse = "|"))
})

.rs.addFunction("globalCallingHandlers.reErrorPrefix", function()
{
   # NOTE: 'sourceText' below is chosen to match the source text used for
   # translations used by base R
   prefixes <- list(
      
      list(
         sourceText     = "Error: ",
         highlightUntil = ":"
      ),
      
      list(
         sourceText     = "Error in ",
         highlightUntil = " "
      ),
      
      list(
         sourceText     = "Error in %s : ",
         highlightUntil = " "
      ),
      
      list(
         sourceText     = "Error in %s (from %s) : ",
         highlightUntil = " "
      ),
      
      list(
         sourceText     = "Error during wrapup: ",
         highlightUntil = ":"
      )
      
   )
   
   .rs.globalCallingHandlers.makePrefixRegex(prefixes, type = "error")
})

.rs.addFunction("globalCallingHandlers.reWarningPrefix", function()
{
   # NOTE: 'sourceText' below is chosen to match the source text used for
   # translations used by base R
   prefixes <- list(
      
      list(
         sourceText     = "Warning:",
         highlightUntil = ":"
      ),
      
      list(
         sourceText     = "Warning message:",
         highlightUntil = ":"
      ),
      
      list(
         sourceText = "Warning messages:",
         highlightUntil = ":"
      ),
      
      list(
         sourceText = "Warning in %s :",
         highlightUntil = " "
      ),
      
      list(
         sourceText = "There was %d warning (use warnings() to see it)",
         highlightUntil = NULL
      ),
      
      list(
         sourceText = "There were %d warnings (use warnings() to see them)",
         highlightUntil = NULL
      ),
      
      list(
         sourceText = "There were %d or more warnings (use warnings() to see the first %d)",
         highlightUntil = NULL
      )

   )
   
   .rs.globalCallingHandlers.makePrefixRegex(prefixes, type = "warning")
})

.rs.addFunction("globalCallingHandlers.reInAdditionPrefix", function()
{
   prefixes <- list(
      
      list(
         sourceText     = "In addition: ",
         highlightUntil = NULL
      )
      
   )
   
   .rs.globalCallingHandlers.makePrefixRegex(prefixes, type = "warning")
})
