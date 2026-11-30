"""The plain-code black-box engine (app/testgen/blackbox.py) against the walkthrough's examples, and POST /tests/derive."""
from fastapi.testclient import TestClient

from app.main import app
from app.testgen.blackbox import boundaries, boundary_count, build_drafts, classes, derive, fmt, nominal, step_of, with_classes

DAYS = {"name": "days_ahead", "kind": "range", "min": 1, "max": 30}
HELD = {"name": "held", "kind": "count", "min": 0, "max": 2}
TYPE = {"name": "type", "kind": "set", "values": ["Consultation", "Follow-up", "Test"], "invalid_values": ["Surgery"]}
FLOWS = [{"kind": "basic", "text": "Patient books a free slot."}, {"kind": "alternate", "text": "The slot is taken."}]


def test_classes():
    assert [(c["label"], c["valid"]) for c in classes(DAYS)] == [("1–30", True), ("< 1", False), ("> 30", False)]
    assert [(c["label"], c["valid"]) for c in classes(HELD)] == [("0–2", True), ("> 2", False)]
    assert [c["label"] for c in classes(TYPE) if not c["valid"]] == ["Surgery"]
    assert [c["label"] for c in classes({**HELD, "min": 1})] == ["1–2", "< 1", "> 2"]


def test_boundaries():
    assert [b["value"] for b in boundaries(DAYS)] == [0, 1, 2, 29, 30, 31]
    assert [b["value"] for b in boundaries(DAYS) if not b["valid"]] == [0, 31]
    assert [b["value"] for b in boundaries(HELD)] == [0, 2, 3]
    assert [b["value"] for b in boundaries({**DAYS, "max": 60})][-3:] == [59, 60, 61]  # edit 30 -> 60
    assert [b["value"] for b in boundaries({"name": "price", "kind": "range", "min": 2.5, "max": 9.75})] == \
        [2.49, 2.5, 2.51, 9.74, 9.75, 9.76]
    assert boundaries(TYPE) == []


def test_nominal():
    assert (nominal(DAYS), nominal(HELD), nominal(TYPE)) == (15, 1, "Consultation")


def test_booking_drafts():
    drafts = build_drafts([DAYS, HELD, TYPE])
    assert len(drafts) == 13  # 3 positive + 6 days boundaries + 3 held boundaries + 1 invalid type
    assert [d["kind"] for d in drafts].count("positive") == 3
    assert drafts[0]["test_data"] == {"days_ahead": 15, "held": 1, "type": "Consultation"}
    by_title = {d["title"]: d for d in drafts}
    over = by_title["days_ahead = 31 (above 30) → rejected"]
    assert over["technique"] == "BVA+EC" and over["kind"] == "negative" and over["outcome"] == "rejected"
    assert over["test_data"] == {"days_ahead": 31, "held": 1, "type": "Consultation"}  # single fault
    assert by_title["held = 3 (above 2) → rejected"]["covers"] == ["EC:held:high", "BVA:held:3"]
    assert by_title["type = Surgery (not in the set) → rejected"]["technique"] == "EC"
    assert len(build_drafts([DAYS, HELD, TYPE], FLOWS)) == 15  # + basic and alternate flow


def test_targets_and_criteria():
    perf = build_drafts([], targets=[{"measure": "list load time", "limit": 2, "unit": "s", "load": "50 receptionists"}])
    assert perf[0]["title"] == "Performance: list load time < 2 s with 50 receptionists" and perf[0]["technique"] == "NFR"
    crit = build_drafts([], criteria=[{"given": "g", "when": "they register", "then": "an account exists"}])
    assert crit[0]["title"] == "they register → an account exists" and crit[0]["technique"] == "AC"
    assert build_drafts([]) == []


def test_boundary_count():
    assert boundary_count([DAYS, HELD, TYPE]) == 9


def test_derive_endpoint():
    client = TestClient(app)
    ok = client.post("/api/v1/tests/derive", json={"conditions": [DAYS, HELD, TYPE], "flows": FLOWS})
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert [b["value"] for b in body["conditions"][0]["boundaries"]] == [0, 1, 2, 29, 30, 31]
    assert isinstance(body["conditions"][0]["boundaries"][0]["value"], int)  # whole numbers stay whole in JSON
    assert len(body["drafts"]) == 15 and body["boundary_count"] == 9
    assert body["drafts"][0]["test_data"] == {"days_ahead": 15, "held": 1, "type": "Consultation"}
    assert client.post("/api/v1/tests/derive", json={"conditions": [{**DAYS, "kind": "date"}]}).status_code == 422
    assert client.post("/api/v1/tests/derive", json={}).json() == {"conditions": [], "drafts": [], "boundary_count": 0}


# ---- exact output: every field of every draft, so a changed word, flag or priority is noticed ----

def row(d):
    return (d["title"], d["technique"], d["kind"], d["priority"], d["outcome"], d["covers"])


def test_booking_drafts_in_full():
    drafts = build_drafts([DAYS, HELD, TYPE], FLOWS, [{"measure": "page load", "limit": 2.5, "unit": "s"}])
    assert [row(d) for d in drafts] == [
        ("Valid values, Consultation → accepted", "EC", "positive", "high", "accepted",
         ["EC:days_ahead:valid", "EC:held:valid", "EC:type:Consultation"]),
        ("Valid values, Follow-up → accepted", "EC", "positive", "high", "accepted",
         ["EC:days_ahead:valid", "EC:held:valid", "EC:type:Follow-up"]),
        ("Valid values, Test → accepted", "EC", "positive", "high", "accepted",
         ["EC:days_ahead:valid", "EC:held:valid", "EC:type:Test"]),
        ("days_ahead = 0 (below 1) → rejected", "BVA+EC", "negative", "medium", "rejected",
         ["EC:days_ahead:low", "BVA:days_ahead:0"]),
        ("days_ahead = 1 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:days_ahead:1"]),
        ("days_ahead = 2 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:days_ahead:2"]),
        ("days_ahead = 29 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:days_ahead:29"]),
        ("days_ahead = 30 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:days_ahead:30"]),
        ("days_ahead = 31 (above 30) → rejected", "BVA+EC", "negative", "medium", "rejected",
         ["EC:days_ahead:high", "BVA:days_ahead:31"]),
        ("held = 0 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:held:0"]),
        ("held = 2 → accepted", "BVA", "edge", "medium", "accepted", ["BVA:held:2"]),
        ("held = 3 (above 2) → rejected", "BVA+EC", "negative", "medium", "rejected", ["EC:held:high", "BVA:held:3"]),
        ("type = Surgery (not in the set) → rejected", "EC", "negative", "medium", "rejected", ["EC:type:invalid"]),
        ("Basic flow: Patient books a free slot.", "Flow", "positive", "high", None, ["Flow:basic"]),
        ("Alternate: The slot is taken.", "Flow", "negative", "medium", None, ["Flow:alternate"]),
        ("Performance: page load < 2.5 s", "NFR", "positive", "medium", None, ["NFR:page load"]),
    ]
    assert [d["test_data"] for d in drafts[13:]] == [{}, {}, {"limit": "2.5 s"}]  # no load stated, no load key
    assert drafts[12]["test_data"] == {"days_ahead": 15, "held": 1, "type": "Surgery"}


def test_drafts_without_sets_have_one_positive_case():
    drafts = build_drafts([DAYS])
    assert row(drafts[0]) == ("Valid values → accepted", "EC", "positive", "high", "accepted", ["EC:days_ahead:valid"])
    assert [d["title"] for d in drafts].count("Valid values → accepted") == 1
    # a set with no listed values adds no per-value positive case, but each invalid value still gets its negative case
    only_bad = {"name": "role", "kind": "set", "invalid_values": ["guest"]}
    assert [d["title"] for d in build_drafts([only_bad])] == ["Valid values → accepted", "role = guest (not in the set) → rejected"]


def test_lower_side_is_named_for_a_value_below_the_minimum():
    titles = [d["title"] for d in build_drafts([{**HELD, "min": 1}])]
    assert titles[:3] == ["Valid values → accepted", "held = 0 (below 1) → rejected", "held = 1 → accepted"]
    covers = [d["covers"] for d in build_drafts([{**HELD, "min": 1}])]
    assert covers[1] == ["EC:held:low", "BVA:held:0"]


def test_criteria_cases_in_full():
    crit = build_drafts([], criteria=[{"when": "a", "then": "b"}, {"when": "c", "then": "d"}])
    assert [row(d) for d in crit] == [("a → b", "AC", "positive", "high", None, ["AC:1"]),
                                      ("c → d", "AC", "positive", "high", None, ["AC:2"])]
    assert [d["test_data"] for d in crit] == [{}, {}]
    perf = build_drafts([], targets=[{"measure": "m", "limit": 2, "unit": "s", "load": "50 users"}])
    assert perf[0]["test_data"] == {"limit": "2 s", "load": "50 users"}
    assert (perf[0]["kind"], perf[0]["priority"], perf[0]["outcome"], perf[0]["covers"]) == ("positive", "medium", None, ["NFR:m"])
    # criteria are only a fallback: any other case hides them
    assert [d["technique"] for d in build_drafts([], targets=[{"measure": "m", "limit": 1, "unit": "s"}],
                                                 criteria=[{"when": "a", "then": "b"}])] == ["NFR"]


def test_decimal_limits():
    price = {"name": "price", "kind": "range", "min": 2.5, "max": 9.75}
    assert fmt(2.5) == "2.5" and fmt(30.0) == "30" and fmt(0.01) == "0.01" and fmt(1e-05) == "0.00001"
    assert step_of(price) == 0.01 and step_of({"min": 2.5}) == 0.1 and step_of({"max": 1.25}) == 0.01
    assert step_of({"min": 1, "max": 30}) == 1 and step_of({"min": 0.5, "max": 1}) == 0.1
    assert [c["label"] for c in classes(price)] == ["2.5–9.75", "< 2.5", "> 9.75"]
    assert nominal(price) == 6.12  # middle rounded down to the 0.01 step
    assert nominal({"name": "w", "kind": "range", "min": 0.1, "max": 0.4}) == 0.2
    assert [d["title"] for d in build_drafts([price])][1:3] == ["price = 2.49 (below 2.5) → rejected", "price = 2.5 → accepted"]


def test_one_sided_limits():
    assert classes({"name": "a", "kind": "range", "min": 18}) == [{"label": "≥ 18", "valid": True},
                                                                    {"label": "< 18", "valid": False}]
    assert classes({"name": "a", "kind": "range", "max": 5}) == [{"label": "≤ 5", "valid": True},
                                                                  {"label": "> 5", "valid": False}]
    assert classes({"name": "n", "kind": "count"}) == [{"label": "≥ 0", "valid": True}]
    assert classes({"name": "n", "kind": "count", "min": 2}) == [{"label": "≥ 2", "valid": True},
                                                                   {"label": "< 2", "valid": False}]
    assert boundaries({"name": "a", "kind": "range", "max": 5}) == [
        {"value": 4, "valid": True}, {"value": 5, "valid": True}, {"value": 6, "valid": False}]
    assert boundaries({"name": "a", "kind": "range", "min": 18}) == [
        {"value": 17, "valid": False}, {"value": 18, "valid": True}, {"value": 19, "valid": True}]
    assert boundaries({"name": "n", "kind": "count", "min": 2, "max": 4}) == [
        {"value": 1, "valid": False}, {"value": 2, "valid": True}, {"value": 4, "valid": True}, {"value": 5, "valid": False}]
    assert nominal({"name": "a", "kind": "range", "max": 5}) == 5 and nominal({"name": "a", "kind": "range"}) == 0


def test_sets_without_values():
    assert classes({"name": "s", "kind": "set"}) == [{"label": "any other value", "valid": False}]
    assert classes({"name": "s", "kind": "set", "values": ["a"]}) == [{"label": "a", "valid": True},
                                                                       {"label": "any other value", "valid": False}]
    assert nominal({"name": "s", "kind": "set"}) == ""


def test_derive_passes_every_input_on():
    out = derive([HELD], FLOWS, [{"measure": "m", "limit": 1, "unit": "s"}], [{"when": "a", "then": "b"}])
    assert [d["technique"] for d in out["drafts"]][-3:] == ["Flow", "Flow", "NFR"]
    assert out["conditions"] == [{"name": "held", "classes": classes(HELD), "boundaries": boundaries(HELD)}]
    assert derive([], criteria=[{"when": "a", "then": "b"}])["drafts"][0]["covers"] == ["AC:1"]
    assert with_classes(HELD) == {**HELD, "classes": classes(HELD), "boundaries": boundaries(HELD)}


def test_more_value_shapes():
    assert fmt(1e-07) == "0.0000001"  # never in exponent notation
    assert [c["label"] for c in classes({"name": "t", "kind": "range", "min": 0, "max": 5})] == ["0–5", "< 0", "> 5"]
    assert [c["label"] for c in classes({"name": "t", "kind": "range", "min": -10, "max": 5})][1] == "< -10"
    size = {"name": "size", "kind": "set", "values": ["S", "M"]}
    titles = [d["title"] for d in build_drafts([TYPE, size, DAYS])]  # sets first, then a range
    assert titles[:3] == ["Valid values, Consultation, S → accepted", "Valid values, Follow-up, M → accepted",
                          "Valid values, Test, S → accepted"]
    assert "days_ahead = 31 (above 30) → rejected" in titles  # a set before it does not stop the range cases


def test_exception_flow_is_a_negative_draft():
    drafts = build_drafts([], [{"kind": "exception", "text": "The payment service is down."}])
    assert row(drafts[-1]) == ("Exception: The payment service is down.", "Flow", "negative", "medium", None,
                               ["Flow:exception"])
