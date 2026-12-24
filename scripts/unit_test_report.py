#!/usr/bin/env python3
"""Render unit test results as an HTML page.

usage: unit_test_report.py REPORTS_DIR OUTPUT_DIR [--title TITLE] [--info NAME=VALUE]...

REPORTS_DIR is a folder that rstudio-tests and gwt-unit-tests.sh wrote to because
RSTUDIO_TEST_REPORTS_DIR named it. Each suite leaves up to three files there:

    <suite>.xml      JUnit XML, written by the test framework once it finishes
    <suite>.status   "running" while the suite runs, then its exit code
    <suite>.log      its console output

A suite that crashed or hung has no XML, or has XML that doesn't mention the
problem, so the page reports what these say together.

Writes index.html to OUTPUT_DIR, and each suite's output to <suite>.txt beside it.
Prints the outcome as JSON, with the state and description of a GitHub commit status.
Exits with 1, writing nothing, if there are no results.
Uses only the standard library, and must run on the Python 3.9 in RHEL 9.
"""

import argparse
import html
import json
import re
import signal
import sys
import textwrap
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional
from urllib.parse import quote
from xml.parsers import expat

PASSED = "passed"
FAILED = "failed"
SKIPPED = "skipped"

# what GNU timeout, which rstudio-tests runs the suites under, exits with
TIMEOUT_EXIT_CODE = 124

# shells report a process killed by signal N as exiting with this plus N
SIGNAL_EXIT_BASE = 128

SLOWEST_COUNT = 10

# how much of the output to show for a suite that broke; rstudio-tests ends it
# with the backtrace, whose last thread is the one that crashed
LOG_TAIL_LINES = 400

# GitHub rejects a commit status with a longer description
MAX_DESCRIPTION_LENGTH = 140

# what XML 1.0 forbids, raw or as a character reference; test output can hold
# either (e.g. ANSI escapes), and the parser rejects the whole file over one
ILLEGAL_XML = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")
CHARACTER_REFERENCE = re.compile(r"&#(?:x([0-9a-fA-F]+)|([0-9]+));")

# terminal control sequences: hyperlinks and titles, styling, and the rest
ANSI_SEQUENCE = re.compile(r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])")

# testthat gives a result's location only at the end of its message
TESTTHAT_LOCATION = re.compile(r" \('?([^()']+:\d+:\d+)'?\)$")


@dataclass
class Test:
    group: str
    name: str
    outcome: str = PASSED
    seconds: float = 0.0
    messages: List[str] = field(default_factory=list)


@dataclass
class Suite:
    name: str
    tests: List[Test] = field(default_factory=list)
    problem: Optional[str] = None
    log: Optional[str] = None

    def count(self, outcome):
        return sum(test.outcome == outcome for test in self.tests)

    @property
    def seconds(self):
        return sum(test.seconds for test in self.tests)

    @property
    def ok(self):
        return self.problem is None and self.count(FAILED) == 0

    @property
    def log_file(self):
        return f"{self.name}.txt"


def refuse_doctype(*_):
    raise ValueError("it has a document type declaration")


def parse_xml(text):
    """Parse without DTDs, the way to attack ElementTree's own parser before Python 3.11."""

    def drop_illegal(match):
        code = int(match.group(1), 16) if match.group(1) else int(match.group(2))
        legal = code <= 0x10FFFF and not ILLEGAL_XML.match(chr(code))
        return match.group(0) if legal else ""

    text = CHARACTER_REFERENCE.sub(drop_illegal, ILLEGAL_XML.sub("", text))

    builder = ElementTree.TreeBuilder()
    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = refuse_doctype
    parser.StartElementHandler = builder.start
    parser.EndElementHandler = builder.end
    parser.CharacterDataHandler = builder.data
    parser.Parse(text.encode("utf-8"), True)
    return builder.close()


def clean_log(text):
    text = ANSI_SEQUENCE.sub("", text).replace("\r\n", "\n").replace("\r", "\n")
    return ILLEGAL_XML.sub("", text)


def failure_message(element):
    summary = element.get("message") or ""
    detail = (element.text or "").strip()

    location = TESTTHAT_LOCATION.search(summary)
    if location:
        return f"{location.group(1)}\n{detail}"
    return detail or summary


def read_tests(root):
    # testthat writes one <testcase> per expectation, so a test with several of
    # them is merged back into one here
    tests = {}
    for case in root.iter("testcase"):
        key = (case.get("classname") or "", case.get("name") or "")
        test = tests.setdefault(key, Test(*key))
        test.seconds += float(case.get("time") or 0)

        failures = case.findall("failure") + case.findall("error")
        skips = case.findall("skipped")
        if failures:
            test.outcome = FAILED
            test.messages += [failure_message(failure) for failure in failures]
        # gtest reports a DISABLED_ test as not run, with no <skipped>
        elif (skips or case.get("status") == "notrun") and test.outcome != FAILED:
            test.outcome = SKIPPED
            test.messages += [skip.get("message") for skip in skips if skip.get("message")]

    return list(tests.values())


def describe_exit(status):
    code = int(status)
    if code > SIGNAL_EXIT_BASE:
        try:
            return f"was killed by {signal.Signals(code - SIGNAL_EXIT_BASE).name}"
        except ValueError:
            pass
    return f"exited with code {code}"


def read_suite(reports_dir, name):
    xml_file, status_file, log_file = (reports_dir / f"{name}.{kind}" for kind in ("xml", "status", "log"))

    suite = Suite(name)
    if log_file.exists():
        suite.log = clean_log(log_file.read_text(encoding="utf-8", errors="replace"))

    status = (status_file.read_text().strip() or "running") if status_file.exists() else None

    parse_error = None
    if xml_file.exists():
        try:
            suite.tests = read_tests(parse_xml(xml_file.read_text(encoding="utf-8", errors="replace")))
        except (expat.ExpatError, ValueError) as error:
            parse_error = error

    if status == "running":
        suite.problem = "The suite was interrupted before it finished."
    elif status == str(TIMEOUT_EXIT_CODE):
        suite.problem = "The suite timed out and was killed."
    elif not xml_file.exists():
        suite.problem = f"The suite {describe_exit(status)} without writing any results."
    elif status is not None and int(status) > SIGNAL_EXIT_BASE:
        suite.problem = f"The suite {describe_exit(status)} while or after writing its results."
    elif parse_error is not None:
        suite.problem = f"The suite's results could not be read: {parse_error}."
    elif not suite.tests:
        suite.problem = "The suite ran no tests."
    elif status not in (None, "0") and suite.count(FAILED) == 0:
        suite.problem = f"The suite {describe_exit(status)}, although no test it reported had failed."

    return suite


def read_suites(reports_dir):
    names = {file.stem for pattern in ("*.xml", "*.status") for file in reports_dir.glob(pattern)}
    return [read_suite(reports_dir, name) for name in sorted(names)]


def summarize(suites):
    parts = [f"{sum(suite.count(outcome) for suite in suites)} {outcome}" for outcome in (PASSED, FAILED, SKIPPED)]
    broken = [suite.name for suite in suites if suite.problem]
    if broken:
        parts.append(f"did not complete cleanly: {', '.join(broken)}")
    return ", ".join(parts)


def commit_status(suites):
    return {
        "state": "success" if all(suite.ok for suite in suites) else "failure",
        "description": textwrap.shorten(
            summarize(suites),
            MAX_DESCRIPTION_LENGTH,
            placeholder=" ...",
            break_on_hyphens=False,
        ),
    }


def test_title(test):
    return html.escape(f"{test.group}: {test.name}" if test.group else test.name)


def render_messages(test):
    return "".join(f"<pre>{html.escape(message)}</pre>" for message in test.messages)


def render_info(value):
    escaped = html.escape(value)
    if re.match(r"https?://", value):
        return f'<a href="{escaped}">{escaped}</a>'
    return escaped


def render_log_link(suite, text):
    if suite.log is None:
        return ""
    return f'<a href="{quote(suite.log_file)}">{html.escape(text)}</a>'


def render_log_tail(suite):
    if not suite.log:
        return ""
    tail = suite.log.rstrip().split("\n")[-LOG_TAIL_LINES:]
    return f"""
<p>The end of its output ({render_log_link(suite, 'see all of it')}):</p>
<pre class="log" tabindex="0">{html.escape(chr(10).join(tail))}</pre>"""


def render_problems(suites):
    items = []
    for suite in suites:
        name = html.escape(suite.name)
        if suite.problem:
            items.append(f"<section><h3>{name}</h3><p>{html.escape(suite.problem)}</p>{render_log_tail(suite)}</section>")
        for test in suite.tests:
            if test.outcome == FAILED:
                items.append(f"<section><h3>{name} / {test_title(test)}</h3>{render_messages(test)}</section>")

    if not items:
        return ""
    return f"<h2>Failures</h2>{''.join(items)}"


def render_table(suites):
    rows = "".join(
        f"""
<tr class="{'ok' if suite.ok else 'bad'}">
  <th scope="row"><a href="#suite-{html.escape(suite.name)}">{html.escape(suite.name)}</a></th>
  <td>{'Passed' if suite.ok else 'Failed'}</td>
  <td class="number">{suite.count(PASSED)}</td>
  <td class="number">{suite.count(FAILED)}</td>
  <td class="number">{suite.count(SKIPPED)}</td>
  <td class="number">{suite.seconds:.1f}</td>
  <td>{render_log_link(suite, suite.log_file)}</td>
</tr>"""
        for suite in suites
    )
    return f"""
<div class="wide">
<table>
<thead><tr>
  <th scope="col">Suite</th><th scope="col">Result</th>
  <th scope="col" class="number">Passed</th><th scope="col" class="number">Failed</th>
  <th scope="col" class="number">Skipped</th><th scope="col" class="number">Seconds</th>
  <th scope="col">Output</th>
</tr></thead>
<tbody>{rows}
</tbody>
</table>
</div>"""


def render_slowest(suites):
    timed = [(test.seconds, suite.name, test) for suite in suites for test in suite.tests]
    timed.sort(key=lambda entry: entry[0], reverse=True)
    rows = "".join(
        f'<tr><td class="number">{seconds:.2f}</td><td>{html.escape(name)}</td><td class="name">{test_title(test)}</td></tr>'
        for seconds, name, test in timed[:SLOWEST_COUNT]
    )
    return f"""
<h2>Slowest tests</h2>
<table>
<thead><tr><th scope="col" class="number">Seconds</th><th scope="col">Suite</th><th scope="col">Test</th></tr></thead>
<tbody>{rows}</tbody>
</table>"""


def render_suite(suite):
    # the id is on the table as following a link to it opens the <details>, which
    # a link to the <details> itself doesn't
    rows = "".join(
        f"""<tr class="{test.outcome}"><td>{test.outcome.capitalize()}</td><td class="name">{test_title(test)}"""
        f"""{render_messages(test) if test.outcome == SKIPPED else ''}</td>"""
        f"""<td class="number">{test.seconds:.3f}</td></tr>\n"""
        for test in suite.tests
    )
    return f"""
<details>
<summary>{html.escape(suite.name)} ({len(suite.tests)})</summary>
<table id="suite-{html.escape(suite.name)}">
<thead><tr><th scope="col">Result</th><th scope="col">Test</th><th scope="col" class="number">Seconds</th></tr></thead>
<tbody>
{rows}</tbody>
</table>
</details>"""


STYLE = """
:root { color-scheme: light dark; --bad: #b3261e; --ok: #1b6e3c; --muted: #5f6368; --line: #d0d4d9; --code: #f4f5f7; }
@media (prefers-color-scheme: dark) {
  :root { --bad: #ff9b93; --ok: #7fd6a0; --muted: #a8adb4; --line: #44494f; --code: #24272b; }
}
body { font: 15px/1.5 system-ui, sans-serif; max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
h1 { margin-bottom: 0; }
h3 { margin-bottom: 0.25rem; font-size: 1rem; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 0 1rem; color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: 0.3rem 0.75rem 0.3rem 0; border-bottom: 1px solid var(--line); }
.name { overflow-wrap: anywhere; }
.wide { overflow-x: auto; }
.number { text-align: right; font-variant-numeric: tabular-nums; }
.bad td:nth-child(2), .failed td:first-child, .result.bad { color: var(--bad); font-weight: 600; }
.ok td:nth-child(2), .passed td:first-child, .result.ok { color: var(--ok); }
.result { font-size: 1.15rem; }
pre { background: var(--code); padding: 0.75rem; overflow-x: auto; white-space: pre-wrap; margin: 0.25rem 0; }
.log { max-height: 40rem; overflow-y: auto; font-size: 0.85rem; }
summary { cursor: pointer; padding: 0.4rem 0; font-weight: 600; }
"""


def render(suites, title, info):
    ok = all(suite.ok for suite in suites)
    facts = "".join(f"<dt>{html.escape(name)}</dt><dd>{render_info(value)}</dd>" for name, value in info)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<style>{STYLE}</style>
</head>
<body>
<main>
<h1>{html.escape(title)}</h1>
<p class="result {'ok' if ok else 'bad'}">{'Passed' if ok else 'Failed'}: {html.escape(summarize(suites))}</p>
<dl>{facts}</dl>
{render_table(suites)}
{render_problems(suites)}
{render_slowest(suites)}
<h2>All tests</h2>
{''.join(render_suite(suite) for suite in suites)}
</main>
</body>
</html>
"""


def parse_info(text):
    name, separator, value = text.partition("=")
    if not separator:
        raise argparse.ArgumentTypeError(f"expected NAME=VALUE, got '{text}'")
    return name, value


def main(argv=None):
    parser = argparse.ArgumentParser(description="Render unit test results as an HTML page.")
    parser.add_argument("reports_dir", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--title", default="RStudio unit tests")
    parser.add_argument("--info", type=parse_info, action="append", default=[], metavar="NAME=VALUE")
    args = parser.parse_args(argv)

    suites = read_suites(args.reports_dir)
    if not suites:
        print(f"no unit test results in {args.reports_dir}", file=sys.stderr)
        return 1

    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "index.html").write_text(render(suites, args.title, args.info), encoding="utf-8")
    for suite in suites:
        if suite.log is not None:
            # with a byte order mark, as the web server doesn't declare a charset
            (args.output_dir / suite.log_file).write_text(suite.log, encoding="utf-8-sig")

    print(json.dumps(commit_status(suites)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
