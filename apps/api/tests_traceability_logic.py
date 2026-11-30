"""Drift and naming-consistency logic (core/traceability.py). No database, AI or Kroki needed.
Run: PYTHONPATH=. python tests_traceability_logic.py (or with pytest, as the mutation run does)."""
from core.traceability import drift_warnings, mentions, naming_issues, rename_in_diagram, shape


def el(eid, label, kind='use_case', item=None, refs=(), assumption=False):
    return {'element_id': eid, 'model_item_id': item, 'kind': kind, 'label': label,
            'statement_ids': list(refs), 'is_assumption': assumption}


STATEMENTS = {
    'st_1': {'ref': 'R-001', 'text': 'The librarian issues a book to a member.'},
    'st_2': {'ref': 'R-002', 'text': 'A member can return books and pay fines.'},
}
ROOT = {'elements': [
    el('it_lib', 'Librarian', 'actor', 'it_lib', ['st_1']), el('uc_issue', 'Issue book', 'use_case', None, ['st_1']),
    el('it_mem', 'Member', 'actor', 'it_mem', ['st_2']), el('uc_return', 'Return book', 'use_case', None, ['st_2']),
    el('uc_login', 'Log in', 'use_case', None, [], True)]}
ROOT_LINES = [('it_lib-uc_issue', 'association', 'it_lib', 'uc_issue', None),
              ('it_mem-uc_return', 'association', 'it_mem', 'uc_return', None)]


def test_mentions():
    assert mentions('The librarian issues a book to a member.', 'Issue book')  # endings do not matter
    assert mentions('The librarian issues a book to a member.', 'Librarian')
    assert not mentions('The librarian issues a book to a member.', 'Pay fines')
    assert not mentions('anything', '')  # a label with no words is never mandated
    assert mentions('A member can return books and pay fines.', 'Return book')


def test_drift():
    root = shape(ROOT, ROOT_LINES)
    assert drift_warnings(root, root, STATEMENTS) == []  # the generated version itself

    # Removing an element a requirement mandates warns; removing an assumption (no requirement) does not.
    edited = {'elements': [e for e in ROOT['elements'] if e['element_id'] not in ('uc_issue', 'uc_login')]}
    lines = [ROOT_LINES[1]]
    w = drift_warnings(root, shape(edited, lines), STATEMENTS)
    assert [(x['kind'], x['element_id'], x['ref']) for x in w] == [('element_removed', 'uc_issue', 'R-001')], w
    assert 'R-001' in w[0]['message'] and 'Issue book' in w[0]['message']

    # Reverted edit: the element is back, no warning.
    assert drift_warnings(root, shape(ROOT, ROOT_LINES), STATEMENTS) == []

    # Requirement updated to match: R-001 no longer talks about issuing books, so the removal is not a drift.
    changed = {**STATEMENTS, 'st_1': {'ref': 'R-001', 'text': 'The librarian greets every member.'}}
    assert drift_warnings(root, shape(edited, lines), changed) == []

    # A link the requirements do not support. Librarian -> Return book: no requirement mentions both.
    extra = ROOT_LINES + [('it_lib-uc_return', 'association', 'it_lib', 'uc_return', None)]
    w = drift_warnings(root, shape(ROOT, extra), STATEMENTS)
    assert [(x['kind'], x['element_id']) for x in w] == [('relationship_added', 'it_lib-uc_return')], w
    # ... until a requirement is changed to mention both ends.
    both = {**STATEMENTS, 'st_1': {'ref': 'R-001', 'text': 'The librarian issues a book and also handles the return of a book.'}}
    assert drift_warnings(root, shape(ROOT, extra), both) == []
    # An AI edit that only gives elements new ids (same kind and names) is not a drift.
    renumbered = {'elements': [{**e, 'element_id': 'n_' + e['element_id']} for e in ROOT['elements']]}
    new_lines = [(f'n_{i}', k, 'n_' + s_, 'n_' + t_, l) for i, k, s_, t_, l in ROOT_LINES]
    assert drift_warnings(root, shape(renumbered, new_lines), STATEMENTS) == []
    # A relationship that was already there is not new.
    assert drift_warnings(shape(ROOT, extra), shape(ROOT, extra), STATEMENTS) == []



def test_word_endings():
    assert mentions('The clerk is issuing books.', 'Issue book')  # -ing
    assert mentions('The member returned the book.', 'Return book')  # -ed
    assert mentions('The clerk uses the scanner.', 'Use scanner')  # -s on a short word
    assert mentions('Members can borrow books.', 'Member')
    assert mentions('Buses arrive on time.', 'Bus')
    assert mentions('Issue book', 'Issue book')  # the same words exactly


def test_shape_keeps_only_nodes():
    kinds = ['include', 'extend', 'relationship', 'data_flow', 'message', 'dependency', 'transition', 'flow',
             'association']
    els = [el(f'x{i}', k, k) for i, k in enumerate(kinds)] + [el('a', 'Librarian', 'actor'), el('', 'No id', 'actor'),
                                                              {'kind': 'class', 'label': 'No id either'}]
    sh = shape({'elements': els}, [('l1', 'association', 'a', 'b', 'label')])
    assert list(sh['nodes']) == ['a'] and sh['relations'] == {'l1': ('association', 'a', 'b')}
    assert shape({}, []) == {'nodes': {}, 'relations': {}}


def test_drift_warnings_in_full():
    root = shape(ROOT, ROOT_LINES)
    edited = {'elements': [e for e in ROOT['elements'] if e['element_id'] != 'uc_issue']}
    extra = [ROOT_LINES[1], ('it_lib-uc_return', 'association', 'it_lib', 'uc_return', None)]
    assert drift_warnings(root, shape(edited, extra), STATEMENTS) == [
        {'id': 'element_removed:uc_issue:st_1', 'kind': 'element_removed', 'element_id': 'uc_issue', 'label': 'Issue book',
         'statement_id': 'st_1', 'ref': 'R-001', 'message': 'R-001 calls for "Issue book", but this version no longer has it.'},
        {'id': 'relationship_added:it_lib-uc_return', 'kind': 'relationship_added', 'element_id': 'it_lib-uc_return',
         'label': 'association', 'statement_id': None, 'ref': None,
         'message': '"Librarian" and "Return book" are now connected, but no requirement mentions both.'},
    ]


def test_drift_ignores_assumptions_even_when_linked():
    assumed = {'elements': ROOT['elements'] + [el('uc_fine', 'Pay fines', refs=['st_2'], assumption=True)]}
    assert drift_warnings(shape(assumed, ROOT_LINES), shape(ROOT, ROOT_LINES), STATEMENTS) == []


def test_drift_checks_every_relationship():
    extra = ROOT_LINES + [('it_lib-uc_issue-2', 'association', 'it_lib', 'uc_issue', None),  # already there
                          ('gone-it_mem', 'association', 'gone', 'it_mem', None),  # an end is missing
                          ('it_lib-it_mem', 'association', 'it_lib', 'it_mem', None),  # new, R-001 mentions both
                          ('it_lib-uc_return', 'association', 'it_lib', 'uc_return', None)]
    w = drift_warnings(shape(ROOT, ROOT_LINES), shape(ROOT, extra), STATEMENTS)
    assert [x['element_id'] for x in w] == ['it_lib-uc_return']
    # A requirement linked to any element of the saved diagram can justify a new link between two others.
    hub = {'elements': ROOT['elements'] + [el('uc_desk', 'Desk', refs=['st_3'])]}
    texts = {**STATEMENTS, 'st_3': {'ref': 'R-003', 'text': 'The librarian helps with every return of a book.'}}
    assert drift_warnings(shape(hub, ROOT_LINES), shape(hub, extra[2:] + ROOT_LINES), texts) == []


def test_relationships_are_matched_by_end_names_not_ids():
    loose = ROOT_LINES + [('it_lib-uc_return', 'association', 'it_lib', 'uc_return', None)]  # in the generated one
    renumbered = {'elements': [{**e, 'element_id': 'n_' + e['element_id']} for e in ROOT['elements']]}
    lines = [(f'n_{i}', k, 'n_' + s_, 'n_' + t_, l) for i, k, s_, t_, l in loose]
    assert drift_warnings(shape(ROOT, loose), shape(renumbered, lines), STATEMENTS) == []
    dangling = [('gone-uc_issue', 'association', 'gone', 'uc_issue', None)]
    assert drift_warnings(shape(ROOT, []), shape(ROOT, dangling), STATEMENTS) == []


def test_naming_skips_unnamed_elements_anywhere():
    a = diagram('dg_1', 'Use case', [el('x', None, 'actor', 'it_lib'), el('y', 'Librarian', 'actor'),
                                     el('it_lib', 'Librarian', 'actor', 'it_lib')])
    b = diagram('dg_2', 'Class', [el('it_lib', 'Library staff', 'class', 'it_lib')])
    assert [n['label'] for n in naming_issues([a, b])[0]['names']] == ['Librarian', 'Library staff']


def test_rename_details():
    d = {'elements': [el('m', "Member's card", 'class', 'it_card')], 'spec': None, 'plantuml_source': None,
         'svg': "<svg><text>Member's card</text></svg>"}
    r = rename_in_diagram(d, 'it_card', "Owner's card")
    assert r['svg'] == "<svg><text>Owner's card</text></svg>" and r['plantuml_source'] is None and r['spec'] is None
    assert rename_in_diagram({**d, 'svg': None}, 'it_card', 'Card')['svg'] == ''
    code = 'A:Member\'s card\nB:Member\'s card'
    assert rename_in_diagram({**d, 'plantuml_source': code}, 'it_card', 'Card')['plantuml_source'] == 'A:Card\nB:Card'

def diagram(did, title, elements, **extra):
    return {'id': did, 'title': title, 'version': 1, 'elements': elements, **extra}


def test_naming():
    a = diagram('dg_1', 'Use case', [el('it_lib', 'Librarian', 'actor', 'it_lib'), el('uc', 'Issue book')])
    b = diagram('dg_2', 'Class', [el('it_lib', 'Library staff', 'class', 'it_lib'), el('c2', 'Loan', 'class', 'it_loan')])
    c = diagram('dg_3', 'DFD', [el('x', 'Librarian', 'actor', 'it_lib2'), el('y', 'Loan', 'class', 'it_loan')])
    issues = naming_issues([a, b, c])
    assert [i['model_item_id'] for i in issues] == ['it_lib'], issues  # it_lib2 shares a name but is another item
    names = {n['label']: [d['diagram_id'] for d in n['diagrams']] for n in issues[0]['names']}
    assert names == {'Librarian': ['dg_1'], 'Library staff': ['dg_2']}, names
    assert naming_issues([a, diagram('dg_4', 'Again', [el('q', '  Librarian ', 'actor', 'it_lib')])]) == []  # spacing only


def test_naming_ignores_notation_and_parts():
    # The Hand over false alarms: an operation and its event name, and the states of one object on one diagram.
    seq = diagram('dg_s', 'Sequence', [el('m1', 'cancelOrder(orderId)', 'message', 'it_cancel'),
                                       el('m2', 'changeOrderState(orderId, Preparing)', 'message', 'it_state'),
                                       el('m3', 'placeOrder(items, collectionTime)', 'message', 'it_place')])
    state = diagram('dg_t', 'State', [el('t1', 'cancel order', 'transition', 'it_cancel'),
                                      el('t2', 'start preparation', 'transition', 'it_state'),
                                      el('t3', 'ready', 'transition', 'it_state'),
                                      el('t4', 'place order', 'transition', 'it_place')]
                    + [el(f's{n}', n, 'state', 'it_order') for n in ('Placed', 'Preparing', 'Ready', 'Collected')])
    assert naming_issues([seq, state]) == []
    # A real disagreement is still found, and shown with the label each diagram uses.
    cls = diagram('dg_c', 'Class', [el('c', 'Customer_order', 'class', 'it_order2')])
    uc = diagram('dg_u', 'Use case', [el('a', 'Purchase', 'actor', 'it_order2')])
    assert [n['label'] for n in naming_issues([cls, uc])[0]['names']] == ['Customer_order', 'Purchase']
    # Renaming leaves a diagram that shows the item as several parts alone.
    assert rename_in_diagram({**state, 'spec': None, 'plantuml_source': None, 'svg': ''}, 'it_order', 'Order') is None


def test_rename():
    d = {'elements': [el('it_lib', 'Library staff', 'actor', 'it_lib', ['st_1']), el('uc', 'Issue book', 'use_case')],
         'spec': {'actors': [{'id': 'it_lib', 'name': 'Library staff'}], 'usecases': [{'id': 'uc', 'name': 'Issue book'}]},
         'plantuml_source': '@startuml\nactor "Library staff" as A\nusecase "Issue book" as U\nA --> U\n@enduml',
         'svg': '<svg><text x="1">Library staff</text><text>Issue book</text></svg>'}
    r = rename_in_diagram(d, 'it_lib', 'Librarian')
    assert r['elements'][0]['label'] == 'Librarian' and r['elements'][1]['label'] == 'Issue book'
    assert r['spec']['actors'][0]['name'] == 'Librarian' and r['spec']['usecases'][0]['name'] == 'Issue book'
    assert 'actor "Librarian" as A' in r['plantuml_source'] and 'Library staff' not in r['plantuml_source']
    assert '>Librarian<' in r['svg'] and 'Library staff' not in r['svg'] and r['was'] == ['Library staff']
    assert rename_in_diagram({**d, 'elements': r['elements']}, 'it_lib', 'Librarian') is None  # nothing left to change

    # A short label is not replaced inside a longer one.
    d2 = {'elements': [el('b', 'Book', 'class', 'it_book')], 'spec': {},
          'plantuml_source': 'class "Book"\nclass "Book room"\nBook --> "Book room"', 'svg': '<svg/>'}
    out = rename_in_diagram(d2, 'it_book', 'Title')['plantuml_source']
    assert 'class "Title"' in out and 'class "Book room"' in out, out


if __name__ == '__main__':
    for test in (test_mentions, test_drift, test_naming, test_rename, test_word_endings, test_shape_keeps_only_nodes,
                 test_drift_warnings_in_full, test_drift_ignores_assumptions_even_when_linked,
                 test_drift_checks_every_relationship, test_relationships_are_matched_by_end_names_not_ids,
                 test_naming_skips_unnamed_elements_anywhere, test_rename_details, test_naming_ignores_notation_and_parts):
        test()
    print('traceability logic test passed')
