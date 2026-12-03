"""What the rules engine found in the documents, for the plan's "How this plan was made" view.

Stable codes with counts (the API and the web app translate them), computed from the same patterns the
engine uses, so the explanation matches what produced the plan. Nothing here changes the plan.
"""

from __future__ import annotations

import re

from .backlog import STRUCTURED_BACKLOG
from .roadmap import parse_phases
from .rules import _MD_HEADING, _MOSCOW, _NUM_HEADING, _REQ, _STORY_AR, _STORY_EN, _STORY_FR

# Warning codes of the engine that people should know about, and the finding they become
_WARNING_FINDINGS = {
    "items-capped": "items_capped",
    "sprints-capped": "sprints_capped",
    "sprints-merged": "sprints_capped",
    "epics-capped": "epics_capped",
    "other-documents-in-backlog": "other_documents_in_backlog",
}


def _lines(texts: list[str]) -> list[str]:
    return [line.strip() for text in texts for line in text.splitlines() if line.strip()]


def explain(texts: list[str], plan: dict, warnings: list[str]) -> dict:
    """``{"findings": [{"code", "count"?}], "explain": []}`` for one run of the engine."""
    findings: list[dict] = []

    def add(code: str, count: int | None = None) -> None:
        if count is None:
            findings.append({"code": code})
        elif count > 0:
            findings.append({"code": code, "count": count})

    items = plan.get("items", [])
    if "transcript-skipped" in warnings:
        add("transcript_skipped")
    if "meeting-notes" in warnings:
        actions = [item for item in items if str(item.get("ref", "")).startswith("A")]
        add("action_items", len(actions))
        add("action_owners", len({label for item in actions for label in item.get("labels", []) if label != "team"}))
        add("topics_kept", len(plan.get("assumptions", [])))
    if STRUCTURED_BACKLOG in warnings:
        add("backlog_sprints", len(plan.get("sprints", [])))
        add("backlog_tasks", sum(1 for item in items if item.get("sprintIndex") is not None))
        add("backlog_subtasks", sum(len(item.get("subtasks", [])) for item in items))
    elif "meeting-notes" not in warnings:
        lines = _lines(texts)
        add("headings", sum(1 for line in lines if _MD_HEADING.match(line) or _NUM_HEADING.match(line)))
        add("requirements", sum(1 for line in lines if _REQ.search(line)))
        add(
            "user_stories",
            sum(1 for line in lines if _STORY_EN.search(line) or _STORY_FR.search(line) or _STORY_AR.search(line)),
        )
        add("moscow", sum(1 for line in lines if _MOSCOW.search(line)))
        # The phases that became sprints (a phase with no work in it does not make one)
        has_roadmap = any(parse_phases(text) for text in texts)
        add("roadmap_phases", len(plan.get("sprints", [])) if has_roadmap else 0)
        add("criteria_lines", sum(len(item.get("acceptanceCriteria", [])) for item in items))
    for warning in warnings:
        counted = re.fullmatch(r"roadmap-build-items-(\d+)", warning)
        if counted:
            add("roadmap_build_items", int(counted.group(1)))
    for warning in warnings:
        code = _WARNING_FINDINGS.get(warning)
        if code and not any(f["code"] == code for f in findings):
            add(code)
    return {"findings": findings[:20], "explain": []}
