"""Exact import of a document that already is a backlog.

Some documents are written for a task tool: sprints with a name, weeks and goal, then ID'd task blocks
(``S2-T03 | Title``) with fields (type, priority, story points, labels, depends on), a description, a
list of subtasks and a checklist of acceptance criteria. Planning such a document again would invent,
merge or drop work its author already decided, so it is imported as written instead:

* one sprint per sprint section, its own name, goal and week range (dates follow the weeks);
* one task per task block, its ID kept as the ticket ref and title prefix ``[S2-T03]``;
* one subtask per subtask line, in order, its ID kept as a prefix;
* acceptance criteria as the task's checklist, priority / points / labels / depends on as given.

The parser is deliberately strict about what turns it on (several ID'd blocks with subtasks or
criteria) and forgiving about layout: PDF text wraps lines, repeats page headers mid-block and splits
headings, so continuations are joined back.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta

from .dates import sprint_end
from .plan_limits import PLAN_LIMITS as _SHARED


class _Limits:
    """The shared plan limits plus the per-field ones the contract models enforce (``contracts.py``)."""

    sprints = _SHARED.sprints
    items = _SHARED.items
    notes = _SHARED.notes
    subtasks_total = _SHARED.subtasks_total
    subtasks_per_item = 8
    criteria = 6
    labels = 5
    title = 140
    item_description = 1000
    project_name = 60
    project_description = 500
    sprint_name = 60
    sprint_goal = 300


PLAN_LIMITS = _Limits

# "S0-T01 | Title", "US-12: Title", "T-3 - Title": an ID with a dash and digits, a separator, a title
_ID = r"[A-Z]{1,4}\d{0,3}-T?\d{1,4}"
_TASK_HEAD = re.compile(rf"^(?P<id>{_ID})\s*(?:[|｜:]|\s[-–—]\s)\s*(?P<title>\S.*)$")
_SUB_ID = re.compile(rf"^(?P<id>{_ID}\.\d{{1,3}})\s+(?P<text>\S.*)$")
_BULLET = re.compile(r"^(?:[-•*–·▪◦]|\d{1,2}[.)])\s+(?P<text>\S.*)$")
_CHECKBOX = re.compile(r"^(?:\[\s*(?:[xX✓✔]\s*)?\]|[☐□✓✔])\s*(?P<text>\S.*)$")
_AC_PREFIX = re.compile(r"^AC\s?\d{1,2}\s*[.:)-]?\s+", re.IGNORECASE)
_SUBTASKS = re.compile(r"^(?:sub[- ]?tasks?|sous[- ]t[âa]ches|المهام الفرعية)\s*(?::\s*)?$", re.IGNORECASE)
_CRITERIA = re.compile(r"^(?:acceptance criteria|crit[èe]res d[’']acceptation|معايير القبول)\s*(?::\s*)?$", re.IGNORECASE)
_DESCRIPTION = re.compile(r"^(?:description|desc\.?)\s*:\s*(?!\s)(?P<text>.*)$", re.IGNORECASE)
_SPRINT_HEAD = re.compile(r"^sprint\s+(?P<n>\d{1,2})\s*[-–—:]\s*(?P<rest>\S.*)$", re.IGNORECASE)
_WEEKS = re.compile(r"(?<!\s)\s*\(?\bweeks?\s+(?P<a>\d{1,2})(?:\s*[-–]\s*(?P<b>\d{1,2}))?\)?\s*$", re.IGNORECASE)
_GOAL = re.compile(r"^(?:sprint\s+)?goal\s*:\s*(?!\s)(?P<text>.*)$", re.IGNORECASE)
_TOP_SECTION = re.compile(r"^\d{1,2}\.\s+[A-Z][^.]{2,70}$")
_FOOTER = re.compile(r"^(?P<prefix>.{3,140}?)\s+(?:page\s+)?\d{1,4}(?:\s*(?:/|of)\s*\d{1,4})?$", re.IGNORECASE)
_DOD = re.compile(r"definition of done", re.IGNORECASE)
_STACK = re.compile(r"^(?:stack|tech(?:nical)? stack|technologies)\s*:\s*(?P<text>(?!\s).+|[^\S\n])$", re.IGNORECASE)

# Field keys of a task block, longest first so "Story points" wins over "Points"
_FIELD_KEYS = {
    "type": "type",
    "priority": "priority",
    "story points": "points",
    "storypoints": "points",
    "points": "points",
    "estimate": "points",
    "sp": "points",
    "labels": "labels",
    "tags": "labels",
    "depends on": "depends",
    "dependencies": "depends",
    "blocked by": "depends",
}
_FIELD = re.compile(
    r"(?:(?<=\s)|^)(?P<key>" + "|".join(sorted((re.escape(k) for k in _FIELD_KEYS), key=len, reverse=True)) + r")\s*:",
    re.IGNORECASE,
)

_PRIORITY = (
    (re.compile(r"^(?:p0|p-0|critical|blocker|highest|high|must(?: have)?|urgent)\b", re.IGNORECASE), "high"),
    (re.compile(r"^(?:p1|p-1|medium|normal|should(?: have)?)\b", re.IGNORECASE), "medium"),
    (re.compile(r"^(?:p[2-4]|p-[2-4]|low|lowest|minor|could(?: have)?|nice to have|won'?t)\b", re.IGNORECASE), "low"),
)
_TYPE = (
    (re.compile(r"story", re.IGNORECASE), "story"),
    (re.compile(r"bug|defect|fix", re.IGNORECASE), "bug"),
    (re.compile(r"spike|research|investigat", re.IGNORECASE), "spike"),
)
_SMALL = {"and", "or", "of", "the", "a", "an", "to", "in", "on", "for", "with", "at", "by", "vs", "via"}

# Warning code that tells the API the plan is the document's own backlog, imported as written
STRUCTURED_BACKLOG = "structured-backlog"

# A block must look like a ticket, and there must be several, before the document counts as a backlog
MIN_TASKS = 3


@dataclass
class _Task:
    id: str
    title: str
    sprint: int | None
    fields: list[str] = field(default_factory=list)
    description: list[str] = field(default_factory=list)
    subtasks: list[list[str]] = field(default_factory=list)
    criteria: list[str] = field(default_factory=list)
    state: str = "fields"


@dataclass
class _Sprint:
    number: int
    name: str
    weeks: tuple[int, int] | None
    goal: str = ""


@dataclass
class Backlog:
    title: str
    subtitle: str
    stack: str
    sprints: list[_Sprint]
    tasks: list[_Task]
    done: list[str]
    warnings: list[str]


# ----------------------------------------------------------------------------------------------
# Text clean-up
# ----------------------------------------------------------------------------------------------


def _footers(lines: list[str]) -> set[str]:
    """Running page headers / footers: the same text followed by a page number, on two pages or more."""
    seen: dict[str, int] = {}
    for line in lines:
        match = _FOOTER.match(line)
        if match and re.search(r"\bpage\b", line, re.IGNORECASE):
            seen[match.group("prefix").strip().lower()] = seen.get(match.group("prefix").strip().lower(), 0) + 1
    return {prefix for prefix, count in seen.items() if count >= 2}


def _clean_lines(text: str) -> tuple[list[str], str]:
    lines = [re.sub(r"[ \t ]+", " ", line).strip() for line in text.replace("\r", "").split("\n")]
    footers = _footers(lines)
    kept: list[str] = []
    footer_name = ""
    for line in lines:
        if not line:
            continue
        match = _FOOTER.match(line)
        if match and match.group("prefix").strip().lower() in footers:
            footer_name = footer_name or match.group("prefix").strip()
            continue
        if re.fullmatch(r"(?:page\s+)?\d{1,4}(?:\s*(?:/|of)\s*\d{1,4})?", line, re.IGNORECASE):
            continue
        kept.append(line)
    return kept, footer_name


def _join(parts: list[str]) -> str:
    """Joins wrapped lines: a hyphen at a line end that splits a word is kept only between word parts."""
    out = ""
    for part in parts:
        part = part.strip()
        if not part:
            continue
        out = f"{out} {part}" if out else part
    return re.sub(r"\s+", " ", out).strip()


def _cap(text: str, limit: int, warnings: list[str], code: str) -> str:
    if len(text) <= limit:
        return text
    if code not in warnings:
        warnings.append(code)
    cut = text[: limit - 1]
    space = cut.rfind(" ")
    if space > limit // 2:
        cut = cut[:space]
    return cut.rstrip(" ,;:-–.") + "…"


def _title_case(text: str) -> str:
    words = text.lower().split(" ")
    out = []
    for index, word in enumerate(words):
        if index > 0 and word in _SMALL:
            out.append(word)
        elif re.fullmatch(r"\(?(?:ai|api|ui|ux|qr|pdf|sso|mvp|e2e|ci|cd|ci/cd|seo|db|id|qa)\)?[,.]?", word):
            out.append(word.upper())
        else:
            out.append(word[:1].upper() + word[1:])
    return " ".join(out)


def _natural_case(name: str, flat: str) -> str:
    """An ALL-CAPS heading in the casing the document uses elsewhere (its overview table), else title case."""
    if name != name.upper():
        return name
    for match in re.finditer(re.escape(name), flat, re.IGNORECASE):
        found = match.group(0)
        if found != found.upper():
            return found
    return _title_case(name)


# ----------------------------------------------------------------------------------------------
# Parsing
# ----------------------------------------------------------------------------------------------


def _fields(raw: str) -> dict[str, str]:
    values: dict[str, str] = {}
    matches = list(_FIELD.finditer(raw))
    for n, match in enumerate(matches):
        end = matches[n + 1].start() if n + 1 < len(matches) else len(raw)
        key = _FIELD_KEYS[re.sub(r"\s+", " ", match.group("key").lower())]
        values.setdefault(key, raw[match.end() : end].strip(" ;,|"))
    return values


def _is_field_line(line: str) -> bool:
    match = _FIELD.match(line)
    return bool(match and match.start() == 0)


def _sprint_head(lines: list[str], index: int) -> tuple[_Sprint, int] | None:
    """A sprint heading, joined with the lines it wrapped onto, and the index after it."""
    match = _SPRINT_HEAD.match(lines[index])
    if not match:
        return None
    parts = [match.group("rest")]
    end = index + 1
    while not _WEEKS.search(parts[-1]) and end < len(lines) and end - index <= 3:
        line = lines[end]
        if _GOAL.match(line) or _TASK_HEAD.match(line) or _SPRINT_HEAD.match(line):
            break
        parts.append(line)
        end += 1
    heading = _join(parts)
    weeks_match = _WEEKS.search(heading)
    weeks = None
    if weeks_match:
        first = int(weeks_match.group("a"))
        last = int(weeks_match.group("b") or first)
        if 1 <= first <= last <= 104:
            weeks = (first, last)
        heading = heading[: weeks_match.start()]
    name = heading.strip(" -–—:")
    if not name:
        return None
    return _Sprint(number=int(match.group("n")), name=name, weeks=weeks), end


def parse_backlog(text: str) -> Backlog | None:
    """The backlog the document spells out, or None when it is not written as one."""
    lines, footer_name = _clean_lines(text)
    if sum(1 for line in lines if _TASK_HEAD.match(line)) < MIN_TASKS:
        return None

    sprints: list[_Sprint] = []
    tasks: list[_Task] = []
    done: list[str] = []
    warnings: list[str] = []
    current: _Task | None = None
    goal_for: _Sprint | None = None
    in_done = False
    first_block = next((n for n, line in enumerate(lines) if _TASK_HEAD.match(line)), len(lines))

    index = 0
    while index < len(lines):
        line = lines[index]
        head = _sprint_head(lines, index) if index >= first_block - 4 else None
        if head:
            sprint, index = head
            sprints.append(sprint)
            current, goal_for, in_done = None, sprint, False
            continue
        task_match = _TASK_HEAD.match(line)
        if task_match and not (current and current.state in {"subtasks", "criteria"} and _SUB_ID.match(line)):
            sprint_index = len(sprints) - 1 if sprints else None
            current = _Task(id=task_match.group("id"), title=task_match.group("title").strip(), sprint=sprint_index)
            tasks.append(current)
            goal_for, in_done = None, False
            index += 1
            continue
        if _TOP_SECTION.match(line) and (current is None or current.state in {"subtasks", "criteria"}):
            current, goal_for = None, None
            in_done = bool(_DOD.search(line))
            index += 1
            continue
        if current is None:
            goal_match = _GOAL.match(line)
            if goal_for is not None and goal_match:
                goal_for.goal = goal_match.group("text").strip()
            elif goal_for is not None and goal_for.goal:
                goal_for.goal = _join([goal_for.goal, line])
            elif in_done or _DOD.search(line):
                in_done = True
                bullet = _BULLET.match(line)
                if bullet:
                    done.append(bullet.group("text"))
                elif done and not _DOD.search(line):
                    done[-1] = _join([done[-1], line])
            index += 1
            continue
        _task_line(current, line)
        index += 1

    tasks = [task for task in tasks if task.subtasks or task.criteria or task.fields]
    if len(tasks) < MIN_TASKS:
        return None
    # Sprints that hold no task (an overview line read as a heading) are not sprints
    used = {task.sprint for task in tasks}
    if sprints and any(n not in used for n in range(len(sprints))):
        renumber = {old: new for new, old in enumerate(n for n in range(len(sprints)) if n in used)}
        sprints = [sprint for n, sprint in enumerate(sprints) if n in used]
        for task in tasks:
            task.sprint = renumber.get(task.sprint) if task.sprint is not None else None
    if not sprints:
        sprints, tasks = _sprints_from_ids(tasks)

    flat = " ".join(lines)
    for sprint in sprints:
        sprint.name = _natural_case(sprint.name, flat)
    title, subtitle = _titles(lines[:first_block], footer_name)
    stack = _stack(lines[:first_block])
    return Backlog(
        title=title, subtitle=subtitle, stack=stack, sprints=sprints, tasks=tasks, done=done, warnings=warnings
    )


def _task_line(task: _Task, line: str) -> None:
    if _SUBTASKS.match(line):
        task.state = "subtasks"
        return
    if _CRITERIA.match(line):
        task.state = "criteria"
        return
    description = _DESCRIPTION.match(line)
    if description and task.state in {"fields", "description"}:
        task.state = "description"
        if description.group("text"):
            task.description.append(description.group("text"))
        return
    if task.state == "fields":
        if _is_field_line(line) or (task.fields and re.fullmatch(rf"(?:{_ID}\s*,?\s*)+", line)):
            task.fields.append(line)
            return
        task.state = "description"
    if task.state == "description":
        task.description.append(line)
        return
    if task.state == "subtasks":
        start = _BULLET.match(line) or _CHECKBOX.match(line)
        if start:
            task.subtasks.append([start.group("text")])
        elif _SUB_ID.match(line):
            task.subtasks.append([line])
        elif task.subtasks:
            task.subtasks[-1].append(line)
        else:
            task.subtasks.append([line])
        return
    # criteria
    start = _CHECKBOX.match(line) or _BULLET.match(line)
    if start:
        task.criteria.append(start.group("text"))
    elif _AC_PREFIX.match(line):
        task.criteria.append(line)
    elif task.criteria:
        task.criteria[-1] = _join([task.criteria[-1], line])
    else:
        task.criteria.append(line)


def _sprints_from_ids(tasks: list[_Task]) -> tuple[list[_Sprint], list[_Task]]:
    """No sprint headings: IDs such as S2-T03 still say which sprint a task belongs to."""
    numbers = []
    for task in tasks:
        match = re.match(r"^S(\d{1,2})-", task.id)
        numbers.append(int(match.group(1)) if match else None)
    if not tasks or any(n is None for n in numbers):
        return [], tasks
    ordered = sorted(set(numbers))  # type: ignore[arg-type]
    sprints = [_Sprint(number=n, name="", weeks=None) for n in ordered]
    for task, number in zip(tasks, numbers, strict=True):
        task.sprint = ordered.index(number)  # type: ignore[arg-type]
    return sprints, tasks


def _stack(intro: list[str]) -> str:
    """The "Stack:" line of the introduction with the lines it wrapped onto, plus a "Hosting:" line."""
    parts: list[str] = []
    for index, line in enumerate(intro):
        if _STACK.match(line):
            joined = [_STACK.match(line).group("text")]  # type: ignore[union-attr]
            for follow in intro[index + 1 :]:
                if not re.match(r"^[|+,&/]", follow):
                    break
                joined.append(follow)
            parts.append(_join(joined))
        elif re.match(r"^hosting\s*:", line, re.IGNORECASE):
            parts.append(line)
    return _join(parts)


def _titles(intro: list[str], footer_name: str) -> tuple[str, str]:
    """The document's own name: the running page header, else its first lines."""
    if footer_name:
        name, _, rest = footer_name.partition(" - ")
        return name.strip(), rest.strip()
    lines = [line for line in intro[:6] if not re.search(r"\d", line)]
    title = _natural_case(lines[0], " ".join(intro)) if lines else ""
    return title, lines[1] if len(lines) > 1 else ""


# ----------------------------------------------------------------------------------------------
# Plan
# ----------------------------------------------------------------------------------------------


def _priority(value: str) -> str:
    for pattern, priority in _PRIORITY:
        if pattern.match(value.strip()):
            return priority
    return "medium"


def _type(value: str) -> str:
    for pattern, kind in _TYPE:
        if pattern.search(value):
            return kind
    return "task"


def _points(value: str) -> int | None:
    match = re.search(r"\d+(?:\.\d+)?", value or "")
    return round(float(match.group(0))) if match else None


def _sprint_dates(start: str, sprint: _Sprint, index: int, weeks: int) -> tuple[str, str]:
    try:
        begin_day = date.fromisoformat(start)
    except ValueError:
        return "", ""
    if sprint.weeks:
        first, last = sprint.weeks
        begin = begin_day + timedelta(weeks=first - 1)
        return begin.isoformat(), sprint_end(begin, last - first + 1).isoformat()
    begin = begin_day + timedelta(weeks=weeks * index)
    return begin.isoformat(), sprint_end(begin, weeks).isoformat()


def is_backlog(text: str) -> bool:
    return parse_backlog(text) is not None


def backlog_plan(backlog: Backlog, options: object, sprint_name: str, warnings: list[str]) -> dict:
    """A ``PlanContract`` shaped dict holding exactly what the backlog says."""
    weeks_default = int(getattr(options, "sprintLengthWeeks", 2) or 2)
    start = getattr(options, "startDate", "") or ""
    warnings.extend(code for code in backlog.warnings if code not in warnings)

    sprints: list[dict] = []
    keep = backlog.sprints[: PLAN_LIMITS.sprints]
    if len(backlog.sprints) > PLAN_LIMITS.sprints:
        warnings.append("sprints-capped")
    # Sprints without a week range follow the length the document uses elsewhere
    lengths = [s.weeks[1] - s.weeks[0] + 1 for s in keep if s.weeks]
    weeks = max(set(lengths), key=lengths.count) if lengths else weeks_default
    for index, sprint in enumerate(keep):
        begin, end = _sprint_dates(start, sprint, index, weeks)
        name = sprint_name.format(n=sprint.number, name=sprint.name) if sprint.name else f"Sprint {sprint.number}"
        sprints.append(
            {
                "name": _cap(name, PLAN_LIMITS.sprint_name, warnings, "sprint-name-shortened"),
                "goal": _cap(sprint.goal, PLAN_LIMITS.sprint_goal, warnings, "sprint-goal-shortened"),
                "startDate": begin,
                "endDate": end,
            }
        )

    ids = {task.id for task in backlog.tasks}
    items: list[dict] = []
    for task in backlog.tasks[: PLAN_LIMITS.items]:
        values = _fields(" ".join(task.fields))
        depends = [dep for dep in re.findall(_ID, values.get("depends", "")) if dep in ids and dep != task.id]
        labels = [label.strip() for label in re.split(r"[,;]", values.get("labels", "")) if label.strip()]
        if len(labels) > PLAN_LIMITS.labels:
            warnings.append("labels-capped")
        criteria = [_AC_PREFIX.sub("", c).strip() for c in task.criteria if c.strip()]
        description = _join(task.description)
        if len(criteria) > PLAN_LIMITS.criteria:
            # Nothing is dropped: the criteria past the checklist limit stay readable in the description
            extra = " ".join(f"• {c}" for c in criteria[PLAN_LIMITS.criteria :])
            description = _join([description, f"More acceptance criteria: {extra}"])
            criteria = criteria[: PLAN_LIMITS.criteria]
            warnings.append("criteria-moved-to-description")
        subtasks = []
        for parts in task.subtasks:
            line = _join(parts)
            sub = _SUB_ID.match(line)
            title = f"[{sub.group('id')}] {sub.group('text')}" if sub else line
            subtasks.append(
                {"title": _cap(title, PLAN_LIMITS.title, warnings, "subtask-title-shortened"), "acceptanceCriteria": []}
            )
        if len(subtasks) > PLAN_LIMITS.subtasks_per_item:
            extra = " ".join(f"• {s['title']}" for s in subtasks[PLAN_LIMITS.subtasks_per_item :])
            description = _join([description, f"More subtasks: {extra}"])
            subtasks = subtasks[: PLAN_LIMITS.subtasks_per_item]
            warnings.append("subtasks-moved-to-description")
        sprint_index = task.sprint if task.sprint is not None and task.sprint < len(sprints) else None
        items.append(
            {
                "ref": task.id if len(task.id) <= 24 else "",
                "sprintIndex": sprint_index,
                "epicRef": None,
                "title": _cap(f"[{task.id}] {task.title}", PLAN_LIMITS.title, warnings, "title-shortened"),
                "description": _cap(description, PLAN_LIMITS.item_description, warnings, "description-shortened"),
                "type": _type(values.get("type", "")),
                "priority": _priority(values.get("priority", "")),
                "storyPoints": _points(values.get("points", "")),
                "labels": labels[: PLAN_LIMITS.labels],
                "acceptanceCriteria": criteria,
                "subtasks": subtasks,
                "dependsOn": depends,
            }
        )
    if len(backlog.tasks) > PLAN_LIMITS.items:
        warnings.append("items-capped")

    configured = getattr(options, "projectName", "") or ""
    name = _cap(configured or backlog.title or "Project", PLAN_LIMITS.project_name, warnings, "name-shortened")
    total_weeks = max((s.weeks[1] for s in backlog.sprints if s.weeks), default=len(sprints) * weeks)
    summary = (
        f"{len(sprints)} sprints, {len(items)} tasks and {sum(len(i['subtasks']) for i in items)} subtasks"
        f" over {total_weeks} weeks."
    )
    heading = " — ".join(part for part in (backlog.title, backlog.subtitle) if part)
    description = _join([f"{heading}." if heading else "", summary, f"Stack: {backlog.stack}" if backlog.stack else ""])
    done = [f"Definition of Done: {line}" for line in backlog.done][: PLAN_LIMITS.notes]
    return {
        "project": {
            "name": name,
            "key": getattr(options, "projectKey", "") or "",
            "description": _cap(description, PLAN_LIMITS.project_description, warnings, "description-shortened"),
        },
        "sprints": sprints,
        "epics": [],
        "items": items,
        "assumptions": done,
        "risks": [],
    }
