import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { getDb, save, type StoryRow } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const at = new Date().toISOString()
const story = (n: number, extra: Partial<StoryRow> = {}): StoryRow => ({
  id: `us_${n}`, project_id: 'pr_1', ref: `S-00${n}`, role: 'member', goal: `goal ${n}`, reason: `reason ${n}`,
  priority: 'should', estimate: null, status: 'todo', assignee_id: null, confirmations: [], statement_ids: ['st_1'],
  created_at: at, updated_at: at, ...extra,
})

function seedBacklog(stories: StoryRow[]) {
  seedProject()
  const db = getDb()
  db.statements.pr_1.push({ id: 'st_2', ref: 'R-002', text: 'Members shall reserve a book.', label: 'FR', source: { document: 'Pasted text', page: null, paragraph: 2 } })
  db.stories = stories
  db.nextStory.pr_1 = stories.length + 1
  save()
}

beforeAll(() => {
  // jsdom has no ResizeObserver (a Checkbox inside a form measures itself); stub just enough.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

describe('backlog loading errors', () => {
  it('shows the stories error', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/stories', () => HttpResponse.json({ detail: 'Stories offline' }, { status: 500 })))
    renderApp('/projects/pr_1/backlog')
    expect(await screen.findByText("Couldn't load the backlog")).toBeInTheDocument()
    expect(screen.getByText('Stories offline')).toBeInTheDocument()
  })

  it('shows the requirements error when only those fail', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/statements', () => HttpResponse.json({ detail: 'Statements offline' }, { status: 500 })))
    renderApp('/projects/pr_1/backlog')
    expect(await screen.findByText('Statements offline')).toBeInTheDocument()
  })
})

describe('backlog list', () => {
  it('filters by requirement and back to any, and says when nothing matches', async () => {
    seedBacklog([story(1), story(2, { statement_ids: ['st_2'], priority: 'must' })])
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/backlog')
    await screen.findByText('S-002')
    await user.selectOptions(screen.getByLabelText('Filter by requirement'), 'st_2')
    expect(router.state.location.search).toBe('?requirement=st_2')
    expect(screen.queryByText('S-001')).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Filter by priority'), 'could')
    expect(screen.getByText('No story matches these filters.')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Filter by requirement'), '')
    expect(router.state.location.search).toBe('')
  })

  it('Keep cancels a delete; failed status changes and deletes are explained on the row', async () => {
    seedBacklog([story(1)])
    server.use(
      http.patch('*/projects/:p/stories/:s', () => HttpResponse.json({ detail: 'Story is locked.' }, { status: 409 })),
      http.delete('*/projects/:p/stories/:s', () => HttpResponse.json({ detail: 'Cannot delete now.' }, { status: 409 })),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/backlog')
    await user.click(await screen.findByRole('button', { name: 'Delete S-001' }))
    await user.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('button', { name: 'Delete S-001', hidden: false })).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Status of S-001'), 'done')
    expect(await screen.findByText('Story is locked.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete S-001' }))
    await user.click(screen.getByRole('button', { name: 'Delete S-001' }))
    expect(await screen.findByText('Story is locked.')).toBeInTheDocument()
  })

  it('a failed delete is explained on the row', async () => {
    seedBacklog([story(1)])
    server.use(http.delete('*/projects/:p/stories/:s', () => HttpResponse.json({ detail: 'Cannot delete now.' }, { status: 409 })))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/backlog')
    await user.click(await screen.findByRole('button', { name: 'Delete S-001' }))
    await user.click(screen.getByRole('button', { name: 'Delete S-001' }))
    expect(await screen.findByText('Cannot delete now.')).toBeInTheDocument()
  })
})

describe('story dialog', () => {
  it('saves estimate, status, assignee and a changed requirement', async () => {
    seedBacklog([story(1, { statement_ids: ['st_1', 'st_2'] })])
    let body: Record<string, unknown> = {}
    server.use(http.patch('*/projects/:p/stories/:s', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...story(1), ...body })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/backlog')
    await user.click(await screen.findByRole('button', { name: 'Edit S-001' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Estimate/), '5')
    await user.selectOptions(within(dialog).getByLabelText('Status'), 'in_progress')
    await user.selectOptions(within(dialog).getByLabelText('Assignee'), within(dialog).getByRole('option', { name: 'dev@sddg.test' }))
    await user.click(within(dialog).getByRole('checkbox', { name: /R-002/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save story' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(body).toMatchObject({ estimate: 5, status: 'in_progress', statement_ids: ['st_1'] })
    expect(body.assignee_id).toBeTruthy()
  })

  it('submitting an incomplete story does nothing, and Cancel closes it', async () => {
    seedBacklog([story(1)])
    const user = userEvent.setup()
    renderApp('/projects/pr_1/backlog')
    await user.click(await screen.findByRole('button', { name: /New story/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('User role'), 'librarian')
    // The submit button is disabled, so submit the form directly (as a script or older browser could).
    fireEvent.submit(within(dialog).getByLabelText('User role').closest('form')!)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
