args <- commandArgs(TRUE)

# Put the path containing the C compiler on the PATH.
Sys.setenv(PATH = paste(dirname(args[1]), Sys.getenv("PATH"), sep = ";"))

# The folder whose DLLs get .lib files, and the machine they're for: this R's
# own, unless given (a cross-compiled build's R can't run here).
binDir <- if (length(args) >= 2L) args[2] else R.home("bin")
machine <- if (length(args) >= 3L) args[3] else if (nzchar(.Platform$r_arch)) .Platform$r_arch else toupper(sub("^aarch64$", "arm64", R.version$arch))

# Find R DLLs.
dlls <- list.files(binDir, pattern = "dll$", full.names = TRUE)

message("Generating .lib files for DLLs in ", binDir)

# Generate corresponding 'lib' file for each DLL.
for (dll in dlls) {
   
   # skip a DLL whose .lib an earlier run made; its .def is written before
   # lib.exe runs, so a .def alone doesn't mean the .lib was made
   if (file.exists(sub("dll$", "lib", dll)))
      next
   
   # Call it on R.dll to generate exports.
   command <- sprintf("dumpbin.exe /EXPORTS /NOLOGO %s", dll)
   message("> ", command)
   output <- system(paste(command), intern = TRUE)
   
   # Remove synonyms.
   output <- sub("=.*$", "", output)
   
   # Find start, end markers
   start <- grep("ordinal\\s+hint\\s+RVA\\s+name", output)
   end <- grep("^\\s*Summary\\s*$", output)
   contents <- output[start:(end - 1)]
   contents <- contents[nzchar(contents)]
   
   # Remove forwarded fields
   contents <- grep("forwarded to", contents, invert = TRUE, value = TRUE, fixed = TRUE)
   
   # parse into a table
   tbl <- read.table(text = contents, header = TRUE, stringsAsFactors = FALSE)
   exports <- tbl$name
   
   # sort and re-format exports
   exports <- sort(exports)
   exports <- c("EXPORTS", paste("\t", tbl$name, sep = ""))
   
   # Write the exports to a def file
   def <- sub("dll$", "def", dll)
   cat(exports, file = def, sep = "\n")
   
   # Call 'lib.exe' to generate the library file.
   outfile <- sub("dll$", "lib", dll)
   fmt <- "lib.exe /def:%s /out:%s /machine:%s"
   cmd <- sprintf(fmt, def, outfile, machine)
   system(cmd)
   
}
