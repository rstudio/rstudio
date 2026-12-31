#
# test-serialization.R
#
# Copyright (C) 2026 by Posit Software, PBC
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

context("serialization")

# Where R keeps an object, which two names for one shared object agree on.
objectAddress <- function(x)
{
   sub(" .*", "", capture.output(.Internal(inspect(x)))[[1L]])
}

# An environment with a data frame and a second one made from it, which R
# has share the columns that were not changed.
sharingEnvironment <- function()
{
   env <- new.env(parent = emptyenv())
   env$first <- data.frame(x = runif(1000), y = runif(1000))
   env$second <- transform(env$first, z = 1)
   env
}

# Record diagnostics, optionally forcing a failure before the write starts.
withRwsLog <- function(code, fail = FALSE)
{
   # tools:rstudio can't be mocked with local_mocked_bindings()
   rsEnv <- as.environment("tools:rstudio")
   original <- mget(c(".rs.rws.compress", ".rs.logWarningMessage"), envir = rsEnv)
   on.exit(list2env(original, envir = rsEnv), add = TRUE)

   logged <- character()
   if (fail)
      assign(".rs.rws.compress", function(...) "unknown", envir = rsEnv)
   assign(".rs.logWarningMessage", function(fmt, ...) logged <<- c(logged, sprintf(fmt, ...)), envir = rsEnv)

   force(code)
   logged
}

withFailingRws <- function(code)
{
   withRwsLog(code, fail = TRUE)
}

test_that("rws can be used with this version of R", {
   expect_true(.rs.rws.enabled())
})

test_that("a module that can't be loaded is an error, and leaves rws as it was", {
   expect_error(.rs.rws.load(file.path(tempdir(), "missing", "rstudio-rws.so")))
   expect_true(.rs.rws.loaded())
})

test_that("an environment is saved with rws, and its shared objects stay shared", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   env$.hidden <- "hidden"
   expect_identical(objectAddress(env$first$x), objectAddress(env$second$x))

   .rs.saveEnvironment(env, file)
   expect_true(.rs.rws.isRwsFile(file))

   loaded <- new.env(parent = emptyenv())
   names <- .rs.loadEnvironment(file, loaded)
   expect_setequal(names, c("first", "second", ".hidden"))
   expect_identical(as.list(loaded, all.names = TRUE)[names], as.list(env, all.names = TRUE)[names])
   expect_identical(objectAddress(loaded$first$x), objectAddress(loaded$second$x))

   # still copied when modified, as shared objects are
   loaded$second$x[[1L]] <- -1
   expect_identical(loaded$first$x, env$first$x)
})

test_that("an environment saved by an earlier version of RStudio can be loaded", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   save(list = ls(envir = env), file = file, envir = env)
   expect_false(.rs.rws.isRwsFile(file))

   loaded <- new.env(parent = emptyenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(as.list(loaded), as.list(env))
})

test_that("the rstudio.rws.enabled option brings back R's own formats", {
   options(rstudio.rws.enabled = FALSE)
   on.exit(options(rstudio.rws.enabled = NULL), add = TRUE)
   expect_false(.rs.rws.enabled())

   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   .rs.saveEnvironment(env, file)
   byLoad <- new.env(parent = emptyenv())
   load(file, envir = byLoad)
   expect_identical(as.list(byLoad), as.list(env))

   .rs.saveObject(env$first, file)
   expect_identical(readRDS(file), env$first)

   # what was written with rws before the option was set is still read
   options(rstudio.rws.enabled = NULL)
   .rs.saveObject(env$first, file)
   options(rstudio.rws.enabled = FALSE)
   expect_identical(.rs.readObject(file), env$first)
})

test_that("an object is saved with rws, and one saved with saveRDS() can be read", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   object <- list(a = 1:10, b = letters, f = function(x) x + 1)
   .rs.saveObject(object, file)
   expect_true(.rs.rws.isRwsFile(file))
   expect_equal(.rs.readObject(file), object)

   saveRDS(object, file = file)
   expect_false(.rs.rws.isRwsFile(file))
   expect_equal(.rs.readObject(file), object)
})

test_that("a workspace keeps the value of a promise after its source file goes away", {
   file <- tempfile()
   source <- tempfile()
   on.exit(unlink(c(file, source)), add = TRUE)

   # Like a data set left by data() when its package is later updated or removed.
   saveRDS(mtcars, source)
   env <- new.env(parent = baseenv())
   env$path <- source
   delayedAssign("cars", readRDS(path), eval.env = env, assign.env = env)

   .rs.saveEnvironment(env, file)
   expect_true(.rs.rws.isRwsFile(file))
   unlink(source)

   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(loaded$cars, mtcars)
})

test_that("rws warns and keeps a failed promise without calling active bindings", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- new.env(parent = baseenv())
   env$ready <- FALSE
   delayedAssign("value", if (ready) 42 else stop("not ready"), eval.env = env, assign.env = env)
   env$calls <- 0L
   makeActiveBinding("active", evalq(function() calls <<- calls + 1L, env), env)

   expect_warning(.rs.saveEnvironment(env, file), "cannot evaluate 'value'.*not ready")
   expect_identical(env$calls, 0L)

   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   expect_true(bindingIsActive("active", loaded))
   loaded$ready <- TRUE
   expect_identical(suppressWarnings(loaded$value), 42)
})

test_that("a promise failure with a bytes-encoded message still saves the workspace", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   msg <- rawToChar(as.raw(255))
   Encoding(msg) <- "bytes"
   env <- new.env(parent = baseenv())
   env$err <- simpleError(msg)
   delayedAssign("broken", stop(err), eval.env = env, assign.env = env)

   expect_warning(.rs.saveEnvironment(env, file), "cannot evaluate 'broken'")
   expect_true(.rs.rws.isRwsFile(file))
   loaded <- new.env(parent = baseenv())
   expect_setequal(.rs.loadEnvironment(file, loaded), c("err", "broken"))
})

test_that("an error after replacement does not overwrite a completed save", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- new.env(parent = baseenv())
   env$ready <- FALSE
   delayedAssign("value", if (ready) 42 else stop("not ready"), eval.env = env, assign.env = env)

   saved <- options(warn = 2)
   on.exit(options(saved), add = TRUE)
   logged <- withRwsLog(.rs.saveEnvironment(env, file))
   expect_length(logged, 1L)
   expect_match(logged, "cannot evaluate 'value'")
   expect_true(.rs.rws.isRwsFile(file))
   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   loaded$ready <- TRUE
   expect_identical(suppressWarnings(loaded$value), 42)
})

test_that("what rws fails to save is saved in R's own format", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   logged <- withFailingRws(.rs.saveEnvironment(env, file))
   expect_false(.rs.rws.isRwsFile(file))
   expect_length(logged, 1L)
   expect_match(logged, "unknown compression mode", fixed = TRUE)

   loaded <- new.env(parent = emptyenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(as.list(loaded, sorted = TRUE), as.list(env, sorted = TRUE))

   logged <- withFailingRws(.rs.saveObject(env$first, file))
   expect_false(.rs.rws.isRwsFile(file))
   expect_length(logged, 1L)
   expect_identical(.rs.readObject(file), env$first)
})

test_that("rws compresses where save() would have", {
   saved <- options(save.defaults = NULL, save.image.defaults = NULL, rstudio.rws.compress = NULL)
   on.exit(options(saved), add = TRUE)

   expect_identical(.rs.rws.compress(), "balanced")
   expect_identical(.rs.rws.compress("save.image.defaults"), "balanced")

   options(save.defaults = list(ascii = FALSE, compress = FALSE))
   expect_identical(.rs.rws.compress(), "none")
   expect_identical(.rs.rws.compress("save.image.defaults"), "balanced")

   options(save.defaults = list(compress = "xz"))
   expect_identical(.rs.rws.compress(), "balanced")

   # compressed or not, the same data is read back, from a smaller file
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- new.env(parent = emptyenv())
   env$x <- rep(1:10, 1e5)

   options(save.defaults = list(compress = FALSE))
   .rs.saveEnvironment(env, file)
   plain <- file.size(file)

   options(save.defaults = list(compress = TRUE))
   .rs.saveEnvironment(env, file)
   expect_lt(file.size(file), plain / 2)

   loaded <- new.env(parent = emptyenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(loaded$x, env$x)
})

test_that("the rstudio.rws.compress option chooses the compression mode", {
   # it goes before the options that turn compression off
   disabled <- list(ascii = FALSE, compress = FALSE)
   saved <- options(save.defaults = disabled, save.image.defaults = disabled, rstudio.rws.compress = NULL)
   on.exit(options(saved), add = TRUE)

   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   # Repeated text compresses in every mode, and numbers that follow from
   # one another are what the modes differ on.
   env <- new.env(parent = emptyenv())
   env$x <- cumsum(rep(c(0.1, 0.25, 3), 1e4))
   env$y <- rep(month.name, 1e3)

   sizes <- vapply(c("none", "fast", "balanced", "compact"), function(mode)
   {
      options(rstudio.rws.compress = mode)
      expect_identical(.rs.rws.compress(), mode)
      expect_identical(.rs.rws.compress("save.image.defaults"), mode)

      .rs.saveEnvironment(env, file)
      loaded <- new.env(parent = emptyenv())
      .rs.loadEnvironment(file, loaded)
      expect_identical(as.list(loaded, sorted = TRUE), as.list(env, sorted = TRUE))

      .rs.saveObject(env$x, file)
      expect_identical(.rs.readObject(file), env$x)
      file.size(file)
   }, numeric(1))
   expect_true(all(sizes[-1L] < sizes[["none"]]))

   # each name has to reach rws as the mode it names
   expect_gt(length(unique(sizes)), 2L)
})

test_that("a bad rstudio.rws.compress option is ignored, with a warning", {
   saved <- options(save.defaults = NULL, rstudio.rws.compress = NULL)
   on.exit(options(saved), add = TRUE)

   for (mode in list("best", FALSE, NA_character_, c("fast", "none")))
   {
      options(rstudio.rws.compress = mode)
      expect_warning(expect_identical(.rs.rws.compress(), "balanced"), "rstudio.rws.compress")
   }
})

# Change only the format number. The module must reject the header before
# it reads the workspace or checks its checksum.
saveUnsupportedWorkspace <- function(env, file, version)
{
   .rs.saveEnvironment(env, file)
   bytes <- readBin(file, what = "raw", n = file.size(file))
   expect_identical(bytes[[10L]], as.raw(2L))
   bytes[[10L]] <- as.raw(version)
   writeBin(bytes, file)
}

test_that("the rws package can recover workspaces, attached environments and objects", {
   skip_if(isNamespaceLoaded("rws"))

   # a stand-in for a build of the package that reads a different format
   root <- tempfile("rws-")
   package <- file.path(root, "rws")
   library <- file.path(root, "library")
   dir.create(file.path(package, "R"), recursive = TRUE)
   dir.create(library)
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   writeLines(c("Package: rws", "Version: 99.0.0"), file.path(package, "DESCRIPTION"))
   writeLines("export(rws_load, rws_read)", file.path(package, "NAMESPACE"))
   writeLines(
      c(
         "rws_load <- function(file, envir) assign('.rs.serialization.file', file, envir = envir)",
         "rws_read <- function(file) list(recovered = file)"
      ),
      file.path(package, "R", "rws.R")
   )
   install.packages(package, lib = library, repos = NULL, type = "source", quiet = TRUE)

   libPaths <- .libPaths()
   .libPaths(c(library, libPaths))
   on.exit({
      unloadNamespace("rws")
      .libPaths(libPaths)
   }, add = TRUE, after = FALSE)

   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   # Earlier development builds of RStudio wrote format 1.
   saveUnsupportedWorkspace(sharingEnvironment(), file, 1L)

   .rs.loadGlobalEnvironment(file)
   on.exit(rm(list = ".rs.serialization.file", envir = globalenv()), add = TRUE)
   expect_identical(globalenv()$.rs.serialization.file, file)

   name <- "rstudio:recovered"
   .rs.attachDataFile(file, name)
   on.exit(detach(name, character.only = TRUE), add = TRUE)
   expect_identical(as.environment(name)$.rs.serialization.file, file)

   .rs.saveObject(42, file)
   bytes <- readBin(file, what = "raw", n = file.size(file))
   bytes[[10L]] <- as.raw(0xff)
   writeBin(bytes, file)
   expect_identical(.rs.readObject(file), list(recovered = file))
})

test_that("without the rws package, a workspace our module can't read is an error", {
   skip_if(isNamespaceLoaded("rws"))

   # look past a package that is installed in the user's library
   libPaths <- .libPaths()
   .libPaths(character())
   on.exit(.libPaths(libPaths), add = TRUE)
   skip_if(nzchar(system.file(package = "rws")))

   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   for (version in c(1L, 0xff))
   {
      saveUnsupportedWorkspace(sharingEnvironment(), file, version)
      target <- new.env(parent = emptyenv())
      error <- tryCatch(.rs.loadEnvironment(file, target), error = identity)
      expect_s3_class(error, "rws_unsupported_error")
      expect_length(ls(target, all.names = TRUE), 0L)

      # The original error reaches the caller of both helpers.
      expected <- conditionMessage(error)
      expect_error(.rs.loadGlobalEnvironment(file), expected, fixed = TRUE)
      name <- "rstudio:unreadable"
      expect_error(.rs.attachDataFile(file, name), expected, fixed = TRUE)
      expect_false(name %in% search())
   }
})

test_that("the global environment is saved as a suspended session saves it", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   assign(".rs.serialization.value", runif(10), envir = globalenv())
   assign(".rs.serialization.fn", eval(quote(function() .rs.serialization.value), globalenv()), envir = globalenv())
   on.exit(rm(list = c(".rs.serialization.value", ".rs.serialization.fn"), envir = globalenv()), add = TRUE)

   other <- tempfile()
   expect_true(.rs.saveGlobalEnvironment(file, other))
   expect_true(.rs.rws.isRwsFile(file))
   expect_false(file.exists(other))

   # a function of the global environment belongs to wherever it is loaded
   # into, which for a resumed session is the global environment again
   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(loaded$.rs.serialization.value, get(".rs.serialization.value", envir = globalenv()))
   expect_identical(environment(loaded$.rs.serialization.fn), loaded)
})

test_that("the global environment is saved by R when rws is not in use, or fails", {
   file <- tempfile()
   other <- tempfile()
   on.exit(unlink(c(file, other)), add = TRUE)

   # R saves the workspace with sys.save.image(), which closes every open
   # connection first, those of the test run included. R looks the function
   # up from the global environment, so a stand-in there is what gets called.
   assign("sys.save.image", function(name) writeLines("saved by R", name), envir = globalenv())
   on.exit(rm(list = "sys.save.image", envir = globalenv()), add = TRUE)

   options(rstudio.rws.enabled = FALSE)
   on.exit(options(rstudio.rws.enabled = NULL), add = TRUE)
   expect_false(.rs.saveGlobalEnvironment(other, file))
   expect_identical(readLines(file), "saved by R")
   expect_false(file.exists(other))

   # as it is when rws fails
   options(rstudio.rws.enabled = NULL)
   unlink(file)
   withFailingRws(expect_false(.rs.saveGlobalEnvironment(other, file)))
   expect_identical(readLines(file), "saved by R")
   expect_false(file.exists(other))
})

test_that("an attached environment is restored from what was saved of it", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   .rs.saveEnvironmentAsRData(env, file)
   expect_false(.rs.rws.isRwsFile(file))

   name <- "rstudio:serialization-test"
   .rs.attachDataFile(file, name)
   on.exit(detach(name, character.only = TRUE), add = TRUE)

   attached <- as.environment(name)
   expect_identical(as.list(attached), as.list(env))
})

test_that("the data viewer's cache survives a suspend", {
   cacheDir <- tempfile("viewer-cache-")
   dir.create(cacheDir)
   on.exit(unlink(cacheDir, recursive = TRUE), add = TRUE)

   key <- "serializationtest"
   frame <- data.frame(x = 1:5, y = letters[1:5])
   assign(key, frame, envir = .rs.CachedDataEnv)
   on.exit(suppressWarnings(rm(list = key, envir = .rs.CachedDataEnv)), add = TRUE)

   .rs.saveCachedData(cacheDir)
   expect_true(.rs.rws.isRwsFile(file.path(cacheDir, paste(key, "Rdata", sep = "."))))

   # as in the session that resumes, where only the file has the data
   suppressWarnings(rm(list = key, envir = .rs.CachedDataEnv))
   expect_identical(.rs.findDataFrame("", "", key, cacheDir), frame)
})

test_that("the data viewer reads a cache written by an earlier version of RStudio", {
   cacheDir <- tempfile("viewer-cache-")
   dir.create(cacheDir)
   on.exit(unlink(cacheDir, recursive = TRUE), add = TRUE)

   key <- "serializationtestlegacy"
   env <- new.env(parent = emptyenv())
   assign(key, data.frame(x = 1:5), envir = env)
   save(list = key, file = file.path(cacheDir, paste(key, "Rdata", sep = ".")), envir = env)
   on.exit(suppressWarnings(rm(list = key, envir = .rs.CachedDataEnv)), add = TRUE)

   expect_identical(.rs.findDataFrame("", "", key, cacheDir), env[[key]])
})

test_that("the object explorer's cache survives a suspend", {
   cacheDir <- tempfile("explorer-cache-")
   dir.create(cacheDir)
   on.exit(unlink(cacheDir, recursive = TRUE), add = TRUE)

   cache <- .rs.explorer.getCache()
   id <- "serializationtest"
   object <- list(a = 1, b = list(c = "d"))
   cache[[id]] <- object
   on.exit(suppressWarnings(rm(list = id, envir = cache)), add = TRUE)

   .rs.explorer.saveCache(cacheDir)
   expect_true(.rs.rws.isRwsFile(file.path(cacheDir, id)))

   rm(list = id, envir = cache)
   .rs.explorer.restoreCache(cacheDir)
   expect_identical(cache[[id]], object)
})

test_that("a workspace of objects of many kinds comes back as R's serialization has it", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   # Made in the workspace, as a session's objects are made in the global
   # environment, so that the closures and formulas among them hold it and
   # not a frame of this test. Its parent is one that is written by name.
   env <- new.env(parent = globalenv())
   evalq(envir = env, {
      fit <- lm(mpg ~ wt + factor(cyl), data = mtcars)
      logistic <- glm(am ~ wt, data = mtcars, family = binomial)
      curve <- nls(mpg ~ a * exp(b * wt), data = mtcars, start = list(a = 40, b = -0.3))
      counts <- rpois(50, 3)
      likelihood <- stats4::mle(function(lambda = 1) -sum(dpois(counts, lambda, log = TRUE)))
      series <- ts(1:24, start = c(2020, 1), frequency = 12)
      frame <- data.frame(id = 1:3, when = as.Date("2024-01-01") + 0:2, kind = factor(c("a", "b", "a")))
      frame$nested <- list(1, "a", NULL)
      local <- as.POSIXlt("2024-01-01 12:00:00", tz = "America/Vancouver")
      strings <- c("ascii", "caf\u00e9", "\u65e5\u672c\u8a9e", NA)
      latin1 <- iconv("caf\u00e9", "UTF-8", "latin1")
      sequence <- 1:1e6
      call <- quote(if (a > b) f(a, b = 1)[[2]] else NULL)
      compiled <- compiler::cmpfun(function(x, ...) { y <- x + 1; y * 2 })
      counter <- local({ n <- 0; function() { n <<- n + 1; n } })
      generator <- setRefClass("RStudioTestAccount", fields = list(balance = "numeric"), where = environment())
      account <- generator$new(balance = 10)
   })

   if (requireNamespace("Matrix", quietly = TRUE))
      env$sparse <- Matrix::sparseMatrix(i = c(1, 3, 5), j = c(2, 4, 6), x = c(1.5, 2.5, 3.5))

   if (requireNamespace("S7", quietly = TRUE))
   {
      evalq(envir = env, {
         Point <- S7::new_class("RStudioTestPoint", properties = list(x = S7::class_double, y = S7::class_double))
         point <- Point(x = 1, y = 2)
      })
   }

   # Read as one object, the workspace has its names in the order they had,
   # which what R writes of it goes by. Not expect_identical(), which would
   # print megabytes of bytes that differ.
   .rs.saveObject(env, file)
   expect_true(.rs.rws.isRwsFile(file))
   expect_true(identical(serialize(.rs.readObject(file), NULL), serialize(env, NULL)))

   # loaded as a session's workspace is, its objects work as they did
   .rs.saveEnvironment(env, file)
   loaded <- new.env(parent = globalenv())
   names <- .rs.loadEnvironment(file, loaded)
   expect_setequal(names, ls(env, all.names = TRUE))

   newdata <- data.frame(wt = c(2, 3, 4), cyl = c(4, 6, 8))
   expect_identical(predict(loaded$fit, newdata), predict(env$fit, newdata))
   expect_identical(predict(loaded$curve, newdata), predict(env$curve, newdata))
   expect_identical(stats4::coef(loaded$likelihood), stats4::coef(env$likelihood))
   expect_identical(loaded$compiled(1), 4)
   expect_identical(loaded$counter(), 1)
   expect_identical(loaded$account$balance, 10)
   expect_identical(environment(formula(loaded$fit)), loaded)
})

test_that("a session wrapper falls back to R's own format only when needed", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)
   calls <- 0L
   wrap <- function(x)
   {
      calls <<- calls + 1L
      unclass(x)
   }
   wrapper <- list(wrap = wrap, unwrap = identity)
   saved <- options(rws = list(wrappers = list(rstudio_local = wrapper)))
   on.exit(options(saved), add = TRUE)

   env <- new.env(parent = baseenv())
   env$plain <- 42
   .rs.saveEnvironment(env, file)
   expect_true(.rs.rws.isRwsFile(file))

   env$nested <- list(structure(1:3, class = "rstudio_local"))
   logged <- withRwsLog(.rs.saveEnvironment(env, file))
   expect_match(logged, "rstudio_local.*'rws' option")
   expect_false(.rs.rws.isRwsFile(file))
   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(loaded$plain, env$plain)
   expect_identical(loaded$nested, env$nested)

   logged <- withRwsLog(.rs.saveObject(env$nested, file))
   expect_match(logged, "rstudio_local.*'rws' option")
   expect_false(.rs.rws.isRwsFile(file))
   expect_identical(.rs.readObject(file), env$nested)
   expect_identical(calls, 0L)
})
