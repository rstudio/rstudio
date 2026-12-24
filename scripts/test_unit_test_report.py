"""Tests for unit_test_report.py. Run with: python3 -m unittest discover scripts"""

import contextlib
import io
import json
import re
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

    def render(self, *args):
        output = self.dir / "out"
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            self.assertEqual(report.main([str(self.dir), str(output), *args]), 0)
        return (output / "index.html").read_text(encoding="utf-8"), json.loads(stdout.getvalue())

    def suite(self, xml=None, status=None, log=None):
        if xml is not None:
            (self.dir / "s.xml").write_text(xml, encoding="utf-8")
        if status is not None:
            (self.dir / "s.status").write_text(f"{status}\n")
        if log is not None:
            (self.dir / "s.log").write_bytes(log.encode("utf-8"))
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

    def test_errors_count_as_failures(self):
        suite = self.suite(
            '<testsuite><testcase classname="A" name="fails"><failure message="m">not equal</failure></testcase>'
            '<testcase classname="A" name="errors"><error message="m">could not find x</error></testcase></testsuite>',
            1,
        )
        self.assertEqual(suite.count(report.FAILED), 2)
        page, _ = self.render()
        self.assertIn("not equal", page)
        self.assertIn("could not find x", page)

    def test_interrupted(self):
        self.assertIn("interrupted", self.suite(status="running").problem)

    def test_crash_without_results(self):
        self.assertIn("killed by SIGSEGV without writing any results", self.suite(status=139).problem)

    def test_clean_exit_without_results(self):
        self.assertIn("exited with code 0 without", self.suite(status=0).problem)

    def test_failure_after_passing_results(self):
        suite = self.suite(PASSING, 1)
        self.assertFalse(suite.ok)
        self.assertEqual(suite.count(report.PASSED), 1)
        self.assertIn("exited with code 1, although no test", suite.problem)

    def test_crash_after_passing_results(self):
        suite = self.suite(PASSING, 139)
        self.assertFalse(suite.ok)
        self.assertIn("SIGSEGV", suite.problem)

    def test_crash_after_failing_results(self):
        suite = self.suite(FAILING, 139)
        self.assertEqual(suite.count(report.FAILED), 1)
        self.assertIn("SIGSEGV", suite.problem)

    def test_crash_while_writing_results(self):
        self.assertIn("SIGSEGV", self.suite(PASSING[:40], 139).problem)
        self.assertIn("SIGSEGV", self.suite("<testsuites/>", 139).problem)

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
        namesake = '<testcase classname="B" name="t" time="5"/>'
        suite = self.suite(
            f"<testsuite>{case.format('')}{namesake}{case.format(failure)}{case.format('')}</testsuite>", 0
        )
        test, other = suite.tests
        self.assertEqual((other.group, other.outcome, other.seconds), ("B", report.PASSED, 5))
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

    def test_document_type_is_refused(self):
        bomb = '<!DOCTYPE x [<!ENTITY a "aaaa">]><testsuite><testcase name="&a;"/></testsuite>'
        self.assertIn("document type declaration", self.suite(bomb, 0).problem)

    def test_log_of_broken_suite_is_shown(self):
        self.suite(status=139, log="BEGIN\n" + "line\n" * report.LOG_TAIL_LINES + "#0 <crash> here\n")
        page, _ = self.render()
        self.assertIn("#0 &lt;crash&gt; here", page)
        self.assertNotIn("BEGIN", page)
        self.assertIn('<a href="s.txt">', page)
        self.assertIn("BEGIN", (self.dir / "out" / "s.txt").read_text(encoding="utf-8-sig"))

    def test_log_of_finished_suite_is_only_linked(self):
        self.suite(FAILING, 1, log="noise")
        page, _ = self.render()
        self.assertNotIn("noise", page)
        self.assertIn('<a href="s.txt">s.txt</a>', page)

    def test_log_is_plain_text(self):
        link = "\x1b]8;;file:///a.R\x07a.R\x1b]8;;\x07 \x1b]8;;x\x1b\\b\x1b]8;;\x1b\\"
        suite = self.suite(PASSING, 0, log=f"\x1b[?25h\x1b[38;5;214mFAIL\x1b[39m {link}\r\n50%\r100%\x07\u2714\n")
        self.assertEqual(suite.log, "FAIL a.R b\n50%\n100%\u2714\n")

    def test_page(self):
        self.suite(FAILING, 1)
        page, status = self.render("--title", "T & U", "--info", "Build=https://x/?a=1&b=2")
        self.assertEqual(status, {"state": "failure", "description": "0 passed, 1 failed, 0 skipped"})
        self.assertNotIn("s.txt", page)
        self.assertIn("expected &lt;b&gt;", page)
        self.assertIn('<a href="https://x/?a=1&amp;b=2">', page)
        self.assertIn("<title>T &amp; U</title>", page)

    def test_page_of_passing_suite(self):
        self.suite(
            '<testsuite><testcase classname="A" name="ok"/>'
            '<testcase name="unusual"><skipped message="not on &lt;macOS&gt;"/></testcase></testsuite>',
            0,
        )
        page, status = self.render()
        self.assertEqual(status, {"state": "success", "description": "1 passed, 0 failed, 1 skipped"})
        self.assertIn('<p class="result ok">Passed: 1 passed, 0 failed, 1 skipped<', page)
        self.assertIn('<td class="name">A: ok<', page)
        self.assertIn('<td class="name">unusual<', page)
        self.assertIn("not on &lt;macOS&gt;", page)

    def test_page_of_several_suites(self):
        for name, xml, status in [("one", PASSING, 0), ("two", PASSING, 139), ("three", FAILING, 1)]:
            (self.dir / f"{name}.xml").write_text(xml)
            (self.dir / f"{name}.status").write_text(f"{status}\n")
            (self.dir / f"{name}.log").write_text(f"output of {name}")

        page, status = self.render()
        self.assertEqual(status["description"], "2 passed, 1 failed, 0 skipped, did not complete cleanly: two")
        self.assertIn('<p class="result bad">Failed', page)
        rows = re.findall(r'<tr class="(ok|bad)">.*?#suite-(\w+)".*?<td>(Passed|Failed)</td>', page, re.S)
        self.assertEqual(rows, [("ok", "one", "Passed"), ("bad", "three", "Failed"), ("bad", "two", "Failed")])
        for name in ("one", "two", "three"):
            self.assertIn(f'id="suite-{name}"', page)
            self.assertIn(f'<a href="{name}.txt">', page)
            self.assertIn(f"output of {name}", (self.dir / "out" / f"{name}.txt").read_text(encoding="utf-8-sig"))

    def test_status_of_broken_suite_without_failed_tests(self):
        self.suite(PASSING, 139)
        _, status = self.render()
        self.assertEqual(status["state"], "failure")

    def test_long_description_is_shortened(self):
        for index in range(20):
            (self.dir / f"suite-number-{index}.status").write_text("running\n")
        page, status = self.render()
        self.assertLessEqual(len(status["description"]), 140)
        self.assertRegex(status["description"], r"^0 passed, .* suite-number-\d+, \.\.\.$")
        self.assertIn("suite-number-9</p>", page)

    def test_no_results(self):
        output = self.dir / "out"
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(report.main([str(self.dir), str(output)]), 1)
        self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
