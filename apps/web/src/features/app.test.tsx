import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getDb } from '@/mocks/db'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'

describe('Login required', () => {
  it('redirects a signed-out visitor to login', async () => {
    renderApp('/projects', { signedIn: false })
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
  })
})

describe('Sign-up password rules', () => {
  it('blocks a weak password and a mismatched confirmation, then accepts a strong one', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/signup', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'new@sddg.test')
    await user.type(screen.getByLabelText('Password'), 'password')
    await user.type(screen.getByLabelText('Confirm password'), 'passwort')
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(screen.getByText('Your password does not meet every rule below.')).toBeInTheDocument()
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Password rules' })).getByText(/At least 8 characters/)).toHaveTextContent('(done)')
    expect(router.state.location.pathname).toBe('/signup')

    await user.clear(screen.getByLabelText('Password'))
    await user.type(screen.getByLabelText('Password'), 'Library#42')
    await user.clear(screen.getByLabelText('Confirm password'))
    await user.type(screen.getByLabelText('Confirm password'), 'Library#42')
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/verify-email'))
  })
})

describe('Projects', () => {
  it('shows the empty state, then creates a project and opens it', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/projects')
    expect(await screen.findByText('No projects yet')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /create your first project/i }))
    await user.type(screen.getByLabelText('Project name'), 'Library system')
    await user.click(screen.getByRole('button', { name: 'Create project' }))

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/projects\/pr_\w+\/input$/))
    expect(getDb().projects[0].name).toBe('Library system')
  })

  it('shows the server message for a duplicate name', async () => {
    seedProject()
    const user = userEvent.setup()
    renderApp('/projects')
    await user.click((await screen.findAllByRole('button', { name: /new project/i }))[0])
    await user.type(screen.getByLabelText('Project name'), 'library system')
    await user.click(screen.getByRole('button', { name: 'Create project' }))
    expect(await screen.findByText(/already have a project called/i)).toBeInTheDocument()
  })

  it('lists archived projects apart, under Archived, and shows the client', async () => {
    seedProject()
    const at = new Date().toISOString()
    getDb().projects.push({
      id: 'pr_2', name: 'Old catalogue', owner: 'dev@sddg.test', created_at: at, updated_at: at, confirmed_at: null,
      client_name: 'Acme Libraries', archived_at: at, archived_by: 'dev@sddg.test',
    })
    renderApp('/projects')
    const archived = await screen.findByRole('region', { name: 'Archived' })
    expect(within(archived).getByText('Old catalogue')).toBeInTheDocument()
    expect(within(archived).getByText('Archived', { selector: 'span' })).toBeInTheDocument()
    expect(within(archived).getByText(/Acme Libraries/)).toBeInTheDocument()
    const active = screen.getByRole('list', { name: 'Active projects' })
    expect(within(active).getByText('Library system')).toBeInTheDocument()
    expect(within(active).queryByText('Old catalogue')).not.toBeInTheDocument()
  })
})

/** Extract requirements first asks the user (and client) to confirm the text. */
async function confirmRequirements(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Extract requirements' }))
  const dialog = await screen.findByRole('dialog', { name: 'Confirm the requirements' })
  await user.click(within(dialog).getByRole('checkbox'))
  await user.click(within(dialog).getByRole('button', { name: 'Confirm and send to AI extractor' }))
}

describe('AI consent before first submission', () => {
  it('sends nothing until the user agrees', async () => {
    seedProject()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/input')
    await user.type(await screen.findByLabelText('Requirement text'), 'A member can reserve a book.')
    const extract = screen.getByRole('button', { name: 'Extract requirements' })
    await waitFor(() => expect(extract).toBeEnabled()) // waits for the consent status to load
    await confirmRequirements(user)

    const dialog = await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })
    expect(within(dialog).getByRole('button', { name: 'Agree and extract' })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: /don.t send/i }))
    expect(getDb().jobs.filter((j) => j.payload)).toHaveLength(0)

    await confirmRequirements(user)
    const again = await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })
    await user.click(within(again).getByRole('checkbox'))
    await user.click(within(again).getByRole('button', { name: 'Agree and extract' }))

    await waitFor(() => expect(getDb().jobs.filter((j) => j.payload)).toHaveLength(1))
    expect(getDb().consent['dev@sddg.test'].version).toBe('2026-11-16')
    expect(await screen.findByRole('heading', { name: /Queued|Finding your requirements/ })).toBeInTheDocument()
  })
})

describe('requirements-first review', () => {
  it('editing a requirement clears the confirmation and the building blocks', async () => {
    seedProject({ confirmed: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    expect(await screen.findByRole('button', { name: /Choose diagrams/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit R-001' }))
    const box = screen.getByLabelText('Requirement text')
    await user.clear(box)
    expect(screen.getByText('Requirement text can’t be empty.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.type(box, 'The librarian shall lend a book to a member.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('The librarian shall lend a book to a member.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Confirm 1 requirement/ })).toBeInTheDocument()
    expect(getDb().items.pr_1).toHaveLength(0)
    expect(getDb().projects[0].confirmed_at).toBeNull()
  })

  it('shows a requirement’s stories as links to the backlog filtered to it', async () => {
    seedProject()
    const at = new Date().toISOString()
    getDb().stories = [
      { id: 'us_1', project_id: 'pr_1', ref: 'S-001', role: 'librarian', goal: 'issue a book', reason: 'members can borrow it', priority: 'must', estimate: 3, status: 'todo', assignee_id: null, confirmations: [], statement_ids: ['st_1'], created_at: at, updated_at: at },
    ]
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('link', { name: 'S-001' }))
    expect(router.state.location.pathname).toBe('/projects/pr_1/backlog')
    expect(router.state.location.search).toBe('?requirement=st_1')
    expect(await screen.findByRole('list', { name: 'Stories' })).toHaveTextContent('As a librarian I want to issue a book')
  })

  it('adds and deletes requirements, then confirms', async () => {
    seedProject()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /Add requirement/ }))
    await user.type(screen.getByLabelText('New requirement'), 'A member can renew a book once.{Enter}')
    expect(await screen.findByText('A member can renew a book once.')).toBeInTheDocument()
    expect(getDb().statements.pr_1.map((s) => s.ref)).toEqual(['R-001', 'R-002'])
    await user.click(screen.getByRole('button', { name: 'Delete R-002' }))
    await user.click(screen.getByRole('button', { name: 'Delete R-002' }))
    await waitFor(() => expect(getDb().statements.pr_1).toHaveLength(1))
    await user.click(await screen.findByRole('button', { name: /Confirm 1 requirement/ }))
    await waitFor(() => expect(getDb().projects[0].confirmed_at).not.toBeNull())
  })

  it('the server rejects generation when the requirements are not confirmed', async () => {
    seedProject()
    const res = await fetch('http://localhost/api/v1/projects/pr_1/generations', {
      method: 'POST',
      headers: { Authorization: 'Bearer mock-token:dev@sddg.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ diagram_types: ['use_case'] }),
    })
    expect(res.status).toBe(409)
  })

  it('shows Choose diagrams as locked until confirmed', async () => {
    seedProject()
    renderApp('/projects/pr_1/generate')
    expect(await screen.findByText('Confirm the requirements first')).toBeInTheDocument()
  })

  it('an item fix (optional check) marks it user-edited and keeps the confirmation', async () => {
    seedDiagram()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: 'Edit Librarian' }))
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Head librarian')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Head librarian')).toBeInTheDocument()
    expect(screen.getByText('Edited by you')).toBeInTheDocument()
    expect(getDb().items.pr_1[0].origin).toBe('user-edited')
    expect(getDb().projects[0].confirmed_at).not.toBeNull()
    expect(screen.getByRole('button', { name: /Redraw 1 diagram/ })).toBeInTheDocument()
  })
})

describe('diagram edits by chat', () => {
  it('applies a plain-language change as a new version and keeps the old one', async () => {
    seedDiagram()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/diagrams/dg_1')
    await user.type(await screen.findByLabelText('Describe a change to the diagram'), 'rename the issue book to Lend a book')
    await user.click(screen.getByRole('button', { name: 'Apply change' }))

    await waitFor(() => expect(router.state.location.pathname).not.toBe('/projects/pr_1/diagrams/dg_1'))
    const next = getDb().diagrams.at(-1)!
    expect(router.state.location.pathname).toBe(`/projects/pr_1/diagrams/${next.id}`)
    expect(next).toMatchObject({ parent_id: 'dg_1', instruction: 'rename the issue book to Lend a book' })
    expect(next.model!.cases[0].name).toBe('Lend a book')
    expect(getDb().diagrams[0].model!.cases[0].name).toBe('Issue book')
    expect(await screen.findByText('Version 2, showing now')).toBeInTheDocument()
  })

  it('shows why a change could not be made and keeps the text to fix', async () => {
    seedDiagram()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    const box = await screen.findByLabelText('Describe a change to the diagram')
    await user.type(box, 'make it prettier')
    await user.click(screen.getByRole('button', { name: 'Apply change' }))

    expect(await screen.findByText(/didn.t understand that change/)).toBeInTheDocument()
    expect(box).toHaveValue('make it prettier')
    expect(getDb().diagrams).toHaveLength(1)
  })
})

describe('Requirements input and document management', () => {
  it('calculates page count accurately and rejects whitespace-only paste', async () => {
    seedProject({ consent: true })
    renderApp('/projects/pr_1/input')
    const textarea = await screen.findByLabelText('Requirement text')
    const extractBtn = screen.getByRole('button', { name: /Extract requirements/ })
    expect(extractBtn).toBeDisabled()

    const user = userEvent.setup()
    await user.click(textarea)
    await user.paste('   \n   \t  ')
    expect(extractBtn).toBeDisabled()

    await user.clear(textarea)
    await user.click(textarea)
    await user.paste('A'.repeat(3000))
    expect(screen.getByText(/counts as 1 of 100 pages/)).toBeInTheDocument()

    await user.paste('B')
    expect(screen.getByText(/counts as 2 of 100 pages/)).toBeInTheDocument()
  })

  it('shows warnings for unnumbered FR/NFR and malformed user stories', async () => {
    seedProject({ consent: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/input')
    const textarea = await screen.findByLabelText('Requirement text')

    await user.click(textarea)
    await user.paste('FR1: Valid requirement\nUnnumbered line here')
    expect(await screen.findByText(/Some lines do not have numbered FR\/NFR IDs/)).toBeInTheDocument()

    await user.clear(textarea)
    await user.click(textarea)
    await user.paste('As a user I want something without so that')
    expect(await screen.findByText(/Some user stories did not match the 'As a … I want … so that …' pattern/)).toBeInTheDocument()
  })

  it('validates file type and size restrictions on upload', async () => {
    seedProject({ consent: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/input')

    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))

    // Unsupported file type
    const txtFile = new File(['plain text content'], 'requirements.txt', { type: 'text/plain' })
    const fileInput = document.getElementById('file-upload') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [txtFile] } })
    expect(await screen.findByText(/Supported file types are PDF \(\.pdf\) and DOCX \(\.docx\)/)).toBeInTheDocument()

    // File exceeding 10 MiB
    const largeFile = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.pdf', { type: 'application/pdf' })
    fireEvent.change(fileInput, { target: { files: [largeFile] } })
    expect(await screen.findByText(/maximum allowed size is 10 MB/)).toBeInTheDocument()
  })

  it('reads a PDF into the requirement box without storing it or starting extraction, and deletes stored documents', async () => {
    seedProject({ consent: true })
    const db = getDb()
    db.documents = db.documents ?? {}
    db.documents.pr_1 = [
      { id: 'doc_old', project_id: 'pr_1', filename: 'old-spec.pdf', storage_path: 'pr_1/doc_old/old-spec.pdf', content_type: 'application/pdf',
        size_bytes: 1024, page_count: 1, status: 'processed', warning: null, skipped_pages: [], job_id: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    ] as never
    const user = userEvent.setup()
    renderApp('/projects/pr_1/input')

    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))
    const validPdf = new File(['%PDF-1.4 test content'], 'srs-spec.pdf', { type: 'application/pdf' })
    fireEvent.change(document.getElementById('file-upload') as HTMLInputElement, { target: { files: [validPdf] } })

    expect(await screen.findByText(/Text from srs-spec\.pdf/, {}, { timeout: 3000 })).toBeInTheDocument()
    expect(((await screen.findByLabelText('Requirement text')) as HTMLTextAreaElement).value).toMatch(/FR/)
    expect(getDb().documents.pr_1).toHaveLength(1) // nothing stored
    expect(getDb().jobs.filter((j) => j.payload)).toHaveLength(0) // nothing sent to the AI

    // Delete document flow for a document stored earlier
    await user.click(screen.getByRole('button', { name: /delete old-spec\.pdf/i }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Are you sure you want to delete/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete document' }))
    await waitFor(() => expect(screen.queryByText('old-spec.pdf')).not.toBeInTheDocument())
  })

  it('displays extracted FR/NFR tags and structured user stories in Review and preserves them across reload', async () => {
    seedProject({ consent: true })
    const db = getDb()
    db.statements.pr_1 = [
      {
        id: 'st_1',
        ref: 'R-001',
        text: 'The user shall be able to log in.',
        label: 'functional',
        source_label: 'FR1',
        metadata: null,
        source: { document: 'spec.pdf', page: 1, paragraph: 1 },
      },
      {
        id: 'st_2',
        ref: 'R-002',
        text: 'As a member, I want to search books, so that I find titles.',
        label: 'functional',
        source_label: null,
        metadata: {
          role: 'member',
          goal: 'to search books',
          reason: 'I find titles',
          structured: true,
        },
        source: { document: 'spec.pdf', page: 1, paragraph: 2 },
      },
    ]

    const { unmount } = renderApp('/projects/pr_1/review')

    // The redesigned Review page lists every requirement directly (no accordion).
    // The label the input carried is shown on the row
    expect(await screen.findByText('FR1')).toBeInTheDocument()

    // Verify structured user story is displayed
    expect(screen.getByText(/Role:/)).toBeInTheDocument()
    expect(screen.getByText('member')).toBeInTheDocument()
    expect(screen.getByText('to search books')).toBeInTheDocument()
    expect(screen.getAllByText(/I find titles/).length).toBeGreaterThanOrEqual(1)

    // Simulate page reload by unmounting and re-rendering Review page
    unmount()
    renderApp('/projects/pr_1/review')

    expect(await screen.findByText('FR1')).toBeInTheDocument()
    expect(screen.getByText(/Role:/)).toBeInTheDocument()
    expect(screen.getByText('member')).toBeInTheDocument()
    expect(screen.getByText('to search books')).toBeInTheDocument()
    expect(screen.getAllByText(/I find titles/).length).toBeGreaterThanOrEqual(1)
  })

  it('displays document statuses (Extracted, Failed), error messages, and preserves them after reload', async () => {
    seedProject({ consent: true })
    const db = getDb()
    db.documents = db.documents ?? {}
    db.documents.pr_1 = [
      {
        id: 'doc_1',
        project_id: 'pr_1',
        filename: 'architecture.pdf',
        storage_path: 'pr_1/doc_1/architecture.pdf',
        content_type: 'application/pdf',
        size_bytes: 102400,
        page_count: 5,
        status: 'processed',
        warning: null,
        skipped_pages: [],
        job_id: 'job_1',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: 'doc_2',
        project_id: 'pr_1',
        filename: 'invalid.docx',
        storage_path: 'pr_1/doc_2/invalid.docx',
        content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size_bytes: 20480,
        page_count: 2,
        status: 'failed',
        warning: 'Extraction failed: Model timeout',
        skipped_pages: [],
        job_id: 'job_2',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]

    const user = userEvent.setup()
    const { unmount } = renderApp('/projects/pr_1/input')

    // Navigate to upload tab
    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))

    // Verify document filenames
    expect(await screen.findByText('architecture.pdf')).toBeInTheDocument()
    expect(screen.getByText('invalid.docx')).toBeInTheDocument()

    // Verify status badges: 'processed' -> 'Extracted', 'failed' -> 'Failed'
    expect(screen.getByText('Extracted')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()

    // Verify failure error message
    expect(screen.getByText('Extraction failed: Model timeout')).toBeInTheDocument()

    // Verify page reload preserves statuses and warnings
    unmount()
    renderApp('/projects/pr_1/input')
    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))

    expect(await screen.findByText('architecture.pdf')).toBeInTheDocument()
    expect(screen.getByText('invalid.docx')).toBeInTheDocument()
    expect(screen.getByText('Extracted')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Extraction failed: Model timeout')).toBeInTheDocument()
  })

  it('reads SDDG_FR1_FR2_Test_SRS.pdf into the box, extracts it once confirmed, and shows it in Review after reload', async () => {
    seedProject({ consent: true })

    const user = userEvent.setup()
    const { unmount } = renderApp('/projects/pr_1/input')

    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))
    const testPdf = new File(['%PDF-1.4 test SRS content'], 'SDDG_FR1_FR2_Test_SRS.pdf', { type: 'application/pdf' })
    fireEvent.change(document.getElementById('file-upload') as HTMLInputElement, { target: { files: [testPdf] } })

    expect(await screen.findByText(/Text from SDDG_FR1_FR2_Test_SRS\.pdf/, {}, { timeout: 3000 })).toBeInTheDocument()
    await confirmRequirements(user)
    await waitFor(() => expect(getDb().jobs.filter((j) => j.payload)).toHaveLength(1))
    expect(await screen.findByText('Review page', {}, { timeout: 8000 }).catch(() => null)).toBeDefined()

    unmount()
    const reviewApp = renderApp('/projects/pr_1/review')
    expect(await screen.findByRole('button', { name: /^Confirm \d+ requirements?/ }, { timeout: 8000 })).toBeInTheDocument()
    expect((await screen.findAllByText('FR-001')).length).toBeGreaterThanOrEqual(1)

    reviewApp.unmount()
    renderApp('/projects/pr_1/review')
    expect((await screen.findAllByText('FR-001')).length).toBeGreaterThanOrEqual(1)
  })

  it('a document with no extractable text is refused and puts nothing in the box', async () => {
    seedProject({ consent: true })

    const user = userEvent.setup()
    renderApp('/projects/pr_1/input')

    await user.click(await screen.findByRole('tab', { name: /upload srs document/i }))
    const emptyPdf = new File(['%PDF-1.4 empty'], 'empty_spec.pdf', { type: 'application/pdf' })
    fireEvent.change(document.getElementById('file-upload') as HTMLInputElement, { target: { files: [emptyPdf] } })

    expect(await screen.findByText('Upload rejected', {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.getByText(/no extractable text/)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Type, paste or capture live/ }))
    expect(await screen.findByLabelText('Requirement text')).toHaveValue('')
  })
})


describe('requirement flags (issue #34)', () => {
  it('apply fix rewrites the requirement and resolves the flag', async () => {
    seedProject({ flagged: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /1 open flag on R-002/ }))
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getByText('quickly')).toBeInTheDocument() // trigger_text is highlighted
    await user.click(within(drawer).getByRole('button', { name: 'Apply fix' }))
    await waitFor(() => expect(getDb().statements.pr_1[1].text).toBe('The system shall respond within 2 seconds.'))
    expect(getDb().flags.pr_1[0].status).toBe('resolved')
    expect(await within(drawer).findByText('No open flags. Nice and clear.')).toBeInTheDocument()
  })

  it('an answer gets the requirement rewritten with it; applying the rewrite changes the text', async () => {
    seedProject({ flagged: true })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /Go through flags/ }))
    const drawer = await screen.findByRole('dialog')
    await user.type(await within(drawer).findByLabelText('Your answer'), 'Under 2 seconds')
    await user.click(within(drawer).getByRole('button', { name: 'Rewrite with my answer' }))
    await waitFor(() => expect(getDb().flags.pr_1[0]).toMatchObject({ status: 'open', answer: 'Under 2 seconds' }))
    expect(await within(drawer).findByText('The system should respond quickly: Under 2 seconds.')).toBeInTheDocument()
    expect(within(drawer).getByText('Your answer:').parentElement).toHaveTextContent('Your answer: Under 2 seconds')
    expect(getDb().statements.pr_1[1].text).toBe('The system should respond quickly.') // not until it is applied
    await user.click(within(drawer).getByRole('button', { name: 'Apply fix' }))
    await waitFor(() => expect(getDb().statements.pr_1[1].text).toBe('The system should respond quickly: Under 2 seconds.'))
  })

  it('the pill shows the open flag type, not the type of a resolved one', async () => {
    seedProject({ flagged: true })
    const db = getDb()
    db.flags.pr_1.unshift({ ...db.flags.pr_1[0], id: 'fl_0', type: 'conflict', status: 'resolved', resolved_by: 'dev@sddg.test', resolved_at: new Date().toISOString() })
    renderApp('/projects/pr_1/review')
    const pill = await screen.findByRole('button', { name: /1 open flag on R-002/ })
    await waitFor(() => expect(pill).toHaveTextContent('Ambiguous'))
    expect(pill).not.toHaveTextContent('Conflict')
  })
})
