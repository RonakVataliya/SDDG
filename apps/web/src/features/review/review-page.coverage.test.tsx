/** White-box tests for the Review step: the list, filters, editing, adding, deleting and the confirm panel. */
import { configure, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Project, RequirementStatement } from '@/api/client'
import * as toastModule from '@/lib/toast'
import { getDb, save } from '@/mocks/db'
import type { FlagRow } from '@/mocks/flags'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const AT = '2026-11-01T10:00:00.000Z'
const src = { document: 'Pasted text', page: null, paragraph: 1 }

const flag = (over: Partial<FlagRow> & { id: string }): FlagRow => ({
  statement_id: 'st_2', type: 'ambiguous', reason: 'vague', trigger_text: 'quickly', related_statement_id: null,
  question: 'How fast?', answer: null, suggestion: null, status: 'open', resolved_by: null, resolved_at: null, ...over,
} as FlagRow)

/** Four requirements covering every label and metadata variant, with flags and linked stories. */
function seedReview({ confirmed = false } = {}) {
  seedProject({ confirmed })
  const db = getDb()
  db.statements.pr_1 = [
    { id: 'st_1', ref: 'R-001', text: 'The librarian shall issue a book to a member.', label: 'FR3', source: src, revision: 1 },
    {
      id: 'st_2', ref: 'R-002', text: 'As a member, I want to search quickly, so that I find books.', label: 'functional', source: src, revision: 1,
      source_label: 'US-7', metadata: { structured: true, role: 'member', goal: 'search quickly', reason: 'I find books' },
    },
    { id: 'st_3', ref: 'R-003', text: 'As a guest, I want to browse.', label: 'unknown', source: src, metadata: { structured: true, role: 'guest', goal: 'browse' } },
    { id: 'st_4', ref: 'R-X', text: 'Fines are charged per day.', label: null, source: src, metadata: { structured: true } },
  ] as RequirementStatement[]
  db.flags.pr_1 = [
    flag({ id: 'fl_1' }),
    flag({ id: 'fl_2' }),
    flag({ id: 'fl_3', type: 'incomplete', trigger_text: null }),
    flag({ id: 'fl_4', statement_id: 'st_1', type: 'conflict', status: 'resolved', resolved_by: 'dev@sddg.test', resolved_at: AT }),
  ]
  save()
  server.use(
    http.get(`${API}/projects/pr_1/stories`, () =>
      HttpResponse.json({ stories: [{ ref: 'S-001', statement_ids: ['st_2'] }, { ref: 'S-002', statement_ids: ['st_2', 'st_3'] }, { ref: 'S-003', statement_ids: [] }] }),
    ),
  )
}

const project = (over: Partial<Project> = {}): Project => ({
  id: 'pr_1', name: 'Library system', role: 'owner', is_owner: true, archived_at: null, archived_by: null, client_name: null,
  contact_email: null, created_at: AT, updated_at: AT, statement_count: 4, item_count: 0, extraction: null, confirmed: false,
  diagram_count: 0, extracted_nodes: [], ...over,
})
const projectIs = (over: Partial<Project>) => server.use(http.get(`${API}/projects/pr_1`, () => HttpResponse.json(project(over))))

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const rowOf = (ref: string) => screen.getAllByRole('listitem').find((li) => li.querySelector('span')?.textContent === ref)!

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => vi.restoreAllMocks())

describe('ReviewPage: reading', () => {
  it('shows a loader until the requirements arrive', async () => {
    seedReview()
    const gate = deferred()
    server.use(http.get(`${API}/projects/pr_1/statements`, async () => {
      await gate.promise
      return HttpResponse.json(getDb().statements.pr_1)
    }))
    renderApp('/projects/pr_1/review')
    expect(await screen.findByText('Loading requirements…')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText('Fines are charged per day.')).toBeInTheDocument()
  })

  it('points back to Requirements when there is nothing to review', async () => {
    seedProject()
    getDb().statements.pr_1 = []
    save()
    renderApp('/projects/pr_1/review')
    expect(await screen.findByText('Nothing to review yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to Requirements' })).toHaveAttribute('href', '/projects/pr_1/input')
  })

  it('lists requirements with their type, input ID, story fields, linked stories and flags', async () => {
    seedReview()
    renderApp('/projects/pr_1/review')
    await screen.findByText('Fines are charged per day.')
    expect(within(rowOf('R-001')).getByText('FR3')).toBeInTheDocument()
    const r2 = rowOf('R-002')
    expect(within(r2).getByText('FR')).toBeInTheDocument()
    expect(within(r2).getByText('US-7')).toBeInTheDocument()
    expect(r2).toHaveTextContent('Role: member · Goal: search quickly · Reason: I find books')
    expect(within(r2).getByText('quickly')).toHaveClass('wavy-amber')
    expect(within(r2).getByRole('link', { name: 'S-001' })).toHaveAttribute('href', '/projects/pr_1/backlog?requirement=st_2')
    expect(r2).toHaveTextContent('Stories: S-001, S-002')
    expect(await within(r2).findByRole('button', { name: /3 open flags on R-002$/ })).toBeInTheDocument()
    const r3 = rowOf('R-003')
    expect(r3).toHaveTextContent('Role: guest · Goal: browse')
    expect(r3).not.toHaveTextContent('Reason')
    expect(r3).toHaveTextContent('Stories: S-002')
    expect(rowOf('R-X')).not.toHaveTextContent('Role:')
    expect(screen.getByRole('button', { name: 'Flagged 1' })).toBeInTheDocument()

    const panel = screen.getByText('Ready to confirm?').parentElement!
    expect(within(panel).getByText('Open flags').nextElementSibling).toHaveTextContent('3')
    expect(within(panel).getByText('1 ambiguous')).toBeInTheDocument()
    expect(within(panel).getByText('1 incomplete')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Confirm 4 requirements' })).toBeEnabled()
  })

  it('filters to flagged requirements and by text, and says when nothing matches', async () => {
    seedReview()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await screen.findByText('Fines are charged per day.')
    await user.click(await screen.findByRole('button', { name: 'Flagged 1' }))
    expect(screen.queryByText('Fines are charged per day.')).not.toBeInTheDocument()
    expect(screen.getByText(/I want to search/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'All' }))
    await user.type(screen.getByLabelText('Filter requirements'), '  r-x ')
    expect(screen.getByText('Fines are charged per day.')).toBeInTheDocument()
    expect(screen.queryByText(/I want to search/)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Filter requirements'), 'nothing like this')
    expect(screen.getByText('No requirements match.')).toBeInTheDocument()
  })

  it('scrolls to and marks the requirement named in the address', async () => {
    seedReview()
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    renderApp('/projects/pr_1/review?requirement=R-003')
    await screen.findByText('Fines are charged per day.')
    expect(rowOf('R-003')).toHaveAttribute('aria-current', 'true')
    expect(rowOf('R-001')).not.toHaveAttribute('aria-current')
    expect(scroll).toHaveBeenCalledWith({ block: 'center' })
  })

  it('opens the flags drawer from a pill and from the panel', async () => {
    seedReview()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /3 open flags on R-002$/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Go through flags' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('handles a project whose count is ahead of its list and whose flags are not in yet', async () => {
    seedReview()
    getDb().statements.pr_1 = []
    save()
    projectIs({ statement_count: 2 })
    server.use(
      http.get(`${API}/projects/pr_1/flags`, () => new Promise(() => {})),
      http.get(`${API}/projects/pr_1/flags/summary`, () => new Promise(() => {})),
    )
    renderApp('/projects/pr_1/review')
    expect(await screen.findByText('No requirements match.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm 0 requirements' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Go through flags' })).not.toBeInTheDocument()
  })

  it('says the requirements could not be loaded, offers to try again, and shows no confirm button', async () => {
    seedReview()
    let fail = true
    server.use(
      http.get(`${API}/projects/pr_1/statements`, () =>
        fail ? HttpResponse.json({ detail: 'The database is not reachable.' }, { status: 500 }) : undefined,
      ),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    expect(await screen.findByText("Couldn't load the requirements")).toBeInTheDocument()
    expect(screen.getByText(/The database is not reachable\./)).toBeInTheDocument()
    expect(screen.queryByText('No requirements match.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('region', { name: 'Requirements' })).toBeInTheDocument()
  })

  it('lets a Viewer read but not change or confirm', async () => {
    seedReview()
    projectIs({ role: 'viewer', is_owner: false })
    renderApp('/projects/pr_1/review')
    await screen.findByText('Fines are charged per day.')
    expect(screen.queryByRole('button', { name: /Add requirement/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit R-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument()
  })
})

describe('ReviewPage: editing', () => {
  it('edits text and type, shows the new revision, and refuses empty text', async () => {
    seedReview()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Edit R-X' }))
    const box = screen.getByLabelText('Requirement text')
    const saveBtn = screen.getByRole('button', { name: 'Save' })
    expect(saveBtn).toBeDisabled()
    expect(screen.getByRole('radiogroup', { name: 'Type' }).querySelector('[aria-checked="true"]')).toBeNull()
    await user.clear(box)
    expect(screen.getByText('Requirement text can’t be empty.')).toBeInTheDocument()
    await user.type(box, 'Fines are charged per day.')
    expect(saveBtn).toBeDisabled() // unchanged
    await user.click(screen.getByRole('radio', { name: 'Non-functional' }))
    expect(saveBtn).toBeEnabled()
    await user.click(saveBtn)
    expect(await screen.findByText('rev 2 · Saved')).toHaveAttribute('role', 'status')
    expect(getDb().statements.pr_1[3]).toMatchObject({ label: 'non_functional', revision: 2 })
    expect(within(rowOf('R-X')).getByText('NFR')).toBeInTheDocument()
  })

  it('cancels an edit, and shows a spinner then the server error on a failed save', async () => {
    seedReview()
    const gate = deferred()
    server.use(http.patch(`${API}/projects/pr_1/statements/:id`, async () => {
      await gate.promise
      return HttpResponse.json({ detail: 'This requirement was deleted.' }, { status: 404 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Edit R-002' }))
    expect(screen.getByRole('radio', { name: 'Functional' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Requirement text')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit R-002' }))
    await user.type(screen.getByLabelText('Requirement text'), ' Today.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByLabelText('Saving')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText('This requirement was deleted.')).toBeInTheDocument()
  })

  it('resolves a conflict whose current version has no revision number, and confirms with a toast', async () => {
    seedReview()
    const toast = vi.spyOn(toastModule, 'toast')
    const bodies: unknown[] = []
    server.use(http.patch(`${API}/projects/pr_1/statements/:id`, async ({ request }) => {
      const body = await request.json()
      bodies.push(body)
      if (bodies.length === 1) {
        const current = { ...getDb().statements.pr_1[0], text: 'The librarian shall issue two books.' }
        delete (current as { revision?: number }).revision
        return HttpResponse.json(
          { detail: 'conflict', code: 'edit_conflict', changed_by: 'Priya', changed_at: AT, base_revision: 1, current },
          { status: 409 },
        )
      }
      return HttpResponse.json({ ...getDb().statements.pr_1[0], text: 'merged', revision: 3 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Edit R-001' }))
    await user.type(screen.getByLabelText('Requirement text'), ' Today.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const dialog = await screen.findByRole('dialog')
    expect(screen.queryByText('conflict')).not.toBeInTheDocument() // a conflict is not shown as an error
    await user.click(within(dialog).getByRole('button', { name: 'Copy my change on top' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save as rev 3' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved R-001 as revision 3'))
    expect(bodies[1]).toMatchObject({ base_revision: 2, resolves_conflict: true })
    expect(bodies[1]).not.toHaveProperty('label')
  })

  it('deletes a requirement after confirmation, keeps it on Keep, and shows a failed delete', async () => {
    seedReview()
    const gate = deferred()
    let calls = 0
    server.use(http.delete(`${API}/projects/pr_1/statements/:id`, async () => {
      calls++
      await gate.promise
      return calls === 1
        ? HttpResponse.json({ detail: 'Could not delete it.' }, { status: 500 })
        : new HttpResponse(null, { status: 204 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Delete R-001' }))
    await user.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('button', { name: 'Keep' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete R-001' }))
    await user.click(screen.getByRole('button', { name: /^Delete R-001$/ }))
    expect(await screen.findByLabelText('Deleting')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText('Could not delete it.')).toBeInTheDocument()
    expect(calls).toBe(1)
  })
})

describe('ReviewPage: adding', () => {
  it('adds with Enter using the next free number, ignores empty input, and closes on Escape', async () => {
    seedReview()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /Add requirement/ }))
    expect(screen.getByText('R-004')).toBeInTheDocument()
    const input = screen.getByLabelText('New requirement')
    await user.type(input, '   {Enter}')
    expect(screen.getByLabelText('New requirement')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'User story' }))
    await user.clear(input)
    await user.type(input, 'Members can renew a loan.{Enter}')
    await waitFor(() => expect(screen.queryByLabelText('New requirement')).not.toBeInTheDocument())
    expect(getDb().statements.pr_1.at(-1)).toMatchObject({ text: 'Members can renew a loan.', label: 'user_story' })

    await user.click(screen.getByRole('button', { name: /Add requirement/ }))
    await user.type(screen.getByLabelText('New requirement'), 'x{Escape}')
    expect(screen.queryByLabelText('New requirement')).not.toBeInTheDocument()
  })

  it('shows a spinner then the error when adding fails, and cancels with the button', async () => {
    seedReview()
    const gate = deferred()
    server.use(http.post(`${API}/projects/pr_1/statements`, async () => {
      await gate.promise
      return HttpResponse.json({ detail: 'Requirement text can’t be empty.' }, { status: 422 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: /Add requirement/ }))
    await user.type(screen.getByLabelText('New requirement'), 'Something')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByLabelText('Adding')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByText('Requirement text can’t be empty.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('New requirement')).not.toBeInTheDocument()
  })
})

describe('ReviewPage: confirming', () => {
  it('confirms the list, then offers Choose diagrams', async () => {
    seedReview()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Confirm 4 requirements' }))
    expect(await screen.findByText('4 requirements confirmed')).toBeInTheDocument()
    expect(screen.getByText(/Confirmed .*\. Editing a requirement asks you to confirm again\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Choose diagrams/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
  })

  it('leaves out the time when the confirmation has none', async () => {
    seedReview({ confirmed: true })
    projectIs({ confirmed: true, confirmed_at: null })
    renderApp('/projects/pr_1/review')
    const line = await screen.findByText('Editing a requirement asks you to confirm again.')
    expect(line).not.toHaveTextContent('Confirmed')
  })

  it('shows a spinner then why the confirmation failed', async () => {
    seedReview()
    const gate = deferred()
    server.use(http.post(`${API}/projects/pr_1/confirmation`, async () => {
      await gate.promise
      return HttpResponse.json({ detail: 'Add some requirements first.' }, { status: 409 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/review')
    await user.click(await screen.findByRole('button', { name: 'Confirm 4 requirements' }))
    expect(await screen.findByLabelText('Confirming')).toBeInTheDocument()
    gate.resolve()
    expect(await screen.findByRole('alert')).toHaveTextContent('Add some requirements first.')
  })
})
