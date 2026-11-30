"""Stream 5 reporting logic, plain code over stored rows (no AI): diagram versions, coverage and the
combined report."""
import base64
import html
import re

from core import db
from core.use_cases import numbered


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-") or "diagram"


def diagram_versions(rows):
    """{diagram id: (group, version number)}. Rows with the same title (a type's first generation, every "Generate
    again" and every edit) are versions of one diagram, numbered by creation time. The project ZIP's v1, v2 folders,
    coverage and the report all use this one rule."""
    groups = {}
    for r in rows:
        groups.setdefault(slugify(r["title"]), []).append(r)
    return {r["id"]: (group, n) for group, versions in groups.items()
            for n, r in enumerate(sorted(versions, key=lambda r: r["created_at"]), start=1)}


def latest_versions(versions):
    """{group: (diagram id, version number)} of the newest version of each diagram."""
    newest = {}
    for diagram_id, (group, n) in versions.items():
        if group not in newest or n > newest[group][1]:
            newest[group] = (diagram_id, n)
    return newest


def coverage(project_id):
    """Requirements in the latest version of at least one diagram, with open flags, not represented, with tests;
    plus one row per requirement. An older diagram version alone does not represent a requirement."""
    statements = db.get_statements(project_id)
    rows = db.diagram_rows(project_id)
    versions = diagram_versions(rows)
    by_id = {r["id"]: r for r in rows}
    latest = [by_id[i] | {"version": n} for i, n in latest_versions(versions).values()]
    flags = {}
    for f in db.list_flags(project_id, "open"):
        flags.setdefault(f["statement_id"], []).append(f["type"])

    out = []
    for s in statements:
        drawn = [{"id": d["id"], "type": d["type"], "title": d["title"], "version": d["version"]}
                 for d in latest if s["id"] in d["statement_ids"]]
        out.append({"id": s["id"], "ref": s["ref"], "text": s["text"], "label": s["label"], "source": s["source"]["document"],
                    "diagrams": drawn, "open_flags": list(dict.fromkeys(flags.get(s["id"], []))),
                    "tests": None})
    missing = [r["ref"] for r in out if not r["diagrams"]]
    return {
        "total": len(out),
        "with_diagrams": len(out) - len(missing),
        "not_represented": len(missing),
        "not_represented_refs": missing,
        "with_open_flags": sum(bool(r["open_flags"]) for r in out),
        # shortcut: Stream 6 (tests) is not merged; with_tests and each row's tests stay None (the UI shows a dash).
        # When it lands, fill both from its coverage totals (requirements with at least one ready case).
        "with_tests": None,
        "rows": out,
    }


# ---------------------------------------------------------------------------------------------------------------
# The combined report: one self-contained, print-styled HTML page laid out as a Software Requirements Specification
# and design document (IEEE 830 order: introduction, overall description, specific requirements, then the analysis
# model, system design, object design, verification and traceability). The browser saves it as PDF.
# ---------------------------------------------------------------------------------------------------------------

# Stored SVG comes from the renderer; it is shown through <img src="data:...">, where scripts never run, and this
# policy (sent as a header and repeated in a <meta> for copies opened from disk) blocks everything else.
REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"

REPORT_CSS = """
@page { size: A4; margin: 18mm 16mm 20mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt system-ui, sans-serif; color: #6b7280; } }
@page :first { @bottom-right { content: none; } }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font: 10.5pt/1.5 "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif; color: #1f2430; margin: 0 auto; max-width: 182mm; padding: 10mm 0 20mm; counter-reset: fig; }
a { color: inherit; text-decoration: none; }
h1, h2, h3, h4 { color: #13223f; line-height: 1.25; break-after: avoid; }
h2 { font-size: 15pt; margin: 0 0 4mm; padding-bottom: 2mm; border-bottom: 2px solid #13223f; }
h3 { font-size: 12pt; margin: 7mm 0 2.5mm; }
h4 { font-size: 10.5pt; margin: 5mm 0 1.5mm; }
p { margin: 0 0 2.5mm; }
.num { color: #2f5aa8; margin-right: 2.5mm; font-variant-numeric: tabular-nums; }
.chapter { break-before: page; padding-top: 2mm; }
.muted { color: #6b7280; } .small { font-size: 9pt; }
.empty { color: #6b7280; font-style: italic; }
.ref { font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 8.8pt; white-space: nowrap; }
.flag { color: #a35a00; } .warn { color: #b42318; } .ok { color: #157347; }
.pill { display: inline-block; border: 1px solid #c7cfdd; border-radius: 3mm; padding: 0 2mm; font-size: 8.5pt; color: #13223f; background: #eef2f8; white-space: nowrap; }
table { width: 100%; border-collapse: collapse; font-size: 9.3pt; margin: 1.5mm 0 4mm; }
th, td { text-align: left; vertical-align: top; padding: 1.6mm 2.2mm; border: 1px solid #d5dae3; }
thead th { background: #13223f; color: #fff; font-weight: 600; }
tbody tr:nth-child(even) td { background: #f6f8fb; }
tr { break-inside: avoid; } thead { display: table-header-group; }
table.kv th { width: 42mm; background: #eef2f8; color: #13223f; }
table.uc th { width: 36mm; background: #eef2f8; color: #13223f; }
table.uc { margin-bottom: 6mm; } ol, ul { margin: 0 0 0 5mm; padding: 0; } li { margin: 0 0 .6mm; }
ul.steps { list-style: none; margin: 0; }
/* Cover */
.cover { min-height: 255mm; display: flex; flex-direction: column; break-after: page; }
.cover .band { background: #13223f; color: #fff; padding: 9mm 10mm; border-radius: 1.5mm; margin-top: 30mm; }
.cover .kind { text-transform: uppercase; letter-spacing: .18em; font-size: 9pt; opacity: .8; margin: 0 0 4mm; }
.cover h1 { color: #fff; font-size: 28pt; margin: 0 0 3mm; }
.cover .sub { font-size: 13pt; opacity: .9; margin: 0; }
.cover table.kv { margin-top: 14mm; font-size: 10pt; }
.cover .foot { margin-top: auto; font-size: 8.5pt; color: #6b7280; border-top: 1px solid #d5dae3; padding-top: 3mm; }
/* Contents */
.toc { break-after: page; } .toc ol { list-style: none; margin: 0; padding: 0; }
.toc li { display: flex; gap: 2mm; padding: .9mm 0; border-bottom: 1px dotted #c7cfdd; }
.toc li.l2 { padding-left: 8mm; font-size: 9.5pt; } .toc li.l1 { font-weight: 600; margin-top: 1.5mm; }
.toc .n { min-width: 11mm; color: #2f5aa8; }
/* Figures and tiles */
figure { margin: 4mm 0 6mm; break-inside: avoid; border: 1px solid #d5dae3; border-radius: 1.5mm; padding: 4mm; }
figure img { display: block; max-width: 100%; max-height: 200mm; margin: 0 auto; }
figcaption { margin-top: 3mm; font-size: 9pt; color: #374151; text-align: center; }
figcaption b { color: #13223f; }
.tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin: 2mm 0 5mm; }
.tile { border: 1px solid #d5dae3; border-radius: 1.5mm; padding: 3mm; background: #f6f8fb; font-size: 9pt; }
.tile b { display: block; font-size: 17pt; color: #13223f; }
.note { border-left: 3px solid #2f5aa8; background: #eef2f8; padding: 2.5mm 3.5mm; margin: 2mm 0 4mm; font-size: 9.5pt; }
.keep { break-inside: avoid; }
.matrix td, .matrix th { font-size: 8.5pt; padding: 1.2mm 1.6mm; }
@media screen { body { padding: 12mm 0 30mm; } .chapter, .toc, .cover { border-top: 1px dashed #c7cfdd; margin-top: 12mm; padding-top: 10mm; } .cover { border: 0; margin-top: 0; min-height: auto; } }
@media print { body { padding: 0; max-width: none; } }
"""


def _when(t):
    return t.strftime("%d %b %Y, %H:%M UTC") if t else ""


STYLE_LABELS = {"client_server": "Client/server", "three_tier": "Three-tier", "four_tier": "Four-tier",
                "peer_to_peer": "Peer-to-peer", "repository": "Repository", "mvc": "Model/View/Controller",
                "pipes_and_filters": "Pipes and filters"}
RESULTS = {"pass": "Passed", "fail": "Failed", "blocked": "Blocked", "skipped": "Skipped"}
RESULT_CLASS = {"pass": "ok", "fail": "warn", "blocked": "flag"}
LABELS = {"functional": "Functional", "non_functional": "Non-functional", "constraint": "Constraint",
          "user_story": "User story", "unknown": "Unclassified"}
# Where each diagram type belongs in the document: (chapter key, heading of its sub-section).
DIAGRAM_PLACES = {
    "use_case": ("analysis", "Functional model"), "sequence": ("analysis", "Dynamic model"),
    "activity": ("analysis", "Dynamic model"), "state": ("analysis", "Dynamic model"),
    "class": ("analysis", "Object model"), "dfd": ("analysis", "Additional diagrams"),
    "component": ("analysis", "Additional diagrams"), "package": ("system", None),
    "subsystem_component": ("object", None), "deployment": ("object", None),
}
ANALYSIS_ORDER = ("Functional model", "Dynamic model", "Object model", "Additional diagrams")
ANALYSIS_NOTES = {
    "Functional model": "What the system does from the actors' point of view (use case diagram).",
    "Dynamic model": "How the system behaves over time: interactions, workflows and object states.",
    "Object model": "The domain concepts, their attributes and the relations between them.",
    "Additional diagrams": "Diagrams drawn outside the main workflow (data flow, components from the requirements).",
}
TERMS = (
    ("SRS", "Software Requirements Specification: this document."),
    ("FR / NFR", "Functional requirement / non-functional (quality) requirement."),
    ("Use case", "A sequence of interactions between an actor and the system that yields a result of value."),
    ("Actor", "A person, role or external system that interacts with the system."),
    ("Basic / alternate / exception flow", "The main success path of a use case, a valid variation of it, and how "
                                           "an error or failure is handled."),
    ("Subsystem", "A replaceable part of the system with a well-defined interface, made of related classes."),
    ("Design goal", "A quality the design must optimise, derived from the non-functional requirements."),
    ("Node", "A device or execution environment on which subsystems are deployed."),
    ("Traceability", "The link from each requirement to the models, design elements and tests that realise it."),
    ("SDDG", "Software Design Diagram Generator: the tool that produced this document."),
)


def _label(r):
    return (r.get("label") or "unknown").replace("-", "_")


class Raw(str):
    """A table cell or fragment that is already HTML (built from escaped values)."""


class _Doc:
    """Collects the body while numbering chapters, sections and figures, so the contents and the list of figures can
    be written in front of it."""

    def __init__(self, e):
        self.e, self.out, self.toc, self.figures = e, [], [], []
        self.chapter = self.section = self.sub = 0

    def h2(self, title):
        self.chapter += 1
        self.section = 0
        anchor = f"s{self.chapter}"
        self.toc.append((1, str(self.chapter), title, anchor))
        if self.chapter > 1:
            self.out.append('</section>')
        self.out.append(f'<section class="chapter"><h2 id="{anchor}"><span class="num">{self.chapter}</span>'
                        f'{self.e(title)}</h2>')

    def h3(self, title):
        self.section += 1
        self.sub = 0
        number = f"{self.chapter}.{self.section}"
        anchor = f"s{self.chapter}-{self.section}"
        self.toc.append((2, number, title, anchor))
        self.out.append(f'<h3 id="{anchor}"><span class="num">{number}</span>{self.e(title)}</h3>')

    def h4(self, title):
        self.sub += 1
        self.out.append(f'<h4><span class="num">{self.chapter}.{self.section}.{self.sub}</span>{self.e(title)}</h4>')

    def p(self, text, cls=None):
        self.out.append(f'<p class="{cls}">{self.e(text)}</p>' if cls else f"<p>{self.e(text)}</p>")

    def raw(self, html_text):
        self.out.append(html_text)

    def table(self, head, rows, cls=None):
        cell = lambda c: c if isinstance(c, Raw) else self.e(c)  # noqa: E731
        self.out.append((f'<table class="{cls}">' if cls else "<table>")
                        + "<thead><tr>" + "".join(f"<th>{self.e(h)}</th>" for h in head) + "</tr></thead><tbody>"
                        + "".join("<tr>" + "".join(f"<td>{cell(c)}</td>" for c in r) + "</tr>" for r in rows)
                        + "</tbody></table>")

    def kv(self, rows, cls="kv"):
        cell = lambda c: c if isinstance(c, Raw) else self.e(c)  # noqa: E731
        self.out.append(f'<table class="{cls}"><tbody>' + "".join(
            f"<tr><th>{self.e(k)}</th><td>{cell(v)}</td></tr>" for k, v in rows) + "</tbody></table>")

    def figure(self, d, refs):
        n = len(self.figures) + 1
        self.figures.append((n, d["title"], d["version"], f"fig{n}"))
        linked = ", ".join(refs[i] for i in d["statement_ids"] if i in refs) or "none"
        img = base64.b64encode(d["svg"].encode()).decode()
        self.out.append(
            f'<figure class="diagram" id="fig{n}"><img alt="{self.e(d["title"])}" src="data:image/svg+xml;base64,{img}">'
            f'<figcaption><b>Figure {n}.</b> {self.e(d["title"])} · version {d["version"]}<br>'
            f'<span class="muted">Requirements: {self.e(linked)}</span></figcaption></figure>')

    def html(self):
        return "\n".join(self.out + (["</section>"] if self.chapter else []))


def _ul(e, items):
    return Raw("<ul>" + "".join(f"<li>{e(i)}</li>" for i in items) + "</ul>") if items else Raw('<span class="muted">None</span>')


def _ol(e, items):
    return Raw("<ol>" + "".join(f"<li>{e(i)}</li>" for i in items) + "</ol>") if items else Raw('<span class="muted">None</span>')


def _steps(e, items):
    """Numbered steps with their own labels (1, 4.a, 4.a.1), as in the lecture's linear sequences."""
    return Raw('<ul class="steps">' + "".join(f"<li><b>{e(str(k))}</b> {e(t)}</li>" for k, t in items) + "</ul>") \
        if items else Raw('<span class="muted">None</span>')


def _status(r):
    return "" if r["status"] == "confirmed" else " (draft)"


def _place(d):
    return DIAGRAM_PLACES.get(d["type"], ("analysis", "Additional diagrams"))  # a type added later lands at the end


def _figures_for(doc, diagrams, refs, chapter, heading=None, keep_open=False):
    """The figures of one place in the document. keep_open: the caller opened a <div class="keep"> with the heading,
    closed here after the first figure so a heading never ends a page without its figure."""
    for n, d in enumerate(d for d in diagrams if _place(d) == (chapter, heading)):
        doc.figure(d, refs)
        if keep_open and n == 0:
            doc.raw("</div>")


def design_html(e, refs, use_cases, sections, diagrams=(), doc=None):
    """Chapters 5 and 6: system design (goals, trade-offs, architecture, subsystems, review warnings, package diagram)
    and object design (interface specification, deployment, reuse, component and deployment diagrams).
    sections: design_db.sections(); use_cases is unused here (chapter 3 has them) and kept for callers.
    Returns the HTML fragments, or writes into doc."""
    own = doc is None
    doc = doc or _Doc(e)
    goals, decomposition, obj = (sections.get(k) for k in ("goals", "decomposition", "object_design"))
    names = {s["id"]: s["name"] for s in (decomposition or {}).get("content", {}).get("subsystems", [])}
    cite = lambda ids: ", ".join(refs[i] for i in ids if i in refs)  # noqa: E731

    doc.h2("System design")
    if not goals and not decomposition:
        doc.p("No system design yet. Complete the System design stage to fill this chapter.", "empty")
    if goals:
        doc.h3(f"Design goals{_status(goals)}")
        doc.p("The qualities the design optimises, most important first, each traced to the requirements that "
              "motivate it.", "muted")
        doc.table(("Rank", "Design goal", "Rationale", "Requirements"),
                  [(n, g["name"], g["reason"] or "–", Raw(f'<span class="ref">{e(cite(g["statement_ids"]))}</span>'))
                   for n, g in enumerate(goals["content"]["goals"], 1)])
        trade_offs = goals["content"].get("trade_offs", [])
        conflicts = (goals.get("derived") or {}).get("conflicts", [])
        if trade_offs or conflicts:
            doc.h3("Design trade-offs")
            if trade_offs:
                doc.table(("Trade-off", "Favoured", "Reason"), [(t["pair"], t["chosen"], t["reason"] or "–")
                                                                for t in trade_offs])
            decided = {t["pair"] for t in trade_offs}
            open_conflicts = [c for c in conflicts if c.get("pair") not in decided]
            if open_conflicts:
                doc.raw('<div class="note">Goals that pull against each other and have no decision yet: '
                        + e("; ".join(c.get("pair") or f'{c["a"]} vs. {c["b"]}' for c in open_conflicts)) + ".</div>")
    if decomposition:
        c = decomposition["content"]
        style = STYLE_LABELS.get(c.get("style"), "Three-tier")  # as the editor shows a save with none
        layers = sorted({s["layer"] for s in c["subsystems"]})
        doc.h3(f"Software architecture{_status(decomposition)}")
        doc.kv((("Architectural style", style),
                ("Layering", f'{c["architecture"].capitalize()} architecture: '
                             + ("a layer calls only the layer directly below it." if c["architecture"] == "closed"
                                else "a layer may call any lower layer.")),
                ("Layers", ", ".join(f"Layer {n}: " + ", ".join(s["name"] for s in c["subsystems"] if s["layer"] == n)
                                     for n in layers) or "–"),
                ("Subsystems", str(len(c["subsystems"])))))
        _figures_for(doc, diagrams, refs, "system")
        doc.h3("Subsystem decomposition")
        doc.table(("Layer", "Subsystem", "Responsibility", "Classes", "Depends on", "Requirements"), [
            (s["layer"], s["name"], s.get("description") or "–", ", ".join(s.get("classes", [])) or "–",
             ", ".join(names.get(d, d) for d in s["depends_on"]) or "–",
             Raw(f'<span class="ref">{e(cite(s["statement_ids"]))}</span>')) for s in c["subsystems"]])
        warnings = (decomposition.get("derived") or {}).get("warnings", [])
        doc.h3("Design review")
        if warnings:
            doc.p("Checks against the decomposition heuristics (layers, subsystem count, dependencies). They do not "
                  "block the design but should be reviewed.", "muted")
            doc.raw("<ul>" + "".join(f'<li class="warn">{e(w["message"])}</li>' for w in warnings) + "</ul>")
        else:
            doc.p("The decomposition passes every heuristic check (subsystem count, number of layers, dependency "
                  "direction, class assignment).", "ok")

    doc.h2("Object design")
    if not obj:
        doc.p("No object design yet. Complete the Object design stage to fill this chapter.", "empty")
    else:
        c = obj["content"]
        subsystems = (decomposition or {}).get("content", {}).get("subsystems", [])
        doc.h3(f"Interface specification{_status(obj)}")
        doc.p("Each subsystem provides its services to the rest of the system and requires the services of the "
              "subsystems it depends on.", "muted")
        by_id = {s["id"]: s for s in subsystems}
        doc.table(("Subsystem", "Provides (operations)", "Requires"), [
            (s["name"], _ul(e, [f'{v["name"]}: {", ".join(v["operations"]) or "no operations"}' for v in s["services"]]),
             _ul(e, [by_id[d]["name"] for d in s["depends_on"] if d in by_id]))
            for s in subsystems])
        doc.h3("Hardware/software mapping")
        nodes = {n["id"]: n["name"] for n in c["nodes"]}
        doc.table(("Node", "Kind", "Runs"), [
            (n["name"], n["kind"].replace("_", " ").capitalize(), ", ".join(names.get(i, i) for i in n["subsystem_ids"]) or "–")
            for n in c["nodes"]])
        if c["links"]:
            doc.h4("Communication links")
            doc.table(("From", "To", "Protocol / connection"), [
                (nodes.get(x["source"], x["source"]), nodes.get(x["target"], x["target"]), x["label"] or "–")
                for x in c["links"]])
        unplaced = [w["message"] for w in (obj.get("derived") or {}).get("warnings", [])]
        if unplaced:
            doc.raw("<ul>" + "".join(f'<li class="warn">{e(m)}</li>' for m in unplaced) + "</ul>")
        if c["reuse"]:
            doc.h3("Reuse")
            doc.table(("Subsystem", "Off-the-shelf component", "Design pattern", "Reuse by"), [
                (names.get(r["subsystem_id"], r["subsystem_id"]), r["component"] or "–", r["pattern"] or "–",
                 r["mechanism"].capitalize() or "–") for r in c["reuse"]])
        if any(_place(d)[0] == "object" for d in diagrams):
            doc.raw('<div class="keep">')
            doc.h3("Component and deployment diagrams")
            _figures_for(doc, diagrams, refs, "object", keep_open=True)
    return doc.out if own else None


def _requirement_rows(e, rows, flags_by_ref):
    return [(Raw(f'<span class="ref">{e(r["ref"])}</span>'), r["text"], r.get("source") or "–",
             Raw(f'<span class="flag">{e(", ".join(r["open_flags"]))}</span>') if r["open_flags"]
             else Raw('<span class="ok">Clear</span>')) for r in rows]


def report_html(project, cov, diagrams, open_flags, today, use_cases=(), sections=None, extra=None):
    """project: the project row; cov: coverage(); diagrams: latest version rows with svg, type and "version";
    open_flags: list_flags(open); use_cases: [{name, actors, statement_ids, flows}]; sections: design_db.sections();
    extra: {members, cases, stories, items} (any may be missing)."""
    e = lambda v: html.escape(str(v if v is not None else ""))  # noqa: E731 -- every stored value is user text
    sections, extra = sections or {}, extra or {}
    members, stories, items = extra.get("members", []), extra.get("stories", []), extra.get("items", [])
    cases = [c for c in extra.get("cases", []) if c.get("kept", True)]
    refs = {r["id"]: r["ref"] for r in cov["rows"]}
    cite = lambda ids: ", ".join(refs[i] for i in ids if i in refs)  # noqa: E731
    name = project["name"]
    doc = _Doc(e)

    tested = {c["statement_id"] for c in cases if c["status"] == "ready"}
    tests_tile = len(tested & set(refs)) if cases else ("–" if cov["with_tests"] is None else cov["with_tests"])
    by_label = {}
    for r in cov["rows"]:
        by_label.setdefault(_label(r), []).append(r)
    actors = {i["name"]: i.get("description") for i in items if i.get("category") == "actor"}
    for u in use_cases:
        for a in u["actors"]:
            actors.setdefault(a, None)
    sources = list(dict.fromkeys(r["source"] for r in cov["rows"] if r.get("source")))
    confirmed = [k for k in ("goals", "decomposition", "object_design")
                 if (sections.get(k) or {}).get("status") == "confirmed"]
    status = ("Baselined" if project.get("confirmed_at") and len(confirmed) == 3
              else "Requirements baselined, design in progress" if project.get("confirmed_at") else "Draft")
    authors = [m.get("email") or m["user_id"] for m in members if m.get("role") in ("owner", "editor")]

    # 1 Introduction ------------------------------------------------------------------------------------------------
    doc.h2("Introduction")
    doc.h3("Purpose")
    doc.p(f"This document specifies the software requirements of {name} and records its analysis model, system "
          "design and object design. It is written for the client, who checks that the requirements are complete and "
          "correct, and for the developers and testers, who build and verify the system from it.")
    doc.h3("Scope")
    functions = [u["name"] for u in use_cases]
    doc.p(f"{name} is specified by {cov['total']} requirement{'s' if cov['total'] != 1 else ''}"
          + (f" and {len(use_cases)} use case{'s' if len(use_cases) != 1 else ''}" if use_cases else "")
          + (f" for {project['client_name']}" if project.get("client_name") else "") + "."
          + (" The system lets its users: " + "; ".join(f[:1].lower() + f[1:] if f[1:2].islower() else f
                                                        for f in functions[:12])
             + ("; and more (see section 3)." if len(functions) > 12 else ".") if functions else ""))
    doc.h3("Definitions, acronyms and abbreviations")
    doc.table(("Term", "Meaning"), TERMS)
    if items:
        doc.p("Domain terms are defined in the glossary of section 4.1.", "muted")
    doc.h3("References")
    if sources:
        doc.table(("#", "Source document"), [(f"[{n}]", s) for n, s in enumerate(sources, 1)])
    else:
        doc.p("No source documents.", "empty")
    doc.raw('<p class="muted small">IEEE Std 830-1998, Recommended Practice for Software Requirements '
            "Specifications. B. Bruegge and A. H. Dutoit, Object-Oriented Software Engineering.</p>")
    doc.h3("Document overview")
    doc.p("Section 2 describes the product as a whole. Section 3 lists every requirement, the user stories and the "
          "use case descriptions. Section 4 holds the analysis model, sections 5 and 6 the system and object design, "
          "section 7 the verification plan and its results, section 8 the traceability matrix and section 9 the "
          "issues still open.")

    # 2 Overall description -----------------------------------------------------------------------------------------
    doc.h2("Overall description")
    doc.h3("Product perspective")
    decomposition = sections.get("decomposition")
    if decomposition:
        c = decomposition["content"]
        doc.p(f"{name} is organised as a {STYLE_LABELS.get(c.get('style'), 'layered').lower()} system of "
              f"{len(c['subsystems'])} subsystems in {len({s['layer'] for s in c['subsystems']})} layers "
              "(section 5).")
    else:
        doc.p("The architecture is not designed yet (section 5).", "empty")
    doc.raw('<div class="tiles">'
            f'<div class="tile"><b>{cov["total"]}</b>requirements</div>'
            f'<div class="tile"><b>{len(use_cases)}</b>use cases</div>'
            f'<div class="tile"><b>{len(actors)}</b>actors</div>'
            f'<div class="tile"><b>{len(diagrams)}</b>diagrams</div></div>')
    doc.h3("Product functions")
    if use_cases:
        doc.table(("ID", "Use case", "Actors", "Requirements"), [
            (Raw(f'<span class="ref">UC-{n:02d}</span>'), u["name"], ", ".join(u["actors"]) or "–",
             Raw(f'<span class="ref">{e(cite(u["statement_ids"]))}</span>')) for n, u in enumerate(use_cases, 1)])
    else:
        doc.p("No Use Case diagram yet: generate one in Analysis to list the product functions.", "empty")
    doc.h3("User classes and characteristics")
    if actors:
        doc.table(("Actor", "Description"), [(a, d or "–") for a, d in actors.items()])
    else:
        doc.p("No actors identified yet.", "empty")
    doc.h3("Design and implementation constraints")
    constraints = by_label.get("constraint", [])
    if constraints:
        doc.table(("ID", "Constraint"), [(Raw(f'<span class="ref">{e(r["ref"])}</span>'), r["text"]) for r in constraints])
    else:
        doc.p("No requirement is classified as a constraint.", "empty")
    doc.h3("Assumptions and dependencies")
    doc.p(f"{len(open_flags)} question{'s are' if len(open_flags) != 1 else ' is'} still open with the client "
          "(section 9). Requirements with an open flag may change.", "muted" if open_flags else None)

    # 3 Specific requirements ---------------------------------------------------------------------------------------
    doc.h2("Specific requirements")
    head = ("ID", "Requirement", "Source", "Status")
    groups = (("Functional requirements", ("functional",)), ("Non-functional requirements", ("non_functional",)),
              ("Other requirements", ("unknown", "user_story")))
    if not cov["rows"]:
        doc.p("No requirements yet.", "empty")
    for title, labels in groups:
        rows = [r for label in labels for r in by_label.get(label, [])]
        if rows or title != "Other requirements":
            doc.h3(title)
            if rows:
                doc.table(head, _requirement_rows(e, rows, {}))
            else:
                doc.p(f"No {title.lower()}.", "empty")
    if stories:
        doc.h3("User stories")
        doc.table(("ID", "Story", "Priority", "Estimate", "Status", "Requirements"), [
            (Raw(f'<span class="ref">{e(s["ref"])}</span>'),
             f'As {s["role"]}, I want {s["goal"]}' + (f', so that {s["reason"]}' if s.get("reason") else "") + ".",
             (s.get("priority") or "–").capitalize(), s.get("estimate") if s.get("estimate") is not None else "–",
             (s.get("status") or "–").replace("_", " ").capitalize(),
             Raw(f'<span class="ref">{e(cite(s.get("statement_ids", [])))}</span>')) for s in stories])
    doc.h3("Use case descriptions")
    if not use_cases:
        doc.p("No Use Case diagram yet.", "empty")
    for n, u in enumerate(use_cases, 1):
        d = numbered(u["flows"])
        branches = lambda kind: _steps(e, [x for b in d["branches"] if b["kind"] == kind  # noqa: E731
                                           for x in [(b["label"], b["condition"]), *b["steps"]]])
        doc.raw('<div class="keep">')
        doc.h4(f"UC-{n:02d} {u['name']}")
        doc.kv((("Use case", u["name"]), ("Actors", ", ".join(u["actors"]) or "–"),
                ("Requirements", Raw(f'<span class="ref">{e(cite(u["statement_ids"]) or "–")}</span>')),
                ("Preconditions", _ol(e, d["pre"])), ("Basic flow", _steps(e, d["steps"])),
                ("Alternate flows", branches("alternate")), ("Exception flows", branches("exception")),
                ("Postconditions", _ol(e, d["post"]))), cls="kv uc")
        doc.raw("</div>")

    # 4 Analysis model ----------------------------------------------------------------------------------------------
    doc.h2("Analysis model")
    doc.h3("Glossary")
    terms = [i for i in items if i.get("category") in ("entity", "actor")]
    if terms:
        doc.table(("Term", "Kind", "Definition"), [(i["name"], "Actor" if i["category"] == "actor" else "Domain class",
                                                    i.get("description") or "–") for i in terms])
    else:
        doc.p("No domain terms extracted yet.", "empty")
    for heading in ANALYSIS_ORDER:
        if any(_place(d) == ("analysis", heading) for d in diagrams):
            doc.raw('<div class="keep">')
            doc.h3(heading)
            doc.p(ANALYSIS_NOTES[heading], "muted")
            _figures_for(doc, diagrams, refs, "analysis", heading, keep_open=True)
    if not any(_place(d)[0] == "analysis" for d in diagrams):
        doc.p("No analysis diagrams yet.", "empty")

    # 5 and 6 Design ------------------------------------------------------------------------------------------------
    design_html(e, refs, use_cases, sections, diagrams, doc)

    # 7 Verification and validation ---------------------------------------------------------------------------------
    doc.h2("Verification and validation")
    doc.h3("Coverage")
    doc.raw('<div class="tiles">'
            f'<div class="tile"><b>{cov["with_diagrams"]} of {cov["total"]}</b>requirements in a diagram</div>'
            f'<div class="tile"><b>{tests_tile}</b>requirements with a ready test case</div>'
            f'<div class="tile"><b>{cov["with_open_flags"]}</b>with open flags</div>'
            f'<div class="tile"><b>{cov["not_represented"]}</b>not represented'
            + (f'<br><span class="muted">{e(", ".join(cov["not_represented_refs"]))}</span>' if cov["not_represented_refs"] else "")
            + "</div></div>")
    doc.h3("Test cases")
    if not cases:
        doc.p("No test cases yet. Generate them in the Test cases stage.", "empty")
    else:
        results = [c.get("last_result") for c in cases]
        tally = {RESULTS[k].lower(): results.count(k) for k in RESULTS}
        doc.p(f"{len(cases)} test case{'s' if len(cases) != 1 else ''}: "
              f"{sum(c['status'] == 'ready' for c in cases)} ready, {sum(c['status'] != 'ready' for c in cases)} draft. "
              "Latest results: " + ", ".join(f"{v} {k}" for k, v in tally.items() if v)
              + ("." if any(tally.values()) else "none recorded yet."))
        doc.table(("ID", "Requirement", "Title", "Type", "Technique", "Priority", "Status", "Last result"), [
            (Raw(f'<span class="ref">{e(c["number"])}</span>'), Raw(f'<span class="ref">{e(c.get("statement_ref", ""))}</span>'),
             c["title"], c["kind"].capitalize(), c.get("technique") or "–", c["priority"].capitalize(),
             c["status"].capitalize() + (" (out of date)" if c.get("freshness") == "out_of_date" else ""),
             Raw(f'<span class="{RESULT_CLASS.get(c.get("last_result"), "muted")}">'
                 f'{e(RESULTS.get(c.get("last_result"), "Not run"))}</span>')) for c in cases])
        ready = [c for c in cases if c["status"] == "ready" and c.get("steps")]
        if ready:
            doc.h3("Test case specifications")
            for c in ready:
                doc.raw('<div class="keep">')
                doc.h4(f'{c["number"]} {c["title"]}')
                doc.kv((("Requirement", Raw(f'<span class="ref">{e(c.get("statement_ref", ""))}</span>')),
                        ("Type / priority", f'{c["kind"].capitalize()} · {c["priority"].capitalize()}'),
                        ("Preconditions", _ul(e, c.get("preconditions") or [])), ("Steps", _ol(e, c["steps"])),
                        ("Expected result", c.get("expected") or "–")), cls="kv uc")
                doc.raw("</div>")

    # 8 Traceability ------------------------------------------------------------------------------------------------
    doc.h2("Traceability matrix")
    doc.p("Each requirement traced forward to the use cases, subsystems, diagrams and test cases that realise or "
          "verify it.", "muted")
    if cov["rows"]:
        uc_of, sub_of, tc_of = {}, {}, {}
        for n, u in enumerate(use_cases, 1):
            for i in u["statement_ids"]:
                uc_of.setdefault(i, []).append(f"UC-{n:02d}")
        for s in (decomposition or {}).get("content", {}).get("subsystems", []):
            for i in s["statement_ids"]:
                sub_of.setdefault(i, []).append(s["name"])
        for c in cases:
            tc_of.setdefault(c["statement_id"], []).append(c["number"])
        short = lambda t: t.replace("_", " ").title()  # noqa: E731
        doc.table(("Req.", "Type", "Use cases", "Subsystems", "Diagrams", "Test cases"), [
            (Raw(f'<span class="ref">{e(r["ref"])}</span>'), LABELS.get(_label(r), "–"),
             ", ".join(uc_of.get(r["id"], [])) or "–", ", ".join(sub_of.get(r["id"], [])) or "–",
             ", ".join(dict.fromkeys(short(d["type"]) for d in r["diagrams"])) or Raw('<span class="warn">None</span>'),
             ", ".join(tc_of.get(r["id"], [])) or "–") for r in cov["rows"]], cls="matrix")
    else:
        doc.p("No requirements yet.", "empty")

    # 9 Open issues -------------------------------------------------------------------------------------------------
    doc.h2("Open issues")
    if open_flags:
        question = lambda f: Raw(e(f["reason"]) + (f'<br><span class="muted">Question: {e(f["question"])}</span>'  # noqa: E731
                                                     if f["question"] else ""))
        doc.table(("Requirement", "Issue", "Detail"), [
            (Raw(f'<span class="ref">{e(f["statement_ref"])}</span>'), Raw(f'<span class="flag">{e(f["type"].capitalize())} flag</span>'),
             question(f)) for f in open_flags])
    else:
        doc.p("No open flags.", "empty")

    # Front matter: cover, document information, contents, list of figures ------------------------------------------
    client = e(project.get("client_name") or "No client set") + (
        f' · {e(project["contact_email"])}' if project.get("contact_email") else "")
    info = [("Project", e(name)), ("Client", client), ("Document status", e(status)),
            ("Date", e(today.strftime("%d %B %Y")))]
    if project.get("confirmed_at"):
        info.append(("Requirements confirmed", e(_when(project["confirmed_at"]))))
    if authors:
        info.append(("Prepared by", e(", ".join(authors))))
    if project.get("archived_at"):
        info.append(("Archived", f'{e(_when(project["archived_at"]))} by {e(project["archived_by"])}'))
    cover = ('<section class="cover"><div class="band"><p class="kind">Software Requirements Specification'
             f'</p><h1>{e(name)}</h1><p class="sub">Requirements, analysis and design document</p></div>'
             '<table class="kv"><tbody>' + "".join(f"<tr><th>{k}</th><td>{v}</td></tr>" for k, v in info)
             + '</tbody></table><p class="foot">Generated by SDDG (Software Design Diagram Generator) from the '
             "project's confirmed requirements, models and design. Print or save as PDF from the browser.</p></section>")
    roles = [(m.get("email") or m["user_id"], (m.get("role") or "").capitalize()) for m in members]
    toc = ['<section class="toc"><h2>Contents</h2><ol>']
    toc += [f'<li class="l{level}"><span class="n">{n}</span><a href="#{a}">{e(t)}</a></li>' for level, n, t, a in doc.toc]
    toc.append("</ol>")
    if doc.figures:
        toc.append('<h3>List of figures</h3><ol>' + "".join(
            f'<li class="l2"><span class="n">{n}</span><a href="#{a}">{e(t)} · version {v}</a></li>'
            for n, t, v, a in doc.figures) + "</ol>")
    if roles:
        toc.append("<h3>Project team</h3>" + "<table><thead><tr><th>Member</th><th>Role</th></tr></thead><tbody>"
                   + "".join(f"<tr><td>{e(m)}</td><td>{e(r)}</td></tr>" for m, r in roles) + "</tbody></table>")
    toc.append("</section>")

    return "\n".join([f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{REPORT_CSP}">
<title>{e(name)} – Software Requirements Specification</title><style>{REPORT_CSS}</style></head><body>""",
                      cover, *toc, doc.html(), "</body></html>"])
