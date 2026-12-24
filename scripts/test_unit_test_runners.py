"""Tests of how the unit test runners leave results for unit_test_report.py."""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "src"


class RunnerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.reports = self.dir / "unit test reports"
        self.reports.mkdir()

    def run_script(self, script, reporting=True, **env):
        env = {**os.environ, "RSTUDIO_TEST_REPORTS_DIR": str(self.reports) if reporting else "", **env}
        return subprocess.run(
            ["bash", "-c", script],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            universal_newlines=True,
            timeout=30,
        )

    def path_with_stand_ins(self):
        return f"{self.dir}{os.pathsep}{os.environ['PATH']}"

    def report(self, name):
        return (self.reports / name).read_text()


class RstudioTestsTests(RunnerTests):
    """Runs functions of rstudio-tests, with a script standing in for a suite's binary."""

    def function(self, name):
        template = (SOURCE / "cpp" / "rstudio-tests.in").read_text()
        function = re.search(rf"^{name}\(\) \{{$.*?^\}}$", template, re.M | re.S).group()
        return function.replace("@CMAKE_CURRENT_BINARY_DIR@", str(self.dir))

    def run_suite(self, commands, **kwargs):
        suite = self.dir / "suite"
        suite.write_text(f"#!/bin/bash\n{commands}\n")
        suite.chmod(0o755)
        return self.run_script(
            f"""
{self.function("superviseProcess")}
{self.function("runWatchdogProcess")}
UNIT_TEST_FAILURE=false
runWatchdogProcess 5m false '{suite}'
echo "failure: ${{UNIT_TEST_FAILURE}}"
""",
            **kwargs,
        )

    def test_records_results_output_and_exit_code(self):
        result = self.run_suite('echo hello; echo "<xml/>" > "${GTEST_OUTPUT#xml:}"; exit 3')
        self.assertIn("hello", result.stdout)
        self.assertIn("failure: true", result.stdout)
        self.assertEqual(self.report("suite.xml"), "<xml/>\n")
        self.assertIn("hello\n", self.report("suite.log"))
        self.assertEqual(self.report("suite.status"), "3\n")

    def test_tells_r_tests_where_to_write_results(self):
        self.run_suite('echo "<xml/>" > "$TESTTHAT_JUNIT_FILE"')
        self.assertEqual(self.report("suite.xml"), "<xml/>\n")
        self.assertEqual(self.report("suite.status"), "0\n")

    def test_leaves_no_results_for_a_suite_that_wrote_none(self):
        (self.reports / "suite.xml").write_text("from an earlier run")
        self.run_suite("exit 139")
        self.assertEqual(sorted(file.name for file in self.reports.iterdir()), ["suite.log", "suite.status"])

    def test_runs_the_suite_when_it_cannot_record_it(self):
        self.reports.rmdir()
        result = self.run_suite("echo hello; exit 3")
        self.assertEqual(result.stdout.count("hello"), 1)
        self.assertIn("failure: true", result.stdout)

    def test_runs_the_suite_where_there_can_be_no_fifo(self):
        mkfifo = self.dir / "mkfifo"
        mkfifo.write_text("#!/bin/sh\nexit 1\n")
        mkfifo.chmod(0o755)
        result = self.run_suite("echo hello; exit 3", PATH=self.path_with_stand_ins())
        self.assertEqual(result.stdout.count("hello"), 1)
        self.assertIn("failure: true", result.stdout)
        self.assertEqual(self.report("suite.status"), "3\n")
        self.assertFalse((self.reports / "suite.log").exists())

    def test_does_not_wait_for_an_orphaned_process(self):
        # which holds the output open for longer than run_script() waits for it to close
        self.run_suite("sleep 40 & exit 139")
        self.assertEqual(self.report("suite.status"), "139\n")

    def test_records_nothing_unless_asked(self):
        result = self.run_suite("echo hello; exit 3", reporting=False)
        self.assertIn("hello", result.stdout)
        self.assertIn("failure: true", result.stdout)
        self.assertEqual(list(self.reports.iterdir()), [])

    def check_r_failures(self, exit_code):
        (self.reports / "r.status").write_text(f"{exit_code}\n")
        self.run_script(f"{self.function('checkRUnitTestFailure')}\nRETCODE={exit_code}\ncheckRUnitTestFailure")
        return self.report("r.status")

    def test_records_r_failures_that_the_exit_code_hides(self):
        self.assertEqual(self.check_r_failures(0), "1\n")  # no log of failures at all
        self.assertEqual(self.check_r_failures(139), "139\n")
        (self.dir / "testthat-failures.log").write_text("0")
        self.assertEqual(self.check_r_failures(0), "0\n")


class GwtUnitTestsTests(RunnerTests):
    """Runs gwt-unit-tests.sh with a stand-in for Ant that fails to compile."""

    def run_gwt(self, **kwargs):
        ant = self.dir / "ant"
        ant.write_text("#!/bin/sh\necho 'compile error'\nexit 3\n")
        ant.chmod(0o755)

        template = (SOURCE / "gwt" / "gwt-unit-tests.sh.in").read_text()
        script = template.replace("@CMAKE_CURRENT_SOURCE_DIR@", str(self.dir))
        return self.run_script(re.sub(r"@\w+@", "", script), PATH=self.path_with_stand_ins(), **kwargs)

    def test_records_a_failed_compile(self):
        (self.reports / "gwt.xml").write_text("from an earlier run")
        result = self.run_gwt()
        self.assertEqual(result.returncode, 3)
        self.assertIn("compile error", result.stdout)
        self.assertIn("compile error", self.report("gwt.log"))
        self.assertEqual(self.report("gwt.status"), "3\n")
        self.assertFalse((self.reports / "gwt.xml").exists())

    def test_records_nothing_unless_asked(self):
        result = self.run_gwt(reporting=False)
        self.assertEqual(result.returncode, 3)
        self.assertEqual(list(self.reports.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
