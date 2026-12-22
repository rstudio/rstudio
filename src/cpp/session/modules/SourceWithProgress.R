#
# SourceWithProgress.R
#
# Copyright (C) 2022 by Posit Software, PBC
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

.rs.emitProgress <- function(kind, arg, con) {
   if (!is.null(con)) {
      cat(paste0("__rs_progress_0__ ", kind, " __ ", arg, 
                 " __rs_progress_1__\n"), file = con)
   }
}

.rs.sourceWithProgress <- function(script,               # path to R script
                                   encoding = "unknown", # character encoding of script
                                   con = NULL,           # connection to write progress
                                   importRdata = NULL,   # workspace to import on start
                                   exportRdata = NULL,   # workspace to export when done
                                   rwsModule = NULL)     # rws module to load, if using rws
{
   if (!is.null(rwsModule))
   {
      # The parent may have loaded the module before an upgrade removed it.
      # Base R files still work, and the package can read an rws import.
      tryCatch(
         .rs.rws.load(rwsModule),
         error = function(e) message("Could not load the rws module: ", conditionMessage(e))
      )
   }

   # parse the script
   statements <- parse(file = script, keep.source = TRUE, encoding = encoding)
   units <- length(statements)
   unit <- 0

   # add extra steps for importing/exporting
   if (!is.null(importRdata))
      units <- units + 1
   if (!is.null(exportRdata))
      units <- units + 1

   # notify host process of 
   .rs.emitProgress("count", units, con)

   if (!is.null(importRdata)) {
      # indicate that we're importing the requested env
      .rs.emitProgress("section", "Importing environment", con)
      .rs.loadEnvironment(importRdata, globalenv())

      # clear progress text and advance marker
      unit <- unit + 1
      .rs.emitProgress("section", "", con)
      .rs.emitProgress("statement", unit, con)
   }

   # find the sections
   lines <- readLines(con = script, encoding = encoding, warn = FALSE)
   sections <- regmatches(lines, regexec("^\\s*#+ (.+) -----*$", lines))
   sectLines <- which(sapply(sections, length) > 0)

   # evaluate each statement
   for (idx in seq_along(statements)) {
      # check to see if this is the first statement in a section
      ref <- attr(statements[idx], "srcref", exact = TRUE)
      if (!is.null(ref)) {
         line <- ref[[1]][[1]]

         # look for sections that begin above this line
         candidates <- which(sectLines <= line)

         if (length(candidates) > 0) {
            # find line on which section starts
            line <- sectLines[[length(candidates)]]

            # emit indicator that we've started this section
            .rs.emitProgress("section", sections[[line]][[2]], con)

            # remove this from the set of sections so we don't emit again
            sectLines <- sectLines[sectLines != line]
         }
      }
      
      # evaluate the statement
      eval(statements[[idx]], envir = globalenv())

      # update progress; statement is complete
      unit <- unit + 1
      .rs.emitProgress("statement", unit, con)
   }

   if (!is.null(exportRdata))
   {
      # export any created values
      .rs.emitProgress("section", "Exporting environment", con)
      .rs.saveEnvironment(globalenv(), exportRdata)

      # update progress
      unit <- unit + 1
      .rs.emitProgress("statement", unit, con)
   }

   .rs.emitProgress("completed", 1, con)
}
