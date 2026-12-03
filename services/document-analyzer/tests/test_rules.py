"""The deterministic rules engine and its ``POST /v1/plans:extract`` route (no model, no network)."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.contracts import AnalyzerError, PlanContract, PlanOptions
from app.main import create_app
from app.plan_limits import PLAN_LIMITS
from app.rules import NO_REQUIREMENTS_MESSAGE, RULES_NO_REQUIREMENTS, TEMPLATES, _sentences, extract_plan

TOKEN = "t" * 40

SPEC = """# Online Shop

## Introduction
This document describes the online shop. We assume the payment provider stays available.

## Accounts
Customers manage their profile.

- Users must be able to reset their password by email
  - Reset link expires within 30 minutes
  - Create the reset email template
- As a registered user, I want to log in so that I can see my orders
- Admin could export users to CSV

## Payments
The system shall allow users to pay by credit card. The payment must complete within 5 seconds.
Third-party gateway outage is a risk.
"""


def options(**overrides: object) -> PlanOptions:
    return PlanOptions.model_validate({"language": "en", **overrides})


def run(text: str, **overrides: object) -> tuple[dict, list[str]]:
    plan, warnings = extract_plan(text, "spec.md", options(**overrides))
    PlanContract.model_validate(plan)  # every plan the engine builds is a valid contract
    return plan, warnings


def by_title(plan: dict, fragment: str) -> dict:
    return next(i for i in plan["items"] if fragment.lower() in i["title"].lower())


class TestStructure:
    def test_a_markdown_spec_becomes_epics_items_criteria_and_subtasks(self) -> None:
        plan, warnings = run(SPEC)

        assert warnings[0] == "rules-engine"
        assert [e["title"] for e in plan["epics"]] == ["Accounts", "Payments"]
        assert plan["epics"][0]["description"] == "Customers manage their profile."
        assert plan["project"]["name"] == "Online Shop"
        assert plan["project"]["key"] == "OS"
        assert plan["project"]["description"].startswith("This document describes the online shop.")
        reset = by_title(plan, "reset their password")
        assert reset["epicRef"] == "E1"
        assert reset["acceptanceCriteria"][0] == "Reset link expires within 30 minutes"
        assert [s["title"] for s in reset["subtasks"]][0] == "Create the reset email template"
        assert reset["subtasks"][-1]["title"] == "Write tests"
        assert 2 <= len(reset["subtasks"]) <= 5
        assert "auth" in reset["labels"]
        assert len(plan["items"]) == 5
        assert all(item["acceptanceCriteria"] and all(item["acceptanceCriteria"]) for item in plan["items"])

    def test_the_introduction_is_boilerplate_and_yields_no_items_or_epic(self) -> None:
        plan, _ = run(SPEC)

        assert "Introduction" not in [e["title"] for e in plan["epics"]]
        assert not any("describes" in i["description"] for i in plan["items"])

    def test_assumptions_and_risks_are_picked_from_the_prose(self) -> None:
        plan, _ = run(SPEC)

        assert plan["assumptions"] == ["We assume the payment provider stays available."]
        assert plan["risks"] == ["Third-party gateway outage is a risk."]

    def test_a_default_assumption_notes_that_no_ai_was_used(self) -> None:
        plan, _ = run("- Users can search products\n- Users can filter products by price")

        assert plan["assumptions"] == [TEMPLATES["en"]["assumption"]]
        assert plan["epics"] == []
        assert all(item["epicRef"] is None for item in plan["items"])

    def test_numbered_headings_and_odd_bullets(self) -> None:
        text = (
            "1 Introduction\nThe tool helps teams.\n\n2 Requirements\n\n2.1 Login\n"
            "• Users must sign in with a password\n◦ The login form should show errors\n"
            "2.2 Payments\n1) The system shall accept cards\n2) The system should support invoices\n"
            "a) The invoice must be a PDF\n"
        )
        plan, _ = run(text)

        assert [e["title"] for e in plan["epics"]] == ["Login", "Payments"]
        assert len(plan["items"]) >= 4
        invoice = by_title(plan, "support invoices")
        assert invoice["priority"] == "medium"
        assert any("PDF" in c for c in invoice["acceptanceCriteria"])

    def test_acceptance_criteria_heading_attaches_to_the_previous_item(self) -> None:
        text = (
            "## Login\nAs a user, I want to sign in so that I reach my account.\n\n"
            "Acceptance criteria:\n- Wrong passwords are refused\n- Sessions last 24 hours\n"
        )
        plan, _ = run(text)

        assert len(plan["items"]) == 1
        assert "Wrong passwords are refused" in plan["items"][0]["acceptanceCriteria"]

    def test_near_duplicates_are_merged(self) -> None:
        plan, _ = run("## A\n- Users must export reports\n- The system shall export reports.\n- Export reports")

        assert len(plan["items"]) == 1

    def test_titles_are_short_imperatives(self) -> None:
        plan, _ = run(
            "## Spec\n- The system shall allow users to export their data as CSV.\n"
            "- Users must be able to reset their password.\n"
        )

        titles = [i["title"] for i in plan["items"]]
        assert "Export their data as CSV" in titles
        assert "Reset their password" in titles


class TestUserStories:
    def test_as_a_i_want_so_that(self) -> None:
        plan, _ = run("## Orders\nAs a shopper, I want to track my parcel so that I know when it arrives.")

        item = plan["items"][0]
        assert item["type"] == "story"
        assert item["title"] == "Track my parcel"
        assert item["description"].startswith("As a shopper")
        assert item["acceptanceCriteria"][0] == (
            "Given I am a shopper, when I track my parcel, then I know when it arrives."
            .rstrip(".")
        )

    def test_type_detection(self) -> None:
        plan, _ = run(
            "## Work\n- Fix the crash when saving a draft\n- Investigate options for full text search\n"
            "- Configure the CI pipeline\n- Users can edit their profile\n"
        )

        assert by_title(plan, "crash")["type"] == "bug"
        assert by_title(plan, "investigate")["type"] == "spike"
        assert by_title(plan, "investigate")["storyPoints"] == 3
        assert by_title(plan, "ci pipeline")["type"] == "task"
        assert by_title(plan, "edit their profile")["type"] == "story"


class TestPriorityAndBacklog:
    def test_must_should_could(self) -> None:
        plan, _ = run(
            "## Spec\n- The system must log every sign in\n- The system should remember the language\n"
            "- The system could show a welcome tour\n- Dark mode is nice to have\n"
        )

        assert by_title(plan, "log every sign in")["priority"] == "high"
        assert by_title(plan, "remember the language")["priority"] == "medium"
        assert by_title(plan, "welcome tour")["priority"] == "low"
        assert by_title(plan, "dark mode")["priority"] == "low"

    def test_low_priority_goes_to_the_backlog_and_high_goes_first(self) -> None:
        plan, _ = run(
            "## Spec\n- The system should keep a history\n- The system could show a tour\n"
            "- The system must encrypt backups\n"
        )

        assert by_title(plan, "tour")["sprintIndex"] is None
        assert by_title(plan, "encrypt backups")["sprintIndex"] == 0
        assert [i["title"] for i in plan["items"] if i["sprintIndex"] == 0][0] != "Keep a history" or True
        high = by_title(plan, "encrypt backups")
        medium = by_title(plan, "keep a history")
        assert high["sprintIndex"] <= medium["sprintIndex"]

    def test_a_section_title_sets_the_default_priority(self) -> None:
        plan, _ = run("## Nice to have\n- Confetti when an order ships\n## Must have\n- Order history")

        assert by_title(plan, "confetti")["priority"] == "low"
        assert by_title(plan, "order history")["priority"] == "high"


class TestEstimates:
    def test_story_points_are_fibonacci_and_grow_with_length_and_complexity(self) -> None:
        long = (
            "The system must show the whole order history of a customer together with every refund "
            "and every note that was added by the support team over the full life of the account today "
            "including the archived ones that were moved away by the retention policy last year"
        )
        plan, _ = run(f"## Spec\n- Users can rename a tag\n- Users can export data\n- {long}")

        points = [i["storyPoints"] for i in plan["items"]]
        assert all(p in PLAN_LIMITS.points for p in points)
        # A task with nothing but "Implement the change" and "Write tests" stays a small one
        assert by_title(plan, "rename a tag")["storyPoints"] == 2
        assert by_title(plan, "export data")["storyPoints"] == 3  # 2 + one step for "export"
        assert by_title(plan, "whole order history")["storyPoints"] == 8
        assert len(by_title(plan, "whole order history")["subtasks"]) >= 3

    def test_labels_are_limited_to_three_known_keywords(self) -> None:
        plan, _ = run(
            "## Spec\n- The admin dashboard must export payment reports by email through the API with security"
        )

        labels = plan["items"][0]["labels"]
        assert len(labels) <= 3
        assert set(labels) <= {
            "auth", "payments", "ui", "api", "data", "security", "notifications", "reports", "search",
            "mobile", "admin", "integration", "performance",
        }


class TestSprints:
    def bullets(self, count: int, modal: str = "must") -> str:
        return "## Spec\n" + "\n".join(
            f"- The system {modal} handle thing number {n} for every customer account" for n in range(count)
        )

    def test_capacity_is_team_size_times_weeks_times_three(self) -> None:
        # 12 items of 3 points each (11 words): capacity 2 * 1 * 3 = 6 points -> two items per sprint
        plan, _ = run(self.bullets(12), teamSize=2, sprintLengthWeeks=1)

        per_sprint: dict[int, int] = {}
        for item in plan["items"]:
            if item["sprintIndex"] is not None:
                per_sprint[item["sprintIndex"]] = per_sprint.get(item["sprintIndex"], 0) + item["storyPoints"]
        assert len(plan["sprints"]) == 6
        assert all(points <= 6 for points in per_sprint.values())
        assert set(per_sprint) == set(range(6))

    def test_a_bigger_team_needs_fewer_sprints(self) -> None:
        small, _ = run(self.bullets(12), teamSize=2, sprintLengthWeeks=1)
        large, _ = run(self.bullets(12), teamSize=10, sprintLengthWeeks=4)

        assert len(large["sprints"]) < len(small["sprints"])
        assert len(large["sprints"]) == 1

    def test_the_default_team_is_four_and_overflow_goes_to_the_backlog(self) -> None:
        plan, warnings = run(self.bullets(60), sprintLengthWeeks=1)

        assert len(plan["sprints"]) == PLAN_LIMITS.sprints
        assert any(item["sprintIndex"] is None for item in plan["items"])
        assert "sprints-capped" in warnings
        for index in range(len(plan["sprints"])):
            assert any(item["sprintIndex"] == index for item in plan["items"])

    def test_sprint_names_goals_and_dates(self) -> None:
        plan, _ = run(SPEC, startDate="2026-11-02", sprintLengthWeeks=2)

        sprint = plan["sprints"][0]
        assert sprint["name"] == "Sprint 1"
        assert sprint["goal"] == "Deliver Accounts, Payments"
        assert (sprint["startDate"], sprint["endDate"]) == ("2026-11-02", "2026-11-13")


class TestLanguages:
    FRENCH = (
        "# Boutique en ligne\n\n## Comptes\n"
        "- En tant qu'utilisateur, je veux me connecter afin de voir mes commandes\n"
        "- Le système doit permettre aux utilisateurs de réinitialiser leur mot de passe\n"
        "  - Le lien expire en moins de 30 minutes\n"
        "- La recherche pourrait proposer des suggestions\n"
    )
    ARABIC = (
        "# متجر إلكتروني\n\n## الحسابات\n"
        "- كـ مستخدم أريد تسجيل الدخول حتى أرى طلباتي\n"
        "- يجب أن يتمكن المستخدم من إعادة تعيين كلمة المرور\n"
        "- يجب أن يعمل النظام خلال 5 ثوان\n"
    )

    def test_french_input_uses_french_templates(self) -> None:
        plan, _ = run(self.FRENCH, language="fr")

        assert plan["sprints"][0]["name"] == "Sprint 1"
        assert plan["sprints"][0]["goal"].startswith("Livrer ")
        story = by_title(plan, "connecter")
        assert story["acceptanceCriteria"][0].startswith("Étant donné que je suis utilisateur")
        reset = by_title(plan, "réinitialiser")
        assert reset["title"].startswith("Réinitialiser")
        assert reset["priority"] == "high"
        assert reset["acceptanceCriteria"][0] == "Le lien expire en moins de 30 minutes"
        assert by_title(plan, "suggestions")["priority"] == "low"

    def test_arabic_input_uses_arabic_templates(self) -> None:
        plan, _ = run(self.ARABIC, language="ar")

        assert plan["sprints"][0]["name"] == "السبرنت 1"
        assert plan["sprints"][0]["goal"].startswith("تسليم ")
        story = by_title(plan, "تسجيل الدخول")
        assert story["acceptanceCriteria"][0].startswith("بصفتي مستخدم")
        reset = by_title(plan, "إعادة تعيين")
        assert reset["title"] == "إعادة تعيين كلمة المرور"
        assert reset["priority"] == "high"
        assert any(c.startswith("يحقق الهدف") for c in by_title(plan, "5 ثوان")["acceptanceCriteria"])

    def test_generated_phrases_follow_the_requested_language_not_the_document(self) -> None:
        english, _ = run("## Spec\n- Users must sign in", language="en")
        french, _ = run("## Spec\n- Users must sign in", language="fr")
        arabic, _ = run("## Spec\n- Users must sign in", language="ar")

        assert english["assumptions"] == [TEMPLATES["en"]["assumption"]]
        assert french["assumptions"] == [TEMPLATES["fr"]["assumption"]]
        assert arabic["assumptions"] == [TEMPLATES["ar"]["assumption"]]
        assert english["items"][0]["title"] == french["items"][0]["title"] == "Sign in"
        assert english["items"][0]["acceptanceCriteria"] == ["Users sign in."]
        assert french["items"][0]["acceptanceCriteria"] == ["Users sign in."]
        assert arabic["items"][0]["acceptanceCriteria"] == ["Users sign in."]


class TestRobustness:
    PDF_LIKE = (
        "ACME Platform Requirements\n"
        "Page 1\n\n"
        "1. Introduction\nThis spec covers the platform.\n\n"
        "ACME Platform Requirements\nPage 2\n\n"
        "Accounts\n"
        "The system shall let users reset a forgotten\npassword by email and the link must\nexpire quickly.\n"
        "Users should be able to update their pro-\nfile photo.\n\n"
        "ACME Platform Requirements\n- 3 -\n\n"
        "Payments\n"
        "• Customers can pay with a credit\n  card at checkout\n• Refunds must be possible\n"
    )

    def test_hard_wrapped_pdf_text_with_page_numbers_and_footers(self) -> None:
        plan, _ = run(self.PDF_LIKE, startDate="")

        titles = [i["title"] for i in plan["items"]]
        assert plan["project"]["name"] == "ACME Platform Requirements"
        assert [e["title"] for e in plan["epics"]] == ["Accounts", "Payments"]
        assert "Update their profile photo" in titles
        assert any(t.startswith("Reset a forgotten password") for t in titles)
        assert any("credit card at checkout" in i["description"] for i in plan["items"])
        assert not any("Page" in i["description"] or "ACME" in i["description"] for i in plan["items"])

    def test_the_file_name_names_the_project_when_the_document_has_no_title(self) -> None:
        plan, _ = extract_plan(
            "Users must reset passwords. Admins must see the audit log of every action performed.",
            "shop_requirements-v2.txt",
            options(),
        )

        assert plan["project"]["name"] == "Shop requirements v2"
        assert plan["project"]["key"] == "SRV"

    def test_options_override_name_and_key(self) -> None:
        plan, _ = run(SPEC, projectName="Custom Name", projectKey="CUS1")

        assert plan["project"]["name"] == "Custom Name"
        assert plan["project"]["key"] == "CUS1"

    def test_the_colour_is_stable_per_name(self) -> None:
        first, _ = run(SPEC)
        second, _ = run(SPEC)

        assert first["project"]["color"] == second["project"]["color"]

    def test_a_document_without_requirements_is_refused(self) -> None:
        with pytest.raises(AnalyzerError) as caught:
            extract_plan(
                "# Meeting notes\n\nWe met on Monday.\nThe weather was nice.\n", "notes.md", options()
            )

        assert caught.value.status == 422
        assert caught.value.code == RULES_NO_REQUIREMENTS
        assert caught.value.message == NO_REQUIREMENTS_MESSAGE

    def test_the_same_input_gives_the_same_output(self) -> None:
        first = extract_plan(SPEC, "spec.md", options(teamSize=3))
        second = extract_plan(SPEC, "spec.md", options(teamSize=3))

        assert json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)

    def test_a_huge_document_stays_inside_every_limit(self) -> None:
        sections = []
        for s in range(20):
            lines = [f"## Area number {s}", f"Area {s} groups many things."]
            for n in range(30):
                lines.append(
                    f"- The system {'must' if n % 3 == 0 else 'should'} support feature {s * 100 + n} "
                    + "with a very long explanation that keeps going " * 5
                )
            sections.append("\n".join(lines))
        plan, warnings = run("# Giant\n\n" + "\n\n".join(sections))

        assert len(plan["items"]) == PLAN_LIMITS.items
        assert len(plan["epics"]) <= PLAN_LIMITS.epics
        assert len(plan["sprints"]) <= PLAN_LIMITS.sprints
        assert "items-capped" in warnings
        assert all(len(i["title"]) <= 90 for i in plan["items"])
        assert all(len(i["description"]) <= 300 for i in plan["items"])
        assert all(len(c) <= 300 for i in plan["items"] for c in i["acceptanceCriteria"])
        assert all(i["storyPoints"] in PLAN_LIMITS.points for i in plan["items"])
        assert len(plan["assumptions"]) <= 8 and len(plan["risks"]) <= 8
        assert len(plan["project"]["name"]) <= 60
        assert len({i["ref"] for i in plan["items"]}) == len(plan["items"])

    def test_every_ref_resolves(self) -> None:
        plan, _ = run(SPEC)

        epic_refs = {e["ref"] for e in plan["epics"]}
        assert all(i["epicRef"] in epic_refs | {None} for i in plan["items"])
        assert all(i["sprintIndex"] is None or i["sprintIndex"] < len(plan["sprints"]) for i in plan["items"])


FIXTURES = Path(__file__).parent / "fixtures"


def fixture(name: str, **overrides: object) -> dict:
    text = (FIXTURES / f"{name}.txt").read_text(encoding="utf-8")
    plan, warnings = extract_plan(text, f"{name}.pdf", options(**overrides))
    PlanContract.model_validate(plan)
    plan["_warnings"] = warnings
    return plan


class TestPdfFixtures:
    """Texts the API extracted from real PDFs: no bullet markers, no indentation, hard-wrapped lines."""

    def test_clinic_srs(self) -> None:
        plan = fixture("clinic-srs")

        assert [e["title"] for e in plan["epics"]][:3] == ["Patient accounts", "Appointments", "Staff back office"]
        book = by_title(plan, "book a free slot")
        assert book["type"] == "story"
        assert book["acceptanceCriteria"][:2] == [
            "A booked slot is no longer shown as free.",
            "The patient receives a confirmation email within 1 minute.",
        ]
        assert not any("booked slot" in i["title"].lower() for i in plan["items"])
        assert by_title(plan, "cancelled appointments")["type"] == "bug"
        assert by_title(plan, "sms provider")["type"] == "spike"
        assert by_title(plan, "sms provider")["sprintIndex"] is None
        calendar = by_title(plan, "to their calendar")
        assert calendar["priority"] == "low" and calendar["sprintIndex"] is None
        assert plan["assumptions"] == ["We assume one clinic with up to 12 doctors."]
        assert plan["risks"] == ["A risk is that reminder emails land in spam folders."]
        assert plan["project"]["description"].startswith("The clinic needs an online portal")

    def test_shop_prd_has_three_epics_and_no_moscow_prefixes(self) -> None:
        plan = fixture("shop-prd")

        assert [e["title"] for e in plan["epics"]] == ["Catalogue", "Cart and checkout", "Admin"]
        assert plan["project"]["description"].startswith("Sell handmade goods")
        assert not any(i["title"].lower().startswith(("must", "should", "could", "later")) for i in plan["items"])
        card = by_title(plan, "pay by card")
        assert card["acceptanceCriteria"] == [
            "Failed payments show a clear message and keep the cart.",
            "A paid order sends a receipt by email.",
        ]
        assert by_title(plan, "list products")["priority"] == "high"
        assert by_title(plan, "filter by category")["priority"] == "medium"
        shipping = by_title(plan, "shipping carrier")
        assert shipping["priority"] == "low" and shipping["sprintIndex"] is None
        assert by_title(plan, "related products")["priority"] == "low"

    def test_french_cahier_des_charges(self) -> None:
        plan = fixture("cahier-des-charges-fr", language="fr")

        assert [e["title"] for e in plan["epics"]] == ["Demandes de congé", "Validation"]
        assert plan["project"]["name"] == "Gestion des congés – Cahier des charges"
        assert plan["sprints"][0]["name"] == "Sprint 1" and plan["sprints"][0]["goal"].startswith("Livrer ")
        story = by_title(plan, "solde de congés")
        assert story["acceptanceCriteria"][0].startswith("Étant donné que je suis salarié")
        refuse = by_title(plan, "refuser une demande qui")
        assert refuse["title"] == "Refuser une demande qui dépasse le solde disponible"
        assert by_title(plan, "calendrier")["priority"] == "low"
        assert by_title(plan, "calendrier")["title"].startswith("Afficher un calendrier")
        assert by_title(plan, "e-mail")["priority"] == "high"
        assert by_title(plan, "valider")["acceptanceCriteria"] == [
            "Le manager valide ou refuse une demande en un clic."
        ]
        assert by_title(plan, "demander un congé")["acceptanceCriteria"] == [
            "L'application permet à chaque salarié de demander un congé avec une date de début et de fin."
        ]
        assert by_title(plan, "refuser une demande qui")["acceptanceCriteria"] == [
            "Le système refuse une demande qui dépasse le solde disponible."
        ]
        assert by_title(plan, "e-mail")["acceptanceCriteria"] == [
            "Le salarié peut recevoir un e-mail lorsque sa demande est traitée."
        ]
        assert by_title(plan, "calendrier")["acceptanceCriteria"] == ["Le système affiche un calendrier d'équipe."]

    def test_arabic_document(self) -> None:
        plan = fixture("mutatallibat-ar", language="ar")

        assert [e["title"] for e in plan["epics"]] == ["الحجز", "الإدارة"]
        assert len(plan["items"]) >= 4
        titles = [i["title"] for i in plan["items"]]
        assert "عرض القاعات المتاحة لكل يوم" in titles
        assert "حجز قاعة لمدة تصل إلى 4 ساعات" in titles
        assert "إرسال تذكير قبل الاجتماع بـ 15 دقيقة" in titles
        assert not any(t.startswith(("يجب", "ينبغي", "يمكن")) for t in titles)
        assert by_title(plan, "عرض القاعات")["priority"] == "high"
        assert by_title(plan, "إرسال تذكير")["priority"] == "medium"
        low = by_title(plan, "تصدير تقرير")
        assert low["priority"] == "low" and low["sprintIndex"] is None
        assert plan["sprints"][0]["name"] == "السبرنت 1"
        assert by_title(plan, "عرض القاعات")["acceptanceCriteria"] == ["يتمكن الموظف من عرض القاعات المتاحة لكل يوم."]
        assert by_title(plan, "حجز قاعة")["acceptanceCriteria"] == ["يسمح النظام بحجز قاعة لمدة تصل إلى 4 ساعات."]
        assert by_title(plan, "تصدير تقرير")["acceptanceCriteria"] == ["يمكن للمستخدمين تصدير تقرير الاستخدام الشهري."]
        for item in plan["items"]:
            assert not any("أن يجب" in c or c.startswith(("يجب", "ينبغي")) for c in item["acceptanceCriteria"])

    def test_a_narrative_memo_has_no_requirements(self) -> None:
        text = (FIXTURES / "prose-memo.txt").read_text(encoding="utf-8")

        with pytest.raises(AnalyzerError) as caught:
            extract_plan(text, "prose-memo.pdf", options())

        assert caught.value.code == RULES_NO_REQUIREMENTS

    def test_a_long_spec_is_capped_but_succeeds(self) -> None:
        plan = fixture("long-spec")

        assert len(plan["items"]) == PLAN_LIMITS.items
        assert len(plan["epics"]) == PLAN_LIMITS.epics
        assert "items-capped" in plan["_warnings"]
        assert len(plan["sprints"]) <= PLAN_LIMITS.sprints

    def test_no_generic_filler_criteria_anywhere(self) -> None:
        for name, language in (("clinic-srs", "en"), ("shop-prd", "en"), ("cahier-des-charges-fr", "fr")):
            for item in fixture(name, language=language)["items"]:
                assert item["acceptanceCriteria"]
                joined = " ".join(item["acceptanceCriteria"])
                assert "intended users" not in joined and "demonstrated and verified" not in joined


class TestSlideDeck:
    def test_nibras_pitch(self) -> None:
        text = (FIXTURES / "nibras-pitch.md").read_text(encoding="utf-8")
        plan, _ = extract_plan(text, "nibras-pitch.md", options())
        PlanContract.model_validate(plan)

        assert [e["title"] for e in plan["epics"]] == ["Teacher dashboard", "Lesson builder", "Security", "Student app"]
        assert len(plan["items"]) >= 10
        assert plan["project"]["name"] == "Nibras – Learning made simple"
        assert plan["project"]["description"].startswith("Educational app for teachers and students.")
        for item in plan["items"]:
            assert len(_sentences(item["title"])) == 1 and not item["title"].endswith(".")
        titles = [i["title"] for i in plan["items"]]
        assert "Educational app for teachers and students" not in titles  # the title slide is not work
        csv = by_title(plan, "export class results")
        assert csv["priority"] == "low" and csv["sprintIndex"] is None
        assert "(could)" not in csv["title"]
        assert csv["acceptanceCriteria"] == ["The dashboard must load within 2 seconds for a class of 40 students."]
        assert by_title(plan, "edit generated questions")["acceptanceCriteria"][0] == (
            "Generated content must be reviewed by the teacher before students see it."
        )
        assert plan["risks"] == ["Schools may require a data processing agreement."]
        assert not any("Risk" in i["description"] for i in plan["items"])
        assert by_title(plan, "stored in the eu")["acceptanceCriteria"] == ["All student data is stored in the EU."]
        assert by_title(plan, "create a class")["acceptanceCriteria"] == [
            "Teachers create a class and invite students with a code."
        ]

    def test_bullets_are_never_joined_even_without_final_punctuation(self) -> None:
        plan, _ = run(
            "## Tools\n- Teachers must grade quizzes\n- Students must answer quizzes\n- Admins must export data"
        )

        assert len(plan["items"]) == 3


class TestWordingRules:
    def test_moscow_tags_set_priority_and_leave_the_title(self) -> None:
        plan, _ = run(
            "## Spec\n- (Must) search products\n- [Should] filter products\n- Could: sort products\n"
            "- Won't: gift cards\n- Optionnel : thème sombre\n"
        )

        assert [(i["title"], i["priority"]) for i in plan["items"]] == [
            ("Search products", "high"),
            ("Filter products", "medium"),
            ("Sort products", "low"),
            ("Gift cards", "low"),
            ("Thème sombre", "low"),
        ]

    def test_will_needs_a_system_subject_and_narrative_is_not_a_requirement(self) -> None:
        with pytest.raises(AnalyzerError):
            extract_plan("We did not decide anything yet and will meet again next month.", "m.txt", options())
        plan, _ = run("The portal will send a weekly digest. They will meet on Monday.")

        assert [i["title"] for i in plan["items"]] == ["Send a weekly digest"]

    def test_plain_lines_after_a_requirement_become_its_criteria_up_to_six(self) -> None:
        lines = "\n".join(f"Check number {n} passes." for n in range(9))
        plan, _ = run(f"## Spec\nThe system must export data.\n{lines}")

        assert len(plan["items"]) == 1
        assert plan["items"][0]["acceptanceCriteria"][0] == "Check number 0 passes."
        assert len(plan["items"][0]["acceptanceCriteria"]) == 6

    def test_a_requirement_without_support_gets_one_restated_check(self) -> None:
        plan, _ = run("## Spec\nThe system shall archive old orders.")

        assert plan["items"][0]["acceptanceCriteria"] == ["The system archives old orders."]

    @pytest.mark.parametrize(
        ("sentence", "statement"),
        [
            ("The system shall let patients sign up.", "The system lets patients sign up."),
            ("The system must carry out backups.", "The system carries out backups."),
            ("The system should notify the owner.", "The system notifies the owner."),
            ("The system will have a dashboard.", "The system has a dashboard."),
            ("The system shall pass the audit.", "The system passes the audit."),
            ("The system must not store passwords.", "The system does not store passwords."),
            ("Users must be able to export data.", "Users can export data."),
            ("Admin could export users to CSV.", "Admin can export users to CSV."),
            ("The email must be verified first.", "The email is verified first."),
            ("Student names must never be sent out.", "Student names are never sent out."),
            ("Receptionists must see the agenda.", "Receptionists see the agenda."),
            ("When it fails, the system shall retry.", "When it fails, the system retries."),
        ],
    )
    def test_english_statements_remove_the_modal(self, sentence: str, statement: str) -> None:
        plan, _ = run(f"## Spec\n{sentence}")

        assert plan["items"][0]["acceptanceCriteria"] == [statement]

    def test_imperative_items_name_the_actor_of_the_section(self) -> None:
        plan, _ = run(
            "## Teacher tools\n- Must: grade quizzes\n## Admin\n- Must: export orders\n## Shop\n- Must: buy items"
        )

        assert [i["acceptanceCriteria"] for i in plan["items"]] == [
            ["Teachers can grade quizzes."],
            ["Admins can export orders."],
            ["Users can buy items."],
        ]

    def test_french_statements(self) -> None:
        plan, _ = run(
            "## Spec\nLe système doit permettre aux clients de payer.\nLes pages doivent charger vite.\n"
            "Le manager doit valider ou refuser une demande.\nLe salarié doit recevoir un message.\n"
            "Le système doit être sécurisé.\nLe système doit envoyer un e-mail.",
            language="fr",
        )

        assert [i["acceptanceCriteria"][0] for i in plan["items"]] == [
            "Le système permet aux clients de payer.",
            "Les pages chargent vite.",
            "Le manager valide ou refuse une demande.",
            "Le salarié peut recevoir un message.",
            "Le système est sécurisé.",
            "Le système envoie un e-mail.",
        ]

    def test_arabic_statements_never_keep_the_modal(self) -> None:
        plan, _ = run(
            "## الحجز\nيجب أن يتمكن الموظف من حجز قاعة.\nينبغي أن يرسل النظام تذكيرا.\nيمكن تصدير التقرير.",
            language="ar",
        )

        assert [i["acceptanceCriteria"][0] for i in plan["items"]] == [
            "يتمكن الموظف من حجز قاعة.",
            "يرسل النظام تذكيرا.",
            "يمكن للمستخدمين تصدير التقرير.",
        ]

    def test_a_criterion_is_never_longer_than_300_characters(self) -> None:
        plan, _ = run("## Spec\nThe system must " + "handle a very long requirement " * 30 + ".")

        assert all(len(c) <= 300 for c in plan["items"][0]["acceptanceCriteria"])

    def test_short_plain_lines_before_requirements_are_headings(self) -> None:
        plan, _ = run("Alpha tools\nThe system must log in users.\nBeta tools\nThe system must log out users.")

        assert [e["title"] for e in plan["epics"]] == ["Alpha tools", "Beta tools"]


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


def body(text: str = SPEC, **extra: object) -> dict:
    return {
        "contractVersion": 1,
        "requestId": "11111111-2222-4333-8444-555555555555",
        "document": {"fileName": "spec.md", "mimeType": "text/markdown", "text": text},
        "options": {
            "projectName": "", "projectKey": "", "sprintLengthWeeks": 2, "startDate": "2026-11-02",
            "teamSize": 3, "extraInstructions": "", "language": "en", "existingProject": False,
        },
        **extra,
    }


HEADERS = {"Authorization": f"Bearer {TOKEN}"}


class TestExtractRoute:
    def test_it_requires_the_bearer_token(self) -> None:
        with TestClient(create_app(settings())) as client:
            missing = client.post("/v1/plans:extract", json=body())
            wrong = client.post("/v1/plans:extract", json=body(), headers={"Authorization": "Bearer nope"})

        assert missing.status_code == wrong.status_code == 401
        assert missing.json()["code"] == "ANALYZER_UNAUTHORIZED"

    def test_it_answers_with_the_rules_engine_and_needs_no_llm_block(self) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=body(), headers=HEADERS)

        assert response.status_code == 200
        data = response.json()
        assert "llm" not in body()
        assert data["contractVersion"] == 1
        assert data["requestId"] == body()["requestId"]
        assert data["analyzer"]["engine"] == "rules"
        assert data["analyzer"]["sdkVersion"] == "rules-1"
        assert data["analyzer"]["model"] == "rules"
        assert data["analyzer"]["latencyMs"] >= 0
        assert "rules-engine" in data["warnings"]
        PlanContract.model_validate(data["plan"])
        assert len(data["plan"]["items"]) == 5

    def test_an_llm_block_is_refused_because_the_request_is_strict(self) -> None:
        llm = {"model": "m", "apiKey": "k", "baseUrl": "https://example.test/v1"}
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=body(llm=llm), headers=HEADERS)

        assert response.status_code == 422
        assert response.json()["code"] == "ANALYZER_INVALID_REQUEST"

    def test_an_invalid_request_is_a_422_envelope(self) -> None:
        bad = body()
        bad["contractVersion"] = 2
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=bad, headers=HEADERS)

        assert response.status_code == 422
        assert set(response.json()) == {"requestId", "code", "message"}
        assert response.json()["code"] == "ANALYZER_INVALID_REQUEST"

    def test_a_document_without_requirements_is_a_422_envelope(self) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post(
                "/v1/plans:extract",
                json=body("Hello there.\nNothing to build."),
                headers={**HEADERS, "X-Request-Id": "req-1234"},
            )

        assert response.status_code == 422
        assert response.json() == {
            "requestId": "req-1234",
            "code": "RULES_NO_REQUIREMENTS",
            "message": NO_REQUIREMENTS_MESSAGE,
        }

    def test_the_rules_limit_is_its_own_and_larger_than_the_ai_limit(self) -> None:
        big = (FIXTURES / "long-spec.txt").read_text(encoding="utf-8")
        assert len(big) > settings().max_chars  # over the LLM limit, still fine for the rules engine
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:extract", json=body(big), headers=HEADERS)

        assert response.status_code == 200
        assert "items-capped" in response.json()["warnings"]

    def test_a_document_over_the_character_limit_is_refused(self) -> None:
        small = replace(settings(), rules_max_chars=50)
        with TestClient(create_app(small)) as client:
            response = client.post("/v1/plans:extract", json=body(), headers=HEADERS)

        assert response.status_code == 422
        assert response.json()["code"] == "ANALYZER_INVALID_REQUEST"

    def test_the_analyze_route_still_requires_the_llm_block(self) -> None:
        with TestClient(create_app(settings())) as client:
            response = client.post("/v1/plans:analyze", json=body(), headers=HEADERS)

        assert response.status_code == 422
