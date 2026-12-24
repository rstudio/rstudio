# Utility Scripts

This folder contains scripts intended for use by engineers working on the RStudio IDE.

Use these with caution, and read the scripts before using them; they can definitely cause data loss.

## Unit test reports

`unit_test_report.py` renders unit test results as an HTML page. Name a folder in
`RSTUDIO_TEST_REPORTS_DIR` and the test runners record their results there:

    export RSTUDIO_TEST_REPORTS_DIR=/tmp/unit-test-reports
    ./build/src/cpp/rstudio-tests
    (cd src/gwt && ant unittest)
    scripts/unit_test_report.py "$RSTUDIO_TEST_REPORTS_DIR" /tmp/unit-test-report

Then open `/tmp/unit-test-report/index.html`. Each suite's console output is beside it,
and the page shows the end of it for a suite that crashed, hung or never ran.

Jenkins does this for pull requests and Linux builds, and publishes the page next to
the e2e reports (see `.github/e2e-reports/README.md`). The script's own tests run with
`python3 -m unittest discover scripts`.
