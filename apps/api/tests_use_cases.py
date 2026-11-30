"""Integration test for use case descriptions (Analysis stage): the use cases of the latest Use Case diagram, their
basic, alternate and exception flows written by the AI or by hand, and the draft test cases built from them under the
use case's first requirement. Run against the Postgres in DATABASE_URL with the AI faked. Run: python tests_use_cases.py
"""
import os
import uuid

import psycopg
from dotenv import load_dotenv

load_dotenv()
os.environ['DEV_AUTH_BYPASS'] = 'true'

from fastapi.testclient import TestClient  # noqa: E402
import routers.integrated as integrated  # noqa: E402
import tests_integration  # noqa: E402
from core import db  # noqa: E402
from core import testing_db as tdb  # noqa: E402
from core.crypto import PREFIX  # noqa: E402
from core.use_cases import numbered, use_cases  # noqa: E402
from main import app  # noqa: E402
from tests_testing import DESIGNS, ENGINE  # noqa: E402

EMAIL = f'uc-{uuid.uuid4().hex[:8]}@example.com'
H = {'Authorization': f'Bearer mock-token:{EMAIL}'}
API = '/api/v1'
AI = {'flows': [], 'down': False, 'derive_down': False}


class FakeAI(tests_integration.FakeAIClient):
    async def post(self, url, **kwargs):
        body = kwargs.get('json') or {}
        if url.endswith('/tests/use-case-flows'):
            AI['flows'].append(body)
            if AI['down']:
                return integrated.httpx.Response(503, json={'detail': 'AI service is not available.'},
                                                 request=integrated.httpx.Request('POST', url))
            return tests_integration.FakeResponse({'use_cases': [
                {'name': u['name'], 'flows': [
                    {'kind': 'precondition', 'text': 'The till is open.', 'at_step': None},
                    {'kind': 'basic', 'text': f"{u['name']} starts.\n{u['name']} goes well.", 'at_step': None},
                    {'kind': 'exception', 'text': 'The server is down.\nThe sale is kept.', 'at_step': 2},
                    {'kind': 'postcondition', 'text': 'The sale is recorded.', 'at_step': None}]}
                for u in body['use_cases']], 'errors': [], 'metadata': {}})
        if url.endswith('/tests/criteria'):
            return tests_integration.FakeResponse({'requirements': [
                {**DESIGNS['R-001'], 'requirement_id': r['id']} for r in body['requirements']], 'errors': [], 'metadata': {}})
        if url.endswith('/tests/derive'):
            if AI['derive_down']:
                raise integrated.httpx.ConnectError('down', request=integrated.httpx.Request('POST', url))
            return tests_integration.FakeResponse(ENGINE.derive(body['conditions'], body['flows'],
                                                                body['performance_targets'], body['criteria']))
        return await super().post(url, **kwargs)


def diagram(pid, usecases, elements, associations=()):
    spec = {'system': 'Shop', 'usecases': usecases, 'associations': list(associations), 'includes': [], 'extends': []}
    db.create_diagram(pid, 'use_case', 'Shop · Use Case', '<svg/>', elements, [], spec=spec)


def element(eid, kind, label, sids=()):
    return {'element_id': eid, 'model_item_id': None, 'kind': kind, 'label': label, 'statement_ids': list(sids),
            'is_assumption': not sids}


def check(c):
    pid = c.post(f'{API}/projects', headers=H, json={'name': 'Shop'}).json()['id']
    u = f'{API}/projects/{pid}/use-cases'
    r1, r2 = db.insert_statements(pid, [{'text': BOOKING}, {'text': 'The shop delivers paid orders.'}])

    # No Use Case diagram yet: no use cases, and nothing for the AI to write.
    assert c.get(u, headers=H).json() == {'use_cases': [], 'job': None, 'warning': None}
    c.post(f'{API}/me/consent', headers=H, json={'policy_version': integrated.POLICY_VERSION})
    r = c.post(f'{u}/flow-jobs', headers=H, json={})
    assert (r.status_code, r.json()) == (422, {'detail': 'Draw a Use Case diagram first: the flows are written for '
                                                          'its use cases.'})
    db.create_diagram(pid, 'use_case', 'Old', '<svg/>', [], [], spec=None)  # a diagram stored without a spec
    assert use_cases(pid) == []

    # One requirement feeds two use cases; each has its own actors and flows. Requirements come in requirement order.
    diagram(pid, [{'id': 'UC-1', 'name': 'Handle sale'}, {'id': 'UC-2', 'name': 'Deliver item'},
                  {'id': 'UC-3', 'name': 'Handle sale'}],  # a repeated name is one use case
            [element('A-1', 'actor', 'Cashier'), element('UC-1', 'use_case', 'Handle sale', [r2, r1, 'st_gone']),
             element('UC-1', 'use_case', 'Handle sale', [r1]), element('UC-2', 'use_case', 'Deliver item', [r1]),
             element('UC-1_include_UC-2', 'include', 'include')],
            [{'actor_id': 'A-1', 'usecase_id': 'UC-1'}, {'actor_id': 'A-1', 'usecase_id': 'UC-1'},
             {'actor_id': 'A-9', 'usecase_id': 'UC-2'}])
    assert use_cases(pid) == [{'name': 'Handle sale', 'actors': ['Cashier'], 'statement_ids': [r1, r2]},
                              {'name': 'Deliver item', 'actors': [], 'statement_ids': [r1]}]

    # The AI writes the flows of the chosen use cases (5 per call), with the requirements' refs and texts.
    assert c.post(f'{u}/flow-jobs', headers={'Authorization': 'Bearer mock-token:nobody@example.com'}, json={}).status_code == 404
    job = c.post(f'{u}/flow-jobs', headers=H, json={'names': ['Handle sale']}).json()
    assert c.get(f'{API}/jobs/{job["id"]}', headers=H).json()['status'] == 'succeeded'
    assert AI['flows'][-1] == {'use_cases': [{'name': 'Handle sale', 'actors': ['Cashier'], 'requirements': [
        {'id': 'R-001', 'text': BOOKING}, {'id': 'R-002', 'text': 'The shop delivers paid orders.'}]}]}
    view = c.get(u, headers=H).json()
    assert view['job']['status'] == 'succeeded'
    sale, deliver = view['use_cases']
    assert [(f['kind'], f['text'], f['at_step']) for f in sale['flows']] == [
        ('precondition', 'The till is open.', None), ('basic', 'Handle sale starts.\nHandle sale goes well.', None),
        ('exception', 'The server is down.\nThe sale is kept.', 2), ('postcondition', 'The sale is recorded.', None)]
    assert deliver['flows'] == []  # not chosen
    assert db.one('SELECT use_case, flow_text FROM use_case_flows WHERE id=%s', sale['flows'][0]['id'])  # decrypted read
    with psycopg.connect(os.environ['DATABASE_URL'], prepare_threshold=None) as conn:
        stored = conn.execute('SELECT use_case, flow_text FROM use_case_flows WHERE project_id=%s', (pid,)).fetchall()
    assert all(v.startswith(PREFIX) for row in stored for v in row)

    # Hand edits: add, edit, delete; a use case not in the diagram is refused, an unknown flow is 404.
    r = c.post(f'{u}/flows', headers=H, json={'use_case': 'Refund', 'kind': 'basic', 'text': 'x'})
    assert (r.status_code, r.json()) == (422, {'detail': 'That use case is not in the latest Use Case diagram.'})
    r = c.post(f'{u}/flows', headers=H, json={'use_case': 'Deliver item', 'kind': 'alternate', 'text': ' No address. '})
    assert r.status_code == 201 and r.json()['use_cases'][1]['flows'][0]['text'] == 'No address.', r.text
    fid = r.json()['use_cases'][1]['flows'][0]['id']
    edited = c.patch(f'{u}/flows/{fid}', headers=H, json={'kind': 'exception', 'text': 'Courier lost it.', 'at_step': 3}).json()
    assert edited['use_cases'][1]['flows'][0] == {'id': fid, 'kind': 'exception', 'text': 'Courier lost it.', 'at_step': 3}
    assert c.patch(f'{u}/flows/{fid}', headers=H, json={'kind': 'exception', 'text': 'x', 'at_step': 0}).status_code == 422
    assert c.patch(f'{u}/flows/{fid}', headers=H, json={'kind': 'exception', 'text': '  \n ', 'at_step': 3}).status_code == 422
    assert c.post(f'{u}/flows', headers=H, json={'use_case': 'Deliver item', 'kind': 'basic', 'text': '   '}).status_code == 422
    assert c.patch(f'{u}/flows/ucf_nope', headers=H, json={'kind': 'basic', 'text': 'x'}).status_code == 404
    assert c.delete(f'{u}/flows/{fid}', headers=H).json()['use_cases'][1]['flows'] == []
    assert c.delete(f'{u}/flows/{fid}', headers=H).status_code == 404

    # Test cases: each flow becomes a draft under the use case's first requirement, once it has a test design.
    t = f'{API}/projects/{pid}/tests'
    assert c.post(f'{t}/criteria-jobs', headers=H, json={'statement_ids': [r1]}).status_code == 202
    titles = [d['title'] for d in c.get(f'{t}/requirements/{r1}', headers=H).json()['drafts']]
    # Basic: the use case; a branch: its condition. Pre- and postconditions are no flows, so no cases.
    assert 'Basic flow: Handle sale' in titles and 'Exception: Handle sale: The server is down.' in titles
    assert not any('till' in x or 'recorded' in x for x in titles), titles
    r = c.post(f'{u}/flows', headers=H, json={'use_case': 'Deliver item', 'kind': 'basic', 'text': 'Parcel arrives.'})
    titles = [d['title'] for d in c.get(f'{t}/requirements/{r1}', headers=H).json()['drafts']]
    assert 'Basic flow: Deliver item' in titles
    assert tdb.get_flows(pid, r2) == []  # R-002 is no use case's first requirement

    # The draft rebuild fails: the flow is still saved, with a warning.
    AI['derive_down'] = True
    r = c.post(f'{u}/flows', headers=H, json={'use_case': 'Deliver item', 'kind': 'alternate', 'text': 'Late.'})
    AI['derive_down'] = False
    assert r.status_code == 201 and r.json()['warning'].startswith('The flow is saved, but the draft test cases were '
                                                                   'not updated'), r.text

    # The AI is down: the job fails readably; a Tests job running blocks a new one.
    AI['down'] = True
    job = c.post(f'{u}/flow-jobs', headers=H, json={}).json()
    AI['down'] = False
    job = c.get(f'{API}/jobs/{job["id"]}', headers=H).json()
    assert job['status'] == 'failed' and job['error'].startswith('Writing the flows failed'), job
    running = tdb.start_test_job(pid, 'test_steps', 1, 'Queued')
    r = c.post(f'{u}/flow-jobs', headers=H, json={})
    assert r.status_code == 409, r.text
    db.update_job(running['id'], status='failed', finished_at=db.now())

    # Consent first.
    with psycopg.connect(os.environ['DATABASE_URL'], prepare_threshold=None) as conn:
        conn.execute('DELETE FROM consents WHERE user_id=%s', (f'dev:{EMAIL}',))
    assert c.post(f'{u}/flow-jobs', headers=H, json={}).status_code == 403

    # The report lists the use case descriptions.
    page = c.get(f'{API}/projects/{pid}/report.html', headers=H).text
    assert 'Use case descriptions' in page and 'Actors</th><td>Cashier' in page
    assert '<li><b>2</b> Handle sale goes well.</li>' in page and '<li><b>2.a</b> The server is down.</li>' in page
    assert '<li><b>2.a.1</b> The sale is kept.</li>' in page and 'Preconditions</th><td><ol><li>The till is open.' in page


BOOKING = 'Customers pay for their orders at the till.'


def check_numbered():
    """The lecture numbering: steps 1, 2; branches lettered per step, alternates first; no step is "*"."""
    d = numbered([{'kind': 'alternate', 'text': 'A', 'at_step': 1}, {'kind': 'exception', 'text': 'B\nb1', 'at_step': 1},
                  {'kind': 'alternate', 'text': ' ', 'at_step': None}, {'kind': 'basic', 'text': 'one\n\ntwo'}])
    assert d['steps'] == [(1, 'one'), (2, 'two')]
    assert [(b['label'], b['condition'], b['steps']) for b in d['branches']] == [
        ('1.a', 'A', []), ('*.a', '', []), ('1.b', 'B', [('1.b.1', 'b1')])]
    assert numbered([]) == {'pre': [], 'post': [], 'steps': [], 'branches': []}


def main():
    original = integrated.httpx.AsyncClient
    integrated.httpx.AsyncClient = FakeAI
    try:
        check_numbered()
        with TestClient(app) as client:
            check(client)
        print('use case flows integration test passed')
    finally:
        integrated.httpx.AsyncClient = original
        with psycopg.connect(os.environ['DATABASE_URL'], prepare_threshold=None) as c:
            c.execute('DELETE FROM projects WHERE owner_id=%s', (f'dev:{EMAIL}',))
            c.execute('DELETE FROM consents WHERE user_id=%s', (f'dev:{EMAIL}',))


if __name__ == '__main__':
    main()
