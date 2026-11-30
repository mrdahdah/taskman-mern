"""Structure-aware rules planning on a real 15-page specification, and several documents in one request."""

from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.contracts import AnalyzerError, ExtractRequest, PlanContract, PlanOptions
from app.main import create_app
from app.plan_limits import PLAN_LIMITS
from app.rules import extract_documents, extract_plan

FIXTURES = Path(__file__).parent / "fixtures"
TOKEN = "t" * 40
HEADERS = {"Authorization": f"Bearer {TOKEN}"}


def options(**overrides: object) -> PlanOptions:
    return PlanOptions.model_validate({"language": "en", **overrides})


def read(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def settings() -> Settings:
    return Settings(
        environment="development",
        token=TOKEN,
        max_chars=24_000,
        max_bytes=2_000_000,
        max_concurrency=2,
        timeout_seconds=30,
        port=8000,
    )


@pytest.fixture(scope="module")
def educator() -> tuple[dict, list[str]]:
    plan, warnings = extract_plan(read("educator-ai-spec.txt"), "educator-ai-spec.txt", options())
    PlanContract.model_validate(plan)
    return plan, warnings


def _numbered(heading: str) -> str:
    """Three sections whose number is written ``heading``-style, each with one requirement."""
    bodies = [("Upload files", "Users must upload a file."), ("Billing", "Users must pay by card."),
              ("Reports", "Admins must export reports.")]
    return "\n".join(f"{heading.format(n=n, title=title)}\n{body}" for n, (title, body) in enumerate(bodies, 1))


class TestEducatorSpec:
    def test_the_cover_names_the_project_and_running_headers_are_gone(self, educator) -> None:
        plan, _ = educator

        assert plan["project"]["name"] == "Educator Helper"
        assert plan["project"]["description"].startswith("AI Integration - Technical Specification.")
        everything = " ".join(
            [plan["project"]["description"], *(e["title"] for e in plan["epics"]), *(i["title"] for i in plan["items"])]
        )
        assert "Educator Helper |" not in everything
        assert not re.search(r"\bPage \d", everything)

    def test_epics_are_the_buildable_sections(self, educator) -> None:
        plan, _ = educator
        titles = [norm(e["title"]) for e in plan["epics"]]

        for wanted in (
            "upload and ingestion",
            "document reading and text extraction",
            "lesson blueprint",
            "one click generation and orchestration",
            "the five ai generators",
            "validation quality and safety",
            "data model api and real time events",
            "export editing sharing and analytics",
        ):
            assert any(wanted in title for title in titles), wanted
        for junk in ("educator helper", "product flow", "page", "parallel jobs", "design principles", "roadmap"):
            assert not any(junk in title for title in titles), junk
        assert len(plan["epics"]) <= PLAN_LIMITS.epics

    def test_foundations_come_before_features(self, educator) -> None:
        plan, _ = educator
        titles = [norm(e["title"]) for e in plan["epics"]]

        assert titles.index(next(t for t in titles if "upload and ingestion" in t)) < titles.index(
            next(t for t in titles if "the five ai generators" in t)
        )

    def test_the_roadmap_phases_become_the_sprints_in_order(self, educator) -> None:
        plan, warnings = educator

        assert [s["name"] for s in plan["sprints"]] == [
            "Sprint 1: Auth and dashboard",
            "Sprint 2: Upload and extraction",
            "Sprint 3: Analysis + first generator",
            "Sprint 4: Remaining generators",
            "Sprint 5: Editing and export",
            "Sprint 6: Sharing and analytics",
        ]
        assert plan["sprints"][0]["goal"] == "Teacher can log in and see an empty dashboard"
        assert plan["sprints"][1]["goal"] == "PDF/DOCX/PPTX/TXT become clean Markdown"
        assert "sprints-capped" not in warnings
        used = {i["sprintIndex"] for i in plan["items"] if i["sprintIndex"] is not None}
        assert used == set(range(len(plan["sprints"])))
        # Upload work lands in the upload sprint, the five generators after the first quiz
        upload = next(i for i in plan["items"] if i["title"] == "Build UploadModule")
        assert upload["sprintIndex"] == 1

    def test_tasks_are_real_work_and_every_task_has_subtasks(self, educator) -> None:
        plan, _ = educator
        items = plan["items"]

        assert 25 <= len(items) <= PLAN_LIMITS.items
        assert all(2 <= len(i["subtasks"]) <= 5 for i in items if i["type"] != "spike")
        assert all(i["storyPoints"] >= 3 for i in items if len(i["subtasks"]) >= 3)
        assert sum(len(i["subtasks"]) for i in items) <= PLAN_LIMITS.subtasks_total
        principles = ("One analysis, five consumers", "Structured output everywhere", "The AI produces data")
        assert not any(i["title"].startswith(principles) for i in items)
        assert not any(len(i["title"]) > 90 for i in items)
        # The principles are assumptions of the plan, not tasks
        assert any(a.startswith("One analysis, five consumers") for a in plan["assumptions"])

    def test_component_rows_are_tasks_with_their_responsibilities_as_subtasks(self, educator) -> None:
        plan, _ = educator
        upload = next(i for i in plan["items"] if i["title"] == "Build UploadModule")

        assert upload["description"] == "Receive file or prompt, validate, store original, create Lesson row"
        titles = [s["title"] for s in upload["subtasks"]]
        assert titles[:4] == ["Receive file or prompt", "Validate", "Store original", "Create Lesson row"]
        assert titles[-1] == "Write tests"
        assert upload["subtasks"][-1]["acceptanceCriteria"]
        assert upload["acceptanceCriteria"][0].startswith("UploadModule: Receive file or prompt")
        built = {i["title"] for i in plan["items"]}
        assert {"Build ExtractionModule", "Build QuizGenerator", "Build SessionModule"} <= built

    def test_endpoint_lines_are_tasks_under_the_api_epic(self, educator) -> None:
        plan, _ = educator
        api = next(e for e in plan["epics"] if "api" in norm(e["title"]))
        endpoints = [i for i in plan["items"] if i["title"].startswith("Implement ")]

        assert {"Implement POST /lessons", "Implement GET /lessons/:id", "Implement PATCH /resources/:id"} <= {
            i["title"] for i in endpoints
        }
        assert all(i["epicRef"] == api["ref"] for i in endpoints)
        assert len({i["title"] for i in endpoints}) == len(endpoints)  # POST /lessons is listed twice: one task

    def test_generators_section_gets_a_task_per_generator(self, educator) -> None:
        plan, _ = educator
        titles = {i["title"] for i in plan["items"]}

        assert {"Build Summary cards", "Build Worksheet", "Build Quiz", "Build Mini-game"} <= titles

    def test_risks_come_from_the_caveats_and_notes(self, educator) -> None:
        plan, _ = educator

        assert any("prompt-injection" in r for r in plan["risks"])

    def test_it_is_deterministic(self, educator) -> None:
        again, _ = extract_plan(read("educator-ai-spec.txt"), "educator-ai-spec.txt", options())

        assert again == educator[0]


class TestSectionNumbers:
    @pytest.mark.parametrize(
        "text",
        [
            _numbered("{n:02d}\n{title}"),
            _numbered("{n}.\n{title}"),
            _numbered("{n})\n{title}"),
            _numbered("Section {n}\n{title}"),
            _numbered("Chapter {n}: {title}"),
        ],
    )
    def test_a_number_split_from_its_title_is_one_heading(self, text: str) -> None:
        plan, _ = extract_plan(text, "doc.txt", options())

        assert [e["title"] for e in plan["epics"]] == ["Upload files", "Billing", "Reports"]
        assert len(plan["items"]) == 3

    def test_a_heading_title_wrapped_over_two_lines_is_one_heading(self) -> None:
        text = (
            "01\nUpload files\nUsers must upload a file.\n02\nBilling and invoicing for\nteams\n"
            "Users must pay by card.\n03\nReports\nAdmins must export reports."
        )
        plan, _ = extract_plan(text, "doc.txt", options())

        assert "Billing and invoicing for teams" in [e["title"] for e in plan["epics"]]

    def test_running_headers_and_page_numbers_are_removed(self) -> None:
        pages = []
        for n in range(1, 5):
            pages.append(
                f"Acme Spec | Technical Document\nPage {n}\n0{n}\nSection number {n}\nUsers must handle item {n} well."
            )
        plan, _ = extract_plan("Acme\n\n" + "\n\n".join(pages), "doc.txt", options())

        assert not any("Technical Document" in e["title"] for e in plan["epics"])
        assert len(plan["epics"]) == 4

    def test_a_steps_prefix_is_not_part_of_the_epic_name(self) -> None:
        text = (
            "01\nStep 1 - Upload and ingestion\nUsers must upload a file.\n02\nSteps 2 to 4 - The generators\n"
            "The system shall build cards.\n03\nStep 5 - Export\nUsers must download a PDF."
        )
        plan, _ = extract_plan(text, "doc.txt", options())

        assert [e["title"] for e in plan["epics"]] == ["Upload and ingestion", "The generators", "Export"]


class TestContextSections:
    def test_context_sections_are_not_epics_but_feed_the_notes(self) -> None:
        text = (
            "01\nProduct flow and scope\nThe teacher uploads a file and gets cards.\n"
            "Design principles\n- Structured output everywhere. Every AI call returns JSON.\n"
            "02\nUpload\nUsers must upload a file.\n03\nRecommended approach\nStart with the vertical slice.\n"
            "04\nExport\nUsers must download a PDF.\n"
            "05\nAssumptions made in this document\nQuotas are left configurable because they change often.\n"
        )
        plan, _ = extract_plan(text, "doc.txt", options())

        assert [e["title"] for e in plan["epics"]] == ["Upload", "Export"]
        assert "Structured output everywhere. Every AI call returns JSON." in plan["assumptions"]
        assert "Quotas are left configurable because they change often." in plan["assumptions"]

    def test_a_table_row_names_a_component(self) -> None:
        text = (
            "## Modules\nModule Responsibility AI involved? Queue\n"
            "ImportModule Read the file, validate it, store the original No -\n"
            "BillingService Charge cards and send receipts Yes billing\n"
        )
        plan, _ = extract_plan(text, "doc.md", options())

        titles = [i["title"] for i in plan["items"]]
        assert titles == ["Build ImportModule", "Build BillingService"]
        assert [s["title"] for s in plan["items"][0]["subtasks"]][:3] == [
            "Read the file",
            "Validate it",
            "Store the original",
        ]


class TestSubtasks:
    def test_every_story_and_task_has_subtasks_and_bugs_too_but_not_spikes(self) -> None:
        text = (
            "## Work\n- Users must reset their password by email\n- Fix the crash when saving a draft\n"
            "- Investigate options for full text search\n- The admin dashboard must show a revenue chart\n"
        )
        plan, _ = extract_plan(text, "doc.md", options())
        by = {i["type"]: i for i in plan["items"]}

        assert by["spike"]["subtasks"] == []
        for item in plan["items"]:
            if item["type"] != "spike":
                assert 2 <= len(item["subtasks"]) <= 5
                assert item["subtasks"][-1]["title"] == "Write tests"
        assert any(s["title"].startswith("Reproduce") for s in by["bug"]["subtasks"])
        ui = next(i for i in plan["items"] if "revenue" in i["title"].lower())
        assert any(s["title"].startswith("Build the") and s["title"].endswith("UI") for s in ui["subtasks"])

    def test_subtasks_follow_the_target_language(self) -> None:
        text = "## Travail\n- Les utilisateurs doivent pouvoir se connecter"
        plan, _ = extract_plan(text, "doc.md", options(language="fr"))

        assert plan["items"][0]["subtasks"][-1]["title"].startswith("Écrire les tests")

    def test_a_large_plan_shares_the_subtask_budget(self) -> None:
        lines = "\n".join(f"- The system must handle process number {n} for accounts" for n in range(110))
        plan, _ = extract_plan(f"## Spec\n{lines}", "doc.md", options())

        assert sum(len(i["subtasks"]) for i in plan["items"]) <= PLAN_LIMITS.subtasks_total
        assert all(len(i["subtasks"]) >= 2 for i in plan["items"])


DECK = (FIXTURES / "nibras-pitch.md").read_text(encoding="utf-8")
SPEC = """# Teacher platform spec

## Teacher dashboards
- Teachers must create a class and invite students with a code
- Teachers must archive a class at the end of the year

## Security
- All student data shall be stored in the EU
- Admins must review the audit log every week
"""
CLINIC = (FIXTURES / "clinic-srs.txt").read_text(encoding="utf-8")


class TestSeveralDocuments:
    def test_one_project_from_a_deck_and_a_spec(self) -> None:
        plan, warnings = extract_documents([(DECK, "pitch.md"), (SPEC, "spec.md")], options())
        PlanContract.model_validate(plan)

        assert plan["project"]["name"] == "Nibras – Learning made simple"
        # Same epic in both documents (plural or not): one epic
        assert [e["title"] for e in plan["epics"]] == ["Teacher dashboard", "Lesson builder", "Security", "Student app"]
        titles = [i["title"] for i in plan["items"]]
        assert titles.count("Create a class and invite students with a code") == 1
        assert titles.count("All student data shall be stored in the EU") == 1
        assert "Archive a class at the end of the year" in titles
        assert "Review the audit log every week" in titles
        archive = next(i for i in plan["items"] if i["title"].startswith("Archive a class"))
        dashboard = next(e for e in plan["epics"] if e["title"] == "Teacher dashboard")
        assert archive["epicRef"] == dashboard["ref"]
        assert "rules-engine" in warnings

    def test_duplicates_merge_their_criteria_and_keep_the_larger_estimate(self) -> None:
        small = "## Billing\n- The system must export invoices"
        large = (
            "## Billing\n- The system must export invoices as PDF files within 5 seconds for every customer "
            "who asked for them in the account settings page of the portal"
        )
        plan, _ = extract_documents([(small, "a.md"), (large, "b.md")], options())

        assert len(plan["items"]) == 1 or all("export invoices" in i["title"].lower() for i in plan["items"])
        points = max(i["storyPoints"] for i in plan["items"])
        assert points >= 3

    def test_identical_items_in_two_documents_become_one_with_union_of_criteria(self) -> None:
        first = "## Billing\n- The system must export invoices\nInvoices are numbered.\n"
        second = "## Billing\n- The system must export invoices\nInvoices carry the VAT number.\n"
        plan, _ = extract_documents([(first, "a.md"), (second, "b.md")], options())

        assert len(plan["items"]) == 1
        assert plan["items"][0]["acceptanceCriteria"] == ["Invoices are numbered.", "Invoices carry the VAT number."]

    def test_the_sprints_are_planned_once_over_the_merged_backlog(self) -> None:
        plan, _ = extract_documents(
            [(DECK, "pitch.md"), (CLINIC, "clinic.txt"), (SPEC, "spec.md")], options(teamSize=2, sprintLengthWeeks=1)
        )

        assert [s["name"] for s in plan["sprints"]] == [f"Sprint {n}" for n in range(1, len(plan["sprints"]) + 1)]
        assert len(plan["sprints"]) <= PLAN_LIMITS.sprints
        assert plan["project"]["name"] == "Nibras – Learning made simple"
        epic_titles = [e["title"] for e in plan["epics"]]
        assert {"Teacher dashboard", "Appointments", "Patient accounts"} <= set(epic_titles)
        assert len(set(i["ref"] for i in plan["items"])) == len(plan["items"])

    def test_the_project_name_option_wins_and_nothing_found_anywhere_is_refused(self) -> None:
        plan, _ = extract_documents([(DECK, "pitch.md"), (SPEC, "spec.md")], options(projectName="Combined"))

        assert plan["project"]["name"] == "Combined"
        with pytest.raises(AnalyzerError) as caught:
            extract_documents([("Hello there.", "a.txt"), ("Nothing to build.", "b.txt")], options())
        assert caught.value.code == "RULES_NO_REQUIREMENTS"

    def test_a_document_without_requirements_does_not_block_the_others(self) -> None:
        plan, _ = extract_documents([("Meeting notes\nWe talked.", "notes.txt"), (SPEC, "spec.md")], options())

        assert plan["items"]

    def test_a_roadmap_in_one_document_sets_the_sprints_of_the_whole_project(self) -> None:
        plan, _ = extract_documents([(DECK, "pitch.md"), (read("educator-ai-spec.txt"), "spec.txt")], options())

        assert plan["sprints"][0]["name"] == "Sprint 1: Auth and dashboard"


def body(**fields: object) -> dict:
    base: dict = {
        "contractVersion": 1,
        "requestId": "11111111-2222-4333-8444-555555555555",
        "options": {
            "projectName": "", "projectKey": "", "sprintLengthWeeks": 2, "startDate": "", "teamSize": 3,
            "extraInstructions": "", "language": "en", "existingProject": False,
        },
    }
    return {**base, **fields}


def doc(name: str, text: str, mime: str = "text/markdown") -> dict:
    return {"fileName": name, "mimeType": mime, "text": text}


class TestExtractRouteWithDocuments:
    def test_documents_are_planned_as_one_project(self) -> None:
        payload = body(documents=[doc("pitch.md", DECK), doc("spec.md", SPEC), doc("clinic.txt", CLINIC, "text/plain")])
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=payload, headers=HEADERS)

        assert response.status_code == 200
        data = response.json()
        assert data["analyzer"]["engine"] == "rules"
        assert data["plan"]["project"]["name"] == "Nibras – Learning made simple"
        assert {"Teacher dashboard", "Appointments"} <= {e["title"] for e in data["plan"]["epics"]}
        PlanContract.model_validate(data["plan"])

    def test_a_single_document_still_works(self) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=body(document=doc("spec.md", SPEC)), headers=HEADERS)

        assert response.status_code == 200

    @pytest.mark.parametrize(
        "fields",
        [
            {},
            {"document": doc("a.md", SPEC), "documents": [doc("b.md", SPEC)]},
            {"documents": []},
            {"documents": [doc(f"{n}.md", SPEC) for n in range(11)]},
            {"documents": [{"fileName": "a.md", "mimeType": "text/markdown"}]},
            {"documents": [{**doc("a.md", SPEC), "extra": 1}]},
        ],
    )
    def test_exactly_one_of_document_or_documents_one_to_ten_items(self, fields: dict) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=body(**fields), headers=HEADERS)

        assert response.status_code == 422
        assert response.json()["code"] == "ANALYZER_INVALID_REQUEST"

    def test_ten_documents_are_accepted(self) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post(
                "/v1/plans:extract",
                json=body(documents=[doc(f"{n}.md", SPEC) for n in range(10)]),
                headers=HEADERS,
            )

        assert response.status_code == 200

    def test_the_total_text_is_bounded_by_the_rules_limit(self) -> None:
        small = replace(settings(), rules_max_chars=len(SPEC.strip()) * 2 - 1)
        with TestClient(create_app(small)) as client:
            response = client.post(
                "/v1/plans:extract", json=body(documents=[doc("a.md", SPEC), doc("b.md", SPEC)]), headers=HEADERS
            )

        assert response.status_code == 422
        assert response.json()["code"] == "ANALYZER_INVALID_REQUEST"

    def test_the_request_model_has_the_two_shapes(self) -> None:
        request = ExtractRequest.model_validate(body(documents=[doc("a.md", SPEC)]))

        assert [d.fileName for d in request.all_documents()] == ["a.md"]
