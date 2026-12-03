"""Sprint dates, with the same convention as the web app (services/api/src/utils/ai/plan/dates.ts).

A sprint that starts on a Monday is a run of working weeks: it ends on the Friday of its last week (a two-week
sprint from Monday 7 December ends on Friday 18 December). A sprint that starts on another day ends the day
before the next one would start.
"""

from __future__ import annotations

from datetime import date, timedelta


def sprint_end(begin: date, weeks: int) -> date:
    return begin + timedelta(days=weeks * 7 - (3 if begin.weekday() == 0 else 1))
