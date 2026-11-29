"""Use cases of a project (Analysis stage): read from its latest Use Case diagram, with the flows written for them.

A use case is known by its name, so its flows stay when the diagram is drawn again or edited and the use case keeps
its name. Flows of a use case the latest diagram no longer has are kept but not shown; they come back with the name.
"""
from core import db
from core.crypto import encrypt

FLOW_KINDS = ("basic", "alternate", "exception")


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
    return [{"id": r["id"], "use_case": r["use_case"], "kind": r["kind"], "text": r["flow_text"]}
            for r in db.many("SELECT * FROM use_case_flows WHERE project_id=%s ORDER BY seq", pid)]


def get_use_case_flow(pid, fid):
    return next((f for f in list_use_case_flows(pid) if f["id"] == fid), None)


def add_use_case_flow(pid, use_case, kind, text):
    fid = db.uid("ucf")
    db.run("INSERT INTO use_case_flows(id, project_id, use_case, kind, flow_text) VALUES (%s,%s,%s,%s,%s)",
           fid, pid, encrypt(use_case), kind, encrypt(text))
    return get_use_case_flow(pid, fid)


def update_use_case_flow(pid, fid, kind, text):
    db.run("UPDATE use_case_flows SET kind=%s, flow_text=%s WHERE project_id=%s AND id=%s", kind, encrypt(text), pid, fid)
    return get_use_case_flow(pid, fid)


def delete_use_case_flow(pid, fid):
    db.run("DELETE FROM use_case_flows WHERE project_id=%s AND id=%s", pid, fid)


def replace_use_case_flows(pid, use_case, flows):
    """The AI's flows for one use case replace the ones it had (hand-written ones included: the user asked again)."""
    old = [f["id"] for f in list_use_case_flows(pid) if f["use_case"] == use_case]
    with db.pool.connection() as c:
        c.execute("DELETE FROM use_case_flows WHERE project_id=%s AND id = ANY(%s)", (pid, old))
        for f in flows:
            c.execute("INSERT INTO use_case_flows(id, project_id, use_case, kind, flow_text) VALUES (%s,%s,%s,%s,%s)",
                      (db.uid("ucf"), pid, encrypt(use_case), f["kind"], encrypt(f["text"])))
