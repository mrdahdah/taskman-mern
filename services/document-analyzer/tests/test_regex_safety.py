"""The line patterns keep their matches and stay linear on long runs of blanks, colons and dashes."""

from __future__ import annotations

import time

from app import backlog, meeting, rules


def _fast(action, size: int = 20000, limit: float = 1.0) -> None:
    started = time.perf_counter()
    action()
    assert time.perf_counter() - started < limit


def test_markdown_heading_keeps_text_and_drops_the_closing_hashes() -> None:
    assert rules._md_heading("## Goals ##") == (2, "Goals")
    assert rules._md_heading("# Goals#") == (1, "Goals")
    assert rules._md_heading("# a #  #") == (1, "a #")
    assert rules._md_heading("# ##") == (1, "#")
    assert rules._md_heading("#Goals") is None
    assert rules._md_heading("####### x") is None


def test_markdown_heading_is_linear_on_blanks() -> None:
    _fast(lambda: rules._md_heading("# a" + " " * 20000 + "x #"))


def test_stack_line_and_description_keep_their_text() -> None:
    assert backlog._STACK.match("Stack:   Node, React")["text"] == "Node, React"
    assert backlog._DESCRIPTION.match("Description:   hello")["text"] == "hello"
    assert backlog._GOAL.match("Sprint goal:  ship it")["text"] == "ship it"
    assert backlog._CHECKBOX.match("[ x ] Write docs")["text"] == "Write docs"
    assert backlog._CHECKBOX.match("[] Write docs")["text"] == "Write docs"


def test_weeks_and_headings_with_colons_are_found() -> None:
    assert backlog._WEEKS.search("Sprint 1 (Weeks 1-2)")["a"] == "1"
    assert backlog._SUBTASKS.match("Subtasks :  ")
    assert backlog._CRITERIA.match("Acceptance criteria")
    assert meeting._ACTIONS.match("Action items:")
    assert meeting._ACTIONS.match("Next steps  ")
    assert meeting._LIST_INTRO.search("Apply feedback: a, b, c")["list"] == "a, b, c"
    assert meeting._LIST_INTRO.search("Feedback: one: a, b") is None or meeting._LIST_INTRO.search("Feedback: one: a, b")["list"] == "a, b"


def test_patterns_do_not_backtrack_on_long_blank_runs() -> None:
    blanks = " " * 20000
    _fast(lambda: backlog._WEEKS.search(blanks + "x"))
    _fast(lambda: meeting._ACTIONS.match("action items" + blanks + "x"))
    _fast(lambda: backlog._SUBTASKS.match("subtasks" + blanks + "x"))
    _fast(lambda: meeting._LIST_INTRO.search(":" + blanks + "a" + ":" + "," * 20000))
    _fast(lambda: rules._PAGE_NUMBER.match("5" + blanks + "x"))
    _fast(lambda: rules._BARE_SECTION.match("5" + blanks + "x"))
    _fast(lambda: rules._CODE_ANY.search("{" + ":" * 20000))


def test_page_number_and_bare_section_keep_their_matches() -> None:
    assert rules._PAGE_NUMBER.match("  - Page 4 / 12 - ")
    assert rules._PAGE_NUMBER.match("p. 3")
    assert rules._PAGE_NUMBER.match("7 -")
    assert not rules._PAGE_NUMBER.match("Page four")
    assert rules._BARE_SECTION.match("Section 3.")
    assert rules._BARE_SECTION.match("3) ")
    assert not rules._BARE_SECTION.match("3 apples")
    assert rules._SO_THAT.search("log in so that  I can work")["so"] == "I can work"
