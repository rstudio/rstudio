
# some laziness to ensure we move to the 'install-soci' folder
if (file.exists("rstudio.Rproj"))
   setwd("dependencies/windows/install-soci")

SOCI_VERSION         <- Sys.getenv("SOCI_VERSION", unset = "4.0.3")
BOOST_VERSION        <- Sys.getenv("BOOST_VERSION", unset = "1.91.0")
MSVC_TOOLSET_VERSION <- "145"
CMAKE_GENERATOR      <- Sys.getenv("CMAKE_GENERATOR", unset = "Visual Studio 18 2026")

# the source-tree folder containing this script and its helpers
script_dir <- getwd()
source("../tools.R")
section("Building SOCI %s", SOCI_VERSION)

# put RStudio tools on PATH (resolve now; the working directory may change)
PATH$prepend(normalizePath("../tools"))

# build into RSTUDIO_TOOLS_ROOT when set (see install-dependencies.cmd), so
# that build artifacts land outside the source tree; otherwise, build within
# the source tree as before
tools_root <- Sys.getenv("RSTUDIO_TOOLS_ROOT", unset = "")
if (nzchar(tools_root)) {
   install_dir <- file.path(tools_root, "dependencies/windows/install-soci")
   dir.create(install_dir, recursive = TRUE, showWarnings = FALSE)
   setwd(install_dir)
}

owd <- getwd()

# initialize log directory (for when things go wrong)
unlink("logs", recursive = TRUE)
dir.create("logs")
options(log.dir = normalizePath("logs"))

# initialize variables
output_dir <- normalizePath("..", winslash = "/")

soci_base_name <- paste0("soci-", SOCI_VERSION)
soci_tar <- paste0(soci_base_name, ".tar")
soci_archive <- paste0(soci_tar, ".gz")
soci_url <- paste0("https://rstudio-buildtools.s3.amazonaws.com/soci-", SOCI_VERSION, ".tar.gz")
soci_dir <- file.path(owd, soci_base_name)
soci_install_name <- sprintf("soci-msvc%s-%s", MSVC_TOOLSET_VERSION, SOCI_VERSION)
soci_install_dir <- file.path(owd, soci_install_name)
soci_build_dir <- file.path(soci_install_dir, "build")

sqlite_dir <- file.path(owd, "sqlite")
sqlite_header_zip_url <- "https://sqlite.org/2020/sqlite-amalgamation-3310100.zip"
sqlite_header_zip <- file.path(sqlite_dir, "sqlite-header.zip")
sqlite_header_dir <- file.path(sqlite_dir, "sqlite-amalgamation-3310100")

downloadAndUnzip <- function(outputFile, extractDir, url) {

   # download zip if we don't already have it
   if (!file.exists(outputFile)) {
      section("Downloading '%s' from '%s'", outputFile, url)
	  download(url, destfile = outputFile)
	  if (!file.exists(outputFile))
	     fatal("Failed to download '%s'", outputFile)
   }

   # extract zip file
   progress("Extracting zip file '%s'", outputFile)
   unzip(outputFile, exdir = extractDir)
}

soci_arm64 <- identical(Sys.getenv("SOCI_ARCH"), "arm64")
soci_check_arch <- if (soci_arm64) "arm64" else "x64"
soci_core_lib <- file.path(soci_build_dir, soci_check_arch, "lib/Release/libsoci_core_4_0.lib")
# the build links SQLite's libraries too, which a failed SQLite build leaves out
sqlite_libs <- file.path(sqlite_dir, sprintf("sqlite3-%s-%s.lib", c("debug", "release"), soci_check_arch))
if (file.exists(soci_core_lib) && all(file.exists(sqlite_libs))) {
   progress("SOCI is already installed; nothing to do.")
   if (!interactive()) quit()
}

# remove Rtools from the path, as it can confuse cmake and cause it
# to find standard library headers in the wrong location
path <- strsplit(Sys.getenv("PATH"), ";", fixed = TRUE)[[1L]]
path <- grep("C:\\\\(?:rtools|rbuildtools)", path, value = TRUE, invert = TRUE, ignore.case = TRUE)
Sys.setenv(PATH = paste(path, collapse = ";"))


# download and install sqlite source
dir.create(sqlite_dir, recursive = TRUE, showWarnings = FALSE)
downloadAndUnzip(sqlite_header_zip, sqlite_dir, sqlite_header_zip_url)

# build SQLite static library (the script lives in the source tree; its
# artifacts are placed relative to the current working directory)
run(shQuote(normalizePath(file.path(script_dir, "build-sqlite.cmd"))))

# download and extract unless an earlier run already left the sources in place
if (!file.exists(soci_base_name) && !file.exists(soci_install_dir)) {
   section("Downloading SOCI sources")
   download(soci_url, destfile = soci_archive)
   section("Unzipping SOCI sources")
   exec("7z.exe", "-aoa", "e", soci_archive)
   exec("7z.exe", "-aoa", "x", soci_tar)
}

# move extracted directory
if (file.exists(soci_dir))
   file.rename(soci_dir, soci_install_dir)
setwd(soci_install_dir)

# create build directories, clearing only the architectures being built so an
# ARM64 build keeps the x64 and x86 ones beside it
dir.create("build", showWarnings = FALSE, recursive = TRUE)
unlink(file.path("build", if (soci_arm64) "arm64" else c("x86", "x64")), recursive = TRUE)
setwd("build")

build <- function(arch, config) {

   # compute architecture
   winarch <- switch(arch, x86 = "Win32", arm64 = "ARM64", "x64")

   # build cmake arguments
   boost_arch <- switch(arch, x86 = "boost32", arm64 = "boostarm64", "boost64")
   boost_name <- sprintf("boost-%s-win-msvc%s-%s-static", BOOST_VERSION, MSVC_TOOLSET_VERSION, tolower(config))
   boost_root <- file.path(output_dir, boost_name, boost_arch)

   # SOCI's Boost lookup is optional and quiet: on a miss it would build
   # without Boost, or against some other Boost, and not say so
   boost_cmake_dir <- file.path(boost_root, "lib/cmake", paste0("Boost-", BOOST_VERSION))
   if (!file.exists(file.path(boost_cmake_dir, "BoostConfig.cmake")))
      fatal("Boost CMake package not found at '%s'; run install-boost first", boost_cmake_dir)

   sqlite_library_name <- sprintf("sqlite3-%s-%s.lib", tolower(config), arch)
   sqlite_library_path <- file.path(sqlite_dir, sqlite_library_name)

   # put together intro big string; Boost_DIR points SOCI's find_package(Boost)
   # straight at the BoostConfig.cmake in our Boost prebuilts, and CMP0167
   # keeps it off CMake's deprecated FindBoost module (CMake 3.30+).
   # Debug and Release share a build directory, so also drop the Boost
   # component packages (boost_headers_DIR, ...) cached by the other one:
   # CMake would otherwise keep using them
   args <- interpolate('
      -G "{CMAKE_GENERATOR}"
      -A {winarch}
      -DCMAKE_VERBOSE_MAKEFILE=ON
      -DCMAKE_POLICY_DEFAULT_CMP0167=NEW
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5
      -DCMAKE_CXX_FLAGS="/FS /EHsc"
      -U "boost_*_DIR"
      -DBoost_DIR="{boost_cmake_dir}"
      -DBoost_USE_STATIC_LIBS=ON
      -DSOCI_TESTS=OFF
      -DSOCI_SHARED=OFF
      -DWITH_POSTGRESQL=OFF
      -DWITH_SQLITE3=ON
      -DSQLITE3_INCLUDE_DIR="{sqlite_header_dir}"
      -DSQLITE3_LIBRARY="{sqlite_library_path}"
      ../..
   ')

   args <- gsub("\\s+", " ", args, perl = TRUE)

   # move to build directory
   dir.create(arch, showWarnings = FALSE)
   owd <- setwd(arch)
   on.exit(setwd(owd), add = TRUE)

   progress(sprintf("Configuring SOCI [%s-%s]", arch, config))
   run("cmake", args)

   progress(sprintf("Building SOCI [%s-%s]", arch, config))
   run("cmake --build . --config", config)

}

if (soci_arm64) {

   build("arm64", "Debug")
   build("arm64", "Release")

} else {

   build("x86", "Debug")
   build("x86", "Release")

   build("x64", "Debug")
   build("x64", "Release")

}
