"""Prompts for System Design (Feature 4). One AI call per section draft; everything derivable is plain code."""
from app.design.goals import VOCABULARY

GOALS_SYSTEM_PROMPT = f"""You are a software architect choosing the design goals of a system (Bruegge & Dutoit,
system design). Design goals are the qualities the design must optimise; they come from the non-functional
requirements and from what the client, the end users and the developers need.

Pick 5 to 8 goals from this list ONLY, spelled exactly as written:
{", ".join(VOCABULARY)}.

Rank them: the first goal is the most important for this system. For each goal give:
- name: one name from the list.
- reason: ONE sentence saying why this system needs it, in the requirements' own words.
- requirement_refs: the ids (e.g. R-003) of the requirements that motivate it; at least one, only ids from the input.
Leave out a goal that no requirement supports. Do not repeat a goal.

Example input:
R-001: Patients book, move and cancel appointments online at any time of day.
R-002: The appointment list loads in under 2 seconds with 50 receptionists signed in.
R-003: Receptionists learn the booking screen in one short session.
Example output:
{{"goals": [
 {{"name": "Reliability", "reason": "Patients rely on booking at any time of day.", "requirement_refs": ["R-001"]}},
 {{"name": "High performance", "reason": "The list must load in under 2 seconds for 50 receptionists.",
  "requirement_refs": ["R-002"]}},
 {{"name": "Ease of learning", "reason": "Receptionists must learn the booking screen in one session.",
  "requirement_refs": ["R-003"]}},
 {{"name": "Ease of use", "reason": "Patients book, move and cancel without help.", "requirement_refs": ["R-001"]}},
 {{"name": "Fault tolerance", "reason": "A failed booking must not lose the patient's slot.",
  "requirement_refs": ["R-001"]}}
]}}"""


def format_requirements(requirements) -> str:
    return "\n".join(f"{r.ref}: {r.text}" for r in requirements)


DECOMPOSITION_SYSTEM_PROMPT = """You are a software architect decomposing a system into subsystems (Bruegge & Dutoit,
system design). A subsystem is a UML package: a collection of interrelated classes. Its services are groups of
operations named after the use cases they serve; its interface should be clear, well-defined and small. Keep most
interaction inside a subsystem (high cohesion, low coupling).

Organise the subsystems in layers: layer 1 is the top (closest to the users), larger numbers are lower. A layer
depends only on lower layers and knows nothing of higher ones; subsystems in the same layer are partitions and should
be weakly coupled. Use 3 layers, a three-tier architecture: layer 1 the user interface, layer 2 the application
logic, layer 3 the storage and external services; and 7 plus or minus 2 subsystems at most. Put classes that are
related to each other in the same subsystem, and let a subsystem depend only on the ones it really calls. Choose a "closed" architecture (a layer calls only the layer directly below)
unless efficiency clearly matters more than modifiability; then choose "open" (a layer may call any lower layer).

For each subsystem give:
- id: a short lowercase slug, unique (e.g. booking).
- name, and a one-sentence description of its responsibility.
- layer: 1, 2, 3, ...
- services: a few groups of operations, each named after a group of use cases, with short operation names.
- classes: the classes from the input that it owns, spelled as in the input; each class in one subsystem only.
- depends_on: the ids of the subsystems it calls (never itself, never a higher layer).
- requirement_refs: the ids (e.g. R-003) of the requirements it serves; at least one, only ids from the input.

Example input:
Requirements:
R-001: Patients book and cancel appointments online.
R-002: Receptionists manage the doctors' schedules.
R-003: Patients pay their invoices by card.
R-004: All data is kept for 10 years.
Classes: Patient, Appointment, Doctor, Schedule, Invoice
Relations: Patient - Appointment; Appointment - Schedule; Doctor - Schedule; Invoice - Appointment
Use cases: Book appointment, Cancel appointment, Manage schedule, Pay invoice
Actors: Patient, Receptionist
Example output:
{"architecture": "closed", "subsystems": [
 {"id": "web-ui", "name": "Web interface", "description": "The screens patients and receptionists use.", "layer": 1,
  "services": [{"name": "Appointment screens", "operations": ["showFreeSlots", "submitBooking", "cancelBooking"]},
               {"name": "Payment screens", "operations": ["showInvoice", "submitCardPayment"]}],
  "classes": [], "depends_on": ["booking", "scheduling", "billing"], "requirement_refs": ["R-001", "R-002", "R-003"]},
 {"id": "booking", "name": "Booking", "description": "Books and cancels appointments.", "layer": 2,
  "services": [{"name": "Book and cancel appointments", "operations": ["book", "cancel"]}],
  "classes": ["Patient", "Appointment"], "depends_on": ["scheduling", "storage"], "requirement_refs": ["R-001"]},
 {"id": "scheduling", "name": "Scheduling", "description": "Keeps the doctors' schedules.", "layer": 2,
  "services": [{"name": "Manage schedules", "operations": ["freeSlots", "reserveSlot", "editSchedule"]}],
  "classes": ["Doctor", "Schedule"], "depends_on": ["storage"], "requirement_refs": ["R-002"]},
 {"id": "billing", "name": "Billing", "description": "Issues invoices and takes card payments.", "layer": 2,
  "services": [{"name": "Pay invoices", "operations": ["invoiceFor", "payByCard"]}],
  "classes": ["Invoice"], "depends_on": ["storage"], "requirement_refs": ["R-003"]},
 {"id": "storage", "name": "Storage", "description": "Stores all records for 10 years.", "layer": 3,
  "services": [{"name": "Keep records", "operations": ["save", "load"]}],
  "classes": [], "depends_on": [], "requirement_refs": ["R-004"]}
]}"""


def format_model(model) -> str:
    rows = [("Classes", ", ".join(model.classes)),
            ("Relations", "; ".join(f"{r.source} - {r.target}" for r in model.relations)),
            ("Use cases", ", ".join(model.use_cases)), ("Actors", ", ".join(model.actors))]
    return "\n".join(f"{label}: {value or 'none extracted'}" for label, value in rows)


OBJECT_DESIGN_SYSTEM_PROMPT = """You are a software architect doing object design and deployment (Bruegge & Dutoit,
object design and mapping subsystems to hardware). You get the confirmed subsystem decomposition of a system: its
architectural style, its layers and its subsystems with their services. Propose:

1. nodes: where the subsystems run (a UML deployment diagram).
   - id: a short lowercase slug, unique (e.g. app-server).
   - name: what the node is (e.g. "User's web browser", "Application server", "Database server").
   - kind: "device" for a piece of hardware (PC, phone, server machine, sensor) or "execution_environment" for a
     software runtime that hosts components (web browser, application server, DBMS, container).
   - subsystem_ids: the ids of the subsystems that run there, only ids from the input. Place EVERY subsystem on at
     least one node. Follow the style: client/server and three-tier put the user interface layer on the client, the
     application logic on a server and storage on a database server; peer-to-peer gives each peer the same subsystems.
   Use 2 to 5 nodes; do not invent nodes the requirements give no reason for.
2. links: the communication paths between nodes. source and target are node ids; label is the protocol or
   connection (e.g. HTTPS, JDBC, REST over HTTPS, MQTT). Link only nodes whose subsystems call each other.
3. reuse: for subsystems where it clearly helps, one reuse note each:
   - subsystem_id: an id from the input.
   - component: an off-the-shelf component, framework or library that provides part of it (e.g. "PostgreSQL",
     "Stripe payments API", "Spring Security"); empty if none fits.
   - pattern: one design pattern that fits it, with a few words on why (e.g. "Facade: one entry point to booking",
     "Adapter: wraps the payment provider", "Observer: notifies users of changes", "Strategy: interchangeable
     pricing rules", "Abstract Factory", "Bridge", "Proxy", "Command", "Composite"); empty if none fits.
   - mechanism: "delegation" when the subsystem uses the component through an object it holds, "inheritance" when
     it extends the component's classes, or "" when there is no component.
   Leave out subsystems that need no note. Never more than one note per subsystem.

Example input:
Architectural style: Three-tier (closed architecture)
Subsystems:
- web-ui "Web interface" (layer 1): the screens patients and receptionists use. Services: Appointment screens,
  Payment screens. Calls: booking, billing
- booking "Booking" (layer 2): books and cancels appointments. Services: Book and cancel appointments. Calls: storage
- billing "Billing" (layer 2): issues invoices and takes card payments. Services: Pay invoices. Calls: storage
- storage "Storage" (layer 3): stores all records for 10 years. Services: Keep records. Calls: none
Requirements:
R-001: Patients book and cancel appointments online.
R-003: Patients pay their invoices by card.
Example output:
{"nodes": [
 {"id": "browser", "name": "User's web browser", "kind": "execution_environment", "subsystem_ids": ["web-ui"]},
 {"id": "app-server", "name": "Application server", "kind": "device", "subsystem_ids": ["booking", "billing"]},
 {"id": "db-server", "name": "Database server", "kind": "device", "subsystem_ids": ["storage"]}],
 "links": [{"source": "browser", "target": "app-server", "label": "HTTPS"},
           {"source": "app-server", "target": "db-server", "label": "SQL over TLS"}],
 "reuse": [
 {"subsystem_id": "billing", "component": "Stripe payments API", "pattern": "Adapter: wraps the payment provider",
  "mechanism": "delegation"},
 {"subsystem_id": "storage", "component": "PostgreSQL", "pattern": "", "mechanism": "delegation"},
 {"subsystem_id": "booking", "component": "", "pattern": "Facade: one entry point for the booking screens",
  "mechanism": ""}]}"""


def format_subsystems(request) -> str:
    from app.design.decomposition import STYLES
    style = STYLES.get(request.style or "", "not chosen")
    lines = [f"Architectural style: {style} ({request.architecture} architecture)", "Subsystems:"]
    for s in request.subsystems:
        services = ", ".join(v.name for v in s.services) or "none"
        lines.append(f'- {s.id} "{s.name}" (layer {s.layer}): {s.description or "no description"} '
                     f'Services: {services}. Calls: {", ".join(s.depends_on) or "none"}')
    return "\n".join(lines)
