/**
 * The Tests feature's smaller parts on their own: export text, the coverage maths, the case detail, the case dialog,
 * draft cases, the testability question, the requirement design panel and the consent retry hook.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Flag, TestCase, TestDesign, TestRequirementSummary, TestRunSummary } from '@/api/client'
import { ApiError } from '@/api/errors'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { AI_SECTION_VERSION } from '@/features/privacy/policy'
import { CaseBody, CaseDetail } from './case-detail'
import { CaseDialog } from './case-dialog'
import { isConsentError, useConsentRetry } from './consent-retry'
import { computeCoverage } from './coverage'
import { DraftCases } from './draft-cases'
import { testsToCsv, testsToGherkin } from './export-tests'
import { QuestionCard } from './question-card'
import { RequirementDesign } from './requirement-design'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const P = `${API}/projects/pr_1`

const req = (over: Partial<TestRequirementSummary> = {}): TestRequirementSummary => ({
  statement_id: 'st_1', ref: 'R-001', text: 'A member borrows 1 to 5 books.', label: null, designed: true, stale: false,
  criteria_count: 1, draft_count: 0, kept_count: 0, ready_count: 0, boundary_count: 0, open_question: false, open_flags: [], ...over,
})
let seq = 0
const tc = (over: Partial<TestCase> = {}): TestCase => {
  seq++
  return {
    id: `tc_${seq}`, number: `TC-${String(seq).padStart(3, '0')}`, statement_id: 'st_1', statement_ref: 'R-001', title: `Case ${seq}`,
    technique: 'EC', kind: 'positive', priority: 'high', status: 'ready', kept: true, origin: 'generated', outcome: null,
    test_data: {}, covers: [], preconditions: [], steps: ['Open the page'], expected: 'It works', freshness: 'current',
    last_result: null, created_at: '2026-11-04T10:00:00Z', ...over,
  }
}
const flag = (over: Partial<Flag> = {}): Flag => ({
  id: 'fl_q', statement_id: 'st_1', statement_ref: 'R-001', type: 'untestable', reason: 'No measurable target',
  question: 'How many books at most?', answer: null, has_suggestion: false, suggestion: '', status: 'open', ...over,
})
const design = (over: Partial<TestDesign> = {}): TestDesign => ({
  statement_id: 'st_1', ref: 'R-001', text: 'A member borrows 1 to 5 books.', label: null, designed: true, stale: false,
  criteria: [], conditions: [], flows: [], performance_targets: [], drafts: [], question: null, open_flags: [], ...over,
})

function wrap(ui: ReactNode) {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } })
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
  return { ...render(ui, { wrapper: Wrapper }), qc, Wrapper }
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

describe('export text', () => {
  it('writes out-of-date cases and blanks for missing expected results and last results', () => {
    const c = tc({ freshness: 'out_of_date', expected: null, last_result: null })
    const csv = testsToCsv([c], [])
    expect(csv).toContain(',out of date,')
    expect(csv.trimEnd().endsWith(',,')).toBe(true)
  })

  it('fills in Gherkin defaults, groups boundary cases into outlines and leaves out requirements with nothing to export', () => {
    const r1 = req()
    const r2 = req({ statement_id: 'st_2', ref: 'R-002' })
    const r3 = req({ statement_id: 'st_3', ref: 'R-003' })
    const cases = [
      tc({ freshness: 'out_of_date', expected: null, preconditions: [] }),
      tc({ covers: ['BVA:count:0'], steps: [], test_data: { count: 0 }, outcome: 'rejected' }),
      tc({ covers: ['BVA:count:6'], steps: [], test_data: { count: 6, extra: 'x|y' }, preconditions: ['Signed in'], outcome: null }),
      tc({ covers: ['BVA:other:1'], steps: [], test_data: {}, preconditions: [] }),
      tc({ statement_id: 'st_2', steps: [] }), // kept, no steps, no boundary: nothing to write
      tc({ statement_id: 'st_3', kept: false }), // discarded
    ]
    const text = testsToGherkin(cases, [r1, r2, r3])
    expect(text).toContain('· out of date')
    expect(text).toContain('Given the system is ready for testing')
    expect(text).toContain('Then the result matches the requirement')
    expect(text).toContain('Scenario Outline: R-001 count boundaries')
    expect(text).toContain('Given Signed in')
    expect(text).toContain('x\\|y')
    expect(text).toMatch(/\| TC-\d+ \| 0\s+\|\s+\|/) // a missing data value and outcome are empty cells
    expect(text).toContain('Scenario Outline: R-001 other boundaries')
    expect(text).not.toContain('Feature: R-002')
    expect(text).not.toContain('Feature: R-003')
  })
})

describe('computeCoverage', () => {
  it('takes the newest of several finished runs', () => {
    const run = (id: string, finished: string | null, pass: number): TestRunSummary => ({
      id, name: id, mode: 'all', case_count: 1, created_by: 'a', created_at: '2026-11-01T00:00:00Z', finished_at: finished,
      tally: { pass, fail: 0, blocked: 0, skipped: 0, unmarked: 0 },
    })
    const cov = computeCoverage([], [], [run('a', '2026-11-02T00:00:00Z', 1), run('b', '2026-11-05T00:00:00Z', 2), run('c', null, 9), run('d', '2026-11-03T00:00:00Z', 3)])
    expect(cov.lastRun?.pass).toBe(2)
  })
})

describe('CaseDetail', () => {
  it('shows a hand-written, out-of-date ready case with its data, coverage tags and Edit', async () => {
    const onEdit = vi.fn()
    const onClose = vi.fn()
    const c = tc({ origin: 'manual', freshness: 'out_of_date', preconditions: ['Signed in'], test_data: { count: 3 }, covers: ['EC:count:valid'], last_result: 'fail' })
    render(<CaseDetail c={c} canEdit onEdit={onEdit} onClose={onClose} />)
    const aside = screen.getByRole('complementary', { name: `Case ${c.number}` })
    expect(within(aside).getByText('Ready')).toBeInTheDocument()
    expect(within(aside).getByText(/changed after this case was written/)).toBeInTheDocument()
    expect(within(aside).getByText('Signed in')).toBeInTheDocument()
    expect(within(aside).getByText('count')).toBeInTheDocument()
    expect(within(aside).getByText('EC:count:valid')).toBeInTheDocument()
    expect(within(aside).getByText('Written by hand · last result Fail')).toBeInTheDocument()
    await userEvent.click(within(aside).getByRole('button', { name: /Edit/ }))
    await userEvent.click(within(aside).getByRole('button', { name: 'Close case' }))
    expect(onEdit).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('shows a generated draft without steps and without Edit', () => {
    const c = tc({ status: 'draft', steps: [], expected: null })
    render(<CaseDetail c={c} canEdit onEdit={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Draft')).toBeInTheDocument()
    expect(screen.getByText(/Not written yet/)).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.getByText('Draft built by code')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Covers')).not.toBeInTheDocument()
  })

  it('names AI-written steps and hides Edit from a Viewer', () => {
    render(<CaseDetail c={tc()} canEdit={false} onEdit={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Steps written by AI request 2')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument()
  })

  it('renders the case body on its own', () => {
    render(<CaseBody c={tc({ preconditions: [] })} />)
    expect(screen.queryByText('Preconditions')).not.toBeInTheDocument()
    expect(screen.getByText('Open the page')).toBeInTheDocument()
  })
})

describe('CaseDialog', () => {
  const requirements = [req(), req({ statement_id: 'st_2', ref: 'R-002', text: 'Fines are charged daily.' })]

  it('adds a case by hand for the chosen requirement, trimming and splitting lines', async () => {
    let body: unknown
    const gate = deferred()
    server.use(http.post(`${P}/tests/cases`, async ({ request }) => {
      body = await request.json()
      await gate.promise
      return HttpResponse.json(tc(), { status: 201 })
    }))
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    wrap(<CaseDialog projectId="pr_1" open onOpenChange={onOpenChange} requirements={requirements} />)
    const dialog = screen.getByRole('dialog', { name: 'Add a test case' })
    const add = within(dialog).getByRole('button', { name: 'Add case' })
    expect(add).toBeDisabled()
    await user.selectOptions(within(dialog).getByLabelText('Requirement'), 'st_2')
    await user.type(within(dialog).getByLabelText('Title'), '  Late return  ')
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'negative')
    await user.selectOptions(within(dialog).getByLabelText('Priority'), 'low')
    await user.type(within(dialog).getByLabelText('Preconditions, one per line'), 'Signed in{Enter}{Enter}  Book overdue ')
    await user.type(within(dialog).getByLabelText('Steps, one per line'), 'Open loans{Enter}Return book')
    await user.type(within(dialog).getByLabelText('Expected result'), ' A fine is shown ')
    await user.click(add)
    await waitFor(() => expect(add).toBeDisabled()) // pending
    gate.resolve()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(body).toEqual({
      title: 'Late return', priority: 'low', preconditions: ['Signed in', 'Book overdue'], steps: ['Open loans', 'Return book'],
      expected: 'A fine is shown', statement_id: 'st_2', kind: 'negative',
    })
  })

  it('does not submit an incomplete form with Enter, and cancels', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    wrap(<CaseDialog projectId="pr_1" open onOpenChange={onOpenChange} requirements={[]} />)
    expect(screen.getByLabelText('Requirement').querySelectorAll('option')).toHaveLength(0)
    await user.type(screen.getByLabelText('Title'), 'Only a title{Enter}')
    fireEvent.submit(screen.getByLabelText('Title').closest('form')!) // even a forced submit is ignored
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('edits an existing case and shows a server error', async () => {
    let body: unknown
    server.use(http.patch(`${P}/tests/cases/:id`, async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ detail: 'This case was deleted.' }, { status: 404 })
    }))
    const existing = tc({ number: 'TC-042', preconditions: ['Signed in'], steps: ['Open', 'Press'], expected: null, priority: 'medium' })
    const user = userEvent.setup()
    wrap(<CaseDialog projectId="pr_1" open onOpenChange={vi.fn()} requirements={requirements} existing={existing} />)
    const dialog = screen.getByRole('dialog', { name: 'Edit TC-042' })
    expect(within(dialog).getByText('Changes are saved to this case only.')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Requirement')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Kind')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Steps, one per line')).toHaveValue('Open\nPress')
    await user.type(within(dialog).getByLabelText('Expected result'), 'Done')
    await user.click(within(dialog).getByRole('button', { name: 'Save case' }))
    expect(await within(dialog).findByText('This case was deleted.')).toBeInTheDocument()
    expect(body).toEqual({ title: existing.title, priority: 'medium', preconditions: ['Signed in'], steps: ['Open', 'Press'], expected: 'Done' })
  })

  it('opens an existing case with no preconditions or expected text and a missing requirement list entry', () => {
    const existing = { ...tc(), expected: undefined, preconditions: [] } as unknown as TestCase
    wrap(<CaseDialog projectId="pr_1" open onOpenChange={vi.fn()} requirements={[]} existing={existing} />)
    expect(screen.getByLabelText('Expected result')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save case' })).toBeDisabled()
  })
})

describe('DraftCases', () => {
  it('renders nothing without drafts', () => {
    const { container } = wrap(<DraftCases projectId="pr_1" design={design()} canEdit />)
    expect(container).toBeEmptyDOMElement()
  })

  it('keeps and discards drafts, shows ready ones locked, and shows a failed update', async () => {
    const bodies: unknown[] = []
    server.use(http.patch(`${P}/tests/cases/:id`, async ({ request }) => {
      bodies.push(await request.json())
      return bodies.length === 1 ? HttpResponse.json(tc()) : HttpResponse.json({ detail: 'Could not save.' }, { status: 500 })
    }))
    const drafts = [
      tc({ status: 'draft', kept: true, technique: 'BVA', test_data: { count: 0 } }),
      tc({ status: 'draft', kept: false, technique: 'Flow' }),
      tc({ status: 'ready', kept: true }),
    ]
    const user = userEvent.setup()
    wrap(<DraftCases projectId="pr_1" design={design({ drafts })} canEdit />)
    expect(screen.getByTestId('draft-summary')).toHaveTextContent('2 from conditions + 1 from flows')
    expect(screen.getByText('count 0')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: `Keep ${drafts[2].number}` })).toBeDisabled()
    expect(screen.getByText(drafts[1].title)).toHaveClass('line-through')
    await user.click(screen.getByRole('checkbox', { name: `Keep ${drafts[0].number}` }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: `Keep ${drafts[1].number}` })).toBeEnabled())
    await user.click(screen.getByRole('checkbox', { name: `Keep ${drafts[1].number}` }))
    expect(await screen.findByText('Could not save.')).toBeInTheDocument()
    expect(bodies).toEqual([{ kept: false }, { kept: true }])
  })

  it('locks every draft for a Viewer', () => {
    const drafts = [tc({ status: 'draft' })]
    wrap(<DraftCases projectId="pr_1" design={design({ drafts })} canEdit={false} />)
    expect(screen.getByRole('checkbox')).toBeDisabled()
  })
})

describe('QuestionCard', () => {
  it('saves an answer, then offers the suggested requirement from the answer', async () => {
    server.use(http.post(`${P}/flags/:id/answer`, () =>
      HttpResponse.json(flag({ status: 'resolved', answer: '5', has_suggestion: true, suggestion: 'A member borrows 1 to 5 books at most.' })),
    ))
    const user = userEvent.setup()
    wrap(<QuestionCard projectId="pr_1" design={design({ question: flag() })} canEdit />)
    const save = screen.getByRole('button', { name: 'Save answer' })
    expect(save).toBeDisabled()
    let answers: unknown[] = []
    server.use(http.post(`${P}/flags/:id/answer`, async ({ request }) => {
      answers = [...answers, await request.json()]
      return HttpResponse.json(flag({ status: 'resolved', answer: '5', has_suggestion: true, suggestion: 'A member borrows 1 to 5 books at most.' }))
    }))
    await user.type(screen.getByLabelText('Your answer'), '   ')
    fireEvent.submit(screen.getByLabelText('Your answer').closest('form')!) // blank answers are not sent
    await user.type(screen.getByLabelText('Your answer'), ' 5 {Enter}')
    await waitFor(() => expect(answers).toEqual([{ answer: '5' }]))
  })

  it('falls back to the requirement text when the answer brings no suggestion, and shows an error', async () => {
    let answered = 0
    server.use(
      http.post(`${P}/flags/:id/answer`, () => {
        answered++
        return HttpResponse.json(flag({ status: 'resolved', answer: 'x' }))
      }),
    )
    const user = userEvent.setup()
    const { rerender } = wrap(<QuestionCard projectId="pr_1" design={design({ question: flag() })} canEdit />)
    await user.type(screen.getByLabelText('Your answer'), 'x')
    await user.click(screen.getByRole('button', { name: 'Save answer' }))
    await waitFor(() => expect(answered).toBe(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save answer' })).toBeEnabled())
    // The server now reports the question answered (as the refreshed design would).
    rerender(<QuestionCard projectId="pr_1" design={design({ question: flag({ status: 'resolved', answer: 'x' }) })} canEdit />)
    const box = await screen.findByLabelText('Suggested requirement')
    expect(box).toHaveValue('A member borrows 1 to 5 books.')
    expect(screen.getByRole('button', { name: 'Use this requirement' })).toBeDisabled()
  })

  it('uses an edited suggestion as the new requirement text, and shows a failed save', async () => {
    let body: unknown
    server.use(http.patch(`${P}/statements/:id`, async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ detail: 'Requirement text can’t be empty.' }, { status: 422 })
    }))
    const q = flag({ status: 'resolved', answer: '5', has_suggestion: true, suggestion: 'Borrow up to 5.' })
    const user = userEvent.setup()
    wrap(<QuestionCard projectId="pr_1" design={design({ question: q })} canEdit />)
    expect(screen.getByText('5')).toBeInTheDocument()
    const box = screen.getByLabelText('Suggested requirement')
    expect(box).toHaveValue('Borrow up to 5.')
    await user.clear(box)
    expect(screen.getByRole('button', { name: 'Use this requirement' })).toBeDisabled()
    await user.type(box, ' Borrow up to 6. ')
    await user.click(screen.getByRole('button', { name: 'Use this requirement' }))
    expect(await screen.findByText('Requirement text can’t be empty.')).toBeInTheDocument()
    expect(body).toEqual({ text: 'Borrow up to 6.' })
  })

  it('shows an answer error', async () => {
    server.use(http.post(`${P}/flags/:id/answer`, () => HttpResponse.json({ detail: 'Write an answer first.' }, { status: 422 })))
    const user = userEvent.setup()
    wrap(<QuestionCard projectId="pr_1" design={design({ question: flag() })} canEdit />)
    await user.type(screen.getByLabelText('Your answer'), 'y{Enter}')
    expect(await screen.findByText('Write an answer first.')).toBeInTheDocument()
  })

  it('is read-only for a Viewer, and hidden once its suggestion became the requirement', () => {
    const { rerender } = wrap(<QuestionCard projectId="pr_1" design={design({ question: flag() })} canEdit={false} />)
    expect(screen.queryByLabelText('Your answer')).not.toBeInTheDocument()
    rerender(<QuestionCard projectId="pr_1" design={design({ question: flag({ status: 'resolved', answer: 'z' }) })} canEdit={false} />)
    expect(screen.getByText('z')).toBeInTheDocument()
    expect(screen.queryByLabelText('Suggested requirement')).not.toBeInTheDocument()
    const applied = flag({ status: 'resolved', has_suggestion: true, suggestion: 'A member borrows 1 to 5 books.' })
    rerender(<QuestionCard projectId="pr_1" design={design({ question: applied })} canEdit />)
    expect(screen.queryByRole('region', { name: 'Testability question' })).not.toBeInTheDocument()
  })
})

describe('RequirementDesign', () => {
  const designIs = (d: TestDesign | (() => Response | Promise<Response>)) =>
    server.use(http.get(`${P}/tests/requirements/:sid`, typeof d === 'function' ? d : () => HttpResponse.json(d)))

  it('shows loading, then an error', async () => {
    const gate = deferred()
    designIs(async () => {
      await gate.promise
      return HttpResponse.json({ detail: 'Design unavailable.' }, { status: 500 })
    })
    wrap(<RequirementDesign projectId="pr_1" requirement={req({ label: 'FR' })} canEdit />)
    expect(screen.getByText('FR')).toBeInTheDocument()
    expect(await screen.findByText('Loading the design…')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText("Couldn't load this requirement's tests")).toBeInTheDocument()
  })

  it('says there are no tests yet, and offers Regenerate only when changed, editable and wired', async () => {
    designIs(design({ designed: false }))
    const onRegenerate = vi.fn()
    const { rerender } = wrap(<RequirementDesign projectId="pr_1" requirement={req({ stale: true })} canEdit onRegenerate={onRegenerate} />)
    expect(await screen.findByText(/No tests yet\. Tick R-001/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Regenerate R-001' }))
    expect(onRegenerate).toHaveBeenCalledWith('st_1')
    rerender(<RequirementDesign projectId="pr_1" requirement={req({ stale: true })} canEdit={false} onRegenerate={onRegenerate} />)
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument()
    rerender(<RequirementDesign projectId="pr_1" requirement={req({ stale: true })} canEdit />)
    expect(screen.getByText('Requirement changed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument()
  })

  it('shows only the question when there are no criteria, and nothing when there is neither', async () => {
    designIs(design({ question: flag() }))
    const { unmount } = wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    expect(await screen.findByRole('region', { name: 'Testability question' })).toBeInTheDocument()
    unmount()
    designIs(design())
    wrap(<RequirementDesign projectId="pr_1" requirement={req({ statement_id: 'st_9' })} canEdit />)
    await waitFor(() => expect(screen.queryByText('Loading the design…')).not.toBeInTheDocument())
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
  })

  const full = () =>
    design({
      question: flag({ status: 'resolved', answer: 'five' }),
      criteria: [{ id: 'cr_1', given: 'a member', when: 'they borrow', then: 'the loan is saved' }],
      conditions: [
        {
          id: 'co_r', name: 'count', kind: 'range', description: 'books', min: 1, max: 5, unit: 'books', values: [], invalid_values: [],
          classes: [{ label: '1..5', valid: true }, { label: '> 5', valid: false }],
          boundaries: [{ value: 0, valid: false }, { value: 1.0000001, valid: true }],
        },
        { id: 'co_m', name: 'age', kind: 'minimum', description: 'years', min: null, max: null, unit: null, values: [], invalid_values: [], classes: [], boundaries: [] },
        { id: 'co_s', name: 'type', kind: 'set', description: '', values: ['Book', 'DVD'], invalid_values: ['Map'], classes: [], boundaries: [] },
      ],
      flows: [{ id: 'f1', kind: 'basic', text: 'Member borrows' }, { id: 'f2', kind: 'alternate', text: 'Limit reached' }],
      performance_targets: [{ measure: 'Response time', limit: 2, unit: 's', load: '50 users' }, { measure: 'Throughput', limit: 10, unit: 'rps' }],
      drafts: [tc({ status: 'draft' })],
    } as Partial<TestDesign>)

  it('shows criteria, conditions, flows, targets and drafts, without the answered question', async () => {
    designIs(full())
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    const criteria = await screen.findByRole('region', { name: 'Acceptance criteria' })
    expect(within(criteria).getByText('1 · editable')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Testability question' })).not.toBeInTheDocument()
    const conditions = screen.getByRole('region', { name: 'Conditions' })
    expect(within(conditions).getByText('valid 1..5')).toBeInTheDocument()
    expect(within(conditions).getByText('invalid > 5')).toBeInTheDocument()
    expect(within(conditions).getByTitle('Should be rejected')).toHaveTextContent('0')
    expect(within(conditions).getByTitle('Should be accepted')).toHaveTextContent('1')
    expect(within(conditions).getByText(/from/)).toBeInTheDocument()
    expect(within(conditions).getByText(/years/)).toBeInTheDocument()
    expect(within(conditions).getByText('Book · DVD')).toBeInTheDocument()
    const flows = screen.getByRole('region', { name: 'Flows' })
    expect(within(flows).getByText('Basic')).toBeInTheDocument()
    expect(within(flows).getByText('Alt')).toBeInTheDocument()
    const targets = screen.getByRole('region', { name: 'Performance targets' })
    expect(targets).toHaveTextContent('Response time under 2 s with 50 users')
    expect(targets).toHaveTextContent('Throughput under 10 rps')
    expect(screen.getByRole('region', { name: 'Draft test cases' })).toBeInTheDocument()
  })

  it('shows an open question above the criteria and leaves out empty sections', async () => {
    designIs(design({ question: flag(), criteria: [{ id: 'cr_1', given: 'g', when: 'w', then: 't' }] }))
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit={false} />)
    expect(await screen.findByRole('region', { name: 'Testability question' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Conditions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Flows' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Performance targets' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit criterion 1' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit values' })).not.toBeInTheDocument()
  })

  it('edits a criterion, cancels another edit, and shows a failed save', async () => {
    designIs(full())
    const bodies: unknown[] = []
    server.use(http.patch(`${P}/tests/criteria/:id`, async ({ request }) => {
      bodies.push(await request.json())
      return bodies.length === 1 ? HttpResponse.json({ id: 'cr_1' }) : HttpResponse.json({ detail: 'Then cannot be empty.' }, { status: 422 })
    }))
    const user = userEvent.setup()
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    await user.click(await screen.findByRole('button', { name: 'Edit criterion 1' }))
    const inputs = within(screen.getByRole('region', { name: 'Acceptance criteria' })).getAllByRole('textbox')
    await user.clear(inputs[1])
    await user.type(inputs[1], 'they borrow 6')
    await user.click(screen.getByRole('button', { name: 'Save criterion' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save criterion' })).not.toBeInTheDocument())
    expect(bodies[0]).toEqual({ given: 'a member', when: 'they borrow 6', then: 'the loan is saved' })

    await user.click(screen.getByRole('button', { name: 'Edit criterion 1' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Save criterion' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit criterion 1' }))
    await user.clear(within(screen.getByRole('region', { name: 'Acceptance criteria' })).getAllByRole('textbox')[2])
    await user.click(screen.getByRole('button', { name: 'Save criterion' }))
    expect(await screen.findByText('Then cannot be empty.')).toBeInTheDocument()
  })

  /** The design the server returns after a limit change: the count condition with the new limits. */
  const applied = (body: { min?: number | null; max?: number | null }) => {
    const d = full()
    if (body.max !== undefined) d.conditions[0].max = body.max
    return d
  }

  it('saves changed limits on Enter or blur, ignores unchanged or invalid ones, and shows a refusal', async () => {
    designIs(full())
    const bodies: unknown[] = []
    server.use(http.patch(`${P}/tests/conditions/:id`, async ({ request }) => {
      bodies.push(await request.json())
      const last = bodies.at(-1) as { min?: number | null }
      return last.min === null
        ? HttpResponse.json({ detail: 'The lower limit must be below the upper one.' }, { status: 422 })
        : HttpResponse.json(applied(last))
    }))
    const user = userEvent.setup()
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    const upper = await screen.findByLabelText('count upper limit')
    await user.clear(upper)
    await user.type(upper, '8{Enter}')
    await waitFor(() => expect(bodies[0]).toEqual({ max: 8 }))
    const minSends = () => bodies.filter((b) => 'min' in (b as object))

    const lower = screen.getByLabelText('count lower limit')
    await user.click(lower)
    await user.tab() // unchanged: nothing sent
    await user.clear(lower)
    await user.type(lower, 'abc')
    await user.tab() // not a number: put back
    expect(lower).toHaveValue('1')

    const ageMin = screen.getByLabelText('age lower limit')
    expect(ageMin).toHaveValue('')
    await user.click(ageMin)
    await user.tab() // still empty: null equals null, nothing sent
    await user.type(ageMin, 'x')
    await user.tab()
    expect(ageMin).toHaveValue('')
    expect(minSends()).toHaveLength(0) // unchanged, empty and invalid limits are not sent
    await user.type(ageMin, '18{Enter}')
    await waitFor(() => expect(bodies.at(-1)).toEqual({ min: 18 }))

    await user.clear(screen.getByLabelText('count lower limit'))
    await user.tab() // cleared: sends null
    await waitFor(() => expect(bodies.at(-1)).toEqual({ min: null }))
    expect(await screen.findByText('The lower limit must be below the upper one.')).toBeInTheDocument()
  })

  it('shows the stored limit again when the server keeps the old value, so a later blur sends nothing', async () => {
    designIs(full())
    const bodies: unknown[] = []
    server.use(http.patch(`${P}/tests/conditions/:id`, async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json(full()) // the change is not applied: the limits stay as they were
    }))
    const user = userEvent.setup()
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    const upper = await screen.findByLabelText('count upper limit')
    const stored = (upper as HTMLInputElement).value
    await user.clear(upper)
    await user.type(upper, '8{Enter}')
    await waitFor(() => expect(bodies).toHaveLength(1))
    await waitFor(() => expect(screen.getByLabelText('count upper limit')).toHaveValue(stored))
    await user.click(screen.getByLabelText('count upper limit'))
    await user.tab()
    await new Promise((r) => setTimeout(r, 50))
    expect(bodies).toHaveLength(1)
  })

  it('edits set values as comma-separated text, and cancels', async () => {
    designIs(full())
    let body: unknown
    server.use(http.patch(`${P}/tests/conditions/:id`, async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(full())
    }))
    const user = userEvent.setup()
    wrap(<RequirementDesign projectId="pr_1" requirement={req()} canEdit />)
    await user.click(await screen.findByRole('button', { name: 'Edit values' }))
    expect(screen.getByLabelText('type valid values')).toHaveValue('Book, DVD')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Edit values' }))
    const valid = screen.getByLabelText('type valid values')
    await user.clear(valid)
    await user.type(valid, 'Book, , Magazine ')
    await user.clear(screen.getByLabelText('type invalid values'))
    await user.click(screen.getByRole('button', { name: 'Save values' }))
    await waitFor(() => expect(body).toEqual({ values: ['Book', 'Magazine'], invalid_values: [] }))
    expect(screen.queryByLabelText('type valid values')).not.toBeInTheDocument()
  })
})

describe('useConsentRetry', () => {
  it('rethrows errors other than missing consent', async () => {
    const { result } = renderHook(() => useConsentRetry(), { wrapper: wrap(<span />).Wrapper })
    await expect(result.current.run(() => Promise.reject(new ApiError(500, 'boom')))).rejects.toThrow('boom')
    await expect(result.current.run(() => Promise.reject(new Error('plain')))).rejects.toThrow('plain')
    expect(isConsentError(new ApiError(403, 'x', 'consent_required'))).toBe(true)
    expect(isConsentError(new ApiError(403, 'x'))).toBe(false)
    expect(isConsentError('x')).toBe(false)
  })

  it('opens the consent dialog on a consent refusal and retries once the user agrees, ignoring a failed retry', async () => {
    server.use(http.post(`${API}/me/consent`, () =>
      HttpResponse.json({ consented: true, policy_version: AI_SECTION_VERSION, consented_at: null, current_policy_version: AI_SECTION_VERSION }, { status: 201 }),
    ))
    const request = vi.fn()
      .mockRejectedValueOnce(new ApiError(403, 'Agree first.', 'consent_required'))
      .mockRejectedValueOnce(new Error('still failing'))
    const { Wrapper } = wrap(<span />)
    function Probe() {
      const c = useConsentRetry()
      return (
        <>
          <button onClick={() => void c.run(request)}>Go</button>
          {c.dialog}
        </>
      )
    }
    const user = userEvent.setup()
    render(<Probe />, { wrapper: Wrapper })
    await user.click(screen.getByRole('button', { name: 'Go' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('checkbox'))
    await act(async () => {
      await user.click(within(dialog).getByRole('button', { name: 'Agree and extract' }))
    })
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
