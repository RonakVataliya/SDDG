/** Use case descriptions (Analysis stage): use cases listed by actor, the chosen one in the lecture form, written by
 *  the AI or by hand, against the mock API; the edge states with the API answers overridden. */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe as group, expect, it } from 'vitest'
import { getDb, projectView, save } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'
import { describe } from './use-case-descriptions'

const P = 'http://localhost/api/v1/projects/pr_1'
const detail = () => screen.getByRole('article', { name: 'Issue book' })
const texts = () => within(detail()).queryAllByRole('textbox', { name: 'Text' }).map((i) => (i as HTMLInputElement).value)
const job = (status: string, error: string | null = null) => ({
  id: 'job_uc', kind: 'use_case_flows', status, error, progress: { step: 1, total: 2, label: 'Writing' }, created_at: '2026-11-29T00:00:00Z',
})
const flow = (id: string, kind: string, text: string, at_step: number | null = null) => ({ id, kind, text, at_step }) as never

group('describe (the lecture numbering)', () => {
  it('numbers the basic steps and letters the branches per step, alternates first; no step is "*"', () => {
    const d = describe([
      flow('a', 'alternate', 'Card declined.\nAsk for another card.', 2),
      flow('b', 'exception', 'Server down.', 2),
      flow('c', 'alternate', 'Customer leaves.'),
      flow('d', 'basic', 'Insert card.\n\nThe system asks for a PIN.'),
      flow('e', 'precondition', 'ATM has cash.'),
      flow('f', 'postcondition', 'Cash given.'),
    ])
    expect(d.steps).toEqual(['Insert card.', 'The system asks for a PIN.'])
    expect(d.branches.map((b) => [b.label, b.condition, b.steps])).toEqual([
      ['2.a', 'Card declined.', [['2.a.1', 'Ask for another card.']]],
      ['*.a', 'Customer leaves.', []],
      ['2.b', 'Server down.', []],
    ])
    expect([d.pre, d.post]).toEqual([['ATM has cash.'], ['Cash given.']])
    expect(describe([flow('x', 'alternate', ' ')]).branches[0].condition).toBe('')
  })
})

group('Use case descriptions', () => {
  it('is a tab of the Analysis stage; with no Use Case diagram it says where to draw one', async () => {
    seedProject({ confirmed: true })
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('tab', { name: 'Use case descriptions' }))
    expect(router.state.location.search).toBe('?view=use-cases')
    expect(await screen.findByText(/No Use Case diagram yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Write all with AI/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Next: Design →' })).toHaveAttribute('href', '/projects/pr_1/design')
    await user.click(screen.getByRole('link', { name: 'Draw one in the Analysis model' }))
    expect(await screen.findByRole('heading', { name: 'Analysis model' })).toBeInTheDocument()
  })

  it('lists use cases by actor and shows the chosen one: conditions, a two-column basic flow and lettered branches', async () => {
    seedDiagram()
    const base = {
      use_cases: [
        { name: 'Issue book', actors: ['Librarian'], statement_ids: ['st_1'], flows: [
          flow('f1', 'precondition', 'The member is registered.'),
          flow('f2', 'basic', 'The librarian scans the card.\nThe system checks the member.\nThe system lends the book.'),
          flow('f3', 'exception', 'The member owes a fine.\nThe system refuses the loan.', 2),
          flow('f4', 'postcondition', 'The loan is recorded.'),
        ] },
        { name: 'Send reminder', actors: [], statement_ids: [], flows: [flow('f5', 'basic', 'The system emails the member.')] },
        { name: 'Pay fine', actors: [], statement_ids: [], flows: [flow('f6', 'precondition', 'The member owes a fine.')] },
      ],
      job: null, warning: null,
    }
    server.use(http.get(`${P}/use-cases`, () => HttpResponse.json(base)))
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate?view=use-cases')
    const nav = await screen.findByRole('navigation', { name: 'Use cases by actor' })
    expect(within(nav).getByRole('region', { name: 'Librarian' })).toHaveTextContent('Issue book')
    expect(within(nav).getByRole('region', { name: 'No actor' })).toHaveTextContent('Send reminder')
    expect(within(nav).getByRole('button', { name: 'Issue book' })).toHaveAttribute('aria-current', 'true')

    const rows = within(within(detail()).getByRole('region', { name: 'Basic flow' })).getAllByRole('row')
    expect(rows[0]).toHaveTextContent('Librarian actionsSystem responses')
    expect(within(rows[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['1.The librarian scans the card.', ''])
    expect(within(rows[2]).getAllByRole('cell')[1]).toHaveTextContent('2.The system checks the member.(The member owes a fine: see exception 2.a)')
    expect(within(detail()).getByRole('region', { name: 'Exception flows' })).toHaveTextContent('2.aThe member owes a fine.2.a.1The system refuses the loan.')
    expect(within(detail()).getByRole('region', { name: 'Alternate flows' })).toHaveTextContent('None')
    expect(within(detail()).getByRole('region', { name: 'Preconditions' })).toHaveTextContent('The member is registered.')
    expect(within(detail()).getByRole('region', { name: 'Postconditions' })).toHaveTextContent('The loan is recorded.')

    expect(within(nav).getByRole('button', { name: /^Issue book/ })).not.toHaveTextContent('old form')
    await user.click(within(nav).getByRole('button', { name: 'Send reminderold form' }))
    expect(router.state.location.search).toBe('?view=use-cases&uc=Send+reminder')
    const other = screen.getByRole('article', { name: 'Send reminder' })
    expect(within(other).getByText('Actors: none')).toBeInTheDocument()
    // Written before conditions and numbered steps existed: it says so, and how to get them.
    expect(within(other).getByText('Written in the earlier one-sentence form')).toBeInTheDocument()
    expect(within(other).getByText(/Write it with AI again to get them\.$/)).toBeInTheDocument()
    expect(within(other).getByRole('region', { name: 'Preconditions' })).toHaveTextContent('None')
    expect(within(other).getByRole('columnheader', { name: 'Actor actions' })).toBeInTheDocument()

    // Only a precondition so far: no basic flow, so a new part starts as one, with no step to pick.
    await user.click(within(nav).getByRole('button', { name: 'Pay fine' }))
    const fine = screen.getByRole('article', { name: 'Pay fine' })
    expect(within(fine).getByRole('region', { name: 'Basic flow' })).toHaveTextContent('None')
    await user.click(within(fine).getByRole('button', { name: 'Edit' }))
    expect(within(fine).getByLabelText('Kind', { selector: '#new-kind-Pay-fine' })).toHaveValue('basic')
    expect(within(fine).queryByLabelText('Starts at step')).not.toBeInTheDocument()
    let sent: unknown
    server.use(http.post(`${P}/use-cases/flows`, async ({ request }) => ((sent = await request.json()), HttpResponse.json(base, { status: 201 }))))
    await user.type(within(fine).getByLabelText('New part of Pay fine'), 'The member pays.')
    await user.click(within(fine).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(sent).toEqual({ use_case: 'Pay fine', kind: 'basic', text: 'The member pays.', at_step: null }))
  })

  it('writes the descriptions with AI, then edits, adds and deletes parts by hand', async () => {
    seedDiagram()
    getDb().consent['dev@sddg.test'] = { version: '2026-11-16', at: new Date().toISOString() }
    save()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate?view=use-cases')
    await waitFor(() => expect(detail()).toBeInTheDocument())
    expect(within(detail()).getByText('Actors: Librarian')).toBeInTheDocument()
    expect(await within(detail()).findByText('R-001')).toBeInTheDocument()
    expect(within(detail()).getByText('No description yet. Write it with AI or by hand.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Issue book/ })).toHaveTextContent('empty')

    await user.click(screen.getByRole('button', { name: 'Write all with AI' }))
    await waitFor(() => expect(within(detail()).getByRole('region', { name: 'Exception flows' })).toHaveTextContent('4.a'), { timeout: 5000 })

    // Writing again replaces them, so it asks first; per use case too.
    await user.click(screen.getByRole('button', { name: 'Write all with AI' }))
    expect(await screen.findByText(/for every use case and replaces the ones there now/)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText(/replaces the ones there now/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Write all with AI' }))
    await user.click(await screen.findByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Write the description of Issue book with AI' }))
    expect(await screen.findByText(/for Issue book and replaces/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(getDb().jobs.filter((j) => j.kind === 'use_case_flows')).toHaveLength(2))
    await waitFor(() => expect(getDb().jobs.filter((j) => j.kind === 'use_case_flows').at(-1)!.status).toBe('succeeded'), { timeout: 5000 })

    // Hand edits.
    await user.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(texts()).toHaveLength(5))
    expect(screen.getByLabelText('Kind', { selector: '#new-kind-Issue-book' })).toHaveValue('alternate') // a basic flow exists, so a new part is an alternate
    await user.selectOptions(screen.getByLabelText('Starts at step', { selector: '#new-at-Issue-book' }), '2')
    await user.type(screen.getByLabelText('New part of Issue book'), 'The book is reserved.{Enter}The system says who reserved it.')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1.find((f) => f.text.startsWith('The book is reserved.'))?.at_step).toBe(2))
    await waitFor(() => expect(within(detail()).getByRole('region', { name: 'Alternate flows' })).toHaveTextContent('2.aThe book is reserved.'))

    // A precondition is one line; moving a branch to "any step"; turning it into a precondition drops its step.
    await waitFor(() => expect(within(detail()).getAllByRole('textbox', { name: 'Text' })[0]).toBeEnabled())
    const pre = within(detail()).getAllByRole('textbox', { name: 'Text' })[0]
    expect(pre.tagName).toBe('INPUT')
    await user.clear(pre)
    await user.type(pre, 'The librarian is logged in.')
    await user.click(within(detail()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1.map((f) => f.text)).toContain('The librarian is logged in.'))
    await waitFor(() => expect(screen.getByLabelText('Starts at step', { selector: `#at-${getDb().useCaseFlows!.pr_1.find((f) => f.text.startsWith('The book'))!.id}` })).toBeEnabled())
    const reserved = getDb().useCaseFlows!.pr_1.find((f) => f.text.startsWith('The book'))!
    await user.selectOptions(screen.getByLabelText('Starts at step', { selector: `#at-${reserved.id}` }), '')
    await user.click(within(detail()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1.find((f) => f.id === reserved.id)!.at_step).toBeNull())
    const kinds = () => within(detail()).getAllByRole('combobox', { name: 'Kind' })
    await waitFor(() => expect(kinds()[0]).toBeEnabled())
    await user.selectOptions(kinds().at(-3)!, 'exception') // the exception row (the add form's Kind is last) stays one
    expect(within(detail()).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    await user.click(within(detail()).getAllByRole('button', { name: 'Delete' })[0])
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1).toHaveLength(5))
  })

  it('shows a running job, a failed one, a saved-with-warning edit and refusals', async () => {
    seedDiagram()
    const base = { use_cases: [{ name: 'Issue book', actors: [], statement_ids: [], flows: [flow('f1', 'basic', 'Lends it.')] }], job: null, warning: null }
    server.use(
      http.get(`${P}/use-cases`, () => HttpResponse.json({ ...base, job: job('failed', 'Writing the flows failed: AI busy') })),
      http.get('http://localhost/api/v1/jobs/job_uc', () => HttpResponse.json(job('failed', 'Writing the flows failed: AI busy'))),
      http.patch(`${P}/use-cases/flows/f1`, () => HttpResponse.json({ ...base, warning: 'The flow is saved, but the draft test cases were not updated: down' })),
      http.delete(`${P}/use-cases/flows/f1`, () => HttpResponse.json({ detail: 'Not found' }, { status: 404 })),
      http.post(`${P}/use-cases/flow-jobs`, () => HttpResponse.json({ detail: 'Test generation is already running.' }, { status: 409 })),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate?view=use-cases')
    expect(await screen.findByText('Writing the flows failed: AI busy')).toBeInTheDocument()
    expect(screen.getByText('Cites no requirement: its flows get no test case')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit' }))
    await user.type(screen.getByRole('textbox', { name: 'Text' }), ' Fast.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/the draft test cases were not updated: down/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Not found')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Write all with AI' }))
    await user.click(await screen.findByRole('button', { name: 'Replace' }))
    expect(await screen.findByText('Test generation is already running.')).toBeInTheDocument()
  })

  it('shows the job while it runs, and that the list could not load', async () => {
    seedDiagram()
    server.use(
      http.get(`${P}/use-cases`, () => HttpResponse.json({ use_cases: [], job: job('running'), warning: null })),
      http.get('http://localhost/api/v1/jobs/job_uc', () => HttpResponse.json(job('running'))),
    )
    const first = renderApp('/projects/pr_1/generate?view=use-cases')
    expect(await screen.findByText('Writing the use case descriptions')).toBeInTheDocument()
    first.unmount()
    server.use(http.get(`${P}/use-cases`, () => HttpResponse.json({ detail: 'Use cases offline.' }, { status: 500 })))
    renderApp('/projects/pr_1/generate?view=use-cases')
    expect(await screen.findByText("Couldn't load the use cases")).toBeInTheDocument()
  })

  it('is read-only for a Viewer', async () => {
    seedDiagram()
    server.use(http.get('*/projects/:project_id', () => HttpResponse.json({ ...projectView(getDb().projects[0]), role: 'viewer', is_owner: false })))
    getDb().useCaseFlows = { pr_1: [{ id: 'f1', use_case: 'Issue book', kind: 'basic', text: 'Lends it.' }] }
    save()
    renderApp('/projects/pr_1/generate?view=use-cases')
    await waitFor(() => expect(within(detail()).getByRole('region', { name: 'Basic flow' })).toHaveTextContent('1.Lends it.'))
    expect(screen.getByText(/Write it with AI again to get them \(an Editor can\)\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Write all/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })
})
