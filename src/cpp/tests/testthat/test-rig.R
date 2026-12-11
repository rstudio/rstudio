#
# test-rig.R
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

context("rig")

# Runs 'expr' with RStudio's platform flags saying Windows, so the Windows rules
# are tested on every platform; tools:rstudio can't be mocked with
# local_mocked_bindings(), so the flags are set and put back by hand
withWindows <- function(expr)
{
   rsEnv <- as.environment("tools:rstudio")
   saved <- mget(c(".rs.platform.isWindows", ".rs.platform.isMacos"), envir = rsEnv)
   on.exit(for (name in names(saved)) assign(name, saved[[name]], envir = rsEnv), add = TRUE)
   assign(".rs.platform.isWindows", TRUE, envir = rsEnv)
   assign(".rs.platform.isMacos", FALSE, envir = rsEnv)
   force(expr)
}

test_that("R installation paths are checked before starting an installation", {

   root <- tempfile("r-install-path-")
   dir.create(root)
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   expect_identical(.rs.rig.validateInstallDir(root), normalizePath(root, winslash = "/"))
   target <- file.path(root, "R versions", "new")
   expect_identical(.rs.rig.validateInstallDir(target), normalizePath(target, winslash = "/", mustWork = FALSE))
   expect_false(dir.exists(target))
   expect_error(.rs.rig.validateInstallDir(""), "Choose")
   expect_error(.rs.rig.validateInstallDir(NA_character_), "Choose")
   expect_error(.rs.rig.validateInstallDir("relative/path"), "absolute path")
   expect_error(.rs.rig.validateInstallDir(paste0(root, "\nother")), "Choose")

   file <- file.path(root, "file")
   file.create(file)
   expect_error(.rs.rig.validateInstallDir(file), "must be a directory")
   expect_error(.rs.rig.validateInstallDir(file.path(file, "R")), "must be a directory")

})

test_that("custom installation roots remain discoverable and select the exact R", {

   root <- tempfile("custom R-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)
   registry <- file.path(root, "settings", "r-install-dirs")
   installs <- file.path(root, "R versions")
   expect_identical(.rs.rig.installDirs(registry), character())
   .rs.rig.rememberInstallDir(installs, registry)
   .rs.rig.rememberInstallDir(installs, registry)
   expect_identical(.rs.rig.installDirs(registry), installs)

   # a directory another session added in the meantime is kept, and one
   # both added is listed once
   other <- file.path(root, "other R versions")
   cat(other, installs, sep = "\n", file = registry, append = TRUE)
   .rs.rig.rememberInstallDir(file.path(root, "third"), registry)
   expect_identical(.rs.rig.installDirs(registry), c(installs, other, file.path(root, "third")))

   # Exercise the user-mode layouts used by Windows, macOS and Linux.
   for (layout in c(".", "Resources", "lib/R"))
   {
      prefix <- file.path(installs, gsub("[/\\.]", "_", layout))
      home <- file.path(prefix, layout)
      dir.create(file.path(home, "library", "base"), recursive = TRUE)
      dir.create(file.path(home, "include"), recursive = TRUE)
      writeLines(c('#define R_MAJOR "4"', '#define R_MINOR "5.2"'),
                 file.path(home, "include", "Rversion.h"))
      dir.create(file.path(prefix, "bin"), showWarnings = FALSE)
      file.create(file.path(prefix, "bin", if (.rs.platform.isWindows) "R.exe" else "R"))
   }

   installed <- .rs.rInstallations.scanRoots(.rs.rig.installDirs(registry))
   expect_equal(nrow(installed), 3L)
   expect_true(all(installed$version == "4.5.2"))
   expect_true(all(file.exists(installed$binary)))
   expect_equal(.rs.rig.installedRVersion("4.5.2", installs)$version, .rs.scalar("4.5.2"))
   expect_null(.rs.rig.installedRVersion("4.5.3", installs))
   expect_equal(.rs.rig.installedRVersion("4.5", installs)$version, .rs.scalar("4.5.2"))
   expect_equal(nrow(.rs.rInstallations.scanRoots(file.path(root, "missing"))), 0L)

})

# A stand-in for launchctl: 'state' holds whether rig's agent is loaded and
# the RSTUDIO_WHICH_R launchd exports, 'calls' records every invocation, and
# the verbs in 'failing' fail (as a missing launchctl would, with NULL).
fakeLaunchd <- function(loaded = FALSE, whichR = "")
{
   state <- new.env(parent = emptyenv())
   state$loaded <- loaded
   state$whichR <- whichR
   state$calls <- list()
   state$failing <- character()

   launchctl <- function(args)
   {
      state$calls[[length(state$calls) + 1L]] <- args
      verb <- args[[1L]]
      if (verb %in% state$failing)
         return(NULL)

      switch(verb,
         list = if (state$loaded) "{ \"Label\" = \"io.r-lib.rig.rstudio-which-r\"; }" else NULL,
         getenv = state$whichR,
         load = { state$loaded <- TRUE; "" },
         unload = { state$loaded <- FALSE; "" },
         setenv = { state$whichR <- args[[3L]]; "" },
         unsetenv = { state$whichR <- ""; "" },
         stop("unexpected launchctl verb: ", verb))
   }

   verbs <- function()
   {
      vapply(state$calls, function(call) call[[1L]], character(1))
   }

   list(state = state, launchctl = launchctl, verbs = verbs)
}

# A stand-in for rig that answers 'rig system dirs --user --json' with the
# given directories, or fails when none are given.
fakeRig <- function(home, dirs)
{
   rig <- file.path(home, "rig")
   lines <- if (is.null(dirs))
      c("#!/bin/sh", "exit 1")
   else
      c(
         "#!/bin/sh",
         # as rig prints it: a backslash in the folder is doubled in the JSON
         sprintf('root=$(printf \'%%s\' "${RIG_R_INSTALL_DIR:-%s}" | sed \'s/\\\\/\\\\\\\\/g\')', dirs$r_root),
         sprintf('printf \'{"r_root": "%%s", "binary_dir": "%%s"}\\n\' "$root" "%s"', dirs$binary_dir)
      )

   writeLines(lines, rig)
   Sys.chmod(rig, "0755")
   rig
}

test_that("the default R install directory is rig's user-mode root", {

   skip_if(.rs.platform.isWindows, "on Windows rig reads R's folder from the registry, which the stand-in rig can't imitate")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")

   withr::with_envvar(c(RIG_R_INSTALL_DIR = NA), {
      rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
      expect_identical(.rs.rig.defaultInstallDir(rig), root)

      # rig's own override is part of its effective root
      withr::with_envvar(c(RIG_R_INSTALL_DIR = "/custom/R"), {
         expect_identical(.rs.rig.defaultInstallDir(rig), "/custom/R")
      })

      expect_error(.rs.rig.defaultInstallDir(fakeRig(home, list(r_root = "", binary_dir = bin))),
                   "Unable to determine")
      expect_error(.rs.rig.defaultInstallDir(fakeRig(home, NULL)), "rig system dirs --user failed")
      expect_error(.rs.rig.defaultInstallDir(""), "rig was not found")
   })

})

test_that("rig is given the R install directory with backslashes on Windows only", {

   # the form validateInstallDir() produces on Windows (paths that may not
   # exist here, so they aren't resolved; that is tested below)
   keep <- function(path) path
   expect_identical(.rs.rig.installDirForRig("C:/Users/me/AppData/Roaming/rig/data/r", windows = TRUE, resolve = keep),
                    "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r")
   expect_identical(.rs.rig.installDirForRig("D:/", windows = TRUE, resolve = keep), "D:\\")
   expect_identical(.rs.rig.installDirForRig("//server/share/R versions", windows = TRUE, resolve = keep),
                    "\\\\server\\share\\R versions")
   expect_identical(.rs.rig.installDirForRig("C:\\R", windows = TRUE, resolve = keep), "C:\\R")

   # elsewhere a backslash is an ordinary character in a file name
   expect_identical(.rs.rig.installDirForRig("/home/me/R", windows = FALSE), "/home/me/R")
   expect_identical(.rs.rig.installDirForRig("/home/me/odd\\name", windows = FALSE), "/home/me/odd\\name")

   # the platform's own form is the default
   directory <- "C:/Users/me/R"
   expect_identical(.rs.rig.installDirForRig(directory),
                    .rs.rig.installDirForRig(directory, windows = .rs.platform.isWindows))

})

test_that("folders not created yet keep their names after the real path of what exists", {

   root <- tempfile("rig-real-path-")
   dir.create(root)
   on.exit(unlink(root, recursive = TRUE), add = TRUE)
   real <- normalizePath(root, winslash = "/")

   expect_identical(.rs.rig.realPath(root), real)
   expect_identical(.rs.rig.realPath(file.path(root, "new", "R")), paste0(real, "/new/R"))

})

test_that("rig is given the real R install directory when it's reached through a junction", {

   # rig 0.11 fails on its R links when the folder goes through a junction (#19468)
   root <- tempfile("rig-junction-")
   target <- file.path(root, "real")
   junction <- file.path(root, "junction")
   dir.create(target, recursive = TRUE)
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # junctions are Windows only; elsewhere a symbolic link resolves the same way
   if (identical(.Platform$OS.type, "windows"))
      expect_true(Sys.junction(target, junction))
   else
      expect_true(file.symlink(target, junction))

   expected <- chartr("/", "\\", normalizePath(target, winslash = "/"))
   expect_identical(.rs.rig.installDirForRig(junction, windows = TRUE), expected)
   expect_identical(.rs.rig.installDirForRig(file.path(junction, "new"), windows = TRUE),
                    paste0(expected, "\\new"))
   expect_identical(.rs.rig.installDirForRig(target, windows = TRUE), expected)

})

test_that("the bundled rig follows an explicit override and precedes system copies", {

   bundled <- file.path(tempdir(), "RStudio", "bin", "rig")
   override <- file.path(tempdir(), "custom", .rs.rig.exeName())
   candidates <- .rs.rig.candidatePaths(override = override, bundled = bundled)
   expect_identical(candidates[1:2], c(override, file.path(bundled, "bin", .rs.rig.exeName())))
   expect_identical(
      .rs.rig.candidatePaths(override = "", bundled = bundled)[[1L]],
      file.path(bundled, "bin", .rs.rig.exeName())
   )

})

test_that("the configured bundled rig is usable without an external installation", {

   # rig is bundled with the desktop only
   skip_if_not(identical(.rs.api.versionInfo()$mode, "desktop"), "not a desktop session")

   bundled <- file.path(.Call("rs_rigPath", PACKAGE = "(embedding)"), "bin", .rs.rig.exeName())
   expect_true(file.exists(bundled))
   expect_equal(.rs.rig.version(bundled), package_version(.rs.rig.pinnedVersion))
   expect_identical(
      .rs.rig.find(paths = c(tempfile("missing-rig-"), bundled)),
      normalizePath(bundled, winslash = "/")
   )

})

test_that("R versions match on major.minor only", {

   expect_true(.rs.rVersionMatches("4.4.1", "4.4.1"))
   expect_true(.rs.rVersionMatches("4.4.1", "4.4.3"))
   expect_true(.rs.rVersionMatches("4.4", "4.4.0"))
   expect_false(.rs.rVersionMatches("4.4.1", "4.5.0"))
   expect_false(.rs.rVersionMatches("4.4.1", "3.4.1"))

   # vectorized over candidates
   expect_identical(
      .rs.rVersionMatches("4.4.1", c("4.3.3", "4.4.0", "4.5.1")),
      c(FALSE, TRUE, FALSE)
   )

   # malformed versions never match
   expect_false(.rs.rVersionMatches("not-a-version", "4.4.1"))
   expect_false(.rs.rVersionMatches("4.4.1", "release"))
   expect_identical(.rs.rVersionMatches("oops", character()), logical())

})

test_that("an installed R is matched by major.minor, preferring the exact patch", {

   installed <- data.frame(
      version = c("4.3.3", "4.4.0", "4.4.2", "4.5.1"),
      path    = paste0("/opt/R/", c("4.3.3", "4.4.0", "4.4.2", "4.5.1")),
      binary  = paste0("/opt/R/", c("4.3.3", "4.4.0", "4.4.2", "4.5.1"), "/bin/R"),
      home    = paste0("/opt/R/", c("4.3.3", "4.4.0", "4.4.2", "4.5.1"), "/lib/R"),
      stringsAsFactors = FALSE
   )

   # exact match wins
   match <- .rs.findInstalledRVersion("4.4.0", installed, architecture = NULL)
   expect_equal(match$version, .rs.scalar("4.4.0"))
   expect_equal(match$binary, .rs.scalar("/opt/R/4.4.0/bin/R"))
   expect_equal(match$home, .rs.scalar("/opt/R/4.4.0/lib/R"))

   # otherwise the newest patch release of the same minor
   match <- .rs.findInstalledRVersion("4.4.1", installed, architecture = NULL)
   expect_equal(match$version, .rs.scalar("4.4.2"))

   # a version spec without a patch component also works
   match <- .rs.findInstalledRVersion("4.3", installed, architecture = NULL)
   expect_equal(match$version, .rs.scalar("4.3.3"))

   # nothing installed from that minor
   expect_null(.rs.findInstalledRVersion("4.2.0", installed, architecture = NULL))
   expect_null(.rs.findInstalledRVersion("4.4.1", installed[0, ], architecture = NULL))
   expect_null(.rs.findInstalledRVersion("bogus", installed, architecture = NULL))

})

test_that("the newest patch release is chosen by version, not by position or text", {

   # 4.4.10 sorts before 4.4.9 as text, and is listed first here, so neither
   # the last row nor a lexical ranking would pick it
   versions <- c("4.4.10", "4.4.9")
   installed <- data.frame(
      version = versions,
      path    = paste0("/opt/R/", versions),
      binary  = paste0("/opt/R/", versions, "/bin/R"),
      home    = paste0("/opt/R/", versions, "/lib/R"),
      stringsAsFactors = FALSE
   )

   match <- .rs.findInstalledRVersion("4.4.1", installed, architecture = NULL)
   expect_equal(match$version, .rs.scalar("4.4.10"))

   match <- .rs.findInstalledRVersion("4.4.1", installed[2:1, ], architecture = NULL)
   expect_equal(match$version, .rs.scalar("4.4.10"))

})

test_that("the architectures of an R build are read from libR", {

   skip_on_os("windows")

   root <- tempfile("r-builds-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # thin images carry their CPU type after the magic; universal images
   # carry a table of them (arm64 is 0x0100000c, x86_64 is 0x01000007)
   headers <- list(
      arm64     = as.raw(c(0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01)),
      x86_64    = as.raw(c(0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01)),
      universal = as.raw(c(
         0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02,
         0x01, 0x00, 0x00, 0x07, rep(0x00, 16),
         0x01, 0x00, 0x00, 0x0c, rep(0x00, 16)
      )),
      text      = charToRaw("#!/bin/sh\n")
   )

   for (name in names(headers))
   {
      dir.create(file.path(root, name, "lib"), recursive = TRUE)
      writeBin(headers[[name]], file.path(root, name, "lib", "libR.dylib"))
   }

   expect_identical(.rs.rInstallations.architectures(file.path(root, "arm64")), "arm64")
   expect_identical(.rs.rInstallations.architectures(file.path(root, "x86_64")), "x86_64")
   expect_identical(.rs.rInstallations.architectures(file.path(root, "universal")), c("x86_64", "arm64"))
   expect_identical(.rs.rInstallations.architectures(file.path(root, "text")), character())

   # a universal image whose table is cut short
   dir.create(file.path(root, "truncated", "lib"), recursive = TRUE)
   writeBin(headers$universal[1:10], file.path(root, "truncated", "lib", "libR.dylib"))
   expect_identical(.rs.rInstallations.architectures(file.path(root, "truncated")), character())
   expect_identical(.rs.rInstallations.architectures(file.path(root, "missing")), character())

   # a build for the preferred architecture wins over an emulated one
   installed <- data.frame(
      version = c("4.4.1", "4.4.1"),
      path    = file.path(root, c("x86_64", "arm64")),
      binary  = file.path(root, c("x86_64", "arm64"), "bin", "R"),
      home    = file.path(root, c("x86_64", "arm64")),
      stringsAsFactors = FALSE
   )

   match <- .rs.findInstalledRVersion("4.4.1", installed, architecture = "arm64")
   expect_equal(match$home, .rs.scalar(file.path(root, "arm64")))

   # an emulated build is still used when it is the only one
   match <- .rs.findInstalledRVersion("4.4.1", installed[1L, ], architecture = "arm64")
   expect_equal(match$home, .rs.scalar(file.path(root, "x86_64")))

   # no preference otherwise
   match <- .rs.findInstalledRVersion("4.4.1", installed, architecture = NULL)
   expect_equal(match$home, .rs.scalar(file.path(root, "x86_64")))

   # the chooser says which builds would run emulated
   offered <- .rs.rInstallations.forChooser("3.6.0", installed, current = file.path(root, "arm64"), architecture = "arm64")
   emulated <- vapply(offered, function(entry) isTRUE(entry$emulated), logical(1))
   homes <- vapply(offered, function(entry) as.character(entry$home), character(1))
   expect_identical(emulated[homes == file.path(root, "x86_64")], TRUE)
   expect_identical(emulated[homes == file.path(root, "arm64")], FALSE)

})

test_that("the R installations offered for choosing R are the supported ones, newest first", {

   versions <- c("4.3.3", "3.5.0", "4.5.1", "4.4.10", "4.4.9")
   installed <- data.frame(
      version = versions,
      path    = paste0("/opt/R/", versions),
      binary  = paste0("/opt/R/", versions, "/bin/R"),
      home    = paste0("/opt/R/", versions, "/lib/R"),
      stringsAsFactors = FALSE
   )

   offered <- .rs.rInstallations.forChooser(
      minimum      = "3.6.0",
      installed    = installed,
      current      = "/opt/R/4.4.9/lib/R",
      architecture = NULL
   )

   field <- function(name, type) vapply(offered, function(entry) as.vector(entry[[name]]), type)
   expect_identical(field("version", character(1)), c("4.5.1", "4.4.10", "4.4.9", "4.3.3"))
   expect_identical(field("current", logical(1)), c(FALSE, FALSE, TRUE, FALSE))
   expect_identical(field("binary", character(1))[[1L]], "/opt/R/4.5.1/bin/R")
   expect_false(any(field("emulated", logical(1))))
   expect_true(all(field("orthogonal", logical(1))))

})

test_that("the R in use is offered for choosing R even when it was found nowhere else", {

   home <- tempfile("r-home-")
   dir.create(file.path(home, "include"), recursive = TRUE)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   writeLines(
      c('#define R_MAJOR  "4"', '#define R_MINOR  "4.1"'),
      file.path(home, "include", "Rversion.h")
   )

   installed <- data.frame(
      version = "4.5.1",
      path    = "/opt/R/4.5.1",
      binary  = "/opt/R/4.5.1/bin/R",
      home    = "/opt/R/4.5.1/lib/R",
      stringsAsFactors = FALSE
   )

   offered <- .rs.rInstallations.forChooser("3.6.0", installed, current = home, architecture = NULL, arch = "")

   expect_length(offered, 2L)
   expect_identical(as.vector(offered[[1L]]$version), "4.5.1")
   expect_false(isTRUE(offered[[1L]]$current))
   expect_identical(as.vector(offered[[2L]]$version), "4.4.1")
   expect_true(isTRUE(offered[[2L]]$current))
   expect_identical(basename(dirname(as.vector(offered[[2L]]$binary))), "bin")

   # nothing is offered twice once the R in use is among those found
   installed <- rbind(installed, data.frame(
      version = "4.4.1",
      path    = home,
      binary  = file.path(home, "bin", "R"),
      home    = home,
      stringsAsFactors = FALSE
   ))
   expect_length(.rs.rInstallations.forChooser("3.6.0", installed, current = home, architecture = NULL), 2L)

})

test_that("the R in use is told apart from the other architecture of its installation", {

   home <- "C:/Program Files/R/R-4.1.3"

   # a 64-bit session: bin/x64 and bin/R.exe run it, bin/i386 doesn't
   expect_true(.rs.rInstallations.isCurrent(file.path(home, "bin/x64/R.exe"), home, home, arch = "/x64"))
   expect_true(.rs.rInstallations.isCurrent(file.path(home, "bin/R.exe"), home, home, arch = "/x64"))
   expect_false(.rs.rInstallations.isCurrent(file.path(home, "bin/i386/R.exe"), home, home, arch = "/x64"))

   # a 32-bit session
   expect_true(.rs.rInstallations.isCurrent(file.path(home, "bin/i386/R.exe"), home, home, arch = "/i386"))
   expect_false(.rs.rInstallations.isCurrent(file.path(home, "bin/R.exe"), home, home, arch = "/i386"))

   # elsewhere there is one R per installation
   expect_true(.rs.rInstallations.isCurrent("/opt/R/4.4.1/bin/R", "/opt/R/4.4.1/lib/R", "/opt/R/4.4.1/lib/R", arch = ""))
   expect_false(.rs.rInstallations.isCurrent("/opt/R/4.4.1/bin/R", "/opt/R/4.4.1/lib/R", "/opt/R/4.5.0/lib/R", arch = ""))
   expect_false(.rs.rInstallations.isCurrent("/opt/R/4.4.1/bin/R", "", "/opt/R/4.4.1/lib/R", arch = ""))

})

test_that("R installations recorded in the Windows registry are found wherever they are", {

   # what utils::readRegistry() reports for the R-core keys: the key's own
   # values (the current version), and a subkey per version
   registry <- list(
      HLM = list(
         "SOFTWARE\\R-core\\R64" = list(
            "Current Version" = "4.5.0",
            InstallPath = "C:\\Program Files\\R\\R-4.5.0",
            "4.5.0" = list(InstallPath = "C:\\Program Files\\R\\R-4.5.0"),
            "4.3.3" = list(InstallPath = "D:\\R\\R-4.3.3")
         )
      ),
      HCU = list(
         "SOFTWARE\\R-core\\R" = list(
            "4.4.1" = list(InstallPath = "C:\\Users\\me\\R\\R-4.4.1")
         )
      )
   )

   read <- function(key, hive, maxdepth, view) {
      entries <- registry[[hive]][[key]]
      if (is.null(entries))
         stop("cannot open key")
      entries
   }

   homes <- .rs.rInstallations.registryHomes(read)
   expect_setequal(
      gsub("\\\\", "/", homes),
      c("C:/Program Files/R/R-4.5.0", "D:/R/R-4.3.3", "C:/Users/me/R/R-4.4.1")
   )

   expect_identical(.rs.rInstallations.registryHomes(function(...) stop("no registry")), character())

})

test_that("an R executable the user browsed to is described as the chooser lists it", {

   skip_on_os("windows")

   # an R home, and a stand-in launcher that reports it as R does
   root <- tempfile("r-browsed-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)
   home <- file.path(root, "lib", "R")
   dir.create(file.path(home, "library", "base"), recursive = TRUE)
   dir.create(file.path(home, "include"))
   writeLines(
      c('#define R_MAJOR  "3"', '#define R_MINOR  "5.2"'),
      file.path(home, "include", "Rversion.h")
   )
   binary <- file.path(root, "bin", "R")
   dir.create(dirname(binary))
   writeLines(c("#!/bin/sh", sprintf("echo '%s'", home)), binary)
   Sys.chmod(binary, "755")

   entry <- .rs.rInstallations.describe(binary, minimum = "3.6.0", current = R.home(), architecture = NULL)
   expect_identical(as.vector(entry$version), "3.5.2")
   expect_identical(as.vector(entry$binary), binary)
   expect_identical(as.vector(entry$home), home)
   expect_false(isTRUE(entry$current))
   expect_false(isTRUE(entry$supported))

   entry <- .rs.rInstallations.describe(binary, minimum = "3.5.0", current = home, architecture = NULL)
   expect_true(isTRUE(entry$supported))
   expect_true(isTRUE(entry$current))

   # anything else is not an R installation
   expect_null(.rs.rInstallations.describe(file.path(root, "missing"), minimum = "3.6.0", architecture = NULL))
   notR <- file.path(home, "include", "Rversion.h")
   expect_null(suppressWarnings(.rs.rInstallations.describe(notR, minimum = "3.6.0", architecture = NULL)))

})

test_that("only the R launcher of a macOS framework version is described as R", {

   skip_on_os("windows")

   # a framework version's home is taken from the path, so any file in it
   # would otherwise pass for that version of R
   root <- tempfile("r-framework-browsed-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)
   home <- file.path(root, "R.framework", "Versions", "4.4-arm64", "Resources")
   dir.create(file.path(home, "library", "base"), recursive = TRUE)
   dir.create(file.path(home, "include"))
   header <- file.path(home, "include", "Rversion.h")
   writeLines(c('#define R_MAJOR  "4"', '#define R_MINOR  "4.1"'), header)
   dir.create(file.path(home, "bin"))
   launcher <- file.path(home, "bin", "R")
   writeLines("#!/bin/sh", launcher)
   Sys.chmod(launcher, "755")

   entry <- .rs.rInstallations.describe(launcher, minimum = "3.6.0", current = R.home(), architecture = NULL)
   expect_identical(as.vector(entry$version), "4.4.1")
   expect_identical(as.vector(entry$binary), launcher)

   expect_null(.rs.rInstallations.describe(header, minimum = "3.6.0", architecture = NULL))

   # another executable in it is not its launcher
   rscript <- file.path(home, "bin", "Rscript")
   writeLines("#!/bin/sh", rscript)
   Sys.chmod(rscript, "755")
   expect_null(.rs.rInstallations.describe(rscript, minimum = "3.6.0", architecture = NULL))

   # nor is a launcher beside the version's home, which would otherwise be
   # taken for the live installation (see rig.rHome)
   old <- file.path(dirname(home), "Resources.old", "bin", "R")
   dir.create(dirname(old), recursive = TRUE)
   writeLines("#!/bin/sh", old)
   Sys.chmod(old, "755")
   expect_null(.rs.rInstallations.describe(old, minimum = "3.6.0", architecture = NULL))
   expect_null(.rs.rInstallations.describe(file.path(home, "bin"), minimum = "3.6.0", architecture = NULL))

})

test_that("only version numbers are accepted as R versions", {

   expect_true(.rs.rVersionIsValid("4.4"))
   expect_true(.rs.rVersionIsValid("4.4.1"))

   expect_false(.rs.rVersionIsValid("release"))
   expect_false(.rs.rVersionIsValid("4"))
   expect_false(.rs.rVersionIsValid("4.4.1.1"))
   expect_false(.rs.rVersionIsValid("<img src=x onerror=alert(1)>"))
   expect_false(.rs.rVersionIsValid("4.4.1 <b>"))
   expect_false(.rs.rVersionIsValid(NA_character_))
   expect_false(.rs.rVersionIsValid(c("4.4.1", "4.5.0")))
   expect_false(.rs.rVersionIsValid(441))
   expect_false(.rs.rVersionIsValid(NULL))

})

test_that("the pinned rig version is the bundled one", {

   # the bundled release is pinned in dependencies/common/rig.cmake, reached
   # from the source tree the tests are run from
   testsDir <- Sys.getenv("TESTTHAT_TESTS_DIR", unset = NA)
   skip_if(is.na(testsDir), "TESTTHAT_TESTS_DIR is not set")
   cmake <- file.path(testsDir, "..", "..", "..", "..", "dependencies", "common", "rig.cmake")
   skip_if_not(file.exists(cmake), "dependencies/common/rig.cmake not found")
   contents <- readLines(cmake, warn = FALSE)

   version <- grep("^set\\(RSTUDIO_RIG_VERSION ", contents, value = TRUE)
   expect_length(version, 1L)
   expect_identical(sub('.*"(.*)".*', "\\1", version), as.character(.rs.rig.pinnedVersion))

})

test_that("the home of an R installation is found from its root", {

   root <- tempfile("r-install-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # nothing that looks like R
   dir.create(root)
   expect_identical(.rs.rInstallations.homeFromPath(root), "")
   expect_identical(.rs.rInstallations.homeFromPath(""), "")

   # a Linux-style prefix, with the home under lib/R
   home <- file.path(root, "lib", "R")
   dir.create(file.path(home, "library", "base"), recursive = TRUE)
   expect_identical(
      .rs.rInstallations.homeFromPath(root),
      normalizePath(home, winslash = "/")
   )

   # the version comes from the installation's headers
   expect_identical(.rs.rInstallations.versionFromHome(home), "")
   dir.create(file.path(home, "include"))
   writeLines(
      c("#define R_MAJOR  \"4\"", "#define R_MINOR  \"4.2\"", "#define R_STATUS \"\""),
      file.path(home, "include", "Rversion.h")
   )
   expect_identical(.rs.rInstallations.versionFromHome(home), "4.4.2")

})

test_that("R installations found without rig are well-formed", {

   installed <- .rs.rInstallations.scan()
   expect_identical(names(installed), c("version", "path", "binary", "home"))
   expect_true(all(vapply(installed$version, .rs.rVersionIsValid, logical(1))))
   expect_true(all(file.exists(installed$binary)))

})

test_that("ARM64 R from CRAN's installer is found without rig on Windows", withWindows({

   root <- tempfile("r-roots-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # an R home with what the scan reads: base, Rversion.h and R.exe
   makeHome <- function(home, major, minor) {
      dir.create(file.path(home, "library", "base"), recursive = TRUE)
      dir.create(file.path(home, "include"))
      dir.create(file.path(home, "bin"))
      file.create(file.path(home, "bin", "R.exe"))
      writeLines(
         c(sprintf("#define R_MAJOR  \"%s\"", major), sprintf("#define R_MINOR  \"%s\"", minor), "#define R_STATUS \"\""),
         file.path(home, "include", "Rversion.h")
      )
   }

   # CRAN's ARM64 installer uses R-aarch64 in place of R, for all users and per user
   homes <- file.path(root, c("Program Files/R-aarch64/R-4.6.2", "Local/Programs/R-aarch64/R-4.5.0"))
   makeHome(homes[[1L]], "4", "6.2")
   makeHome(homes[[2L]], "4", "5.0")

   saved <- Sys.getenv(c("ProgramFiles", "LOCALAPPDATA"))
   on.exit(do.call(Sys.setenv, as.list(saved)), add = TRUE)
   Sys.setenv(ProgramFiles = file.path(root, "Program Files"), LOCALAPPDATA = file.path(root, "Local"))

   installed <- .rs.rInstallations.scan()
   found <- match(normalizePath(homes, winslash = "/"), installed$home)
   expect_false(anyNA(found))
   expect_identical(installed$version[found], c("4.6.2", "4.5.0"))

}))

test_that("listing installed R versions without rig gives an empty table", {

   installed <- .rs.rig.list(rig = "")
   expect_s3_class(installed, "data.frame")
   expect_equal(nrow(installed), 0L)
   expect_identical(names(installed), c("version", "path", "binary", "home"))

})

test_that("only the minimum R version is enforced", {

   expect_true(.rs.rVersionSupported("4.4.1", "3.6.0"))
   expect_true(.rs.rVersionSupported("3.6.0", "3.6.0"))

   # newer than RStudio was tested with still runs
   expect_true(.rs.rVersionSupported("4.7.0", "3.6.0"))
   expect_true(.rs.rVersionSupported("5.0.0", "3.6.0"))

   expect_false(.rs.rVersionSupported("3.5.3", "3.6.0"))
   expect_false(.rs.rVersionSupported("release", "3.6.0"))

})

test_that("the home of a macOS framework install is derived from its path", {
   
   binary <- "/Library/Frameworks/R.framework/Versions/4.4-arm64/Resources/bin/R"
   expect_identical(
      .rs.rig.rHome(binary),
      "/Library/Frameworks/R.framework/Versions/4.4-arm64/Resources"
   )
   
   # a missing binary elsewhere has no known home
   expect_identical(.rs.rig.rHome("/opt/R/none/bin/R"), "")
   
})

test_that("the home of a Windows Rterm.exe or Rgui.exe is derived from its path", {

   # never run: asked for RHOME, these start R
   home <- normalizePath(tempfile("R-4.5.0-"), winslash = "/", mustWork = FALSE)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   dir.create(file.path(home, "bin", "x64"), recursive = TRUE)
   rterm <- file.path(home, "bin", "x64", "Rterm.exe")
   rgui <- file.path(home, "bin", "x64", "Rgui.exe")
   file.create(rterm, rgui)

   expect_identical(.rs.rig.rHome(rterm, windows = TRUE), home)
   expect_identical(.rs.rig.rHome(rgui, windows = TRUE), home)

   # as R 4.1 and earlier lay out a 32-bit build
   dir.create(file.path(home, "bin", "i386"))
   rterm32 <- file.path(home, "bin", "i386", "RTerm.exe")
   file.create(rterm32)
   expect_identical(.rs.rig.rHome(rterm32, windows = TRUE), home)

})

test_that("macOS framework versions that run the default R are recognized", {

   root <- tempfile("r-framework-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   home <- file.path(root, "R.framework", "Versions", "4.4-arm64", "Resources")
   dir.create(file.path(home, "bin"), recursive = TRUE)

   # as installed by CRAN: the launcher names the framework's shared home
   writeLines(
      c("#!/bin/sh", "R_HOME_DIR=/Library/Frameworks/R.framework/Resources"),
      file.path(home, "bin", "R")
   )
   expect_false(.rs.rInstallations.isOrthogonal(home))

   # as rewritten by 'rig system make-orthogonal'
   writeLines(
      c("#!/bin/sh", "R_HOME_DIR=/Library/Frameworks/R.framework/Versions/4.4-arm64/Resources"),
      file.path(home, "bin", "R")
   )
   expect_true(.rs.rInstallations.isOrthogonal(home))

   # other installations are unaffected
   expect_true(.rs.rInstallations.isOrthogonal("/opt/R/4.4.1/lib/R"))

})

test_that("the current macOS framework version runs as itself", {

   skip_on_os("windows")

   root <- tempfile("r-framework-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   versions <- file.path(root, "R.framework", "Versions")
   for (name in c("4.4-arm64", "4.5-arm64"))
   {
      home <- file.path(versions, name, "Resources")
      dir.create(file.path(home, "bin"), recursive = TRUE)
      writeLines(
         c("#!/bin/sh", "R_HOME_DIR=/Library/Frameworks/R.framework/Resources"),
         file.path(home, "bin", "R")
      )
   }

   # the shared paths resolve to the current version, so it needs no rewrite
   file.symlink("4.5-arm64", file.path(versions, "Current"))
   expect_true(.rs.rInstallations.isOrthogonal(file.path(versions, "4.5-arm64", "Resources")))
   expect_false(.rs.rInstallations.isOrthogonal(file.path(versions, "4.4-arm64", "Resources")))

   # also when the current version is asked about through the link
   expect_true(.rs.rInstallations.isOrthogonal(file.path(versions, "Current", "Resources")))

})

test_that("installed R versions are listed once per session unless refreshed", {

   cache <- .rs.rInstallationsCache
   old <- cache$installed
   on.exit({
      if (is.null(old))
         rm(list = "installed", envir = cache)
      else
         cache$installed <- old
   }, add = TRUE)

   installed <- data.frame(
      version = "4.4.1",
      path    = "/opt/R/4.4.1",
      binary  = "/opt/R/4.4.1/bin/R",
      home    = "/opt/R/4.4.1/lib/R",
      stringsAsFactors = FALSE
   )
   cache$installed <- installed

   expect_identical(.rs.rInstallations.cached(), installed)
   match <- .rs.findInstalledRVersion("4.4", architecture = NULL, refresh = FALSE)
   expect_equal(match$binary, .rs.scalar("/opt/R/4.4.1/bin/R"))

})

test_that("rig older than the pinned release is passed over", {

   dir <- tempfile("rig-bin-")
   dir.create(dir)
   on.exit(unlink(dir, recursive = TRUE), add = TRUE)

   rig <- file.path(dir, if (.rs.platform.isWindows) "rig.cmd" else "rig")
   writeRig <- function(output)
   {
      writeLines(c(if (.rs.platform.isWindows) "@echo off" else "#!/bin/sh",
                   paste("echo", output)), rig)
      Sys.chmod(rig, "0755")
   }
   writeRig("RIG -- The R Installation Manager 0.9.1")
   expect_equal(.rs.rig.version(rig), package_version("0.9.1"))
   expect_identical(.rs.rig.find(paths = rig), "")

   writeRig(paste("RIG -- The R Installation Manager", .rs.rig.pinnedVersion))
   expect_equal(.rs.rig.version(rig), package_version(.rs.rig.pinnedVersion))
   expect_identical(.rs.rig.find(paths = rig), normalizePath(rig, winslash = "/"))

   writeRig("not rig")
   expect_null(.rs.rig.version(rig))

})

test_that("the machine architecture is reported as is where it can't differ", {

   expect_identical(.rs.rig.machine("arm64"), "arm64")
   if (!.rs.platform.isMacos)
   {
      expect_false(.rs.isAppleSilicon())
      # on Windows the machine comes from kernel32.dll, so an ARM64 PC says arm64
      if (!.rs.platform.isWindows)
         expect_identical(.rs.rig.machine("x86_64"), "x86_64")
   }

})

test_that("an x86_64 R on Apple silicon reports the hardware", {

   skip_if_not(.rs.platform.isMacos, "Apple silicon is a macOS concern")

   # sysctl is the oracle the in-process check replaced; the key is absent
   # on Intel Macs, where sysctl fails
   arm64 <- suppressWarnings(
      system2("/usr/sbin/sysctl", c("-n", "hw.optional.arm64"), stdout = TRUE, stderr = FALSE)
   )
   expected <- identical(trimws(arm64[1L]), "1")

   expect_identical(.rs.isAppleSilicon(), expected)
   expect_identical(.rs.rig.machine("x86_64"), if (expected) "arm64" else "x86_64")

})

test_that("a user-mode install leaves rig's default R setup as it was", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   launchd <- fakeLaunchd(whichR = "/opt/homebrew/bin/R")
   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")
   expect_setequal(names(paths), c("current", "R", "Rscript", "launchAgent"))

   # a quick link from before the install is kept
   writeLines("#!/bin/sh", paths[["Rscript"]])
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   expect_identical(snapshot$pid, Sys.getpid())
   expect_false(snapshot$loaded)
   expect_identical(snapshot$whichR, "/opt/homebrew/bin/R")

   # nothing added: nothing removed, and launchd only consulted
   nothing <- list(removed = character(), restored = character(), failed = character())
   expect_identical(.rs.rig.userDefaultRestore(snapshot, launchd$launchctl), nothing)
   expect_identical(launchd$verbs(), c("list", "getenv", "list", "getenv"))
   expect_identical(.rs.rig.restoreMessages(nothing), character())

   # rig sets a default: the links (one of them dangling) and the agent,
   # which it loads, and loading sets RSTUDIO_WHICH_R
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))
   expect_true(file.symlink(file.path(installed, "bin", "R"), paths[["R"]]))
   dir.create(dirname(paths[["launchAgent"]]), recursive = TRUE)
   writeLines("<plist/>", paths[["launchAgent"]])
   launchd$state$loaded <- TRUE
   launchd$state$whichR <- file.path(installed, "bin", "R")
   launchd$state$calls <- list()

   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_setequal(result$removed, unname(paths[c("current", "R", "launchAgent")]))
   expect_identical(result$restored, character())
   expect_identical(result$failed, character())
   expect_false(any(.rs.rig.pathExists(paths[c("current", "R", "launchAgent")])))
   expect_true(file.exists(paths[["Rscript"]]))
   expect_true(dir.exists(installed))

   # the agent is unloaded, and the variable it exported put back
   expect_identical(launchd$verbs(), c("list", "unload", "getenv", "setenv"))
   expect_false(launchd$state$loaded)
   expect_identical(launchd$state$whichR, "/opt/homebrew/bin/R")

   messages <- .rs.rig.restoreMessages(result)
   expect_length(messages, 1L)
   expect_match(messages, "^Removed the default R setup rig added outside RStudio: ")

})

test_that("RSTUDIO_WHICH_R is unset again when launchd had no value for it", {

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   launchd <- fakeLaunchd()
   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   expect_identical(snapshot$whichR, "")

   dir.create(dirname(paths[["launchAgent"]]), recursive = TRUE)
   writeLines("<plist/>", paths[["launchAgent"]])
   launchd$state$loaded <- TRUE
   launchd$state$whichR <- "/some/R"
   launchd$state$calls <- list()

   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$removed, unname(paths[["launchAgent"]]))
   expect_identical(launchd$verbs(), c("list", "unload", "getenv", "unsetenv"))
   expect_identical(launchd$state$whichR, "")

   # off macOS there is no agent, and launchd is never consulted
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "linux")
   expect_identical(names(paths), c("current", "R", "Rscript"))
   expect_identical(basename(paths[["current"]]), "current")
   launchd$state$calls <- list()
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   expect_identical(.rs.rig.userDefaultRestore(snapshot, launchd$launchctl)$failed, character())
   expect_length(launchd$state$calls, 0L)

})

test_that("launchd's environment is read and changed in the GUI session", {

   # a session started from tmux is in a Background launchd session, whose
   # environment is not the one applications opened from the Dock inherit
   calls <- list()
   uid <- "502"
   rsEnv <- as.environment("tools:rstudio")
   original <- get(".rs.rig.command", envir = rsEnv)
   on.exit(assign(".rs.rig.command", original, envir = rsEnv), add = TRUE)
   assign(".rs.rig.command", function(command, args) {
      calls[[length(calls) + 1L]] <<- c(command, args)
      if (identical(command, "/usr/bin/id")) uid else ""
   }, envir = rsEnv)

   .rs.rig.launchctl(c("getenv", "RSTUDIO_WHICH_R"))
   .rs.rig.launchctl(c("setenv", "RSTUDIO_WHICH_R", "/some/R"))
   .rs.rig.launchctl(c("unsetenv", "RSTUDIO_WHICH_R"))
   id <- c("/usr/bin/id", "-u")
   gui <- c("/bin/launchctl", "asuser", "502", "/bin/launchctl")
   expect_identical(calls, list(
      id, c(gui, "getenv", "RSTUDIO_WHICH_R"),
      id, c(gui, "setenv", "RSTUDIO_WHICH_R", "/some/R"),
      id, c(gui, "unsetenv", "RSTUDIO_WHICH_R")
   ))

   # the verbs for jobs already reach the GUI session's agents
   calls <- list()
   .rs.rig.launchctl(c("list", .rs.rig.launchAgentLabel))
   .rs.rig.launchctl(c("unload", "/some/agent.plist"))
   expect_identical(calls, list(
      c("/bin/launchctl", "list", .rs.rig.launchAgentLabel),
      c("/bin/launchctl", "unload", "/some/agent.plist")
   ))

   # without the user's ID, launchd's environment is not touched at all
   calls <- list()
   uid <- NULL
   expect_null(.rs.rig.launchctl(c("unsetenv", "RSTUDIO_WHICH_R")))
   expect_identical(calls, list(id))

})

test_that("links rig repoints and an agent it rewrites are put back", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")

   # the default R was removed with 'rig rm': 'Current' and the quick links
   # dangle, and the agent (which rig keeps while any R is left) still names
   # the removed R, with launchd still exporting it from the last login
   removed <- file.path(root, "4.3.3")
   expect_true(file.symlink(removed, paths[["current"]]))
   expect_true(file.symlink(file.path(removed, "bin", "R"), paths[["R"]]))
   expect_true(file.symlink(file.path(removed, "bin", "Rscript"), paths[["Rscript"]]))
   dir.create(dirname(paths[["launchAgent"]]), recursive = TRUE)
   oldAgent <- sprintf("<plist>%s</plist>\n", file.path(removed, "bin", "R"))
   writeBin(charToRaw(oldAgent), paths[["launchAgent"]])
   launchd <- fakeLaunchd(loaded = TRUE, whichR = file.path(removed, "bin", "R"))
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   expect_true(all(snapshot$existed))
   expect_identical(snapshot$agent, charToRaw(oldAgent))
   expect_true(snapshot$loaded)

   # rig sees no default (a dangling link does not exist to it), repoints
   # 'Current' at the new R, cannot replace the dangling quick links, and
   # rewrites, reloads and so re-exports the agent
   installed <- file.path(root, "4.2.3")
   dir.create(installed)
   unlink(paths[["current"]])
   expect_true(file.symlink(installed, paths[["current"]]))
   writeBin(charToRaw(sprintf("<plist>%s</plist>\n", file.path(installed, "bin", "R"))), paths[["launchAgent"]])
   launchd$state$whichR <- file.path(installed, "bin", "R")
   launchd$state$calls <- list()

   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$removed, character())
   expect_setequal(result$restored, unname(paths[c("current", "launchAgent")]))
   expect_identical(result$failed, character())

   # the links dangle as before, the agent is the old one, loaded, and
   # exporting the old R again
   expect_identical(unname(Sys.readlink(paths[["current"]])), removed)
   expect_identical(unname(Sys.readlink(paths[["R"]])), file.path(removed, "bin", "R"))
   expect_identical(.rs.rig.readBytes(paths[["launchAgent"]]), charToRaw(oldAgent))
   expect_identical(launchd$verbs(), c("list", "unload", "load", "getenv", "setenv"))
   expect_true(launchd$state$loaded)
   expect_identical(launchd$state$whichR, file.path(removed, "bin", "R"))
   expect_match(.rs.rig.restoreMessages(result), "^Put back the default R setup rig changed outside RStudio: ")

   # an agent rig merely loads (one that was up to date but unloaded) is
   # unloaded again
   launchd$state$calls <- list()
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   launchd$state$loaded <- FALSE
   snapshot$loaded <- FALSE
   launchd$state$loaded <- TRUE
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result, list(removed = character(), restored = character(), failed = character()))
   expect_identical(launchd$verbs(), c("list", "unload", "getenv"))
   expect_false(launchd$state$loaded)

})

test_that("a repointed link whose directory was removed by hand is left alone", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")

   # 'Current' dangled, rig repointed it at the new R, the session exited
   # mid-install, and the user then removed rig's R directory wholesale
   removed <- file.path(root, "4.3.3")
   expect_true(file.symlink(removed, paths[["current"]]))
   launchd <- fakeLaunchd()
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   installed <- file.path(root, "4.2.3")
   dir.create(installed)
   unlink(paths[["current"]])
   expect_true(file.symlink(installed, paths[["current"]]))
   unlink(root, recursive = TRUE)

   # the old link is not recreated in a directory the user chose to remove,
   # and (so that it does not block later installs) that is not a failure
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result, list(removed = character(), restored = character(), failed = character()))
   expect_false(dir.exists(root))

})

test_that("what could not be undone after a user-mode install is reported", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")
   skip_if(identical(Sys.info()[["effective_user"]], "root"), "root can remove anything")

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit({
      Sys.chmod(bin, "0755")
      unlink(c(root, bin, home), recursive = TRUE)
   }, add = TRUE)

   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")
   launchd <- fakeLaunchd()
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)

   # rig sets a default, but the agent will not unload and the quick-link
   # directory cannot be written to any more
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))
   expect_true(file.symlink(file.path(installed, "bin", "R"), paths[["R"]]))
   dir.create(dirname(paths[["launchAgent"]]), recursive = TRUE)
   writeLines("<plist/>", paths[["launchAgent"]])
   launchd$state$loaded <- TRUE
   launchd$state$whichR <- file.path(installed, "bin", "R")
   launchd$state$failing <- c("unload", "unsetenv")
   Sys.chmod(bin, "0555")

   # the agent keeps its file, which the next try needs to unload it
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$removed, unname(paths[["current"]]))
   expect_true(file.exists(paths[["launchAgent"]]))
   expect_identical(result$restored, character())
   expect_length(result$failed, 3L)
   expect_match(result$failed, "launchctl unload", all = FALSE)
   expect_match(result$failed, "launchctl unsetenv", all = FALSE)
   expect_match(result$failed, paste("could not remove", paths[["R"]]), fixed = TRUE, all = FALSE)
   expect_true(.rs.rig.pathExists(paths[["R"]]))

   # one line per failure, after what did get done
   messages <- .rs.rig.restoreMessages(result)
   expect_length(messages, 4L)
   expect_match(messages[[1L]], "^Removed the default R setup")
   expect_match(messages[-1L], "^Could not undo a change rig made outside RStudio: ")

})

test_that("rig's default R setup is remembered before, and put back after, a user-mode install", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   dir.create(root)

   rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
   file <- file.path(home, "rig-install-snapshot.rds")
   launchd <- fakeLaunchd(whichR = "/opt/homebrew/bin/R")
   state <- .rs.rig.installState

   # the snapshot is taken (with rig's quick-link directory created first)
   # and kept on disk, for a session that does not outlive the install
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_identical(.rs.rig.userInstallBegin(rig, file, launchd$launchctl), character())
   })
   expect_true(dir.exists(bin))
   expect_true(file.exists(file))
   expect_identical(state$file, file)
   expect_identical(readRDS(file), state$snapshot)
   expect_identical(state$snapshot$pid, Sys.getpid())
   expect_false(any(state$snapshot$existed))
   if (.rs.platform.isMacos)
   {
      expect_identical(basename(state$snapshot$paths[["launchAgent"]]), "io.r-lib.rig.rstudio-which-r.plist")
      expect_true(startsWith(state$snapshot$paths[["launchAgent"]], home))
   }
   else
   {
      expect_false("launchAgent" %in% names(state$snapshot$paths))
   }

   # rig sets a default while installing
   paths <- state$snapshot$paths
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))
   expect_true(file.symlink(file.path(installed, "bin", "R"), paths[["R"]]))
   expect_true(file.symlink(file.path(installed, "bin", "Rscript"), paths[["Rscript"]]))

   # once rig runs, its process is recorded in the snapshot too
   expect_identical(.rs.rig.userInstallStarted(4242L), character())
   expect_identical(state$snapshot$rigPid, 4242L)
   expect_identical(readRDS(file)$rigPid, 4242L)

   # which the end of the install undoes, dropping the snapshot
   messages <- .rs.rig.userInstallEnd(launchd$launchctl)
   expect_length(messages, 1L)
   expect_match(messages, "^Removed the default R setup rig added outside RStudio: ")
   expect_false(any(.rs.rig.pathExists(paths)))
   expect_true(dir.exists(installed))
   expect_false(file.exists(file))
   expect_null(state$snapshot)
   expect_null(state$file)

   # with no install under way there is nothing to undo
   expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())

   # without a saved snapshot there is no undoing the install: it is refused
   unwritable <- file.path(home, "missing", "snapshot.rds")
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_error(.rs.rig.userInstallBegin(rig, unwritable, launchd$launchctl), "^Could not save rig's default R setup to ")
   })
   expect_null(state$snapshot)
   expect_null(state$file)
   expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())

   # when rig cannot say where its files are, nothing is remembered
   failing <- fakeRig(home, NULL)
   expect_error(.rs.rig.userInstallBegin(failing, file, launchd$launchctl), "rig system dirs --user failed")
   expect_null(state$snapshot)
   expect_false(file.exists(file))
   expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())

})

test_that("the snapshot before a user-mode install covers the confirmed destination", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   custom <- file.path(home, "custom R")
   dir.create(root)
   dir.create(custom)

   rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
   launchd <- fakeLaunchd()
   state <- .rs.rig.installState

   # rig's 'Current' link lands in the destination, so that is where the
   # snapshot looks for it, and the session's environment is left as it was
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_identical(.rs.rig.userInstallBegin(rig, NULL, launchd$launchctl, directory = custom), character())
      expect_identical(dirname(state$snapshot$paths[["current"]]), custom)
      expect_identical(Sys.getenv("RIG_R_INSTALL_DIR", unset = NA), NA_character_)
      expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())

      expect_identical(.rs.rig.userInstallBegin(rig, NULL, launchd$launchctl), character())
      expect_identical(dirname(state$snapshot$paths[["current"]]), root)
      expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())
   })

   # an override of the user's own is put back afterward
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = root), {
      expect_identical(.rs.rig.userInstallBegin(rig, NULL, launchd$launchctl, directory = custom), character())
      expect_identical(dirname(state$snapshot$paths[["current"]]), custom)
      expect_identical(Sys.getenv("RIG_R_INSTALL_DIR"), root)
      expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())
   })

})

test_that("the snapshot is kept, and installs refused, while something is left to undo", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")
   skip_if(identical(Sys.info()[["effective_user"]], "root"), "root can remove anything")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit({
      Sys.chmod(file.path(home, "R"), "0755")
      unlink(home, recursive = TRUE)
   }, add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   for (dir in c(root, bin))
      dir.create(dir, recursive = TRUE)

   rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
   file <- file.path(home, "rig-install-snapshot.rds")
   launchd <- fakeLaunchd()
   state <- .rs.rig.installState

   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_identical(.rs.rig.userInstallBegin(rig, file, launchd$launchctl), character())
   })
   paths <- state$snapshot$paths
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))

   # the link cannot be removed: the snapshot stays for a later try
   Sys.chmod(root, "0555")
   messages <- .rs.rig.userInstallEnd(launchd$launchctl)
   expect_match(messages, "^Could not undo a change rig made outside RStudio: could not remove ", all = FALSE)
   expect_true(file.exists(file))
   expect_null(state$snapshot)

   # until then, no further install (whose snapshot would take the leftover
   # for setup to keep, and forget it was ever absent)
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_error(.rs.rig.userInstallBegin(rig, file, launchd$launchctl), "not all undone yet")
      expect_error(.rs.rig.userInstallBegin(rig, file, launchd$launchctl), file, fixed = TRUE)
   })
   expect_true(file.exists(file))
   expect_identical(readRDS(file)$existed[["current"]], FALSE)

   Sys.chmod(root, "0755")
   messages <- .rs.rig.userInstallRecover(file, launchctl = launchd$launchctl)
   expect_match(messages, "^Removed the default R setup")
   expect_false(file.exists(file))
   expect_false(.rs.rig.pathExists(paths[["current"]]))

})

test_that("a new agent that would not unload keeps its file for the next try", {

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   paths <- .rs.rig.userDefaultPaths(list(r_root = root, binary_dir = bin), home = home, platform = "macos")
   agent <- paths[["launchAgent"]]
   launchd <- fakeLaunchd()
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)

   # rig adds and loads the agent, which then will not unload: unloading
   # needs the file, so it stays
   dir.create(dirname(agent), recursive = TRUE)
   writeBin(charToRaw("<plist/>\n"), agent)
   launchd$state$loaded <- TRUE
   launchd$state$whichR <- "/new/R"
   launchd$state$failing <- "unload"
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$removed, character())
   expect_match(result$failed, "launchctl unload")
   expect_true(file.exists(agent))
   expect_identical(launchd$verbs(), c("list", "unload", "getenv", "unsetenv"))

   # the next try unloads it and removes it
   launchd$state$failing <- character()
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$removed, unname(agent))
   expect_identical(result$failed, character())
   expect_false(file.exists(agent))
   expect_identical(launchd$verbs(), c("list", "unload", "getenv"))
   expect_false(launchd$state$loaded)

})

test_that("an agent that would not unload is left for the next try", {

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   paths <- .rs.rig.userDefaultPaths(list(r_root = root, binary_dir = bin), home = home, platform = "macos")
   agent <- paths[["launchAgent"]]
   dir.create(dirname(agent), recursive = TRUE)
   writeBin(charToRaw("<plist>old</plist>\n"), agent)
   launchd <- fakeLaunchd(loaded = TRUE, whichR = "/old/R")
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)

   # rig rewrites and reloads the agent, which then will not unload: its
   # file is left as rig wrote it
   writeBin(charToRaw("<plist>new</plist>\n"), agent)
   launchd$state$whichR <- "/new/R"
   launchd$state$failing <- "unload"
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$restored, character())
   expect_match(result$failed, "launchctl unload")
   expect_identical(.rs.rig.readBytes(agent), charToRaw("<plist>new</plist>\n"))
   expect_identical(launchd$verbs(), c("list", "unload", "getenv", "setenv"))

   # the next try starts over: unload, put back, load
   launchd$state$failing <- character()
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$restored, unname(agent))
   expect_identical(result$failed, character())
   expect_identical(.rs.rig.readBytes(agent), charToRaw("<plist>old</plist>\n"))
   expect_identical(launchd$verbs(), c("list", "unload", "load", "getenv"))
   expect_true(launchd$state$loaded)

})

test_that("an agent that failed to load again is loaded by the next try", {

   root <- tempfile("rig-r-")
   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(root, bin, home))
      dir.create(dir)
   on.exit(unlink(c(root, bin, home), recursive = TRUE), add = TRUE)

   paths <- .rs.rig.userDefaultPaths(list(r_root = root, binary_dir = bin), home = home, platform = "macos")
   dir.create(dirname(paths[["launchAgent"]]), recursive = TRUE)
   writeBin(charToRaw("<plist>old</plist>\n"), paths[["launchAgent"]])
   launchd <- fakeLaunchd(loaded = TRUE, whichR = "/old/R")
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)

   # rig rewrites the agent; putting it back works, loading it does not
   writeBin(charToRaw("<plist>new</plist>\n"), paths[["launchAgent"]])
   launchd$state$whichR <- "/new/R"
   launchd$state$failing <- "load"
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result$restored, unname(paths[["launchAgent"]]))
   expect_match(result$failed, "launchctl load")
   expect_identical(launchd$verbs(), c("list", "unload", "load", "getenv", "setenv"))
   expect_false(launchd$state$loaded)

   # the file is already as it was, so the next try only loads it
   launchd$state$failing <- character()
   launchd$state$calls <- list()
   result <- .rs.rig.userDefaultRestore(snapshot, launchd$launchctl)
   expect_identical(result, list(removed = character(), restored = character(), failed = character()))
   expect_identical(launchd$verbs(), c("list", "load", "getenv"))
   expect_true(launchd$state$loaded)

})

test_that("a user-mode install waits for, and undoes, one another session started", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   for (dir in c(root, bin))
      dir.create(dir, recursive = TRUE)

   rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
   file <- file.path(home, "rig-install-snapshot.rds")
   launchd <- fakeLaunchd()
   state <- .rs.rig.installState
   paths <- .rs.rig.userDefaultPaths(list(r_root = root, binary_dir = bin), home = home, platform = "linux")

   # another session took a snapshot and its rig has set the default
   theirs <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   theirs$pid <- 999998L
   theirs$rigPid <- 999999L
   saveRDS(theirs, file)
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))

   # while that session, or just its rig, runs, this one does not install
   alive <- function(pids) function(pid) pid %in% pids
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_error(.rs.rig.userInstallBegin(rig, file, launchd$launchctl, alive(999998L)), "another RStudio session")
      expect_error(.rs.rig.userInstallBegin(rig, file, launchd$launchctl, alive(999999L)), "another RStudio session")
   })
   expect_null(state$snapshot)
   expect_true(file.exists(file))
   expect_true(.rs.rig.pathExists(paths[["current"]]))

   # once both are gone, their default is undone before this install's
   # snapshot is taken, so it does not pass for setup to keep
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      messages <- .rs.rig.userInstallBegin(rig, file, launchd$launchctl, alive(integer()))
   })
   expect_match(messages, "^Removed the default R setup")
   expect_false(.rs.rig.pathExists(paths[["current"]]))
   expect_identical(readRDS(file)$pid, Sys.getpid())
   expect_false(any(state$snapshot$existed))
   expect_identical(.rs.rig.userInstallEnd(launchd$launchctl), character())
   expect_false(file.exists(file))

})

test_that("an install a previous session did not get to undo is undone at startup", {

   skip_if(.rs.platform.isWindows, "symlinks are not available")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   for (dir in c(root, bin))
      dir.create(dir, recursive = TRUE)

   dirs <- list(r_root = root, binary_dir = bin)
   paths <- .rs.rig.userDefaultPaths(dirs, home = home, platform = "macos")
   launchd <- fakeLaunchd()
   file <- file.path(home, "rig-install-snapshot.rds")

   # no snapshot: nothing to do
   expect_identical(.rs.rig.userInstallRecover(file, launchctl = launchd$launchctl), character())

   # the session that took the snapshot exited mid-install, after rig had
   # set the default
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl)
   snapshot$pid <- 999999L
   saveRDS(snapshot, file)
   installed <- file.path(root, "4.3.3")
   dir.create(installed)
   expect_true(file.symlink(installed, paths[["current"]]))
   expect_true(file.symlink(file.path(installed, "bin", "R"), paths[["R"]]))

   # while that session runs, its install may still be under way
   stillRunning <- function(pid) identical(pid, 999999L)
   expect_identical(.rs.rig.userInstallRecover(file, stillRunning, launchd$launchctl), character())
   expect_true(file.exists(file))
   expect_true(.rs.rig.pathExists(paths[["current"]]))

   # as it may while the rig it started runs on without it
   snapshot$rigPid <- 999997L
   saveRDS(snapshot, file)
   rigRunning <- function(pid) identical(pid, 999997L)
   expect_identical(.rs.rig.userInstallRecover(file, rigRunning, launchd$launchctl), character())
   expect_true(file.exists(file))

   # once it is gone, the default is undone and the snapshot dropped
   gone <- function(pid) FALSE
   messages <- .rs.rig.userInstallRecover(file, gone, launchd$launchctl)
   expect_match(messages, "^Removed the default R setup rig added outside RStudio: ")
   expect_false(any(.rs.rig.pathExists(paths)))
   expect_false(file.exists(file))

   # a snapshot that cannot be read is dropped, and said so
   writeLines("not an rds file", file)
   messages <- .rs.rig.userInstallRecover(file, gone, launchd$launchctl)
   expect_match(messages, "^Could not read rig's default R setup from ")
   expect_false(file.exists(file))

   # this session's own process counts as running, a finished one does not
   expect_true(.rs.isProcessRunning(Sys.getpid()))
   expect_false(.rs.isProcessRunning(999999L))

})

test_that("rig's quick-link directory is created before a user-mode install", {

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)

   # a fresh home has no ~/.local/bin yet (r-lib/rig#491)
   bin <- file.path(home, ".local", "bin")
   expect_false(dir.exists(bin))
   expect_true(.rs.rig.ensureBinaryDir(list(binary_dir = bin)))
   expect_true(dir.exists(bin))

   # an existing directory is left alone, contents included
   marker <- file.path(bin, "R-4.6.1")
   writeLines("#!/bin/sh", marker)
   expect_true(.rs.rig.ensureBinaryDir(list(binary_dir = bin)))
   expect_true(file.exists(marker))

   # nothing to create when rig did not report a directory
   expect_false(.rs.rig.ensureBinaryDir(list()))
   expect_false(.rs.rig.ensureBinaryDir(list(binary_dir = "")))

})

test_that("a Windows user-mode install leaves the registry default and user PATH as they were", {

   bin <- tempfile("rig-bin-")
   dir.create(bin)
   on.exit(unlink(bin, recursive = TRUE), add = TRUE)

   # an in-memory registry in place of the session's registry routines
   store <- new.env(parent = emptyenv())
   registry <- function() as.list(store)
   registryWrite <- function(ops)
   {
      for (op in ops)
      {
         id <- .rs.rig.registryId(op$key, op$name)
         if (identical(op$op, "remove"))
            rm(list = id, envir = store)
         else
            assign(id, list(type = op$type, data = op$data), envir = store)
      }
   }

   pathId  <- .rs.rig.registryId("HKCU\\Environment", "Path")
   rId     <- .rs.rig.registryId("HKCU\\Software\\R-core\\R", "Current Version")
   rPathId <- .rs.rig.registryId("HKCU\\Software\\R-core\\R", "InstallPath")
   r64Id   <- .rs.rig.registryId("HKCU\\Software\\R-core\\R64", "Current Version")
   assign(pathId, list(type = "ExpandString", data = "C:\\Windows;%USERPROFILE%\\bin"), envir = store)
   assign(rId, list(type = "String", data = "4.6.1"), envir = store)

   paths <- .rs.rig.userDefaultPaths(list(binary_dir = bin), platform = "windows")
   expect_identical(basename(unname(paths)), c("R.exe", "RS.exe", "Rscript.exe"))
   snapshot <- .rs.rig.userDefaultSnapshot(paths, registry = registry, binaryDir = bin)
   expect_identical(snapshot$registry, as.list(store))
   expect_identical(snapshot$binaryDir, bin)

   # nothing changed: nothing to revert
   nothing <- list(removed = character(), restored = character(), failed = character())
   expect_identical(
      .rs.rig.userDefaultRestore(snapshot, registry = registry, registryWrite = registryWrite),
      nothing
   )

   # rig sets its default: the shims, the registry default, and its PATH entry
   for (shim in paths)
      writeLines("", shim)
   assign(pathId, list(type = "ExpandString", data = paste0(bin, ";C:\\Windows;%USERPROFILE%\\bin")), envir = store)
   assign(rId, list(type = "String", data = "4.2.3"), envir = store)
   assign(rPathId, list(type = "String", data = "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\R-4.2.3"), envir = store)
   assign(r64Id, list(type = "String", data = "4.2.3"), envir = store)

   result <- .rs.rig.userDefaultRestore(snapshot, registry = registry, registryWrite = registryWrite)
   expect_false(any(file.exists(paths)))
   expect_setequal(result$removed, c(unname(paths), rPathId, r64Id))
   expect_setequal(result$restored, c(rId, sprintf("user PATH entry %s", bin)))
   expect_identical(result$failed, character())
   expect_identical(store[[pathId]], list(type = "ExpandString", data = "C:\\Windows;%USERPROFILE%\\bin"))
   expect_identical(store[[rId]], list(type = "String", data = "4.6.1"))
   expect_false(exists(rPathId, envir = store, inherits = FALSE))
   expect_false(exists(r64Id, envir = store, inherits = FALSE))

   messages <- .rs.rig.restoreMessages(result)
   expect_length(messages, 2L)
   expect_match(messages[[2L]], "^Put back the default R setup rig changed outside RStudio: ")

   # a registry that cannot be written is reported, for the next try
   assign(rId, list(type = "String", data = "4.2.3"), envir = store)
   failing <- function(ops) stop("no powershell")
   result <- .rs.rig.userDefaultRestore(snapshot, registry = registry, registryWrite = failing)
   expect_identical(result$restored, character())
   expect_match(result$failed, "could not restore the registry values .*: no powershell")
   expect_identical(store[[rId]], list(type = "String", data = "4.2.3"))

   # a registry that cannot be read is left out of the snapshot, with the reason
   broken <- function() stop("no powershell")
   snapshot <- .rs.rig.userDefaultSnapshot(paths, registry = broken, binaryDir = bin)
   expect_null(snapshot$registry)
   expect_identical(snapshot$registryError, "no powershell")
   expect_identical(.rs.rig.userDefaultRestore(snapshot, registry = broken, registryWrite = registryWrite), nothing)

})

test_that("rig's PATH entry is taken out without disturbing other changes", {

   bin <- "C:\\Users\\me\\.local\\bin"
   pathId <- .rs.rig.registryId("HKCU\\Environment", "Path")

   # no user PATH before, only rig's entry after: the value goes away
   ops <- .rs.rig.registryRestoreOps(list(), setNames(list(list(type = "ExpandString", data = bin)), pathId), bin)
   expect_length(ops, 1L)
   expect_identical(ops[[1L]]$op, "remove")

   # rig's entry (in another case) plus one added by something else: only rig's goes
   before <- setNames(list(list(type = "String", data = "C:\\Windows")), pathId)
   after <- setNames(list(list(type = "String", data = paste0(toupper(bin), ";C:\\Windows;D:\\tools"))), pathId)
   ops <- .rs.rig.registryRestoreOps(before, after, bin)
   expect_length(ops, 1L)
   expect_identical(ops[[1L]]$op, "set")
   expect_identical(ops[[1L]]$type, "String")
   expect_identical(ops[[1L]]$data, "C:\\Windows;D:\\tools")

   # already on the PATH beforehand: left alone, as is a value that disappeared
   expect_length(.rs.rig.registryRestoreOps(after, after, bin), 0L)
   expect_length(.rs.rig.registryRestoreOps(before, list(), bin), 0L)

})

# A rig quick link on Windows: a stand-in for rig-shim.exe, then the footer
# rig appends ("RIGSHIM2" when an environment block is given, as raw bytes)
writeShim <- function(path, target, marker = "", env = NULL)
{
   u32 <- function(n) writeBin(as.integer(n), raw(), size = 4L, endian = "little")
   if (is.character(target))
      target <- charToRaw(enc2utf8(target))
   marker <- charToRaw(marker)

   footer <- if (is.null(env))
      c(u32(length(target)), u32(length(marker)), charToRaw("RIGSHIM1"))
   else
      c(env, u32(length(target)), u32(length(marker)), u32(length(env)), charToRaw("RIGSHIM2"))

   writeBin(c(charToRaw("MZ rig-shim"), target, marker, footer), path)
}

test_that("the R a rig quick link runs is read from its footer", {

   root <- tempfile("rig-shims-")
   dir.create(root)
   on.exit(unlink(root, recursive = TRUE), add = TRUE)
   shim <- function(name) file.path(root, name)

   writeShim(shim("v1.exe"), "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\4.6.1\\bin\\R.exe")
   expect_identical(.rs.rig.shimTarget(shim("v1.exe")), "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\4.6.1\\bin\\R.exe")

   # the default-R links carry a marker after the target
   writeShim(shim("marker.exe"), "D:\\R\\4.5.3\\bin\\R.exe", marker = "4.5.3")
   expect_identical(.rs.rig.shimTarget(shim("marker.exe")), "D:\\R\\4.5.3\\bin\\R.exe")

   # an environment block (key and value lengths as 16-bit numbers)
   u16 <- function(n) writeBin(as.integer(n), raw(), size = 2L, endian = "little")
   env <- c(u16(5L), charToRaw("RVENV"), u16(1L), charToRaw("1"))
   writeShim(shim("v2.exe"), "D:\\R\\4.4.3\\bin\\R.exe", marker = "x", env = env)
   expect_identical(.rs.rig.shimTarget(shim("v2.exe")), "D:\\R\\4.4.3\\bin\\R.exe")

   # a target that isn't ASCII
   writeShim(shim("utf8.exe"), "C:\\Users\\Zo\u00eb\\R\\4.6.1\\bin\\R.exe")
   expect_identical(.rs.rig.shimTarget(shim("utf8.exe")), "C:\\Users\\Zo\u00eb\\R\\4.6.1\\bin\\R.exe")

   # what rig can't read either: not UTF-8, no footer, lengths past the
   # start of the file, too short, missing
   writeShim(shim("latin1.exe"), as.raw(c(0x43, 0x3a, 0x5c, 0xeb)))
   expect_identical(.rs.rig.shimTarget(shim("latin1.exe")), NA_character_)
   writeBin(charToRaw("MZ an ordinary program"), shim("plain.exe"))
   expect_identical(.rs.rig.shimTarget(shim("plain.exe")), NA_character_)
   writeBin(c(charToRaw("MZ"), writeBin(c(1000L, 0L), raw(), size = 4L, endian = "little"), charToRaw("RIGSHIM1")), shim("cut.exe"))
   expect_identical(.rs.rig.shimTarget(shim("cut.exe")), NA_character_)
   # damaged lengths: one past R's integers (0x80000000), and two whose sum
   # overflows them (0x7FFFFFF0 each)
   writeBin(c(charToRaw("MZ"), as.raw(c(0x00, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00)), charToRaw("RIGSHIM1")), shim("na.exe"))
   expect_identical(.rs.rig.shimTarget(shim("na.exe")), NA_character_)
   writeBin(c(charToRaw("MZ"), writeBin(c(2147483632L, 2147483632L), raw(), size = 4L, endian = "little"), charToRaw("RIGSHIM1")), shim("overflow.exe"))
   expect_identical(.rs.rig.shimTarget(shim("overflow.exe")), NA_character_)
   writeBin(charToRaw("SHIM1"), shim("short.exe"))
   expect_identical(.rs.rig.shimTarget(shim("short.exe")), NA_character_)
   expect_identical(.rs.rig.shimTarget(shim("missing.exe")), NA_character_)

})

test_that("rig's links to R in other folders are moved aside, and put back", {

   bin <- tempfile("rig-bin-")
   dir.create(bin)
   on.exit(unlink(bin, recursive = TRUE), add = TRUE)
   link <- function(name) file.path(bin, name)
   root <- "D:\\R versions"

   # rig 0.11 stops at a link by name whose R isn't in the folder it installs
   # into (compared ignoring case), or that it can't read (#19468)
   writeShim(link("R-release.exe"), "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\4.6.1\\bin\\R.exe")
   writeShim(link("R-oldrel-x86_64.exe"), "d:\\r VERSIONS\\4.5.3-x86_64\\bin\\R.exe")
   writeShim(link("R-next.exe"), "D:\\R versions-old\\4.7.0\\bin\\R.exe")
   writeShim(link("R-oldrel.exe"), "D:\\R versions\\R.exe")
   writeBin(charToRaw("MZ"), link("R-release-x86_64.exe"))

   # other links, and names rig doesn't take for aliases, stay
   writeShim(link("R-4.6.1.exe"), "C:\\elsewhere\\4.6.1\\bin\\R.exe")
   writeShim(link("R.exe"), "C:\\elsewhere\\4.6.1\\bin\\R.exe", marker = "4.6.1")
   writeShim(link("R-devel.exe"), "C:\\elsewhere\\devel\\bin\\R.exe")
   writeShim(link("R-release.exe.bak"), "C:\\elsewhere\\4.6.1\\bin\\R.exe")

   moving <- .rs.rig.linksToMoveAside(bin, root)
   expected <- link(c("R-next.exe", "R-oldrel.exe", "R-release-x86_64.exe", "R-release.exe"))
   expect_setequal(names(moving), expected)
   expect_identical(unname(moving[expected]), paste0(expected, ".rstudio-moved"))
   expect_false(link("R-next.exe") %in% names(.rs.rig.linksToMoveAside(bin, "D:\\R versions-old")))
   expect_identical(.rs.rig.linksToMoveAside(NULL, root), character())
   expect_length(.rs.rig.linksToMoveAside(file.path(bin, "missing"), root), 0L)

   messages <- .rs.rig.moveLinksAside(moving)
   expect_length(messages, 1L)
   expect_match(messages, "^Moved aside until R is installed, as they run R in another folder: ")
   expect_false(any(file.exists(names(moving))))
   expect_true(all(file.exists(moving)))
   expect_true(file.exists(link("R-oldrel-x86_64.exe")))
   expect_length(.rs.rig.linksToMoveAside(bin, root), 0L)

   # a name already taken by a link moved aside earlier is not taken over
   writeShim(link("R-release.exe"), "C:\\elsewhere\\4.6.2\\bin\\R.exe")
   expect_length(.rs.rig.linksToMoveAside(bin, root), 0L)
   unlink(link("R-release.exe"))

   back <- .rs.rig.moveLinksBack(moving)
   expect_false(back$retry)
   expect_length(back$messages, 1L)
   expect_match(back$messages, "^Put back the links to R in another folder: ")
   expect_true(all(file.exists(names(moving))))
   expect_false(any(file.exists(moving)))
   expect_identical(.rs.rig.shimTarget(link("R-release.exe")), "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\4.6.1\\bin\\R.exe")

   # nothing is left to put back the second time
   expect_identical(.rs.rig.moveLinksBack(moving), list(messages = character(), retry = FALSE))
   expect_identical(.rs.rig.moveLinksBack(NULL), list(messages = character(), retry = FALSE))
   expect_identical(.rs.rig.moveLinksAside(character()), character())

   # a link whose name was taken in the meantime stays aside, untouched, and
   # that is not a failure to retry
   .rs.rig.moveLinksAside(moving[link("R-release.exe")])
   writeShim(link("R-release.exe"), "D:\\R versions\\4.6.2\\bin\\R.exe")
   back <- .rs.rig.moveLinksBack(moving)
   expect_false(back$retry)
   expect_match(back$messages, "^Left a link to R in another folder moved aside: ")
   expect_identical(.rs.rig.shimTarget(link("R-release.exe")), "D:\\R versions\\4.6.2\\bin\\R.exe")
   expect_identical(.rs.rig.shimTarget(moving[[link("R-release.exe")]]), "C:\\Users\\me\\AppData\\Roaming\\rig\\data\\r\\4.6.1\\bin\\R.exe")

})

test_that("links moved aside for an install are put back after it, or by the next session", {

   bin <- tempfile("rig-bin-")
   home <- tempfile("rig-home-")
   for (dir in c(bin, home))
      dir.create(dir)
   on.exit(unlink(c(bin, home), recursive = TRUE), add = TRUE)

   release <- file.path(bin, "R-release.exe")
   writeShim(release, "C:\\elsewhere\\4.6.1\\bin\\R.exe")
   file <- file.path(home, "rig-install-snapshot.rds")
   launchd <- fakeLaunchd()

   # the session that moved the link aside exited mid-install
   paths <- .rs.rig.userDefaultPaths(list(binary_dir = bin), platform = "windows")
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchd$launchctl, registry = NULL, binaryDir = bin)
   snapshot$pid <- 999999L
   snapshot$movedLinks <- .rs.rig.linksToMoveAside(bin, "D:\\R")
   saveRDS(snapshot, file)
   .rs.rig.moveLinksAside(snapshot$movedLinks)
   expect_false(file.exists(release))

   messages <- .rs.rig.userInstallRecover(file, function(pid) FALSE, launchd$launchctl)
   expect_match(messages, "^Put back the links to R in another folder: ")
   expect_true(file.exists(release))
   expect_false(file.exists(file))

})

test_that("a user-mode install on Windows moves rig's links to R elsewhere aside while it runs", {

   skip_if(.rs.platform.isWindows, "the stand-in rig is a shell script")

   home <- tempfile("rig-home-")
   dir.create(home)
   on.exit(unlink(home, recursive = TRUE), add = TRUE)
   root <- file.path(home, "R")
   bin <- file.path(home, ".local", "bin")
   custom <- "D:\\R versions"
   for (dir in c(root, bin))
      dir.create(dir, recursive = TRUE)

   release <- file.path(bin, "R-release.exe")
   oldrel <- file.path(bin, "R-oldrel.exe")
   writeShim(release, "C:\\elsewhere\\4.6.1\\bin\\R.exe")
   writeShim(oldrel, paste0(custom, "\\4.5.3\\bin\\R.exe"))

   rig <- fakeRig(home, list(r_root = root, binary_dir = bin))
   file <- file.path(home, "rig-install-snapshot.rds")
   launchd <- fakeLaunchd()
   state <- .rs.rig.installState

   # only the link to R outside the destination moves, after the snapshot
   # recording it is saved
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      messages <- .rs.rig.userInstallBegin(rig, file, launchd$launchctl, directory = custom, windows = TRUE)
   })
   expect_match(messages, "^Moved aside until R is installed")
   expect_false(file.exists(release))
   expect_true(file.exists(oldrel))
   expect_identical(names(readRDS(file)$movedLinks), release)
   expect_identical(state$snapshot$movedLinks, readRDS(file)$movedLinks)

   # the end of the install puts it back and drops the snapshot
   messages <- .rs.rig.userInstallEnd(launchd$launchctl)
   expect_match(messages, "^Put back the links to R in another folder: ", all = FALSE)
   expect_true(file.exists(release))
   expect_false(file.exists(file))

   # without a destination, rig's own root is the one compared with
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      .rs.rig.userInstallBegin(rig, file, launchd$launchctl, windows = TRUE)
   })
   expect_setequal(names(state$snapshot$movedLinks), c(release, oldrel))
   .rs.rig.userInstallEnd(launchd$launchctl)
   expect_true(all(file.exists(c(release, oldrel))))

   # elsewhere nothing is moved
   withr::with_envvar(c(HOME = home, RIG_R_INSTALL_DIR = NA), {
      expect_identical(.rs.rig.userInstallBegin(rig, file, launchd$launchctl, directory = custom, windows = FALSE), character())
   })
   expect_null(state$snapshot$movedLinks)
   expect_true(file.exists(release))
   .rs.rig.userInstallEnd(launchd$launchctl)

})

test_that("a running process is told from one that is gone, without being signalled", {

   expect_true(.rs.isProcessRunning(Sys.getpid()))
   expect_false(.rs.isProcessRunning(2147483000L))

})

# a minimal PE image: a DOS header pointing at the PE signature, then the machine
writePe <- function(path, machine)
{
   dir.create(dirname(path), recursive = TRUE, showWarnings = FALSE)
   dos <- c(charToRaw("MZ"), rep(as.raw(0x00), 58L), as.raw(c(0x40, 0x00, 0x00, 0x00)))
   pe <- c(as.raw(c(0x50, 0x45, 0x00, 0x00)), machine)
   writeBin(c(dos, pe), path)
}

test_that("the architecture of a Windows program is read from its PE header", {

   root <- tempfile("pe-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # 0xAA64 is ARM64, 0x8664 x64, 0x014C 32-bit, 0xA641 ARM64EC
   writePe(file.path(root, "arm64.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "x64.dll"), as.raw(c(0x64, 0x86)))
   writePe(file.path(root, "i386.dll"), as.raw(c(0x4c, 0x01)))
   writePe(file.path(root, "arm64ec.dll"), as.raw(c(0x41, 0xa6)))
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "arm64.dll")), "arm64")
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "x64.dll")), "x86_64")
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "i386.dll")), "i386")
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "arm64ec.dll")), "")

   # not a PE image, cut short, or missing
   writeLines("not a program", file.path(root, "text.dll"))
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "text.dll")), "")
   writeBin(charToRaw("MZ"), file.path(root, "short.dll"))
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "short.dll")), "")
   expect_identical(.rs.rInstallations.peMachine(file.path(root, "missing.dll")), "")

})

test_that("the architectures of a Windows R build are read from R.dll", withWindows({

   root <- tempfile("r-builds-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # an ARM64 R keeps R.dll in bin; an x64 R in bin\x64; an older R also in bin\i386
   writePe(file.path(root, "arm64", "bin", "R.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "x86_64", "bin", "x64", "R.dll"), as.raw(c(0x64, 0x86)))
   writePe(file.path(root, "multiarch", "bin", "x64", "R.dll"), as.raw(c(0x64, 0x86)))
   writePe(file.path(root, "multiarch", "bin", "i386", "R.dll"), as.raw(c(0x4c, 0x01)))
   expect_identical(.rs.rInstallations.architectures(file.path(root, "arm64")), "arm64")
   expect_identical(.rs.rInstallations.architectures(file.path(root, "x86_64")), "x86_64")
   expect_identical(.rs.rInstallations.architectures(file.path(root, "multiarch")), c("x86_64", "i386"))
   expect_identical(.rs.rInstallations.architectures(file.path(root, "missing")), character())

   # the R running these tests, on Windows (one built for both x64 and 32-bit,
   # R 4.1 or older, reports both)
   if (identical(.Platform$OS.type, "windows"))
   {
      expected <- c(aarch64 = "arm64", x86_64 = "x86_64")[[R.version$arch]]
      expect_true(expected %in% .rs.rInstallations.architectures(R.home()))
   }

   # the ARM64 build wins over an x64 build of the same version, whichever is listed first
   installed <- data.frame(
      version = c("4.6.1", "4.6.1"),
      path    = file.path(root, c("x86_64", "arm64")),
      binary  = file.path(root, c("x86_64", "arm64"), "bin", "R.exe"),
      home    = file.path(root, c("x86_64", "arm64")),
      stringsAsFactors = FALSE
   )
   match <- .rs.findInstalledRVersion("4.6.1", installed, architecture = "arm64")
   expect_equal(match$home, .rs.scalar(file.path(root, "arm64")))
   match <- .rs.findInstalledRVersion("4.6.1", installed[2:1, ], architecture = "arm64")
   expect_equal(match$home, .rs.scalar(file.path(root, "arm64")))

   # an x64 build is still used when it is the only one
   match <- .rs.findInstalledRVersion("4.6.1", installed[1L, ], architecture = "arm64")
   expect_equal(match$home, .rs.scalar(file.path(root, "x86_64")))

   # the x64 build is found when it was the one asked for (installing R)
   match <- .rs.findInstalledRVersion("4.6.1", installed[2:1, ], architecture = "x86_64")
   expect_equal(match$home, .rs.scalar(file.path(root, "x86_64")))

   # the chooser marks the x64 build "runs emulated", and not the ARM64 one
   emulatedHomes <- function(architecture) {
      offered <- .rs.rInstallations.forChooser("3.6.0", installed, current = file.path(root, "arm64"),
                                               architecture = architecture, arch = "")
      homes <- vapply(offered, function(entry) as.character(entry$home), character(1))
      homes[vapply(offered, function(entry) isTRUE(entry$emulated), logical(1))]
   }
   expect_identical(emulatedHomes("arm64"), file.path(root, "x86_64"))

   # with no build preferred (an x64 machine, or no ARM64 rsession), none is marked
   expect_identical(emulatedHomes(NULL), character())

}))

test_that("the build of R that was installed is the one found after installing", withWindows({

   root <- tempfile("r-installs-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # rig installs each build of a version in a folder of its own
   for (build in c("4.5.2-arm64", "4.5.2"))
   {
      home <- file.path(root, build)
      dir.create(file.path(home, "library", "base"), recursive = TRUE)
      dir.create(file.path(home, "include"))
      writeLines(c('#define R_MAJOR "4"', '#define R_MINOR "5.2"'), file.path(home, "include", "Rversion.h"))
      dir.create(file.path(home, "bin"))
      file.create(file.path(home, "bin", "R.exe"))
   }
   writePe(file.path(root, "4.5.2-arm64", "bin", "R.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "4.5.2", "bin", "x64", "R.dll"), as.raw(c(0x64, 0x86)))

   found <- function(architecture) basename(.rs.rig.installedRVersion("4.5.2", root, architecture)$path)
   expect_identical(found("x86_64"), "4.5.2")
   expect_identical(found("arm64"), "4.5.2-arm64")

}))

test_that("installing R offers a choice of build only where both builds run", {

   if (.rs.platform.isMacos || .rs.platform.isWindows)
      expect_identical(.rs.rig.installArchitectures("arm64", arm64Session = TRUE), c("arm64", "x86_64"))
   else
      expect_identical(.rs.rig.installArchitectures("arm64", arm64Session = TRUE), character())

   # an RStudio without an ARM64 rsession installs only the x64 build on ARM64
   # Windows (rig would otherwise pick ARM64); macOS is unaffected
   if (.rs.platform.isWindows)
      expect_identical(.rs.rig.installArchitectures("arm64", arm64Session = FALSE), "x86_64")
   else if (.rs.platform.isMacos)
      expect_identical(.rs.rig.installArchitectures("arm64", arm64Session = FALSE), c("arm64", "x86_64"))
   else
      expect_identical(.rs.rig.installArchitectures("arm64", arm64Session = FALSE), character())

   expect_identical(.rs.rig.installArchitectures("x86-64", arm64Session = TRUE), character())
   expect_identical(.rs.rig.installArchitectures("x86_64", arm64Session = FALSE), character())

})

test_that("rig's answer on whether it has an installer for an R version is read", {

   # what 'rig resolve --json' prints (stdout and stderr together), as seen
   # from rig 0.11.0
   found <- c(
      "[INFO] RIG START [pid:1] rig resolve 4.4.3 --json --arch aarch64",
      "[",
      "  {",
      "    \"version\": \"4.4.3\",",
      "    \"url\": \"https://github.com/r-hub/R/releases/download/v4.4.3/R-4.4.3-aarch64.exe\",",
      "    \"arch\": \"aarch64\"",
      "  }",
      "]"
   )
   noInstaller <- c("[", "  {", "    \"version\": \"4.4.3\",", "    \"url\": null", "  }", "]")
   notFound <- structure(
      "Error: Failed to resolve R version: Cannot download JSON: HTTP status client error (404 Not Found) for url (https://api.r-hub.io/rversions/resolve/4.3.3/windows/aarch64)",
      status = 1L
   )
   offline <- structure(
      "Error: Failed to resolve R version: Cannot download JSON: error sending request for url (https://api.r-hub.io/rversions/resolve/4.4.3/windows/x86_64)",
      status = 1L
   )
   timedOut <- structure(character(), status = 124L)

   answering <- function(output)
   {
      force(output)
      function(rig, args) output
   }

   expect_identical(.rs.rig.resolve("4.4.3", "aarch64", "rig", answering(found)), "available")
   expect_identical(.rs.rig.resolve("4.4.3", "aarch64", "rig", answering(noInstaller)), "unavailable")
   expect_identical(.rs.rig.resolve("4.3.3", "aarch64", "rig", answering(notFound)), "unavailable")

   # rig couldn't be asked, so it's not known whether the installer exists
   expect_identical(.rs.rig.resolve("4.4.3", "x86_64", "rig", answering(offline)), "unknown")
   expect_identical(.rs.rig.resolve("4.4.3", "x86_64", "rig", answering(timedOut)), "unknown")
   failing <- function(rig, args) stop("rig could not be started")
   expect_identical(.rs.rig.resolve("4.4.3", "x86_64", "rig", failing), "unknown")
   unasked <- function(rig, args) stop("rig was asked")
   expect_identical(.rs.rig.resolve("4.4.3", "x86_64", "", unasked), "unknown")

})

test_that("rig is asked about the requested version and build", {

   calls <- list()
   recording <- function(rig, args)
   {
      calls[[length(calls) + 1L]] <<- list(rig = rig, args = args)
      "[]"
   }

   .rs.rig.resolve("4.3.3", "x86_64", "path/to/rig", recording)
   .rs.rig.resolve("4.3", "", "path/to/rig", recording)

   expect_identical(calls[[1L]]$rig, "path/to/rig")
   expect_identical(calls[[1L]]$args, c("resolve", "4.3.3", "--json", "--arch", "x86_64"))

   # no build named where there's no choice: rig uses the machine's own
   expect_identical(calls[[2L]]$args, c("resolve", "4.3", "--json"))

})

test_that("each build of R this machine runs is checked, native first", {

   resolve <- function(version, architecture, rig)
   {
      expect_identical(version, "4.3.3")
      expect_identical(rig, "path/to/rig")
      if (identical(architecture, "x86_64")) "available" else "unavailable"
   }

   expect_identical(
      .rs.rig.checkRVersion("4.3.3", c("arm64", "x86_64"), "path/to/rig", resolve),
      list(
         list(architecture = .rs.scalar("arm64"), status = .rs.scalar("unavailable")),
         list(architecture = .rs.scalar("x86_64"), status = .rs.scalar("available"))
      )
   )

   # where there's no choice of build, rig's default build is checked
   expect_identical(
      .rs.rig.checkRVersion("4.3.3", character(), "path/to/rig", resolve),
      list(list(architecture = .rs.scalar(""), status = .rs.scalar("unavailable")))
   )

})

test_that("on ARM64 Windows, R older than each build's minimum isn't offered", {

   expect_identical(.rs.rig.minimumRVersion("arm64", windows = TRUE), "4.4.0")
   expect_identical(.rs.rig.minimumRVersion("x86_64", windows = TRUE), "4.2.0")
   expect_null(.rs.rig.minimumRVersion("", windows = TRUE))
   expect_null(.rs.rig.minimumRVersion("arm64", windows = FALSE))
   expect_null(.rs.rig.minimumRVersion("x86_64", windows = FALSE))

   expect_true(.rs.rig.olderThan("4.1.3", "4.2.0"))
   expect_true(.rs.rig.olderThan("4.1", "4.2.0"))
   expect_true(.rs.rig.olderThan("3.6.3", "4.2.0"))
   expect_false(.rs.rig.olderThan("4.2", "4.2.0"))
   expect_false(.rs.rig.olderThan("4.2.0", "4.2.0"))
   expect_false(.rs.rig.olderThan("5.0.1", "4.2.0"))
   expect_false(.rs.rig.olderThan("release", "4.2.0"))
   expect_false(.rs.rig.olderThan("4.1.3", NULL))

   # below a build's minimum, rig isn't asked; at or above it, it still is
   asked <- character()
   resolve <- function(version, architecture, rig)
   {
      asked <<- c(asked, architecture)
      "available"
   }
   windows <- function(architecture) .rs.rig.minimumRVersion(architecture, windows = TRUE)

   expect_identical(
      .rs.rig.checkRVersion("4.3.3", c("arm64", "x86_64"), "path/to/rig", resolve, windows),
      list(
         list(architecture = .rs.scalar("arm64"), status = .rs.scalar("unavailable")),
         list(architecture = .rs.scalar("x86_64"), status = .rs.scalar("available"))
      )
   )
   expect_identical(asked, "x86_64")

   asked <- character()
   expect_identical(
      .rs.rig.checkRVersion("4.1.3", c("arm64", "x86_64"), "path/to/rig", resolve, windows),
      list(
         list(architecture = .rs.scalar("arm64"), status = .rs.scalar("unavailable")),
         list(architecture = .rs.scalar("x86_64"), status = .rs.scalar("unavailable"))
      )
   )
   expect_identical(asked, character())

})

test_that("an R built only for ARM64 is left out on Windows when there's no ARM64 rsession", {

   root <- tempfile("r-builds-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   # an ARM64 R, an x64 R, and an R with both builds
   writePe(file.path(root, "arm64", "bin", "R.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "x86_64", "bin", "x64", "R.dll"), as.raw(c(0x64, 0x86)))
   writePe(file.path(root, "both", "bin", "R.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "both", "bin", "x64", "R.dll"), as.raw(c(0x64, 0x86)))
   homes <- file.path(root, c("arm64", "x86_64", "both"))
   installed <- data.frame(
      version = "4.6.1",
      path    = homes,
      binary  = file.path(homes, "bin", "R.exe"),
      home    = homes,
      stringsAsFactors = FALSE
   )

   # without an ARM64 rsession, only the R built for ARM64 alone goes
   usable <- .rs.rInstallations.usable(installed, windows = TRUE, arm64Session = FALSE)
   expect_identical(usable$home, file.path(root, c("x86_64", "both")))

   # with one, or off Windows, all stay
   expect_identical(.rs.rInstallations.usable(installed, windows = TRUE, arm64Session = TRUE), installed)
   expect_identical(.rs.rInstallations.usable(installed, windows = FALSE, arm64Session = FALSE), installed)
   expect_identical(.rs.rInstallations.usable(installed[0L, ], windows = TRUE, arm64Session = FALSE), installed[0L, ])

   # a session under ARM64 R is an ARM64 rsession; otherwise the desktop says
   expect_true(.rs.rInstallations.arm64SessionAvailable("aarch64", ""))
   expect_true(.rs.rInstallations.arm64SessionAvailable("x86_64", "1"))
   expect_false(.rs.rInstallations.arm64SessionAvailable("x86_64", ""))
   expect_false(.rs.rInstallations.arm64SessionAvailable("x86_64", "0"))

})

test_that("an ARM64 Windows machine is recognized even from an emulated R", withWindows({

   root <- tempfile("kernel32-")
   on.exit(unlink(root, recursive = TRUE), add = TRUE)

   writePe(file.path(root, "arm64", "kernel32.dll"), as.raw(c(0x64, 0xaa)))
   writePe(file.path(root, "x64", "kernel32.dll"), as.raw(c(0x64, 0x86)))

   # an x64 R on an ARM64 machine reports x86-64; the system DLL tells the truth
   expect_identical(.rs.rig.machine("x86-64", file.path(root, "arm64", "kernel32.dll")), "arm64")
   expect_identical(.rs.rig.machine("aarch64", file.path(root, "arm64", "kernel32.dll")), "arm64")
   expect_identical(.rs.rig.machine("x86-64", file.path(root, "x64", "kernel32.dll")), "x86-64")
   expect_identical(.rs.rig.machine("x86-64", file.path(root, "missing.dll")), "x86-64")

   # an ARM64 R reports "aarch64", which counts as ARM64 even when kernel32 can't be read
   expect_identical(.rs.rig.machine("aarch64", file.path(root, "missing.dll")), "arm64")

   # only an ARM64 machine prefers a build, and only when this RStudio has an
   # ARM64 rsession to run it with
   expect_identical(.rs.rInstallations.preferredArchitecture("arm64", arm64Session = TRUE), "arm64")
   expect_null(.rs.rInstallations.preferredArchitecture("arm64", arm64Session = FALSE))
   expect_null(.rs.rInstallations.preferredArchitecture("x86-64", arm64Session = TRUE))

}))
