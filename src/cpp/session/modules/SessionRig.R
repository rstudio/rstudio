#
# SessionRig.R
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

# Support for rig (https://github.com/r-lib/rig), the R installation manager
# RStudio uses to discover and install versions of R, and for finding the
# versions of R installed on this machine.

# The rig release RStudio bundles. Keep dependencies/common/rig.cmake in sync.
.rs.setVar("rig.pinnedVersion", "0.11.1")

.rs.addFunction("rig.exeName", function()
{
   if (.rs.platform.isWindows) "rig.exe" else "rig"
})

#' The initial destination shown before installing R: rig's effective
#' user-mode root, including its configuration overrides. The confirmed path
#' is always passed to rig. rig is bundled with the desktop, so it is only
#' missing when the installation is damaged, and nothing can be installed
#' then anyway.
.rs.addFunction("rig.defaultInstallDir", function(rig = .rs.rig.find())
{
   if (!nzchar(rig))
      stop("rig was not found")

   dirs <- .rs.rig.userDirs(rig)
   root <- dirs$r_root
   if (!is.character(root) || length(root) != 1L || !nzchar(root))
      stop("Unable to determine the R installation directory")

   root
})

#' Check the selected root before starting a job or downloading anything.
#' Missing directories are allowed when their nearest ancestor is writable.
.rs.addFunction("rig.validateInstallDir", function(directory)
{
   if (!is.character(directory) || length(directory) != 1L || is.na(directory) ||
       !nzchar(trimws(directory)) || grepl("[\r\n]", directory))
      stop("Choose an R installation directory")

   directory <- path.expand(directory)
   if (.rs.platform.isWindows)
      directory <- gsub("\\", "/", directory, fixed = TRUE)
   absolute <- if (.rs.platform.isWindows)
      grepl("^([A-Za-z]:/|//)", directory)
   else
      startsWith(directory, "/")
   if (!absolute)
      stop("Choose an absolute path for the R installation directory")

   parent <- directory
   while (!file.exists(parent) && dirname(parent) != parent)
      parent <- dirname(parent)
   if (!dir.exists(parent))
      stop("The installation path must be a directory")
   if (file.access(parent, 2L) != 0L)
      stop("The installation directory is not writable. Choose a location in your user account.")

   normalizePath(directory, winslash = "/", mustWork = FALSE)
})

#' Keep custom roots discoverable after a restart, without changing rig's
#' configuration or hiding R versions in its other installation roots.
.rs.addFunction("rig.installDirsFile", function()
{
   file.path(.Call("rs_userDataDir", PACKAGE = "(embedding)"), "r-install-dirs")
})

.rs.addFunction("rig.installDirs", function(file = .rs.rig.installDirsFile())
{
   if (file.exists(file)) unique(readLines(file, warn = FALSE, encoding = "UTF-8")) else character()
})

#' Appends rather than rewriting the file, so that sessions remembering
#' directories at the same time keep each other's.
.rs.addFunction("rig.rememberInstallDir", function(directory, file = .rs.rig.installDirsFile())
{
   if (directory %in% .rs.rig.installDirs(file))
      return(invisible(NULL))

   dir.create(dirname(file), recursive = TRUE, showWarnings = FALSE)
   con <- file(file, open = "ab")
   on.exit(close(con), add = TRUE)
   writeLines(enc2utf8(directory), con, useBytes = TRUE)
})

#' Find R in the confirmed destination, rather than switching to a nearby
#' version from some other installation root when the job finishes. The build
#' that was installed ('architecture', when one was chosen) is preferred.
.rs.addFunction("rig.installedRVersion", function(version, directory, architecture = "")
{
   installed <- .rs.rInstallations.scanRoots(directory)
   if (length(strsplit(version, ".", fixed = TRUE)[[1L]]) == 3L)
      installed <- installed[installed$version == version, , drop = FALSE]

   if (nzchar(architecture))
      .rs.findInstalledRVersion(version, installed = installed, architecture = architecture)
   else
      .rs.findInstalledRVersion(version, installed = installed)
})

#' The locations searched for a rig binary, in order of preference: an
#' explicit override, the bundled copy, the PATH, and standard install
#' locations.
.rs.addFunction("rig.candidatePaths", function(
   override = Sys.getenv("RSTUDIO_RIG", unset = ""),
   bundled = .Call("rs_rigPath", PACKAGE = "(embedding)"))
{
   exe <- .rs.rig.exeName()

   paths <- c(
      override,
      file.path(bundled, "bin", exe),
      unname(Sys.which("rig"))
   )

   if (.rs.platform.isWindows)
   {
      paths <- c(
         paths,
         file.path(Sys.getenv("ProgramFiles", unset = "C:/Program Files"), "rig", "bin", exe),
         file.path(Sys.getenv("LOCALAPPDATA", unset = ""), "Programs", "rig", "bin", exe)
      )
   }
   else
   {
      paths <- c(
         paths,
         "/usr/local/bin/rig",
         "/opt/homebrew/bin/rig",
         "/usr/bin/rig",
         path.expand("~/.local/bin/rig")
      )
   }

   paths[nzchar(paths)]
})

#' Locate a rig binary, or return "" if none is available. A rig older than
#' the pinned release may lack the commands and flags RStudio uses, so it is
#' passed over (in favor of the bundled copy).
.rs.addFunction("rig.find", function(paths = .rs.rig.candidatePaths())
{
   for (path in paths)
   {
      if (!file.exists(path))
         next

      version <- .rs.rig.version(path)
      if (!is.null(version) && version >= package_version(.rs.rig.pinnedVersion))
         return(normalizePath(path, winslash = "/"))
   }

   ""
})

#' The version of the rig binary at 'path', or NULL when it can't be told.
.rs.addFunction("rig.version", function(path)
{
   # e.g. "RIG -- The R Installation Manager 0.11.0"
   output <- .rs.tryCatch(suppressWarnings(
      system2(path, "--version", stdout = TRUE, stderr = FALSE)
   ))

   if (inherits(output, "error") || length(output) == 0L)
      return(NULL)

   match <- regmatches(output[[1L]], regexpr("[0-9]+[.][0-9]+[.][0-9]+", output[[1L]]))
   if (length(match) == 0L)
      return(NULL)

   package_version(match)
})

#' The architecture of this machine. On macOS, an x86_64 build of R running
#' on Apple silicon (under Rosetta) reports the emulated architecture, so the
#' hardware is asked instead. On Windows, an x64 build of R on an ARM64
#' machine does the same, so the system's own kernel32.dll is read instead;
#' an ARM64 R itself reports "aarch64".
#'
#' @param kernel32 The DLL whose PE header tells the Windows machine (for tests).
.rs.addFunction("rig.machine", function(machine = Sys.info()[["machine"]],
                                        kernel32 = file.path(Sys.getenv("SystemRoot", unset = "C:/Windows"), "System32", "kernel32.dll"))
{
   if (.rs.platform.isWindows)
   {
      arm64 <- identical(machine, "aarch64") || identical(.rs.rInstallations.peMachine(kernel32), "arm64")
      return(if (arm64) "arm64" else machine)
   }

   if (!.rs.platform.isMacos || identical(machine, "arm64"))
      return(machine)

   if (.rs.isAppleSilicon()) "arm64" else machine
})

#' Run rig with the given arguments, returning its parsed JSON output.
.rs.addFunction("rig.json", function(rig, args)
{
   output <- suppressWarnings(
      system2(rig, c(args, "--json"), stdout = TRUE, stderr = FALSE)
   )

   status <- attr(output, "status", exact = TRUE)
   if (!is.null(status) && status != 0L)
      stop(sprintf("rig %s failed with status %i", paste(args, collapse = " "), status))

   .rs.fromJSON(paste(output, collapse = "\n"))
})

.rs.addFunction("rig.platform", function()
{
   if (.rs.platform.isWindows)
      "windows"
   else if (.rs.platform.isMacos)
      "macos"
   else
      "linux"
})

#' The files rig creates when it makes a user-mode R the default R: its
#' 'Current' link and the R and Rscript quick links (R.exe, RS.exe and
#' Rscript.exe shims on Windows), and on macOS a LaunchAgent that exports
#' RSTUDIO_WHICH_R to every GUI application at login. 'rig add' sets a
#' default whenever none is set yet, so an R installed from the project
#' R-version warning bar would become the default R outside RStudio too;
#' what the install adds or changes is put back once it finishes (#19229).
.rs.addFunction("rig.userDefaultPaths", function(dirs,
                                                 home = Sys.getenv("HOME"),
                                                 platform = .rs.rig.platform())
{
   if (identical(platform, "windows"))
   {
      c(
         R       = file.path(dirs$binary_dir, "R.exe"),
         RS      = file.path(dirs$binary_dir, "RS.exe"),
         Rscript = file.path(dirs$binary_dir, "Rscript.exe")
      )
   }
   else if (identical(platform, "macos"))
   {
      c(
         current     = file.path(dirs$r_root, "Current"),
         R           = file.path(dirs$binary_dir, "R"),
         Rscript     = file.path(dirs$binary_dir, "Rscript"),
         launchAgent = file.path(home, "Library/LaunchAgents/io.r-lib.rig.rstudio-which-r.plist")
      )
   }
   else
   {
      c(
         current = file.path(dirs$r_root, "current"),
         R       = file.path(dirs$binary_dir, "R"),
         Rscript = file.path(dirs$binary_dir, "Rscript")
      )
   }
})

#' The registry values rig writes on Windows: once a user-mode R becomes the
#' default, the current-user R-core default (the R and R64 keys, and their
#' WOW6432Node twins used for x86_64 R on arm64); and on every install the
#' user PATH, which gets rig's quick-link directory prepended. Keys name
#' their hive first, as reg.exe takes them.
.rs.addFunction("rig.registryEntries", function()
{
   keys <- c(
      "HKCU\\Software\\R-core\\R",
      "HKCU\\Software\\R-core\\R64",
      "HKCU\\Software\\WOW6432Node\\R-core\\R",
      "HKCU\\Software\\WOW6432Node\\R-core\\R64"
   )

   entries <- expand.grid(
      name = c("Current Version", "InstallPath"),
      key = keys,
      stringsAsFactors = FALSE
   )

   entries <- rbind(entries, data.frame(name = "Path", key = "HKCU\\Environment", stringsAsFactors = FALSE))
   entries[c("key", "name")]
})

.rs.addFunction("rig.registryId", function(key, name)
{
   paste(key, name, sep = "\\")
})

#' The registry values rig may write that exist now, as a list keyed by
#' .rs.rig.registryId(), each a list with 'type' ("String" or
#' "ExpandString") and 'data' as stored (not expanded).
.rs.addFunction("rig.registryRead", function(entries = .rs.rig.registryEntries())
{
   values <- list()
   for (i in seq_len(nrow(entries)))
   {
      key <- entries$key[[i]]
      name <- entries$name[[i]]
      value <- .rs.registryGetValue(key, name)
      if (!is.null(value))
         values[[.rs.rig.registryId(key, name)]] <- value
   }

   values
})

#' Apply registry operations: each is a list with 'op' ("set" or "remove"),
#' 'key' and 'name', plus 'type' and 'data' to set.
.rs.addFunction("rig.registryWrite", function(ops)
{
   for (op in ops)
   {
      if (identical(op$op, "remove"))
         .rs.registryDeleteValue(op$key, op$name)
      else
         .rs.registrySetValue(op$key, op$name, op$data, op$type)
   }

   # Explorer (and so every shell opened from it) keeps the PATH it has
   # until told the user environment changed
   keys <- vapply(ops, function(op) op$key, character(1))
   if ("HKCU\\Environment" %in% keys)
      .rs.registryNotifyEnvironmentChange()

   invisible(NULL)
})

.rs.addFunction("rig.pathHasDir", function(path, dir)
{
   if (is.null(path))
      return(FALSE)

   entries <- strsplit(path, ";", fixed = TRUE)[[1L]]
   tolower(dir) %in% tolower(trimws(entries))
})

#' The registry operations that take the values back to 'before' where rig
#' changed them: values rig added are removed, values it changed are set
#' back. The user PATH only loses rig's quick-link directory, so other
#' changes to it survive. Nothing is done about values that disappeared.
.rs.addFunction("rig.registryRestoreOps", function(before, after, binaryDir)
{
   ops <- list()
   pathId <- .rs.rig.registryId("HKCU\\Environment", "Path")

   for (id in names(after))
   {
      old <- before[[id]]
      new <- after[[id]]
      op <- NULL

      if (identical(id, pathId))
      {
         if (!.rs.rig.pathHasDir(old$data, binaryDir) && .rs.rig.pathHasDir(new$data, binaryDir))
         {
            entries <- strsplit(new$data, ";", fixed = TRUE)[[1L]]
            kept <- entries[tolower(trimws(entries)) != tolower(binaryDir)]
            if (length(kept) == 0L && is.null(old))
               op <- list(op = "remove", key = "HKCU\\Environment", name = "Path")
            else
               op <- list(op = "set", key = "HKCU\\Environment", name = "Path", type = new$type, data = paste(kept, collapse = ";"))
         }
      }
      else if (is.null(old))
      {
         op <- list(op = "remove", key = sub("\\\\[^\\\\]*$", "", id), name = sub("^.*\\\\", "", id))
      }
      else if (!identical(old$data, new$data) || !identical(old$type, new$type))
      {
         op <- list(op = "set", key = sub("\\\\[^\\\\]*$", "", id), name = sub("^.*\\\\", "", id), type = old$type, data = old$data)
      }

      if (!is.null(op))
         ops[[length(ops) + 1L]] <- op
   }

   ops
})

.rs.addFunction("rig.registryOpLabel", function(op, binaryDir)
{
   if (identical(op$key, "HKCU\\Environment") && identical(op$name, "Path"))
      sprintf("user PATH entry %s", binaryDir)
   else
      .rs.rig.registryId(op$key, op$name)
})

# the label of rig's LaunchAgent, as launchd knows it
.rs.setVar("rig.launchAgentLabel", "io.r-lib.rig.rstudio-which-r")

#' Whether each path exists, counting dangling symlinks (which file.exists()
#' follows, and so misses).
.rs.addFunction("rig.pathExists", function(paths)
{
   # Sys.readlink() gives NA for a missing path, and nzchar(NA) is TRUE
   targets <- Sys.readlink(paths)
   exists <- file.exists(paths) | (!is.na(targets) & nzchar(targets))
   names(exists) <- names(paths)
   exists
})

#' What each path links to: "" for a regular file or a missing path.
.rs.addFunction("rig.linkTargets", function(paths)
{
   targets <- Sys.readlink(paths)
   targets[is.na(targets)] <- ""
   names(targets) <- names(paths)
   targets
})

#' The bytes of a file, or NULL when it is missing or unreadable.
.rs.addFunction("rig.readBytes", function(path)
{
   if (!file.exists(path))
      return(NULL)

   bytes <- .rs.tryCatch(readBin(path, what = "raw", n = file.size(path)))
   if (inherits(bytes, "error"))
      return(NULL)

   bytes
})

#' Run a command, returning its output, or NULL when it fails.
.rs.addFunction("rig.command", function(command, args)
{
   output <- .rs.tryCatch(suppressWarnings(
      system2(command, shQuote(args), stdout = TRUE, stderr = FALSE)
   ))

   if (inherits(output, "error") || !is.null(attr(output, "status", exact = TRUE)))
      return(NULL)

   paste(output, collapse = "\n")
})

#' Run launchctl, returning its output, or NULL when it fails.
#'
#' 'getenv', 'setenv' and 'unsetenv' act on the caller's launchd session, and
#' an RStudio started outside the GUI login (from tmux, say) is in a
#' Background session of its own: there they neither see nor change the
#' RSTUDIO_WHICH_R that rig's agent exports to the GUI session, the one
#' applications opened from the Finder or the Dock inherit. They are run in
#' the GUI session through 'launchctl asuser' instead. The verbs for jobs
#' ('list', 'load', 'unload') reach the GUI session's agents from either.
.rs.addFunction("rig.launchctl", function(args)
{
   if (args[[1L]] %in% c("getenv", "setenv", "unsetenv"))
   {
      uid <- .rs.rig.command("/usr/bin/id", "-u")
      if (is.null(uid))
         return(NULL)

      args <- c("asuser", uid, "/bin/launchctl", args)
   }

   .rs.rig.command("/bin/launchctl", args)
})

#' The state of rig's default-R setup before a user-mode install: which of
#' its files exist and what they link to, the LaunchAgent's contents, and
#' whether launchd has the agent loaded and which RSTUDIO_WHICH_R it gives
#' GUI applications; on Windows (through 'registry') the registry values rig
#' may write instead, with 'binaryDir' the quick-link directory it puts on
#' the user PATH. The snapshot records the session that took it, so that a
#' later session can tell a leftover from an install still under way.
.rs.addFunction("rig.userDefaultSnapshot", function(paths,
                                                    launchctl = .rs.rig.launchctl,
                                                    registry = if (.rs.platform.isWindows) .rs.rig.registryRead,
                                                    binaryDir = NULL)
{
   snapshot <- list(
      pid       = Sys.getpid(),
      paths     = paths,
      existed   = .rs.rig.pathExists(paths),
      targets   = .rs.rig.linkTargets(paths),
      agent     = NULL,
      loaded    = FALSE,
      whichR    = "",
      registry  = NULL,
      binaryDir = binaryDir
   )

   if ("launchAgent" %in% names(paths))
   {
      snapshot$agent <- .rs.rig.readBytes(paths[["launchAgent"]])
      snapshot$loaded <- !is.null(launchctl(c("list", .rs.rig.launchAgentLabel)))

      whichR <- launchctl(c("getenv", "RSTUDIO_WHICH_R"))
      if (!is.null(whichR))
         snapshot$whichR <- whichR
   }

   # a registry that cannot be read leaves its values out of the snapshot
   # (and so out of the restore); the reason is kept for the job's log
   if (!is.null(registry))
   {
      values <- .rs.tryCatch(registry())
      if (inherits(values, "error"))
         snapshot$registryError <- conditionMessage(values)
      else
         snapshot$registry <- values
   }

   snapshot
})

#' Undo what a user-mode install did to rig's default-R setup since the
#' snapshot was taken: the files it created are removed, the links and the
#' LaunchAgent it rewrote are put back (rig repoints a dangling 'Current'
#' and rewrites a stale agent), and launchd's agent and RSTUDIO_WHICH_R are
#' left as they were. A link whose directory has since been removed is left
#' alone. On Windows the registry values rig changed are taken back as well
#' (the current-user R-core default it set, and its entry on the user PATH).
#' Returns the paths and registry values removed and restored, and a message
#' for each step that failed.
.rs.addFunction("rig.userDefaultRestore", function(snapshot,
                                                   launchctl = .rs.rig.launchctl,
                                                   registry = if (.rs.platform.isWindows) .rs.rig.registryRead,
                                                   registryWrite = .rs.rig.registryWrite)
{
   paths <- snapshot$paths
   exists <- .rs.rig.pathExists(paths)
   targets <- .rs.rig.linkTargets(paths)

   created <- !snapshot$existed & exists
   relinked <- snapshot$existed & nzchar(snapshot$targets) & targets != snapshot$targets

   removed <- character()
   restored <- character()
   failed <- character()

   # the agent is unloaded before its file goes or changes: loading it ran
   # 'launchctl setenv', so the variable it exported is put back afterwards
   # as well (unloading alone leaves it set until logout)
   if ("launchAgent" %in% names(paths))
   {
      agent <- paths[["launchAgent"]]
      rewritten <- snapshot$existed[["launchAgent"]] && exists[["launchAgent"]] &&
         !identical(.rs.rig.readBytes(agent), snapshot$agent)
      loaded <- !is.null(launchctl(c("list", .rs.rig.launchAgentLabel)))

      if (loaded && (created[["launchAgent"]] || rewritten || !snapshot$loaded))
      {
         if (is.null(launchctl(c("unload", agent))))
            failed <- c(failed, sprintf("'launchctl unload %s' failed", agent))
         else
            loaded <- FALSE
      }

      # an agent that would not unload keeps its file: unloading needs it,
      # and a later try then still sees it as created or rewritten
      if (loaded)
         created[["launchAgent"]] <- FALSE

      if (rewritten && !loaded)
      {
         written <- .rs.tryCatch(writeBin(snapshot$agent, agent))
         if (inherits(written, "error"))
            failed <- c(failed, sprintf("could not restore %s: %s", agent, conditionMessage(written)))
         else
            restored <- c(restored, agent)
      }

      # an agent that was loaded is loaded again once its file is as it was
      # (also after an earlier try that put the file back but failed to load it)
      if (snapshot$loaded && !loaded && !created[["launchAgent"]] &&
          identical(.rs.rig.readBytes(agent), snapshot$agent))
      {
         if (is.null(launchctl(c("load", agent))))
            failed <- c(failed, sprintf("'launchctl load %s' failed", agent))
      }

      whichR <- launchctl(c("getenv", "RSTUDIO_WHICH_R"))
      if (!is.null(whichR) && !identical(whichR, snapshot$whichR))
      {
         args <- if (nzchar(snapshot$whichR))
            c("setenv", "RSTUDIO_WHICH_R", snapshot$whichR)
         else
            c("unsetenv", "RSTUDIO_WHICH_R")

         if (is.null(launchctl(args)))
            failed <- c(failed, sprintf("'launchctl %s' failed", paste(args, collapse = " ")))
      }
   }

   # the links go, not what they point at
   for (path in paths[created])
   {
      if (suppressWarnings(file.remove(path)))
         removed <- c(removed, path)
      else
         failed <- c(failed, sprintf("could not remove %s", path))
   }

   for (name in names(paths)[relinked])
   {
      path <- paths[[name]]

      # a link whose directory is gone since (rig's setup removed by hand
      # after a session exited mid-install) is left that way: recreating the
      # directory for a link back to its old target would not restore anything
      if (!dir.exists(dirname(path)))
         next

      if (exists[[name]] && !suppressWarnings(file.remove(path)))
      {
         failed <- c(failed, sprintf("could not remove %s", path))
         next
      }

      if (suppressWarnings(file.symlink(snapshot$targets[[name]], path)))
         restored <- c(restored, path)
      else
         failed <- c(failed, sprintf("could not restore the link %s", path))
   }

   # the registry values rig added go, the ones it changed are set back; a
   # restore that fails is tried again whole, as the operations only ever
   # take the values back toward the snapshot
   if (!is.null(snapshot$registry) && !is.null(registry))
   {
      after <- .rs.tryCatch(registry())
      if (inherits(after, "error"))
      {
         failed <- c(failed, sprintf("could not read rig's registry values: %s", conditionMessage(after)))
      }
      else
      {
         ops <- .rs.rig.registryRestoreOps(snapshot$registry, after, snapshot$binaryDir)
         labels <- vapply(ops, .rs.rig.registryOpLabel, character(1), binaryDir = snapshot$binaryDir)
         kinds <- vapply(ops, function(op) op$op, character(1))

         written <- NULL
         if (length(ops))
            written <- .rs.tryCatch(registryWrite(ops))

         if (inherits(written, "error"))
         {
            failed <- c(failed, sprintf(
               "could not restore the registry values %s: %s",
               paste(labels, collapse = ", "),
               conditionMessage(written)
            ))
         }
         else
         {
            removed <- c(removed, labels[kinds == "remove"])
            restored <- c(restored, labels[kinds != "remove"])
         }
      }
   }

   list(removed = unname(removed), restored = unname(restored), failed = failed)
})

#' Lines for the installation job's log describing what a restore did.
.rs.addFunction("rig.restoreMessages", function(result)
{
   c(
      character(),
      if (length(result$removed))
         paste("Removed the default R setup rig added outside RStudio:", paste(result$removed, collapse = ", ")),
      if (length(result$restored))
         paste("Put back the default R setup rig changed outside RStudio:", paste(result$restored, collapse = ", ")),
      if (length(result$failed))
         paste("Could not undo a change rig made outside RStudio:", result$failed)
   )
})

.rs.setVar("rig.installState", new.env(parent = emptyenv()))

#' An R install directory in the form rig takes it in RIG_R_INSTALL_DIR. On
#' Windows that is its real path with backslashes: rig 0.11 compares the
#' targets of its R links (e.g. R-release.exe) with the value as text, and
#' stops with "invalid R link file" when it has forward slashes or goes
#' through a junction (#19468).
.rs.addFunction("rig.installDirForRig", function(directory,
                                                 windows = .rs.platform.isWindows,
                                                 resolve = .rs.rig.realPath)
{
   if (windows)
      chartr("/", "\\", resolve(directory))
   else
      directory
})

#' 'path' with junctions and links resolved, with forward slashes. Folders at
#' its end that don't exist yet are kept as given, after the real path of the
#' deepest part that exists.
.rs.addFunction("rig.realPath", function(path)
{
   missing <- character()
   existing <- path
   while (!file.exists(existing))
   {
      parent <- dirname(existing)
      if (identical(parent, existing))
         return(path)
      missing <- c(basename(existing), missing)
      existing <- parent
   }

   real <- normalizePath(existing, winslash = "/", mustWork = FALSE)
   if (length(missing) == 0L)
      return(real)

   paste(c(sub("/+$", "", real), missing), collapse = "/")
})

#' rig's user-mode directories as 'rig add' will see them when installing
#' into 'directory': rig takes the destination from RIG_R_INSTALL_DIR, which
#' the install runs with, so it is set for this query as well.
.rs.addFunction("rig.userDirs", function(rig, directory = "")
{
   if (nzchar(directory))
   {
      override <- Sys.getenv("RIG_R_INSTALL_DIR", unset = NA)
      Sys.setenv(RIG_R_INSTALL_DIR = directory)
      on.exit({
         if (is.na(override))
            Sys.unsetenv("RIG_R_INSTALL_DIR")
         else
            Sys.setenv(RIG_R_INSTALL_DIR = override)
      }, add = TRUE)
   }

   .rs.rig.json(rig, c("system", "dirs", "--user"))
})

#' Create rig's user-mode quick-link directory when it is missing. rig 0.11.0
#' fails outright ("No such file or directory") in a home without it, as on
#' a fresh macOS account (r-lib/rig#491). Returns TRUE when the directory
#' exists afterwards.
.rs.addFunction("rig.ensureBinaryDir", function(dirs)
{
   dir <- dirs$binary_dir
   if (is.null(dir) || !nzchar(dir))
      return(invisible(FALSE))

   if (!dir.exists(dir))
      dir.create(dir, recursive = TRUE, showWarnings = FALSE)

   invisible(dir.exists(dir))
})

#' The R executable a rig quick link on Windows (a copy of rig-shim.exe)
#' runs, read from the footer rig appends to it ("RIGSHIM1", or "RIGSHIM2"
#' with an environment block); NA when it has no footer that can be read.
.rs.addFunction("rig.shimTarget", function(path)
{
   size <- file.size(path)
   if (is.na(size) || size < 8)
      return(NA_character_)

   con <- .rs.tryCatch(file(path, open = "rb"))
   if (inherits(con, "error"))
      return(NA_character_)
   on.exit(close(con), add = TRUE)

   seek(con, size - 8)
   magic <- readBin(con, "raw", n = 8L)
   lengths <- if (identical(magic, charToRaw("RIGSHIM1"))) 2L else if (identical(magic, charToRaw("RIGSHIM2"))) 3L else 0L
   trailer <- 4 * lengths + 8
   if (lengths == 0L || size < trailer)
      return(NA_character_)

   # the target, the marker and (RIGSHIM2) the environment block come before
   # their lengths, in that order
   seek(con, size - trailer)
   # the lengths are unsigned: one past R's integers reads as NA or negative,
   # and they're added as doubles so their sum can't overflow
   sizes <- readBin(con, "integer", n = lengths, size = 4L, endian = "little")
   if (length(sizes) < lengths || anyNA(sizes) || any(sizes < 0L))
      return(NA_character_)
   sizes <- as.numeric(sizes)
   if (size < trailer + sum(sizes))
      return(NA_character_)

   seek(con, size - trailer - sum(sizes))
   bytes <- readBin(con, "raw", n = sizes[[1L]] + sizes[[2L]])
   text <- .rs.tryCatch(c(
      rawToChar(bytes[seq_len(sizes[[1L]])]),
      rawToChar(bytes[sizes[[1L]] + seq_len(sizes[[2L]])])
   ))
   if (inherits(text, "error") || !all(validUTF8(text)))
      return(NA_character_)

   target <- text[[1L]]
   Encoding(target) <- "UTF-8"
   target
})

#' rig's links to R versions by name (R-release.exe, R-oldrel-x86_64.exe and
#' so on) in 'binaryDir' that don't run an R in 'root', with the name each
#' is moved aside to while rig installs into 'root'. rig 0.11 reads them
#' whenever it lists R versions, which it does when installing, and stops at
#' one whose R isn't in the folder it installs into, or that it can't read
#' (#19468). A link whose new name is already taken is left where it is.
.rs.addFunction("rig.linksToMoveAside", function(binaryDir, root)
{
   if (is.null(binaryDir) || !nzchar(binaryDir))
      return(character())

   links <- list.files(binaryDir, pattern = "^R-(oldrel|release|next)(-x86_64)?[.]exe$", full.names = TRUE)

   # rig's test: the R is <root>\<version>\..., compared ignoring case
   prefix <- tolower(paste0(root, "\\"))
   elsewhere <- vapply(links, function(link) {
      target <- .rs.rig.shimTarget(link)
      is.na(target) || !startsWith(tolower(target), prefix) ||
         !grepl("\\", substring(target, nchar(prefix) + 1L), fixed = TRUE)
   }, logical(1), USE.NAMES = FALSE)

   links <- links[elsewhere]
   aside <- sprintf("%s.rstudio-moved", links)
   free <- !file.exists(aside)
   setNames(aside[free], links[free])
})

#' Move rig's links aside (see rig.linksToMoveAside). Returns messages for
#' the job's log.
.rs.addFunction("rig.moveLinksAside", function(links)
{
   moved <- character()
   failed <- character()
   for (link in names(links))
   {
      if (suppressWarnings(file.rename(link, links[[link]])))
         moved <- c(moved, link)
      else
         failed <- c(failed, link)
   }

   c(
      character(),
      if (length(moved))
         paste("Moved aside until R is installed, as they run R in another folder:", paste(moved, collapse = ", ")),
      if (length(failed))
         paste("Could not move aside a link to R in another folder:", failed)
   )
})

#' Put back the links moved aside for an install. A link stays aside when a
#' file has taken its name since. Returns messages for the log, and whether
#' anything is left to try again ('retry').
.rs.addFunction("rig.moveLinksBack", function(links)
{
   restored <- character()
   kept <- character()
   failed <- character()
   for (link in names(links))
   {
      aside <- links[[link]]
      if (!file.exists(aside))
         next

      if (file.exists(link))
         kept <- c(kept, sprintf("%s (as %s; another file has its name now)", link, aside))
      else if (suppressWarnings(file.rename(aside, link)))
         restored <- c(restored, link)
      else
         failed <- c(failed, sprintf("%s (still %s)", link, aside))
   }

   messages <- c(
      character(),
      if (length(restored))
         paste("Put back the links to R in another folder:", paste(restored, collapse = ", ")),
      if (length(kept))
         paste("Left a link to R in another folder moved aside:", kept),
      if (length(failed))
         paste("Could not put back a link to R in another folder:", failed)
   )

   list(messages = messages, retry = length(failed) > 0L)
})

#' Write the snapshot to 'file', replacing any earlier one whole (so that a
#' failed write leaves it as it was). Returns a message when that fails.
.rs.addFunction("rig.saveSnapshot", function(snapshot, file)
{
   staged <- tempfile("rig-install-snapshot-", tmpdir = dirname(file))
   saved <- .rs.tryCatch({
      saveRDS(snapshot, staged)
      if (!file.rename(staged, file))
         stop("cannot rename ", staged)
   })

   if (inherits(saved, "error"))
   {
      unlink(staged)
      return(sprintf("Could not save rig's default R setup to %s: %s", file, conditionMessage(saved)))
   }

   character()
})

#' Whether the install a snapshot was taken for may still be under way: the
#' session that took it, or the rig it started, is still running. (On macOS
#' rig outlives a session that crashes.)
.rs.addFunction("rig.snapshotInUse", function(snapshot, running = .rs.isProcessRunning)
{
   pids <- c(snapshot$pid, snapshot$rigPid)
   pids <- pids[!is.na(pids) & pids != Sys.getpid()]
   any(vapply(pids, running, logical(1)))
})

#' Called before 'rig add --user' runs, to remember rig's default-R setup.
#' The snapshot is also written to 'file', when one is given: rig sets the
#' default before its slow pak step, so a session that exits mid-install
#' may not get to undo it, and the next session then does (from the file).
#' A snapshot another session left there is undone first, so that its
#' leftovers do not pass for the setup to keep; while that session (or its
#' rig) still runs, or until its leftovers are all undone (or the snapshot
#' is deleted), the install is refused. Without a saved snapshot there is
#' no undoing what rig adds, so
#' the install is refused then as well. Returns messages for the job's log.
.rs.addFunction("rig.userInstallBegin", function(rig,
                                                 file = NULL,
                                                 launchctl = .rs.rig.launchctl,
                                                 running = .rs.isProcessRunning,
                                                 directory = "",
                                                 windows = .rs.platform.isWindows)
{
   state <- .rs.rig.installState
   state$snapshot <- NULL
   state$file <- NULL

   notes <- character()
   if (!is.null(file) && file.exists(file))
   {
      notes <- .rs.rig.userInstallRecover(file, running, launchctl)
      if (file.exists(file))
      {
         if (length(notes) == 0L)
            stop("another RStudio session is still installing R")

         # the file is named so that a leftover that can never be undone
         # (say, its directory lost its permissions for good) does not block
         # installs forever
         stop(paste(
            c(
               "an earlier installation's changes are not all undone yet:",
               notes,
               sprintf("(to leave them as they are, delete %s)", file)
            ),
            collapse = "\n"
         ))
      }
   }

   dirs <- .rs.rig.userDirs(rig, directory)
   .rs.rig.ensureBinaryDir(dirs)

   paths <- .rs.rig.userDefaultPaths(dirs)
   snapshot <- .rs.rig.userDefaultSnapshot(paths, launchctl, binaryDir = dirs$binary_dir)
   if (!is.null(snapshot$registryError))
      notes <- c(notes, sprintf(
         "Could not read rig's registry values (%s); the default R rig records in the registry will not be put back.",
         snapshot$registryError
      ))

   # rig's links to R in other folders are listed in the snapshot before
   # they are moved aside, so that a session that exits mid-install has them
   # put back by the next one
   if (windows)
   {
      root <- if (nzchar(directory)) directory else dirs$r_root
      snapshot$movedLinks <- .rs.rig.linksToMoveAside(dirs$binary_dir, root)
   }

   if (!is.null(file))
   {
      failure <- .rs.rig.saveSnapshot(snapshot, file)
      if (length(failure))
         stop(failure)
   }

   notes <- c(notes, .rs.rig.moveLinksAside(snapshot$movedLinks))

   state$snapshot <- snapshot
   state$file <- file
   notes
})

#' Called once rig is running, to record its process in the snapshot: a
#' later session leaves the snapshot alone while that rig is still running.
#' Returns messages for the job's log.
.rs.addFunction("rig.userInstallStarted", function(pid)
{
   state <- .rs.rig.installState
   if (is.null(state$snapshot))
      return(character())

   state$snapshot$rigPid <- as.integer(pid)
   if (is.null(state$file))
      return(character())

   .rs.rig.saveSnapshot(state$snapshot, state$file)
})

#' Called once 'rig add' has exited, to undo the default-R setup it added or
#' changed. Returns messages for the job's log.
.rs.addFunction("rig.userInstallEnd", function(launchctl = .rs.rig.launchctl)
{
   state <- .rs.rig.installState
   snapshot <- state$snapshot
   file <- state$file
   state$snapshot <- NULL
   state$file <- NULL

   if (is.null(snapshot))
      return(character())

   # the snapshot stays on disk while something is left to undo, for the
   # next session to try again
   result <- .rs.rig.userDefaultRestore(snapshot, launchctl)
   links <- .rs.rig.moveLinksBack(snapshot$movedLinks)
   if (!is.null(file) && length(result$failed) == 0L && !links$retry)
      unlink(file)

   c(.rs.rig.restoreMessages(result), links$messages)
})

#' Undo an install a previous session did not get to undo, from the snapshot
#' it left in 'file'. The file is left alone while that install may still be
#' under way, and kept while something is left to undo. Returns messages for
#' the log.
.rs.addFunction("rig.userInstallRecover", function(file,
                                                   running = .rs.isProcessRunning,
                                                   launchctl = .rs.rig.launchctl)
{
   if (!file.exists(file))
      return(character())

   snapshot <- .rs.tryCatch(readRDS(file))
   if (inherits(snapshot, "error"))
   {
      unlink(file)
      return(sprintf("Could not read rig's default R setup from %s: %s", file, conditionMessage(snapshot)))
   }

   if (.rs.rig.snapshotInUse(snapshot, running))
      return(character())

   result <- .rs.rig.userDefaultRestore(snapshot, launchctl)
   links <- .rs.rig.moveLinksBack(snapshot$movedLinks)
   if (length(result$failed) == 0L && !links$retry)
      unlink(file)

   c(.rs.rig.restoreMessages(result), links$messages)
})

#' An empty table of R installations.
.rs.addFunction("rInstallations.empty", function()
{
   data.frame(
      version = character(),
      path    = character(),
      binary  = character(),
      home    = character(),
      stringsAsFactors = FALSE
   )
})

#' The R versions rig knows about, as a data frame with columns 'version',
#' 'path', 'binary' and 'home'. rig only reports the installations belonging
#' to the mode it runs in, so both admin-mode and user-mode installations are
#' collected.
.rs.addFunction("rig.list", function(rig = .rs.rig.find())
{
   if (!nzchar(rig))
      return(.rs.rInstallations.empty())

   entries <- list()
   for (mode in c("--admin", "--user"))
   {
      result <- .rs.tryCatch(.rs.rig.json(rig, c("list", mode)))
      if (!inherits(result, "error"))
         entries <- c(entries, result)
   }

   rows <- lapply(entries, function(entry) {
      if (is.null(entry$version) || is.null(entry$binary))
         return(NULL)

      path <- if (is.null(entry$path)) "" else as.character(entry$path)
      data.frame(
         version = as.character(entry$version),
         path    = path,
         binary  = as.character(entry$binary),
         home    = .rs.rInstallations.homeFromPath(path),
         stringsAsFactors = FALSE
      )
   })

   .rs.rInstallations.bind(rows)
})

.rs.addFunction("rInstallations.bind", function(rows)
{
   rows <- Filter(Negate(is.null), rows)
   if (length(rows) == 0L)
      return(.rs.rInstallations.empty())

   installed <- do.call(rbind, rows)
   installed[!duplicated(installed$binary), , drop = FALSE]
})

#' Whether a directory is the home of an R installation.
.rs.addFunction("rInstallations.isHome", function(dir)
{
   nzchar(dir) && dir.exists(file.path(dir, "library", "base"))
})

#' The home of the R installation rig reports at 'path' (the installation's
#' root: a framework version on macOS, a prefix such as /opt/R/4.4.1 on Linux,
#' the install directory on Windows), or "" when it can't be told from the
#' layout.
.rs.addFunction("rInstallations.homeFromPath", function(path)
{
   if (!nzchar(path))
      return("")

   candidates <- file.path(path, c("Resources", "lib/R", "lib64/R", "."))
   for (candidate in candidates)
      if (.rs.rInstallations.isHome(candidate))
         return(normalizePath(candidate, winslash = "/", mustWork = FALSE))

   ""
})

#' The version of the R installation at 'home', read from its headers, or ""
#' when they are missing.
.rs.addFunction("rInstallations.versionFromHome", function(home)
{
   header <- file.path(home, "include", "Rversion.h")
   if (!file.exists(header))
      return("")

   contents <- .rs.tryCatch(readLines(header, warn = FALSE))
   if (inherits(contents, "error"))
      return("")

   version <- paste(
      .rs.rInstallations.headerField(contents, "R_MAJOR"),
      .rs.rInstallations.headerField(contents, "R_MINOR"),
      sep = "."
   )

   if (.rs.rVersionIsValid(version)) version else ""
})

#' The value of a string #define in the lines of a C header, or "".
.rs.addFunction("rInstallations.headerField", function(contents, name)
{
   line <- grep(sprintf("^#define %s\\s", name), contents, value = TRUE)
   if (length(line) == 0L)
      return("")

   sub(".*\"(.*)\".*", "\\1", line[[1L]])
})

#' The R installations found in the platform's standard locations, in the
#' same form as rig.list(). This finds R installed without rig (e.g. by the
#' CRAN installers, or under /opt/R).
.rs.addFunction("rInstallations.scan", function()
{
   # each entry: the home directory, and the executable launching it
   entries <- if (.rs.platform.isWindows)
   {
      roots <- c(
         file.path(Sys.getenv("ProgramFiles", unset = "C:/Program Files"), "R"),
         file.path(Sys.getenv("ProgramFiles", unset = "C:/Program Files"), "R-aarch64"),
         file.path(Sys.getenv("LOCALAPPDATA", unset = ""), "Programs", "R"),
         file.path(Sys.getenv("LOCALAPPDATA", unset = ""), "Programs", "R-aarch64"),
         "C:/R"
      )
      homes <- list.files(roots[nzchar(roots)], pattern = "^R-", full.names = TRUE)
      homes <- unique(c(normalizePath(homes, winslash = "/", mustWork = FALSE), .rs.rInstallations.registryHomes()))
      lapply(homes, function(home) c(home, file.path(home, "bin", "R.exe")))
   }
   else if (.rs.platform.isMacos)
   {
      versions <- list.files("/Library/Frameworks/R.framework/Versions", full.names = TRUE)
      versions <- versions[basename(versions) != "Current"]
      lapply(versions, function(version) {
         home <- file.path(version, "Resources")
         c(home, file.path(home, "bin", "R"))
      })
   }
   else
   {
      prefixes <- list.files("/opt/R", full.names = TRUE)
      c(
         lapply(prefixes, function(prefix) c(file.path(prefix, "lib", "R"), file.path(prefix, "bin", "R"))),
         list(
            c("/usr/lib/R", "/usr/bin/R"),
            c("/usr/lib64/R", "/usr/bin/R"),
            c("/usr/local/lib/R", "/usr/local/bin/R")
         )
      )
   }

   .rs.rInstallations.rows(lapply(entries, function(entry) {
      list(path = entry[[1L]], home = entry[[1L]], binary = entry[[2L]])
   }))
})

#' The homes of the R installations recorded in the Windows registry, as R's
#' installer records them (under R-core, for all users or the current one,
#' by version), wherever they were installed.
#'
#' @param read The function reading a registry key, as utils::readRegistry.
.rs.addFunction("rInstallations.registryHomes", function(read = utils::readRegistry)
{
   homes <- character()
   for (hive in c("HLM", "HCU"))
   {
      for (key in c("SOFTWARE\\R-core\\R", "SOFTWARE\\R-core\\R64"))
      {
         for (view in c("64-bit", "32-bit"))
         {
            entries <- .rs.tryCatch(read(key, hive = hive, maxdepth = 2L, view = view))
            if (inherits(entries, "error") || !is.list(entries))
               next

            # the key's own InstallPath names the current version; each
            # version has a subkey of its own
            for (entry in c(list(entries), Filter(is.list, entries)))
            {
               path <- entry[["InstallPath"]]
               if (is.character(path) && length(path) == 1L && nzchar(path))
                  homes <- c(homes, normalizePath(path, winslash = "/", mustWork = FALSE))
            }
         }
      }
   }

   unique(homes)
})

#' The R installations at the user-mode roots chosen in RStudio's install
#' dialog, laid out as rig lays them out: one installation per directory,
#' launched from its 'bin'.
.rs.addFunction("rInstallations.scanRoots", function(roots)
{
   paths <- list.files(roots[dir.exists(roots)], full.names = TRUE)
   .rs.rInstallations.rows(lapply(paths, function(path) {
      list(
         path   = path,
         home   = .rs.rInstallations.homeFromPath(path),
         binary = file.path(path, "bin", if (.rs.platform.isWindows) "R.exe" else "R")
      )
   }))
})

#' Rows in the form of rig.list() for installations found on disk, given
#' their 'path' (as rig would report it), 'home' and 'binary'. Entries
#' missing R's library or executable, or an unreadable version, are left out.
.rs.addFunction("rInstallations.rows", function(entries)
{
   rows <- lapply(entries, function(entry) {
      if (!.rs.rInstallations.isHome(entry$home) || !file.exists(entry$binary))
         return(NULL)

      version <- .rs.rInstallations.versionFromHome(entry$home)
      if (!nzchar(version))
         return(NULL)

      data.frame(
         version = version,
         path    = entry$path,
         binary  = entry$binary,
         home    = normalizePath(entry$home, winslash = "/", mustWork = FALSE),
         stringsAsFactors = FALSE
      )
   })

   .rs.rInstallations.bind(rows)
})

#' The R installations on this machine: those rig reports, plus those found
#' in the standard locations and at the roots chosen in RStudio, so that R
#' installed without rig is found even when rig is unavailable.
.rs.addFunction("rInstallations.list", function(rig = .rs.rig.find())
{
   installed <- rbind(.rs.rig.list(rig), .rs.rInstallations.scan(),
                      .rs.rInstallations.scanRoots(.rs.rig.installDirs()))
   key <- ifelse(nzchar(installed$home), installed$home, installed$binary)
   .rs.rInstallations.usable(installed[!duplicated(key), , drop = FALSE])
})

#' Whether this RStudio can start an ARM64 rsession on Windows: a session
#' running under ARM64 R is one, and for the rest the desktop says so in
#' RSTUDIO_ARM64_SESSION_AVAILABLE (only a build made with arm64 has one).
.rs.addFunction("rInstallations.arm64SessionAvailable", function(arch = R.version$arch,
                                                                available = Sys.getenv("RSTUDIO_ARM64_SESSION_AVAILABLE"))
{
   identical(arch, "aarch64") || identical(available, "1")
})

#' The installations this RStudio can start a session for: on Windows, an R
#' built only for ARM64 needs an ARM64 rsession, so it's left out without one.
.rs.addFunction("rInstallations.usable", function(installed,
                                                  windows = .rs.platform.isWindows,
                                                  arm64Session = .rs.rInstallations.arm64SessionAvailable())
{
   if (!windows || arm64Session || nrow(installed) == 0L)
      return(installed)

   arm64Only <- vapply(installed$home, function(home) {
      identical(.rs.rInstallations.architectures(home, windows = TRUE), "arm64")
   }, logical(1), USE.NAMES = FALSE)
   installed[!arm64Only, , drop = FALSE]
})

.rs.setVar("rInstallationsCache", new.env(parent = emptyenv()))

#' The R installations on this machine, as last listed this session.
#' Listing them runs rig (and possibly R) several times, so the list is
#' reused until a refresh is asked for.
.rs.addFunction("rInstallations.cached", function(refresh = FALSE)
{
   cache <- .rs.rInstallationsCache
   if (refresh || is.null(cache$installed))
      cache$installed <- .rs.rInstallations.list()

   cache$installed
})

#' Forget the list, so that the next lookup lists the installations afresh
#' (as after installing R, when a reload may look for it).
.rs.addFunction("rInstallations.clearCache", function()
{
   .rs.rInstallationsCache$installed <- NULL
})

#' The architecture a Windows program or DLL was built for ("arm64",
#' "x86_64", "i386"), read from its PE header; "" when unreadable or other.
.rs.addFunction("rInstallations.peMachine", function(path)
{
   con <- .rs.tryCatch(file(path, open = "rb"))
   if (inherits(con, "error"))
      return("")
   on.exit(close(con), add = TRUE)

   # the DOS header ends with the offset of the PE signature
   dos <- readBin(con, "raw", n = 64L)
   if (length(dos) < 64L || !identical(dos[1:2], charToRaw("MZ")))
      return("")

   offset <- readBin(dos[61:64], "integer", size = 4L, endian = "little")
   if (offset < 64L)
      return("")

   seek(con, offset)
   header <- readBin(con, "raw", n = 6L)
   if (length(header) < 6L || !identical(header[1:4], as.raw(c(0x50, 0x45, 0x00, 0x00))))
      return("")

   machine <- readBin(header[5:6], "integer", size = 2L, signed = FALSE, endian = "little")
   known <- c("43620" = "arm64", "34404" = "x86_64", "332" = "i386")
   architecture <- known[as.character(machine)]
   if (is.na(architecture)) "" else unname(architecture)
})

#' The architectures an R installation was built for ("arm64", "x86_64",
#' "i386"): on macOS from its libR.dylib's Mach-O header, on Windows from the
#' PE header of each R.dll it has. Empty when unreadable.
.rs.addFunction("rInstallations.architectures", function(home, windows = .rs.platform.isWindows)
{
   if (windows)
   {
      # an ARM64 R keeps R.dll in bin itself, an x64 or 32-bit R in a subfolder
      dlls <- file.path(home, c("bin", "bin/x64", "bin/i386"), "R.dll")
      architectures <- vapply(dlls, .rs.rInstallations.peMachine, character(1), USE.NAMES = FALSE)
      return(unique(architectures[nzchar(architectures)]))
   }

   lib <- file.path(home, "lib", "libR.dylib")
   con <- .rs.tryCatch(file(lib, open = "rb"))
   if (inherits(con, "error"))
      return(character())
   on.exit(close(con), add = TRUE)

   header <- readBin(con, "raw", n = 8L)
   if (length(header) < 8L)
      return(character())

   magic <- paste(as.character(header[1:4]), collapse = "")

   # a thin 64-bit image: its CPU type follows the magic (little-endian)
   cpuTypes <- if (identical(magic, "cffaedfe"))
   {
      readBin(header[5:8], "integer", size = 4L, endian = "little")
   }
   else if (magic %in% c("cafebabe", "cafebabf"))
   {
      # a universal image: a big-endian table of the images it contains
      count <- readBin(header[5:8], "integer", size = 4L, endian = "big")
      entrySize <- if (identical(magic, "cafebabe")) 20L else 32L
      entries <- readBin(con, "raw", n = max(0L, min(count, 16L)) * entrySize)
      offsets <- (seq_len(length(entries) %/% entrySize) - 1L) * entrySize + 1L
      vapply(offsets, function(offset) {
         readBin(entries[offset:(offset + 3L)], "integer", size = 4L, endian = "big")
      }, integer(1))
   }

   known <- c("16777228" = "arm64", "16777223" = "x86_64")
   architectures <- known[as.character(cpuTypes)]
   unname(architectures[!is.na(architectures)])
})

#' The architecture an installation of R should be built for to run
#' natively here, when that is a choice: on Apple silicon Macs and ARM64
#' Windows, where x86_64 builds also run (emulated); on Windows only when
#' this RStudio has an ARM64 rsession to run it with. NULL otherwise.
.rs.addFunction("rInstallations.preferredArchitecture", function(machine = .rs.rig.machine(),
                                                                 arm64Session = .rs.rInstallations.arm64SessionAvailable())
{
   if (!identical(machine, "arm64"))
      return(NULL)

   if (.rs.platform.isMacos || (.rs.platform.isWindows && arm64Session)) "arm64"
})

#' The builds of R to choose between when installing R, the native one first:
#' only where an x86_64 build also runs (ARM64 Windows, Apple silicon Macs).
#' On ARM64 Windows without an ARM64 rsession, only the x86_64 build, which
#' is the one this RStudio can run (rig's default there would be ARM64).
.rs.addFunction("rig.installArchitectures", function(machine = .rs.rig.machine(),
                                                    arm64Session = .rs.rInstallations.arm64SessionAvailable())
{
   preferred <- .rs.rInstallations.preferredArchitecture(machine, arm64Session)
   if (!is.null(preferred))
      return(c(preferred, "x86_64"))

   if (.rs.platform.isWindows && identical(machine, "arm64")) "x86_64" else character()
})

#' Run rig, returning its output (stdout and stderr together) with any exit
#' status as the "status" attribute, as system2() does. A rig that hasn't
#' finished after 'timeout' seconds is stopped (status 124).
.rs.addFunction("rig.run", function(rig, args, timeout = 15)
{
   suppressWarnings(system2(rig, args, stdout = TRUE, stderr = TRUE, timeout = timeout))
})

#' Ask rig whether it has an installer for a version of R, for one build of R
#' ("" for rig's default build): "available", "unavailable", or "unknown"
#' when rig couldn't be asked (e.g. offline), which is logged.
.rs.addFunction("rig.resolve", function(version,
                                        architecture,
                                        rig = .rs.rig.find(),
                                        run = .rs.rig.run)
{
   reason <- if (!nzchar(rig))
   {
      "rig was not found"
   }
   else
   {
      args <- c("resolve", version, "--json")
      if (nzchar(architecture))
         args <- c(args, "--arch", architecture)

      output <- .rs.tryCatch(run(rig, args))
      if (inherits(output, "error"))
      {
         conditionMessage(output)
      }
      else
      {
         exit <- attr(output, "status", exact = TRUE)
         if (is.null(exit) || identical(as.integer(exit), 0L))
            return(if (any(grepl("\"url\":\\s*\"http", output))) "available" else "unavailable")

         # rig's lookup answers 404 for a version or build it has no installer for
         if (any(grepl("404 Not Found", output, fixed = TRUE)))
            return("unavailable")

         lines <- output[nzchar(trimws(output))]
         sprintf("exit status %s: %s", exit, if (length(lines)) lines[[length(lines)]] else "no output")
      }
   }

   build <- if (nzchar(architecture)) architecture else "the default build"
   .rs.logWarningMessage("could not ask rig whether it has R %s for %s: %s", version, build, reason)
   "unknown"
})

#' The oldest version of R that installs as a usable build of R here, or NULL
#' when only RStudio's own minimum applies. On ARM64 Windows (the only Windows
#' with a choice of build), R has no ARM64 builds before 4.4, and R's x86_64
#' installers before 4.2 install only 32-bit R there.
.rs.addFunction("rig.minimumRVersion", function(architecture, windows = .rs.platform.isWindows)
{
   if (windows)
      switch(architecture, arm64 = "4.4.0", x86_64 = "4.2.0", NULL)
})

#' Whether 'version' is older than 'minimum' (an x.y.0 release), comparing
#' major.minor only, so "4.2" isn't taken as older than "4.2.0". A version
#' that isn't a number (e.g. "release") is left for rig to judge.
.rs.addFunction("rig.olderThan", function(version, minimum)
{
   parsed <- .rs.tryCatch(package_version(version))
   if (is.null(minimum) || inherits(parsed, "error"))
      return(FALSE)

   have <- c(unlist(parsed), 0L)[1:2]
   need <- unlist(package_version(minimum))[1:2]
   have[[1L]] < need[[1L]] || (have[[1L]] == need[[1L]] && have[[2L]] < need[[2L]])
})

#' Ask rig, for each build of R this machine runs (native first; "" where
#' there's no choice), whether it has an installer for the given version.
#' A version older than the build's minimum here is "unavailable" without
#' asking. Returns a list of each build and its status from .rs.rig.resolve().
.rs.addFunction("rig.checkRVersion", function(version,
                                              architectures = .rs.rig.installArchitectures(),
                                              rig = .rs.rig.find(),
                                              resolve = .rs.rig.resolve,
                                              minimum = .rs.rig.minimumRVersion)
{
   if (length(architectures) == 0L)
      architectures <- ""

   lapply(architectures, function(architecture) {
      status <- if (.rs.rig.olderThan(version, minimum(architecture)))
         "unavailable"
      else
         resolve(version, architecture, rig)

      list(
         architecture = .rs.scalar(architecture),
         status       = .rs.scalar(status)
      )
   })
})

#' Whether an installation of R runs as itself when it isn't the default.
#' Every version in the macOS R framework comes with a launcher script (and
#' other files) naming the framework's shared Resources directory, which
#' follows whichever version is the framework's current one: launching such
#' a version, or any R process it starts, runs the current version instead.
#' rig makes a version "orthogonal" by rewriting those paths to its own
#' directory (see 'rig system make-orthogonal'); the launcher script tells
#' whether that happened. The current version itself is what the shared
#' paths resolve to, so it runs as itself as it is. Other installations are
#' always orthogonal.
.rs.addFunction("rInstallations.isOrthogonal", function(home)
{
   if (!grepl("/R[.]framework/Versions/[^/]+/Resources$", home))
      return(TRUE)

   if (.rs.rInstallations.isCurrentFrameworkVersion(home))
      return(TRUE)

   launcher <- .rs.tryCatch(readLines(file.path(home, "bin", "R"), warn = FALSE))
   if (inherits(launcher, "error"))
      return(TRUE)

   !any(grepl("R.framework/Resources", launcher, fixed = TRUE))
})

#' Whether a macOS framework version, given by its home, is the one the
#' framework's 'Current' link points to.
.rs.addFunction("rInstallations.isCurrentFrameworkVersion", function(home)
{
   dir <- dirname(home)
   current <- file.path(dirname(dir), "Current")
   if (!file.exists(current))
      return(FALSE)

   identical(
      normalizePath(current, winslash = "/", mustWork = FALSE),
      normalizePath(dir, winslash = "/", mustWork = FALSE)
   )
})

#' The R installations to offer when choosing the version of R RStudio
#' uses: those this build of RStudio supports, newest first, as a list of
#' rows. 'current' marks the one in use, which is offered even when it was
#' found nowhere else (e.g. an R the user browsed to). 'emulated' marks an
#' installation that would not run natively here (an x86_64 R on an Apple
#' silicon Mac or on ARM64 Windows), and 'orthogonal' is as for
#' findInstalledRVersion().
#'
#' @param minimum The oldest version of R this build of RStudio supports.
#' @param installed The R installations, as from rInstallations.list().
#' @param current The home of the R in use.
#' @param architecture The architecture native here, when that is a choice.
#' @param arch The R_ARCH of the R in use (see rInstallations.isCurrent()).
.rs.addFunction("rInstallations.forChooser", function(minimum,
                                                       installed = .rs.rInstallations.cached(refresh = TRUE),
                                                       current = R.home(),
                                                       architecture = .rs.rInstallations.preferredArchitecture(),
                                                       arch = Sys.getenv("R_ARCH"))
{
   # an installation rig reports without a home is located through its binary
   missingHome <- !nzchar(installed$home)
   installed$home[missingHome] <- vapply(installed$binary[missingHome], .rs.rig.rHome, character(1), USE.NAMES = FALSE)

   isCurrent <- vapply(seq_len(nrow(installed)), function(i) {
      .rs.rInstallations.isCurrent(installed$binary[[i]], installed$home[[i]], current, arch)
   }, logical(1))

   if (!any(isCurrent))
   {
      version <- .rs.rInstallations.versionFromHome(current)
      if (!nzchar(version))
         version <- as.character(getRversion())

      binary <- if (.rs.platform.isWindows && nzchar(arch))
         file.path(current, "bin", sub("^/", "", arch), "R.exe")
      else
         file.path(current, "bin", if (.rs.platform.isWindows) "R.exe" else "R")
      row <- data.frame(
         version = version,
         path    = current,
         binary  = binary,
         home    = current,
         stringsAsFactors = FALSE
      )

      installed <- rbind(row, installed)
      isCurrent <- c(TRUE, isCurrent)
   }

   supported <- vapply(installed$version, .rs.rVersionSupported, logical(1), minimum = minimum, USE.NAMES = FALSE)
   installed <- installed[supported, , drop = FALSE]
   isCurrent <- isCurrent[supported]

   versions <- lapply(installed$version, package_version)
   newest <- order(do.call(c, versions), decreasing = TRUE)

   lapply(newest, function(i) {
      .rs.rInstallations.chooserEntry(as.list(installed[i, ]), isCurrent[[i]], architecture)
   })
})

#' Whether the R executable 'binary' of the installation at 'home' runs the
#' R in use, whose home is 'current'. On Windows an installation can hold a
#' 64-bit and a 32-bit R ('bin/x64' and 'bin/i386'), told apart by 'arch'
#' (the R_ARCH of the R in use); 'bin/R.exe' runs the 64-bit one.
.rs.addFunction("rInstallations.isCurrent", function(binary,
                                                     home,
                                                     current = R.home(),
                                                     arch = Sys.getenv("R_ARCH"))
{
   if (!nzchar(home))
      return(FALSE)

   sameHome <- identical(
      normalizePath(home, winslash = "/", mustWork = FALSE),
      normalizePath(current, winslash = "/", mustWork = FALSE)
   )
   if (!sameHome)
      return(FALSE)

   binaryArch <- basename(dirname(binary))
   if (!binaryArch %in% c("x64", "i386"))
      return(!identical(arch, "/i386"))

   identical(arch, paste0("/", binaryArch))
})

#' An R installation (a row of rInstallations.list()) as
#' rInstallations.forChooser() lists it.
.rs.addFunction("rInstallations.chooserEntry", function(installation, current, architecture)
{
   home <- installation$home
   architectures <- if (is.null(architecture)) character() else .rs.rInstallations.architectures(home)
   list(
      version    = .rs.scalar(installation$version),
      path       = .rs.scalar(installation$path),
      binary     = .rs.scalar(installation$binary),
      home       = .rs.scalar(home),
      current    = .rs.scalar(current),
      orthogonal = .rs.scalar(.rs.rInstallations.isOrthogonal(home)),
      emulated   = .rs.scalar(length(architectures) > 0L && !(architecture %in% architectures))
   )
})

#' The R installation the given R executable launches (one the user browsed
#' to, say), as rInstallations.forChooser() lists them, with whether this
#' build of RStudio supports it ('supported'); NULL when it isn't the
#' executable of an R installation.
.rs.addFunction("rInstallations.describe", function(binary,
                                                    minimum,
                                                    current = R.home(),
                                                    architecture = .rs.rInstallations.preferredArchitecture())
{
   # only an executable can be R, and of a macOS framework version only its
   # launcher: any other file in it (Rscript, say) would otherwise pass for
   # that version, as its home is taken from the path (see rig.rHome)
   if (!file.exists(binary) || dir.exists(binary))
      return(NULL)
   if (!.rs.platform.isWindows && file.access(binary, 1L) != 0L)
      return(NULL)
   if (grepl("/R[.]framework/Versions/", binary) && !grepl("/R[.]framework/Versions/[^/]+/Resources/bin/R$", binary))
      return(NULL)

   home <- .rs.rig.rHome(binary)
   if (!.rs.rInstallations.isHome(home))
      return(NULL)

   version <- .rs.rInstallations.versionFromHome(home)
   if (!nzchar(version))
      return(NULL)

   isCurrent <- .rs.rInstallations.isCurrent(binary, home, current)

   installation <- list(version = version, path = home, binary = binary, home = home)
   entry <- .rs.rInstallations.chooserEntry(installation, isCurrent, architecture)
   entry$supported <- .rs.scalar(.rs.rVersionSupported(version, minimum))
   entry
})

#' Find an installed R matching the requested version. Versions sharing the
#' requested major.minor are considered a match; an exact match is preferred,
#' then the newest patch release. A build for the preferred architecture is
#' chosen over others. Returns NULL when nothing matches. The installations
#' are listed afresh unless 'refresh' is FALSE, when the list from an
#' earlier lookup this session is reused.
.rs.addFunction("findInstalledRVersion", function(version,
                                                  installed = .rs.rInstallations.cached(refresh),
                                                  architecture = .rs.rInstallations.preferredArchitecture(),
                                                  refresh = TRUE)
{
   if (nrow(installed) == 0L)
      return(NULL)

   requested <- .rs.tryCatch(package_version(version))
   if (inherits(requested, "error"))
      return(NULL)

   candidates <- installed[.rs.rVersionMatches(version, installed$version), , drop = FALSE]
   if (nrow(candidates) == 0L)
      return(NULL)

   # an emulated R would need an emulated session as well
   if (!is.null(architecture))
   {
      native <- vapply(candidates$home, function(home) {
         architecture %in% .rs.rInstallations.architectures(home)
      }, logical(1), USE.NAMES = FALSE)

      if (any(native))
         candidates <- candidates[native, , drop = FALSE]
   }

   exact <- candidates[candidates$version == as.character(requested), , drop = FALSE]
   match <- if (nrow(exact) > 0L)
      exact[1L, ]
   else
      candidates[order(package_version(candidates$version), decreasing = TRUE)[1L], ]

   match <- as.list(match)
   if (!nzchar(match$home))
      match$home <- .rs.rig.rHome(match$binary)

   match$orthogonal <- .rs.rInstallations.isOrthogonal(match$home)

   lapply(match, .rs.scalar)
})

#' The home directory of the R installation with the given binary.
#'
#' @param binary The R executable.
#' @param windows Whether it is a Windows executable.
.rs.addFunction("rig.rHome", function(binary, windows = .rs.platform.isWindows)
{
   # the launcher script of a macOS framework install reports the
   # framework's current default version rather than its own, so derive the
   # home from the path instead of asking
   framework <- regmatches(binary, regexpr(".*/R[.]framework/Versions/[^/]+/Resources", binary))
   if (length(framework) == 1L)
      return(framework)

   if (!file.exists(binary))
      return("")

   # Windows' Rterm.exe and Rgui.exe (in bin/x64 or bin/i386, or in bin itself
   # for an ARM64 R; the executable the desktop keeps) don't take R's
   # subcommands: asked for RHOME, they
   # start R instead. Their home is the directory holding 'bin'.
   if (windows && tolower(basename(binary)) %in% c("rterm.exe", "rgui.exe"))
   {
      bin <- dirname(binary)
      if (tolower(basename(bin)) %in% c("x64", "i386"))
         bin <- dirname(bin)
      return(dirname(bin))
   }

   # bounded: the binary may be any executable the user browsed to
   home <- .rs.tryCatch(suppressWarnings(system2(binary, "RHOME", stdout = TRUE, stderr = FALSE, timeout = 10)))
   if (inherits(home, "error"))
      return("")

   status <- attr(home, "status", exact = TRUE)
   if (!is.null(status) || length(home) == 0L)
      return("")

   home[[length(home)]]
})

#' Whether a string is an R version number (major.minor, optionally with a
#' patch level). Versions come from project files, so anything else is
#' ignored rather than shown to the user.
.rs.addFunction("rVersionIsValid", function(version)
{
   is.character(version) &&
      length(version) == 1L &&
      !is.na(version) &&
      grepl("^[0-9]+[.][0-9]+([.][0-9]+)?$", version)
})

#' Whether each of 'versions' shares the major.minor of 'version'.
.rs.addFunction("rVersionMatches", function(version, versions)
{
   requested <- .rs.tryCatch(package_version(version))
   if (inherits(requested, "error"))
      return(rep.int(FALSE, length(versions)))

   vapply(versions, function(candidate) {
      candidate <- .rs.tryCatch(package_version(candidate))
      if (inherits(candidate, "error"))
         return(FALSE)

      requested[[c(1L, 1L)]] == candidate[[c(1L, 1L)]] &&
         requested[[c(1L, 2L)]] == candidate[[c(1L, 2L)]]
   }, FUN.VALUE = logical(1), USE.NAMES = FALSE)
})

#' Whether this build of RStudio can run the given version of R. Only the
#' minimum is enforced: newer versions than RStudio was tested with still
#' run (the session merely logs a warning).
.rs.addFunction("rVersionSupported", function(version, minimum)
{
   parsed <- .rs.tryCatch(package_version(version))
   !inherits(parsed, "error") && parsed >= package_version(minimum)
})
