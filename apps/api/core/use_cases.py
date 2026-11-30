"""Use cases of a project (Analysis stage): read from its latest Use Case diagram, with the flows written for them.

A use case is known by its name, so its flows stay when the diagram is drawn again or edited and the use case keeps
its name. Flows of a use case the latest diagram no longer has are kept but not shown; they come back with the name.

A description follows the lecture template: preconditions, a basic flow of numbered steps (one per line), alternate
and exception flows that branch from one of those steps (at_step; their first line is the condition, the rest its
steps) and postconditions. Each precondition and postcondition is a row of its own kind.
"""
from core import db
from core.crypto import encrypt

FLOW_KINDS = ("basic", "alternate", "exception")  # the flows; each becomes a draft test case
KINDS = (*FLOW_KINDS, "precondition", "postcondition")


def use_cases(pid):
    """[{name, actors, statement_ids}] in diagram order; statement_ids in requirement order (the first one is where
    the use case's draft test cases go)."""
    row = db.one("SELECT spec, elements FROM diagrams WHERE project_id=%s AND type='use_case' "
                 "ORDER BY created_at DESC LIMIT 1", pid)
    if not row or not row["spec"]:
        return []
    order = {s["id"]: n for n, s in enumerate(db.get_statements(pid))}
    labels = {e["element_id"]: e["label"] for e in row["elements"] if e["kind"] == "actor"}
    cited = {}
    for e in row["elements"]:
        if e["kind"] == "use_case":
            cited.setdefault(e["element_id"], set()).update(i for i in e["statement_ids"] if i in order)
    out = {}
    for u in row["spec"].get("usecases", []):
        actors = [labels[a["actor_id"]] for a in row["spec"].get("associations", [])
                  if a.get("usecase_id") == u["id"] and a.get("actor_id") in labels]
        out.setdefault(u["name"], {"name": u["name"], "actors": list(dict.fromkeys(actors)),
                                   "statement_ids": sorted(cited.get(u["id"], ()), key=order.get)})
    return list(out.values())


def list_use_case_flows(pid):
    return [{"id": r["id"], "use_case": r["use_case"], "kind": r["kind"], "text": r["flow_text"], "at_step": r["at_step"]}
            for r in db.many("SELECT * FROM use_case_flows WHERE project_id=%s ORDER BY seq", pid)]


def get_use_case_flow(pid, fid):
    return next((f for f in list_use_case_flows(pid) if f["id"] == fid), None)


INSERT = "INSERT INTO use_case_flows(id, project_id, use_case, kind, flow_text, at_step) VALUES (%s,%s,%s,%s,%s,%s)"


def add_use_case_flow(pid, use_case, kind, text, at_step=None):
    fid = db.uid("ucf")
    db.run(INSERT, fid, pid, encrypt(use_case), kind, encrypt(text), at_step)
    return get_use_case_flow(pid, fid)


def update_use_case_flow(pid, fid, kind, text, at_step=None):
    db.run("UPDATE use_case_flows SET kind=%s, flow_text=%s, at_step=%s WHERE project_id=%s AND id=%s",
           kind, encrypt(text), at_step, pid, fid)
    return get_use_case_flow(pid, fid)


def delete_use_case_flow(pid, fid):
    db.run("DELETE FROM use_case_flows WHERE project_id=%s AND id=%s", pid, fid)


def replace_use_case_flows(pid, use_case, flows):
    """The AI's flows for one use case replace the ones it had (hand-written ones included: the user asked again)."""
    old = [f["id"] for f in list_use_case_flows(pid) if f["use_case"] == use_case]
    with db.pool.connection() as c:
        c.execute("DELETE FROM use_case_flows WHERE project_id=%s AND id = ANY(%s)", (pid, old))
        for f in flows:
            c.execute(INSERT, (db.uid("ucf"), pid, encrypt(use_case), f["kind"], encrypt(f["text"]), f.get("at_step")))


def lines(text):
    """A flow's non-blank lines; a flow whose text is only blanks is one empty line, so its condition is ""."""
    return [x.strip() for x in text.split("\n") if x.strip()] or [""]


def numbered(flows):
    """A use case's flows in the lecture form: {"pre", "post": [text], "steps": [(n, text)], "branches": [{label,
    kind, condition, steps: [(label, text)]}]}. Branches are lettered per step in order, alternate before exception
    ("4.a", "4.b", "4.a.1"); one with no step branches anywhere ("*.a")."""
    of = lambda k: [f for f in flows if f["kind"] == k]  # noqa: E731
    letters = {}
    branches = []
    for f in of("alternate") + of("exception"):
        at = f.get("at_step")
        at = str(at) if at else "*"
        letters[at] = letters.get(at, 0) + 1
        label = f"{at}.{chr(96 + letters[at])}"
        first, *rest = lines(f["text"])
        branches.append({"label": label, "kind": f["kind"], "condition": first,
                         "steps": [(f"{label}.{n}", t) for n, t in enumerate(rest, 1)]})
    return {"pre": [f["text"] for f in of("precondition")], "post": [f["text"] for f in of("postcondition")],
            "steps": [(n, t) for n, t in enumerate(lines("\n".join(f["text"] for f in of("basic"))), 1) if t],
            "branches": branches}
