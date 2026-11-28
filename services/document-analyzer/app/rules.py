"""Deterministic, no-AI plan extraction: document text in, ``PlanContract`` dict out.

Pure functions only: no network, no model, no file access. The same text and options always give the
same plan. It reads headings, bullet lists and requirement sentences ("shall", "must", "As a ... I want
... so that ...", and the French and Arabic equivalents) and turns them into epics, items, estimates and
sprints. Every phrase it *generates* (criteria, subtasks, sprint names, goals, notes) comes from one
template dictionary per language; text copied from the document stays as written.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import PurePath

from .contracts import AnalyzerError, ProjectColor
from .plan_limits import PLAN_LIMITS

RULES_NO_REQUIREMENTS = "RULES_NO_REQUIREMENTS"
NO_REQUIREMENTS_MESSAGE = (
    "No requirements were found in this document. Use headings and bullet points, "
    "or turn on AI for this workspace."
)

# Candidates beyond this are not even scored: it keeps a pathological document bounded
MAX_CANDIDATES = 2000
MAX_NOTES = 8
POINTS_PER_PERSON_WEEK = 3
PLAN_TITLE_MAX = 90

# --------------------------------------------------------------------------------------------------
# Templates: every generated phrase, one dict per language
# --------------------------------------------------------------------------------------------------

TEMPLATES: dict[str, dict[str, str]] = {
    "en": {
        "sprint": "Sprint {n}",
        "goal": "Deliver {what}",
        "joiner": ", ",
        "ac_given": "Given I am {role}, when I {want}, then {so}",
        "ac_then_default": "the action completes successfully",
        "ac_outcome": "Outcome achieved: {so}",
        "ac_target": "Meets the target: {fragment}",
        "ac_imperative": "{actor} can {what}.",
        "st_design": "Design: {title}",
        "st_build": "Build: {title}",
        "st_test": "Test: {title}",
        "assumption": "This plan was extracted by rules, without AI; estimates are rough and should be reviewed.",
        "epic_desc": "Groups {count} related items from this section.",
    },
    "fr": {
        "sprint": "Sprint {n}",
        "goal": "Livrer {what}",
        "joiner": ", ",
        "ac_given": "Étant donné que je suis {role}, quand je souhaite {want}, alors {so}",
        "ac_then_default": "l'action aboutit avec succès",
        "ac_outcome": "Résultat atteint : {so}",
        "ac_target": "Respecte l'objectif : {fragment}",
        "ac_imperative": "Les utilisateurs peuvent {what}.",
        "st_design": "Concevoir : {title}",
        "st_build": "Développer : {title}",
        "st_test": "Tester : {title}",
        "assumption": "Ce plan a été extrait par des règles, sans IA ; les estimations sont approximatives "
        "et à revoir.",
        "epic_desc": "Regroupe {count} éléments liés de cette section.",
    },
    "ar": {
        "sprint": "السبرنت {n}",
        "goal": "تسليم {what}",
        "joiner": "، ",
        "ac_given": "بصفتي {role}، عندما أريد {want}، فإن {so}",
        "ac_then_default": "تنجح العملية",
        "ac_outcome": "النتيجة المحققة: {so}",
        "ac_target": "يحقق الهدف: {fragment}",
        "ac_imperative": "يمكن للمستخدمين {what}.",
        "st_design": "تصميم: {title}",
        "st_build": "تطوير: {title}",
        "st_test": "اختبار: {title}",
        "assumption": "استُخرجت هذه الخطة بالقواعد دون ذكاء اصطناعي؛ التقديرات تقريبية وتحتاج إلى مراجعة.",
        "epic_desc": "يجمع {count} عناصر مترابطة من هذا القسم.",
    },
}

for _code, _table in TEMPLATES.items():
    _table["lang"] = _code

# --------------------------------------------------------------------------------------------------
# Patterns
# --------------------------------------------------------------------------------------------------

_I = re.IGNORECASE
_BOILER_WORDS = (
    r"table of contents|contents|toc|introduction|overview|purpose|scope|glossary|references?|appendix|"
    r"appendices|revision history|document history|version history|change ?log|abstract|background|"
    r"goals?|objectives?|context|objectifs?|definitions|acronyms|table des mati[eè]res|sommaire|"
    r"objet|objectif|p[ée]rim[eè]tre|glossaire|"
    r"r[ée]f[ée]rences?|annexes?|historique(?: des r[ée]visions)?|contexte|aper[cç]u|pr[ée]sentation|"
    r"vue d.ensemble|مقدمة|نظرة عامة|الغرض|النطاق|الفهرس|المحتويات|المراجع|ملحق|الملاحق|مسرد(?: المصطلحات)?|"
    r"سجل التغييرات|خلفية|المقدمة|الأهداف|السياق"
)
_BOILER = re.compile(
    rf"^(?:{_BOILER_WORDS})(?:\s+(?:and|&|et|و)\s+(?:{_BOILER_WORDS}))?(?:\s+[A-Za-z0-9]|\s*[:–-].*)?$", _I
)
_INTRO = re.compile(
    r"^(?:introduction|overview|purpose|summary|background|abstract|goals?|context|aper[cç]u|pr[ée]sentation|objet|"
    r"contexte|objectifs?|vue d.ensemble|مقدمة|المقدمة|الأهداف|نظرة عامة|الغرض|ملخص|خلفية)\b",
    _I,
)
_ASSUMP_SECTION = re.compile(r"^(?:assumptions?|hypoth[eè]ses?|افتراضات|الافتراضات)\b", _I)
_RISK_SECTION = re.compile(r"^(?:risks?|risques?|dependenc(?:y|ies)|d[ée]pendances?|مخاطر|المخاطر)\b", _I)
_CRITERIA_SECTION = re.compile(
    r"^(?:acceptance criteria|definition of done|crit[eè]res? d.acceptation|معايير القبول)\b", _I
)
_HINT_HIGH = re.compile(r"must have|mandatory|critical|high priority|priorit[ée] haute|إلزامي", _I)
_HINT_MED = re.compile(r"should have|medium priority|priorit[ée] moyenne", _I)
_HINT_LOW = re.compile(
    r"nice[- ]to[- ]have|optional|future|later|phase 2|could have|won.t have|backlog|facultatif|optionnel|"
    r"اختياري|مستقبل",
    _I,
)

_MD_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_NUM_HEADING = re.compile(r"^(?P<num>\d{1,2}(?:\.\d{1,2})+\.?|\d{1,2})\s+(?P<text>\S.*)$")
_BULLET = re.compile(
    r"^(?P<indent>[ \t]*)(?P<marker>[-*•◦▪▫‣∙·●○■□–—✓✔☐☑►▸+]|\d{1,3}[.)]|[A-Za-z][.)]|"
    r"\((?:\d{1,3}|[A-Za-z]|[ivxlcdmIVXLCDM]+)\)|[ivxIVX]+[.)])\s+(?P<text>\S.*)$"
)
_PAGE_NUMBER = re.compile(
    r"^\s*(?:[-–—]\s*)?(?:page|p\.|صفحة)?\s*\d{1,4}(?:\s*(?:/|of|sur|من)\s*\d{1,4})?\s*(?:[-–—])?\s*$", _I
)
_ID_PREFIX = re.compile(r"^(?:[A-Z]{1,5}[-_]?\d+(?:\.\d+)*|\d+(?:\.\d+){1,4})[:.)\s-]+(?=\S)")
_METADATA = re.compile(r"^(?:version|author|date|status|owner|auteur|المؤلف|التاريخ|الإصدار)\s*[:：]", _I)

_REQ_STRONG = re.compile(
    r"\b(?:shall|must|should|needs? to|needs? at least|has to|have to|doit|doivent|devra|devront|devrait|"
    r"devraient|il faut)\b|(?<!\w)(?:يجب|ينبغي)(?!\w)",
    _I,
)
_REQ_WEAK = re.compile(
    r"\b(?:can|could|may|able to|allows?|enables?|permits?|peut|peuvent|pourrait|pourra|pourront|"
    r"permet(?:tre|tent|tra)?)\b|"
    r"(?<!\w)(?:يمكن|يستطيع|يتمكن|سوف|أريد|يتيح|تتيح|السماح)(?!\w)",
    _I,
)
_REQ = re.compile(_REQ_STRONG.pattern + "|" + _REQ_WEAK.pattern + r"|\bwill\b", _I)
_SYSTEM_WILL = re.compile(
    r"\b(?:system|app|application|platform|portal|site|website|service|software|tool|users?|patients?|"
    r"customers?|clients?|admins?|administrators?|employees?|managers?|doctors?|visitors?|members?|"
    r"students?|owners?)\s+will\b",
    _I,
)
_NARRATIVE_START = re.compile(r"^(?:we|i|they|you|he|she|nous|je|ils|elles|vous|everyone|nobody)\b", _I)
_PAST_TENSE = re.compile(
    r"\b(?:did|was|were|had|agreed|said|decided|talked|discussed|thinks?|thought|met|asked)\b", _I
)
_IMPERATIVE = re.compile(
    r"^(?:fix|investigate|research|evaluate|implement|add|create|build|support|provide|integrate|migrate|"
    r"prototype|design|develop|enable|improve|refactor|remove|replace|set ?up|configure|deploy|corriger|"
    r"investiguer|[ée]tudier|impl[ée]menter|ajouter|cr[ée]er|int[ée]grer)\b|"
    r"^(?:إصلاح|إضافة|تنفيذ|تطوير|دراسة|بحث)(?!\w)",
    _I,
)
_MOSCOW_WORDS = (
    r"must have|should have|could have|won'?t have|must|should|could|won'?t|later|nice to have|"
    r"nice-to-have|optional|doit|devrait|pourrait|optionnel|plus tard"
)
_MOSCOW = re.compile(
    rf"^(?:[\(\[]\s*(?P<a>{_MOSCOW_WORDS})\s*[\)\]]\s*[:：\-–]?\s*|(?P<b>{_MOSCOW_WORDS})\s*[:：]\s*)", _I
)
_MOSCOW_PRIORITY = {
    "must": "high", "must have": "high", "doit": "high",
    "should": "medium", "should have": "medium", "devrait": "medium",
}

_STORY_EN = re.compile(
    r"^as\s+(?P<role>an?\s+.+?),?\s+i\s+(?:want|would like|need|wish)\s+(?:to\s+)?(?P<want>.+?)"
    r"(?:,?\s+so\s+that\s+(?P<so>.+?))?[.!]?$",
    _I,
)
_STORY_FR = re.compile(
    r"^en tant qu(?:e|[’'])\s*(?P<role>.+?),?\s+je\s+(?:veux|souhaite|voudrais|d[ée]sire|dois)\s+"
    r"(?:pouvoir\s+)?(?P<want>.+?)(?:,?\s+(?:afin\s+(?:de|d[’']|que)|pour\s+(?:pouvoir\s+)?|de mani[eè]re [àa])"
    r"\s*(?P<so>.+?))?[.!]?$",
    _I,
)
_STORY_AR = re.compile(
    r"^(?:كـ\s*|ك\s+|بصفتي\s+)(?P<role>.+?)[،,]?\s+(?:أريد|أود|أرغب)\s+(?:في\s+|أن\s+)?(?P<want>.+?)"
    r"(?:[،,]?\s+(?:حتى|لكي|كي)\s+(?P<so>.+?))?[.!؟]?$"
)
_SO_THAT = re.compile(r"\s(?:so that|afin (?:de|d[’']|que)|حتى|لكي)\s*(?P<so>.+)$", _I)

_SUBJECT_EN = re.compile(
    r"^(?:(?:the|a|an|all|each|every|any)\s+)?(?:[\w'-]+\s+){0,3}?"
    r"(?:shall|must|should|will|can|could|may|needs?\s+to|has\s+to|have\s+to)(?:\s+(?:also|not|then))?\s+"
    r"(?:be\s+(?:able|allowed)\s+to\s+)?"
    r"(?:(?:allow|enable|let|permit)s?\s+(?:(?:the|all|any)\s+)?[\w'-]+(?:\s+[\w'-]+)?\s+to\s+)?",
    _I,
)
_ALLOW_EN = re.compile(
    r"^(?:(?:the|a|an)\s+)?(?:[\w'-]+\s+){0,2}?(?:allows?|enables?|lets?|permits?)\s+"
    r"(?:(?:the|all|any)\s+)?[\w'-]+(?:\s+[\w'-]+)?\s+to\s+",
    _I,
)
_LET_EN = re.compile(r"^(?:let|lets)\s+(?:(?:the|all|any)\s+)?[\w'-]+\s+", _I)
_SUBJECT_FR = re.compile(
    r"^(?:(?:le|la|les|l[’']|un|une|des|chaque)\s*)?(?:[\w'’-]+\s+){0,3}?"
    r"(?:doit|doivent|devra|devront|devrait|devraient|peut|peuvent|pourrait|pourraient|pourra|pourront)"
    r"(?:\s+(?:également|aussi|pas))?\s+"
    r"(?:(?:permettre)\s+(?:(?:à|aux|au)\s+[\w'’-]+(?:\s+[\w'’-]+)?\s+)?(?:de|d[’'])\s*)?(?:pouvoir\s+)?",
    _I,
)
_SUBJECT_AR = re.compile(
    r"^(?:\S+\s+){0,3}?(?:يجب|ينبغي|يمكن|يستطيع|سوف)\s+(?:على\s+\S+\s+)?(?:(?:أن|ان)\s+)?"
    r"(?:(?:يتمكن|يستطيع|تتيح|يتيح)\s+\S+\s+(?:من|في)\s+|يسمح\s+\S+\s+بـ?\s*)?"
)

_BUG = re.compile(
    r"\b(?:fix|bug|crash(?:es|ing)?|broken|regression)\b|\berrors? (?:when|on|in|while|during)\b|"
    r"\b(?:bogue|corriger|correctif|panne|plantage)\b|(?<!\w)(?:إصلاح|عطل|خلل)(?!\w)",
    _I,
)
_SPIKE = re.compile(
    r"\b(?:research|investigate|investigation|evaluate|spike|prototype|proof of concept|poc|"
    r"[ée]tudier|[ée]valuer|recherche|preuve de concept)\b|(?<!\w)(?:بحث|تقييم|دراسة|نموذج أولي)(?!\w)",
    _I,
)
_TECHNICAL = re.compile(
    r"\b(?:api|database|db|deploy\w*|ci|cd|pipeline|migrat\w+|integrat\w+|configur\w+|infrastructure|server|"
    r"backend|cache|docker|schema|d[ée]ploi\w+|base de donn[ée]es|serveur|int[ée]gr\w+)\b|"
    r"(?<!\w)(?:قاعدة بيانات|خادم|نشر|ترحيل)(?!\w)",
    _I,
)
_USER_FACING = re.compile(
    r"\b(?:users?|customers?|visitors?|members?|students?|admins?|administrators?|patients?|doctors?|"
    r"receptionists?|employees?|owners?|managers?|can|able to|allows?|"
    r"utilisateurs?|clients?|visiteurs?|membres?|[ée]tudiants?|salari[ée]s?|manager|peut|peuvent)\b|"
    r"(?<!\w)(?:المستخدم|المستخدمين|العميل|العملاء|الزائر|الطالب|المشرف|الموظف|المريض|المسؤول)(?!\w)",
    _I,
)

_STEP_VERB = re.compile(
    r"^(?:create|add|implement|build|design|write|set ?up|configure|deploy|integrate|migrate|test|update|"
    r"define|review|document|install|connect|develop|prepare|refactor|cr[ée]er|ajouter|impl[ée]menter|"
    r"configurer|d[ée]velopper|concevoir|tester|d[ée]ployer|step\s*\d*|"
    r"إنشاء|إضافة|تنفيذ|تطوير|تصميم|اختبار|إعداد|ربط)(?!\w)",
    _I,
)

_PRIO_STRONG_LOW = re.compile(
    r"\b(?:nice[- ]to[- ]have|optional(?:ly)?|later|future|phase (?:2|two)|v2|optionnel|facultatif|"
    r"ult[ée]rieur\w*|plus tard|futur|[ée]ventuellement)\b|"
    r"(?<!\w)(?:اختياري|لاحق\w*|مستقبل\w*|المرحلة الثانية)",
    _I,
)
_PRIO_HIGH = re.compile(
    r"\b(?:must|shall|required|requires?|critical|essential|mandatory|crucial|high priority|doit|doivent|"
    r"devra|devront|obligatoire|essentiel|critique|indispensable|imp[ée]ratif)\b|"
    r"(?<!\w)(?:يجب|إلزامي|أساسي|ضروري|حرج)(?!\w)",
    _I,
)
_PRIO_MED = re.compile(
    r"\b(?:should|important|recommended|devrait|devraient|recommand[ée])\b|(?<!\w)(?:ينبغي|مهم)(?!\w)", _I
)
_PRIO_WEAK_LOW = re.compile(r"\b(?:could|may|might|pourrait)\b|(?<!\w)(?:قد|يمكن)(?!\w)", _I)

_COMPLEX = re.compile(
    r"\b(?:integrat\w*|payments?|paiements?|security|s[ée]curit[ée]|auth\w*|migrat\w*|sync\w*|synchron\w*|"
    r"real-?time|reports?|rapports?|export\w*|import\w*|notifications?|search\w*|recherche|offline|"
    r"hors ligne)\b|(?<!\w)(?:تكامل|دفع|أمان|مزامنة|تقرير|تصدير|استيراد|إشعار|بحث|دون اتصال)",
    _I,
)

_LABELS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("auth", re.compile(
        r"\b(?:auth\w*|log ?in|sign ?(?:in|up)|password|mot de passe|connexion|oauth|sso|session|token)\b|"
        r"تسجيل الدخول|كلمة المرور|مصادقة", _I)),
    ("payments", re.compile(
        r"\b(?:payments?|pay|checkout|invoices?|billing|credit card|stripe|paiements?|facture\w*|"
        r"carte bancaire)\b|دفع|فاتورة|فواتير", _I)),
    ("ui", re.compile(
        r"\b(?:ui|screens?|pages?|dashboard|buttons?|forms?|display\w*|views?|layout|interface|menu|"
        r"[ée]crans?|affich\w+|tableau de bord)\b|واجهة|شاشة|صفحة", _I)),
    ("api", re.compile(r"\b(?:api|endpoints?|rest|graphql|webhooks?)\b", _I)),
    ("data", re.compile(
        r"\b(?:database|data|db|storage|migrat\w+|schema|import\w*|export\w*|backups?|base de donn[ée]es|"
        r"donn[ée]es|sauvegarde)\b|قاعدة بيانات|بيانات", _I)),
    ("security", re.compile(
        r"\b(?:security|secure|encrypt\w*|permissions?|roles?|rbac|gdpr|privacy|audit|s[ée]curit[ée]|"
        r"chiffr\w+|confidentialit[ée])\b|أمان|أمن|تشفير|صلاحيات", _I)),
    ("notifications", re.compile(
        r"\b(?:notif\w*|alerts?|e-?mails?|sms|push|reminders?|rappels?|courriels?)\b|إشعار\w*|تنبيه\w*|تذكير",
        _I)),
    ("reports", re.compile(
        r"\b(?:reports?|reporting|analytics|statistics?|rapports?|statistiques)\b|تقرير|تقارير|إحصائيات", _I)),
    ("search", re.compile(r"\b(?:search\w*|filter\w*|recherch\w+|filtr\w+)\b|بحث|تصفية", _I)),
    ("mobile", re.compile(r"\b(?:mobile|ios|android|responsive|smartphones?|tablets?)\b|جوال|هاتف", _I)),
    ("admin", re.compile(
        r"\b(?:admin\w*|back-?office|moderat\w+|administrat\w+)\b|مشرف|إدارة|المسؤول", _I)),
    ("integration", re.compile(
        r"\b(?:integrat\w+|third-party|3rd party|webhooks?|sync\w*|int[ée]gr\w+|synchronis\w+)\b|"
        r"تكامل|ربط|مزامنة", _I)),
    ("performance", re.compile(
        r"\b(?:performance|latency|fast|speed|scal\w+|load|real-?time|temps de r[ée]ponse|rapidit[ée])\b|"
        r"أداء|سرعة", _I)),
)

_MEASURE = (
    re.compile(
        r"\b(?:within|in under|less than|at least|at most|up to|maximum(?: of)?|minimum(?: of)?|"
        r"no more than|no longer than|under|over)\s+\d[\d,.]*\s*(?:%|[A-Za-z]+)?", _I),
    re.compile(
        r"\b(?:en moins de|au moins|jusqu.[àa]|au maximum|maximum|dans un d[ée]lai de|sous)\s+"
        r"\d[\d\s.,]*\s*(?:%|[A-Za-zéûô]+)?", _I),
    re.compile(r"(?:خلال|في غضون|على الأقل|بحد أقصى|أقل من|حتى)\s+[\d٠-٩]+(?:\s+[^\s.،]+)?"),
)
_INPUT_WORDS = re.compile(r"\b(?:inputs?|forms?|fields?|champs?|formulaires?|saisie)\b|إدخال|نموذج|حقل", _I)

_NOTE_LABEL = re.compile(
    r"^(?:risks?|risques?|assumptions?|hypoth[eè]ses?|مخاطر|خطر|افتراض(?:ات)?)\s*[:：]\s*", _I
)
_REVIEWED = re.compile(
    r"\b(?:must|should|shall|doit|devra)\s+be\s+(?:reviewed|approved|validated|verified|tested|checked|signed off)\b"
    r"|(?<!\w)(?:يجب|ينبغي)\s+(?:أن\s+)?(?:تتم\s+)?(?:مراجعة|اعتماد)",
    _I,
)
_MOSCOW_TRAIL = re.compile(rf"\s*[\(\[]\s*(?P<t>{_MOSCOW_WORDS})\s*[\)\]]\s*[.!]?$", _I)
_ABBR = re.compile(r"\b(?:e\.g|i\.e|etc|vs|approx|cf|fig|dr|mr|mrs|ms)\.", _I)
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?؟])\s+(?=[\"“(\[]?[A-ZÀ-ÖØ-Ý؀-ۿ0-9])")

_ASSUMPTION = re.compile(r"assum|hypoth[eè]se|افتراض", _I)
_RISK = re.compile(r"\brisk|risque|خطر|مخاطر|\bdependenc(?:y|ies)\b|third[- ]party|d[ée]pendance", _I)
_SMALL_WORDS = {
    "of", "and", "the", "for", "to", "in", "on", "a", "an", "or", "with", "by", "at", "&",
    "de", "du", "des", "la", "le", "les", "et", "pour", "en", "au", "aux", "un", "une", "d", "l",
}
_PRIORITY_RANK = {"high": 0, "medium": 1, "low": 2}


# --------------------------------------------------------------------------------------------------
# Text helpers
# --------------------------------------------------------------------------------------------------


def _inline(text: str) -> str:
    """Plain text: no markdown emphasis, checkboxes or runs of spaces."""
    text = re.sub(r"\*\*|__|`", "", text)
    text = re.sub(r"^\[[ xX]\]\s*", "", text.strip())
    return re.sub(r"\s+", " ", text).strip()


def _cap(text: str) -> str:
    return text[:1].upper() + text[1:] if text else text


def _truncate(text: str, limit: int) -> str:
    text = text.strip()
    if len(text) <= limit:
        return text
    cut = text[: limit - 1]
    space = cut.rfind(" ")
    if space > limit // 2:
        cut = cut[:space]
    return cut.rstrip(" ,;:-–.") + "…"


def _sentences(text: str) -> list[str]:
    protected = _ABBR.sub(lambda m: m.group(0).replace(".", "․"), text)
    return [p.replace("․", ".").strip() for p in _SENTENCE_SPLIT.split(protected) if p.strip()]


def _letters(text: str) -> int:
    return sum(1 for ch in text if ch.isalpha())


def _heading_text(text: str) -> str:
    text = _inline(text).rstrip(":：").strip()
    text = re.sub(r"^(?:\d{1,2}(?:\.\d{1,2})*\.?|[IVX]+\.)\s+", "", text)
    return _cap(text.strip())


def _story(text: str) -> tuple[str, str, str | None] | None:
    for pattern in (_STORY_EN, _STORY_FR, _STORY_AR):
        match = pattern.match(text)
        if match:
            return match["role"].strip(), match["want"].strip(" ,"), (match["so"] or "").strip() or None
    return None


def _title_of(text: str, story: tuple[str, str, str | None] | None) -> str:
    text = _ID_PREFIX.sub("", text)
    if story:
        title = re.sub(r"^(?:to|be able to|pouvoir|أن)\s+", "", story[1], flags=_I)
    else:
        parts = _sentences(text)
        title = parts[0] if parts else text
        for pattern in (_SUBJECT_EN, _SUBJECT_FR, _SUBJECT_AR, _ALLOW_EN):
            match = pattern.match(title)
            if match:
                rest = title[match.end():].strip()
                if len(rest) >= 3 and not re.match(r"(?:(?:never|not)\s+)?(?:be|is|are|être)\s", rest, _I):
                    title = rest
                    break
        let = _LET_EN.match(title)
        if let and len(title) - let.end() >= 3:
            title = title[let.end():]
        title = re.split(r"\s+(?:so that|in order to|afin de|حتى|لكي)\s+|;", title, maxsplit=1, flags=_I)[0]
    title = title.strip().rstrip(".,;:!؟ ")
    return _truncate(_cap(title), PLAN_TITLE_MAX)


def _normalise(text: str) -> str:
    return re.sub(r"[^\w]+", " ", text.lower()).strip()


def _tokens(text: str) -> frozenset[str]:
    words = re.findall(r"\w+(?:[.\-]\w+)*", text.lower())
    return frozenset(w for w in words if len(w) >= 3 or any(c.isdigit() for c in w))


# --------------------------------------------------------------------------------------------------
# Parsing into blocks
# --------------------------------------------------------------------------------------------------


@dataclass
class _Block:
    kind: str  # heading | bullet | para
    text: str
    level: int = 0  # heading level, or bullet depth
    structured: bool = False
    gap: bool = False  # a blank line came right before it


def _prepare_lines(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\f", "\n\n")
    for odd in (" ", "​", "‎", "‏"):
        text = text.replace(odd, " " if odd == " " else "")
    lines = [line.rstrip().expandtabs(4) for line in text.split("\n")]
    lines = [line for line in lines if not _PAGE_NUMBER.match(line)]

    def key(line: str) -> str:
        return re.sub(r"\d+", "#", line.strip().lower())

    def candidate(line: str) -> bool:
        stripped = line.strip()
        return (
            bool(stripped)
            and len(stripped) <= 70
            and not stripped.endswith((":", "."))
            and not _BULLET.match(line)
            and not stripped.startswith("#")
            and not _NUM_HEADING.match(stripped)  # "1 Module 1", "2 Module 2" are headings, not footers
        )

    counts: dict[str, int] = {}
    for line in lines:
        if candidate(line):
            counts[key(line)] = counts.get(key(line), 0) + 1
    # A short line that repeats three times or more is a running header or footer: the first copy
    # stays (it is usually the document title), the repeats go
    kept: list[str] = []
    seen: set[str] = set()
    for line in lines:
        if candidate(line) and counts[key(line)] >= 3:
            if key(line) in seen:
                continue
            seen.add(key(line))
        kept.append(line)
    return kept


def _is_title_case(words: list[str]) -> bool:
    if not words or not (words[0][:1].isupper() or words[0][:1].isdigit()):
        return False
    for word in words[1:]:
        bare = word.strip("()\"'“”,")
        if bare.lower() in _SMALL_WORDS or bare[:1].isupper() or bare[:1].isdigit() or not bare[:1].isalpha():
            continue
        return False
    return True


def _heading_like(text: str) -> bool:
    words = text.split()
    return (
        1 <= len(words) <= 10
        and len(text) <= 80
        and text[-1] not in ".,;!?؟"
        and _letters(text) > 0
        and not _REQ.search(text)
        and _story(text) is None
    )


def _join(first: str, second: str) -> str:
    if first.endswith("-") and len(first) > 1 and first[-2].isalpha() and second[:1].islower():
        return first[:-1] + second
    return f"{first} {second}"


def _parse_blocks(lines: list[str]) -> list[_Block]:
    blocks: list[_Block] = []
    bullet_stack: list[int] = []
    last_bullet: tuple[str, int, int] | None = None  # kind, raw indent, effective indent
    state = {"seen": False, "level": 0, "structured": False, "content": False}
    prev_blank = True

    def next_is_bullet(i: int) -> bool | None:
        for j in range(i + 1, len(lines)):
            if lines[j].strip():
                return bool(_BULLET.match(lines[j]))
        return None

    def next_is_requirement(i: int) -> bool:
        for j in range(i + 1, len(lines)):
            if lines[j].strip():
                match = _BULLET.match(lines[j])
                line = _inline(match["text"] if match else lines[j].strip())
                return bool(match) or _is_requirement((_sentences(line) or [line])[0])
        return False

    def next_is_blank(i: int) -> bool:
        return i + 1 >= len(lines) or not lines[i + 1].strip()

    def add_heading(text: str, level: int, structured: bool) -> None:
        nonlocal last_bullet
        text = _inline(text)
        if not text:
            return
        blocks.append(_Block("heading", text, level, structured))
        state["seen"] = state["seen"] or structured
        state["level"], state["structured"], state["content"] = level, structured, False
        bullet_stack.clear()
        last_bullet = None

    for i, raw in enumerate(lines):
        stripped = raw.strip()
        if not stripped:
            prev_blank = True
            continue
        last = blocks[-1] if blocks else None
        was_blank, prev_blank = prev_blank, False
        if last is not None and last.kind != "heading":
            state["content"] = True

        md = _MD_HEADING.match(stripped)
        if md:
            add_heading(md.group(2), len(md.group(1)), True)
            continue

        num = _NUM_HEADING.match(stripped)
        if num and _heading_like(num["text"]):
            add_heading(num["text"], num["num"].rstrip(".").count(".") + 1, True)
            continue

        bullet = _BULLET.match(raw)
        if bullet and _letters(bullet["text"]) >= 2:
            text = _inline(bullet["text"])
            marker = bullet["marker"]
            if marker[0].isalnum() and _BOILER.match(_heading_text(text)):
                add_heading(text, 1, True)
                continue
            indent = len(bullet["indent"])
            if marker[0].isdigit() or (marker[0] == "(" and marker[1:-1].isdigit()):
                kind = "num"
            elif marker[0].isalpha() or marker[0] == "(":
                kind = "alpha"
            else:
                kind = "sym"
            effective = indent
            if kind == "alpha" and last_bullet is not None:
                if last_bullet[0] != "alpha":
                    effective = last_bullet[2] + 2
                elif indent == last_bullet[1]:
                    effective = last_bullet[2]
            while bullet_stack and effective < bullet_stack[-1]:
                bullet_stack.pop()
            if not bullet_stack or effective > bullet_stack[-1]:
                bullet_stack.append(effective)
            blocks.append(_Block("bullet", text, len(bullet_stack) - 1, gap=was_blank))
            last_bullet = (kind, indent, effective)
            continue
        if num:
            # A dotted number in front of a full sentence is a numbered requirement ("3.2.1 The system shall")
            blocks.append(_Block("bullet", _inline(num["text"]), 0, gap=was_blank))
            bullet_stack[:] = [0]
            last_bullet = ("num", 0, 0)
            continue

        text = _inline(stripped)
        if not text:
            continue
        colon = text.endswith((":", "："))
        bare = text.rstrip(":：").strip()
        words = bare.split()
        head_ok = bool(bare) and _heading_like(bare) and len(words) <= 8
        can_start = (
            last is None
            or was_blank
            or last.kind == "heading"
            or (last.kind == "para" and last.text.endswith((".", "!", "?", "؟", ":")))
            or (last.kind == "bullet" and (colon or (bare.isupper() and len(words) <= 8)))
        )
        short_lead = False
        if head_ok and len(words) <= 6 and last is not None:
            continuing = not last.text.endswith((".", "!", "?", "؟", ":")) and text[:1].islower()
            short_lead = not continuing and next_is_requirement(i)
        if head_ok and (can_start or short_lead):
            allcaps = bare.isupper() and _letters(bare) > 1
            nxt = next_is_bullet(i)
            if (
                colon or allcaps or short_lead or _is_title_case(words)
                or (was_blank and (nxt or next_is_blank(i) or next_is_requirement(i)))
            ):
                level = 1
                if not allcaps and state["seen"]:
                    # Under an empty numbered heading a plain heading is its child; otherwise a sibling
                    level = state["level"] + 1 if state["structured"] and not state["content"] else state["level"]
                add_heading(bare, min(level, 6), False)
                continue

        # Continuation of a hard-wrapped bullet or paragraph
        if last is not None and not was_blank:
            if last.kind == "bullet":
                if text[:1].islower() or raw.startswith(" "):
                    last.text = _join(last.text, text)
                    continue
            elif last.kind == "para":
                last.text = _join(last.text, text)
                continue
        blocks.append(_Block("para", text, gap=was_blank))
        bullet_stack.clear()
        last_bullet = None
    return blocks


# --------------------------------------------------------------------------------------------------
# Sections and candidates
# --------------------------------------------------------------------------------------------------


@dataclass
class _Section:
    title: str
    level: int
    kind: str  # normal | boiler | assump | risk
    parent: int
    blocks: list[tuple[_Block, str | None]] = field(default_factory=list)
    is_title: bool = False
    title_slide: bool = False


@dataclass
class _Candidate:
    text: str
    section: int
    order: int
    children: list[str] = field(default_factory=list)
    extra_criteria: list[str] = field(default_factory=list)


def _special_kind(title: str, inherited: str) -> str:
    if _CRITERIA_SECTION.match(title):
        return "criteria"
    if _ASSUMP_SECTION.match(title):
        return "assump"
    if _RISK_SECTION.match(title):
        return "risk"
    if _BOILER.match(title):
        return "boiler"
    return inherited if inherited in ("boiler", "assump", "risk") else "normal"


def _build_sections(blocks: list[_Block]) -> list[_Section]:
    sections = [_Section("", 0, "normal", -1)]
    stack = [0]
    mode: str | None = None
    for block in blocks:
        if block.kind != "heading":
            sections[stack[-1]].blocks.append((block, mode))
            continue
        title = _heading_text(block.text)
        if _CRITERIA_SECTION.match(title):
            mode = "criteria"
            continue
        mode = None
        while len(stack) > 1 and sections[stack[-1]].level >= block.level:
            stack.pop()
        sections.append(_Section(title, block.level, _special_kind(title, sections[stack[-1]].kind), stack[-1]))
        stack.append(len(sections) - 1)
    headings = sections[1:]
    if headings:
        first = headings[0]
        bullets = sum(1 for b, _m in first.blocks if b.kind == "bullet")
        if (
            len(headings) > 1
            and first.blocks
            and bullets <= 3
            and any(b.kind == "para" for b, _m in first.blocks)
            and not (_HINT_HIGH.search(first.title) or _HINT_MED.search(first.title) or _HINT_LOW.search(first.title))
            and not any(_is_requirement(x) for b, _m in first.blocks for x in _sentences(b.text))
        ):
            # A title slide: it names and describes the project, it is not an epic
            first.kind = "boiler"
            first.title_slide = True
        same = [s for s in headings if s.level == first.level]
        if len(same) == 1 and any(s.level > first.level for s in headings):
            first.is_title = True
    return sections


def _is_requirement(sentence: str) -> bool:
    """A sentence that asks for something: a modal verb, a user story, a MoSCoW tag or an action verb.

    Narrative ("We did not decide ... and will meet again") and past tense are not requirements, and
    "will" only counts with a system or user subject.
    """
    if _story(sentence) is not None or _MOSCOW.match(sentence):
        return True
    if _NARRATIVE_START.match(sentence):
        return False
    if _REQ_STRONG.search(sentence):
        return True
    if _PAST_TENSE.search(sentence):
        return False
    return bool(_REQ_WEAK.search(sentence) or _SYSTEM_WILL.search(sentence) or _IMPERATIVE.match(sentence))


def _collect(sections: list[_Section]) -> tuple[list[_Candidate], list[str], list[str]]:
    candidates: list[_Candidate] = []
    assumptions: list[str] = []
    risks: list[str] = []
    for index, section in enumerate(sections):
        current: _Candidate | None = None
        last: _Candidate | None = None
        chain: _Candidate | None = None  # the requirement the next plain lines belong to
        for position, (block, mode) in enumerate(section.blocks):
            if section.kind in ("assump", "risk"):
                if block.kind == "bullet" and block.level == 0:
                    (assumptions if section.kind == "assump" else risks).append(block.text)
                continue
            if section.kind == "boiler":
                continue
            if mode == "criteria":
                if last is not None:
                    last.extra_criteria.extend([block.text] if block.kind == "bullet" else _sentences(block.text))
                continue
            if len(candidates) >= MAX_CANDIDATES:
                break
            if block.kind == "bullet":
                if block.level > 0 and current is not None:
                    current.children.append(block.text)
                    continue
                if _METADATA.match(block.text) or _letters(block.text) < 3:
                    current = None
                    continue
                current = _Candidate(block.text, index, len(candidates))
                candidates.append(current)
                last = chain = current
            else:
                current = None
                if block.gap:
                    chain = None
                following = section.blocks[position + 1][0] if position + 1 < len(section.blocks) else None
                if block.text.endswith(":") and following is not None and following.kind == "bullet":
                    continue
                previous = section.blocks[position - 1][0] if position > 0 else None
                after_bullet = previous is not None and previous.kind == "bullet" and not block.gap
                for sentence in _sentences(block.text):
                    if _NOTE_LABEL.match(sentence):
                        continue  # "Risk: ..." and "Assumption: ..." are notes, not work
                    if (
                        after_bullet
                        and chain is not None
                        and len(chain.extra_criteria) < 6
                        and (any(p.search(sentence) for p in _MEASURE) or _REVIEWED.search(sentence))
                    ):
                        chain.extra_criteria.append(sentence)  # a slide note about the last bullet
                        continue
                    if _is_requirement(sentence) and _letters(sentence) >= 6:
                        current = _Candidate(sentence, index, len(candidates))
                        candidates.append(current)
                        last = chain = current
                    elif chain is not None and len(chain.extra_criteria) < 6:
                        # A plain line right after a requirement says how to check it
                        chain.extra_criteria.append(sentence)
    return candidates, assumptions, risks


# --------------------------------------------------------------------------------------------------
# Items
# --------------------------------------------------------------------------------------------------


def _priority(text: str, hint: str | None) -> str:
    if _PRIO_STRONG_LOW.search(text):
        return "low"
    if _PRIO_HIGH.search(text):
        return "high"
    if _PRIO_MED.search(text):
        return "medium"
    if _PRIO_WEAK_LOW.search(text):
        return "low"
    return hint or "medium"


def _section_hint(sections: list[_Section], index: int) -> str | None:
    while index > 0:
        title = sections[index].title
        if _HINT_LOW.search(title):
            return "low"
        if _HINT_HIGH.search(title):
            return "high"
        if _HINT_MED.search(title):
            return "medium"
        index = sections[index].parent
    return None


def _item_type(text: str, title: str, story: object) -> str:
    haystack = f"{title} {text}"
    if _BUG.search(haystack):
        return "bug"
    if _SPIKE.search(haystack):
        return "spike"
    if story:
        return "story"
    if _TECHNICAL.search(haystack):
        return "task"
    return "story" if _USER_FACING.search(haystack) else "task"


def _points(description: str, item_type: str) -> int:
    if item_type == "spike":
        return 3
    words = len(description.split())
    points = 2 if words <= 10 else 3 if words <= 20 else 5 if words <= 35 else 8
    if _COMPLEX.search(description):
        steps = PLAN_LIMITS.points
        points = steps[min(steps.index(points) + 1, len(steps) - 1)]
    return points


def _labels(text: str) -> list[str]:
    found: list[tuple[int, int, str]] = []
    for order, (name, pattern) in enumerate(_LABELS):
        match = pattern.search(text)
        if match:
            found.append((match.start(), order, name))
    return [name for _, _, name in sorted(found)[:3]]


_AR_CHARS = re.compile(r"[\u0600-\u06FF]")
_EN_MODAL = re.compile(r"\b(?P<m>shall|must|should|will|can|could|may|needs?\s+to|has\s+to|have\s+to)\b", _I)
_FR_MODAL = re.compile(
    r"\b(?P<m>doit|doivent|devra|devront|devrait|devraient|peut|peuvent|pourra|pourront|pourrait|pourraient)\b",
    _I,
)
_FR_PLURAL = {"doivent", "devront", "devraient", "peuvent", "pourront", "pourraient"}
_AR_MODAL = re.compile(
    r"^(?P<pre>(?:\S+\s+){0,3}?)(?:يجب|ينبغي|يمكن)\s+(?:على\s+(?P<who>\S+)\s+)?(?:(?:أن|ان)\s+)?(?P<rest>.+)$"
)
_AR_FEMININE = re.compile(r"^(?:تكون|تتم|تتيح|تظهر|تعمل|تدعم|تعرض|تحفظ|ترسل|تقبل|تسمح)(?!\w)")
_ACTION_VERBS = re.compile(
    r"^(?:list|show|display|search|filter|apply|export|import|view|send|allow|let|enable|manage|upload|"
    r"download|delete|edit|update|login|log|sign|track|pay|book|cancel|reset|select|choose|print|share|"
    r"invite|join|answer|generate|notify|receive|see|browse|buy|order|register|schedule|assign|approve|"
    r"reject|submit|request|save|store|sort|group|rate|review|comment|add|remove|change|create|archive|"
    r"integrate|connect|configure|support|provide|access|read|write|find|compare|pick|set|get|grade|mark|"
    r"record|monitor|remind|calculate|check|verify|validate|attach|schedule|publish|reply|ask|redeem|claim|"
    r"redirect|resend|restore|recover|merge|split|move|copy|rename|tag|filter|translate|invoice|refund)\b",
    _I,
)
_FR_DETERMINERS = {
    "le", "la", "les", "l", "un", "une", "des", "ce", "cette", "ces", "mon", "ma", "mes", "son", "sa", "ses",
    "tout", "tous", "toute", "toutes", "chaque", "notre", "leur",
}
_FR_IR = {"finir", "choisir", "remplir", "établir", "réussir", "avertir", "obéir", "grandir"}
_FR_NO_CONJUGATION = {
    "appeler", "jeter", "geler", "acheter", "lever", "peser", "mener", "semer", "aller", "épeler",
    "projeter", "rejeter", "congeler", "promener", "amener", "emmener", "harceler", "ficeler",
}
_ACTORS = (
    (re.compile(r"teachers?|enseignants?|professeurs?"), "Teachers"),
    (re.compile(r"students?|[ée]l[èe]ves?|[ée]tudiants?"), "Students"),
    (re.compile(r"patients?"), "Patients"),
    (re.compile(r"doctors?|m[ée]decins?"), "Doctors"),
    (re.compile(r"customers?|clients?"), "Customers"),
    (re.compile(r"employees?|salari[ée]s?"), "Employees"),
    (re.compile(r"managers?"), "Managers"),
    (re.compile(r"admin\w*|owners?"), "Admins"),
)


def _section_actor(sections: list[_Section], index: int) -> str:
    """The user the section is about (Teachers, Admins ...) when its title names one, else Users."""
    while index > 0:
        title = sections[index].title.lower()
        for pattern, actor in _ACTORS:
            if pattern.search(title):
                return actor
        index = sections[index].parent
    return "Users"


def _third_person(verb: str) -> str:
    lower = verb.lower()
    irregular = {"be": "is", "have": "has", "do": "does", "go": "goes"}
    if lower in irregular:
        return irregular[lower]
    if re.search(r"[^aeiou]y$", lower):
        return verb[:-1] + "ies"
    if re.search(r"(?:s|sh|ch|x|z|o)$", lower):
        return verb + "es"
    return verb + "s"


def _plural_actor(actor: str) -> bool:
    words = re.findall(r"[\w'’-]+", actor.lower())
    if not words:
        return False
    if re.search(r"\b(?:and|et)\b", actor.lower()):
        return True
    last = words[-1]
    return last.endswith("s") and not last.endswith(("ss", "us", "is", "'s", "’s")) and last not in {"news"}


def _split_clause(before: str) -> tuple[str, str]:
    """``When X, the system`` -> (``When X, ``, ``the system``)."""
    head, comma, actor = before.rpartition(",")
    return (head.strip() + ", ", actor.strip()) if comma and actor.strip() else ("", before.strip())


def _lower_first(text: str) -> str:
    return text if text[1:2].isupper() else text[:1].lower() + text[1:]


def _statement_en(text: str, actor_default: str, imperative: bool) -> str | None:
    match = _EN_MODAL.search(text)
    if match is None:
        if imperative and _ACTION_VERBS.match(text):
            return f"{actor_default} can {_lower_first(text)}"
        return None
    clause, actor = _split_clause(text[: match.start()])
    actor = actor or "The system"
    plural = _plural_actor(actor)
    modal = re.sub(r"\s+", " ", match["m"].lower())
    rest = re.sub(r"^(?:also|always|then)\s+", "", text[match.end():].strip(), flags=_I)
    negation = None
    negated = re.match(r"(not|never)\s+(.+)", rest, _I)
    if negated:
        negation, rest = negated[1].lower(), negated[2]
    if not rest:
        return None
    able = re.match(r"be\s+(?:able|allowed|permitted)\s+to\s+(.+)", rest, _I)
    passive = re.match(r"be\s+(.+)", rest, _I)
    if able or modal in ("can", "could", "may"):
        phrase = f"{'cannot' if negation else 'can'} {able[1] if able else rest}"
    elif passive:
        phrase = f"{'are' if plural else 'is'} {negation + ' ' if negation else ''}{passive[1]}"
    else:
        first, _, tail = rest.partition(" ")
        if negation == "not":
            phrase = f"{'do' if plural else 'does'} not {rest}"
        else:
            verb = first if plural else _third_person(first)
            phrase = f"{negation + ' ' if negation else ''}{verb} {tail}".strip()
    return f"{clause}{actor} {phrase}"


def _fr_present(infinitive: str, plural: bool) -> str | None:
    word = infinitive.lower()
    if word in _FR_NO_CONJUGATION or word.startswith(("se ", "s'", "s’")) or len(word) < 4:
        return None
    if word.endswith("yer"):
        return word[:-3] + ("ient" if plural else "ie")
    if word.endswith("érer"):
        return word[:-4] + ("èrent" if plural else "ère")
    if word.endswith("er"):
        return word[:-2] + ("ent" if plural else "e")
    if word in _FR_IR:
        return word[:-2] + ("issent" if plural else "it")
    return None


def _statement_fr(text: str, imperative: bool) -> str | None:
    match = _FR_MODAL.search(text)
    if match is None:
        first = re.match(r"[\w'’éèêëàâîïôùûç-]+", text)
        word = first.group(0).lower() if first else ""
        if imperative and word.endswith(("er", "ir", "re", "oir")) and len(word) >= 4 and word not in _FR_DETERMINERS:
            return f"Les utilisateurs peuvent {_lower_first(text)}"
        return None
    clause, actor = _split_clause(text[: match.start()])
    actor = actor or "Le système"
    plural = match["m"].lower() in _FR_PLURAL
    rest = re.sub(r"^(?:également|aussi)\s+", "", text[match.end():].strip(), flags=_I)
    if not rest or rest.lower().startswith(("ne ", "n'", "n’", "pas ")):
        return f"{clause}{actor} {'peuvent' if plural else 'peut'} {rest}".strip() if rest else None
    allow = re.match(r"permettre\s+(.+)", rest, _I)
    be = re.match(r"être\s+(.+)", rest, _I)
    if allow:
        return f"{clause}{actor} {'permettent' if plural else 'permet'} {allow[1]}"
    if be:
        return f"{clause}{actor} {'sont' if plural else 'est'} {be[1]}"
    rest = re.sub(r"^pouvoir\s+", "", rest, flags=_I)
    first, _, tail = rest.partition(" ")
    conjugated = _fr_present(first, plural)
    if conjugated:
        coordinated = re.match(r"(ou|et)\s+(\S+)(?:\s+(.*))?$", tail, _I)
        if coordinated:
            second = _fr_present(coordinated[2], plural)
            if second is None:
                conjugated = None
            else:
                tail = f"{coordinated[1]} {second} {coordinated[3] or ''}".strip()
    if conjugated:
        return f"{clause}{actor} {conjugated} {tail}".strip()
    return f"{clause}{actor} {'peuvent' if plural else 'peut'} {rest}"


def _statement_ar(text: str) -> str | None:
    match = _AR_MODAL.match(text)
    if match is None:
        return None
    pre = match["pre"].strip()
    who = match["who"]
    rest = match["rest"].strip()
    if not rest:
        return None
    subject = " ".join(part for part in (pre, who) if part)
    if subject or (rest.startswith("ي") and not rest.startswith("يمكن")) or _AR_FEMININE.match(rest):
        return f"{subject} {rest}".strip()
    return f"يمكن للمستخدمين {rest}"


def _statement(text: str, item_type: str, actor: str, language: str) -> str:
    """The requirement as a plain, testable statement: the modal is removed ("X must Y" -> "X Ys")."""
    text = text.strip().rstrip(".!؟ ")
    imperative = item_type not in ("bug", "spike")
    if _AR_CHARS.search(text):
        result = _statement_ar(text) or (
            f"يمكن للمستخدمين {text}" if imperative and language == "ar" and not _FR_MODAL.search(text) else text
        )
    elif _EN_MODAL.search(text) and not (_FR_MODAL.search(text) and language == "fr"):
        result = _statement_en(text, actor, imperative)
    elif _FR_MODAL.search(text) or language == "fr":
        result = _statement_fr(text, imperative)
    else:
        result = _statement_en(text, actor, imperative)
    return _truncate((result or text).rstrip(".") + ".", 300)


def _criteria(
    candidate: _Candidate,
    text: str,
    story: tuple[str, str, str | None] | None,
    children: list[str],
    templates: dict[str, str],
    item_type: str,
    actor: str,
) -> list[str]:
    """Criteria that come from the document; one plain statement of the requirement when it gives none."""
    out: list[str] = []

    def add(value: str) -> None:
        value = _truncate(_inline(value), 300)
        if value and value not in out and len(out) < 6:
            out.append(value)

    for child in [*children, *candidate.extra_criteria]:
        add(_cap(child))
    if story:
        role, want, so = story
        add(templates["ac_given"].format(role=role, want=want, so=so or templates["ac_then_default"]))
    else:
        so_match = _SO_THAT.search(text)
        if so_match:
            add(templates["ac_outcome"].format(so=so_match["so"].strip().rstrip(".")))
    for pattern in _MEASURE:
        match = pattern.search(text)
        if match:
            add(templates["ac_target"].format(fragment=match.group(0).strip().rstrip(".,;")))
            break
    if not out:
        add(_statement(text, item_type, actor, templates["lang"]))
    return out


def _moscow(text: str) -> tuple[str, str | None]:
    """The text without a ``Must:`` / ``(Should)`` / ``Later:`` tag (leading or trailing), and its priority."""
    priority: str | None = None
    match = _MOSCOW.match(text)
    if match and len(text) > match.end():
        tag = (match["a"] or match["b"]).lower().replace("-", " ")
        priority = _MOSCOW_PRIORITY.get(tag, "low")
        text = _cap(text[match.end():].strip())
    trail = _MOSCOW_TRAIL.search(text)
    if trail and trail.start() > 0:
        tag = trail["t"].lower().replace("-", " ")
        priority = priority or _MOSCOW_PRIORITY.get(tag, "low")
        text = text[: trail.start()].rstrip()
    return text, priority


def _build_item(candidate: _Candidate, sections: list[_Section], templates: dict[str, str]) -> dict | None:
    text, tagged = _moscow(_ID_PREFIX.sub("", candidate.text).strip())
    story = _story(text)
    title = _title_of(text, story)
    if _letters(title) < 3:
        return None
    description = _truncate(text, 300)
    item_type = _item_type(text, title, story)
    steps: list[str] = []
    criteria_children: list[str] = []
    for child in candidate.children:
        (steps if _STEP_VERB.match(child) else criteria_children).append(child)
    subtasks = [{"title": _truncate(_cap(child), 140), "acceptanceCriteria": []} for child in steps[:8]]
    points = _points(description, item_type)
    if points >= 5 and not subtasks:
        subtasks = [
            {"title": _truncate(templates[key].format(title=title), 140), "acceptanceCriteria": []}
            for key in ("st_design", "st_build", "st_test")
        ]
    full = " ".join([text, *candidate.children])
    return {
        "title": title,
        "description": description,
        "type": item_type,
        "priority": tagged or _priority(text, _section_hint(sections, candidate.section)),
        "storyPoints": points,
        "labels": _labels(full),
        "acceptanceCriteria": _criteria(
            candidate, text, story, criteria_children, templates, item_type,
            _section_actor(sections, candidate.section),
        ),
        "subtasks": subtasks,
        "_section": candidate.section,
        "_order": candidate.order,
    }


def _dedupe(items: list[dict]) -> list[dict]:
    kept: list[dict] = []
    seen: dict[str, dict] = {}
    for item in items:
        key = _normalise(item["title"])
        tokens = _tokens(item["title"])
        twin = seen.get(key)
        if twin is None and len(tokens) >= 2:
            for other in kept[-200:]:
                shared = len(tokens & other["_tokens"])
                if shared and shared / len(tokens | other["_tokens"]) >= 0.9:
                    twin = other
                    break
        if twin is not None:
            if _PRIORITY_RANK[item["priority"]] < _PRIORITY_RANK[twin["priority"]]:
                twin["priority"] = item["priority"]
            continue
        item["_tokens"] = tokens
        seen[key] = item
        kept.append(item)
    return kept


# --------------------------------------------------------------------------------------------------
# Epics, sprints, project
# --------------------------------------------------------------------------------------------------


def _epic_sections(sections: list[_Section], items: list[dict]) -> dict[int, int | None]:
    """For every section that holds items, the section that becomes its epic (or None)."""
    holders = {item["_section"] for item in items}
    levels = [sections[i].level for i in holders if i > 0 and not sections[i].is_title]
    if not levels:
        return {i: None for i in holders}
    epic_level = min(levels)
    result: dict[int, int | None] = {}
    for index in holders:
        chain: list[int] = []
        cursor = index
        while cursor > 0 and not sections[cursor].is_title:
            chain.append(cursor)
            cursor = sections[cursor].parent
        eligible = [c for c in chain if sections[c].level >= epic_level]
        result[index] = eligible[-1] if eligible else None
    return result


def _first_paragraph(section: _Section) -> str:
    return next((b.text for b, _m in section.blocks if b.kind == "para" and _letters(b.text) > 10), "")


def _intro_paragraph(sections: list[_Section]) -> str:
    for section in sections[1:]:
        if _INTRO.match(section.title) and _first_paragraph(section):
            return _first_paragraph(section)
    for section in sections:
        if section.title_slide:
            return ". ".join(b.text.rstrip(".") for b, _m in section.blocks) + "."
    return next((p for p in (_first_paragraph(s) for s in sections) if p), "")


def _summary_of(text: str, limit: int, sentences: int = 2) -> str:
    return _truncate(" ".join(_sentences(text)[:sentences]), limit)


def _project_name(configured: str, blocks: list[_Block], first_line: str, file_name: str) -> str:
    name = configured
    if not name and blocks and blocks[0].kind == "heading":
        title = _heading_text(blocks[0].text)
        if title and not _BOILER.match(title):
            name = title
    if not name and first_line:
        line = _heading_text(first_line)
        if (
            0 < len(line) <= 60
            and not line.endswith((".", "!", "?"))
            and not _BULLET.match(first_line)
            and not _BOILER.match(line)
        ):
            name = line
    if not name:
        name = _cap(re.sub(r"[_\-.]+", " ", PurePath(file_name).stem).strip()) or "Project"
    return _truncate(name, 60)


def _project_key(name: str) -> str:
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    words = re.findall(r"[A-Za-z0-9]+", ascii_name)
    if not words:
        return "PRJ"
    key = ("".join(w[0] for w in words[:4]) if len(words) > 1 else words[0][:4]).upper()
    return (key + "XX")[: max(2, len(key))]


def _project_color(name: str) -> str:
    colors = [c.value for c in ProjectColor]
    return colors[int(hashlib.sha256(name.lower().encode()).hexdigest(), 16) % len(colors)]


def _plan_sprints(items: list[dict], capacity: int) -> int:
    """Assigns ``sprintIndex`` to every item (None = backlog) and returns how many sprints were used."""
    for item in items:
        item["sprintIndex"] = None
    order = sorted(
        (i for i in items if i["priority"] != "low"), key=lambda i: (_PRIORITY_RANK[i["priority"]], i["_order"])
    )
    sprint, load = -1, 0
    for item in order:
        points = item["storyPoints"] or 3
        if sprint < 0 or load + points > capacity:
            if sprint + 1 >= PLAN_LIMITS.sprints:
                continue  # overflow stays in the backlog
            sprint, load = sprint + 1, 0
        item["sprintIndex"] = sprint
        load += points
    return sprint + 1


def _sprint_dates(start: str, index: int, weeks: int) -> tuple[str, str]:
    try:
        begin = date.fromisoformat(start) + timedelta(weeks=weeks * index)
    except ValueError:
        return "", ""
    return begin.isoformat(), (begin + timedelta(days=weeks * 7 - 1)).isoformat()


# --------------------------------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------------------------------


def extract_plan(text: str, file_name: str, options: object) -> tuple[dict, list[str]]:
    """The plan (a ``PlanContract`` shaped dict) and the warnings for ``text``.

    ``options`` is a ``PlanOptions``. Raises ``AnalyzerError(422, RULES_NO_REQUIREMENTS)`` when the
    document holds nothing that looks like a requirement.
    """
    language = str(getattr(getattr(options, "language", "en"), "value", getattr(options, "language", "en")))
    templates = TEMPLATES.get(language, TEMPLATES["en"])
    warnings = ["rules-engine"]

    lines = _prepare_lines(text)
    first_line = next((line.strip() for line in lines if line.strip()), "")
    blocks = _parse_blocks(lines)
    sections = _build_sections(blocks)
    candidates, assumption_bullets, risk_bullets = _collect(sections)

    items = [built for c in candidates if (built := _build_item(c, sections, templates))]
    items = _dedupe(items)
    if not items:
        raise AnalyzerError(422, RULES_NO_REQUIREMENTS, NO_REQUIREMENTS_MESSAGE)

    if len(items) > PLAN_LIMITS.items:
        ranked = sorted(items, key=lambda i: (_PRIORITY_RANK[i["priority"]], i["_order"]))
        keep = {id(i) for i in ranked[: PLAN_LIMITS.items]}
        items = [i for i in items if id(i) in keep]
        warnings.append("items-capped")

    # Epics: the top-level sections that hold items
    holder_epic = _epic_sections(sections, items)
    counts: dict[int, int] = {}
    for item in items:
        epic = holder_epic.get(item["_section"])
        if epic is not None:
            counts[epic] = counts.get(epic, 0) + 1
    epic_ids = sorted(counts)
    if len(epic_ids) > PLAN_LIMITS.epics:
        best = sorted(epic_ids, key=lambda e: (-counts[e], e))[: PLAN_LIMITS.epics]
        epic_ids = sorted(best)
        warnings.append("epics-capped")
    epic_ref = {section: f"E{n}" for n, section in enumerate(epic_ids, start=1)}
    epics = []
    for section_index in epic_ids:
        prose = _first_paragraph(sections[section_index])
        epics.append(
            {
                "ref": epic_ref[section_index],
                "title": _truncate(sections[section_index].title, 140),
                "description": _summary_of(prose, 500)
                if prose
                else templates["epic_desc"].format(count=counts[section_index]),
            }
        )
    for number, item in enumerate(items, start=1):
        item["ref"] = f"T{number}"
        epic = holder_epic.get(item["_section"])
        item["epicRef"] = epic_ref.get(epic) if epic is not None else None

    # Sprints
    weeks = int(getattr(options, "sprintLengthWeeks", 2))
    capacity = (getattr(options, "teamSize", None) or 4) * weeks * POINTS_PER_PERSON_WEEK
    sprint_count = _plan_sprints(items, capacity)
    if any(i["priority"] != "low" and i["sprintIndex"] is None for i in items):
        warnings.append("sprints-capped")
    epic_title = {e["ref"]: e["title"] for e in epics}
    start = getattr(options, "startDate", "") or ""
    sprints = []
    for index in range(sprint_count):
        titles: list[str] = []
        members = [i for i in items if i["sprintIndex"] == index]
        for member in members:
            title = epic_title.get(member["epicRef"] or "", "")
            if title and title not in titles:
                titles.append(title)
        if not titles:
            titles = [m["title"] for m in members[:2]]
        begin, end = _sprint_dates(start, index, weeks)
        sprints.append(
            {
                "name": templates["sprint"].format(n=index + 1),
                "goal": _truncate(templates["goal"].format(what=templates["joiner"].join(titles[:3])), 300),
                "startDate": begin,
                "endDate": end,
            }
        )

    # Project and notes
    name = _project_name(getattr(options, "projectName", "") or "", blocks, first_line, file_name)
    key = getattr(options, "projectKey", "") or _project_key(name)
    description = _summary_of(_intro_paragraph(sections), 300, sentences=3)

    prose = [s for sec in sections for b, _m in sec.blocks for s in _sentences(b.text)]
    assumptions = list(dict.fromkeys(
        [*assumption_bullets, *(s for s in prose if _ASSUMPTION.search(s))]
    ))
    explicit_risk = re.compile(r"\brisk|risque|خطر|مخاطر", _I)
    risks = list(dict.fromkeys([
        *risk_bullets,
        *(
            s for s in prose
            if _RISK.search(s) and (explicit_risk.search(s) or not _REQ_STRONG.search(s))
        ),
    ]))
    assumptions = [_NOTE_LABEL.sub("", a).strip() for a in assumptions]
    risks = [_cap(_NOTE_LABEL.sub("", r).strip()) for r in risks]
    assumptions = [_truncate(a, 300) for a in assumptions][:MAX_NOTES] or [templates["assumption"]]
    risks = [_truncate(r, 300) for r in risks][:MAX_NOTES]

    for item in items:
        for private in ("_section", "_order", "_tokens"):
            item.pop(private, None)
    plan = {
        "project": {"name": name, "key": key, "description": description, "color": _project_color(name)},
        "sprints": sprints,
        "epics": epics,
        "items": items,
        "assumptions": assumptions,
        "risks": risks,
    }
    return plan, warnings
