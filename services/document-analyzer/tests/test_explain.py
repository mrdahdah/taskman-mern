"""The rules engine explains what it found (for the plan's "How this plan was made" view)."""

from __future__ import annotations

from fastapi.testclient import TestClient
from test_analyze import TOKEN, settings
from test_backlog import BACKLOG, OPTIONS

from app.contracts import PlanContract
from app.explain import explain
from app.main import create_app
from app.rules import extract_documents

SPEC = (
    "# Shop\n## Checkout\nThe system shall let customers pay by card.\n"
    "As a customer, I want to save my cart so that I can buy later.\nMust have: order history.\n"
)


def _explained(text: str) -> dict:
    plan, warnings = extract_documents([(text, "doc.md")], OPTIONS)
    return explain([text], PlanContract.model_validate(plan).model_dump(), warnings)


def test_a_specification_reports_what_the_rules_read() -> None:
    codes = {f["code"]: f.get("count") for f in _explained(SPEC)["findings"]}
    assert codes["headings"] == 2
    assert codes["requirements"] >= 2
    assert codes["user_stories"] == 1
    assert codes["moscow"] == 1


def test_a_backlog_reports_what_was_imported() -> None:
    codes = {f["code"]: f.get("count") for f in _explained(BACKLOG)["findings"]}
    assert codes == {"backlog_sprints": 2, "backlog_tasks": 5, "backlog_subtasks": 11}


def test_the_extract_route_returns_the_trace() -> None:
    body = {
        "contractVersion": 1,
        "requestId": "explain-1",
        "document": {"fileName": "spec.md", "mimeType": "text/markdown", "text": SPEC},
        "options": {"sprintLengthWeeks": 2, "startDate": "2027-01-04", "language": "en"},
    }
    with TestClient(create_app(settings())) as client:
        response = client.post("/v1/plans:extract", json=body, headers={"Authorization": f"Bearer {TOKEN}"})
    assert response.status_code == 200, response.text
    trace = response.json()["trace"]
    assert any(finding["code"] == "requirements" for finding in trace["findings"])
    assert trace["explain"] == []
