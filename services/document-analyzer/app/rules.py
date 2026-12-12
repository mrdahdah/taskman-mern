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

from .backlog import STRUCTURED_BACKLOG, backlog_plan, parse_backlog
from .contracts import AnalyzerError, ProjectColor
from .dates import sprint_end
from .meeting import meeting_plan, parse_meeting
from .plan_limits import PLAN_LIMITS
from .roadmap import FOUNDATION, ROADMAP_TITLE, Phase, assign_phases, merge_trailing, parse_phases, stems

RULES_NO_REQUIREMENTS = "RULES_NO_REQUIREMENTS"
NO_REQUIREMENTS_MESSAGE = (
    "No requirements were found in this document. Use headings and bullet points, "
    "or turn on AI for this workspace."
)

# Candidates beyond this are not even scored: it keeps a pathological document bounded
MAX_CANDIDATES = 2000
MAX_NOTES = 8
POINTS_PER_PERSON_WEEK = 3
PLAN_TITLE_MAX = 70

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
        "st_design": "Design the approach",
        "st_build": "Implement the change",
        "st_test": "Write tests",
        "st_test_ac": "Tests pass",
        "st_ui": "Build the UI",
        "st_api": "Add the API endpoint",
        "st_service": "Add the service logic",
        "st_data": "Model the data",
        "st_integrate": "Integrate {thing}",
        "st_reproduce": "Reproduce the problem",
        "st_fix": "Fix the cause",
        "st_ep_schema": "Define request and response",
        "st_ep_handler": "Implement the handler",
        "task_build": "Build {title}",
        "task_implement": "Implement {title}",
        "task_endpoint": "Implement {endpoint}",
        "ac_component": "{name} can {what}.",
        "ac_endpoint": "{endpoint} responds as described in the document.",
        "sprint_named": "Sprint {n}: {name}",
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
        "st_design": "Concevoir l'approche",
        "st_build": "Mettre en œuvre le changement",
        "st_test": "Écrire les tests",
        "st_test_ac": "Les tests passent",
        "st_ui": "Construire l'interface",
        "st_api": "Ajouter le point d'accès",
        "st_service": "Ajouter la logique métier",
        "st_data": "Modéliser les données",
        "st_integrate": "Intégrer {thing}",
        "st_reproduce": "Reproduire le problème",
        "st_fix": "Corriger la cause",
        "st_ep_schema": "Définir la requête et la réponse",
        "st_ep_handler": "Implémenter le traitement",
        "task_build": "Construire {title}",
        "task_implement": "Mettre en œuvre {title}",
        "task_endpoint": "Implémenter {endpoint}",
        "ac_component": "{name} peut {what}.",
        "ac_endpoint": "{endpoint} répond comme décrit dans le document.",
        "sprint_named": "Sprint {n} : {name}",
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
        "st_design": "تصميم المقاربة",
        "st_build": "تنفيذ التغيير",
        "st_test": "كتابة الاختبارات",
        "st_test_ac": "تنجح الاختبارات",
        "st_ui": "بناء الواجهة",
        "st_api": "إضافة نقطة الوصول",
        "st_service": "إضافة منطق الخدمة",
        "st_data": "نمذجة البيانات",
        "st_integrate": "ربط {thing}",
        "st_reproduce": "إعادة إنتاج المشكلة",
        "st_fix": "إصلاح السبب",
        "st_ep_schema": "تعريف الطلب والاستجابة",
        "st_ep_handler": "تنفيذ المعالج",
        "task_build": "بناء {title}",
        "task_implement": "تنفيذ {title}",
        "task_endpoint": "تنفيذ {endpoint}",
        "ac_component": "يمكن لـ {name} {what}.",
        "ac_endpoint": "تستجيب {endpoint} كما هو موضح في المستند.",
        "sprint_named": "السبرنت {n}: {name}",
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
    r"goals?|objectives?|context|objectifs?|(?:executive )?summary|definitions|acronyms|table des mati[eè]res|sommaire|"
    r"objet|objectif|p[ée]rim[eè]tre|glossaire|"
    r"r[ée]f[ée]rences?|annexes?|historique(?: des r[ée]visions)?|contexte|aper[cç]u|présentation|"
    r"vue d.ensemble|مقدمة|نظرة عامة|الغرض|النطاق|الفهرس|المحتويات|المراجع|ملحق|الملاحق|مسرد(?: المصطلحات)?|"
    r"سجل التغييرات|خلفية|المقدمة|الأهداف|السياق"
)
_BOILER = re.compile(
    rf"^(?:{_BOILER_WORDS})(?:\s+(?:and|&|et|و)\s+(?:{_BOILER_WORDS}))?(?:\s+[A-Za-z0-9]|\s*[:–-].*)?$", _I
)
_INTRO = re.compile(
    r"^(?:introduction|overview|purpose|summary|background|abstract|goals?|context|aper[cç]u|présentation|objet|"
    r"contexte|objectifs?|vue d.ensemble|مقدمة|المقدمة|الأهداف|نظرة عامة|الغرض|ملخص|خلفية)\b",
    _I,
)
_ASSUMP_SECTION = re.compile(r"^(?:assumptions?|hypoth[eè]ses?|افتراضات|الافتراضات)\b", _I)
_RISK_SECTION = re.compile(
    r"^(?:risks?|risques?|dependenc(?:y|ies)|d[ée]pendances?|مخاطر|المخاطر|caveats?|warnings?|"
    r"(?:security )?notes?|limitations?)\b|.*\bcaveats?$",
    _I,
)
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

_MD_HEADING = re.compile(r"^(#{1,6})\s+(?!\s)(.+)$")


def _md_heading(stripped: str) -> tuple[int, str] | None:
    """A Markdown heading as (level, text) with its optional closing "#" run removed.

    Done in code rather than with a lazy pattern with overlapping blank and "#" runs, which backtracks
    quadratically; the text is the shortest non-empty prefix whose rest is only blanks then "#".
    """
    match = _MD_HEADING.match(stripped)
    if not match:
        return None
    body = match.group(2)
    end = len(body)
    while end > 0 and body[end - 1] == "#":
        end -= 1
    while end > 0 and body[end - 1].isspace():
        end -= 1
    return len(match.group(1)), body[:end] or body[:1]
_NUM_HEADING = re.compile(r"^(?P<num>\d{1,2}(?:\.\d{1,2})+\.?|\d{1,2})\s+(?P<text>\S.*)$")
_BULLET = re.compile(
    r"^(?P<indent>[ \t]*)(?P<marker>[-*•◦▪▫‣∙·●○■□–—✓✔☐☑►▸+]|\d{1,3}[.)]|[A-Za-z][.)]|"
    r"\((?:\d{1,3}|[A-Za-z]|[ivxlcdmIVXLCDM]+)\)|[ivxIVX]+[.)])\s+(?P<text>\S.*)$"
)
_PAGE_NUMBER = re.compile(
    r"^\s*(?:[-–—]\s*)?(?:(?:page|p\.|صفحة)\s*)?\d{1,4}(?:\s*(?:/|of|sur|من)\s*\d{1,4})?\s*(?:[-–—]\s*)?$", _I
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
_SO_THAT = re.compile(r"\s(?:so that|afin (?:de|d[’']|que)|حتى|لكي)\s*(?P<so>(?!\s).+|[^\S\n])$", _I)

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
    r"(?<![\w-])(?:fix|bug|defect|crash(?:es|ing)?|broken|regression|(?:does not|doesn't|do not|don't) work)\b|"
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


_ROW_SUFFIX = r"(?:Module|Service|Generator|Controller|Worker|Queue|Job|Page|Screen|API|Endpoint|Schema|Model|Table)"
_ROW_BRANDS = (
    r"(?!(?:GitHub|GitLab|JavaScript|TypeScript|PowerPoint|PostgreSQL|MongoDB|GraphQL|WhatsApp|YouTube|"
    r"LinkedIn|DevOps|OpenAI|FastAPI|MySQL|NestJS|NextJS|ReactJS|NodeJS)\b)"
)
# A table row that names a component: "UploadModule Receive file or prompt, validate, ..."
_ROW_START = re.compile(
    rf"^{_ROW_BRANDS}(?P<name>(?:[A-Z][a-z0-9]+){{2,}}|(?:[A-Z][a-z]+ ){{1,3}}{_ROW_SUFFIX}|"
    rf"[A-Z][A-Za-z0-9]*{_ROW_SUFFIX})"
    r"\s+(?P<rest>[A-Z].*)$"
)
_ENDPOINT = re.compile(r"^(?P<method>GET|POST|PUT|PATCH|DELETE)\s+(?P<path>/[^\s,;]*)")
_CODE_START = re.compile(
    r"^\s*(?:@\w+|import\s|export\s|const\s|let\s|var\s|async\s|await\s|function\s|class\s|interface\s|enum\s|"
    r"type\s+\w+\s*=|model\s+\w+\s*\{|for\s*\(|if\s*\(|while\s*\(|return\b|throw\b|try\s*\{|\}|\)|\]|</?\w+>|\$\{)"
)
_CODE_ANY = re.compile(
    r"=>|\w\.\w+\(|\bz\.\w+|\bthis\.\w+|\bawait\b|\s//\s|<[A-Z]\w*>|^[A-Z][A-Z0-9_]{2,}=\S|\$\{|\{[^}:]*:[^}]*\}"
)
_CONTEXT = re.compile(
    r"^(?:.*\bscope\b.*|product flow\b.*|about\b.*|recommended\b.*)$",
    _I,
)
_NO_SYNTH = re.compile(r"^(?:cost|costs|pricing|budget|co[uû]ts?|tarifs?)\b", _I)
_PRINCIPLE_SECTION = re.compile(r"^(?:design )?principles?\b", _I)
_R4_STOP = re.compile(
    r"^(?:the|a|an|this|that|these|those|it|they|we|you|one|each|if|when|as|in|on|for|yes|no|and|or|but|with|by|to|of|"
    r"le|la|les|un|une|des)\b",
    _I,
)
_SECTION_WORD = re.compile(r"^\s*(?:section|chapter|part|chapitre|partie)\b", _I)
_BARE_SECTION = re.compile(r"^\s*(?:(?:section|chapter|part|chapitre|partie)\s+)?(\d{1,2})\s*(?:[.)]\s*)?$", _I)
_INLINE_SECTION = re.compile(
    r"^\s*(?:section|chapter|part|chapitre|partie)\s+(\d{1,2})\s*[:.\-–—]\s*(\S.*)$", _I
)
_STEP_PREFIX = re.compile(
    r"^(?:steps?|phases?|sections?|chapters?|parts?|étapes?|etapes?)\s+\d+(?:\s*(?:to|-|–|à)\s*\d+)?\s*[-–—:.]\s*", _I
)
_EXPLICIT_RISK = re.compile(r"\brisk|risque|خطر|مخاطر", _I)
_LIMIT_RISK = re.compile(r"\b(?:risks?|limits?|limited|limitations?|caveats?|bottlenecks?|burn)\b", _I)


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
    text = _STEP_PREFIX.sub("", text)
    return _cap(text.strip())


def _story(text: str) -> tuple[str, str, str | None] | None:
    for pattern in (_STORY_EN, _STORY_FR, _STORY_AR):
        match = pattern.match(text)
        if match:
            return match["role"].strip(), match["want"].strip(" ,"), (match["so"] or "").strip() or None
    return None


_CLAUSE_BOUNDARY = re.compile(
    r",\s|:\s|;\s|\s\(|\s(?:so that|which|unless|when|because|while|whereas|and|or)\s", _I
)
_DANGLING = {"in", "of", "the", "a", "an", "and", "or", "to", "for", "with", "by", "on", "at", "from", "as", "into"}
_CONDITION_LEAD = re.compile(
    r"^(?:if|when|once|after|before|unless|whenever|while|as soon as|in case|si|quand|lorsque)\b"
    r"[^,;:]{3,90},\s*(?P<main>\S.*)$",
    _I,
)
_PREPOSITIONS = {"with", "of", "for", "to", "in", "on", "by", "and", "or", "the", "a", "an", "at", "from", "via", "per"}
_LABEL_ROW = re.compile(r"^(?P<label>[A-Z][A-Za-z-]+(?: [a-z][A-Za-z-]+){0,2})\s+(?P<rest>[A-Z][a-z].*)$")


def _clause_cut(text: str, limit: int = PLAN_TITLE_MAX) -> str:
    """At most ``limit`` characters, cut at a clause boundary (comma, colon, parenthesis, "which" ...), no ellipsis."""
    text = text.strip()
    if len(text) <= limit:
        return text
    cut = -1
    for match in _CLAUSE_BOUNDARY.finditer(text):
        before = text[: match.start()]
        if 20 <= match.start() <= limit and before.count("(") <= before.count(")"):
            cut = match.start()
    if cut == -1:
        space = text.rfind(" ", 0, limit + 1)
        cut = space if space >= 20 else limit
    words = text[:cut].rstrip(" ,;:-–(").split()
    while len(words) > 3 and words[-1].lower().strip(",;:") in _DANGLING:
        words.pop()
    return " ".join(words)


def _short(text: str) -> str:
    """A subtask title: capitalised, no trailing period, at most 70 characters."""
    return _clause_cut(_cap(text.strip().rstrip(".")), 70)


def _label_title(label: str, rest: str) -> str:
    """"Grounding Each quiz question must exist ..." (a table row) -> "Grounding: each quiz question must exist"."""
    clause = _title_of(rest, None)
    return f"{label}: {_clause_cut(_lower_first(clause), max(20, PLAN_TITLE_MAX - len(label) - 2))}"


def _title_of(text: str, story: tuple[str, str, str | None] | None) -> str:
    text = _ID_PREFIX.sub("", text)
    if story:
        title = re.sub(r"^(?:to|be able to|pouvoir|أن)\s+", "", story[1], flags=_I)
    else:
        parts = _sentences(text)
        title = parts[0] if parts else text
        condition = _CONDITION_LEAD.match(title)
        if condition:
            title = condition["main"]  # "If X fits the context, use the single call" -> the main clause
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
        title = re.split(r"(?<!\s)\s+(?:so that|in order to|afin de|حتى|لكي)\s+|;", title, maxsplit=1, flags=_I)[0]
    title = title.strip().rstrip(".,;:!؟ ")
    return _clause_cut(_cap(title), PLAN_TITLE_MAX)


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
    closed: bool = False  # a subtitle: the next line starts a new paragraph
    table: bool = False  # a flattened table: many short lines with hardly any sentence end
    marker: str = ""
    lines: int = 1
    chars: int = 0
    ends: int = 0


def _is_code_line(line: str) -> bool:
    """Source code, schema or configuration lines that PDF text carries along with the prose."""
    text = line.strip()
    if not text:
        return False
    if _CODE_START.match(text) or _CODE_ANY.search(text):
        return True
    if text.count(";") >= 2:
        return True
    if text.endswith((");", "});", "{", "}", "[", "]);")) or (text.endswith(";") and re.search(r"[(){}=@]", text)):
        return True
    return bool(re.match(r"^[a-z_]\w*\??:\s", text) and text.endswith((",", ";", "{", "[")))


def _prepare_lines(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\f", "\n\n")
    for odd in ("\u00a0", "\u200b", "\u200e", "\u200f"):
        text = text.replace(odd, " " if odd == "\u00a0" else "")
    raw = [line.rstrip().expandtabs(4) for line in text.split("\n")]
    lines: list[str] = []
    fenced = False
    for line in raw:
        if line.strip().startswith("```"):
            fenced = not fenced
            continue
        if not fenced and not _is_code_line(line):
            lines.append(line)

    # "01" alone, then "Product flow and scope" (also "1.", "1)", "Section 3", "Chapter 2: Billing"): one heading
    zero_padded = sum(1 for line in lines if re.fullmatch(r"\s*0\d\s*", line)) >= 2
    merged: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        inline = _INLINE_SECTION.match(line)
        if inline and _heading_like(inline.group(2).strip()):
            merged.append(f"{inline.group(1)} {inline.group(2).strip()}")
            index += 1
            continue
        bare = _BARE_SECTION.match(line)
        if bare and (
            _SECTION_WORD.match(line)
            or line.strip().endswith((".", ")"))
            or (zero_padded and re.fullmatch(r"\s*\d{2}\s*", line))
        ):
            following = next((j for j in range(index + 1, len(lines)) if lines[j].strip()), None)
            if following is not None:
                title = lines[following].strip()
                if _heading_like(title) and not _BULLET.match(lines[following]):
                    end = following
                    extra = lines[end + 1].strip() if end + 1 < len(lines) else ""
                    short = extra and len(extra.split()) <= 2 and extra[:1].islower()
                    if short and not extra.endswith((".", ",", ":")):
                        title = f"{title} {extra}"
                        end += 1
                    merged.append(f"{bare.group(1)} {title}")
                    index = end + 1
                    continue
        merged.append(line)
        index += 1
    lines = [line for line in merged if not _PAGE_NUMBER.match(line)]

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
    # A short line that repeats three times or more is a running header or footer ("Educator Helper | Spec").
    # The one copy that opens the document stays (it is the title); every other copy goes.
    first_index = next((n for n, line in enumerate(lines) if line.strip()), -1)
    kept: list[str] = []
    for n, line in enumerate(lines):
        if candidate(line) and counts[key(line)] >= 3 and n != first_index:
            continue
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


def _row_complete(text: str) -> bool:
    """A component row ends once its "AI involved?" cell (Yes / No) and any parenthesis are closed."""
    return text.count("(") <= text.count(")") and re.search(r"\s(?:Yes|No)\b\s*\S", text) is not None


def _parse_blocks(lines: list[str], numbered: bool = False) -> list[_Block]:
    """Headings, bullets, table rows and paragraphs.

    ``numbered`` is set for documents with several numbered or markdown sections: plain sub-headings
    ("Request lifecycle") then always sit one level below the last numbered section, never beside it.
    """
    blocks: list[_Block] = []
    bullet_stack: list[int] = []
    last_bullet: tuple[str, int, int] | None = None  # kind, raw indent, effective indent
    state = {"seen": False, "level": 0, "structured": False, "content": False}
    prev_blank = True
    previous_length = 0  # length of the physical line before this one: a full-width line wraps into the next

    def next_line(i: int) -> str | None:
        return next((lines[j] for j in range(i + 1, len(lines)) if lines[j].strip()), None)

    def next_is_bullet(i: int) -> bool | None:
        following = next_line(i)
        return None if following is None else bool(_BULLET.match(following))

    def next_is_requirement(i: int) -> bool:
        following = next_line(i)
        if following is None:
            return False
        match = _BULLET.match(following)
        line = _inline(match["text"] if match else following.strip())
        return bool(match) or _is_requirement((_sentences(line) or [line])[0])

    def next_starts_upper(i: int) -> bool:
        following = next_line(i)
        if following is None:
            return False
        first = following.strip()[:1]
        return first.isupper() or first.isdigit() or bool(_BULLET.match(following))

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
            previous_length = 0
            continue
        last = blocks[-1] if blocks else None
        was_blank, prev_blank = prev_blank, False
        line_length, previous_length = previous_length, len(stripped)
        if last is not None and last.kind != "heading":
            state["content"] = True

        md = _md_heading(stripped)
        if md:
            add_heading(md[1], md[0], True)
            continue

        num = _NUM_HEADING.match(stripped)
        if num and _heading_like(num["text"]) and not num["text"][:1].islower():
            add_heading(num["text"], num["num"].rstrip(".").count(".") + 1, True)
            continue

        if _ENDPOINT.match(stripped):
            blocks.append(_Block("bullet", _inline(stripped), 0, gap=was_blank))
            bullet_stack[:] = [0]
            last_bullet = ("sym", 0, 0)
            continue
        row = _ROW_START.match(stripped)
        if row and not _BULLET.match(raw):
            blocks.append(_Block("row", _inline(stripped), 0, gap=was_blank))
            bullet_stack.clear()
            last_bullet = None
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
            blocks.append(_Block("bullet", text, len(bullet_stack) - 1, gap=was_blank, marker=marker))
            last_bullet = (kind, indent, effective)
            continue
        if num:
            # A dotted number in front of a full sentence is a numbered requirement ("3.2.1 The system shall")
            blocks.append(_Block("bullet", _inline(num["text"]), 0, gap=was_blank))
            bullet_stack[:] = [0]
            last_bullet = ("num", 0, 0)
            continue

        # A table row still waiting for its last cells ("No (OCR fallback" / "optional) extract")
        incomplete = last is not None and last.kind == "row" and not _row_complete(last.text) and last.level < 5
        if last is not None and incomplete and not was_blank:
            last.text = _join(last.text, _inline(stripped))
            last.level += 1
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
        # In a numbered document a short capitalised line that follows a finished sentence, bullet or table
        # is a sub-heading ("Request lifecycle", "Normalization pipeline", "Redis caveat")
        sub_heading = (
            numbered
            and head_ok
            and len(words) <= 5
            and last is not None
            and bare[:1].isupper()
            and not any(ch.isdigit() for ch in bare)
            and not re.search(r"[|/+=]", bare)
            and not _R4_STOP.match(bare)
            and (last.kind in ("row", "heading") or last.text.endswith((".", "!", "?", "؟", ":")))
            and next_starts_upper(i)
        )
        if head_ok and (can_start or short_lead or sub_heading):
            allcaps = bare.isupper() and _letters(bare) > 1
            nxt = next_is_bullet(i)
            if (
                colon or allcaps or short_lead or sub_heading or _is_title_case(words)
                or (was_blank and (nxt or next_is_blank(i) or next_is_requirement(i)))
            ):
                level = 1
                if not allcaps and state["seen"]:
                    if numbered:
                        level = state["level"] + 1 if state["structured"] else state["level"]
                    else:
                        # Under an empty numbered heading a plain heading is its child; otherwise a sibling
                        level = state["level"] + 1 if state["structured"] and not state["content"] else state["level"]
                add_heading(bare, min(level, 6), False)
                continue

        # Continuation of a hard-wrapped bullet or paragraph
        if last is not None and not was_blank:
            if last.kind == "bullet":
                wrapped = not last.text.endswith((".", "!", "?", "؟", ":")) and line_length >= 85
                if text[:1].islower() or raw.startswith(" ") or wrapped:
                    last.text = _join(last.text, text)
                    continue
            elif last.kind == "para" and not last.closed:
                last.text = _join(last.text, text)
                last.lines += 1
                last.chars += len(text)
                last.ends += text.endswith((".", "!", "?", "؟"))
                continue
        # A short line right under a section heading is its subtitle, not the start of the first sentence
        closed = (
            last is not None
            and last.kind == "heading"
            and last.structured
            and len(text) <= 80
            and text[-1] not in ".!?؟:"
            and next_starts_upper(i)
        )
        blocks.append(
            _Block(
                "para", text, gap=was_blank, closed=closed,
                chars=len(text), ends=int(text.endswith((".", "!", "?", "؟"))),
            )
        )
        bullet_stack.clear()
        last_bullet = None
    for block in blocks:
        if block.kind == "para" and block.lines >= 6:
            ratio = block.ends / block.lines
            block.table = ratio < 0.15 or (block.chars / block.lines < 75 and ratio < 0.3)
        elif block.kind == "para" and block.lines >= 3:
            block.table = block.ends == 0 and block.chars / block.lines < 35
    return blocks


def _parse(lines: list[str]) -> tuple[list[_Block], bool]:
    blocks = _parse_blocks(lines)
    if sum(1 for b in blocks if b.kind == "heading" and b.structured) >= 3:
        return _parse_blocks(lines, numbered=True), True
    return blocks, False


# --------------------------------------------------------------------------------------------------
# Sections and candidates
# --------------------------------------------------------------------------------------------------


@dataclass
class _Section:
    title: str
    level: int
    kind: str  # normal | boiler | assump | risk | principle | roadmap
    parent: int
    blocks: list[tuple[_Block, str | None]] = field(default_factory=list)
    is_title: bool = False
    title_slide: bool = False
    cover: bool = False
    structured: bool = False


@dataclass
class _Candidate:
    text: str
    section: int
    order: int
    children: list[str] = field(default_factory=list)
    extra_criteria: list[str] = field(default_factory=list)
    row: bool = False
    para: bool = False


_KEPT_KINDS = ("boiler", "assump", "risk", "principle", "roadmap")


def _special_kind(title: str, inherited: str) -> str:
    if _CRITERIA_SECTION.match(title):
        return "criteria"
    if _ASSUMP_SECTION.match(title):
        return "assump"
    if _PRINCIPLE_SECTION.match(title):
        return "principle"
    if _RISK_SECTION.match(title):
        return "risk"
    if ROADMAP_TITLE.search(title):
        return "roadmap"
    if _BOILER.match(title) or _CONTEXT.match(title):
        return "boiler"
    return inherited if inherited in _KEPT_KINDS else "normal"


def _build_sections(blocks: list[_Block], numbered: bool = False) -> list[_Section]:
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
        section = _Section(title, block.level, _special_kind(title, sections[stack[-1]].kind), stack[-1])
        section.structured = block.structured
        sections.append(section)
        stack.append(len(sections) - 1)
    headings = sections[1:]
    if numbered:
        # Everything before the first numbered / markdown heading is the cover: title, subtitle, stack line
        first_structured = next((n for n, s in enumerate(sections) if n > 0 and s.structured), None)
        if first_structured is not None:
            for n in range(first_structured):
                sections[n].cover = True
                sections[n].kind = "boiler"
    if headings:
        first = headings[0]
        bullets = sum(1 for b, _m in first.blocks if b.kind == "bullet")
        if (
            len(headings) > 1
            and not first.cover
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


def _collect(sections: list[_Section]) -> tuple[list[_Candidate], list[str], list[str], list[str]]:
    """Work candidates plus the assumption, risk and design-principle statements of the document."""
    candidates: list[_Candidate] = []
    assumptions: list[str] = []
    risks: list[str] = []
    principles: list[str] = []
    for index, section in enumerate(sections):
        current: _Candidate | None = None
        last: _Candidate | None = None
        chain: _Candidate | None = None  # the requirement the next plain lines belong to
        for position, (block, mode) in enumerate(section.blocks):
            if section.kind in ("assump", "risk", "principle"):
                target = {"assump": assumptions, "risk": risks, "principle": principles}[section.kind]
                if block.kind == "bullet" and block.level == 0:
                    target.append(block.text)
                elif block.kind == "para":
                    for sentence in (x for x in _sentences(block.text) if len(x) >= 20):
                        if section.kind == "assump" and _EXPLICIT_RISK.search(sentence):
                            risks.append(sentence)  # "A risk is that ..." inside "Assumptions and risks"
                        elif section.kind == "risk" and _ASSUMPTION.search(sentence):
                            assumptions.append(sentence)
                        else:
                            target.append(sentence)
                continue
            if section.kind in ("boiler", "roadmap"):
                continue
            if mode == "criteria":
                if last is not None:
                    last.extra_criteria.extend([block.text] if block.kind == "bullet" else _sentences(block.text))
                continue
            if len(candidates) >= MAX_CANDIDATES:
                break
            if block.kind in ("bullet", "row"):
                if block.kind == "bullet" and block.level > 0 and current is not None:
                    current.children.append(block.text)
                    continue
                if _METADATA.match(block.text) or _letters(block.text) < 3:
                    current = None
                    continue
                numbered_row = block.kind == "bullet" and re.fullmatch(r"\d{1,3}[.)]", block.marker) is not None
                current = _Candidate(
                    block.text, index, len(candidates), row=block.kind == "row", para=numbered_row
                )
                candidates.append(current)
                last = chain = current
            elif block.table:
                current = None  # a flattened table is not prose: its cells are not requirements
                continue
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
                        current = _Candidate(sentence, index, len(candidates), para=True)
                        candidates.append(current)
                        last = chain = current
                    elif chain is not None and len(chain.extra_criteria) < 6:
                        # A plain line right after a requirement says how to check it
                        chain.extra_criteria.append(sentence)
    return candidates, assumptions, risks, principles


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
    if _SPIKE.search(haystack) or re.match(r"compare\b", title, _I):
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
    r"^(?P<pre>(?:\S+\s+){0,3}?)(?:يجب|ينبغي|يمكن)\s+(?:على\s+(?P<who>\S+)\s+)?(?:(?:أن|ان)\s+)?(?P<rest>(?!\s).+|[^\S\n])$"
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
    """Lower-case the first letter unless the first word is an acronym or CamelCase ("OpenAI", "API")."""
    first = text.split(" ", 1)[0]
    return text if any(c.isupper() for c in first[1:]) else text[:1].lower() + text[1:]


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
        coordinated = re.match(r"(ou|et)\s+(\S+)(?:\s+(?!\s)(.*))?$", tail, _I)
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


def _split_parts(text: str) -> list[str]:
    """Comma / semicolon separated responsibilities, keeping parenthesised lists in one piece."""
    parts: list[str] = []
    depth = 0
    current = ""
    for char in text:
        if char in "([":
            depth += 1
        elif char in ")]":
            depth = max(0, depth - 1)
        if char in ",;" and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += char
    parts.append(current)
    return [re.sub(r"\s+", " ", part).strip(" .") for part in parts if part.strip(" .")]


_UI_WORDS = re.compile(
    r"\b(?:page|screen|form|button|dashboard|editor|ui|view|interface|layout|display|menu|modal|shell|frontend|"
    r"front-end|next\.js|tiptap|slide)\b|(?<!\w)(?:écran|صفحة|واجهة)", _I
)
_API_WORDS = re.compile(r"\b(?:api|endpoints?|routes?|rest|http|controller)\b", _I)
_BACKEND_WORDS = re.compile(
    r"\b(?:server|backend|service|queue|worker|jobs?|module|handler|bullmq|redis|processor|pipeline)\b", _I
)
_DATA_WORDS = re.compile(
    r"\b(?:schema|model|table|prisma|database|db|storage|migration|entity|postgres\w*|sql|json)\b", _I
)
_INTEGRATION_WORDS = re.compile(
    r"\b(?:openai|ai|llm|socket(?:\.io)?|websockets?|export|webhook|integrat\w+|s3|oauth|stripe|e-?mail|sms|"
    r"redis|bullmq|queue)\b",
    _I,
)


_COMPONENT_VERBS = {
    "receive", "validate", "store", "create", "turn", "render", "orchestrate", "extract", "analyze", "analyse",
    "generate", "send", "schedule", "build", "share", "convert", "parse", "save", "load", "track", "enqueue",
}


_TECH = tuple(
    (re.compile(pattern, _I), name)
    for pattern, name in (
        (r"\bbullmq\b", "BullMQ"), (r"socket\.?io|\bwebsockets?\b", "Socket.IO"), (r"\bopenai\b", "OpenAI"),
        (r"\bredis\b", "Redis"), (r"\bs3\b", "S3"), (r"\bstripe\b", "Stripe"), (r"\boauth\b", "OAuth"),
        (r"\bsentry\b", "Sentry"), (r"\bzod\b", "Zod"), (r"\btiptap\b", "Tiptap"), (r"\bprisma\b", "Prisma"),
        (r"better auth", "Better Auth"), (r"\brecharts\b", "Recharts"), (r"\btesseract\b", "Tesseract"),
    )
)
_UI_TITLE = re.compile(
    r"\b(?:page|screen|form|button|dashboard|editor|view|ui|component|interface|layout|menu|modal|shell)\b|"
    r"^(?:see|view|show|display|browse|list)\b|(?<!\w)(?:écran|صفحة|واجهة)",
    _I,
)
_API_TITLE = re.compile(r"\b(?:api|endpoints?|routes?|controller|rest|webhooks?)\b", _I)
_DATA_TITLE = re.compile(
    r"\b(?:schema|data model|table|entity|entities|field|fields|column|database|prisma|migration|db)\b", _I
)
_BACKEND_TITLE = re.compile(
    r"\b(?:server|backend|service|queue|worker|jobs?|module|processor|pipeline|handler|bullmq|redis|generator)\b", _I
)


def _tech_name(title: str, text: str) -> str | None:
    for source in (title, text):
        for pattern, name in _TECH:
            if pattern.search(source):
                return name
    return None


def _tests_subtask(templates: dict[str, str]) -> dict:
    return {"title": templates["st_test"], "acceptanceCriteria": [templates["st_test_ac"]]}


def _subtasks(
    title: str,
    text: str,
    item_type: str,
    real: list[str],
    templates: dict[str, str],
    endpoint: str | None = None,
    component: bool = False,
) -> list[dict]:
    """2 to 5 short subtasks: the document's own steps first, else templates for what the task IS.

    Backend components (UploadModule ...) never get UI subtasks; the UI and data templates need the
    task's own title to name a screen or a schema. The last subtask is always "Write tests".
    """
    parent = _normalise(title)
    parts = [_short(part) for part in real if part.strip()]
    parts = [part for part in parts if _normalise(part) != parent]
    if item_type == "spike":
        return [{"title": part, "acceptanceCriteria": []} for part in parts[:5]]
    out = parts[:4]
    if len(out) < 2:
        picks: list[str] = []
        if endpoint:
            picks = [templates["st_ep_schema"], templates["st_ep_handler"]]
        elif item_type == "bug":
            picks = [templates["st_reproduce"], templates["st_fix"]]
        else:
            if component:
                picks.append(templates["st_service"])
            else:
                if _UI_TITLE.search(title):
                    picks.append(templates["st_ui"])
                if _API_TITLE.search(title):
                    picks.append(templates["st_api"])
                elif _BACKEND_TITLE.search(title):
                    picks.append(templates["st_service"])
                if _DATA_TITLE.search(title):
                    picks.append(templates["st_data"])
            tech = _tech_name(title, text)
            if tech:
                picks.append(templates["st_integrate"].format(thing=tech))
            if not picks:
                picks = [templates["st_build"]]
            elif len(out) + len(picks) < 2:
                picks.insert(0, templates["st_design"])
        out += picks[: max(0, 3 - len(out))]
    subtasks = [{"title": part, "acceptanceCriteria": []} for part in out]
    subtasks.append(_tests_subtask(templates))
    unique: list[dict] = []
    for subtask in subtasks:
        if subtask["title"] not in [u["title"] for u in unique]:
            unique.append(subtask)
    return unique[:5]


def _with_points(item: dict) -> dict:
    """A task with three or more subtasks is at least a 3."""
    if len(item["subtasks"]) >= 3 and (item["storyPoints"] or 0) < 3:
        item["storyPoints"] = 3
    return item


def _item_dict(
    *,
    title: str,
    description: str,
    item_type: str,
    priority: str,
    points: int,
    labels: list[str],
    criteria: list[str],
    subtasks: list[dict],
    candidate: _Candidate,
    **extra: object,
) -> dict:
    return _with_points(
        {
            "title": title,
            "description": description,
            "type": item_type,
            "priority": priority,
            "storyPoints": points,
            "labels": labels,
            "acceptanceCriteria": criteria,
            "subtasks": subtasks,
            "_section": candidate.section,
            "_order": candidate.order,
            **extra,
        }
    )


def _component_item(candidate: _Candidate, raw: str, hint: str | None, templates: dict[str, str]) -> dict | None:
    """A table row that names a component: "UploadModule Receive file or prompt, validate, store original"."""
    match = _ROW_START.match(raw)
    if match is None:
        return None
    name = match["name"]
    responsibility = re.split(r"(?<!\s)\s+(?:Yes|No)\b", match["rest"], maxsplit=1)[0].strip()
    parts = _split_parts(responsibility)
    steps = [p for p in parts if _ACTION_VERBS.match(p) or p.split()[0].lower() in _COMPONENT_VERBS]
    structural = parts if len(parts) >= 2 and len(steps) * 2 >= len(parts) else []
    doable = [p for p in parts if _ACTION_VERBS.match(p) or p.split()[0].lower() in _COMPONENT_VERBS][:2]
    criteria = [_truncate(f"{name}: {responsibility.rstrip('.')}.", 300)] if responsibility else []
    criteria += [_truncate(templates["ac_component"].format(name=name, what=_lower_first(p)), 300) for p in doable]
    criteria = criteria or [_truncate(raw, 300)]
    return _item_dict(
        title=_truncate(templates["task_build"].format(title=name), PLAN_TITLE_MAX),
        description=_truncate(responsibility or raw, 300),
        item_type="task",
        priority=_priority(responsibility, hint),
        points=_points(responsibility, "task"),
        labels=_labels(raw),
        criteria=criteria,
        subtasks=_subtasks(name, responsibility, "task", structural, templates, component=True),
        candidate=candidate,
        _kind="component",
    )


def _endpoint_item(
    candidate: _Candidate, text: str, match: re.Match[str], hint: str | None, templates: dict[str, str]
) -> dict:
    endpoint = f"{match['method']} {match['path']}"
    rest = text[match.end():]
    extra = re.match(r"(?:\s*,\s*/\S+)*", rest)
    purpose = rest[extra.end():] if extra else rest
    purpose = purpose.lstrip(" -–:").strip()
    first = (_sentences(purpose) or [""])[0].strip()
    if first:
        criterion = _truncate(f"{endpoint}: {first.rstrip('.')}.", 300)
    else:
        criterion = _truncate(templates["ac_endpoint"].format(endpoint=endpoint), 300)
    steps = [c for c in candidate.children if _STEP_VERB.match(c)]
    return _item_dict(
        title=_truncate(templates["task_endpoint"].format(endpoint=endpoint), PLAN_TITLE_MAX),
        description=_truncate(text, 300),
        item_type="task",
        priority=_priority(text, hint),
        points=_points(text, "task"),
        labels=_labels(f"api {text}"),
        criteria=[criterion],
        subtasks=_subtasks(endpoint, text, "task", steps, templates, endpoint=endpoint),
        candidate=candidate,
        _kind="endpoint",
    )


_ACTOR_START = re.compile(
    r"^(?:(?:the\s+|a\s+|an\s+)?(?:students?|teachers?|users?|admins?|administrators?|patients?|customers?|"
    r"clients?|doctors?|employees?|managers?|owners?|visitors?|members?)|"
    r"(?:the|this|our)\s+(?:system|app|application|platform|portal|server|backend|frontend|service|worker))\b",
    _I,
)


def _label_ok(label: str) -> bool:
    words = label.split()
    return (
        len(words) <= 3
        and words[-1].lower() not in _PREPOSITIONS
        and not _R4_STOP.match(label)
        and not _ACTION_VERBS.match(label)
        and not _IMPERATIVE.match(label)
        and not _REQ.search(label)
    )


def _is_statement(text: str, item_type: str, story: object, tagged: str | None) -> bool:
    """A plain statement of fact or approach: no modal verb, no actor, not a story, bug or spike."""
    return (
        story is None
        and tagged is None
        and item_type not in ("bug", "spike")
        and not _REQ_STRONG.search(text)
        and not _REQ_WEAK.search(text)
        and not _ACTOR_START.match(text)
        and not _ENDPOINT.match(text)
    )


def _grouped_item(run: list[dict], sections: list[_Section]) -> dict:
    """Three or more plain statements under one sub-heading are one task, each statement a subtask."""
    section = sections[run[0]["_section"]]
    description = _truncate(" ".join(i["description"].rstrip(".") + "." for i in run), 300)
    priority = min((i["priority"] for i in run), key=lambda p: _PRIORITY_RANK[p])
    labels: list[str] = []
    for item in run:
        labels += [label for label in item["labels"] if label not in labels]
    return _with_points(
        {
            "title": _clause_cut(section.title, PLAN_TITLE_MAX),
            "description": description,
            "type": "task",
            "priority": priority,
            "storyPoints": max(i["storyPoints"] or 0 for i in run) or None,
            "labels": labels[:3],
            "acceptanceCriteria": [_truncate(i["description"], 300) for i in run][:6],
            "subtasks": [{"title": _short(i["title"]), "acceptanceCriteria": []} for i in run][:8],
            "_section": run[0]["_section"],
            "_order": run[0]["_order"],
            "_stmt": False,
        }
    )


def _build_item(candidate: _Candidate, sections: list[_Section], templates: dict[str, str]) -> dict | None:
    raw = _ID_PREFIX.sub("", candidate.text).strip()
    hint = _section_hint(sections, candidate.section)
    if candidate.row:
        return _component_item(candidate, raw, hint, templates)
    text, tagged = _moscow(raw)
    endpoint = _ENDPOINT.match(text)
    if endpoint:
        item = _endpoint_item(candidate, text, endpoint, hint, templates)
        item["priority"] = tagged or item["priority"]
        return item
    story = _story(text)
    label = _LABEL_ROW.match(text) if candidate.para and story is None else None
    if label and not _label_ok(label["label"]):
        label = None
    title = _label_title(label["label"], label["rest"]) if label else _title_of(text, story)
    if _letters(title) < 3:
        return None
    description = _truncate(text, 300)
    item_type = _item_type(text, title, story)
    steps: list[str] = []
    criteria_children: list[str] = []
    for child in candidate.children:
        (steps if _STEP_VERB.match(child) else criteria_children).append(child)
    full = " ".join([text, *candidate.children])
    return _item_dict(
        title=title,
        description=description,
        item_type=item_type,
        priority=tagged or _priority(text, hint),
        points=_points(description, item_type),
        labels=_labels(full),
        criteria=_criteria(
            candidate, text, story, criteria_children, templates, item_type,
            _section_actor(sections, candidate.section),
        ),
        subtasks=_subtasks(title, full, item_type, steps, templates),
        candidate=candidate,
        _stmt=_is_statement(text, item_type, story, tagged),
    )


def _synth_item(
    title: str, prose: str, section: int, position: int, templates: dict[str, str]
) -> dict:
    """A task for a buildable section that states no requirement: "Build <section>"."""
    sentences = [s for s in _sentences(prose) if len(s) >= 25]
    description = _truncate(" ".join(sentences[:2]) or prose, 300)
    candidate = _Candidate(prose, section, -1)
    candidate.order = position  # keeps the section's own order
    return _item_dict(
        title=_truncate(templates["task_build"].format(title=title), PLAN_TITLE_MAX),
        description=description,
        item_type="task",
        priority="medium",
        points=_points(description, "task"),
        labels=_labels(f"{title} {prose}"),
        criteria=[_truncate(s.rstrip(".") + ".", 300) for s in sentences[:3]] or [description],
        subtasks=_subtasks(title, prose, "task", [], templates),
        candidate=candidate,
        _kind="synth",
    )


def _merge_into(twin: dict, item: dict) -> None:
    """The same work named twice: keep one item with everything either of them knew."""
    if _PRIORITY_RANK[item["priority"]] < _PRIORITY_RANK[twin["priority"]]:
        twin["priority"] = item["priority"]
    twin["storyPoints"] = max(twin["storyPoints"] or 0, item["storyPoints"] or 0) or None
    for criterion in item["acceptanceCriteria"]:
        if criterion not in twin["acceptanceCriteria"] and len(twin["acceptanceCriteria"]) < 6:
            twin["acceptanceCriteria"].append(criterion)
    known = {s["title"] for s in twin["subtasks"]}
    for subtask in item["subtasks"]:
        if subtask["title"] not in known and len(twin["subtasks"]) < 5:
            twin["subtasks"].insert(max(len(twin["subtasks"]) - 1, 0), subtask)
            known.add(subtask["title"])
    for label in item["labels"]:
        if label not in twin["labels"] and len(twin["labels"]) < 3:
            twin["labels"].append(label)
    _with_points(twin)


def _dedupe(items: list[dict]) -> list[dict]:
    """Near-identical titles inside one epic are one item."""
    kept: list[dict] = []
    seen: dict[tuple[str | None, str], dict] = {}
    recent: dict[str | None, list[dict]] = {}
    for item in items:
        epic = item.get("_epic_key")
        key = (epic, _normalise(item["title"]))
        tokens = _tokens(item["title"])
        twin = seen.get(key)
        if twin is None and len(tokens) >= 2:
            for other in recent.get(epic, [])[-200:]:
                shared = len(tokens & other["_tokens"])
                if shared and shared / len(tokens | other["_tokens"]) >= 0.9:
                    twin = other
                    break
        if twin is not None:
            _merge_into(twin, item)
            continue
        item["_tokens"] = tokens
        seen[key] = item
        recent.setdefault(epic, []).append(item)
        kept.append(item)
    return kept


# --------------------------------------------------------------------------------------------------
# Epics, sprints, project
# --------------------------------------------------------------------------------------------------


def _own_text_length(section: _Section) -> int:
    return sum(len(b.text) for b, _m in section.blocks)


def _is_container(sections: list[_Section], index: int) -> bool:
    """A bare numbered container ("2 Requirements" holding only "2.1 ...", "2.2 ...")."""
    return _own_text_length(sections[index]) < 30 and any(
        s.parent == index and s.structured for s in sections[index + 1:]
    )


def _epic_sections(sections: list[_Section], holders: set[int]) -> tuple[dict[int, int | None], int | None]:
    """For every section that holds items, the top-level section that becomes its epic (or None).

    A section can be an epic unless it is a bare container ("2 Requirements" with only numbered
    sub-sections): then its sub-sections become the epics.
    """
    chains: dict[int, list[int]] = {}
    levels: list[int] = []
    for index in holders:
        chain: list[int] = []
        cursor = index
        while cursor > 0 and not sections[cursor].is_title and not sections[cursor].cover:
            chain.append(cursor)
            cursor = sections[cursor].parent
        chains[index] = [c for c in chain if c in holders or not _is_container(sections, c)]
        levels.extend(sections[c].level for c in chains[index])
    if not levels:
        return {i: None for i in holders}, None
    epic_level = min(levels)
    result: dict[int, int | None] = {}
    for index, chain in chains.items():
        eligible = [c for c in chain if sections[c].level >= epic_level]
        result[index] = eligible[-1] if eligible else None
    return result, epic_level


def _first_paragraph(section: _Section) -> str:
    return next((b.text for b, _m in section.blocks if b.kind == "para" and _letters(b.text) > 10), "")


def _epic_prose(section: _Section) -> str:
    """The first sentences of the section that read as sentences (subtitles and table headers do not)."""
    for block, _m in section.blocks:
        if block.kind != "para":
            continue
        sentences = [s for s in _sentences(block.text) if s.endswith((".", "!", "?")) and len(s) >= 20]
        if sentences:
            return " ".join(sentences[:2])
    return ""


def _doc_description(sections: list[_Section]) -> str:
    for section in sections[1:]:
        if section.kind == "boiler" and _INTRO.match(section.title) and not section.cover and _first_paragraph(section):
            return _summary_of(_first_paragraph(section), 300, sentences=3)
    cover = [s for s in sections if s.cover]
    if cover:
        parts = [s.title for s in cover[2:] if s.title]
        parts += [_first_paragraph(s) for s in cover if _first_paragraph(s)]
        if parts:
            return _summary_of(". ".join(p.rstrip(".") for p in parts) + ".", 300, sentences=2)
    for section in sections:
        if section.title_slide:
            return _summary_of(". ".join(b.text.rstrip(".") for b, _m in section.blocks) + ".", 300, sentences=3)
    return _summary_of(next((p for p in (_first_paragraph(s) for s in sections) if p), ""), 300, sentences=3)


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
        (i for i in items if i["priority"] != "low"),
        key=lambda i: (_PRIORITY_RANK[i["priority"]], i["_epic_rank"], i["_order"]),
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
    return begin.isoformat(), sprint_end(begin, weeks).isoformat()


_HEADER_WORDS = {"phase", "build", "done", "when", "milestone", "goal", "outcome", "deliverable", "name", "and"}


def _roadmap_text(sections: list[_Section], index: int) -> str:
    """The body of a roadmap section as one run of words, numbered phases keeping their numbers.

    PDF text splits the table into sub-sections wherever a short line looks like a heading ("Markdown"),
    so every descendant up to the closing notes ("Recommended first milestone", "Assumptions") is read.
    """

    def words_of(section: _Section) -> list[str]:
        parts = []
        for block, _m in section.blocks:
            number = block.marker if block.kind == "bullet" and re.fullmatch(r"\d{1,2}[a-z]?[.)]", block.marker) else ""
            parts.append(f"{number} {block.text}".strip())
        return parts

    parts = words_of(sections[index])
    for n in range(index + 1, len(sections)):
        child = sections[n]
        if child.level <= sections[index].level:
            break
        if re.match(r"^(?:recommended|assumptions?|notes?|risks?|summary|appendix)\b", child.title, _I):
            break
        if not {w.lower() for w in re.findall(r"[A-Za-z]+", child.title)} <= _HEADER_WORDS:
            parts.append(child.title)
        parts += words_of(child)
    return " ".join(parts)


def _epic_key(title: str) -> str:
    """Titles that differ by case, spacing, punctuation or a simple plural share one key."""
    words = re.findall(r"\w+", title.lower())
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words)


@dataclass
class _Doc:
    index: int
    name: str
    description: str
    epics: list[dict]
    items: list[dict]
    assumptions: list[str]
    risks: list[str]
    principles: list[str]
    phases: list[Phase]


def _analyze_doc(text: str, file_name: str, templates: dict[str, str], index: int) -> _Doc:
    """The structure pass for one document: sections, epics, items and notes."""
    lines = _prepare_lines(text)
    first_line = next((line.strip() for line in lines if line.strip()), "")
    blocks, numbered = _parse(lines)
    sections = _build_sections(blocks, numbered)
    candidates, assumption_bullets, risk_bullets, principles = _collect(sections)
    items = [built for c in candidates if (built := _build_item(c, sections, templates))]
    for item in items:
        item["_order"] = (item["_section"], item["_order"], 0)

    holders = {item["_section"] for item in items}
    mapping, epic_level = _epic_sections(sections, holders)
    items = _group_statements(items, sections, mapping)
    epic_sections = {s for s in mapping.values() if s is not None}

    # Buildable top-level sections that state no requirement still become an epic with tasks
    synthesized: set[int] = set()
    if items and epic_level is not None:
        for n, section in enumerate(sections):
            if (
                n == 0 or section.kind != "normal" or section.is_title or section.cover or section.title_slide
                or section.level != epic_level or n in epic_sections or _NO_SYNTH.match(section.title)
            ):
                continue
            subtree = [n] + [m for m in range(n + 1, len(sections)) if _under(sections, m, n)]
            prose = " ".join(b.text for m in subtree for b, _x in sections[m].blocks if b.kind == "para")
            if len(prose) < 60 or not (_REQ.search(prose) or _TECHNICAL.search(prose) or _BACKEND_WORDS.search(prose)):
                continue
            children = _prose_children(sections, n)
            made = []
            if children:
                for k, m in enumerate(children):
                    made.append(_synth_item(sections[m].title, _epic_prose(sections[m]), n, k, templates))
            else:
                own = _epic_prose(section) or " ".join(
                    s for m in subtree for b, _x in sections[m].blocks if b.kind == "para"
                    for s in _sentences(b.text) if s.endswith(".") and len(s) >= 25
                )
                if own:
                    made.append(_synth_item(section.title, own, n, 0, templates))
            for item in made:
                item["_order"] = (n, -1, item["_order"])
                mapping[n] = n
                items.append(item)
                holders.add(n)
            if made:
                epic_sections.add(n)
                synthesized.add(n)
        # An epic whose sub-sections each describe a piece of work ("7.1 Summary cards" ...) gets a task per piece
        for n in sorted(epic_sections - synthesized):
            bare = [m for m in _prose_children(sections, n) if m not in holders]
            if len(bare) >= 2:
                for k, m in enumerate(bare):
                    item = _synth_item(sections[m].title, _epic_prose(sections[m]), n, k, templates)
                    item["_order"] = (n, -1, k)
                    mapping.setdefault(n, n)
                    items.append(item)

    epics = []
    for n in sorted(epic_sections):
        epics.append(
            {"title": _truncate(sections[n].title, 140), "description": _summary_of(_epic_prose(sections[n]), 500)}
        )
    epic_title = {n: _truncate(sections[n].title, 140) for n in epic_sections}
    for item in items:
        epic = mapping.get(item["_section"])
        item["_epic"] = epic_title.get(epic) if epic is not None else None
    # Endpoints belong with the API / data-model epic
    api_epic = next(
        (e["title"] for e in epics if re.search(r"\b(?:api|data model|endpoints?)\b", e["title"], _I)), None
    )
    if api_epic:
        for item in items:
            if item.get("_kind") == "endpoint":
                item["_epic"] = api_epic

    prose = [s for sec in sections for b, _m in sec.blocks for s in _sentences(b.text)]
    context_risks = [
        s for sec in sections if sec.kind in ("boiler", "principle") and not sec.cover and not sec.title_slide
        for b, _m in sec.blocks for s in _sentences(b.text) if _LIMIT_RISK.search(s) and len(s) >= 25
    ]
    assumptions = list(dict.fromkeys(
        [*assumption_bullets, *(s for s in prose if _ASSUMPTION.search(s))]
    ))
    risks = list(dict.fromkeys([
        *risk_bullets,
        *(s for s in prose if _RISK.search(s) and (_EXPLICIT_RISK.search(s) or not _REQ_STRONG.search(s))),
        *context_risks,
    ]))
    phases: list[Phase] = []
    for n, section in enumerate(sections):
        if (
            section.kind == "roadmap"
            and ROADMAP_TITLE.search(section.title)
            and sections[section.parent].kind != "roadmap"
        ):
            phases = parse_phases(_roadmap_text(sections, n))
            if phases:
                break
    return _Doc(
        index=index,
        name=_project_name("", blocks, first_line, file_name),
        description=_doc_description(sections),
        epics=epics,
        items=items,
        assumptions=[_cap(_NOTE_LABEL.sub("", a).strip()) for a in assumptions],
        risks=[_cap(_NOTE_LABEL.sub("", r).strip()) for r in risks],
        principles=principles,
        phases=phases,
    )


def _prose_children(sections: list[_Section], index: int) -> list[int]:
    return [
        m for m in range(index + 1, len(sections))
        if sections[m].parent == index and sections[m].structured and sections[m].kind == "normal"
        and len(_epic_prose(sections[m])) >= 20
    ]


def _group_statements(items: list[dict], sections: list[_Section], mapping: dict[int, int | None]) -> list[dict]:
    """Runs of 3+ plain statements inside one sub-section of an epic become one task."""
    out: list[dict] = []
    run: list[dict] = []

    def flush() -> None:
        if len(run) >= 3:
            out.append(_grouped_item(run, sections))
        else:
            out.extend(run)
        run.clear()

    for item in items:
        section = item["_section"]
        epic = mapping.get(section)
        eligible = item.get("_stmt") and epic is not None and epic != section
        if eligible and run and run[-1]["_section"] != section:
            flush()
        if eligible:
            run.append(item)
        else:
            flush()
            out.append(item)
    flush()
    return out


def _under(sections: list[_Section], child: int, ancestor: int) -> bool:
    cursor = sections[child].parent
    while cursor > 0:
        if cursor == ancestor:
            return True
        cursor = sections[cursor].parent
    return False


# --------------------------------------------------------------------------------------------------
# Entry points
# --------------------------------------------------------------------------------------------------


def extract_documents(documents: list[tuple[str, str]], options: object) -> tuple[dict, list[str]]:
    """One plan from one or several documents of any format: a structure pass each, then one merged plan.

    ``documents`` are ``(text, file_name)`` pairs. Epics with the same title merge, near-identical items
    inside an epic merge, and the sprints are planned once over the merged backlog.
    """
    language = str(getattr(getattr(options, "language", "en"), "value", getattr(options, "language", "en")))
    templates = TEMPLATES.get(language, TEMPLATES["en"])
    # A document that already is a backlog (sprints, ID'd tasks, subtasks, criteria) is imported as written
    # A meeting record keeps its summary, action items and topics; the word-for-word transcript after them is
    # conversation, not requirements ("Uh, yes, for the-" is no epic)
    stripped = [strip_transcript(text) for text, _ in documents]
    if any(cut for _, cut in stripped):
        documents = [(text, name) for (text, _), (_, name) in zip(stripped, documents, strict=True)]
    transcript_note = ["transcript-skipped"] if any(cut for _, cut in stripped) else []
    backlogs = [parse_backlog(text) for text, _ in documents]
    if any(backlogs):
        return _import_backlogs(documents, backlogs, options, templates)
    # Meeting notes: their action items are the work (the topics are context)
    meetings = [parse_meeting(text) for text, _ in documents]
    if any(meetings):
        return _with_meetings(documents, meetings, options, templates, transcript_note)
    warnings = ["rules-engine", *transcript_note]
    docs = [_analyze_doc(text, name, templates, n) for n, (text, name) in enumerate(documents)]
    if not any(doc.items for doc in docs):
        raise AnalyzerError(422, RULES_NO_REQUIREMENTS, NO_REQUIREMENTS_MESSAGE)

    epic_meta: dict[str, dict] = {}
    items: list[dict] = []
    for doc in docs:
        for epic in doc.epics:
            meta = epic_meta.setdefault(
                _epic_key(epic["title"]), {"title": epic["title"], "description": "", "order": len(epic_meta)}
            )
            meta["description"] = meta["description"] or epic["description"]
        for item in doc.items:
            item["_order"] = (doc.index, *item["_order"])
            item["_epic_key"] = _epic_key(item["_epic"]) if item["_epic"] else None
            items.append(item)
    items = _dedupe(sorted(items, key=lambda i: i["_order"]))

    if len(items) > PLAN_LIMITS.items:
        ranked = sorted(items, key=lambda i: (_PRIORITY_RANK[i["priority"]], i["_order"]))
        keep = {id(i) for i in ranked[: PLAN_LIMITS.items]}
        items = [i for i in items if id(i) in keep]
        warnings.append("items-capped")

    # Epics: foundations (setup, accounts, data model, upload ...) before features, then reading order
    counts: dict[str, int] = {}
    for item in items:
        if item["_epic_key"]:
            counts[item["_epic_key"]] = counts.get(item["_epic_key"], 0) + 1
    epic_keys = sorted(
        counts, key=lambda k: (0 if FOUNDATION.search(epic_meta[k]["title"]) else 1, epic_meta[k]["order"])
    )
    if len(epic_keys) > PLAN_LIMITS.epics:
        best = sorted(
            epic_keys,
            key=lambda k: (0 if FOUNDATION.search(epic_meta[k]["title"]) else 1, -counts[k], epic_meta[k]["order"]),
        )[: PLAN_LIMITS.epics]
        epic_keys = [k for k in epic_keys if k in best]
        warnings.append("epics-capped")
    epic_ref = {key: f"E{n}" for n, key in enumerate(epic_keys, start=1)}
    epic_rank = {key: n for n, key in enumerate(epic_keys)}
    epics = [
        {
            "ref": epic_ref[key],
            "title": epic_meta[key]["title"],
            "description": epic_meta[key]["description"] or templates["epic_desc"].format(count=counts[key]),
        }
        for key in epic_keys
    ]
    for number, item in enumerate(items, start=1):
        item["ref"] = f"T{number}"
        item["epicRef"] = epic_ref.get(item["_epic_key"]) if item["_epic_key"] else None
        item["_epic_rank"] = epic_rank.get(item["_epic_key"], -1) if item["_epic_key"] else -1
        item["_epic"] = epic_meta[item["_epic_key"]]["title"] if item["_epic_key"] in epic_meta else None

    # The whole plan has a subtask budget: spread it evenly when the document is large
    total = sum(len(i["subtasks"]) for i in items)
    if total > PLAN_LIMITS.subtasks_total:
        per_item = max(2, PLAN_LIMITS.subtasks_total // len(items))
        for item in items:
            if len(item["subtasks"]) > per_item:
                item["subtasks"] = [*item["subtasks"][: per_item - 1], item["subtasks"][-1]]

    weeks = int(getattr(options, "sprintLengthWeeks", 2))
    start = getattr(options, "startDate", "") or ""
    sprints: list[dict] = []
    phases = next((doc.phases for doc in docs if doc.phases), [])
    if phases:
        if len(phases) > PLAN_LIMITS.sprints:
            warnings.append("sprints-merged")
        phases = assign_phases(items, merge_trailing(phases, PLAN_LIMITS.sprints))
        # What a phase lists in its "Build" column is work too, even when the document describes it nowhere
        # else (a roadmap's "Better Auth, Prisma schema, Next.js shell" is the whole of its first sprint)
        added = _roadmap_items(phases, items, templates)
        if added:
            room = max(0, PLAN_LIMITS.items - len(items))
            added = added[:room]
            for number, item in enumerate(added, start=len(items) + 1):
                item["ref"] = f"T{number}"
            # First in their sprint: they are what the phase was planned around
            items = added + items
            if added:
                warnings.extend(["roadmap-build-items", f"roadmap-build-items-{len(added)}"])
        for index, phase in enumerate(phases):
            begin, end = _sprint_dates(start, index, weeks)
            sprints.append(
                {
                    "name": _truncate(templates["sprint_named"].format(n=index + 1, name=phase.name), 60),
                    "goal": _truncate(phase.done or phase.build or phase.name, 300),
                    "startDate": begin,
                    "endDate": end,
                }
            )
    else:
        capacity = (getattr(options, "teamSize", None) or 4) * weeks * POINTS_PER_PERSON_WEEK
        sprint_count = _plan_sprints(items, capacity)
        if any(i["priority"] != "low" and i["sprintIndex"] is None for i in items):
            warnings.append("sprints-capped")
        epic_title = {e["ref"]: e["title"] for e in epics}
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
    configured = getattr(options, "projectName", "") or ""
    name = _truncate(configured or next((d.name for d in docs if d.name), "Project"), 60)
    key = getattr(options, "projectKey", "") or _project_key(name)
    description = next((d.description for d in docs if d.description), "")
    assumptions = list(dict.fromkeys(a for d in docs for a in d.assumptions))
    for principle in (p for d in docs for p in d.principles):
        if principle not in assumptions:
            assumptions.append(principle)
    risks = list(dict.fromkeys(r for d in docs for r in d.risks))
    assumptions = [_truncate(a, 300) for a in assumptions][:MAX_NOTES] or [templates["assumption"]]
    risks = [_truncate(r, 300) for r in risks][:MAX_NOTES]

    for item in items:
        for private in ("_section", "_order", "_tokens", "_epic", "_epic_key", "_epic_rank", "_kind", "_stmt"):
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


MEETING_NOTES = "meeting-notes"


def _with_meetings(
    documents: list[tuple[str, str]], meetings: list, options: object, templates: dict, notes: list[str]
) -> tuple[dict, list[str]]:
    """Meeting notes alone: one task per action item. With other documents: those are planned as usual and the
    action items join the product backlog, each labelled with its owner."""
    warnings = ["rules-engine", MEETING_NOTES, *notes]
    found = [m for m in meetings if m]
    merged = found[0]
    for other in found[1:]:
        merged.actions.extend(other.actions)
        merged.topics.extend(other.topics)
    meeting = meeting_plan(merged, options, templates["sprint_named"])
    others = [doc for doc, m in zip(documents, meetings, strict=True) if not m]
    if not others:
        meeting["project"]["key"] = meeting["project"]["key"] or _project_key(meeting["project"]["name"])
        meeting["project"]["color"] = _project_color(meeting["project"]["name"])
        return meeting, warnings
    try:
        plan, extra = extract_documents(others, options)
    except AnalyzerError:
        meeting["project"]["key"] = meeting["project"]["key"] or _project_key(meeting["project"]["name"])
        meeting["project"]["color"] = _project_color(meeting["project"]["name"])
        return meeting, warnings
    for item in meeting["items"]:
        item["sprintIndex"] = None
    plan["items"] = (plan["items"] + meeting["items"])[: PLAN_LIMITS.items]
    plan["assumptions"] = (plan["assumptions"] + meeting["assumptions"])[: PLAN_LIMITS.notes]
    warnings.extend(code for code in extra if code not in warnings)
    return plan, warnings


# "Ghayth Khezami  0:07", "Kenule Nwinee, Partage d’écran  2:49": a speaker and a time, alone on a line
_SPEAKER_TURN = re.compile(r"^\S[^\n]{0,60}?\s+\d{1,2}:\d{2}(?::\d{2})?\s*$")
_TRANSCRIPT_HEADER = re.compile(r"^(?:host|date|length|duration|participants?|attendees?)\s*:", re.IGNORECASE)
MIN_SPEAKER_TURNS = 12


def strip_transcript(text: str) -> tuple[str, bool]:
    """The text without a word-for-word meeting transcript (a run of "Speaker  0:05" turns), and whether one was cut.

    Meeting notes put their summary, action items and topics first; the transcript that follows is the
    conversation itself. Only a real transcript (many speaker turns) is cut, from the line where it starts,
    together with its title / host / date / length header.
    """
    lines = text.split("\n")
    turns = [n for n, line in enumerate(lines) if _SPEAKER_TURN.match(line.strip())]
    if len(turns) < MIN_SPEAKER_TURNS:
        return text, False
    start = turns[0]
    # Walk back over the transcript's own header ("Educator Helper MiniGames / Host: ... / Length: ...")
    while start > 0 and (not lines[start - 1].strip() or _TRANSCRIPT_HEADER.match(lines[start - 1].strip())):
        start -= 1
    if start > 0 and _TRANSCRIPT_HEADER.match(lines[start].strip()):
        start -= 1  # the transcript's own title, just above "Host:"
    kept = "\n".join(lines[:start]).rstrip()
    # A document that is only a transcript keeps it: there is nothing else to plan from
    return (kept, True) if len(kept) >= 200 else (text, False)


def _roadmap_items(phases: list[Phase], items: list[dict], templates: dict[str, str]) -> list[dict]:
    """Tasks for what each roadmap phase lists in its "Build" column and no task covers yet.

    "Better Auth, Prisma schema, lesson list, Next.js shell" names four pieces of work: each becomes a task
    in that phase's sprint, unless a task title already names it (most of its significant words appear in it).
    """
    # Judged on titles: a description that mentions "auth" in passing is not the task that builds it
    covered = [stems(item["title"]) for item in items]
    added: list[dict] = []
    for index, phase in enumerate(phases):
        for raw in re.split(r"(?<!\s)\s*[,;]\s*|(?<!\s)\s+\+\s+", phase.build or ""):
            part = raw.strip(" .:-–")
            words = stems(part)
            if len(part) < 3 or not words:
                continue
            if any(len(words & seen) / len(words) >= 0.6 for seen in covered):
                continue
            covered.append(words)
            title = _truncate(templates["task_build"].format(title=part[:1].upper() + part[1:]), PLAN_TITLE_MAX)
            criteria = [_truncate(phase.done, 300)] if phase.done else [_truncate(f"{phase.name}: {part}", 300)]
            added.append(
                {
                    "title": title,
                    "description": _truncate(f"{phase.name}: {phase.build}", 300),
                    "type": "task",
                    "priority": "high",
                    "storyPoints": 3,
                    "labels": [],
                    "acceptanceCriteria": criteria,
                    "subtasks": _subtasks(title, part, "task", [], templates, component=True),
                    "sprintIndex": index,
                    "epicRef": None,
                    "_order": (-1, index, len(added)),
                }
            )
    return added


def _import_backlogs(
    documents: list[tuple[str, str]], backlogs: list, options: object, templates: dict
) -> tuple[dict, list[str]]:
    """Backlog documents imported exactly, in order; the other documents planned into the product backlog."""
    warnings = ["rules-engine", STRUCTURED_BACKLOG]
    plan: dict | None = None
    for backlog in (b for b in backlogs if b):
        part = backlog_plan(backlog, options, templates["sprint_named"], warnings)
        if plan is None:
            plan = part
            continue
        offset = len(plan["sprints"])
        plan["sprints"].extend(part["sprints"])
        for item in part["items"]:
            item["sprintIndex"] = None if item["sprintIndex"] is None else item["sprintIndex"] + offset
        plan["items"].extend(part["items"])
        plan["assumptions"].extend(a for a in part["assumptions"] if a not in plan["assumptions"])
    if plan is None:  # explicit check: asserts are removed under python -O
        raise RuntimeError('backlog import produced no plan')
    others = [doc for doc, backlog in zip(documents, backlogs, strict=True) if not backlog]
    if others:
        try:
            extra, extra_warnings = extract_documents(others, options)
        except AnalyzerError:
            extra, extra_warnings = None, []
        if extra:
            # Their work is not scheduled: the backlog document owns the sprints
            known = {epic["ref"] for epic in extra["epics"]}
            plan["epics"].extend(extra["epics"])
            for item in extra["items"]:
                item["sprintIndex"] = None
                item["epicRef"] = item["epicRef"] if item["epicRef"] in known else None
                plan["items"].append(item)
            plan["risks"].extend(extra["risks"])
            warnings.append("other-documents-in-backlog")
            warnings.extend(w for w in extra_warnings if w not in warnings and w != "rules-engine")
    plan["items"] = plan["items"][: PLAN_LIMITS.items]
    plan["sprints"] = plan["sprints"][: PLAN_LIMITS.sprints]
    plan["assumptions"] = plan["assumptions"][: PLAN_LIMITS.notes]
    plan["risks"] = plan["risks"][:MAX_NOTES]
    if not plan["project"]["key"]:
        plan["project"]["key"] = _project_key(plan["project"]["name"])
    plan["project"]["color"] = _project_color(plan["project"]["name"])
    return plan, warnings


def extract_plan(text: str, file_name: str, options: object) -> tuple[dict, list[str]]:
    """The plan (a ``PlanContract`` shaped dict) and the warnings for one document.

    ``options`` is a ``PlanOptions``. Raises ``AnalyzerError(422, RULES_NO_REQUIREMENTS)`` when the
    document holds nothing that looks like a requirement.
    """
    return extract_documents([(text, file_name)], options)
