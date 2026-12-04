#
# test-dataviewer.R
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

context("data viewer")

test_that(".rs.formatDataColumnDispatch() iterates over the classes", {
    registerS3method("[", "foo",  function(x, ...) {
        structure(NextMethod(), class = class(x))
    })
    registerS3method("format", "foo", function(x, ...) {
        rep("Hi there!", length(x))
    })
    
    x <- structure("x", class = c("foo", "bar", "character"))
    expect_equal(.rs.formatDataColumnDispatch(x), "Hi there!")
    expect_equal(.rs.formatDataColumn(x, 1, 1), "Hi there!")

    x <- structure("x", class = c("bar", "foo", "character"))
    expect_equal(.rs.formatDataColumnDispatch(x), "Hi there!")
    expect_equal(.rs.formatDataColumn(x, 1, 1), "Hi there!")
})

test_that(".rs.formatDataColumn() truncates lists", {
    col <- list(
        paste0(rep("a", 100), collapse = ""), 
        "small"
    )
    x <- .rs.formatDataColumn(col, 1, 2)
    expect_equal(
        grepl("\\[\\.{3}\\]$", x), 
        c(TRUE, FALSE)
    )
})

# https://github.com/rstudio/rstudio/issues/19117
test_that(".rs.formatDataColumn() sends character values as-is", {
   # the grid escapes control characters for display only; the values it
   # receives are the data, which its tooltip and cell copy rely on
   x <- c("test     this", "a\nb", "e\tf", "C:\\Users", NA)
   expect_equal(.rs.formatDataColumn(x, 1, length(x)), x)
})

test_that(".rs.formatDataColumn() drops format() padding from non-character columns", {
   skip_if_not_installed("survival")

   # format.Surv() pads to a common width despite 'trim = TRUE'
   x <- survival::Surv(c(5, 10, 100), c(0, 1, 0))
   expect_equal(.rs.formatDataColumn(x, 1, 3), c("5+", "10", "100+"))

   # a character column's own leading spaces are data
   x <- I(c("  indented", "x"))
   expect_equal(.rs.formatDataColumn(x, 1, 2), c("  indented", "x"))
})

# https://github.com/rstudio/rstudio/issues/19926
test_that(".rs.formatDataColumn() formats only the rows in the requested page", {
   # stands in for classes built on vctrs (blob, haven_labelled), whose `[`
   # rejects an index past the end where a base vector returns NA
   registerS3method("[", "rs_strict", function(x, i) {
      if (is.logical(i))
         i <- which(i)

      if (any(i > length(x)))
         stop("Can't subset elements past the end.")

      structure(unclass(x)[i], class = class(x))
   })

   x <- structure(c("a", "b", "c", "d", "e"), class = "rs_strict")
   expect_equal(.rs.formatDataColumn(x, 1, 5), c("a", "b", "c", "d", "e"))
   expect_equal(.rs.formatDataColumn(x, 2, 3), c("b", "c", "d"))
   expect_equal(.rs.formatDataColumn(x, 4, 50), c("d", "e"))

   # a page with no rows: the request starts past the end of the column
   expect_equal(.rs.formatDataColumn(x, 6, 0), character())
   expect_equal(.rs.formatDataColumn(x, 11, -5), character())

   # a filter or search that matched nothing leaves a zero-row frame
   df <- data.frame(name = c("Alice", "Bob"), stringsAsFactors = FALSE)
   df$strict <- structure(c("a", "b"), class = "rs_strict")
   out <- .rs.applyTransform(df, c("character|zzz", ""), "", integer(), character())
   expect_equal(nrow(out), 0L)
   expect_equal(.rs.formatDataColumn(out$name, 1, 0), character())
   expect_equal(.rs.formatDataColumn(out$strict, 1, 0), character())
})

test_that(".rs.formatDataColumn() formats a zero-row vctrs column", {
   skip_if_not_installed("vctrs")

   x <- vctrs::new_vctr(integer(), class = "rs_test_vctr")
   expect_equal(.rs.formatDataColumn(x, 1, 0), character())
})

test_that(".rs.findDataFrameAnywhere() returns a data frame or NULL", {
   # the fallback evaluates the name in the global environment
   assign(
      ".rs.test.anywhere",
      list(
         frame  = data.frame(x = 1:3, y = c("a", "b", "c")),
         tibble = structure(data.frame(x = 1:3), class = c("tbl_df", "tbl", "data.frame")),
         chr    = c("a", "b"),
         fn     = function() NULL
      ),
      envir = globalenv()
   )
   on.exit(rm(".rs.test.anywhere", envir = globalenv()), add = TRUE)

   # an expression that finds a data frame, as the help preview sends
   frame <- .rs.findDataFrameAnywhere(".rs.test.anywhere$frame")
   expect_identical(frame, data.frame(x = 1:3, y = c("a", "b", "c")))

   # converted as .rs.findDataFrame() converts a named object
   tibble <- .rs.findDataFrameAnywhere(".rs.test.anywhere$tibble")
   expect_identical(class(tibble), "data.frame")

   chr <- .rs.findDataFrameAnywhere(".rs.test.anywhere$chr")
   expect_identical(class(chr), "data.frame")
   expect_identical(dim(chr), c(2L, 1L))

   # a name that finds something the grid cannot show; reading these as a
   # list of columns left the request without a response (#19929)
   expect_null(.rs.findDataFrameAnywhere(".rs.test.anywhere$fn"))
   expect_null(.rs.findDataFrameAnywhere("Sys.time"))

   # names that find nothing, or that are not evaluated
   expect_null(.rs.findDataFrameAnywhere(".rs.test.anywhere$missing"))
   expect_null(.rs.findDataFrameAnywhere(".rs.test.nosuchobject"))
   expect_null(.rs.findDataFrameAnywhere("data.frame(x = 1)"))
   expect_null(.rs.findDataFrameAnywhere(""))
})

test_that(".rs.formatRowNames() formats only the rows in the requested page", {
   # automatic (compact) row names
   df <- data.frame(x = 1:5)
   expect_equal(.rs.formatRowNames(df, 2, 3), c("2", "3", "4"))
   expect_equal(.rs.formatRowNames(df, 4, 50), c("4", "5"))
   expect_equal(.rs.formatRowNames(df[0, , drop = FALSE], 1, 0), character())

   # explicit row names are sent JSON-quoted
   df <- data.frame(x = 1:3, row.names = c("a", "b", "c"))
   expect_equal(unname(.rs.formatRowNames(df, 2, 2)), c('"b"', '"c"'))
   expect_equal(unname(.rs.formatRowNames(df[0, , drop = FALSE], 1, 0)), character())
})

test_that(".rs.flattenFrame() handles matrices and data frames", {
   tbl1 <- data.frame(x = 1:2)
   df_col <- data.frame(y = 1:2, z = 1:2)
   tbl1$df_col <- df_col
   tbl1$mat_col <- matrix(1:4, ncol = 2)
   flat1 <- .rs.flattenFrame(tbl1)

   # same but matrix has colnames
   tbl2 <- tbl1
   tbl2$mat_col <- matrix(1:4, ncol = 2, dimnames = list(1:2, c("a", "b")))
   flat2 <- .rs.flattenFrame(tbl2)
   
   # further df nesting 
   tbl3 <- tbl2
   df_col$df <- df_col
   tbl3$df_col <- df_col
   flat3 <- .rs.flattenFrame(tbl3)

   expect_equal(names(flat1), c("x", "df_col$y", "df_col$z", "mat_col[, 1]", "mat_col[, 2]"))
   expect_equal(names(flat2), c("x", "df_col$y", "df_col$z", 'mat_col[, "a"]', 'mat_col[, "b"]'))
   expect_equal(names(flat3), c("x", "df_col$y", "df_col$z", "df_col$df$y", "df_col$df$z", 'mat_col[, "a"]', 'mat_col[, "b"]'))
})

test_that(".rs.describeColsByIndex() describes the requested columns", {
   tbl <- data.frame(x = 1:2, y = 1:2, x = 1:2)
   # length includes the always-present rownames column at the front
   expect_equal(length(.rs.describeColsByIndex(tbl, 1)), 2)
   expect_equal(length(.rs.describeColsByIndex(tbl, c(1, 2))), 3)
   expect_equal(length(.rs.describeColsByIndex(tbl, 1:3)), 4)
   # out-of-range indices are dropped
   expect_equal(length(.rs.describeColsByIndex(tbl, c(1, 99))), 2)
   # an empty / all-invalid request falls back to the full frame
   expect_equal(length(.rs.describeColsByIndex(tbl, integer())), 4)
   expect_equal(length(.rs.describeColsByIndex(tbl, c(0, -1))), 4)
})

test_that(".rs.describeColsByIndex() preserves order and reports absolute col_index", {
   tbl <- data.frame(a = 1:2, b = 1:2, c = 1:2, d = 1:2)

   # An arbitrary, non-contiguous request (pinned column first, then a window)
   # is honored in order, and each column carries its absolute index.
   res <- .rs.describeColsByIndex(tbl, c(1, 3, 4))
   expect_equal(length(res), 4)
   expect_equal(res[[1]]$col_type, .rs.scalar("rownames"))
   expect_equal(res[[1]]$col_index, .rs.scalar(0L))
   expect_equal(res[[2]]$col_index, .rs.scalar(1L))
   expect_equal(res[[2]]$col_name, .rs.scalar("a"))
   expect_equal(res[[3]]$col_index, .rs.scalar(3L))
   expect_equal(res[[3]]$col_name, .rs.scalar("c"))
   expect_equal(res[[4]]$col_index, .rs.scalar(4L))
   expect_equal(res[[4]]$col_name, .rs.scalar("d"))

   # The non-paginated path reports contiguous absolute indices by default.
   direct <- .rs.describeCols(tbl)
   expect_equal(direct[[1]]$col_index, .rs.scalar(0L))
   expect_equal(direct[[2]]$col_index, .rs.scalar(1L))
   expect_equal(direct[[5]]$col_index, .rs.scalar(4L))
})

test_that(".rs.describeColsByIndex() returns NULL for empty data frames", {
   tbl <- data.frame()
   expect_equal(.rs.describeColsByIndex(tbl, 1), NULL)
})

test_that(".rs.describeColsByIndex() emits a fingerprint stable across pagination", {
   tbl <- as.data.frame(setNames(
      replicate(20, 1:5, simplify = FALSE),
      paste0("X", 1:20)
   ))
   slice_a <- .rs.describeColsByIndex(tbl, 1:5)
   slice_b <- .rs.describeColsByIndex(tbl, 6:10)
   slice_c <- .rs.describeColsByIndex(tbl, 16:20)

   # The rownames slot is always the first column and is where the
   # fingerprint is attached. Anchor that here so a refactor that moves
   # the slot doesn't make the rest of the test silently pass on NULLs.
   expect_equal(slice_a[[1]]$col_type, .rs.scalar("rownames"))

   # Same underlying frame -> identical fingerprint regardless of slice.
   expect_identical(slice_a[[1]]$cols_fingerprint, slice_b[[1]]$cols_fingerprint)
   expect_identical(slice_a[[1]]$cols_fingerprint, slice_c[[1]]$cols_fingerprint)

   # A different frame produces a different fingerprint.
   other <- data.frame(a = 1:5, b = 1:5, c = 1:5)
   slice_other <- .rs.describeColsByIndex(other, 1:3)
   expect_false(identical(slice_a[[1]]$cols_fingerprint,
                          slice_other[[1]]$cols_fingerprint))

   # describeCols (the non-paginated path) also emits a fingerprint, and it
   # matches the slice-path fingerprint for the same underlying frame.
   direct <- .rs.describeCols(tbl)
   expect_identical(direct[[1]]$cols_fingerprint,
                    slice_a[[1]]$cols_fingerprint)
})

test_that(".rs.describeCols() fingerprint distinguishes hyphen-collisions", {
   # Reassignments like c("a-b", "c") vs c("a", "b-c") must not produce
   # identical fingerprints, otherwise the per-object state check intended
   # to detect object reassignment would silently apply mismatched indices.
   x1 <- setNames(data.frame(1:3, 4:6), c("a-b", "c"))
   x2 <- setNames(data.frame(1:3, 4:6), c("a", "b-c"))
   fp1 <- .rs.describeCols(x1)[[1]]$cols_fingerprint
   fp2 <- .rs.describeCols(x2)[[1]]$cols_fingerprint
   expect_false(identical(fp1, fp2))
})

test_that(".rs.dataViewer.colsFingerprint() reflects column types and factor levels", {
   # Saved filters are typed (numeric ranges, factor level indices), so a
   # column changing type -- or a factor being re-leveled -- with unchanged
   # names must change the fingerprint; otherwise a restored filter is
   # silently applied with the wrong semantics.
   numeric_x <- data.frame(a = 1:3, b = c(1.5, 2.5, 3.5))
   character_x <- data.frame(a = as.character(1:3), b = c(1.5, 2.5, 3.5))
   expect_false(identical(.rs.dataViewer.colsFingerprint(numeric_x),
                          .rs.dataViewer.colsFingerprint(character_x)))

   # Re-leveling a factor changes the meaning of a saved level-index filter.
   levels_ab <- data.frame(f = factor(c("a", "b")))
   levels_ba <- data.frame(f = factor(c("a", "b"), levels = c("b", "a")))
   expect_false(identical(.rs.dataViewer.colsFingerprint(levels_ab),
                          .rs.dataViewer.colsFingerprint(levels_ba)))

   # Same names and same types -> stable fingerprint, even when values differ
   # (saved state should survive plain data edits).
   values_1 <- data.frame(a = 1:3, b = c("x", "y", "z"))
   values_2 <- data.frame(a = 4:6, b = c("p", "q", "r"))
   expect_identical(.rs.dataViewer.colsFingerprint(values_1),
                    .rs.dataViewer.colsFingerprint(values_2))
})

test_that(".rs.dataViewer.colsFingerprint() returns NA for empty/NULL names", {
   # The client treats a null/missing fingerprint as always-mismatch and
   # discards any saved per-object state -- there's no anchor to align
   # positional indices against, so applying them would be unsafe.
   expect_true(is.na(.rs.dataViewer.colsFingerprint(data.frame())))

   noNames <- data.frame(1:3, 4:6)
   names(noNames) <- NULL
   expect_true(is.na(.rs.dataViewer.colsFingerprint(noNames)))

   # Empty character vector (the zero-length-names case the client guards
   # against) must hash to NA, not to digest("")
   expect_true(is.na(.rs.dataViewer.colsFingerprint(structure(list(), names = character()))))
})

test_that(".rs.digest() distinguishes character vectors that concat-collide", {
   # A naive delimiter join would let c("a","b") and c("ab") hash
   # identically; serialize() encodes element boundaries unambiguously
   # so these always differ.
   expect_false(identical(.rs.digest(c("a", "b")), .rs.digest("ab")))
   expect_false(identical(.rs.digest(c("a-b", "c")), .rs.digest(c("a", "b-c"))))

   # Stable across calls.
   expect_identical(.rs.digest(c("x", "y")), .rs.digest(c("x", "y")))
})

test_that(".rs.digest() matches the canonical Adler-32 reference value", {
   # 0x024d0127 is the standard Adler-32 of "abc" -- guards against
   # accidental algorithm drift in the chunked integer rewrite.
   expect_identical(.rs.digest(charToRaw("abc")), "024d0127")

   # Adler-32 of the empty input is defined as 1.
   expect_identical(.rs.digest(raw()), "00000001")

   # Pin a serialize()-routed input. Real callers (colsFingerprint,
   # log-once dedup) pass character vectors. .rs.digest() pins
   # serialize(version = 2L) and zeroes the writer-version field so the
   # hash is stable across R upgrades; if either of those guards is
   # dropped, this expectation will fire on whichever R version doesn't
   # match the value the test was originally pinned against.
   expect_identical(.rs.digest(c("a", "b")), "1732015b")
})

test_that(".rs.digest() zeroes the v2 writer-version field", {
   # serialize(version = 2L) embeds the writer's R version in bytes
   # 7-10 of its output. The character-input path of .rs.digest()
   # zeroes those bytes before hashing so the colsFingerprint
   # persisted alongside data-viewer state stays stable across R
   # upgrades. Verify by reproducing the post-patch bytes manually
   # and feeding them in via the raw path (which hashes directly,
   # without re-patching).
   manuallyPatched <- serialize(c("a", "b"), connection = NULL,
                                ascii = FALSE, version = 2L)
   manuallyPatched[7:10] <- as.raw(0L)
   expect_identical(.rs.digest(c("a", "b")), .rs.digest(manuallyPatched))

   # And without the patch, the writer-version bytes change the hash
   # -- if .rs.digest() ever stops patching, this would silently
   # invalidate every persisted data-viewer state token after an R
   # upgrade.
   unpatched <- serialize(c("a", "b"), connection = NULL,
                          ascii = FALSE, version = 2L)
   expect_false(identical(.rs.digest(c("a", "b")), .rs.digest(unpatched)))
})

test_that(".rs.digest() chunked path matches the recursive Adler-32 spec", {
   # Cross-check the chunked implementation against a byte-at-a-time
   # reference taken straight from the spec. Inputs deliberately span
   # several chunks (chunk size is 1024) and include a non-multiple
   # length so the partial trailing chunk is exercised.
   refAdler32 <- function(bytes) {
      a <- 1L
      b <- 0L
      for (byte in as.integer(bytes))
      {
         a <- (a + byte) %% 65521L
         b <- (b + a) %% 65521L
      }
      sprintf("%04x%04x", b, a)
   }

   uniform <- as.raw(rep(255L, 5000L))
   expect_identical(.rs.digest(uniform), refAdler32(uniform))

   mixed <- as.raw(rep_len(0:255, 5000L))
   expect_identical(.rs.digest(mixed), refAdler32(mixed))

   # Bracket the chunk-size boundary: n=1023 (just under, single short
   # chunk), n=1024 (exact single chunk), n=1025 (two iterations, with
   # a degenerate k=1 trailing chunk). An off-by-one in either
   # `end <- min(pos + size - 1L, n)` or the `pos <= n` loop condition
   # would slip through a multi-chunk test like n=2048 but get caught
   # by at least one of these.
   under <- as.raw(rep_len(0:255, 1023L))
   expect_identical(.rs.digest(under), refAdler32(under))

   exact <- as.raw(rep_len(0:255, 1024L))
   expect_identical(.rs.digest(exact), refAdler32(exact))

   over <- as.raw(rep_len(0:255, 1025L))
   expect_identical(.rs.digest(over), refAdler32(over))

   # Two full chunks -- guards against the chunk-stitching arithmetic
   # (k*a carry between iterations) drifting from the recursive form.
   twoChunks <- as.raw(rep_len(0:255, 2048L))
   expect_identical(.rs.digest(twoChunks), refAdler32(twoChunks))
})

# Helper: strip the rs.scalar class wrapper so tests can compare against
# bare R values without forcing every expect_equal to know the wrapping.
.rs.summarize.bare <- function(x) {
   if (is.null(x)) return(NULL)
   unclass(x)
}

test_that(".rs.summarizeColumn() reports out-of-range column indices", {
   df <- data.frame(x = 1:3, y = letters[1:3], stringsAsFactors = FALSE)
   expect_true(!is.null(.rs.summarizeColumn(df, 0)$error))
   expect_true(!is.null(.rs.summarizeColumn(df, -1)$error))
   expect_true(!is.null(.rs.summarizeColumn(df, 99)$error))
})

test_that(".rs.summarizeColumn() summarizes numeric columns", {
   df <- data.frame(x = c(1, 2, NA, 4, 5))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n), 5L)
   expect_equal(.rs.summarize.bare(r$n_na), 1L)
   expect_equal(.rs.summarize.bare(r$n_unique), 4L)
   expect_equal(.rs.summarize.bare(r$min), 1)
   expect_equal(.rs.summarize.bare(r$max), 5)
   expect_equal(.rs.summarize.bare(r$mean), 3)
   expect_equal(.rs.summarize.bare(r$median), 3)
})

test_that(".rs.summarizeColumn() handles all-NA numeric columns without producing min/max", {
   df <- data.frame(x = NA_real_)
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n), 1L)
   expect_equal(.rs.summarize.bare(r$n_na), 1L)
   expect_null(r$min)
   expect_null(r$max)
   expect_null(r$mean)
})

test_that(".rs.summarizeColumn() summarizes character columns", {
   df <- data.frame(
      x = c("apple", "banana", "", NA, "cherry"),
      stringsAsFactors = FALSE
   )
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n_unique), 4L)
   expect_equal(.rs.summarize.bare(r$min_length), 0L)
   expect_equal(.rs.summarize.bare(r$max_length), 6L)
   # n_empty counts only "" not NA values
   expect_equal(.rs.summarize.bare(r$n_empty), 1L)
})

test_that(".rs.summarizeColumn() preserves factor level order and aligns counts", {
   # Use a non-alphabetical level ordering to confirm we don't sort.
   df <- data.frame(
      x = factor(c("medium", "high", "low", "medium", "low", "low"),
                 levels = c("low", "medium", "high"))
   )
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(r$top_levels, c("low", "medium", "high"))
   # top_counts must align positionally with top_levels.
   expect_equal(r$top_counts, c(3L, 2L, 1L))
   expect_null(r$truncated)
})

test_that(".rs.summarizeColumn() truncates factors with > 50 levels and flags truncated", {
   lvls <- sprintf("L%03d", 1:75)
   df <- data.frame(x = factor(sample(lvls, 200, replace = TRUE), levels = lvls))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(length(r$top_levels), 50L)
   expect_equal(length(r$top_counts), 50L)
   # Truncation preserves encoding order: first 50 levels, in order.
   expect_equal(r$top_levels, lvls[1:50])
   expect_equal(.rs.summarize.bare(r$truncated), TRUE)
})

test_that(".rs.summarizeColumn() summarizes logical columns", {
   df <- data.frame(x = c(TRUE, TRUE, FALSE, NA, TRUE))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n_true), 3L)
   expect_equal(.rs.summarize.bare(r$n_false), 1L)
})

test_that(".rs.summarizeColumn() summarizes Date columns", {
   df <- data.frame(x = as.Date(c("2024-01-01", "2024-06-15", NA, "2024-12-31")))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$min), "2024-01-01")
   expect_equal(.rs.summarize.bare(r$max), "2024-12-31")
})

test_that(".rs.summarizeColumn() summarizes POSIXct columns", {
   df <- data.frame(x = as.POSIXct(c("2024-01-01 09:00:00", "2024-06-15 17:30:00"),
                                   tz = "UTC"))
   r <- .rs.summarizeColumn(df, 1)
   expect_match(.rs.summarize.bare(r$min), "^2024-01-01")
   expect_match(.rs.summarize.bare(r$max), "^2024-06-15")
   # The display timezone is surfaced for the expanded summary.
   expect_equal(.rs.summarize.bare(r$tz), "UTC")
})

test_that(".rs.summarizeColumn() omits tz for Date columns", {
   df <- data.frame(x = as.Date(c("2024-01-01", "2024-06-15")))
   r <- .rs.summarizeColumn(df, 1)
   expect_match(.rs.summarize.bare(r$min), "^2024-01-01")
   expect_null(r$tz)
})

test_that(".rs.summarizeColumn() returns base stats for unsupported column types", {
   # complex and raw don't match any of the typed branches.
   df <- data.frame(x = as.complex(c(1, 2, NA)))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n), 3L)
   expect_equal(.rs.summarize.bare(r$n_na), 1L)
   # No type-specific stats keys.
   expect_null(r$min)
   expect_null(r$top_levels)
   expect_null(r$n_true)
})

test_that(".rs.summarizeColumn() handles zero-row data frames", {
   df <- data.frame(x = integer(0))
   r <- .rs.summarizeColumn(df, 1)
   expect_equal(.rs.summarize.bare(r$n), 0L)
   expect_equal(.rs.summarize.bare(r$n_na), 0L)
   expect_equal(.rs.summarize.bare(r$n_unique), 0L)
   expect_null(r$min)
})

test_that(".rs.describeCols() reports col_type as typeof() and col_class as class()", {
   df <- data.frame(
      d = c(1.5, 2.5),
      i = 1:2,
      c = c("a", "b"),
      l = c(TRUE, FALSE),
      f = factor(c("x", "y")),
      stringsAsFactors = FALSE
   )
   # a list column whose elements are themselves atomic vectors -- this is the
   # shape from #17863 that the old first-element heuristic misclassified as
   # "unknown" rather than "list"
   df$lst <- list(1:3, 4:6)

   cols <- .rs.describeCols(df)

   # cols[[1]] is the synthetic rownames column
   expect_equal(cols[[1]]$col_type, .rs.scalar("rownames"))
   expect_equal(cols[[1]]$col_class, "rownames")

   # data columns follow, in order, reporting typeof() and class()
   types   <- vapply(cols[-1], function(col) as.character(col$col_type), "")
   classes <- lapply(cols[-1], function(col) col$col_class)
   expect_equal(types, c("double", "integer", "character", "logical", "integer", "list"))
   expect_equal(classes, list("numeric", "integer", "character", "logical", "factor", "list"))

   # the Data Import preview keys its column-type detection on col_class[[1]]
   # (read as col_class[0] in DataImportOptions.java), so the most-specific
   # class must be the first element of the array for every column
   first_class <- vapply(cols[-1], function(col) col$col_class[[1]], "")
   expect_equal(first_class, c("numeric", "integer", "character", "logical", "factor", "list"))
})

test_that(".rs.describeCols() handles integer columns whose range overflows", {
   # max_v - min_v overflows integer arithmetic here; the integer-breaks
   # heuristic must compute the range in double precision rather than
   # erroring with "missing value where TRUE/FALSE needed". See #17951.
   df <- data.frame(id = c(-2000000000L, 2000000000L))

   cols <- .rs.describeCols(df)

   col <- cols[[2L]]
   expect_equal(col$col_search_type, .rs.scalar("numeric"))
   expect_true(length(col$col_breaks) > 1)
   expect_equal(sum(col$col_counts), 2)
})

test_that(".rs.describeCols() summarizes large-magnitude whole-number columns", {
   # Whole-number doubles at very large magnitudes (here ~ -2^53) within a
   # narrow range trip the integer-breaks heuristic, but seq(min - 0.5, max +
   # 0.5, by = 1) collapses to a single value at that floating-point
   # resolution. hist() then treats the lone break as a scalar bin count and
   # errors with "invalid number of 'breaks'" (negative values are < 1),
   # which previously aborted the whole describe call and broke the data
   # viewer. We now fall back to default binning instead. See #17990.
   df <- data.frame(id = c(-2^53, -2^53 + 2, -2^53 + 4))

   cols <- .rs.describeCols(df)

   col <- cols[[2L]]
   expect_equal(col$col_search_type, .rs.scalar("numeric"))
   expect_true(length(col$col_breaks) > 1)
   expect_equal(sum(col$col_counts), 3)
})

test_that(".rs.describeCols() reports the data range for numeric columns", {
   # col_min / col_max carry the actual finite data range (the histogram
   # breaks can extend past it: pretty()-ed for default binning, padded by
   # 0.5 for integer bins); the sidebar displays them under the sparkline,
   # which has no axis ticks. Non-numeric columns omit the fields entirely,
   # as does a numeric column with too few finite values to summarize.
   df <- data.frame(x = c(1.5, NA, 4.25, 3), y = letters[1:4], z = c(NA, NA, NA, 7))

   cols <- .rs.describeCols(df)

   x <- cols[[2L]]
   expect_equal(x[["col_min"]], .rs.scalar(1.5))
   expect_equal(x[["col_max"]], .rs.scalar(4.25))

   # exact [[ indexing: $col_max would partial-match col_max_chars
   expect_null(cols[[3L]][["col_min"]])
   expect_null(cols[[3L]][["col_max"]])
   expect_null(cols[[4L]][["col_min"]])
   expect_null(cols[[4L]][["col_max"]])
})

test_that(".rs.describeCols() builds a date histogram and search type for Date columns", {
   df <- data.frame(d = as.Date("2024-01-01") + 0:120)

   cols <- .rs.describeCols(df)
   col <- cols[[2L]]

   expect_equal(col[["col_search_type"]], .rs.scalar("date"))
   expect_true(length(col[["col_breaks"]]) > 1)
   expect_equal(sum(col[["col_counts"]]), 121)

   # break labels are parallel to the (numeric epoch) breaks, formatted as dates
   expect_equal(length(col[["col_break_labels"]]), length(col[["col_breaks"]]))
   expect_match(col[["col_break_labels"]][[1]], "^[0-9]{4}-[0-9]{2}-[0-9]{2}$")

   # the formatted data range is shipped for the sidebar footer; the numeric
   # col_min / col_max are omitted so the client takes the date footer path
   expect_equal(col[["col_min_label"]], .rs.scalar("2024-01-01"))
   expect_equal(col[["col_max_label"]], .rs.scalar("2024-04-30"))
   expect_null(col[["col_min"]])
   expect_null(col[["col_max"]])

   # Date columns carry no timezone
   expect_null(col[["col_tz"]])
})

test_that(".rs.describeCols() reports the timezone for POSIXct columns", {
   df <- data.frame(t = as.POSIXct("2024-01-01 00:00:00", tz = "America/New_York") +
                        (0:99) * 3600)

   cols <- .rs.describeCols(df)
   col <- cols[[2L]]

   expect_equal(col[["col_search_type"]], .rs.scalar("date"))
   expect_equal(col[["col_tz"]], .rs.scalar("America/New_York"))

   # datetime break labels include a time component
   expect_match(col[["col_break_labels"]][[1]],
                "^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$")

   # the min/max labels are formatted in the column's own timezone, so they
   # match how the cells render (the first value is the column min)
   expect_equal(col[["col_min_label"]], .rs.scalar("2024-01-01 00:00:00"))
   expect_equal(col[["col_max_label"]], .rs.scalar("2024-01-05 03:00:00"))
})

test_that(".rs.describeCols() excludes infinite values from the data range", {
   # the range is computed over finite values only (matching the histogram);
   # an Inf endpoint would not survive JSON serialization as a number and
   # would silently blank the sidebar footer
   df <- data.frame(x = c(1, 2, Inf), y = c(-Inf, 5, 10))

   cols <- .rs.describeCols(df)

   expect_equal(cols[[2L]][["col_min"]], .rs.scalar(1))
   expect_equal(cols[[2L]][["col_max"]], .rs.scalar(2))
   expect_equal(cols[[3L]][["col_min"]], .rs.scalar(5))
   expect_equal(cols[[3L]][["col_max"]], .rs.scalar(10))
})

test_that(".rs.describeCols() ships category counts for low-cardinality columns", {
   df <- data.frame(
      f = factor(c("a", "b", "b", NA), levels = c("a", "b", "c")),
      s = c("x", "y", "y", "y"),
      stringsAsFactors = FALSE)

   cols <- .rs.describeCols(df)

   # factors: one count per level, in level order (unused levels included,
   # NA values excluded); col_vals (the filter dropdown's source) unchanged
   f <- cols[[2L]]
   expect_equal(f$col_vals, c("a", "b", "c"))
   expect_equal(f[["col_cat_vals"]], c("a", "b", "c"))
   expect_equal(f[["col_cat_counts"]], c(1L, 2L, 0L))

   # characters: most frequent first, with the distinct-value count
   s <- cols[[3L]]
   expect_equal(s[["col_cat_vals"]], c("y", "x"))
   expect_equal(s[["col_cat_counts"]], c(3L, 1L))
   expect_equal(s[["col_n_unique"]], .rs.scalar(2L))
})

test_that(".rs.describeCols() falls back to a text summary above the bar cutoff", {
   # 26 distinct values > the 24-bar cutoff (maxCategoryBars), so no
   # category counts are shipped -- just the cardinality and the dominant
   # value
   df <- data.frame(
      f = factor(rep(letters, times = c(3, rep(1, 25)))),
      s = rep(LETTERS, times = c(3, rep(1, 25))),
      stringsAsFactors = FALSE)

   cols <- .rs.describeCols(df)

   f <- cols[[2L]]
   expect_null(f[["col_cat_counts"]])
   expect_equal(f$col_vals, letters)
   expect_equal(f[["col_top_value"]], .rs.scalar("a"))
   expect_equal(f[["col_top_count"]], .rs.scalar(3L))

   s <- cols[[3L]]
   expect_null(s[["col_cat_counts"]])
   expect_equal(s[["col_n_unique"]], .rs.scalar(26L))
   expect_equal(s[["col_top_value"]], .rs.scalar("A"))
   expect_equal(s[["col_top_count"]], .rs.scalar(3L))
})

test_that(".rs.describeCols() draws the line at exactly 24 categories", {
   # the cutoff (maxCategoryBars) is inclusive: exactly 24 distinct values
   # still get bars, 25 fall back to the text summary
   vals24 <- c(letters[1:24], letters[1:24])
   vals25 <- c(letters[1:25], letters[1:25])
   df24 <- data.frame(f = factor(vals24), s = vals24, stringsAsFactors = FALSE)
   df25 <- data.frame(f = factor(vals25), s = vals25, stringsAsFactors = FALSE)

   cols24 <- .rs.describeCols(df24)
   cols25 <- .rs.describeCols(df25)

   expect_equal(cols24[[2L]][["col_cat_vals"]], letters[1:24])
   expect_equal(cols24[[2L]][["col_cat_counts"]], rep(2L, 24L))
   expect_length(cols24[[3L]][["col_cat_vals"]], 24L)
   expect_equal(cols24[[3L]][["col_cat_counts"]], rep(2L, 24L))

   expect_null(cols25[[2L]][["col_cat_counts"]])
   expect_equal(cols25[[2L]][["col_top_count"]], .rs.scalar(2L))
   expect_null(cols25[[3L]][["col_cat_counts"]])
   expect_equal(cols25[[3L]][["col_n_unique"]], .rs.scalar(25L))
})

test_that(".rs.describeCols() tolerates list columns of character / factor vectors", {
   # branch selection peeks at the column's first element, so a list column
   # of character vectors enters the character branch (and a list of factors
   # the factor branch); the category computation must gate on the column
   # type, or table() / as.integer() on a ragged list errors and takes the
   # whole describe call (and thus the grid) down with it
   df <- data.frame(x = 1:3)
   df$tokens <- strsplit(c("a b", "c", "d e f"), " ")
   df$f <- list(factor("a"), factor("b"), factor("c"))

   cols <- .rs.describeCols(df)

   # no category metadata ships for either list column...
   tokens <- cols[[3L]]
   expect_null(tokens[["col_cat_counts"]])
   expect_null(tokens[["col_n_unique"]])
   expect_null(tokens[["col_top_value"]])
   f <- cols[[4L]]
   expect_null(f[["col_cat_counts"]])
   expect_null(f[["col_top_value"]])

   # ...but the pre-existing branch behavior is preserved
   expect_equal(tokens$col_search_type, .rs.scalar("character"))
   expect_equal(f$col_search_type, .rs.scalar("factor"))
})

test_that(".rs.describeCols() survives a malformed maxCategorizeRows option", {
   # the option is user-supplied; NA (or any non-scalar / non-numeric value)
   # must fall back to the default rather than erroring out of describeCols
   old <- options(rstudio.dataViewer.maxCategorizeRows = NA)
   on.exit(options(old), add = TRUE)

   df <- data.frame(s = c("a", "b", "a"), stringsAsFactors = FALSE)
   cols <- .rs.describeCols(df)

   s <- cols[[2L]]
   expect_equal(s[["col_cat_vals"]], c("a", "b"))
   expect_equal(s[["col_cat_counts"]], c(2L, 1L))

   options(rstudio.dataViewer.maxCategorizeRows = "banana")
   cols <- .rs.describeCols(df)
   expect_equal(cols[[2L]][["col_cat_counts"]], c(2L, 1L))
})

test_that(".rs.describeCols() skips character categorization above the row limit", {
   # table() over a long character column is not free, so categorization is
   # gated on a row-count limit (default 1e6, here lowered for the test)
   old <- options(rstudio.dataViewer.maxCategorizeRows = 2L)
   on.exit(options(old), add = TRUE)

   df <- data.frame(
      s = c("a", "b", "a"),
      f = factor(c("x", "y", "x")),
      stringsAsFactors = FALSE)
   cols <- .rs.describeCols(df)

   s <- cols[[2L]]
   expect_null(s[["col_cat_counts"]])
   expect_null(s[["col_n_unique"]])
   expect_null(s[["col_top_value"]])

   # the gate is character-only by design: factor counts come from a cheap
   # tabulate() over the integer codes, so they survive on frames of any
   # length
   f <- cols[[3L]]
   expect_equal(f[["col_cat_vals"]], c("x", "y"))
   expect_equal(f[["col_cat_counts"]], c(2L, 1L))
})

test_that(".rs.describeCols() reports a nested data.frame column faithfully", {
   df <- data.frame(a = 1:2)
   # a column that is itself a data.frame. describeCols does not flatten (that
   # happens upstream in the viewer pipeline via .rs.flattenFrame), so it must
   # report the column as typeof() "list" with class() "data.frame" -- the
   # shape the frontend's isDataFrameColumn relies on to tell list and
   # data.frame columns apart.
   df$nested <- data.frame(x = c(1.5, 2.5), y = c(3L, 4L))

   cols <- .rs.describeCols(df)

   # cols[[1]] rownames, cols[[2]] = a, cols[[3]] = nested
   nested <- cols[[3L]]
   expect_equal(nested$col_type, .rs.scalar("list"))
   expect_equal(nested$col_class, "data.frame")
})

test_that(".rs.applyTransform() does not error when sorting a list column", {
   df <- data.frame(a = c(3L, 1L, 2L))
   df$b <- list(10:12, 1:2, 100)

   # column 2 is the list column; sorting it must be a no-op rather than an
   # error ("unimplemented type 'list' in 'orderVector1'"). See #17863.
   asc  <- .rs.applyTransform(df, character(), "", 2L, "asc")
   desc <- .rs.applyTransform(df, character(), "", 2L, "desc")
   expect_equal(asc$a, df$a)
   expect_equal(desc$a, df$a)

   # sorting an atomic column still works
   sorted <- .rs.applyTransform(df, character(), "", 1L, "asc")
   expect_equal(sorted$a, c(1L, 2L, 3L))
})

test_that(".rs.applyTransform() applies a character filter as case-insensitive substring", {
   df <- data.frame(x = c("apple", "Grape", "pineapple", "cherry"),
                    y = 1:4)

   # substring match, not anchored to the start
   out <- .rs.applyTransform(df, c("character|apple", ""), "", integer(), character())
   expect_equal(out$x, c("apple", "pineapple"))

   # case-insensitive
   out <- .rs.applyTransform(df, c("character|GRAPE", ""), "", integer(), character())
   expect_equal(out$x, "Grape")

   # regex metacharacters are matched literally
   df <- data.frame(x = c("a.b", "axb"))
   out <- .rs.applyTransform(df, "character|a.b", "", integer(), character())
   expect_equal(out$x, "a.b")
})

test_that(".rs.applyTransform() applies a factor filter by level index", {
   df <- data.frame(f = factor(c("b", "a", "c", "a"), levels = c("a", "b", "c")),
                    y = 1:4)

   # "factor|1" selects the first level ("a"), not the first value
   out <- .rs.applyTransform(df, c("factor|1", ""), "", integer(), character())
   expect_equal(as.character(out$f), c("a", "a"))
   expect_equal(out$y, c(2L, 4L))

   # NA entries never match
   df$f[1] <- NA
   out <- .rs.applyTransform(df, c("factor|2", ""), "", integer(), character())
   expect_equal(nrow(out), 0L)
})

test_that(".rs.applyTransform() applies numeric range and equality filters", {
   df <- data.frame(x = c(1, 5, 10, NA, Inf, 7), y = 1:6)

   # inclusive range; NA and infinite values are dropped implicitly
   out <- .rs.applyTransform(df, c("numeric|5_10", ""), "", integer(), character())
   expect_equal(out$x, c(5, 10, 7))

   # single-value equality
   out <- .rs.applyTransform(df, c("numeric|7", ""), "", integer(), character())
   expect_equal(out$y, 6L)

   # negative bounds
   df <- data.frame(x = c(-10, -5, 0, 5))
   out <- .rs.applyTransform(df, "numeric|-7_0", "", integer(), character())
   expect_equal(out$x, c(-5, 0))
})

test_that(".rs.applyTransform() applies a date range filter", {
   df <- data.frame(d = as.Date("2024-01-01") + 0:9, y = 1:10)

   # inclusive range on the native Date scale; the client sends the formatted
   # endpoints it displays, separated by "_"
   out <- .rs.applyTransform(
      df, c("date|2024-01-03_2024-01-06", ""), "", integer(), character())
   expect_equal(out$y, 3:6)

   # an NA date is dropped rather than kept
   df2 <- data.frame(d = c(as.Date("2024-01-05"), NA, as.Date("2024-01-09")), y = 1:3)
   out <- .rs.applyTransform(
      df2, c("date|2024-01-01_2024-01-31", ""), "", integer(), character())
   expect_equal(out$y, c(1L, 3L))
})

test_that(".rs.applyTransform() applies a datetime range filter in the column's tz", {
   t0 <- as.POSIXct("2024-01-01 00:00:00", tz = "America/New_York")
   df <- data.frame(t = t0 + (0:9) * 3600, y = 1:10)

   out <- .rs.applyTransform(
      df,
      c("date|2024-01-01 02:00:00_2024-01-01 05:00:00", ""),
      "", integer(), character())
   expect_equal(out$y, 3:6)
})

test_that(".rs.applyTransform() ignores an unparseable date filter", {
   df <- data.frame(d = as.Date("2024-01-01") + 0:4, y = 1:5)

   # a bad endpoint must leave the frame unchanged, not drop every row
   out <- .rs.applyTransform(
      df, c("date|not-a-date_2024-01-03", ""), "", integer(), character())
   expect_equal(out$y, 1:5)
})

test_that(".rs.applyTransform() applies a boolean filter and drops NA rows", {
   df <- data.frame(b = c(TRUE, FALSE, NA, TRUE), y = 1:4)

   out <- .rs.applyTransform(df, c("boolean|TRUE", ""), "", integer(), character())
   expect_equal(out$y, c(1L, 4L))

   out <- .rs.applyTransform(df, c("boolean|FALSE", ""), "", integer(), character())
   expect_equal(out$y, 2L)
})

test_that(".rs.applyTransform() ignores malformed and empty column filters", {
   df <- data.frame(x = c("a", "b"), y = 1:2)

   # no type prefix: skipped rather than applied or errored
   out <- .rs.applyTransform(df, c("justtext", ""), "", integer(), character())
   expect_equal(nrow(out), 2L)

   # empty filter strings leave the frame untouched
   out <- .rs.applyTransform(df, c("", ""), "", integer(), character())
   expect_equal(nrow(out), 2L)
})

test_that(".rs.applyTransform() global search matches data and row names", {
   df <- data.frame(x = c("apple", "banana"), y = c("zucchini", "apricot"),
                    row.names = c("first", "second"))

   # substring across all columns, case-insensitive
   out <- .rs.applyTransform(df, character(2L), "AP", integer(), character())
   expect_equal(rownames(out), c("first", "second"))

   out <- .rs.applyTransform(df, character(2L), "zucc", integer(), character())
   expect_equal(rownames(out), "first")

   # matches against row names too
   out <- .rs.applyTransform(df, character(2L), "second", integer(), character())
   expect_equal(out$x, "banana")
})

test_that(".rs.applyTransform() column filters compose with search and sort", {
   df <- data.frame(x = c("ab", "ab", "ab", "cd"),
                    y = c("u", "v", "u", "u"),
                    z = c(3, 1, 2, 0))

   out <- .rs.applyTransform(df, c("character|ab", "", ""), "u", 3L, "desc")
   expect_equal(out$z, c(3, 2))
})

test_that(".rs.applyTransform() sorts non-numeric column types in both directions", {
   # character
   df <- data.frame(x = c("pear", "apple", "fig"))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "asc")$x,
                c("apple", "fig", "pear"))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "desc")$x,
                c("pear", "fig", "apple"))

   # factor: sorts by level order, not alphabetically
   df <- data.frame(f = factor(c("high", "low", "mid"),
                               levels = c("low", "mid", "high")))
   expect_equal(as.character(.rs.applyTransform(df, character(), "", 1L, "asc")$f),
                c("low", "mid", "high"))
   expect_equal(as.character(.rs.applyTransform(df, character(), "", 1L, "desc")$f),
                c("high", "mid", "low"))

   # logical
   df <- data.frame(b = c(TRUE, FALSE, TRUE))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "asc")$b,
                c(FALSE, TRUE, TRUE))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "desc")$b,
                c(TRUE, TRUE, FALSE))

   # Date
   df <- data.frame(d = as.Date(c("2024-06-01", "2023-01-15", "2025-12-31")))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "asc")$d,
                sort(df$d))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "desc")$d,
                sort(df$d, decreasing = TRUE))

   # POSIXct
   df <- data.frame(t = as.POSIXct(c("2024-06-01 12:00:00",
                                     "2024-06-01 09:30:00",
                                     "2024-06-01 23:59:59"), tz = "UTC"))
   expect_equal(.rs.applyTransform(df, character(), "", 1L, "desc")$t,
                sort(df$t, decreasing = TRUE))
})

test_that(".rs.applyTransform() applies every key in a multi-column sort", {
   # primary key 'a' has ties that the tiebreaker 'c' resolves; 'b' is a list
   # column sitting between them so it is skipped without disturbing the
   # dirs/vals alignment of the remaining keys. The old "for (i in length(cols))"
   # loop ran once with the last key only, sorting by 'c' alone.
   df <- data.frame(a = c(1L, 1L, 2L, 2L))
   df$b <- list(1, 2:3, 4:6, 7)
   df$c <- c(2L, 1L, 2L, 1L)

   sorted <- .rs.applyTransform(df, character(3L), "",
                                c(1L, 2L, 3L), c("asc", "asc", "asc"))

   # correct multi-key result: primary 'a' ascending, ties broken by 'c'
   expect_equal(sorted$a, c(1L, 1L, 2L, 2L))
   expect_equal(sorted$c, c(1L, 2L, 1L, 2L))
})

test_that(".rs.applyTransform() global search matches the formatted form of non-character columns", {
   df <- data.frame(
      num = c(3.14159, 100, 42, NA),
      date = as.Date(c("2020-01-15", "2021-06-30", "2022-12-01", "2023-03-10")),
      time = as.POSIXct(c("2020-01-15 08:00:00", "2021-06-30 10:30:00",
                          "2022-12-01 23:59:59", "2023-03-10 12:00:00"), tz = "UTC"),
      f = factor(c("Apple", "banana", "cherry", "apricot"))
   )

   # doubles match their printed representation
   out <- .rs.applyTransform(df, character(4L), "3.14", integer(), character())
   expect_equal(out$num, 3.14159)

   # dates and datetimes match their formatted (not numeric) form
   out <- .rs.applyTransform(df, character(4L), "2021-06", integer(), character())
   expect_equal(out$num, 100)

   out <- .rs.applyTransform(df, character(4L), "10:30", integer(), character())
   expect_equal(out$num, 100)

   # factor levels match case-insensitively; NA cells match nothing
   out <- .rs.applyTransform(df, character(4L), "ap", integer(), character())
   expect_equal(as.character(out$f), c("Apple", "apricot"))
})

test_that(".rs.applyTransform() search results are identical with the projection cache", {
   df <- data.frame(
      num = c(3.5, 42, 7.25),
      chr = c("apple", "banana", "cherry"),
      f = factor(c("x", "y", "x")),
      date = as.Date(c("2020-01-15", "2021-06-30", "2022-12-01")),
      row.names = c("first", "second", "third")
   )

   cacheKey <- "test-search-projection"
   on.exit(.rs.removeSearchData(cacheKey), add = TRUE)

   for (search in c("42", "2020-01", "aP", "y", "third"))
   {
      plain <- .rs.applyTransform(df, character(4L), search, integer(), character())
      seeded <- .rs.applyTransform(df, character(4L), search, integer(), character(),
                                   cacheKey, TRUE)
      reused <- .rs.applyTransform(df, character(4L), search, integer(), character(),
                                   cacheKey, TRUE)
      expect_identical(seeded, plain)
      expect_identical(reused, plain)
   }

   # only non-character, non-factor columns are projected (row names, appended
   # as a fifth search column, are already character)
   entry <- get(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE)
   expect_true(is.character(entry$projected[[1]]))  # num
   expect_null(entry$projected[[2]])                # chr
   expect_null(entry$projected[[3]])                # f
   expect_true(is.character(entry$projected[[4]]))  # date
   expect_null(entry$projected[[5]])                # row names
})

test_that(".rs.applyTransform() filters compose with a cached search", {
   df <- data.frame(x = c("ab", "ab", "ab", "cd"),
                    y = c(15, 20, 35, 40),
                    z = c(3, 1, 2, 0))

   cacheKey <- "test-search-projection-filters"
   on.exit(.rs.removeSearchData(cacheKey), add = TRUE)

   # the search mask is computed over the full frame; filters must still
   # subset the same rows as the uncached path (search "5" matches rows 1 and
   # 3, both of which survive the filter; the sort orders them by z)
   plain <- .rs.applyTransform(df, c("character|ab", "", ""), "5", 3L, "desc")
   cached <- .rs.applyTransform(df, c("character|ab", "", ""), "5", 3L, "desc",
                                cacheKey, TRUE)
   expect_identical(cached, plain)
   expect_equal(cached$y, c(15, 35))
})

test_that(".rs.applyTransform() search scans only filter-eligible rows", {
   df <- data.frame(x = c("keep", "keep", "drop", "drop"),
                    num = c(7.5, 1.25, 7.5, 3.5))

   cacheKey <- "test-search-eligible-rows"
   on.exit(.rs.removeSearchData(cacheKey), add = TRUE)

   # the search matches rows 1 and 3, but the filter only admits rows 1 and
   # 2; a match scattered back from outside the filter mask must not leak in
   for (key in c("", cacheKey))
   {
      out <- .rs.applyTransform(df, c("character|keep", ""), "7.5",
                                integer(), character(), key, nzchar(key))
      expect_equal(rownames(out), "1")
      expect_equal(out$num, 7.5)
   }

   # a filter that excludes every row composes with a search without error
   out <- .rs.applyTransform(df, c("character|nomatch", ""), "7.5",
                             integer(), character(), cacheKey, TRUE)
   expect_equal(nrow(out), 0L)
})

test_that(".rs.removeWorkingData() also drops the cached search projection", {
   df <- data.frame(num = c(1.5, 2.5))
   cacheKey <- "test-search-projection-removal"

   .rs.applyTransform(df, character(1L), "1", integer(), character(), cacheKey, TRUE)
   expect_true(exists(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE))

   .rs.removeWorkingData(cacheKey)
   expect_false(exists(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE))
})

test_that("a failing working-data wipe still drops the search projection", {
   df <- data.frame(num = c(1.5, 2.5))
   cacheKey <- "test-search-projection-failed-wipe"

   # seed the projection cache
   .rs.applyTransform(df, character(1L), "1", integer(), character(), cacheKey, TRUE)
   expect_true(exists(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE))

   # swap in a locked working-data environment so removing the working copy
   # fails, standing in for the failures pendingWorkingDataWipe tracks
   workingDataEnv <- .rs.WorkingDataEnv
   lockedEnv <- new.env(parent = emptyenv())
   assign(cacheKey, df, envir = lockedEnv)
   lockEnvironment(lockedEnv)
   .rs.setVar("WorkingDataEnv", lockedEnv)
   on.exit(.rs.setVar("WorkingDataEnv", workingDataEnv), add = TRUE)

   # the removal fails, but the projection must be dropped first: the C++
   # side only retries .rs.removeWorkingData, so a projection stranded here
   # could be served to a same-shaped replacement frame
   expect_error(.rs.removeWorkingData(cacheKey))
   expect_false(exists(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE))
})

test_that("the search projection is rebuilt when the frame shape changes", {
   cacheKey <- "test-search-projection-reshape"
   on.exit(.rs.removeSearchData(cacheKey), add = TRUE)

   df1 <- data.frame(num = c(1.5, 2.5, 3.5))
   out <- .rs.applyTransform(df1, character(1L), "2.5", integer(), character(),
                             cacheKey, TRUE)
   expect_equal(out$num, 2.5)

   # same key, different frame: the stale projection must not be consulted
   df2 <- data.frame(num = c(7.5, 8.5, 9.5, 10.5))
   out <- .rs.applyTransform(df2, character(1L), "9.5", integer(), character(),
                             cacheKey, TRUE)
   expect_equal(out$num, 9.5)
})

test_that(".rs.applyTransform() leaves the projection cache alone for working copies", {
   df <- data.frame(num = c(1.5, 2.5))
   cacheKey <- "test-search-projection-working-copy"
   on.exit(.rs.removeSearchData(cacheKey), add = TRUE)

   # a working copy is not row-aligned with the full frame, so isFullFrame =
   # FALSE must not build (or read) a projection under the frame's key
   out <- .rs.applyTransform(df, character(1L), "1", integer(), character(),
                             cacheKey, FALSE)
   expect_equal(out$num, 1.5)
   expect_false(exists(cacheKey, envir = .rs.SearchDataEnv, inherits = FALSE))
})

test_that(".rs.describeCols() tolerates masked summary generics on the search path", {
   # Stats-teaching packages (mosaic, mobilizr) replace base's summary
   # generics with versions that take different arguments. mobilizr's range()
   # forwards ... into a call that already fixes na.rm, so range(x, na.rm =
   # TRUE) -- exactly what the integer column-width hint does -- dies with
   # 'formal argument "na.rm" matched by multiple actual arguments'. Attaching
   # such a package from .Rprofile leaves it below tools:rstudio, where our
   # own unqualified calls resolve to it.
   # https://github.com/rstudio/rstudio/issues/18842
   pos <- match("tools:rstudio", search()) + 1L
   masked <- attach(NULL, name = "test:masked-generics", pos = pos)
   on.exit(detach("test:masked-generics"), add = TRUE)

   for (nm in c("range", "max", "min", "sum", "mean", "median", "sd", "table"))
      assign(nm, function(...) stop("masked generic called"), envir = masked)

   tbl <- data.frame(
      int  = c(1L, 2L, NA, 4L),
      num  = c(1.5, 2.5, NA, 4.5),
      chr  = c("a", "bb", NA, "dddd"),
      fct  = factor(c("x", "y", NA, "x")),
      lgl  = c(TRUE, FALSE, NA, TRUE),
      stringsAsFactors = FALSE
   )

   cols <- .rs.describeCols(tbl)
   expect_equal(length(cols), ncol(tbl) + 1L)

   # the integer column still gets its histogram and width hint
   intCol <- cols[[which(vapply(cols, function(c) identical(as.character(c$col_name), "int"), logical(1)))]]
   expect_equal(as.character(intCol$col_search_type), "numeric")
   expect_equal(as.integer(intCol$col_max_chars), 1L)
   expect_equal(as.integer(intCol$col_na_count), 1L)

   # and the per-column summary panel likewise
   summary <- .rs.summarizeColumn(tbl, 1L)
   expect_equal(as.integer(summary$n), 4L)
   expect_equal(as.integer(summary$n_na), 1L)
   expect_equal(as.numeric(summary$mean), 7 / 3)
})

test_that(".rs.describeCols() handles columns holding invalid multibyte text", {
   # The native-encoded byte below is valid in single-byte locales such as
   # Windows CP1252, where returning a width hint is the correct behavior.
   skip_if_not(l10n_info()[["UTF-8"]], "requires a UTF-8 session encoding")

   # A column carrying latin1 bytes read as UTF-8 made nchar(type = "width")
   # throw, which aborted the whole describe call and left the grid unusable
   # rather than just dropping the column-width hint.
   # https://github.com/rstudio/rstudio/issues/18843
   bad <- "caf\xe9"
   Encoding(bad) <- "unknown"
   expect_false(validUTF8(bad))

   tbl <- data.frame(
      chr = c("ok", bad),
      fct = factor(c("fine", bad)),
      stringsAsFactors = FALSE
   )

   cols <- .rs.describeCols(tbl)
   expect_equal(length(cols), ncol(tbl) + 1L)

   # no width hint is reported (the client falls back to sampling), but the
   # rest of the column description is intact
   chrCol <- cols[[2]]
   expect_equal(as.character(chrCol$col_name), "chr")
   expect_equal(as.character(chrCol$col_search_type), "character")
   expect_null(chrCol$col_max_chars)

   fctCol <- cols[[3]]
   expect_equal(as.character(fctCol$col_name), "fct")
   expect_equal(as.character(fctCol$col_search_type), "factor")
   expect_null(fctCol$col_max_chars)

   # a clean column in the same frame keeps its hint
   clean <- .rs.describeCols(data.frame(chr = c("a", "bbb"), stringsAsFactors = FALSE))
   expect_equal(as.integer(clean[[2]]$col_max_chars), 3L)
})
