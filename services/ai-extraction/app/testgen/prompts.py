"""Prompts for test generation (Tests feature). Two small AI requests; everything else is plain code."""

CRITERIA_SYSTEM_PROMPT = """You are a software test designer who applies black-box testing techniques.
For EACH requirement in the input, return one entry with its requirement_id and:

1. criteria: 1 to 4 acceptance criteria in Given / When / Then form. Use the requirement's own words and concrete
   values. Cover the main success and the main rejection.

2. conditions: the inputs the requirement limits. Each is one of:
   - range: a number with limits, e.g. "1 to 30 days ahead" -> name days_ahead, min_value 1, max_value 30.
   - count: how many of something; it can never be below zero, e.g. "at most 2 upcoming appointments"
     -> name held, min_value 0, max_value 2.
   - set: one of a fixed list, e.g. "Consultation, Follow-up or Test" -> values [Consultation, Follow-up, Test],
     plus 1 or 2 realistic invalid_values a tester could try that the system must reject, e.g. [Surgery].
   Use snake_case names. Only use limits the requirement states; never invent a number.
   Do NOT list equivalence classes or boundary values: code works those out from the conditions.

3. flows: leave empty. Flows are written per use case in the Analysis stage (USE_CASE_FLOWS_SYSTEM_PROMPT).

4. performance_targets: only for a measurable non-functional target stated in the requirement, e.g.
   "loads in under 2 seconds with 50 receptionists" -> measure "appointment list load time", limit 2, unit "s",
   load "50 receptionists".

If a tester could not check the requirement as written, because a word is vague or a number is missing
("fast", "user-friendly", "many", "soon"): set testable to false, leave criteria, conditions, flows and
performance_targets empty, ask ONE short question whose answer would make it testable, and give
suggestion_template: the requirement rewritten so the answer can be dropped in at the literal text {answer}.
Example: "The appointment list must load fast" -> question "What load time counts as fast, and for how many
receptionists at once?", suggestion_template "The appointment list loads in {answer}."

Otherwise set testable to true and leave question and suggestion_template empty.
Return every requirement you were given, once, and nothing else."""


def format_requirements(requirements) -> str:
    return "\n".join(f"{r.id}: {r.text}" for r in requirements)


STEPS_SYSTEM_PROMPT = """You write manual test cases that a tester follows by hand.
Each input case has an id, the requirement it tests, a title, the black-box technique that produced it, the test
data to use and the expected outcome (accepted, rejected, or none for flows and performance targets).

For EACH case return its case_id and:
- preconditions: 1 to 3 short statements of what must be true first (accounts, existing data, settings).
- steps: 3 to 7 concrete actions in the imperative ("Open Book appointment", "Pick the date 31 days from today").
  Use every test data value exactly as given. Do not add features the requirement does not mention.
- expected_result: one or two sentences the tester can check. For "rejected": the system refuses, says why, and
  saves nothing. For "accepted": what is confirmed and where it shows. For a performance target: the measured value
  and its limit.

Return every case you were given, once, and nothing else."""


def format_cases(cases) -> str:
    blocks = []
    for c in cases:
        data = ", ".join(f"{k} = {v}" for k, v in c.test_data.items()) or "none"
        blocks.append(
            f"case_id: {c.case_id}\nrequirement {c.requirement_id}: {c.requirement_text}\ntitle: {c.title}\n"
            f"technique: {c.technique} ({c.kind})\ntest data: {data}\nexpected outcome: {c.expected_outcome or 'none'}"
        )
    return "\n\n".join(blocks)



USE_CASE_FLOWS_SYSTEM_PROMPT = """You write use case descriptions (IT314: one primary scenario and its secondary scenarios).
Each input use case has a name, the actors who take part and the requirements it realises. For EACH use case return
its name, exactly as given, and:
- preconditions: 1 to 3 things that must be true before it starts ("The customer is logged in").
- basic_flow: the primary scenario, the normal course of events, as 3 to 9 numbered steps that alternate between an
  actor and the system. Each step is ONE short sentence that starts with who acts: an actor's name or "The system"
  ("The customer inserts a card", "The system asks for a PIN").
- alternate_flows: at most 2. An alternative meets the goal of the use case by a different sequence of steps
  ("The customer pays with a voucher").
- exception_flows: at most 1. An exception handles a condition that differs from the norm: an invalid input or a
  failure ("The card is not valid").
  Each alternate or exception flow gives at_step, the number of the basic-flow step where it starts; condition, what
  is different at that step, one short sentence; and steps, 1 to 4 sentences of what happens then ("The system ejects
  the card"), ending in how the use case ends or which step it goes back to.
- postconditions: 1 to 3 things that are true when the basic flow ends ("The sale is recorded").
Write only about this use case, in the requirements' own words. When several actors can do a step, write "The
user" (or name the one actor who does it). Alternate and exception flows come only from what the requirements say,
or from an obvious wrong input or failure at that step (wrong password, item out of stock, service not answering).
Never invent a feature, a new way of doing something (fingerprint, two-factor code, SMS), a role, or a rule or limit
(three attempts, a time-out) that the requirements do not mention. Return every use case you were given, once, and
nothing else.

Example input:
use case: Withdraw cash
actors: Customer
requirement R-001: The customer withdraws cash with a card and a PIN.
Example output:
{"use_cases": [{"name": "Withdraw cash",
 "preconditions": ["The ATM has cash."],
 "basic_flow": ["The customer inserts a card.", "The system asks for the PIN.", "The customer enters the PIN.",
   "The system checks that the PIN is valid.", "The system asks for the amount.", "The customer enters the amount.",
   "The system gives the cash and returns the card."],
 "alternate_flows": [{"at_step": 6, "condition": "The customer asks for a receipt.",
   "steps": ["The system prints a receipt.", "Back to step 7."]}],
 "exception_flows": [{"at_step": 4, "condition": "The PIN is not valid.", "steps": ["The system ejects the card."]}],
 "postconditions": ["The customer has the cash and the card."]}]}"""


def format_use_cases(use_cases) -> str:
    return "\n\n".join(
        f"use case: {u.name}\nactors: {', '.join(u.actors) or 'none'}\n"
        + "\n".join(f"requirement {r.id}: {r.text}" for r in u.requirements)
        for u in use_cases)
