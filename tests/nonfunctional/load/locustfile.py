"""Load test for the SDDG backend API.

Each simulated user is a separate account with its own project and requirements, and works like a
person reviewing requirements: list projects, open one, read statements and flags, edit and add
statements, confirm, read the backlog, coverage, activity and notifications.

All users also share one project, so concurrent edits of the same statement exercise edit-conflict
detection (409 is an expected answer there, not a failure).

Run against a local API started with DEV_AUTH_BYPASS=true (see README.md in this folder):
    locust -f locustfile.py --host http://127.0.0.1:8000 --headless -u 20 -r 5 -t 3m --csv results/run
"""
import itertools
import random
import time

from locust import HttpUser, between, events, task

API = "/api/v1"
_ids = itertools.count(1)
RUN = int(time.time())  # unique per run: project names are unique per owner
SHARED = {"project": None, "statement": None}

REQUIREMENTS = [
    "The librarian shall register a new member with name, email and phone number.",
    "A member shall borrow at most 5 books at the same time.",
    "The system shall send a reminder 2 days before a loan is due.",
    "A member shall reserve a book that is currently on loan.",
    "The librarian shall record the return of a book and compute any late fee.",
    "The system shall let members search the catalogue by title, author or ISBN.",
]


def auth(email):
    return {"Authorization": f"Bearer mock-token:{email}"}


@events.test_start.add_listener
def create_shared_project(environment, **_):
    """One project owned by a coordinator account that every simulated user joins as editor."""
    client = environment.runner and environment.host
    if not client:
        return
    import requests

    owner = auth(f"coordinator-{RUN}@load.test")
    host = environment.host
    project = requests.post(f"{host}{API}/projects", json={"name": "Shared load project"}, headers=owner).json()
    stmt = requests.post(f"{host}{API}/projects/{project['id']}/statements",
                         json={"text": REQUIREMENTS[0]}, headers=owner).json()
    SHARED.update(project=project["id"], statement=stmt["id"], owner=owner)


class Analyst(HttpUser):
    wait_time = between(1, 3)  # think time of a person between actions

    def on_start(self):
        self.email = f"user{next(_ids)}-{RUN}@load.test"
        self.h = auth(self.email)
        r = self.client.post(f"{API}/projects", json={"name": f"Load {self.email}"}, headers=self.h, name="POST /projects")
        self.pid = r.json()["id"]
        self.sids = []
        for text in REQUIREMENTS:
            r = self.client.post(f"{API}/projects/{self.pid}/statements", json={"text": text}, headers=self.h,
                                 name="POST /projects/{id}/statements")
            self.sids.append(r.json()["id"])
        self.join_shared()

    def join_shared(self):
        """The coordinator invites this user to the shared project as editor; the user accepts."""
        if not SHARED["project"]:
            return
        inv = self.client.post(f"{API}/projects/{SHARED['project']}/invitations", json={"email": self.email, "role": "editor"},
                               headers=SHARED["owner"], name="POST /projects/{id}/invitations")
        if inv.ok:
            self.client.post(f"{API}/invitations/{inv.json()['id']}/accept", headers=self.h,
                             name="POST /invitations/{id}/accept")

    @task(5)
    def list_projects(self):
        self.client.get(f"{API}/projects", headers=self.h, name="GET /projects")

    @task(5)
    def open_project(self):
        self.client.get(f"{API}/projects/{self.pid}", headers=self.h, name="GET /projects/{id}")
        self.client.get(f"{API}/projects/{self.pid}/statements", headers=self.h, name="GET /projects/{id}/statements")
        self.client.get(f"{API}/projects/{self.pid}/flags/summary", headers=self.h, name="GET /projects/{id}/flags/summary")

    @task(3)
    def edit_statement(self):
        sid = random.choice(self.sids)
        self.client.patch(f"{API}/projects/{self.pid}/statements/{sid}",
                          json={"text": random.choice(REQUIREMENTS) + f" (rev {random.randint(1, 999)})"},
                          headers=self.h, name="PATCH /projects/{id}/statements/{sid}")

    @task(1)
    def add_statement_and_confirm(self):
        r = self.client.post(f"{API}/projects/{self.pid}/statements", json={"text": random.choice(REQUIREMENTS)},
                             headers=self.h, name="POST /projects/{id}/statements")
        if r.ok:
            self.sids.append(r.json()["id"])
        self.client.post(f"{API}/projects/{self.pid}/confirmation", headers=self.h, name="POST /projects/{id}/confirmation")

    @task(2)
    def backlog(self):
        self.client.post(f"{API}/projects/{self.pid}/stories",
                         json={"role": "member", "goal": "borrow a book", "reason": "I can read it at home",
                               "statement_ids": [random.choice(self.sids)]},
                         headers=self.h, name="POST /projects/{id}/stories")
        self.client.get(f"{API}/projects/{self.pid}/stories", headers=self.h, name="GET /projects/{id}/stories")

    @task(2)
    def owner_pages(self):
        self.client.get(f"{API}/projects/{self.pid}/coverage", headers=self.h, name="GET /projects/{id}/coverage")
        self.client.get(f"{API}/projects/{self.pid}/activity", headers=self.h, name="GET /projects/{id}/activity")

    @task(4)
    def bell(self):
        self.client.get(f"{API}/notifications/unread-count", headers=self.h, name="GET /notifications/unread-count")

    @task(2)
    def edit_shared_statement(self):
        """Concurrent edits of one statement: 200 when based on the latest revision, 409 edit_conflict otherwise."""
        if not SHARED["project"]:
            return
        base = self.client.get(f"{API}/projects/{SHARED['project']}/statements", headers=self.h,
                               name="GET /projects/{shared}/statements")
        if not base.ok:
            return
        rev = next((s.get("revision") for s in base.json() if s["id"] == SHARED["statement"]), None)
        with self.client.patch(f"{API}/projects/{SHARED['project']}/statements/{SHARED['statement']}",
                               json={"text": REQUIREMENTS[0] + f" ({self.email})", "base_revision": rev},
                               headers=self.h, name="PATCH shared statement (conflict check)",
                               catch_response=True) as r:
            if r.status_code in (200, 409):
                r.success()
