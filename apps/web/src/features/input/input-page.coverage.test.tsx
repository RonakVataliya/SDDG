/**
 * White-box tests for the Input step: every branch of input-page.tsx, against MSW overrides so the project
 * summary, consent, extraction jobs and documents are fully under the test's control.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, Outlet, RouterProvider, useParams } from 'react-router'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job, Project, ProjectDocument } from '@/api/client'
import { useProject } from '@/api/queries'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { AI_SECTION_VERSION } from '@/features/privacy/policy'
import { InputPage, MAX_CHARS, StepHeading } from './input-page'
import { SAMPLE_REQUIREMENTS, SAMPLE_USER_STORIES } from './sample'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const AT = '2026-11-01T10:00:00.000Z'

const makeProject = (over: Partial<Project> = {}): Project => ({
  id: 'pr_1', name: 'Library system', role: 'owner', is_owner: true, archived_at: null, archived_by: null,
  client_name: null, contact_email: null, created_at: AT, updated_at: AT, statement_count: 0, item_count: 0,
  extraction: null, confirmed: false, diagram_count: 0, extracted_nodes: [], ...over,
})
const makeJob = (over: Partial<Job> = {}): Job => ({
  id: 'job_1', kind: 'extraction', status: 'running', progress: { step: 1, total: 3, label: 'Splitting the text' },
  created_at: AT, started_at: AT, finished_at: null, error: null, ...over,
})
const makeDoc = (over: Partial<ProjectDocument> = {}): ProjectDocument => ({
  id: 'doc_1', project_id: 'pr_1', filename: 'srs.pdf', storage_path: 'pr_1/doc_1/srs.pdf', content_type: 'application/pdf',
  size_bytes: 2048, page_count: 2, status: 'processed', warning: null, skipped_pages: [], job_id: 'job_d',
  created_at: AT, updated_at: AT, ...over,
} as ProjectDocument)

function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

type Consent = { consented: boolean; policy_version: string | null }
let project: Project
let consent: Consent
let documents: ProjectDocument[]
let jobReply: () => Job | Promise<Job>

/** Routes the page reads, all answered from the variables above. */
function useServer() {
  server.use(
    http.get(`${API}/projects/pr_1`, () => HttpResponse.json(project)),
    http.get(`${API}/me/consent`, () =>
      HttpResponse.json({ ...consent, consented_at: consent.policy_version ? AT : null, current_policy_version: AI_SECTION_VERSION }),
    ),
    http.post(`${API}/me/consent`, () => {
      consent = { consented: true, policy_version: AI_SECTION_VERSION }
      return HttpResponse.json({ ...consent, consented_at: AT, current_policy_version: AI_SECTION_VERSION }, { status: 201 })
    }),
    http.get(`${API}/projects/pr_1/documents`, () => HttpResponse.json(documents)),
    http.get(`${API}/jobs/:id`, async () => HttpResponse.json(await jobReply())),
  )
}

function Shell() {
  const { projectId = '' } = useParams()
  const { data } = useProject(projectId)
  return data ? <Outlet context={{ project: data }} /> : <p>Loading project</p>
}

function renderInput() {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  const router = createMemoryRouter(
    [{ path: '/projects/:projectId', element: <Shell />, children: [
      { path: 'input', element: <InputPage /> },
      { path: 'review', element: <p>Review page</p> },
    ] }],
    { initialEntries: ['/projects/pr_1/input'] },
  )
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } })
  const view = render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...view, router, qc }
}

const textarea = () => screen.findByLabelText('Requirement text')
const fileInput = () => document.getElementById('file-upload') as HTMLInputElement
const pdf = (name = 'srs.pdf', size?: number) => {
  const f = new File(['FR1 The system shall work.'], name, { type: 'application/pdf' })
  if (size !== undefined) Object.defineProperty(f, 'size', { value: size })
  return f
}
/** The Extract button stays disabled until the consent answer is in; wait for it, then leave the box empty. */
async function consentLoaded(user: ReturnType<typeof userEvent.setup>) {
  const box = await textarea()
  await user.type(box, 'x')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Extract requirements' })).toBeEnabled())
  await user.clear(box)
}
async function openUpload(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: /Upload SRS document/ }))
  expect(screen.getByRole('tab', { name: /Upload SRS document/ })).toHaveAttribute('aria-selected', 'true')
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  project = makeProject()
  consent = { consented: true, policy_version: AI_SECTION_VERSION }
  documents = []
  jobReply = () => makeJob()
  useServer()
})

describe('InputPage: pasted text', () => {
  it('shows the running extraction and moves on to review once the watched job succeeds', async () => {
    project = makeProject({ extraction: makeJob() })
    const gate = deferred<Job>()
    jobReply = () => gate.promise
    renderInput()
    expect(await screen.findByText('Finding your requirements')).toBeInTheDocument()
    expect(screen.getByText(/You can leave this page; it keeps running/)).toBeInTheDocument()
    gate.resolve(makeJob({ status: 'succeeded', finished_at: AT, progress: { step: 3, total: 3, label: 'Done' } }))
    expect(await screen.findByText('Review page')).toBeInTheDocument()
  })

  it('asks for first-time consent, then submits and follows the new extraction from the project summary', async () => {
    consent = { consented: false, policy_version: null }
    let posted = ''
    const gate = deferred<Job>()
    jobReply = () => gate.promise
    server.use(
      http.post(`${API}/projects/pr_1/inputs`, async ({ request }) => {
        posted = ((await request.json()) as { text: string }).text
        project = makeProject({ extraction: makeJob({ status: 'queued', queue_position: 2, started_at: null }) })
        return HttpResponse.json(makeJob({ status: 'queued' }), { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await user.type(await textarea(), 'The librarian shall issue a book.')
    expect(screen.queryByText('AI consent given')).not.toBeInTheDocument()
    expect(screen.getByText(/33 \/ 300,000 characters · counts as 1 of 100 pages · 99 pages remaining/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
    const dialog = await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Agree and extract' }))
    expect(await screen.findByText('Queued, position 2')).toBeInTheDocument()
    expect(posted).toBe('The librarian shall issue a book.')
    gate.resolve(makeJob({ status: 'succeeded' }))
    expect(await screen.findByText('Review page')).toBeInTheDocument()
  })

  it('moves on to review when the extraction finishes before the project summary ever shows it running', async () => {
    // A fast job: by the time the summary is read again it already says succeeded, with the requirements counted
    // a moment later. Only the job returned by the submit call can tell the page that its own extraction finished.
    server.use(
      http.post(`${API}/projects/pr_1/inputs`, () => {
        project = makeProject({ extraction: makeJob({ status: 'succeeded', finished_at: AT }) })
        return HttpResponse.json(makeJob({ id: 'job_fast', status: 'queued' }), { status: 202 })
      }),
    )
    jobReply = () => makeJob({ id: 'job_fast', status: 'succeeded', finished_at: AT })
    const user = userEvent.setup()
    renderInput()
    await consentLoaded(user)
    await user.type(await textarea(), 'The librarian shall issue a book.')
    await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
    expect(await screen.findByText('Review page')).toBeInTheDocument()
  })

  it('asks again with the renewal wording when consent was given to an older policy', async () => {
    consent = { consented: false, policy_version: '2020-01-01' }
    const user = userEvent.setup()
    renderInput()
    await user.type(await textarea(), 'The member shall borrow a book.')
    await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
    const dialog = await screen.findByRole('dialog', { name: 'Our AI processing terms changed' })
    await user.click(within(dialog).getByRole('button', { name: /Don.t send/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('reopens the consent dialog when the server says consent is required, without an error notice', async () => {
    server.use(
      http.post(`${API}/projects/pr_1/inputs`, () =>
        HttpResponse.json({ detail: 'Agree to AI processing first.', code: 'consent_required' }, { status: 403 }),
      ),
    )
    const user = userEvent.setup()
    renderInput()
    expect(await screen.findByText('AI consent given')).toBeInTheDocument()
    await user.type(await textarea(), 'The member shall borrow a book.')
    await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
    expect(await screen.findByRole('dialog', { name: 'Our AI processing terms changed' })).toBeInTheDocument()
    expect(screen.queryByText("Couldn't submit the requirements")).not.toBeInTheDocument()
  })

  it('shows the server refusal and a spinner while submitting', async () => {
    const gate = deferred()
    server.use(
      http.post(`${API}/projects/pr_1/inputs`, async () => {
        await gate.promise
        return HttpResponse.json({ detail: 'Paste or type at least one requirement.' }, { status: 422 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await user.type(await textarea(), 'x')
    await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
    expect(await screen.findByLabelText('Submitting')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText("Couldn't submit the requirements")).toBeInTheDocument()
    expect(screen.getByText('Paste or type at least one requirement.')).toBeInTheDocument()
  })

  it('reports a failed extraction from the project summary, with its error and a Try again button', async () => {
    project = makeProject({ extraction: makeJob({ status: 'failed', error: 'The AI provider timed out.' }) })
    const user = userEvent.setup()
    renderInput()
    expect(await screen.findByText('Finding requirements stopped')).toBeInTheDocument()
    expect(screen.getByText(/The AI provider timed out\./)).toBeInTheDocument()
    expect(screen.queryByText(/Your text is still below/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Extract requirements/ })).toBeDisabled()
    await user.type(await textarea(), 'The librarian shall issue a book.')
    expect(screen.getByText(/Your text is still below/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })

  it('uses the generic message when a failed extraction has no error text', async () => {
    project = makeProject({ extraction: makeJob({ status: 'failed', error: null }) })
    renderInput()
    expect(await screen.findByText(/Try submitting the text or document again\./)).toBeInTheDocument()
  })

  it('reports the watched job failing, with the job error, and stays on the page', async () => {
    project = makeProject({ extraction: makeJob() })
    const gate = deferred<Job>()
    jobReply = () => gate.promise
    renderInput()
    expect(await screen.findByText('Finding your requirements')).toBeInTheDocument()
    project = makeProject({ extraction: makeJob({ status: 'failed', error: 'stale summary error' }) })
    gate.resolve(makeJob({ status: 'failed', error: 'No requirements could be extracted from this document.' }))
    expect(await screen.findByText('Finding requirements stopped')).toBeInTheDocument()
    expect(screen.getByText(/No requirements could be extracted from this document\./)).toBeInTheDocument()
  })

  it('warns when the finished extraction found nothing', async () => {
    project = makeProject({ extraction: makeJob({ status: 'succeeded' }), statement_count: 0 })
    renderInput()
    expect(await screen.findByText('No requirements were found')).toBeInTheDocument()
  })

  it('offers Review once there are requirements, with no notice about them', async () => {
    project = makeProject({ statement_count: 3 })
    renderInput()
    expect(await screen.findByRole('link', { name: /Review requirements3 requirements to confirm/ })).toBeInTheDocument()
    expect(screen.queryByText(/This project already has/)).not.toBeInTheDocument()
    expect(screen.queryByText('No requirements were found')).not.toBeInTheDocument()
  })

  it('fills the samples and warns about mixed or malformed formats', async () => {
    const user = userEvent.setup()
    renderInput()
    const box = await textarea()
    await user.click(screen.getByRole('button', { name: 'Paste sample requirements' }))
    expect(box).toHaveValue(SAMPLE_REQUIREMENTS)
    expect(screen.queryByRole('button', { name: 'Paste sample requirements' })).not.toBeInTheDocument()
    await user.clear(box)
    await user.click(screen.getByRole('button', { name: 'Paste user stories sample' }))
    expect(box).toHaveValue(SAMPLE_USER_STORIES)

    const cases: [string, RegExp | null][] = [
      ['FR1: The librarian shall issue a book.\nNFR-2: It is fast.', null],
      ['FR1: The librarian shall issue a book.\nThe member borrows.', /do not have numbered FR\/NFR IDs/],
      ['As a member, I want to search so that I find books.', null],
      ['As a member, I want to search so that I find books.\nAs a guest I browse', /did not match the 'As a … I want … so that …' pattern/],
      ['The librarian shall issue a book.', null],
      ['   \n  ', null],
    ]
    for (const [text, warning] of cases) {
      fireEvent.change(box, { target: { value: text } })
      if (warning) expect(screen.getByText(warning)).toBeInTheDocument()
      else expect(screen.queryByText('Input format notice')).not.toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()
  })

  it('refuses text over the character limit', async () => {
    renderInput()
    const box = await textarea()
    fireEvent.change(box, { target: { value: 'a'.repeat(MAX_CHARS + 5) } })
    expect(screen.getByText('This is 5 characters over the 300,000 limit.')).toBeInTheDocument()
    expect(screen.queryByText('Over the page limit')).not.toBeInTheDocument()
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()
  })

  it('refuses text that does not fit in the pages left after the uploaded documents', async () => {
    documents = [makeDoc({ page_count: 99 })]
    renderInput()
    expect(await screen.findByText('srs.pdf')).toBeInTheDocument()
    fireEvent.change(await textarea(), { target: { value: 'b'.repeat(3001) } })
    expect(screen.getByText('Over the page limit')).toBeInTheDocument()
    expect(screen.getByText(/This text counts as 2 pages; the project has 1 page left of/)).toBeInTheDocument()
  })

  it('lets a Viewer read but not submit, upload or delete', async () => {
    project = makeProject({ role: 'viewer', is_owner: false })
    documents = [makeDoc()]
    const user = userEvent.setup()
    renderInput()
    await user.type(await textarea(), 'The librarian shall issue a book.')
    expect(screen.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Delete srs.pdf' })).toBeDisabled()
    await openUpload(user)
    expect(screen.getByRole('button', { name: 'Select document' })).toBeDisabled()
  })

  it('renders a step heading with and without a description', () => {
    const { rerender } = render(<StepHeading title="Design" description="Pick your goals" actions={<button>Act</button>} />)
    expect(screen.getByText('Pick your goals')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Act' })).toBeInTheDocument()
    rerender(<StepHeading title="Design" />)
    expect(screen.queryByText('Pick your goals')).not.toBeInTheDocument()
  })
})

describe('InputPage: documents', () => {
  it('rejects unsupported, oversized and empty picks before uploading', async () => {
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [new File(['x'], 'notes.txt')] } })
    expect(screen.getByText('Upload rejected')).toBeInTheDocument()
    expect(screen.getByText(/Unsupported file type/)).toBeInTheDocument()
    fireEvent.change(fileInput(), { target: { files: [pdf('big.pdf', 11 * 1024 * 1024)] } })
    expect(screen.getByText(/File size is 11\.00 MB \(11,534,336 bytes\)/)).toBeInTheDocument()
    fireEvent.change(fileInput(), { target: { files: [] } })
    expect(screen.getByText(/File size is 11\.00 MB/)).toBeInTheDocument() // an empty pick changes nothing
    const unnamed = new File(['x'], '')
    fireEvent.change(fileInput(), { target: { files: [unnamed] } })
    expect(screen.getByText(/Unsupported file type/)).toBeInTheDocument()
  })

  it('highlights the drop zone while dragging and ignores a drop with no file', async () => {
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    const zone = screen.getByText('Choose a file or drag and drop it here').parentElement!
    fireEvent.dragOver(zone)
    expect(zone).toHaveClass('border-accent')
    fireEvent.dragLeave(zone)
    expect(zone).not.toHaveClass('bg-accent-wash')
    fireEvent.drop(zone, { dataTransfer: { files: [] } })
    fireEvent.drop(zone, { dataTransfer: { files: null } })
    expect(screen.queryByText('Upload rejected')).not.toBeInTheDocument()
  })

  it('blocks new documents at the document limit', async () => {
    documents = Array.from({ length: 15 }, (_, i) => makeDoc({ id: `doc_${i}`, filename: `d${i}.pdf`, page_count: 1 }))
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    expect(await screen.findByText('Project limit reached: 15 documents maximum.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select document' })).toBeDisabled()
    fireEvent.drop(screen.getByText('Choose a file or drag and drop it here').parentElement!, { dataTransfer: { files: [pdf()] } })
    expect(screen.getByText(/reached the maximum limit of 15 documents/)).toBeInTheDocument()
  })

  it('blocks new documents at the page limit', async () => {
    documents = [makeDoc({ page_count: 100 })]
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    expect(await screen.findByText('Project limit reached: 100 total pages maximum.')).toBeInTheDocument()
    fireEvent.change(fileInput(), { target: { files: [pdf()] } })
    expect(screen.getByText(/reached the maximum limit of 100 document pages/)).toBeInTheDocument()
  })

  it('uploads a document, follows its extraction on the page and refreshes when it finishes', async () => {
    const upload = deferred()
    const job = deferred<Job>()
    jobReply = () => job.promise
    server.use(
      http.post(`${API}/projects/pr_1/documents`, async () => {
        await upload.promise
        const doc = makeDoc({ status: 'processing', warning: 'Page 3 was a scanned image and was skipped.' })
        documents = [doc]
        return HttpResponse.json({ document: doc, job: makeJob({ id: 'job_up' }) }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    const { qc } = renderInput()
    await openUpload(user)
    expect(screen.getByText('AI consent given')).toBeInTheDocument()
    const input = fileInput()
    const click = vi.spyOn(input, 'click')
    await user.click(screen.getByRole('button', { name: 'Select document' }))
    expect(click).toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [pdf()] } })
    expect(await screen.findByLabelText('Uploading')).toBeInTheDocument()
    upload.resolve()
    expect(await screen.findByText('Finding requirements in your document')).toBeInTheDocument()
    expect(screen.getByText('Processing')).toBeInTheDocument()
    expect(screen.getByText('Page 3 was a scanned image and was skipped.')).toBeInTheDocument()
    expect(screen.getByText('1 document · 2 pages')).toBeInTheDocument()

    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    documents = [makeDoc({ status: 'processed' })]
    job.resolve(makeJob({ id: 'job_up', status: 'succeeded', finished_at: AT }))
    await waitFor(() => expect(screen.queryByText('Finding requirements in your document')).not.toBeInTheDocument())
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects', 'pr_1'] }))
    expect(screen.queryByText('Review page')).not.toBeInTheDocument()
  })

  it('asks for consent before the first upload, then uploads the waiting file', async () => {
    consent = { consented: false, policy_version: null }
    let uploads = 0
    server.use(
      http.post(`${API}/projects/pr_1/documents`, () => {
        uploads++
        return HttpResponse.json({ document: makeDoc() }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await consentLoaded(user)
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf()] } })
    expect(await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })).toBeInTheDocument()
    expect(uploads).toBe(0)
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Agree and extract' }))
    await waitFor(() => expect(uploads).toBe(1))
  })

  it('renews consent when the server refuses an upload, then retries it', async () => {
    const answer = deferred()
    server.use(
      http.get(`${API}/me/consent`, async () => {
        await answer.promise
        return HttpResponse.json({ consented: false, policy_version: '2020-01-01', consented_at: AT, current_policy_version: AI_SECTION_VERSION })
      }),
    )
    let uploads = 0
    server.use(
      http.post(`${API}/projects/pr_1/documents`, () => {
        uploads++
        return uploads === 1
          ? HttpResponse.json({ detail: 'Agree first.', code: 'consent_required' }, { status: 403 })
          : HttpResponse.json({ document: makeDoc(), job: makeJob({ id: 'job_up2', status: 'succeeded' }) }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf()] } }) // consent still loading: the server decides
    const dialog = await screen.findByRole('dialog', { name: 'Our AI processing terms changed' })
    expect(screen.queryByText('Document upload failed')).not.toBeInTheDocument()
    answer.resolve()
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Agree and extract' }))
    await waitFor(() => expect(uploads).toBe(2))
  })

  it('re-checks a waiting file after consent and rejects it if the project filled up meanwhile', async () => {
    consent = { consented: false, policy_version: null }
    const listed = deferred()
    server.use(
      http.get(`${API}/projects/pr_1/documents`, async () => {
        await listed.promise
        return HttpResponse.json(documents)
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await consentLoaded(user)
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf()] } })
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    documents = Array.from({ length: 15 }, (_, i) => makeDoc({ id: `doc_${i}`, filename: `d${i}.pdf`, page_count: 1 }))
    listed.resolve()
    expect(await screen.findByText('Project limit reached: 15 documents maximum.')).toBeInTheDocument()
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Agree and extract' }))
    expect(await screen.findByText(/reached the maximum limit of 15 documents/)).toBeInTheDocument()
  })

  it('shows the server error when an upload fails', async () => {
    server.use(
      http.post(`${API}/projects/pr_1/documents`, () =>
        HttpResponse.json({ detail: 'A project can contain at most 15 documents.' }, { status: 400 }),
      ),
    )
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf('spec.docx')] } })
    expect(await screen.findByText('Document upload failed')).toBeInTheDocument()
    expect(screen.getByText('Upload rejected')).toBeInTheDocument()
    expect(screen.getAllByText('A project can contain at most 15 documents.')).toHaveLength(2)
  })

  it('finishes an upload that was started before switching back to the paste tab', async () => {
    const upload = deferred()
    let done = false
    server.use(
      http.post(`${API}/projects/pr_1/documents`, async () => {
        await upload.promise
        done = true
        documents = [makeDoc()]
        return HttpResponse.json({ document: makeDoc() }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf()] } })
    await screen.findByLabelText('Uploading')
    await user.click(screen.getByRole('tab', { name: 'Paste requirements' }))
    expect(fileInput()).toBeNull()
    await act(async () => upload.resolve())
    await waitFor(() => expect(done).toBe(true))
    expect(await screen.findByText('srs.pdf')).toBeInTheDocument()
  })

  it('shows running extraction progress on the upload tab while the project reports it', async () => {
    server.use(
      http.post(`${API}/projects/pr_1/documents`, () => {
        project = makeProject({ extraction: makeJob({ id: 'job_doc' }) })
        documents = [makeDoc({ status: 'uploaded' })]
        return HttpResponse.json({ document: documents[0] }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await openUpload(user)
    fireEvent.change(fileInput(), { target: { files: [pdf()] } })
    expect(await screen.findByText('Finding requirements in your document')).toBeInTheDocument()
    expect(screen.getByText('Uploaded')).toBeInTheDocument()
  })

  it('lists each document status and deletes a document after confirmation', async () => {
    documents = [
      makeDoc({ id: 'doc_a', filename: 'a.pdf', status: 'processed' }),
      makeDoc({ id: 'doc_b', filename: 'b.pdf', status: 'failed', warning: 'No requirements could be extracted.' }),
      makeDoc({ id: 'doc_c', filename: 'c.docx', status: 'uploaded', size_bytes: 500 }),
    ]
    const gate = deferred()
    const deleted: string[] = []
    server.use(
      http.delete(`${API}/projects/pr_1/documents/:id`, async ({ params }) => {
        await gate.promise
        deleted.push(String(params.id))
        documents = documents.filter((d) => d.id !== params.id)
        return HttpResponse.json({ deleted: true, id: params.id })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    expect(await screen.findByText('Extracted')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Uploaded')).toBeInTheDocument()
    expect(screen.getByText('No requirements could be extracted.')).toBeInTheDocument()
    expect(screen.getByText('2 pages · 500 B')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete a.pdf' }))
    let dialog = await screen.findByRole('dialog', { name: 'Delete document' })
    expect(within(dialog).getByText(/“a\.pdf”/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Delete b.pdf' }))
    dialog = await screen.findByRole('dialog', { name: 'Delete document' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete document' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // While that delete is still in flight, a second one cannot be confirmed.
    await user.click(screen.getByRole('button', { name: 'Delete c.docx' }))
    dialog = await screen.findByRole('dialog', { name: 'Delete document' })
    expect(within(dialog).getByLabelText('Deleting')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Delete document/ })).toBeDisabled()
    await user.keyboard('{Escape}')
    gate.resolve()
    await waitFor(() => expect(screen.queryByText('b.pdf')).not.toBeInTheDocument())
    expect(deleted).toEqual(['doc_b'])
  })

  it('keeps the list when deleting fails', async () => {
    documents = [makeDoc({ id: 'doc_a', filename: 'a.pdf' })]
    let tried = false
    server.use(
      http.delete(`${API}/projects/pr_1/documents/:id`, () => {
        tried = true
        return HttpResponse.json({ detail: 'Document not found.' }, { status: 404 })
      }),
    )
    const user = userEvent.setup()
    renderInput()
    await user.click(await screen.findByRole('button', { name: 'Delete a.pdf' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete document' }))
    await waitFor(() => expect(tried).toBe(true))
    expect(screen.getByText('a.pdf')).toBeInTheDocument()
  })
})
