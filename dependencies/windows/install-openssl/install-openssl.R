
# in case we're invoked from the root of the project
if (file.exists("dependencies/windows/install-openssl"))
   setwd("dependencies/windows/install-openssl")

OWD <- getwd()

# WINDOWS_INSTALL_DIR, when set, is where the build looks for OpenSSL
# (under RSTUDIO_TOOLS_ROOT); otherwise beside these scripts
DEST <- Sys.getenv("WINDOWS_INSTALL_DIR", unset = file.path(OWD, ".."))

URL <- "https://www.openssl.org/source/openssl-3.5.10.tar.gz"
NAME <- sub(".tar.gz$", "", basename(URL))

source("../tools.R")
dir.create("logs", showWarnings = FALSE)
options(log.dir = normalizePath("logs", winslash = "/"))

PATH$prepend("../tools")

# download and extract
if (!file.exists(basename(URL))) {
   section("Downloading OpenSSL")
   download.file(URL, destfile = basename(URL))
}

section("Extracting OpenSSL")
unlink(NAME, recursive = TRUE)
untar(basename(URL))

xcopy <- function(src, dst) {
   fmt <- "xcopy %s %s /E /I /Y /S"
   cmd <- sprintf(fmt, src, dst)
   exec("cmd.exe", "/C", shQuote(cmd))
}

# The debug libraries are only linked into Debug builds of RStudio, which are
# never shipped, and their tests take several times longer to run than the
# release ones. So they are built without running their tests, unless the
# OPENSSL_TEST_DEBUG environment variable is set to 1; worth doing when moving
# to a new OpenSSL release series or a new compiler.
TEST_DEBUG <- identical(Sys.getenv("OPENSSL_TEST_DEBUG"), "1")

ARM64 <- identical(Sys.getenv("OPENSSL_ARCH"), "arm64")

# native compiler on an ARM64 machine; elsewhere (or with RSTUDIO_ARM64_CROSS=1)
# the x64-hosted cross compiler, as in make-install-winarm64.bat
arm64_native <- function() {
   arch <- toupper(c(Sys.getenv("PROCESSOR_ARCHITECTURE"), Sys.getenv("PROCESSOR_ARCHITEW6432")))
   "ARM64" %in% arch && !identical(Sys.getenv("RSTUDIO_ARM64_CROSS"), "1")
}

# One row per configuration: the vcvarsall.bat architecture, whether to run the
# tests, and the target and flag that build-openssl.cmd passes on to Configure.
CONFIGS <- if (ARM64) {
   # cross-compiled tests can't run on the build machine
   native <- arm64_native()
   data.frame(
      name      = c("debug-arm64", "release-arm64"),
      arch      = if (native) "arm64" else "x64_arm64",
      test      = c(TEST_DEBUG && native, native),
      configure = c("debug-VC-WIN64-ARM -d", "VC-WIN64-ARM")
   )
} else {
   data.frame(
      name      = c("debug-32", "debug-64", "release-32", "release-64"),
      arch      = c("x86", "amd64", "x86", "amd64"),
      test      = c(TEST_DEBUG, TEST_DEBUG, TRUE, TRUE),
      configure = c("debug-VC-WIN32 -d", "debug-VC-WIN64A -d", "VC-WIN32", "VC-WIN64A")
   )
}
CONFIGS$dir <- sprintf("build-%s-%s", NAME, CONFIGS$name)
CONFIGS$log <- file.path(getOption("log.dir"), sprintf("build-%s.txt", CONFIGS$name))
CONFIGS$status <- file.path(CONFIGS$dir, "build-status.txt")

section("Preparing build trees")
for (dir in CONFIGS$dir) {
   unlink(dir, recursive = TRUE)
   xcopy(NAME, dir)
}

# nmake compiles one file at a time, and the test suite takes about as long
# to run as the libraries take to build. So build the configurations side by
# side, and have each run its tests in parallel (HARNESS_JOBS is OpenSSL's
# setting for that), sharing the machine's cores between those that run them.
jobs <- max(1L, parallel::detectCores() %/% sum(CONFIGS$test), na.rm = TRUE)
Sys.setenv(HARNESS_JOBS = jobs)

section("Building OpenSSL (%i configurations in parallel)", nrow(CONFIGS))
script <- normalizePath("build-openssl.cmd")
started <- Sys.time()
for (i in seq_len(nrow(CONFIGS))) {

   config <- CONFIGS[i, ]
   test <- if (config$test) "test" else "notest"
   fmt <- "Building %s (%s); output in %s"
   progress(fmt, config$name, test, shQuote(config$log))

   # Started without waiting, and not only for the parallelism: when it waits,
   # system2() also waits for every process the command leaves behind, and
   # cl.exe leaves a telemetry process (vctip.exe) running for minutes.
   owd <- setwd(config$dir)
   system2(
      command = "cmd.exe",
      args    = c("/C", shQuote(script), config$arch, test, config$configure),
      stdout  = config$log,
      stderr  = config$log,
      wait    = FALSE
   )
   setwd(owd)

}

status <- rep(NA_integer_, nrow(CONFIGS))
while (anyNA(status)) {

   Sys.sleep(5)

   for (i in which(is.na(status))) {

      # the status file exists for a moment before its contents do
      contents <- character()
      if (file.exists(CONFIGS$status[[i]]))
         contents <- readLines(CONFIGS$status[[i]], warn = FALSE)

      if (length(contents) == 0L)
         next

      status[[i]] <- as.integer(contents[[1L]])
      elapsed <- difftime(Sys.time(), started, units = "mins")
      fmt <- "Finished %s after %.0f minutes [exit code %i]"
      progress(fmt, CONFIGS$name[[i]], as.numeric(elapsed), status[[i]])

   }

}

failed <- which(status != 0L)
for (i in failed) {
   printf("\nThe build of %s failed; the end of its output:\n\n", CONFIGS$name[[i]])
   writeLines(tail(readLines(CONFIGS$log[[i]], warn = FALSE), n = 50L))
}

if (length(failed)) {
   fmt <- "failed to build %s; see the output in %s"
   fatal(fmt, paste(CONFIGS$name[failed], collapse = ", "), shQuote(getOption("log.dir")))
}

section("Building redistributible")
unlink("dist", recursive = TRUE)
dir.create(file.path("dist", NAME), recursive = TRUE)
# only this run's build folders: an x64 run leaves the ARM64 ones alone
dirs <- list.files(pattern = sprintf("^build-%s-", NAME))
dirs <- dirs[grepl("-arm64$", dirs) == ARM64]
lapply(dirs, function(dir) {
   # DESTDIR staging mirrors the default install path, whose folder name comes
   # from the build machine's ProgramW6432 / ProgramFiles(x86), so find it
   # rather than guess it; it has spaces, so move it with R, not xcopy
   src <- Sys.glob(file.path(dir, "build", "*", "OpenSSL"))
   if (length(src) != 1L)
      fatal("expected one staged OpenSSL install under %s; found %i",
            shQuote(file.path(dir, "build")), length(src))
   dst <- file.path("dist", NAME, sub("^build-", "", dir))
   if (!file.rename(src, dst))
      fatal("failed to move %s to %s", shQuote(src), shQuote(dst))
   unlink(file.path(dst, "bin"), recursive = TRUE)
})

setwd("dist")
zipfile <- sprintf("%s%s.zip", NAME, if (ARM64) "-arm64" else "")
zip(zipfile = zipfile, files = NAME, extras = "-q")

install <- function(name) {
   target <- file.path(DEST, name)
   unlink(target, recursive = TRUE)
   if (file.exists(target))
      fatal("failed to remove %s; close anything using it and re-run", shQuote(target))
   if (!file.rename(name, target))
      fatal("failed to move %s to %s", shQuote(name), shQuote(target))
}

# replace only this run's folders, keeping the other architecture's beside them
dir.create(file.path(DEST, NAME), recursive = TRUE, showWarnings = FALSE)
for (sub in list.files(NAME))
   install(file.path(NAME, sub))
install(zipfile)

setwd("..")
