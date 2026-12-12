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

test_that("rws can be used with this version of R", {
   expect_true(.rs.rws.enabled())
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

test_that("rws compresses where save() would have", {
   saved <- options(save.defaults = NULL, save.image.defaults = NULL)
   on.exit(options(saved), add = TRUE)

   expect_true(.rs.rws.compress())
   expect_true(.rs.rws.compress("save.image.defaults"))

   options(save.defaults = list(ascii = FALSE, compress = FALSE))
   expect_false(.rs.rws.compress())
   expect_true(.rs.rws.compress("save.image.defaults"))

   options(save.defaults = list(compress = "xz"))
   expect_true(.rs.rws.compress())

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

test_that("the global environment is saved as a suspended session saves it", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   assign(".rs.serialization.value", runif(10), envir = globalenv())
   assign(".rs.serialization.fn", eval(quote(function() .rs.serialization.value), globalenv()), envir = globalenv())
   on.exit(rm(list = c(".rs.serialization.value", ".rs.serialization.fn"), envir = globalenv()), add = TRUE)

   .rs.saveGlobalEnvironment(file)
   expect_true(.rs.rws.isRwsFile(file))

   # a function of the global environment belongs to wherever it is loaded
   # into, which for a resumed session is the global environment again
   loaded <- new.env(parent = baseenv())
   .rs.loadEnvironment(file, loaded)
   expect_identical(loaded$.rs.serialization.value, get(".rs.serialization.value", envir = globalenv()))
   expect_identical(environment(loaded$.rs.serialization.fn), loaded)
})

test_that("the global environment is saved by R when rws is not in use", {
   options(rstudio.rws.enabled = FALSE)
   on.exit(options(rstudio.rws.enabled = NULL), add = TRUE)

   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   # R saves the workspace with sys.save.image(), which closes every open
   # connection first, those of the test run included. R looks the function
   # up from the global environment, so a stand-in there is what gets called.
   assign("sys.save.image", function(name) writeLines("saved by R", name), envir = globalenv())
   on.exit(rm(list = "sys.save.image", envir = globalenv()), add = TRUE)

   .rs.saveGlobalEnvironment(file)
   expect_identical(readLines(file), "saved by R")
})

test_that("an attached environment is restored from what was saved of it", {
   file <- tempfile()
   on.exit(unlink(file), add = TRUE)

   env <- sharingEnvironment()
   .rs.saveEnvironment(env, file)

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
