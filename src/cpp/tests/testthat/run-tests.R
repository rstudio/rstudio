library(testthat)

runTests <- function(testDir = NULL, outputDir = NULL, filter = NULL, junitFile = NULL) {

   options(rstudio.tests.running = TRUE)
   on.exit(options(rstudio.tests.running = FALSE), add = TRUE)

   # Disable ANSI escape codes in CI environments so that test output is plain
   # text in build logs. The rstudio-tests launcher establishes NO_COLOR before
   # rsession starts; do not mutate the process environment here because worker
   # threads may be running.
   if (nzchar(Sys.getenv("JENKINS_URL")) || nzchar(Sys.getenv("CI")))
   {
      options(cli.num_colors = 1)
   }

   "%||%" <- function(x, y) if (is.null(x)) y else x

   # print R information
   writeLines("# R version ----")
   print(R.version)
   writeLines("")

   # print out system information
   writeLines("# System information ----")
   info <- as.list(Sys.info())
   str(info)
   writeLines("")
   
   # print locale information
   writeLines("# Locale ----")
   writeLines(Sys.getlocale())
   writeLines("")

   # print library paths
   writeLines("# Library paths ----")
   writeLines(paste("-", .libPaths(), collapse = "\n"))
   writeLines("")

   testDir   <- testDir   %||% Sys.getenv("TESTTHAT_TESTS_DIR",  unset = NA)
   outputDir <- outputDir %||% Sys.getenv("TESTTHAT_OUTPUT_DIR", unset = NA)
   filter    <- filter    %||% Sys.getenv("TESTTHAT_FILTER",     unset = "")
   junitFile <- junitFile %||% Sys.getenv("TESTTHAT_JUNIT_FILE", unset = "")

   # also record results as JUnit XML if asked to; JunitReporter needs xml2,
   # whose absence shouldn't fail the tests themselves
   reporter <- NULL
   if (nzchar(junitFile) && requireNamespace("xml2", quietly = TRUE))
   {
      # JunitReporter strips styling from messages, but not from the locations
      # it adds to them, where it garbles them
      op <- options(cli.num_colors = 1, cli.hyperlink = FALSE)
      on.exit(options(op), add = TRUE)

      reporter <- testthat::MultiReporter$new(reporters = list(
         testthat::ProgressReporter$new(),
         testthat::JunitReporter$new(file = junitFile)
      ))
   }

   # run tests; test_dir() itself errors when a file fails to parse or the
   # filter matches no file, so count that as a failure rather than leaving
   # no log behind for rstudio-tests to read
   results <- tryCatch(
      testthat::test_dir(
         path            = testDir,
         filter          = filter,
         reporter        = reporter,
         stop_on_failure = FALSE,
         stop_on_warning = FALSE
      ),
      error = function(cnd) {
         writeLines(paste("Error running tests:", conditionMessage(cnd)))
         NULL
      }
   )

   # count failing tests; a test that errors records it under 'error', not
   # 'failed', so count both (as testthat's own pass/fail check does)
   failures <- 1L
   if (!is.null(results))
   {
      df <- as.data.frame(results)
      failures <- sum(df$failed > 0 | df$error)
   }

   # write to file
   cat(failures, file = file.path(outputDir, "testthat-failures.log"))
   
}
