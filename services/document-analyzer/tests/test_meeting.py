"""Meeting notes: one task per action item with its owner; topics are notes; the transcript is set aside."""

from __future__ import annotations

from types import SimpleNamespace

from app.contracts import PlanContract
from app.explain import explain
from app.meeting import parse_meeting
from app.rules import extract_documents, strip_transcript

# The shape of a recorder's export (Bluedot, Otter...): overview, action items by person, topics, transcript
NOTES = """Shop Weekly - November 27, 2026
https://example.test/preview/1
Overview

The team reviewed the checkout and agreed on the next steps for the launch.


Action items

Ana Lopez:

Fix the card payment timeout (customers see an error after 30 s)

Write the release notes for version 2

Ben Okoye:

Apply feedback: bigger buttons on mobile, a clearer error message, keep the cart after login

All participants:

Meet on Friday to review the beta


Topics

Checkout review:

Ana showed the new checkout. Card payments sometimes time out.

Launch date:

The launch moves to the second week of January.


Shop Weekly
Host: Ana
Date: 7:00 PM on Nov 27, 2026
Length: 0h42m10s

""" + "\n".join(f"{'Ana Lopez' if n % 2 else 'Ben Okoye'}  {n}:0{n % 10}\nUh, yes, I think we-\n" for n in range(1, 20))

OPTIONS = SimpleNamespace(
    sprintLengthWeeks=2, startDate="2027-01-04", projectName="", projectKey="", language="en", teamSize=4
)


def test_the_transcript_is_cut_with_its_header() -> None:
    kept, cut = strip_transcript(NOTES)
    assert cut
    assert kept.endswith("The launch moves to the second week of January.")
    assert "Uh, yes" not in kept and "Host:" not in kept


def test_a_short_exchange_is_not_a_transcript() -> None:
    text = "Requirements\nAna  1:00\nThe system shall export reports.\n"
    assert strip_transcript(text) == (text, False)


def test_action_items_become_one_task_each_with_their_owner() -> None:
    plan, warnings = extract_documents([(NOTES, "notes.txt")], OPTIONS)
    plan = PlanContract.model_validate(plan).model_dump()
    assert "meeting-notes" in warnings and "transcript-skipped" in warnings
    assert [(item["labels"], item["title"]) for item in plan["items"]] == [
        (["Ana"], "Fix the card payment timeout"),
        (["Ana"], "Write the release notes for version 2"),
        (["Ben"], "Apply feedback"),
        (["team"], "Meet on Friday to review the beta"),
    ]
    feedback = plan["items"][2]
    assert [s["title"] for s in feedback["subtasks"]] == [
        "Bigger buttons on mobile",
        "A clearer error message",
        "Keep the cart after login",
    ]
    assert (
        plan["items"][0]["description"] == "Ana Lopez: Fix the card payment timeout (customers see an error after 30 s)"
    )
    assert plan["project"]["name"] == "Shop Weekly"
    assert plan["project"]["description"].startswith("The team reviewed the checkout")
    assert [s["name"] for s in plan["sprints"]] == ["Sprint 1: Action items"]
    assert (plan["sprints"][0]["startDate"], plan["sprints"][0]["endDate"]) == ("2027-01-04", "2027-01-15")
    # Topics are context, not work
    assert plan["assumptions"] == [
        "Checkout review: Ana showed the new checkout. Card payments sometimes time out.",
        "Launch date: The launch moves to the second week of January.",
    ]
    findings = {f["code"]: f.get("count") for f in explain([NOTES], plan, warnings)["findings"]}
    assert findings == {"transcript_skipped": None, "action_items": 4, "action_owners": 2, "topics_kept": 2}


def test_notes_with_a_specification_add_their_actions_to_the_backlog() -> None:
    spec = "# Shop\n## Checkout\nThe system shall let customers pay by card.\nThe system shall email a receipt.\n"
    plan, warnings = extract_documents([(spec, "spec.md"), (NOTES, "notes.txt")], OPTIONS)
    plan = PlanContract.model_validate(plan).model_dump()
    actions = [item for item in plan["items"] if item["ref"].startswith("A")]
    assert len(actions) == 4 and all(item["sprintIndex"] is None for item in actions)
    assert any(item["sprintIndex"] is not None for item in plan["items"] if not item["ref"].startswith("A"))


def test_text_without_action_items_is_not_meeting_notes() -> None:
    assert parse_meeting("# Spec\nThe system shall export reports.\n") is None
