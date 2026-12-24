"""Tests of how the unit test runners leave results for unit_test_report.py."""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "src"


@unittest.skipIf(os.name == "nt", "these scripts are for Unix")
class RunnerTests(unittest.TestCase):
    """Runs a script that CMake generates, with stand-ins for what it runs."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.reports = self.dir / "unit test reports"
        self.reports.mkdir()

        # rstudio-tests runs more suites as root, and looks for core dumps all
        # over the system after a crash, to delete them
        self.stand_in("id", "echo 1000")
        self.stand_in("find", "")
        self.stand_in("coredumpctl", "")

    def stand_in(self, path, commands):
        file = self.dir / path
        file.parent.mkdir(exist_ok=True)
        file.write_text(f"#!/bin/bash\n{commands}\n")
        file.chmod(0o755)

    def run_template(self, template, *args, reporting=True):
        # '.' for every path, as rstudio-tests doesn't support spaces in those
        script = self.dir / "script"
        script.write_text(re.sub(r"@\w+@", ".", (SOURCE / template).read_text()))
        return subprocess.run(
            ["bash", str(script), *args],
            cwd=self.dir,
            env={
                **os.environ,
                "PATH": f"{self.dir}{os.pathsep}{os.environ['PATH']}",
                "TMPDIR": str(self.dir),
                "RSTUDIO_TEST_REPORTS_DIR": str(self.reports) if reporting else "",
                # rstudio-tests' own, to not start itself again for want of a terminal
                "RSTUDIO_TESTS_UNDER_SCRIPT": "1",
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            universal_newlines=True,
            timeout=30,
        )

    def report(self, name):
        return (self.reports / name).read_text()

    def reported(self):
        return sorted(file.name for file in self.reports.iterdir())


class RstudioTestsTests(RunnerTests):
    def run_core(self, commands, **kwargs):
        self.stand_in("core/rstudio-core-tests", commands)
        return self.run_template("cpp/rstudio-tests.in", "--scope", "core", **kwargs)

    def run_r(self, commands):
        self.stand_in("core/rstudio-core-tests", "")
        self.stand_in("session/rsession", commands)
        return self.run_template("cpp/rstudio-tests.in", "--scope", "r")

    def test_records_results_output_and_exit_code(self):
        result = self.run_core('echo hello; echo "<xml/>" > "${GTEST_OUTPUT#xml:}"; exit 3')
        self.assertEqual(result.returncode, 1)
        self.assertIn("hello", result.stdout)
        self.assertEqual(self.reported(), ["core.log", "core.status", "core.xml"])
        self.assertEqual(self.report("core.xml"), "<xml/>\n")
        self.assertIn("hello\n", self.report("core.log"))
        self.assertEqual(self.report("core.status"), "3\n")

    def test_leaves_no_results_for_a_suite_that_wrote_none(self):
        (self.reports / "core.xml").write_text("from an earlier run")
        self.run_core("exit 139")
        self.assertEqual(self.reported(), ["core.log", "core.status"])

    def test_runs_the_suite_where_there_can_be_no_fifo(self):
        self.stand_in("mkfifo", "exit 1")
        result = self.run_core("echo hello; exit 3")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.count("hello"), 1)
        self.assertEqual(self.reported(), ["core.status"])
        self.assertEqual(self.report("core.status"), "3\n")

    def test_does_not_wait_for_an_orphaned_process(self):
        # which holds the output open for longer than run_template() waits for it to close
        self.run_core("sleep 40 & exit 139")
        self.assertEqual(self.report("core.status"), "139\n")

    def test_records_nothing_unless_asked(self):
        result = self.run_core("echo hello; exit 3", reporting=False)
        self.assertEqual(result.returncode, 1)
        self.assertIn("hello", result.stdout)
        self.assertEqual(self.reported(), [])

    def test_rejects_a_folder_it_cannot_use(self):
        self.reports.rmdir()
        self.reports.write_text("")
        result = self.run_core("echo hello")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Unable to write to", result.stdout)

    def test_records_that_it_stopped_early(self):
        self.stand_in("mktemp", "exit 1")
        result = self.run_r("")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Unable to create temporary", result.stdout)
        self.assertEqual(self.reported(), ["rstudio-tests-r.status"])
        self.assertEqual(self.report("rstudio-tests-r.status"), "running\n")

        # and that running another scope doesn't hide it
        (self.dir / "mktemp").unlink()
        self.assertEqual(self.run_core("").returncode, 0)
        self.assertEqual(self.reported(), ["core.log", "core.status", "rstudio-tests-r.status"])

    def test_records_r_results(self):
        result = self.run_r('echo "<xml/>" > "$TESTTHAT_JUNIT_FILE"; echo 0 > testthat-failures.log')
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.reported(), ["r.log", "r.status", "r.xml"])
        self.assertEqual(self.report("r.status"), "0\n")

    def test_records_r_failures_that_the_exit_code_hides(self):
        self.assertEqual(self.run_r("rm -f testthat-failures.log").returncode, 1)
        self.assertEqual(self.report("r.status"), "1\n")
        self.run_r("rm -f testthat-failures.log; exit 139")
        self.assertEqual(self.report("r.status"), "139\n")


class GwtUnitTestsTests(RunnerTests):
    def run_gwt(self, **kwargs):
        self.stand_in("ant", "echo 'compile error'; exit 3")
        return self.run_template("gwt/gwt-unit-tests.sh.in", **kwargs)

    def test_records_a_failed_compile(self):
        (self.reports / "gwt.xml").write_text("from an earlier run")
        result = self.run_gwt()
        self.assertEqual(result.returncode, 3)
        self.assertIn("compile error", result.stdout)
        self.assertEqual(self.reported(), ["gwt.log", "gwt.status"])
        self.assertIn("compile error", self.report("gwt.log"))
        self.assertEqual(self.report("gwt.status"), "3\n")

    def test_records_nothing_unless_asked(self):
        self.assertEqual(self.run_gwt(reporting=False).returncode, 3)
        self.assertEqual(self.reported(), [])


if __name__ == "__main__":
    unittest.main()
