/** Use case descriptions (Analysis stage): each use case's basic, alternate and exception flows, written by the AI or
 *  by hand, against the mock API; the edge states with the API answers overridden. */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { getDb, projectView, save } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'

const P = 'http://localhost/api/v1/projects/pr_1'
const card = () => document.querySelector<HTMLElement>('li[data-use-case="Issue book"]')!
const flows = () => within(card()).queryAllByRole('textbox', { name: 'Flow' }).map((i) => (i as HTMLInputElement).value)
const job = (status: string, error: string | null = null) => ({
  id: 'job_uc', kind: 'use_case_flows', status, error, progress: { step: 1, total: 2, label: 'Writing' }, created_at: '2026-11-29T00:00:00Z',
})

describe('Use case descriptions', () => {
  it('is a tab of the Analysis stage; with no Use Case diagram it says where to draw one', async () => {
    seedProject({ confirmed: true })
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('tab', { name: 'Use case descriptions' }))
    expect(router.state.location.search).toBe('?view=use-cases')
    expect(await screen.findByText(/No Use Case diagram yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Write all flows/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Next: System design →' })).toHaveAttribute('href', '/projects/pr_1/design')
    await user.click(screen.getByRole('link', { name: 'Draw one in the Analysis model' }))
    expect(await screen.findByRole('heading', { name: 'Analysis model' })).toBeInTheDocument()
  })

  it('writes the flows with AI, then edits, adds and deletes them by hand', async () => {
    seedDiagram()
    getDb().consent['dev@sddg.test'] = { version: '2026-11-16', at: new Date().toISOString() }
    save()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate?view=use-cases')
    await waitFor(() => expect(card()).not.toBeNull())
    expect(within(card()).getByText('Actors: Librarian')).toBeInTheDocument()
    expect(within(card()).getByText('R-001')).toBeInTheDocument()
    expect(within(card()).getByText('No flows yet.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Write all flows with AI' }))
    await waitFor(() => expect(flows()).toHaveLength(2), { timeout: 5000 })
    expect(within(card()).getAllByRole('combobox', { name: 'Flow kind' }).map((s) => (s as HTMLSelectElement).value)).toEqual(['basic', 'exception'])

    // Writing again replaces them, so it asks first; per use case too.
    await user.click(screen.getByRole('button', { name: 'Write all flows with AI' }))
    expect(await screen.findByText(/for every use case and replaces the ones there now/)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText(/replaces the ones there now/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Write all flows with AI' }))
    await user.click(await screen.findByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Write the flows of Issue book with AI' }))
    expect(await screen.findByText(/for Issue book and replaces/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(getDb().jobs.filter((j) => j.kind === 'use_case_flows')).toHaveLength(2))

    // Hand edits, once the second run is done.
    await waitFor(() => expect(getDb().jobs.filter((j) => j.kind === 'use_case_flows').at(-1)!.status).toBe('succeeded'), { timeout: 5000 })
    await screen.findByRole('button', { name: 'Add flow' }, { timeout: 5000 })
    await user.selectOptions(screen.getByLabelText('Kind'), 'alternate')
    await user.type(screen.getByLabelText('New flow for Issue book'), 'The member has an overdue book.')
    await user.click(screen.getByRole('button', { name: 'Add flow' }))
    await waitFor(() => expect(flows()).toContain('The member has an overdue book.'))
    await waitFor(() => expect(within(card()).getAllByRole('textbox', { name: 'Flow' })[0]).toBeEnabled())
    const first = within(card()).getAllByRole('textbox', { name: 'Flow' })[0]
    await user.clear(first)
    await user.type(first, 'The librarian lends the book.')
    await user.selectOptions(within(card()).getAllByRole('combobox', { name: 'Flow kind' })[0], 'basic')
    await user.click(within(card()).getByRole('button', { name: 'Save flow' }))
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1.map((f) => f.text)).toContain('The librarian lends the book.'))
    await user.click(within(card()).getAllByRole('button', { name: 'Delete flow' })[0])
    await waitFor(() => expect(getDb().useCaseFlows!.pr_1).toHaveLength(2))
  })

  it('shows a running job, a failed one, a saved-with-warning edit, refusals, and a use case that cites nothing', async () => {
    seedDiagram()
    const base = { use_cases: [{ name: 'Issue book', actors: [], statement_ids: [], flows: [{ id: 'f1', kind: 'basic', text: 'Lends it.' }] }], job: null, warning: null }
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
    expect(screen.getByText('Actors: none')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Flow' }), ' Fast.')
    await user.click(screen.getByRole('button', { name: 'Save flow' }))
    expect(await screen.findByText(/the draft test cases were not updated: down/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete flow' }))
    expect(await screen.findByText('Not found')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Write all flows with AI' }))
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
    expect(await screen.findByText('Writing the use case flows')).toBeInTheDocument()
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
    await waitFor(() => expect(flows()).toEqual(['Lends it.']))
    expect(screen.queryByRole('button', { name: /Write all flows/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('New flow for Issue book')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Flow' })).toBeDisabled()
  })
})
