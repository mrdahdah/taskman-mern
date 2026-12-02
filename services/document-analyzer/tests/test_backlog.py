"""Exact import of a document written as a backlog (sprints, ID'd tasks, subtasks, criteria)."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.backlog import STRUCTURED_BACKLOG, parse_backlog
from app.contracts import PlanContract
from app.rules import extract_documents

# The layout of a real backlog PDF once its text is extracted: a running page header with a page number,
# an overview table with the sprint names in normal case, ALL-CAPS sprint headings that wrap, field lines
# that wrap ("Depends on: S1-T01,\nS1-T02"), criteria that wrap, and a closing Definition of Done.
BACKLOG = """\
Shop App - Product Backlog & Sprint Plan Page 1
SHOP APP
Product Backlog & Sprint Plan
Stack: React + TypeScript | Node + Express
| PostgreSQL + Prisma
Hosting: Vercel, Railway.

Shop App - Product Backlog & Sprint Plan Page 2
2. Sprint Overview
Sprint Name Weeks Goal Tasks Pts
Sprint 0 Foundation & Project
Setup
Weeks 1-2 A running skeleton. 2 8
Sprint 1 Checkout & Payments
(no AI)
Weeks 3-4 Customers can pay. 3 11

Shop App - Product Backlog & Sprint Plan Page 3
3. Sprint Backlog
SPRINT 0 - FOUNDATION & PROJECT SETUP Weeks 1-2
Sprint goal: A running skeleton with CI, a database and
a deploy pipeline.
S0-T01 | Monorepo & tooling setup
Type: Task Priority: P0 Story points: 3 Labels: setup, devops Depends on: -
Description: Create the workspace with the web app, the API and shared types.
Subtasks
- S0-T01.1 Initialise pnpm workspaces with apps/web, apps/api and
packages/shared
- S0-T01.2 Configure ESLint and Prettier
Acceptance criteria
[ ] AC1 Given a fresh clone, when a developer runs pnpm dev, then web and api start
without errors
[ ] AC2 Given a commit with lint errors, when committed, then the hook blocks it
S0-T02 | Database and migrations
Type: Story Priority: P1 Story points: 5 Labels: backend, database Depends on: S0-T01
Description: Postgres with Prisma and the first migration.

Shop App - Product Backlog & Sprint Plan Page 4
Subtasks
- S0-T02.1 Prisma schema for users and orders
- S0-T02.2 Seed script
- S0-T02.3 Migration in CI
Acceptance criteria
[ ] AC1 Given an empty database, when migrations run, then all tables exist
SPRINT 1 - CHECKOUT & PAYMENTS (NO
AI) Weeks 3-4
Sprint goal: Customers can pay.
S1-T01 | Cart
Type: Task Priority: P0 Story points: 3 Labels: frontend Depends on: S0-T02
Description: Add, remove and update items.
Subtasks
- S1-T01.1 Cart state
- S1-T01.2 Cart page
Acceptance criteria
[ ] AC1 Given an item, when added, then the cart count goes up
S1-T02 | Payment provider
Type: Task Priority: P0 Story points: 5 Labels: backend, payments Depends on: S1-T01
Description: Card payments in test mode.
Subtasks
- S1-T02.1 Checkout session endpoint
- S1-T02.2 Webhook with signature check
Acceptance criteria
[ ] AC1 Given a paid session, when the webhook arrives, then the order is marked paid
[ ] AC2 Given a forged webhook, when it arrives, then it is refused
S1-T03 | Order confirmation e-mail
Type: Task Priority: P2 Story points: 3 Labels: backend
Depends on: S1-T01,
S1-T02
Description: Send a receipt once the order is paid.
Subtasks
- S1-T03.1 E-mail template
- S1-T03.2 Send on the paid event
Acceptance criteria
[ ] AC1 Given a paid order, when confirmed, then the customer receives a receipt

Shop App - Product Backlog & Sprint Plan Page 5
4. Global Definition of Done
• Code reviewed and merged through a pull request.
• Tests pass in CI.
"""

OPTIONS = SimpleNamespace(
    sprintLengthWeeks=1, startDate="2027-01-04", projectName="", projectKey="", language="en", teamSize=4
)


@pytest.fixture(scope="module")
def imported() -> tuple[dict, list[str]]:
    plan, warnings = extract_documents([(BACKLOG, "backlog.pdf")], OPTIONS)
    # What the API receives went through the contract: it must pass unchanged
    return PlanContract.model_validate(plan).model_dump(), warnings


def test_a_plain_specification_is_not_a_backlog() -> None:
    assert parse_backlog("The system shall let users log in.\nUsers can reset their password.") is None


def test_the_backlog_is_imported_exactly(imported: tuple[dict, list[str]]) -> None:
    plan, warnings = imported
    assert STRUCTURED_BACKLOG in warnings
    assert len(plan["sprints"]) == 2
    assert [i["ref"] for i in plan["items"]] == ["S0-T01", "S0-T02", "S1-T01", "S1-T02", "S1-T03"]
    assert [len(i["subtasks"]) for i in plan["items"]] == [2, 3, 2, 2, 2]
    assert [len(i["acceptanceCriteria"]) for i in plan["items"]] == [2, 1, 1, 2, 1]
    assert [i["storyPoints"] for i in plan["items"]] == [3, 5, 3, 5, 3]
    assert [i["sprintIndex"] for i in plan["items"]] == [0, 0, 1, 1, 1]
    assert plan["epics"] == []


def test_sprints_keep_their_name_goal_and_weeks(imported: tuple[dict, list[str]]) -> None:
    sprints = imported[0]["sprints"]
    # The ALL-CAPS heading takes the casing of the overview table, the wrapped heading is joined back
    assert [s["name"] for s in sprints] == [
        "Sprint 0: Foundation & Project Setup",
        "Sprint 1: Checkout & Payments (no AI)",
    ]
    assert sprints[0]["goal"] == "A running skeleton with CI, a database and a deploy pipeline."
    # "Weeks 1-2" and "Weeks 3-4" win over the 1-week option
    assert (sprints[0]["startDate"], sprints[0]["endDate"]) == ("2027-01-04", "2027-01-17")
    assert (sprints[1]["startDate"], sprints[1]["endDate"]) == ("2027-01-18", "2027-01-31")


def test_tickets_keep_their_ids_fields_and_wrapped_text(imported: tuple[dict, list[str]]) -> None:
    first, second, _, _, last = imported[0]["items"]
    assert first["title"] == "[S0-T01] Monorepo & tooling setup"
    assert (
        first["subtasks"][0]["title"]
        == "[S0-T01.1] Initialise pnpm workspaces with apps/web, apps/api and packages/shared"
    )
    assert first["acceptanceCriteria"][0] == (
        "Given a fresh clone, when a developer runs pnpm dev, then web and api start without errors"
    )
    assert first["description"] == "Create the workspace with the web app, the API and shared types."
    assert (first["priority"], first["labels"], first["type"], first["dependsOn"]) == (
        "high",
        ["setup", "devops"],
        "task",
        [],
    )
    # A page header in the middle of a block is not part of it
    assert second["subtasks"][0]["title"] == "[S0-T02.1] Prisma schema for users and orders"
    assert (second["type"], second["priority"], second["dependsOn"]) == ("story", "medium", ["S0-T01"])
    # "Depends on" wrapped over two lines
    assert (last["priority"], last["dependsOn"]) == ("low", ["S1-T01", "S1-T02"])


def test_project_and_definition_of_done(imported: tuple[dict, list[str]]) -> None:
    plan = imported[0]
    assert plan["project"]["name"] == "Shop App"
    assert plan["project"]["key"] == "SA"
    description = plan["project"]["description"]
    assert description.startswith(
        "Shop App — Product Backlog & Sprint Plan. 2 sprints, 5 tasks and 11 subtasks over 4 weeks."
    )
    assert "PostgreSQL + Prisma" in description and "Hosting: Vercel, Railway." in description
    assert plan["assumptions"] == [
        "Definition of Done: Code reviewed and merged through a pull request.",
        "Definition of Done: Tests pass in CI.",
    ]


def test_another_document_goes_to_the_product_backlog() -> None:
    notes = "Requirements\nThe system shall send a weekly sales report to the owner.\n"
    plan, warnings = extract_documents([(BACKLOG, "backlog.pdf"), (notes, "notes.txt")], OPTIONS)
    plan = PlanContract.model_validate(plan).model_dump()
    assert "other-documents-in-backlog" in warnings
    assert [i["ref"] for i in plan["items"][:5]] == ["S0-T01", "S0-T02", "S1-T01", "S1-T02", "S1-T03"]
    extra = plan["items"][5:]
    assert extra and all(i["sprintIndex"] is None for i in extra)


def test_an_unknown_dependency_is_dropped() -> None:
    text = BACKLOG.replace("Depends on: S0-T02", "Depends on: S9-T99")
    plan, _ = extract_documents([(text, "backlog.pdf")], OPTIONS)
    plan = PlanContract.model_validate(plan).model_dump()
    assert next(i for i in plan["items"] if i["ref"] == "S1-T01")["dependsOn"] == []
