"""Roadmap phases -> sprints: one sprint per phase, items assigned by keyword overlap.

Pure functions. A roadmap is a section titled roadmap / phases / milestones / timeline whose body lists
numbered phases ("1. Auth and dashboard ...", "3b. Remaining generators ..."), each with a name, what to
build and optionally a "done when" outcome. PDF text flattens the table, so the three columns arrive as
one run of words; ``parse_phases`` splits them with the same cues a reader uses (the name stops at the
first capitalised word that is not part of a coordination, the outcome starts at a capitalised clause
with a verb).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_I = re.IGNORECASE

ROADMAP_TITLE = re.compile(
    r"\b(?:roadmap|phases?|milestones?|timeline|release plan|delivery plan|feuille de route|"
    r"calendrier|plan de livraison)\b|خارطة الطريق",
    _I,
)
FOUNDATION = re.compile(
    r"\b(?:set ?up|infrastructure|architecture|foundations?|auth\w*|log ?in|sign ?up|accounts?|"
    r"data model|schema|database|upload\w*|ingestion|onboarding|configuration|installation|"
    r"comptes?|authentification|connexion)\b|مصادقة|حساب",
    _I,
)

_STOP = {
    "the", "and", "for", "with", "from", "that", "this", "are", "not", "all", "any", "can", "per",
    "one", "its", "into", "each", "when", "then", "than", "also", "only", "first", "end", "has",
    "have", "will", "must", "should", "shall", "was", "were", "been", "your", "their", "them",
    "les", "des", "une", "pour", "avec", "dans", "sur", "par", "est", "sont",
}
_MARKER = re.compile(r"(?<!\S)(\d{1,2}[a-z]?)[.)](?=\s+\S)", _I)
_NAME_BREAK_BEFORE = {"and", "+", "&", "or", "et", "-", "–", "the", "/", "to", "of", "for", "in", "with"}
_DONE_VERBS = re.compile(
    r"\b(?:can|become|becomes|produces?|fills?|edits?|downloads?|plays?|sees?|works?|returns?|shows?|"
    r"are|is|pass(?:es)?|runs?|sends?|receives?|gets?|opens?|loads?|appears?|exists?)\b",
    _I,
)


@dataclass(frozen=True)
class Phase:
    name: str
    build: str
    done: str


_SUFFIXES = (
    "ations", "ation", "ators", "ator", "ates", "ate", "ions", "ion", "ings", "ing", "ors", "or", "ers", "er",
    "ed", "es", "s", "e",
)
_GENERIC = {
    "build", "implement", "add", "module", "endpoint", "endpoints", "get", "post", "put", "patch", "delete",
    "id", "use", "make", "create", "write", "test", "tests",
}


def _stem(word: str) -> str:
    for attempt in range(2):
        if len(word) <= (4 if attempt == 0 else 5):
            break
        for suffix in _SUFFIXES:
            if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                word = word[: -len(suffix)]
                break
        else:
            break
    return word


def stems(text: str) -> set[str]:
    """Stemmed words: CamelCase, slashes and hyphens split, lower-cased, plurals / -ing / -ion removed.

    ``QuizGenerator`` -> quiz, gener; ``GET /lessons/:id/results`` -> lesson, result; ``extraction`` and
    ``extract`` meet at ``extract``.
    """
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text)
    spaced = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", spaced)
    words = re.findall(r"[A-Za-zÀ-ÿ]+", spaced.lower())
    return {
        stem
        for stem in (_stem(w) for w in words if w not in _STOP and w not in _GENERIC)
        if len(stem) >= 3
    }


def _split_name(segment: str) -> tuple[str, str]:
    words = segment.split()
    for sep in (" — ", " – ", ": "):
        head, found, tail = segment.partition(sep)
        if found and len(head.split()) <= 8:
            return head.strip(), tail.strip()
    cut = min(len(words), 6)
    for index in range(1, min(len(words), 8)):
        word, previous = words[index], words[index - 1]
        if word[:1].isupper() and previous.lower() not in _NAME_BREAK_BEFORE and not previous.endswith(("+", "/")):
            cut = index
            break
    return " ".join(words[:cut]).strip(" -–:"), " ".join(words[cut:])


def _split_done(rest: str) -> tuple[str, str]:
    """Build text and "done when" outcome of a flattened phase row (outcome may be empty)."""
    words = rest.split()
    for index in range(1, len(words)):
        word, previous = words[index], words[index - 1]
        if not word[:1].isupper() or not previous[:1].islower() or previous.endswith((",", ";", ":")):
            continue
        tail = words[index:]
        if len(tail) <= 14 and _DONE_VERBS.search(" ".join(tail)):
            return " ".join(words[:index]), " ".join(tail)
    return rest, ""


def parse_phases(text: str) -> list[Phase]:
    """The numbered phases found in the body of a roadmap section, in order."""
    markers = []
    last = -1
    for match in _MARKER.finditer(text):
        number = int(re.match(r"\d+", match.group(1)).group(0))  # type: ignore[union-attr]
        if number >= last and number - max(last, 0) <= 2:
            markers.append(match)
            last = number
    phases: list[Phase] = []
    for index, match in enumerate(markers):
        end = markers[index + 1].start() if index + 1 < len(markers) else len(text)
        segment = re.sub(r"\s+", " ", text[match.end():end]).strip()
        if not segment:
            continue
        name, rest = _split_name(segment)
        build, done = _split_done(rest)
        if name:
            phases.append(Phase(name=name, build=build, done=done))
    return phases if len(phases) >= 2 else []


def _phase_weights(phase: Phase) -> dict[str, float]:
    weights = {stem: 1.0 for stem in stems(f"{phase.build} {phase.done}")}
    weights.update({stem: 2.0 for stem in stems(phase.name)})
    return weights


def _item_weights(item: dict, common: set[str]) -> dict[str, float]:
    weights = {stem: 1.0 for stem in stems(item.get("_epic") or "")}
    weights.update({stem: 1.0 for stem in stems(item["description"])})
    weights.update({stem: 3.0 for stem in stems(item["title"])})
    return {stem: weight for stem, weight in weights.items() if stem not in common}


def _overlap(weights: dict[str, float], phase: dict[str, float]) -> float:
    return sum(weight * phase[stem] for stem, weight in weights.items() if stem in phase)


def assign_phases(items: list[dict], phases: list[Phase]) -> list[Phase]:
    """Sets ``sprintIndex`` on every item and returns the phases that kept at least one item.

    An item goes to the phase whose name, build text and "done when" text share the most words with its
    title (counted three times), description and epic. Cross-cutting work that matches no phase
    (logging, quotas, deployment) goes to the final phase, and only foundations (auth, setup, schema)
    to the first one.
    """
    ordered = sorted(items, key=lambda i: i["_order"])
    weights = [_phase_weights(phase) for phase in phases]
    # Words that run through the whole document ("lesson") say nothing about a phase
    seen: dict[str, int] = {}
    for item in items:
        for stem in stems(item["title"]) | stems(item["description"]):
            seen[stem] = seen.get(stem, 0) + 1
    common = {stem for stem, count in seen.items() if len(items) >= 10 and count / len(items) >= 0.2}
    own = {id(i): [_overlap(_item_weights(i, common), w) for w in weights] for i in items}
    work = [i for i in ordered if i["priority"] != "low"]
    for item in items:
        item["sprintIndex"] = None
    matched = sum(1 for i in work if max(own[id(i)]) > 0)
    if work and matched / len(work) < 0.3:
        # Nothing in the document talks about the phases: spread the work over them in reading order
        for position, item in enumerate(work):
            item["sprintIndex"] = position * len(phases) // len(work)
    else:
        for item in work:
            row = own[id(item)]
            if max(row) > 0:
                best = max(row)
                ties = [n for n, value in enumerate(row) if value == best]
                # A clear match keeps the first phase; weak evidence goes to the last phase it helps
                index = ties[0] if best >= 3 else ties[-1]
            elif FOUNDATION.search(item["title"]):
                index = 0
            else:
                index = len(phases) - 1  # cross-cutting work (logging, quotas, deployment) closes the project
            item["sprintIndex"] = index
    # A phase nobody matched borrows its best candidate from a busier sprint, or disappears
    for index in range(len(phases)):
        if any(i["sprintIndex"] == index for i in work):
            continue
        busy = [i for i in work if sum(1 for j in work if j["sprintIndex"] == i["sprintIndex"]) > 1]
        busy.sort(key=lambda i: -own[id(i)][index])
        if busy and own[id(busy[0])][index] > 0:
            busy[0]["sprintIndex"] = index
    used = sorted({i["sprintIndex"] for i in work if i["sprintIndex"] is not None})
    remap = {old: new for new, old in enumerate(used)}
    for item in work:
        item["sprintIndex"] = remap[item["sprintIndex"]]
    return [phases[old] for old in used]


def merge_trailing(phases: list[Phase], limit: int) -> list[Phase]:
    """More phases than sprints: the trailing ones become one sprint named after all of them."""
    if len(phases) <= limit:
        return phases
    head, tail = phases[: limit - 1], phases[limit - 1:]
    merged = Phase(
        name=" + ".join(p.name for p in tail),
        build=" ".join(p.build for p in tail if p.build),
        done=" ".join(p.done for p in tail if p.done),
    )
    return [*head, merged]
