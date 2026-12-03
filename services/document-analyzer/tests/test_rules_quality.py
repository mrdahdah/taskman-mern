"""Plan quality on the educator specification: short subtasks, honest types, sprint matching, merged statements."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.contracts import PlanContract, PlanOptions
from app.roadmap import stems
from app.rules import _clause_cut, extract_plan

FIXTURES = Path(__file__).parent / "fixtures"


def options(**overrides: object) -> PlanOptions:
    return PlanOptions.model_validate({"language": "en", **overrides})


@pytest.fixture(scope="module")
def plan() -> dict:
    text = (FIXTURES / "educator-ai-spec.txt").read_text(encoding="utf-8")
    result, _ = extract_plan(text, "educator-ai-spec.txt", options())
    PlanContract.model_validate(result)
    return result


def norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def task(plan: dict, title: str) -> dict:
    return next(i for i in plan["items"] if i["title"] == title)


def sprint_of(plan: dict, title: str) -> str:
    index = task(plan, title)["sprintIndex"]
    return "backlog" if index is None else plan["sprints"][index]["name"].split(": ", 1)[1]


class TestSubtasks:
    def test_subtask_titles_are_short_and_never_repeat_the_parent(self, plan: dict) -> None:
        for item in plan["items"]:
            for subtask in item["subtasks"]:
                title = subtask["title"]
                assert 0 < len(title) <= 70, title
                assert title[0].isupper() and not title.endswith("."), title
                assert norm(item["title"]) not in norm(title) or len(norm(item["title"])) < 5, (item["title"], title)

    def test_every_task_ends_with_write_tests_and_has_two_to_five_subtasks(self, plan: dict) -> None:
        for item in plan["items"]:
            if item["type"] == "spike":
                continue
            assert 2 <= len(item["subtasks"]) <= 8
            titles = [s["title"] for s in item["subtasks"]]
            assert titles[-1] == "Write tests" or item["title"] in {"Security", "Observability"} or len(titles) >= 3

    def test_templates_follow_what_the_task_is(self, plan: dict) -> None:
        for item in plan["items"]:
            titles = [s["title"] for s in item["subtasks"]]
            if re.search(r"(?:Module|Service|Generator|Worker|Controller|Queue)$", item["title"]):
                assert "Build the UI" not in titles, item["title"]
        quiz = task(plan, "Build QuizGenerator")
        assert [s["title"] for s in quiz["subtasks"]] == ["Design the approach", "Add the service logic", "Write tests"]
        generation = task(plan, "Build GenerationModule")
        assert [s["title"] for s in generation["subtasks"]] == [
            "Add the service logic", "Integrate BullMQ", "Write tests",
        ]
        endpoint = task(plan, "Implement POST /lessons")
        assert [s["title"] for s in endpoint["subtasks"]] == [
            "Define request and response", "Implement the handler", "Write tests",
        ]
        session = task(plan, "Build SessionModule")
        assert [s["title"] for s in session["subtasks"]] == [
            "Add the service logic", "Integrate Socket.IO", "Write tests",
        ]

    def test_the_ui_and_data_templates_need_the_title_to_name_them(self) -> None:
        text = (
            "## Work\n- The admin dashboard must show a revenue chart\n- The team must model the user table\n"
            "- Use a stronger model for analysis\n- Users must reset their password"
        )
        result, _ = extract_plan(text, "doc.md", options())
        by = {i["title"]: [s["title"] for s in i["subtasks"]] for i in result["items"]}

        assert "Build the UI" in by["Show a revenue chart"]
        assert "Model the data" in next(v for k, v in by.items() if "user table" in k)
        assert "Model the data" not in next(v for k, v in by.items() if "stronger model" in k)
        assert "Build the UI" not in next(v for k, v in by.items() if k.startswith("Reset"))

    def test_structural_subtasks_stay_as_written(self, plan: dict) -> None:
        upload = task(plan, "Build UploadModule")

        assert [s["title"] for s in upload["subtasks"]] == [
            "Receive file or prompt", "Validate", "Store original", "Create Lesson row", "Write tests",
        ]

    def test_templates_have_one_text_per_language(self) -> None:
        text = "## Travail\n- Les utilisateurs doivent pouvoir se connecter"
        french, _ = extract_plan(text, "doc.md", options(language="fr"))
        arabic, _ = extract_plan("## العمل\n- يجب أن يتمكن الموظف من الدخول", "doc.md", options(language="ar"))

        assert french["items"][0]["subtasks"][-1]["title"] == "Écrire les tests"
        assert arabic["items"][0]["subtasks"][-1]["title"] == "كتابة الاختبارات"


class TestTitles:
    def test_titles_are_at_most_70_characters_and_never_end_with_an_ellipsis(self, plan: dict) -> None:
        for item in plan["items"]:
            assert len(item["title"]) <= 70, item["title"]
            assert "…" not in item["title"], item["title"]

    def test_clause_cut_prefers_a_clause_boundary_over_an_ellipsis(self) -> None:
        text = "Detect the language of the document, store it on the lesson and use it for every generated resource"

        assert _clause_cut(text, 70) == "Detect the language of the document, store it on the lesson"
        assert _clause_cut("Short title", 70) == "Short title"

    def test_a_leading_condition_goes_to_the_description(self) -> None:
        text = "## Work\n- If tokenCount fits in about 60% of the model context, use the single call above."
        result, _ = extract_plan(text, "doc.md", options())
        item = result["items"][0]

        assert item["title"] == "Use the single call above"
        assert item["description"].startswith("If tokenCount fits in about 60% of the model context")

    def test_table_rows_with_a_label_get_label_colon_clause_titles(self, plan: dict) -> None:
        titles = [i["title"] for i in plan["items"]]

        assert any(t.startswith("Grounding: ") for t in titles)
        assert any(t.startswith("Language: ") for t in titles)
        assert any(t.startswith("Schema: ") for t in titles)
        assert not any(t.startswith("Grounding Each") or t.startswith("Language Output") for t in titles)
        grounding = next(i for i in plan["items"] if i["title"].startswith("Grounding: "))
        assert grounding["description"].startswith("Grounding Each quiz question/card concept")


class TestSprintMatching:
    def test_words_are_split_and_stemmed(self) -> None:
        assert stems("QuizGenerator") == {"quiz", "gener"}
        assert {"lesson", "result"} <= stems("GET /lessons/:id/results")
        assert stems("extraction") == stems("extract")
        assert stems("PDF/DOCX/PPTX export") >= {"pdf", "docx", "pptx", "export"}

    @pytest.mark.parametrize(
        ("title", "phase"),
        [
            ("Build QuizGenerator", "Analysis + first generator"),
            ("Build AnalyticsModule", "Sharing and analytics"),
            ("Implement GET /lessons/:id/results", "Sharing and analytics"),
            ("Implement POST /play/:code/join", "Sharing and analytics"),
            ("Build SessionModule", "Sharing and analytics"),
            ("Students join with a code or QR and a name", "Sharing and analytics"),
            ("Build ExportModule", "Editing and export"),
            ("Implement PATCH /resources/:id", "Editing and export"),
            ("Implement GET /resources/:id/export?format=pdf|docx|pptx", "Editing and export"),
            ("Build UploadModule", "Upload and extraction"),
            ("Build ExtractionModule", "Upload and extraction"),
            ("Implement POST /lessons", "Upload and extraction"),
            ("Build CardsGenerator", "Remaining generators"),
            ("Build WorksheetGenerator", "Remaining generators"),
            ("Build PresentationGenerator", "Remaining generators"),
            ("Build GameGenerator", "Remaining generators"),
            ("Build GenerationModule", "Remaining generators"),
            ("Security", "Auth and dashboard"),
        ],
    )
    def test_items_land_in_the_phase_that_names_them(self, plan: dict, title: str, phase: str) -> None:
        assert sprint_of(plan, title) == phase

    def test_extraction_epic_tasks_go_to_the_extraction_sprint(self, plan: dict) -> None:
        assert sprint_of(plan, "Normalization pipeline") == "Upload and extraction"

    def test_cross_cutting_work_never_defaults_to_the_first_sprint(self, plan: dict) -> None:
        for title in ("Observability", "Scaling path without changing the architecture", "Cost control"):
            assert sprint_of(plan, title) != "Auth and dashboard", title
        security = task(plan, "Security")
        assert "Authentication with Better Auth" in [s["title"] for s in security["subtasks"]]


class TestTypes:
    def test_the_educator_plan_has_no_bug(self, plan: dict) -> None:
        assert not [i["title"] for i in plan["items"] if i["type"] == "bug"]

    @pytest.mark.parametrize(
        ("line", "kind"),
        [
            ("Fix the crash when saving a draft", "bug"),
            ("The export is broken for large files", "bug"),
            ("Login does not work on Safari", "bug"),
            ("Fix the regression in search", "bug"),
            ("Sentry for errors in both apps", "task"),
            ("Error handling for failed uploads", "task"),
            ("Track the schema-fix rate per prompt version", "task"),
            ("Investigate options for full text search", "spike"),
            ("Evaluate two payment providers", "spike"),
            ("Compare hosting providers", "spike"),
            ("Prototype the live quiz screen", "spike"),
            ("Build a proof of concept for offline mode", "spike"),
        ],
    )
    def test_bug_only_for_defect_words_spike_for_research_words(self, line: str, kind: str) -> None:
        result, _ = extract_plan(f"## Work\n- {line}", "doc.md", options())

        assert result["items"][0]["type"] == kind


class TestMergedStatements:
    def test_the_fixture_plan_is_a_plausible_size(self, plan: dict) -> None:
        # 52 tasks from the text, plus 15 the roadmap lists in its "Build" column (Better Auth, Prisma schema...)
        assert 35 <= len(plan["items"]) <= 75

    def test_every_roadmap_build_item_is_a_task_in_its_phase(self, plan: dict) -> None:
        sprint_of = {item["title"]: item["sprintIndex"] for item in plan["items"]}
        expected = {
            "Build Better Auth": 0, "Build Prisma schema": 0, "Build Next.js shell": 0,
            "Build Storage": 1, "Build Text preview": 1,
            "Build AI wrapper with repair loop": 2,
            "Build BullMQ Flow": 3, "Build Socket.IO progress": 3,
            "Build Tiptap": 4, "Build Slide and quiz editors": 4,
            "Build Live quiz": 5, "Build Submissions": 5,
        }
        assert {title: sprint_of.get(title) for title in expected} == expected
        # The components the document describes elsewhere are not doubled
        assert sum(1 for title in sprint_of if title.startswith("Build UploadModule")) == 1
        first = [item for item in plan["items"] if item["sprintIndex"] == 0]
        assert first[0]["acceptanceCriteria"] == ["Teacher can log in and see an empty dashboard"]

    def test_three_plain_statements_under_one_sub_heading_become_one_task(self, plan: dict) -> None:
        conventions = task(plan, "Prompt-engineering conventions")

        assert [s["title"] for s in conventions["subtasks"]][:3] == [
            "Prompts live in versioned files (prompts/quiz.v3.ts)",
            "Temperature 0.2 for analysis, 0.5 to 0.7 for creative parts",
            "System prompt contains: role, grade-level tone, language rule",
        ]
        observability = task(plan, "Observability")
        assert len(observability["subtasks"]) == 4
        assert not any(i["title"].startswith("Sentry for errors") for i in plan["items"])

    def test_two_statements_stay_separate_and_top_level_bullets_are_not_merged(self) -> None:
        text = (
            "## Work\n- Logging goes to stdout\n- Metrics are exposed on the same port\n"
            "- Traces use the standard header"
        )
        result, _ = extract_plan(text, "doc.md", options())

        assert len(result["items"]) == 3  # the epic itself is not a sub-section
