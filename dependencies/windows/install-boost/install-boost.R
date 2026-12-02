
BOOST_VERSION <- Sys.getenv("BOOST_VERSION", unset = "1.91.0")
MSVC_TOOLSET_VERSION <- "145"

# derive the b2 toolset from the MSVC toolset version (e.g. 145 => msvc-14.5),
# unless explicitly overridden in the environment
BOOST_TOOLSET_DEFAULT <- paste0(
   "msvc-",
   substring(MSVC_TOOLSET_VERSION, 1L, 2L),
   ".",
   substring(MSVC_TOOLSET_VERSION, 3L)
)
BOOST_TOOLSET <- Sys.getenv("BOOST_TOOLSET", unset = BOOST_TOOLSET_DEFAULT)

argument <- function(index, default) {
   args <- commandArgs(TRUE)
   if (length(args) < index)
      default
   else
      args[[index]]
}

# parse some command line arguments
args <- as.list(commandArgs(TRUE))
variant <- argument(1, "debug")
link    <- argument(2, "static")

# some laziness to ensure we move to the 'install-boost' folder
if (file.exists("rstudio.Rproj"))
   setwd("dependencies/windows/install-boost")

source("../tools.R")
owd <- getwd()

section("Building Boost %s [msvc%s-%s-%s]", BOOST_VERSION, MSVC_TOOLSET_VERSION, variant, link)

# initialize log directory (for when things go wrong)
dir.create("logs", showWarnings = FALSE)
options(log.dir = normalizePath("logs"))

# put RStudio tools on PATH
PATH$prepend("../tools")

# initialize variables
boost_name <- sprintf("boost_%s.7z", chartr(".", "_", BOOST_VERSION))
boost_url <- sprintf("https://s3.amazonaws.com/rstudio-buildtools/Boost/%s", boost_name)
output_name <- sprintf("boost-%s-win-msvc%s-%s-%s.zip", BOOST_VERSION, MSVC_TOOLSET_VERSION, variant, link)
# install-dependencies.cmd has Boost installed where SOCI and the build look for
# it (WINDOWS_INSTALL_DIR, under RSTUDIO_TOOLS_ROOT); otherwise beside these scripts
output_dir <- Sys.getenv("WINDOWS_INSTALL_DIR", unset = file.path(owd, ".."))
output_dir <- normalizePath(output_dir, winslash = "/")
output_file <- file.path(output_dir, output_name)
install_dir <- file.path(output_dir, tools::file_path_sans_ext(output_name))

# create the directory Boost is installed into. An x64 run starts it afresh, so the
# x64 archive never holds ARM64 Boost; an ARM64 run keeps the x64 and 32-bit
# folders beside its own (build() clears the folder it builds into)
if (!identical(Sys.getenv("BOOST_ARCH"), "arm64"))
   unlink(install_dir, recursive = TRUE)
dir.create(install_dir, recursive = TRUE, showWarnings = FALSE)
install_dir <- normalizePath(install_dir)

# construct paths of interest
boost_filename <- basename(boost_url)
boost_dirname <- tools::file_path_sans_ext(boost_filename)
boost_archive <- boost_filename

if (!file.exists(boost_dirname)) {

   # download boost if we don't have it
   if (!file.exists(boost_archive)) {
      section("Downloading Boost")
      download(boost_url, destfile = boost_archive)
      if (!file.exists(boost_archive))
         fatal("Failed to download '%s'", boost_archive)
   }

   # extract boost (be patient, this will take a while)
   progress("Extracting archive -- please wait a moment...")
   progress("Feel free to get up and grab a coffee.")
   exec("7z.exe", "x -mmt4", boost_filename)

}

# double-check that we generated the boost folder
if (!file.exists(boost_dirname))
   fatal("'%s' doesn't exist (download / extract failed?)", boost_dirname)

# enter boost folder
enter(boost_dirname)

# TODO: Boost has trouble finding the vcvarsall.bat script for some reason?
# We set this environment variable here to help it find the tools.
if (is.na(Sys.getenv("B2_TOOLSET_ROOT", unset = NA))) {
   vcVarsAll <- normalizePath(Sys.which("vcvarsall.bat"), winslash = "/")
   if (nzchar(vcVarsAll)) {
      toolsetRoot <- gsub("VC/.*", "VC/", vcVarsAll)
      Sys.setenv(B2_TOOLSET_ROOT = toolsetRoot)
   }
}

# use rstudio_boost for namespaces
section("Patching Boost namespaces")
source("../../../tools/use-rstudio-boost-namespace.R")

# bootstrap the project
section("Bootstrapping boost")
run("bootstrap.bat", paste0("vc", MSVC_TOOLSET_VERSION))

# construct common arguments for the 32-bit, 64-bit and ARM64 Boost builds
build <- function(bitness, arch = NULL, folder = sprintf("boost%s", bitness)) {

   buildroot <- "C:/rstudio-tools/boost"
   buildname <- tools::file_path_sans_ext(output_name)
   builddir <- file.path(buildroot, buildname)

   unlink(builddir, recursive = TRUE)
   dir.create(builddir, recursive = TRUE, showWarnings = FALSE)
   builddir <- utils::shortPathName(builddir)

   prefix <- file.path(install_dir, folder, fsep = "/")
   unlink(prefix, recursive = TRUE)
   dir.create(prefix, recursive = TRUE, showWarnings = FALSE)
   prefix <- utils::shortPathName(prefix)

   args <- paste(
      "-q",
      "--with-atomic",
      "--with-chrono",
      "--with-date_time",
      "--with-filesystem",
      "--with-iostreams",
      "--with-program_options",
      "--with-random",
      "--with-regex",
      "--with-thread",
      "--with-url",
      "--abbreviate-paths",
      sprintf("--build-dir=%s", builddir),
      sprintf("--prefix=%s", prefix),
      sprintf("address-model=%s", bitness),
      if (!is.null(arch)) sprintf("architecture=%s", arch),
      sprintf("toolset=%s", BOOST_TOOLSET),
      sprintf("variant=%s", variant),
      sprintf("link=%s", link),
      "runtime-link=shared",
      "threading=multi",
      "define=BOOST_USE_WINDOWS_H",
      "define=NOMINMAX",
      "install"
   )
   
   exec("b2", args, output = TRUE)
   
   
}

if (identical(Sys.getenv("BOOST_ARCH"), "arm64")) {

   # build ARM64 Boost only; there is no 32bit ARM build
   section("Building Boost ARM64")
   build(bitness = "64", arch = "arm", folder = "boostarm64")

} else {

   # build 32bit Boost
   section("Building Boost 32bit")
   build(bitness = "32")

   # build 64bit Boost
   section("Building Boost 64bit")
   build(bitness = "64")

}
# rejoice
progress("Boost built successfully!")
