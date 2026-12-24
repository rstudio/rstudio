"""Tests for unit_test_report.py. Run with: python3 -m unittest discover scripts"""

import contextlib
import io
import tempfile
import unittest
from pathlib import Path

import unit_test_report as report

PASSING = '<testsuites><testsuite><testcase classname="A" name="ok" time="0.5"/></testsuite></testsuites>'
FAILING = (
    '<testsuites><testsuite><testcase classname="A" name="bad" time="1">'
    '<failure message="m">expected &lt;b&gt;</failure></testcase></testsuite></testsuites>'
)


class UnitTestReportTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def suite(self, xml=None, status=None):
        if xml is not None:
            (self.dir / "s.xml").write_text(xml, encoding="utf-8")
        if status is not None:
            (self.dir / "s.status").write_text(f"{status}\n")
        (suite,) = report.read_suites(self.dir)
        return suite

    def test_passing_suite(self):
        suite = self.suite(PASSING, 0)
        self.assertTrue(suite.ok)
        self.assertEqual(suite.count(report.PASSED), 1)

    def test_xml_alone_is_enough(self):
        self.assertTrue(self.suite(PASSING).ok)

    def test_failing_test(self):
        suite = self.suite(FAILING, 1)
        self.assertFalse(suite.ok)
        self.assertIsNone(suite.problem)
        self.assertEqual(suite.tests[0].messages, ["expected <b>"])

    def test_interrupted(self):
        self.assertIn("interrupted", self.suite(status="running").problem)

    def test_crash_without_results(self):
        self.assertIn("killed by SIGSEGV without writing any results", self.suite(status=139).problem)

    def test_clean_exit_without_results(self):
        self.assertIn("exited with code 0 without", self.suite(status=0).problem)

    def test_crash_after_passing_results(self):
        suite = self.suite(PASSING, 139)
        self.assertFalse(suite.ok)
        self.assertIn("SIGSEGV", suite.problem)

    def test_timeout_wins_over_results(self):
        self.assertIn("timed out", self.suite(PASSING, 124).problem)

    def test_no_tests(self):
        self.assertIn("ran no tests", self.suite("<testsuites/>", 0).problem)

    def test_unreadable_results(self):
        self.assertIn("could not be read", self.suite("<testsuites>", 0).problem)

    def test_characters_xml_forbids_are_dropped(self):
        xml = FAILING.replace("expected", "\x1b[31m&#27;&#x1B;expected&#10;")
        self.assertEqual(self.suite(xml, 1).tests[0].messages, ["[31mexpected\n <b>"])

    def test_expectations_of_one_test_are_merged(self):
        case = '<testcase classname="A" name="t" time="1">{}</testcase>'
        failure = "<failure message=\"no. ('test-a.R:2:1')\">no.</failure>"
        suite = self.suite(f"<testsuite>{case.format('')}{case.format(failure)}{case.format('')}</testsuite>", 0)
        (test,) = suite.tests
        self.assertEqual((test.outcome, test.seconds), (report.FAILED, 3))
        self.assertEqual(test.messages, ["test-a.R:2:1\nno."])

    def test_skipped_and_disabled(self):
        suite = self.suite(
            '<testsuite><testcase classname="A" name="s"><skipped message="why"/></testcase>'
            '<testcase classname="A" name="d" status="notrun"/></testsuite>',
            0,
        )
        self.assertTrue(suite.ok)
        self.assertEqual(suite.count(report.SKIPPED), 2)

    def test_page(self):
        self.suite(FAILING, 1)
        output = self.dir / "out" / "index.html"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = report.main([str(self.dir), str(output), "--title", "T & U", "--info", "Build=https://x/?a=1&b=2"])

        page = output.read_text(encoding="utf-8")
        self.assertEqual(code, 0)
        self.assertEqual(stdout.getvalue(), "0 passed, 1 failed, 0 skipped\n")
        self.assertIn("expected &lt;b&gt;", page)
        self.assertIn('<a href="https://x/?a=1&amp;b=2">', page)
        self.assertIn("<title>T &amp; U</title>", page)

    def test_no_results(self):
        output = self.dir / "index.html"
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(report.main([str(self.dir), str(output)]), 1)
        self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
