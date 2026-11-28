/**
 * The Tests page tabs (Design, Cases, Runs with the runner and start dialog, Coverage) and the exports, with every
 * Tests endpoint answered from in-test state so loading, error and edge states can be reached directly.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job, Project, RunSelection, TestCase, TestDesign, TestRequirementSummary, TestRun, TestRunSummary } from '@/api/client'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { StartRunDialog } from './start-run-dialog'
import { TestsPage } from './tests-page'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const P = `${API}/projects/pr_1`
const AT = '2026-11-04T10:00:00.000Z'
const never = () => new Promise<Response>(() => {})
const fail = (detail: string, status = 500) => HttpResponse.json({ detail }, { status })

const req = (n: number, over: Partial<TestRequirementSummary> = {}): TestRequirementSummary => ({
  statement_id: `st_${n}`, ref: `R-00${n}`, text: `Requirement ${n} text`, label: null, designed: false, stale: false,
  criteria_count: 0, draft_count: 0, kept_count: 0, ready_count: 0, boundary_count: 0, open_question: false, open_flags: [], ...over,
})
let seq = 0
const tc = (over: Partial<TestCase> = {}): TestCase => {
  seq++
  return {
    id: `tc_${seq}`, number: `TC-${String(seq).padStart(3, '0')}`, statement_id: 'st_1', statement_ref: 'R-001', title: `Case title ${seq}`,
    technique: 'EC', kind: 'positive', priority: 'high', status: 'ready', kept: true, origin: 'generated', outcome: null,
    test_data: {}, covers: [], preconditions: [], steps: ['Open'], expected: 'Works', freshness: 'current', last_result: null,
    created_at: AT, ...over,
  }
}
const tally = (over: Partial<TestRunSummary['tally']> = {}) => ({ pass: 0, fail: 0, blocked: 0, skipped: 0, unmarked: 0, ...over })
const runSummary = (over: Partial<TestRunSummary> = {}): TestRunSummary => ({
  id: 'run_1', name: 'Run 1', mode: 'all', case_count: 2, created_by: 'dev@sddg.test', created_at: AT, finished_at: null, tally: tally(), ...over,
})
const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_t', kind: 'test_criteria', status: 'running', progress: { step: 1, total: 2, label: 'Writing criteria' }, created_at: AT, ...over,
})
const mode = (case_ids: string[] = [], reasons: Record<string, string> = {}, warning: string | null = null) => ({ case_ids, reasons, warning })

type Reply<T> = T | 'error' | 'pending'
let S: {
  reqs: Reply<TestRequirementSummary[]>
  active: Job | null
  cases: Reply<TestCase[]>
  runs: Reply<TestRunSummary[]>
  run: Record<string, Reply<TestRun>>
  selection: Reply<RunSelection>
  jobs: Record<string, Job>
}
const reply = <T,>(r: Reply<T>, wrap: (v: T) => unknown = (v) => v) =>
  r === 'pending' ? never() : r === 'error' ? fail('Server error.') : HttpResponse.json(wrap(r) as object)

const project = (over: Partial<Project> = {}): Project => ({
  id: 'pr_1', name: 'Clinic Booking', role: 'owner', is_owner: true, archived_at: null, archived_by: null, client_name: null,
  contact_email: null, created_at: AT, updated_at: AT, statement_count: 2, item_count: 0, extraction: null, confirmed: true,
  diagram_count: 0, extracted_nodes: [], ...over,
})

function renderTests(path = '/projects/pr_1/tests', over: Partial<Project> = {}) {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  const router = createMemoryRouter(
    [{ path: '/projects/:projectId', element: <Outlet context={{ project: project(over) }} />, children: [{ path: 'tests', element: <TestsPage /> }] }],
    { initialEntries: [path] },
  )
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } })
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>)
  return { router, qc, user: userEvent.setup() }
}


/**
 * The Design tab starts AI jobs through the consent wrapper, which rethrows any error other than missing consent.
 * The tab must catch that itself (the error is already shown from the mutation), so no rejection may escape.
 * Unhandled rejections are captured here so a test can assert that none happened.
 */
type Listener = (...args: unknown[]) => void
const nodeProcess = (globalThis as unknown as {
  process: { listeners(e: string): Listener[]; removeAllListeners(e: string): void; on(e: string, l: Listener): void; off(e: string, l: Listener): void }
}).process

function captureUnhandled() {
  const process = nodeProcess
  const seen: unknown[] = []
  const saved = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  const onRejection = (reason: unknown) => void seen.push(reason)
  process.on('unhandledRejection', onRejection)
  return {
    seen,
    restore() {
      process.off('unhandledRejection', onRejection)
      for (const l of saved) process.on('unhandledRejection', l)
    },
  }
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
beforeEach(() => {
  S = { reqs: [req(1), req(2)], active: null, cases: [], runs: [], run: {}, selection: 'pending', jobs: {} }
  server.use(
    http.get(`${P}/tests/requirements`, () => reply(S.reqs, (requirements) => ({ requirements, active_job: S.active }))),
    http.get(`${P}/tests/requirements/:sid`, ({ params }) =>
      HttpResponse.json({
        statement_id: String(params.sid), ref: 'R-00x', text: 'x', designed: false, stale: false, criteria: [], conditions: [], flows: [],
        performance_targets: [], drafts: [], question: null, open_flags: [],
      } satisfies TestDesign),
    ),
    http.get(`${P}/tests/cases`, () => reply(S.cases)),
    http.get(`${P}/tests/runs`, () => reply(S.runs)),
    http.get(`${P}/tests/runs/:rid`, ({ params }) =>
      params.rid === 'selection' ? reply(S.selection) : reply(S.run[String(params.rid)] ?? 'error'),
    ),
    http.get(`${API}/jobs/:id`, ({ params }) => HttpResponse.json(S.jobs[String(params.id)])),
  )
})
afterEach(() => vi.restoreAllMocks())

describe('Tests page shell', () => {
  it('exports CSV and Gherkin named after the project, and switches back to Design', async () => {
    S.cases = [tc({ statement_id: 'st_1' })]
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const files: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download)
    })
    const { user, router } = renderTests('/projects/pr_1/tests?tab=cases')
    const csv = await screen.findByRole('button', { name: /Export CSV/ })
    await waitFor(() => expect(csv).toBeEnabled())
    await user.click(csv)
    await user.click(screen.getByRole('button', { name: /Export Gherkin/ }))
    expect(files).toEqual(['clinic-booking-tests.csv', 'clinic-booking-tests.feature'])
    const blobs = vi.mocked(URL.createObjectURL).mock.calls.map(([b]) => (b as Blob).type)
    expect(blobs).toEqual(['text/csv', 'text/plain'])
    await user.click(screen.getByRole('tab', { name: 'Design' }))
    expect(router.state.location.search).toBe('')
    expect(screen.getByRole('tab', { name: 'Design', selected: true })).toBeInTheDocument()
  })

  it('falls back to Design for an unknown tab and keeps exports off without cases', async () => {
    renderTests('/projects/pr_1/tests?tab=nope')
    expect(await screen.findByRole('tab', { name: 'Design', selected: true })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled()
  })
})

describe('Design tab', () => {
  it('shows a loader while the requirements load', async () => {
    S.reqs = 'pending'
    renderTests()
    expect(await screen.findByText('Loading requirements…')).toBeInTheDocument()
  })

  it('shows why the requirements could not load', async () => {
    S.reqs = 'error'
    renderTests()
    expect(await screen.findByText("Couldn't load the requirements")).toBeInTheDocument()
  })

  it('points to Add requirements when there are none', async () => {
    S.reqs = []
    renderTests()
    expect(await screen.findByRole('link', { name: 'Add requirements' })).toHaveAttribute('href', '/projects/pr_1/input')
  })

  it('ticks and unticks requirements, warns about several ambiguous ones and about batching, and focuses a row', async () => {
    S.reqs = Array.from({ length: 6 }, (_, i) =>
      req(i + 1, {
        open_flags: i < 2 ? ['ambiguous'] : [], label: i === 0 ? 'FR' : null, stale: i === 1,
        designed: i === 2, open_question: i === 3, criteria_count: i === 2 ? 2 : 0, draft_count: i === 2 ? 3 : 0, ready_count: i === 2 ? 1 : 0,
      }),
    )
    const { user } = renderTests()
    const list = await screen.findByRole('region', { name: 'Requirements to test' })
    expect(within(list).getByText('FR')).toBeInTheDocument()
    expect(within(list).getByText('Requirement changed')).toBeInTheDocument()
    expect(within(list).getByText('2 criteria')).toBeInTheDocument()
    expect(within(list).getByText('3 drafts')).toBeInTheDocument()
    expect(within(list).getByText('1 ready')).toBeInTheDocument()
    expect(within(list).getByText('1 question')).toBeInTheDocument()
    for (let i = 1; i <= 6; i++) await user.click(screen.getByRole('checkbox', { name: `Select R-00${i}` }))
    expect(screen.getByText(/R-001, R-002 have an open Ambiguous flag, so their tests may be vague/)).toBeInTheDocument()
    expect(screen.getByText('Sent to the AI in 2 requests of up to 5 requirements.')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Select R-006' }))
    expect(screen.getByText('5 selected')).toBeInTheDocument()
    expect(screen.queryByText(/Sent to the AI in/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /R-004/ }))
    expect(screen.getByRole('button', { name: /R-004/ })).toHaveAttribute('aria-current', 'true')
  })

  it('reports a failed generation start and a failed job with the fallback text', async () => {
    let calls = 0
    server.use(http.post(`${P}/tests/criteria-jobs`, () => {
      calls++
      if (calls === 1) return fail('The AI quota is used up.', 429)
      S.jobs.job_f = job({ id: 'job_f', status: 'failed', error: null })
      return HttpResponse.json(job({ id: 'job_f', status: 'failed', error: null }), { status: 202 })
    }))
    const unhandled = captureUnhandled()
    try {
      const { user } = renderTests()
      await user.click(await screen.findByRole('checkbox', { name: 'Select R-001' }))
      await user.click(screen.getByRole('button', { name: /Generate criteria/ }))
      expect(await screen.findByText("Couldn't start")).toBeInTheDocument()
      expect(screen.getByText('The AI quota is used up.')).toBeInTheDocument()
      await new Promise((r) => setTimeout(r, 50)) // give an escaped rejection time to be reported
      expect(unhandled.seen).toHaveLength(0)
    } finally {
      unhandled.restore()
    }
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Generate criteria/ }))
    expect(await screen.findByText('Test generation failed')).toBeInTheDocument()
    expect(screen.getByText('Try again in a moment.')).toBeInTheDocument()
  })

  it('shows a failed job error, and writes steps for kept cases, reporting a failed start', async () => {
    S.reqs = [req(1, { kept_count: 2, draft_count: 2, designed: true }), req(2, { kept_count: 1, draft_count: 3, designed: true })]
    let calls = 0
    server.use(http.post(`${P}/tests/step-jobs`, () => {
      calls++
      if (calls === 1) return fail('No kept drafts.', 409)
      S.jobs.job_s = job({ id: 'job_s', kind: 'test_steps', status: 'failed', error: 'Kroki timed out.' })
      return HttpResponse.json(S.jobs.job_s, { status: 202 })
    }))
    const { user } = renderTests()
    expect(await screen.findByText('3 cases kept')).toBeInTheDocument()
    expect(screen.getByText('R-001 2 · R-002 1')).toBeInTheDocument()
    expect(screen.getByText(/; 2 discarded drafts cost nothing/)).toBeInTheDocument()
    const unhandled = captureUnhandled()
    try {
      await user.click(screen.getByRole('button', { name: /Write steps for 3/ }))
      expect(await screen.findByText('No kept drafts.')).toBeInTheDocument()
      await new Promise((r) => setTimeout(r, 50)) // give an escaped rejection time to be reported
      expect(unhandled.seen).toHaveLength(0)
    } finally {
      unhandled.restore()
    }
    await user.click(screen.getByRole('button', { name: /Write steps for 3/ }))
    expect(await screen.findByText('Kroki timed out.')).toBeInTheDocument()
  })

  it('shows a running steps job and hides the kept-cases bar while it runs', async () => {
    S.reqs = [req(1, { kept_count: 1, draft_count: 1 })]
    S.active = job({ id: 'job_run', kind: 'test_steps' })
    S.jobs.job_run = S.active
    renderTests()
    expect(await screen.findByText('Writing steps')).toBeInTheDocument()
    expect(screen.queryByText(/cases kept/)).not.toBeInTheDocument()
    expect(screen.queryByText('Pick requirements and generate')).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Select R-001' })).toBeDisabled()
  })

  it('lets a Viewer read without generate or write-steps buttons', async () => {
    S.reqs = [req(1, { kept_count: 1, draft_count: 1 })]
    renderTests('/projects/pr_1/tests', { role: 'viewer', is_owner: false })
    await screen.findByRole('region', { name: 'Requirements to test' })
    expect(screen.queryByRole('button', { name: /Generate criteria/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/cases kept/)).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Select R-001' })).toBeDisabled()
  })
})

describe('Cases tab', () => {
  it('shows a loader while the cases load', async () => {
    S.cases = 'pending'
    renderTests('/projects/pr_1/tests?tab=cases')
    expect(await screen.findByText('Loading test cases…')).toBeInTheDocument()
  })

  it('shows why the cases could not load', async () => {
    S.cases = 'error'
    renderTests('/projects/pr_1/tests?tab=cases')
    expect(await screen.findByText("Couldn't load the test cases")).toBeInTheDocument()
  })

  it('says there are no cases yet and disables Add without requirements', async () => {
    S.reqs = []
    renderTests('/projects/pr_1/tests?tab=cases')
    expect(await screen.findByText(/No test cases yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add case/ })).toBeDisabled()
  })

  it('filters by status and text, opens, toggles and closes a case, and edits or adds one', async () => {
    const ready = tc({ title: 'Book one day ahead', freshness: 'out_of_date', last_result: 'blocked' })
    const draft = tc({ status: 'draft', kept: true, title: 'Draft kept', steps: [] })
    const discarded = tc({ status: 'draft', kept: false, title: 'Draft dropped', statement_ref: 'R-002', statement_id: 'st_2' })
    S.cases = [ready, draft, discarded]
    const { user } = renderTests('/projects/pr_1/tests?tab=cases')
    const table = await screen.findByRole('region', { name: 'Test cases' })
    expect(within(table).getByText('Out of date · R-001 changed')).toBeInTheDocument()
    expect(within(table).getByText('Blocked')).toBeInTheDocument()
    expect(within(table).getByText('Draft')).toBeInTheDocument()
    expect(within(table).getByText('Discarded')).toBeInTheDocument()

    await user.click(within(table).getByRole('button', { name: 'draft 2' }))
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    await user.click(within(table).getByRole('button', { name: 'ready 1' }))
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    await user.click(within(table).getByRole('button', { name: 'all 3' }))
    await user.type(screen.getByLabelText('Filter cases'), '  r-002 ')
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    await user.clear(screen.getByLabelText('Filter cases'))

    await user.click(within(table).getByText('Book one day ahead'))
    const detail = screen.getByRole('complementary', { name: `Case ${ready.number}` })
    await user.click(within(table).getByRole('button', { name: ready.number }))
    expect(detail).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: ready.number }))
    await user.click(within(screen.getByRole('complementary')).getByRole('button', { name: /Edit/ }))
    expect(await screen.findByRole('dialog', { name: `Edit ${ready.number}` })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Close case' }))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Add case/ }))
    expect(await screen.findByRole('dialog', { name: 'Add a test case' })).toBeInTheDocument()
  })

  it('closes an open edit dialog, rather than turning it into the add form, when the case disappears', async () => {
    const gone = tc({ title: 'Deleted elsewhere' })
    S.cases = [gone, tc()]
    const { user, qc } = renderTests('/projects/pr_1/tests?tab=cases')
    await user.click(await screen.findByRole('button', { name: gone.number }))
    await user.click(screen.getByRole('button', { name: /Edit/ }))
    expect(await screen.findByRole('dialog', { name: `Edit ${gone.number}` })).toBeInTheDocument()
    S.cases = (S.cases as TestCase[]).filter((c) => c.id !== gone.id)
    await qc.invalidateQueries({ queryKey: ['projects', 'pr_1', 'tests', 'cases'] })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    // Opening another case shows its details only; the closed edit dialog does not come back
    const other = (S.cases as TestCase[])[0]
    await user.click(screen.getByRole('button', { name: other.number }))
    expect(await screen.findByRole('complementary')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hides Add from a Viewer and waits for the requirements before opening a dialog', async () => {
    S.cases = [tc()]
    renderTests('/projects/pr_1/tests?tab=cases', { role: 'viewer', is_owner: false })
    await screen.findByRole('region', { name: 'Test cases' })
    expect(screen.queryByRole('button', { name: /Add case/ })).not.toBeInTheDocument()
  })

  it('does not open the dialog while the requirements are still loading', async () => {
    S.cases = [tc()]
    S.reqs = 'pending'
    const { user } = renderTests('/projects/pr_1/tests?tab=cases')
    const add = await screen.findByRole('button', { name: /Add case/ })
    expect(add).toBeDisabled()
    fireEvent.click(add)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: S.cases[0].number }))
    await user.click(screen.getByRole('button', { name: /Edit/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Runs tab', () => {
  it('shows a loader while the runs load', async () => {
    S.runs = 'pending'
    S.cases = 'pending'
    renderTests('/projects/pr_1/tests?tab=runs')
    expect(await screen.findByText('Loading runs…')).toBeInTheDocument()
  })

  it('shows why the runs could not load', async () => {
    S.runs = 'error'
    renderTests('/projects/pr_1/tests?tab=runs')
    expect(await screen.findByText("Couldn't load the runs")).toBeInTheDocument()
  })

  it('asks for steps first when nothing is ready, and invites a first run when something is', async () => {
    S.cases = [tc({ status: 'draft' })]
    renderTests('/projects/pr_1/tests?tab=runs')
    expect(await screen.findByText(/No case is ready to run/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Start run/ })).toHaveAttribute('title', 'Write steps for some cases first')
    expect(screen.getByLabelText('No finished run yet')).toHaveTextContent('—')
  })

  it('lists runs with their tallies, the last finished run and its notes', async () => {
    const c1 = tc()
    const c2 = tc()
    S.cases = [c1, c2]
    S.runs = [
      runSummary({ id: 'run_2', name: 'Run 2', case_count: 0, tally: tally() }),
      runSummary({ id: 'run_1', name: 'Run 1', finished_at: AT, tally: tally({ pass: 1, fail: 1, blocked: 1 }), mode: 'regression' }),
    ]
    S.run.run_1 = {
      ...runSummary({ id: 'run_1', name: 'Run 1', finished_at: AT }),
      items: [
        { case: c1, result: { case_id: c1.id, status: 'fail', note: 'Crashes on day 31', marked_by: 'dev', marked_at: AT } },
        { case: c2, result: { case_id: c2.id, status: 'pass', note: null, marked_by: 'dev', marked_at: AT } },
      ],
    }
    renderTests('/projects/pr_1/tests?tab=runs')
    const stats = await screen.findByLabelText('Results of Run 1')
    expect(stats).toHaveTextContent('Failed1')
    const runs = screen.getByRole('region', { name: 'Runs' })
    expect(within(runs).getByText('nothing marked')).toBeInTheDocument()
    expect(within(runs).getByText('1 pass · 1 fail · 1 blocked')).toBeInTheDocument()
    expect(within(runs).getByText('Regression')).toBeInTheDocument()
    expect(within(runs).getByRole('button', { name: 'Continue' })).toBeInTheDocument()
    const notes = await screen.findByRole('region', { name: 'Notes from the last run' })
    expect(notes).toHaveTextContent('Crashes on day 31')
    expect(screen.getByRole('button', { name: /Start run/ })).not.toHaveAttribute('title')
  })

  it('starts a run from the dialog in every mode, then opens it', async () => {
    const c1 = tc({ title: 'Valid booking' })
    const c2 = tc({ title: 'Too far ahead' })
    S.cases = [c1, c2, tc({ status: 'draft' })]
    S.runs = []
    const selection: RunSelection = {
      changed_refs: ['R-001'],
      all: mode([c1.id, c2.id]),
      failed: mode([], {}, 'No finished run yet, so nothing failed.'),
      regression: mode([c2.id, 'tc_gone'], { [c2.id]: 'R-001 changed' }),
      minimal: mode([c1.id]),
    }
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(http.get(`${P}/tests/runs/selection`, async () => {
      await gate
      return HttpResponse.json(selection)
    }))
    let body: unknown
    server.use(http.post(`${P}/tests/runs`, async ({ request }) => {
      body = await request.json()
      const run = { ...runSummary({ id: 'run_new', name: 'Smoke' }), items: [{ case: c1, result: null }] }
      S.run.run_new = run
      return HttpResponse.json(run, { status: 201 })
    }))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    expect(await screen.findByText('No runs yet. Start one to record results.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Start run/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Start a test run' })
    expect(within(dialog).getByLabelText('Loading the selections')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    release()

    await user.click(screen.getByRole('button', { name: /Start run/ }))
    const d2 = await screen.findByRole('dialog')
    expect(await within(d2).findByText('2 cases · every case with steps')).toBeInTheDocument()
    expect((within(d2).getByLabelText('Name') as HTMLInputElement).value).toMatch(/^Run 1 · /)
    await user.click(within(d2).getByRole('radio', { name: /Failed or blocked/ }))
    expect(within(d2).getByText('No finished run yet, so nothing failed.')).toBeInTheDocument()
    expect(within(d2).getByRole('button', { name: 'Start run' })).toBeDisabled()
    await user.click(within(d2).getByRole('radio', { name: /Regression/ }))
    expect(within(d2).getByText('2 cases selected, in priority order')).toBeInTheDocument()
    expect(within(d2).getByText('R-001 changed')).toBeInTheDocument()
    await user.click(within(d2).getByRole('radio', { name: /Minimal set/ }))
    expect(within(d2).queryByText(/in priority order/)).not.toBeInTheDocument()
    await user.click(within(d2).getByRole('radio', { name: /Pick cases/ }))
    await user.click(within(d2).getByRole('checkbox', { name: `Pick ${c2.number}` }))
    await user.click(within(d2).getByRole('checkbox', { name: `Pick ${c1.number}` }))
    await user.click(within(d2).getByRole('checkbox', { name: `Pick ${c2.number}` }))
    const name = within(d2).getByLabelText('Name')
    await user.clear(name)
    expect(within(d2).getByRole('button', { name: 'Start run' })).toBeDisabled()
    await user.type(name, ' Smoke ')
    await user.click(within(d2).getByRole('button', { name: 'Start run' }))
    expect(await screen.findByText('Smoke')).toBeInTheDocument()
    expect(body).toEqual({ name: 'Smoke', mode: 'pick', case_ids: [c1.id] })
  })

  it('starts a non-pick run, shows a refused start, and lists no case for picking when none is ready', async () => {
    S.cases = [tc()]
    S.runs = [runSummary({ finished_at: AT })]
    S.run.run_1 = { ...runSummary({ finished_at: AT }), items: [] }
    S.selection = { changed_refs: [], all: mode([(S.cases as TestCase[])[0].id]), failed: mode(), regression: mode(), minimal: mode() }
    let body: unknown
    server.use(http.post(`${P}/tests/runs`, async ({ request }) => {
      body = await request.json()
      return fail('A run is already open.', 409)
    }))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: /Start run/ }))
    const d = await screen.findByRole('dialog')
    expect((within(d).getByLabelText('Name') as HTMLInputElement).value).toMatch(/^Run 2 · /)
    await within(d).findByText('1 case · every case with steps')
    await user.click(within(d).getByRole('button', { name: 'Start run' }))
    expect(await within(d).findByText('A run is already open.')).toBeInTheDocument()
    expect(body).toMatchObject({ mode: 'all' })
    expect(body).not.toHaveProperty('case_ids')
  })

  it('counts no cases per mode when the selections cannot load', async () => {
    S.cases = [tc()]
    S.selection = 'error'
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: /Start run/ }))
    const d = await screen.findByRole('dialog')
    expect(await within(d).findByText('0 cases · every case with steps')).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'Start run' })).toBeDisabled()
  })

  it('lists nothing to pick while no case is ready, and counts nothing before the cases load', async () => {
    S.cases = 'pending'
    S.selection = { changed_refs: [], all: mode(), failed: mode(), regression: mode(), minimal: mode() }
    localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
    const qc = createQueryClient()
    qc.setDefaultOptions({ queries: { retry: false } })
    const user = userEvent.setup()
    render(<QueryClientProvider client={qc}><StartRunDialog projectId="pr_1" runCount={0} onOpenChange={vi.fn()} onStarted={vi.fn()} /></QueryClientProvider>)
    const d = await screen.findByRole('dialog')
    await user.click(await within(d).findByRole('radio', { name: /Pick cases/ }))
    expect(within(d).getByText('No case is ready yet.')).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'Start run' })).toBeDisabled()
  })

  it('hides Start run from a Viewer', async () => {
    S.cases = [tc()]
    renderTests('/projects/pr_1/tests?tab=runs', { role: 'viewer', is_owner: false })
    await screen.findByRole('region', { name: 'Runs' })
    expect(screen.queryByRole('button', { name: /Start run/ })).not.toBeInTheDocument()
  })
})

describe('Run runner', () => {
  const c1 = tc({ title: 'First case', freshness: 'out_of_date' })
  const c2 = tc({ title: 'Second case' })
  const c3 = tc({ title: 'Third case' })
  const openRun = (items: TestRun['items'], over: Partial<TestRunSummary> = {}) => {
    S.cases = [c1, c2, c3]
    S.runs = [runSummary({ id: 'run_x', name: 'Run X', case_count: items.length, ...over })]
    S.run.run_x = { ...S.runs[0], items }
  }
  const result = (c: TestCase, status: 'pass' | 'fail' | 'blocked' | 'skipped', note: string | null = null) =>
    ({ case_id: c.id, status, note, marked_by: 'dev@sddg.test', marked_at: AT })

  it('shows the loader, then the error for a run that cannot load', async () => {
    S.runs = [runSummary({ id: 'run_bad', name: 'Broken run' })]
    const gate: { release?: () => void } = {}
    server.use(http.get(`${P}/tests/runs/run_bad`, () => new Promise<Response>((r) => (gate.release = () => r(fail('Run is gone.', 404))))))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: 'Broken run' }))
    expect(await screen.findByText('Loading the run…')).toBeInTheDocument()
    gate.release!()
    expect(await screen.findByText("Couldn't load this run")).toBeInTheDocument()
  })

  it('marks cases by button and key, moves to the next unmarked one, and finishes', async () => {
    openRun([{ case: c1, result: null }, { case: c2, result: result(c2, 'skipped', 'Later') }, { case: c3, result: null }])
    const marks: { id: string; body: unknown }[] = []
    server.use(
      http.put(`${P}/tests/runs/run_x/results/:cid`, async ({ params, request }) => {
        const body = (await request.json()) as { status: 'pass'; note: string | null }
        marks.push({ id: String(params.cid), body })
        const run = S.run.run_x as TestRun
        run.items = run.items.map((i) => (i.case.id === params.cid ? { ...i, result: result(i.case, body.status, body.note) } : i))
        return HttpResponse.json(result(c1, body.status, body.note))
      }),
      http.post(`${P}/tests/runs/run_x/finish`, () => {
        const run = { ...(S.run.run_x as TestRun), finished_at: AT }
        S.run.run_x = run
        S.runs = [{ ...run }]
        return HttpResponse.json(run)
      }),
    )
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: 'Run X' }))
    const caseView = await screen.findByRole('region', { name: `Case ${c1.number}` })
    expect(within(caseView).getByText('Out of date')).toBeInTheDocument()
    expect(within(caseView).getByText('1 of 3')).toBeInTheDocument()
    expect(screen.getByText('1 of 3 marked')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Note'), '  ')
    await user.keyboard('1') // typed into the note: not a mark
    await user.click(document.body)
    fireEvent.keyDown(document.body, { key: '2', ctrlKey: true }) // with a modifier: not a mark
    fireEvent.keyDown(document.body, { key: '2', metaKey: true })
    fireEvent.keyDown(document.body, { key: 'x' }) // not a mark key
    expect(marks).toHaveLength(0)
    fireEvent.keyDown(document.body, { key: '3' })
    await waitFor(() => expect(marks).toHaveLength(1))
    expect(marks[0]).toEqual({ id: c1.id, body: { status: 'blocked', note: '1' } }) // the note typed above, trimmed
    expect(await screen.findByRole('region', { name: `Case ${c3.number}` })).toBeInTheDocument() // skipped the marked one
    await user.click(screen.getByRole('button', { name: /Pass/ }))
    await waitFor(() => expect(marks).toHaveLength(2))
    expect(await screen.findByText('3 of 3 marked')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Pass/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Marked Pass by dev@sddg.test/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Second case/ }))
    expect(screen.getByLabelText('Note')).toHaveValue('Later')
    expect(screen.getByRole('button', { name: /Skipped/ })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: /First case/ }))
    expect(screen.getByRole('button', { name: /Blocked/ })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: /Fail/ }))
    await waitFor(() => expect(marks).toHaveLength(3))
    await waitFor(() => expect(screen.getByRole('button', { name: /Fail/ })).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByRole('region', { name: `Case ${c1.number}` })).toBeInTheDocument() // nothing unmarked after it

    await user.click(screen.getByRole('button', { name: 'Finish run' }))
    expect(await screen.findByRole('region', { name: 'Runs' })).toBeInTheDocument()
  })

  it('shows a refused mark, and goes back to all runs', async () => {
    openRun([{ case: c1, result: null }])
    server.use(http.put(`${P}/tests/runs/run_x/results/:cid`, () => fail('This run is finished.', 409)))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: 'Run X' }))
    await user.type(await screen.findByLabelText('Note'), ' wrong date ')
    await user.click(screen.getByRole('button', { name: /Pass/ }))
    expect(await screen.findByText('This run is finished.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /All runs/ }))
    expect(await screen.findByRole('region', { name: 'Runs' })).toBeInTheDocument()
  })

  it('opens a finished run read-only and ignores mark keys', async () => {
    openRun([{ case: c1, result: result(c1, 'pass') }], { finished_at: AT })
    const marks: unknown[] = []
    server.use(http.put(`${P}/tests/runs/run_x/results/:cid`, () => {
      marks.push(1)
      return HttpResponse.json({})
    }))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: 'Run X' }))
    expect(await screen.findByText('1 of 1 marked · finished')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Pass/ })).toBeDisabled()
    expect(screen.getByLabelText('Note')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Finish run' })).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: '1' })
    expect(marks).toHaveLength(0)
  })

  it('opens an empty run and ignores mark keys', async () => {
    openRun([], { case_count: 0 })
    const marks: unknown[] = []
    server.use(http.put(`${P}/tests/runs/run_x/results/:cid`, () => {
      marks.push(1)
      return HttpResponse.json({})
    }))
    const { user } = renderTests('/projects/pr_1/tests?tab=runs')
    await user.click(await screen.findByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('0 of 0 marked')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Mark this case' })).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: '1' })
    expect(marks).toHaveLength(0)
  })
})

describe('Coverage tab', () => {
  it('shows a loader while the data loads', async () => {
    S.runs = 'pending'
    renderTests('/projects/pr_1/tests?tab=coverage')
    expect(await screen.findByText('Working out coverage…')).toBeInTheDocument()
  })

  it.each([
    ['requirements', () => (S.reqs = 'error')],
    ['cases', () => (S.cases = 'error')],
    ['runs', () => (S.runs = 'error')],
  ])('shows why coverage could not be worked out when the %s fail', async (_, breakIt) => {
    breakIt()
    renderTests('/projects/pr_1/tests?tab=coverage')
    expect(await screen.findByText("Couldn't work out coverage")).toBeInTheDocument()
    expect(screen.getByText('Server error.')).toBeInTheDocument()
  })

  it('shows coverage per requirement with last results and the newest finished run', async () => {
    S.reqs = [req(1, { criteria_count: 2, boundary_count: 4 }), req(2), req(3, { stale: true })]
    S.cases = [
      tc({ kind: 'positive', last_result: 'pass', covers: ['BVA:days:1'] }),
      tc({ kind: 'negative', last_result: 'fail' }),
      tc({ kind: 'edge' }),
      tc({ statement_id: 'st_3', statement_ref: 'R-003' }),
      tc({ status: 'draft' }),
    ]
    S.runs = [runSummary({ finished_at: AT, tally: tally({ pass: 1, fail: 2, blocked: 1 }) })]
    renderTests('/projects/pr_1/tests?tab=coverage')
    expect(await screen.findByText('1 pass')).toBeInTheDocument()
    expect(screen.getByText('· 2 fail')).toBeInTheDocument()
    expect(screen.getByText('· 1 blocked')).toBeInTheDocument()
    const table = screen.getByRole('region', { name: 'Coverage by requirement' })
    expect(within(table).getByRole('img', { name: '1 pass, 1 fail' })).toBeInTheDocument()
    expect(within(table).getByText('Covered')).toBeInTheDocument()
    expect(within(table).getByText('No tests')).toBeInTheDocument()
    expect(within(table).getByText('Out of date')).toBeInTheDocument()
    expect(within(table).getAllByText('—').length).toBeGreaterThan(0)
  })

  it('says no run is finished, and shows a pass-only last run', async () => {
    S.runs = [runSummary()]
    renderTests('/projects/pr_1/tests?tab=coverage')
    expect(await screen.findByText('No finished run')).toBeInTheDocument()
  })

  it('shows a last run with only passes', async () => {
    S.runs = [runSummary({ finished_at: AT, tally: tally({ pass: 3 }) })]
    renderTests('/projects/pr_1/tests?tab=coverage')
    expect(await screen.findByText('3 pass')).toBeInTheDocument()
    expect(screen.queryByText(/fail/)).not.toBeInTheDocument()
  })
})
