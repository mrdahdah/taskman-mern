"""Meeting notes: their action items are the work.

A meeting record (Bluedot, Otter, Fireflies, a written minute) has an overview, a list of action items
grouped by person ("Ghayth Khezami:" then one line per item), the topics discussed, and often the
transcript. The action items are the tasks, each with its owner; the topics are context, not work, and
the transcript is conversation. Planning the whole text as requirements turned "Ghayth was upset about
repeated polling" into a task and speaker names into epics.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_ACTIONS = re.compile(r"^(?:action items?|next steps|to-?dos?|follow[- ]ups?)\s*(?::\s*)?$", re.IGNORECASE)
_OVERVIEW = re.compile(r"^(?:overview|summary|meeting summary)\s*(?::\s*)?$", re.IGNORECASE)
_TOPICS = re.compile(r"^(?:topics|key points|discussion|notes|chapters|outline|decisions)\s*(?::\s*)?$", re.IGNORECASE)
# "Ghayth Khezami:", "All participants:" - a short name line that ends with a colon
_OWNER = re.compile(r"^(?P<name>[^\n:.!?]{2,60}):\s*$")
_BULLET = re.compile(r"^(?:[-•*–·▪◦]|\d{1,2}[.)]|\[\s?[xX ]?\s?\])\s+")
_EVERYONE = re.compile(r"^(?:all|everyone|team|all participants|all attendees)\b", re.IGNORECASE)
# The lookahead (no colon after this one) lets the list group fail at once instead of rescanning it
_LIST_INTRO = re.compile(r":(?=[^:]*$)\s+(?P<list>[^:]+,[^:]+)$")

MIN_ACTIONS = 2


@dataclass
class Action:
    owner: str
    text: str


@dataclass
class Meeting:
    title: str
    overview: str
    actions: list[Action] = field(default_factory=list)
    topics: list[tuple[str, str]] = field(default_factory=list)


def _clean(line: str) -> str:
    return re.sub(r"\s+", " ", _BULLET.sub("", line.strip())).strip()


def parse_meeting(text: str) -> Meeting | None:
    """The meeting's action items (with owners), overview and topics, or None when it is not meeting notes."""
    lines = [line.rstrip() for line in text.replace("\r", "").split("\n")]
    start = next((n for n, line in enumerate(lines) if _ACTIONS.match(line.strip())), None)
    if start is None:
        return None

    actions: list[Action] = []
    owner = ""
    index = start + 1
    while index < len(lines):
        line = lines[index].strip()
        index += 1
        if not line:
            continue
        if _TOPICS.match(line) or _OVERVIEW.match(line):
            break
        named = _OWNER.match(line)
        if named and len(named["name"].split()) <= 6:
            owner = named["name"].strip()
            continue
        actions.append(Action(owner=owner, text=_clean(line)))
    if len(actions) < MIN_ACTIONS:
        return None

    title = next((line.strip() for line in lines if line.strip()), "")
    title = re.split(r"(?<!\s)\s+[-–—]\s+", title, maxsplit=1)[0].strip()
    overview_at = next((n for n, line in enumerate(lines[:start]) if _OVERVIEW.match(line.strip())), None)
    overview = " ".join(
        line.strip() for line in lines[(overview_at + 1) if overview_at is not None else start : start] if line.strip()
    )

    topics: list[tuple[str, str]] = []
    topics_at = next((n for n, line in enumerate(lines) if n > start and _TOPICS.match(line.strip())), None)
    if topics_at is not None:
        heading = ""
        for line in lines[topics_at + 1 :]:
            line = line.strip()
            if not line:
                continue
            named = _OWNER.match(line)
            if named:
                heading = named["name"].strip()
                continue
            if heading:
                topics.append((heading, line))
                heading = ""
            # A second paragraph of the same topic adds nothing the first did not already say
    return Meeting(title=title, overview=overview, actions=actions, topics=topics)


def _title_of(text: str) -> str:
    """The action without its aside: "Push updated work (requested by Ghayth)" -> "Push updated work"."""
    short = re.split(r"(?<!\s)\s+\(|:\s", text, maxsplit=1)[0].strip()
    return short if len(short) >= 12 else text


def _steps_of(text: str) -> list[str]:
    """ "Apply feedback: full-screen loading, five steps at most, no duplicated navigation" -> 3 steps."""
    listed = _LIST_INTRO.search(text)
    if not listed:
        return []
    # Commas separate the steps; "and" inside a step ("between sidebar and top bar") does not
    parts = [part.strip(" .") for part in re.split(r",\s*(?:and\s+)?", listed["list"]) if len(part.strip()) >= 4]
    return [part[:1].upper() + part[1:] for part in parts][:6] if len(parts) >= 2 else []


def _label(owner: str) -> str:
    if not owner or _EVERYONE.match(owner):
        return "team"
    return owner.split()[0][:40]


def meeting_plan(meeting: Meeting, options: object, sprint_name: str) -> dict:
    """A ``PlanContract`` shaped dict: one task per action item, in one sprint of next steps."""
    from datetime import date

    from .dates import sprint_end

    weeks = int(getattr(options, "sprintLengthWeeks", 2) or 2)
    start = getattr(options, "startDate", "") or ""
    try:
        begin = date.fromisoformat(start)
        dates = (begin.isoformat(), sprint_end(begin, weeks).isoformat())
    except ValueError:
        dates = ("", "")

    items = []
    for number, action in enumerate(meeting.actions, start=1):
        title = _title_of(action.text)
        owner = action.owner or "Team"
        items.append(
            {
                "ref": f"A{number}",
                "sprintIndex": 0,
                "epicRef": None,
                "title": title[:140],
                "description": f"{owner}: {action.text}"[:1000],
                "type": "task",
                "priority": "medium",
                "storyPoints": 2,
                "labels": [_label(action.owner)],
                # The action item, as written, is what "done" means
                "acceptanceCriteria": [action.text[:300]],
                "subtasks": [{"title": step[:140], "acceptanceCriteria": []} for step in _steps_of(action.text)],
                "dependsOn": [],
            }
        )

    configured = getattr(options, "projectName", "") or ""
    name = (configured or meeting.title or "Project")[:60]
    goal = f"Action items from {meeting.title}" if meeting.title else "Action items"
    return {
        "project": {
            "name": name,
            "key": getattr(options, "projectKey", "") or "",
            "description": meeting.overview[:500],
        },
        "sprints": [
            {
                "name": sprint_name.format(n=1, name="Action items")[:60],
                "goal": goal[:300],
                "startDate": dates[0],
                "endDate": dates[1],
            }
        ],
        "epics": [],
        "items": items[:120],
        "assumptions": [f"{heading}: {text}"[:300] for heading, text in meeting.topics][:12],
        "risks": [],
    }
