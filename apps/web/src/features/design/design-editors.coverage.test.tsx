/**
 * The Design step's section editors on their own (goals and subsystem decomposition) and the page shell's loading,
 * error, unknown-section and failed-draft states, with the API answered from in-test data.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState, type ComponentType } from 'react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DesignSection, Job, Project, RequirementStatement } from '@/api/client'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { DecompositionEditor } from './decomposition-editor'
import { DesignPage, type EditorProps } from './design-page'
import { GoalsEditor } from './goals-editor'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const P = `${API}/projects/pr_1`
const AT = '2026-11-04T10:00:00.000Z'
const src = { document: 'Pasted text', page: null, paragraph: 1 }
const REQS: RequirementStatement[] = [
  { id: 'st_1', ref: 'R-001', text: 'Members borrow books.', label: null, source: src },
  { id: 'st_2', ref: 'R-002', text: 'Search answers in 2 s.', label: null, source: src },
]
const project: Project = {
  id: 'pr_1', name: 'Library', role: 'owner', is_owner: true, archived_at: null, archived_by: null, client_name: null,
  contact_email: null, created_at: AT, updated_at: AT, statement_count: 2, item_count: 0, extraction: null, confirmed: true,
  diagram_count: 0, extracted_nodes: [],
}

function harness(element: React.ReactNode, path = '/projects/pr_1/design') {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  const router = createMemoryRouter(
    [{ path: '/projects/:projectId', element: <Outlet context={{ project }} />, children: [{ path: 'design', element }] }],
    { initialEntries: [path] },
  )
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } })
  const view = render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>)
  return { ...view, router, user: userEvent.setup() }
}

/** An editor whose content lives in state, like the section panel's draft; the last change is exposed for asserts. */
function Controlled({ Editor, initial, props, onChange }: { Editor: ComponentType<EditorProps>; initial: Record<string, unknown>; props?: Partial<EditorProps>; onChange?: (c: Record<string, unknown>) => void }) {
  const [content, setContent] = useState(initial)
  return (
    <Editor content={content} derived={null} dirty={false} disabled={false} confirmed={false} requirements={REQS}
      {...props}
      onChange={(c) => {
        setContent(c)
        onChange?.(c)
      }}
    />
  )
}

const itemsAre = (names: string[] | 'pending') =>
  server.use(http.get(`${P}/items`, () =>
    names === 'pending'
      ? new Promise<Response>(() => {})
      : HttpResponse.json({ items: names.map((n, i) => ({ id: `it_${i}`, category: 'entity', name: n, description: null, origin: 'system-extracted', qualifiers: [], statement_ids: [] })), total: names.length, page: 1, page_size: 200, counts: { entity: names.length } }),
  ))

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => vi.restoreAllMocks())

describe('GoalsEditor', () => {
  it('moves a goal down, edits its reason, and opens, uses and closes its requirement list', async () => {
    const changes: Record<string, unknown>[] = []
    const { user } = harness(
      <Controlled Editor={GoalsEditor} onChange={(c) => changes.push(c)} initial={{ goals: [
        { name: 'Reliability', reason: '', statement_ids: ['st_1', 'st_gone'] },
        { name: 'Efficiency', reason: '', statement_ids: [] },
      ] }} />,
    )
    expect(await screen.findByText('Deleted requirement')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Move Reliability down' }))
    expect([...document.querySelectorAll<HTMLElement>('li[data-goal]')].map((li) => li.dataset.goal)).toEqual(['Efficiency', 'Reliability'])
    await user.type(screen.getByLabelText('Reason for Reliability'), 'Loans must not get lost')
    await user.click(screen.getByRole('button', { name: 'Requirements for Reliability' }))
    await user.click(screen.getByRole('checkbox', { name: 'Reliability cites R-001' }))
    await user.click(screen.getByRole('checkbox', { name: 'Reliability cites R-002' }))
    expect(changes.at(-1)).toEqual({ goals: [
      { name: 'Efficiency', reason: '', statement_ids: [] },
      { name: 'Reliability', reason: 'Loans must not get lost', statement_ids: ['st_gone', 'st_2'] },
    ], trade_offs: [] })
    await user.click(screen.getByRole('button', { name: 'Requirements for Reliability' }))
    expect(screen.queryByRole('checkbox', { name: 'Reliability cites R-001' })).not.toBeInTheDocument()
  })
})

type Sub = {
  id: string; name: string; description: string; layer: number; services: { name: string; operations: string[] }[]
  classes: string[]; depends_on: string[]; statement_ids: string[]
}
const sub = (over: Partial<Sub> & { id: string; name: string }): Sub => ({
  description: '', layer: 1, services: [], classes: [], depends_on: [], statement_ids: [], ...over,
})

describe('DecompositionEditor', () => {
  it('adds subsystems with unique ids, including names with no letters, and switches architecture', async () => {
    itemsAre([])
    const changes: Record<string, unknown>[] = []
    const { user } = harness(<Controlled Editor={DecompositionEditor} onChange={(c) => changes.push(c)} initial={{ architecture: 'closed', subsystems: [] }} />)
    expect(await screen.findByText(/No subsystems yet/)).toBeInTheDocument()
    const name = screen.getByLabelText('New subsystem name')
    const add = screen.getByRole('button', { name: /Add subsystem/ })
    expect(add).toBeDisabled()
    for (const n of ['API', 'api!', '***']) {
      await user.type(name, n)
      await user.click(add)
    }
    await user.type(name, 'API')
    expect(add).toBeDisabled() // that name is taken
    await user.click(screen.getByRole('radio', { name: /Open/ }))
    const last = changes.at(-1) as { architecture: string; subsystems: { id: string }[] }
    expect(last.architecture).toBe('open')
    expect(last.subsystems.map((s) => s.id)).toEqual(['api', 'api-2', 'subsystem'])
    expect(await screen.findAllByText(/No classes were extracted for this project/)).toHaveLength(3)
  })

  it('edits a subsystem: layers, name, description, services, classes, dependencies and requirements', async () => {
    itemsAre(['Book', 'Loan', 'Member', 'Book'])
    const changes: { subsystems: Sub[] }[] = []
    const { user } = harness(
      <Controlled Editor={DecompositionEditor} onChange={(c) => changes.push(c as never)} initial={{ architecture: 'closed', subsystems: [
        sub({ id: 'ui', name: 'UI', statement_ids: ['st_1', 'st_gone'], services: [{ name: 'Screens', operations: ['show'] }] }),
        sub({ id: 'logic', name: 'Logic', layer: 2, classes: ['Loan'], depends_on: ['ui'] }),
      ] }} />,
    )
    const top = await screen.findByRole('region', { name: 'Layer 1 (top)' })
    expect(screen.getByRole('region', { name: 'Layer 2' })).toBeInTheDocument()
    expect(within(top).getByText('Deleted requirement')).toBeInTheDocument()
    expect(screen.getByText('Cites no requirement yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move UI to the layer above' })).toBeDisabled()
    // Loan belongs to Logic, so UI is not offered it.
    expect(await screen.findByRole('checkbox', { name: 'UI owns Book' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'UI owns Loan' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Logic owns Loan' })).toBeChecked()

    await user.click(screen.getByRole('checkbox', { name: 'UI owns Book' }))
    await user.click(screen.getByRole('checkbox', { name: 'Logic owns Loan' }))
    await user.click(screen.getByRole('checkbox', { name: 'UI depends on Logic' }))
    await user.click(screen.getByRole('checkbox', { name: 'Logic depends on UI' }))
    await user.type(screen.getByLabelText('Description', { selector: '#sub-description-ui' }), 'Pages')
    await user.click(within(top).getByRole('button', { name: /Add service/ }))
    await user.type(screen.getByLabelText('Service name', { selector: '#sub-service-ui-1' }), 'Forms')
    const ops = screen.getByLabelText('Operations, one per line', { selector: '#sub-ops-ui-0' })
    await user.type(ops, '{Enter}{Enter}hide')
    await user.click(screen.getByRole('button', { name: 'Remove service Screens' }))
    await user.click(within(top).getByRole('button', { name: 'Requirements for UI' }))
    await user.click(screen.getByRole('checkbox', { name: 'UI cites R-002' }))
    await user.click(screen.getByRole('checkbox', { name: 'UI cites R-001' }))
    await user.click(within(top).getByRole('button', { name: 'Requirements for UI' }))
    expect(screen.queryByRole('checkbox', { name: 'UI cites R-002' })).not.toBeInTheDocument()

    const ui = changes.at(-1)!.subsystems.find((s) => s.id === 'ui')!
    expect(ui).toMatchObject({
      description: 'Pages', classes: ['Book'], depends_on: ['logic'], statement_ids: ['st_gone', 'st_2'],
      services: [{ name: 'Forms', operations: [] }],
    })
    const logic = changes.at(-1)!.subsystems.find((s) => s.id === 'logic')!
    expect(logic).toMatchObject({ classes: [], depends_on: [] })

    await user.click(screen.getByRole('button', { name: 'Move Logic to the layer above' }))
    expect(screen.queryByRole('region', { name: 'Layer 2' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Move UI to the layer below' }))
    expect(screen.getByRole('region', { name: 'Layer 2' })).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Name', { selector: '#sub-name-ui' }))
    expect(screen.getByText('Unnamed subsystem')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove Logic' }))
    expect(changes.at(-1)!.subsystems).toHaveLength(1)
    expect(changes.at(-1)!.subsystems[0].depends_on).toEqual([])
  })

  it('keeps blank operation lines only at the end while typing', async () => {
    itemsAre([])
    const changes: { subsystems: Sub[] }[] = []
    const { user } = harness(
      <Controlled Editor={DecompositionEditor} onChange={(c) => changes.push(c as never)} initial={{ architecture: 'closed', subsystems: [
        sub({ id: 'ui', name: 'UI', services: [{ name: 'Screens', operations: ['show', 'hide'] }] }),
      ] }} />,
    )
    const ops = await screen.findByLabelText('Operations, one per line')
    fireEvent.change(ops, { target: { value: 'show\n\n  \nhide\n' } })
    expect(changes.at(-1)!.subsystems[0].services[0].operations).toEqual(['show', 'hide', ''])
    await user.type(ops, 'list')
    expect(changes.at(-1)!.subsystems[0].services[0].operations).toEqual(['show', 'hide', 'list'])
  })

  it('shows the saved cohesion and coupling with warnings, notes unsaved changes, and offers no classes while loading', async () => {
    itemsAre('pending')
    const derived = {
      layers: [], package_diagram: '', cohesion: null,
      subsystems: [{ id: 'ui', cohesion: 0.5, coupling: 1 }, { id: 'old', cohesion: null, coupling: 0 }],
      warnings: [
        { code: 'upward_dependency', message: 'UI depends on a layer above it.', subsystem_ids: ['ui'] },
        { code: 'too_many_layers', message: 'Use at most 6 layers.', subsystem_ids: [] },
      ],
    }
    harness(<Controlled Editor={DecompositionEditor} props={{ derived, dirty: true }} initial={{ architecture: 'open', subsystems: [sub({ id: 'ui', name: 'UI' })] }} />)
    const scores = await screen.findByRole('region', { name: 'Cohesion and coupling' })
    expect(within(scores).getByText(/reflect the last saved version/)).toBeInTheDocument()
    expect(within(scores).getByText('Overall cohesion').textContent).toContain('—')
    expect(within(scores).getByRole('rowheader', { name: 'old' })).toBeInTheDocument()
    expect(within(scores).getByRole('rowheader', { name: 'UI' })).toBeInTheDocument()
    expect(screen.getAllByText('UI depends on a layer above it.')).toHaveLength(2) // on the card and in the hints
    expect(within(screen.getByRole('region', { name: 'Hints' })).getByText('Use at most 6 layers.')).toBeInTheDocument()
    expect(screen.queryByText(/No classes were extracted/)).not.toBeInTheDocument()
    expect(screen.queryByText('Classes it owns')).not.toBeInTheDocument()
    expect(screen.getByText(/drawn when you confirm this section/)).toBeInTheDocument()
  })

  it('shows saved scores without warnings, and is read-only when disabled', async () => {
    itemsAre([])
    const derived = { layers: [], package_diagram: '', cohesion: 0.75, subsystems: [], warnings: [] }
    harness(<Controlled Editor={DecompositionEditor} props={{ derived, disabled: true }} initial={{ architecture: 'closed', subsystems: [sub({ id: 'ui', name: 'UI' })] }} />)
    const scores = await screen.findByRole('region', { name: 'Cohesion and coupling' })
    expect(within(scores).getByText('0.75')).toBeInTheDocument()
    expect(within(scores).queryByText(/reflect the last saved version/)).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Hints' })).queryByRole('list')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('New subsystem name')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove UI' })).toBeDisabled()
  })

  describe('package diagram', () => {
    const diagram = (id: string, created_at: string) => ({ id, type: 'package', title: `Packages ${id}`, created_at, parent_id: null, instruction: null, out_of_date: false })
    const confirmedEditor = () =>
      harness(<Controlled Editor={DecompositionEditor} props={{ confirmed: true }} initial={{ architecture: 'closed', subsystems: [] }} />)

    it('shows a spinner while the diagrams load', async () => {
      itemsAre([])
      server.use(http.get(`${P}/diagrams`, () => new Promise<Response>(() => {})))
      confirmedEditor()
      expect(await screen.findByLabelText('Loading the diagram')).toBeInTheDocument()
    })

    it('shows nothing when no package diagram exists', async () => {
      itemsAre([])
      server.use(http.get(`${P}/diagrams`, () => HttpResponse.json([{ ...diagram('dg_u', AT), type: 'use_case' }])))
      confirmedEditor()
      const box = await screen.findByRole('region', { name: 'Package diagram' })
      await waitFor(() => expect(within(box).queryByLabelText('Loading the package diagram')).not.toBeInTheDocument())
      expect(within(box).queryByRole('img')).not.toBeInTheDocument()
    })

    it('shows the newest package diagram image with a link to the viewer, and frees the image on unmount', async () => {
      itemsAre([])
      server.use(
        http.get(`${P}/diagrams`, () => HttpResponse.json([diagram('dg_old', '2026-11-01T00:00:00Z'), diagram('dg_new', '2026-11-05T00:00:00Z'), diagram('dg_mid', '2026-11-03T00:00:00Z')])),
        http.get(`${API}/diagrams/:id/export`, () => new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })),
      )
      URL.createObjectURL = vi.fn(() => 'blob:pkg')
      URL.revokeObjectURL = vi.fn()
      const view = confirmedEditor()
      expect(await screen.findByRole('img', { name: 'Packages dg_new' })).toHaveAttribute('src', 'blob:pkg')
      expect(screen.getByRole('link', { name: 'Open in the viewer' })).toHaveAttribute('href', '/projects/pr_1/diagrams/dg_new')
      view.unmount()
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pkg')
    })

    it('says when the image cannot load', async () => {
      itemsAre([])
      server.use(
        http.get(`${P}/diagrams`, () => HttpResponse.json([diagram('dg_new', AT)])),
        http.get(`${API}/diagrams/:id/export`, () => HttpResponse.json({ detail: 'Kroki is down.' }, { status: 502 })),
      )
      confirmedEditor()
      expect(await screen.findByLabelText('Loading the diagram')).toBeInTheDocument()
      expect(await screen.findByText("Couldn't load the diagram image.", {}, { timeout: 5000 })).toBeInTheDocument()
    })
  })
})

describe('DesignPage states', () => {
  const section = (over: Partial<DesignSection> = {}): DesignSection => ({
    kind: 'goals', title: 'Design goals', status: 'draft', version: 1, content: { goals: [] }, derived: null, stale: false,
    locked: false, job: null, updated_at: AT, ...over,
  })
  const designIs = (sections: DesignSection[] | 'pending' | 'error') =>
    server.use(http.get(`${P}/design`, () =>
      sections === 'pending' ? new Promise<Response>(() => {}) : sections === 'error'
        ? HttpResponse.json({ detail: 'Design store offline.' }, { status: 500 })
        : HttpResponse.json({ sections }),
    ))
  const jobIs = (j: Job) => server.use(http.get(`${API}/jobs/:id`, () => HttpResponse.json(j)))
  const failedJob = (over: Partial<Job> = {}): Job => ({ id: 'job_d', kind: 'design_goals', status: 'failed', progress: { step: 1, total: 1, label: 'Failed' }, created_at: '2026-11-05T00:00:00Z', error: 'The AI returned nothing usable.', ...over })

  it('shows a loader, then an error', async () => {
    designIs('pending')
    harness(<DesignPage />)
    expect(await screen.findByText('Loading the design…')).toBeInTheDocument()
  })

  it('shows why the design could not load', async () => {
    designIs('error')
    harness(<DesignPage />)
    expect(await screen.findByText("Couldn't load the design")).toBeInTheDocument()
    expect(screen.getByText('Design store offline.')).toBeInTheDocument()
  })

  it('goes back to the first tab, and shows only the sections of its stage', async () => {
    designIs([
      section(),
      section({ kind: 'decomposition', title: 'Subsystem decomposition', content: { architecture: 'closed', subsystems: [] } }),
      section({ kind: 'object_design', title: 'Object design' }),
    ])
    const { user, router } = harness(<DesignPage />, '/projects/pr_1/design?tab=decomposition')
    expect(await screen.findByRole('tab', { name: 'Subsystem decomposition', selected: true })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Object design' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Design goals' }))
    expect(router.state.location.search).toBe('')
  })

  it('opens a later section from its tab and warns when a cited requirement changed', async () => {
    designIs([
      section({ status: 'confirmed' }),
      section({ kind: 'decomposition', title: 'Subsystem decomposition', content: { architecture: 'closed', subsystems: [] }, stale: true }),
    ])
    itemsAre([])
    const { user, router } = harness(<DesignPage />)
    await user.click(await screen.findByRole('tab', { name: 'Subsystem decomposition' }))
    expect(router.state.location.search).toBe('?tab=decomposition')
    expect(await screen.findByText('Out of date')).toBeInTheDocument()
  })

  it('reports a failed AI draft that is newer than the last save, with its error', async () => {
    designIs([section({ job: failedJob(), updated_at: '2026-11-01T00:00:00Z' })])
    jobIs(failedJob())
    harness(<DesignPage />)
    expect(await screen.findByText('The AI draft failed')).toBeInTheDocument()
    expect(screen.getByText('The AI returned nothing usable.')).toBeInTheDocument()
  })

  it('reports a failed AI draft on a never-saved section with the fallback text', async () => {
    designIs([section({ status: 'empty', content: null, job: failedJob({ error: null }), updated_at: null })])
    jobIs(failedJob({ error: null }))
    harness(<DesignPage />)
    expect(await screen.findByText('Try again in a moment.')).toBeInTheDocument()
  })

  it('hides an old failure once the section was saved after it', async () => {
    designIs([section({ job: failedJob({ created_at: '2026-11-01T00:00:00Z' }), updated_at: '2026-11-05T00:00:00Z' })])
    jobIs(failedJob({ created_at: '2026-11-01T00:00:00Z' }))
    harness(<DesignPage />)
    await screen.findByRole('heading', { name: 'Design goals', level: 3 })
    await waitFor(() => expect(screen.getByRole('button', { name: /Draft with AI/ })).toBeEnabled())
    expect(screen.queryByText('The AI draft failed')).not.toBeInTheDocument()
  })

  it('shows why an AI draft could not start', async () => {
    designIs([section({ status: 'empty', content: null })])
    server.use(http.post(`${P}/design/:kind/draft-jobs`, () => HttpResponse.json({ detail: 'The AI quota is used up.' }, { status: 429 })))
    const { user } = harness(<DesignPage />)
    await user.click(await screen.findByRole('button', { name: /Draft with AI/ }))
    expect(await screen.findByText('The AI quota is used up.')).toBeInTheDocument()
  })
})
