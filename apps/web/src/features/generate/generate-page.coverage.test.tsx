/** White-box tests for the Choose diagrams step: the picker, the extraction plan, starting a run and the run view. */
import { configure, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Job, Project } from '@/api/client'
import { getDb, save } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const AT = '2026-11-01T10:00:00.000Z'

const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_g', kind: 'generation', status: 'running', progress: { step: 1, total: 4, label: 'Extracting building blocks' },
  diagram_types: ['use_case', 'class', 'activity'], diagram_ids: [], created_at: AT, started_at: AT, finished_at: null, error: null, ...over,
})
const jobIs = (j: Job) => server.use(http.get(`${API}/jobs/:id`, () => HttpResponse.json(j)))
const project = (over: Partial<Project> = {}): Project => ({
  id: 'pr_1', name: 'Library system', role: 'owner', is_owner: true, archived_at: null, archived_by: null, client_name: null,
  contact_email: null, created_at: AT, updated_at: AT, statement_count: 1, item_count: 0, extraction: null, confirmed: true,
  confirmed_at: null, diagram_count: 0, extracted_nodes: [], ...over,
})
const projectIs = (over: Partial<Project>) => server.use(http.get(`${API}/projects/pr_1`, () => HttpResponse.json(project(over))))
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const box = (label: string) => screen.getByRole('checkbox', { name: new RegExp(`^${label}`) })
const plan = () => screen.getByText('The AI will extract').parentElement!

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => sessionStorage.clear())

describe('GeneratePage: picking', () => {
  it('asks to confirm the requirements first', async () => {
    seedProject()
    renderApp('/projects/pr_1/generate')
    expect(await screen.findByText('Confirm the requirements first')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to Review' })).toHaveAttribute('href', '/projects/pr_1/review')
  })

  it('reuses what is already extracted and updates the plan and button as types are picked', async () => {
    seedProject({ confirmed: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate')
    expect(await screen.findByText('Nothing new; everything needed is already extracted.')).toBeInTheDocument()
    expect(within(plan()).getAllByTitle('Already extracted; reused')).toHaveLength(3)
    expect(screen.getByText(/Crossed-out ones are skipped/)).toBeInTheDocument()
    expect(screen.getByText(/· confirmed /)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Extract & draw Use Case diagram/ })).toBeEnabled()
    expect(screen.getByText('Diagrams you generate will appear here.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Check the extracted items/ })).toHaveAttribute('href', '/projects/pr_1/items')

    await user.click(box('Class'))
    expect(screen.getByRole('button', { name: /Extract & draw 2 diagrams/ })).toBeInTheDocument()
    expect(within(plan()).getByText('entities')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing new/)).not.toBeInTheDocument()

    await user.click(box('Use Case'))
    await user.click(box('Class'))
    expect(screen.getByText('Nothing selected yet.')).toBeInTheDocument()
    expect(screen.queryByText(/Crossed-out ones are skipped/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Extract & draw 0 diagrams/ })).toBeDisabled()

    // The analysis model is grouped as Lecture 24 has it; "Select all" covers the tab's own diagrams only.
    expect(within(screen.getByRole('group', { name: /Dynamic model/ })).getAllByRole('checkbox')).toHaveLength(3)
    await user.click(screen.getByRole('button', { name: /Select all 5/ }))
    expect(box('Sequence')).toBeChecked()
    expect(screen.getByRole('button', { name: /Extract & draw 5 diagrams/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Clear these/ }))
    expect(box('Use Case')).not.toBeChecked()

    // Extra diagrams sit on their own tab, outside the course workflow, and add to the same selection.
    await user.click(screen.getByRole('tab', { name: 'Extra diagrams' }))
    expect(screen.getByRole('heading', { name: 'Extra diagrams' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Use Case/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Select all 2/ }))
    expect(box('Data Flow')).toBeChecked()
    expect(box('Component')).toBeChecked()
    expect(screen.getByRole('button', { name: /Extract & draw 2 diagrams/ })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Analysis model' }))
    expect(screen.getByRole('heading', { name: 'Analysis model' })).toBeInTheDocument()
  })

  it('lists existing diagrams as generated, edited, from Design or out of date, and leaves out a missing confirmation time', async () => {
    seedDiagram()
    const db = getDb()
    db.diagrams.push(
      { ...db.diagrams[0], id: 'dg_2', parent_id: 'dg_1', instruction: 'Add a Member actor', out_of_date_at: new Date(Date.now() + 60_000).toISOString() },
      { ...db.diagrams[0], id: 'dg_p', type: 'package', title: 'Packages' },
    )
    save()
    projectIs({ item_count: 0, diagram_count: 3, extracted_nodes: [] })
    renderApp('/projects/pr_1/generate')
    const list = await screen.findByRole('list', { name: 'Your diagrams' })
    expect(within(list).getByText(/Edited: “Add a Member actor”/)).toBeInTheDocument()
    expect(within(list).getByText(/From System design/)).toBeInTheDocument()
    expect(within(list).getByText(/^Generated/)).toBeInTheDocument()
    expect(within(list).getByText('Out of date')).toBeInTheDocument()
    expect(screen.queryByText(/· confirmed /)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Check the extracted items/ })).not.toBeInTheDocument()
    expect(within(plan()).getByText('actors')).toBeInTheDocument()
  })

  it('does not let a Viewer start a run', async () => {
    seedProject({ confirmed: true })
    projectIs({ role: 'viewer', is_owner: false })
    renderApp('/projects/pr_1/generate')
    expect(await screen.findByRole('button', { name: /Extract & draw/ })).toBeDisabled()
  })
})

describe('GeneratePage: starting', () => {
  it('confirms the locked selection, can go back, then starts and remembers the run', async () => {
    seedProject({ confirmed: true })
    const gate = deferred()
    let sent: unknown
    server.use(http.post(`${API}/projects/pr_1/generations`, async ({ request }) => {
      sent = await request.json()
      await gate.promise
      return HttpResponse.json(job({ id: 'job_new', status: 'queued', queue_position: null, diagram_types: ['use_case', 'class'] }), { status: 202 })
    }))
    jobIs(job({ id: 'job_new', status: 'queued', queue_position: null, diagram_types: ['use_case', 'class'] }))
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('checkbox', { name: /^Class/ }))
    await user.click(screen.getByRole('button', { name: /Extract & draw 2 diagrams/ }))
    let dialog = await screen.findByRole('dialog', { name: 'Generate these diagrams?' })
    expect(within(dialog).getByText('Class')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /Extract & draw 2 diagrams/ }))
    dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Start generating' }))
    await waitFor(() => expect(sent).toEqual({ diagram_types: ['use_case', 'class'] }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Extract & draw/ })).toBeDisabled()) // pending
    gate.resolve()
    await waitFor(() => expect(router.state.location.search).toBe('?job=job_new'))
    expect(sessionStorage.getItem('sddg.generation.pr_1')).toBe('job_new')
    expect(await screen.findAllByText('Queued')).not.toHaveLength(0)
  })

  it('shows why a run could not start', async () => {
    seedProject({ confirmed: true })
    server.use(http.post(`${API}/projects/pr_1/generations`, () => HttpResponse.json({ detail: 'Only the Use Case diagram is available.' }, { status: 422 })))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('button', { name: /Extract & draw/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start generating' }))
    expect(await screen.findByText("Couldn't start generation")).toBeInTheDocument()
    expect(screen.getByText('Only the Use Case diagram is available.')).toBeInTheDocument()
  })

  it('asks for consent when the server requires it and starts once the user agrees', async () => {
    seedProject({ confirmed: true })
    let calls = 0
    server.use(http.post(`${API}/projects/pr_1/generations`, () => {
      calls++
      return calls === 1
        ? HttpResponse.json({ detail: 'Agree first.', code: 'consent_required' }, { status: 403 })
        : HttpResponse.json(job({ id: 'job_c', status: 'queued', queue_position: 3 }), { status: 202 })
    }))
    jobIs(job({ id: 'job_c', status: 'queued', queue_position: 3 }))
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('button', { name: /Extract & draw/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start generating' }))
    const consent = await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })
    expect(screen.queryByText("Couldn't start generation")).not.toBeInTheDocument()
    await user.click(within(consent).getByRole('checkbox'))
    await user.click(within(consent).getByRole('button', { name: 'Agree and extract' }))
    await waitFor(() => expect(router.state.location.search).toBe('?job=job_c'))
    expect((await screen.findAllByText('Queued, position 3')).length).toBeGreaterThan(0)
  })

  it('stays on the picker when the retried request fails too', async () => {
    seedProject({ confirmed: true })
    let calls = 0
    server.use(http.post(`${API}/projects/pr_1/generations`, () => {
      calls++
      return calls === 1
        ? HttpResponse.json({ detail: 'Agree first.', code: 'consent_required' }, { status: 403 })
        : HttpResponse.json({ detail: 'The AI is busy.' }, { status: 500 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/generate')
    await user.click(await screen.findByRole('button', { name: /Extract & draw/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start generating' }))
    const consent = await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })
    await user.click(within(consent).getByRole('checkbox'))
    await user.click(within(consent).getByRole('button', { name: 'Agree and extract' }))
    expect(await screen.findByText('The AI is busy.')).toBeInTheDocument()
    expect(calls).toBe(2)
  })

  it('comes back to a run still going after leaving the page', async () => {
    seedProject({ confirmed: true })
    sessionStorage.setItem('sddg.generation.pr_1', 'job_g')
    jobIs(job())
    const { router } = renderApp('/projects/pr_1/generate')
    await waitFor(() => expect(router.state.location.search).toBe('?job=job_g'))
    expect(await screen.findByText('Extracting building blocks')).toBeInTheDocument()
  })
})

describe('GeneratePage: run view', () => {
  it('shows the loader for a run that is not loaded yet, even before confirmation', async () => {
    seedProject()
    const gate = deferred()
    server.use(http.get(`${API}/jobs/:id`, async () => {
      await gate.promise
      return HttpResponse.json(job({ status: 'queued', queue_position: null }))
    }))
    renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByText('Loading run…')).toBeInTheDocument()
    gate.resolve()
    expect((await screen.findAllByText('Queued')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: /Review extracted items/ })).not.toBeInTheDocument()
  })

  it('waits for building blocks while extracting', async () => {
    seedProject({ confirmed: true })
    jobIs(job({ status: 'running', progress: { step: 1, total: 4, label: 'Extracting building blocks' } }))
    renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByRole('heading', { name: 'Extracting building blocks' })).toBeInTheDocument()
    expect(screen.getAllByText('Waiting for building blocks')).toHaveLength(3)
    expect(screen.queryByRole('link', { name: /Review extracted items/ })).not.toBeInTheDocument()
  })

  it('shows each diagram as ready, drawing or waiting while it draws', async () => {
    seedProject({ confirmed: true })
    jobIs(job({ status: 'waiting', progress: { step: 3, total: 4, label: 'Generating Class' }, diagram_ids: ['dg_9'] }))
    renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByRole('heading', { name: 'Drawing your diagrams' })).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/projects/pr_1/diagrams/dg_9')
    expect(screen.getByText('Drawing…')).toBeInTheDocument()
    expect(screen.getByLabelText('Drawing')).toBeInTheDocument()
    expect(screen.getByText('Waiting')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Review extracted items (optional)' })).toHaveAttribute('href', '/projects/pr_1/items')
  })

  it('marks the diagram that failed and the ones not drawn, and lets the user choose again', async () => {
    seedProject({ confirmed: true })
    jobIs(job({ status: 'failed', error: 'Kroki could not render the Class diagram.', diagram_ids: ['dg_9'] }))
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByRole('heading', { name: 'This run stopped' })).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Not drawn')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose again' }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(await screen.findByRole('heading', { name: 'Analysis model' })).toBeInTheDocument()
  })

  it('treats a failed run with no error text as not drawn, and forgets the remembered run', async () => {
    seedProject({ confirmed: true })
    sessionStorage.setItem('sddg.generation.pr_1', 'job_g')
    jobIs(job({ status: 'failed', error: null, diagram_types: ['use_case'] }))
    renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByText('Not drawn')).toBeInTheDocument()
    await waitFor(() => expect(sessionStorage.getItem('sddg.generation.pr_1')).toBeNull())
  })

  it('opens the first diagram when the run succeeds', async () => {
    seedProject({ confirmed: true })
    jobIs(job({ status: 'succeeded', diagram_ids: ['dg_1', 'dg_2'], diagram_types: ['use_case', 'class'] }))
    const { router } = renderApp('/projects/pr_1/generate?job=job_g')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_1'))
  })

  it('stays on the run when it succeeds without diagrams or types', async () => {
    seedProject({ confirmed: true })
    jobIs(job({ status: 'succeeded', diagram_ids: undefined, diagram_types: undefined, progress: { step: 1, total: 1, label: 'Done' } }))
    const { router } = renderApp('/projects/pr_1/generate?job=job_g')
    expect(await screen.findByRole('heading', { name: 'Drawing your diagrams' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/pr_1/generate')
    const section = screen.getByRole('heading', { name: 'Diagrams' }).parentElement!
    expect(within(section).queryByRole('listitem')).not.toBeInTheDocument()
  })
})
