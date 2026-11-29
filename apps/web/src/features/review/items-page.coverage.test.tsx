/** White-box tests for the Building blocks page: trace lines, filters, paging, editing and Redraw. */
import { configure, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ExtractedItem } from '@/api/client'
import { getDb, save } from '@/mocks/db'
import type { FlagRow } from '@/mocks/flags'
import { server } from '@/mocks/node'
import { renderUseCase } from '@/mocks/render'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const AT = '2026-11-01T10:00:00.000Z'

const item = (over: Partial<ExtractedItem> & { id: string; name: string }): ExtractedItem => ({
  category: 'actor', description: null, origin: 'system-extracted', qualifiers: [], statement_ids: ['st_1'], ...over,
})
const flag = (over: Partial<FlagRow> & { id: string }): FlagRow => ({
  statement_id: 'st_2', type: 'ambiguous', reason: 'vague', trigger_text: 'quickly', related_statement_id: null,
  question: 'How fast?', answer: null, suggestion: null, status: 'open', resolved_by: null, resolved_at: null, ...over,
} as FlagRow)

/** pr_1 with two requirements (R-002 flagged twice), and items covering every row variant. */
function seedItems({ confirmed = false } = {}) {
  seedProject({ confirmed, flagged: true })
  const db = getDb()
  db.statements.pr_1[1].label = null
  db.items.pr_1 = [
    item({ id: 'it_1', name: 'Librarian', description: 'Runs the desk' }),
    item({ id: 'it_2', name: 'Issue book', category: 'process', origin: 'user-edited', qualifiers: ['low-confidence', 'minimal'] }),
    item({ id: 'it_3', name: 'Member', origin: 'user-added', statement_ids: [] }),
    item({ id: 'it_4', name: 'Book', category: 'entity', statement_ids: ['st_1', 'st_gone'] }),
  ]
  db.flags.pr_1 = [
    flag({ id: 'fl_1' }),
    flag({ id: 'fl_2' }), // same type again: listed once
    flag({ id: 'fl_3', type: 'incomplete', trigger_text: null }),
    flag({ id: 'fl_4', statement_id: 'st_1', type: 'conflict', status: 'resolved', resolved_by: 'dev@sddg.test', resolved_at: AT }),
  ]
  save()
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  vi.restoreAllMocks()
  window.innerWidth = 1024
})

const traces = () => document.querySelectorAll('svg.absolute path').length

describe('ItemsPage', () => {
  it('points to Choose diagrams when nothing was extracted yet', async () => {
    seedProject({ confirmed: true })
    getDb().items.pr_1 = []
    save()
    renderApp('/projects/pr_1/items')
    expect(await screen.findByText('No building blocks yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Choose diagrams' })).toHaveAttribute('href', '/projects/pr_1/generate')
  })

  it('lists requirements and items with their sources, origins, qualifiers and flags', async () => {
    seedItems()
    renderApp('/projects/pr_1/items')
    const reqs = await screen.findByRole('region', { name: 'Requirements' })
    expect(await within(reqs).findByText('FR3')).toBeInTheDocument()
    expect(within(reqs).getByText('quickly')).toHaveClass('wavy-amber')
    expect(await within(reqs).findByRole('button', { name: 'Ambiguous +2, 3 open flags on R-002' })).toHaveTextContent('Ambiguous +2')
    expect(within(reqs).getByRole('button', { name: 'Resolved, 0 open flags on R-001' })).toHaveTextContent('Resolved')

    const items = screen.getByRole('region', { name: 'Extracted items' })
    expect(await within(items).findByText('Runs the desk')).toBeInTheDocument()
    expect(within(items).getByText('Edited by you')).toBeInTheDocument()
    expect(within(items).getByText('Added by you')).toBeInTheDocument()
    expect(within(items).getByText('Low confidence')).toHaveAttribute('title', 'This may not be a real process. Check the wording.')
    expect(within(items).getByText('No source')).toBeInTheDocument()
    expect(within(items).getByText('…')).toBeInTheDocument()
    expect(within(items).getByRole('button', { name: 'All 4' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(items).getByRole('button', { name: 'Actors 2' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Redraw/ })).not.toBeInTheDocument()
  })

  it('traces a selected requirement to the items it produced, and clears it again', async () => {
    seedItems()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    const reqs = await screen.findByRole('region', { name: 'Requirements' })
    await screen.findByText('Runs the desk')
    expect(traces()).toBe(0)
    const r1 = within(reqs).getByRole('button', { name: /^R-001/ })
    await user.click(r1)
    expect(r1).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelectorAll('[data-dst]')).toHaveLength(3)
    expect(traces()).toBe(3)
    expect(document.querySelectorAll('svg.absolute circle')).toHaveLength(4)
    await user.click(r1)
    expect(r1).toHaveAttribute('aria-pressed', 'false')
    expect(traces()).toBe(0)
  })

  it('skips trace lines for items scrolled out of view, measures again on scroll, and draws none on narrow screens', async () => {
    seedItems()
    const user = userEvent.setup()
    const rect = (top: number) => ({ top, bottom: top + 20, left: 0, right: 100, height: 20, width: 100, x: 0, y: top, toJSON() {} }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.textContent === 'Book') return rect(-500)
      const name = this.querySelector?.('p')?.textContent
      if (name === 'Book') return rect(-500) // above the list's visible box
      if (name === 'Librarian') return rect(900) // below it
      return rect(0)
    })
    renderApp('/projects/pr_1/items')
    await screen.findByText('Runs the desk')
    await user.click(within(screen.getByRole('region', { name: 'Requirements' })).getByRole('button', { name: /^R-001/ }))
    expect(traces()).toBe(1) // only Issue book is in view

    // With no scrolling container around the rows, the grid itself is the visible box.
    const list = screen.getByText('Runs the desk').closest('.overflow-y-auto')!
    list.classList.remove('overflow-y-auto')
    list.dispatchEvent(new Event('scroll'))
    await waitFor(() => expect(traces()).toBe(1))

    window.innerWidth = 800
    list.dispatchEvent(new Event('scroll'))
    await waitFor(() => expect(traces()).toBe(0))
  })

  it('still traces when the browser has no ResizeObserver', async () => {
    seedItems()
    const saved = globalThis.ResizeObserver
    // @ts-expect-error simulating an older browser
    delete globalThis.ResizeObserver
    try {
      const user = userEvent.setup()
      renderApp('/projects/pr_1/items')
      await screen.findByText('Runs the desk')
      await user.click(within(screen.getByRole('region', { name: 'Requirements' })).getByRole('button', { name: /^R-001/ }))
      expect(traces()).toBe(3)
    } finally {
      globalThis.ResizeObserver = saved
    }
  })

  it('filters by category, with an empty category message', async () => {
    seedItems()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    const items = await screen.findByRole('region', { name: 'Extracted items' })
    await user.click(await within(items).findByRole('button', { name: 'Entities 1' }))
    await waitFor(() => expect(within(items).queryByText('Librarian')).not.toBeInTheDocument())
    expect(within(items).getByText('Book')).toBeInTheDocument()
    await user.click(within(items).getByRole('button', { name: 'Data flows 0' }))
    expect(await within(items).findByText('No data flow items were extracted.')).toBeInTheDocument()
  })

  it('says nothing was extracted when the list is empty but the project counts items', async () => {
    seedItems()
    server.use(http.get(`${API}/projects/pr_1/items`, () => HttpResponse.json({ items: [], total: 0, page: 1, page_size: 200, counts: {} })))
    renderApp('/projects/pr_1/items')
    expect(await screen.findByText('No items were extracted.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All 0' })).toBeInTheDocument()
  })

  it('shows loading, then the error when the items cannot be loaded', async () => {
    seedItems()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(
      http.get(`${API}/projects/pr_1/items`, async () => {
        await gate
        return HttpResponse.json({ detail: 'Database unavailable.' }, { status: 500 })
      }),
    )
    renderApp('/projects/pr_1/items')
    expect(await screen.findByText('Loading items…')).toBeInTheDocument()
    release()
    expect(await screen.findByText("Couldn't load the items")).toBeInTheDocument()
    expect(screen.getByText('Database unavailable.')).toBeInTheDocument()
  })

  it('pages through more than 200 items', async () => {
    seedItems()
    const pages: number[] = []
    server.use(
      http.get(`${API}/projects/pr_1/items`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page'))
        pages.push(page)
        return HttpResponse.json({ items: [item({ id: `it_p${page}`, name: `Actor on page ${page}` })], total: 450, page, page_size: 200, counts: { actor: 450 } })
      }),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    const nav = await screen.findByRole('navigation', { name: 'Pagination' })
    expect(nav).toHaveTextContent('1–200 of 450')
    expect(within(nav).getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await user.click(within(nav).getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('Actor on page 2')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('Actor on page 3')).toBeInTheDocument()
    expect(nav).toHaveTextContent('401–450 of 450')
    expect(within(nav).getByRole('button', { name: 'Next page' })).toBeDisabled()
    await user.click(within(nav).getByRole('button', { name: 'Previous page' }))
    expect(await screen.findByText('Actor on page 2')).toBeInTheDocument()
    expect(pages.slice(0, 3)).toEqual([1, 2, 3])
  })

  it('edits an item, with validation, a spinner and a redraw hint on confirmed projects', async () => {
    seedItems({ confirmed: true })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let body: unknown
    server.use(
      http.patch(`${API}/projects/pr_1/items/:id`, async ({ request }) => {
        body = await request.json()
        await gate
        const it = getDb().items.pr_1.find((i) => i.id === 'it_1')!
        it.name = 'Head librarian'
        it.description = null
        save()
        return HttpResponse.json(it)
      }),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: 'Edit Librarian' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit actor' })
    expect(within(dialog).getByText(/Generate again to redraw your diagrams/)).toBeInTheDocument()
    const save_ = within(dialog).getByRole('button', { name: 'Save changes' })
    expect(save_).toBeDisabled()
    const name = within(dialog).getByLabelText('Name')
    await user.clear(name)
    expect(within(dialog).getByText('Name cannot be empty.')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    await user.type(name, ' Head librarian ')
    await user.clear(within(dialog).getByLabelText('Description'))
    await user.click(save_)
    expect(await within(dialog).findByLabelText('Saving')).toBeInTheDocument()
    release()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(body).toEqual({ name: 'Head librarian', description: null })
    expect(await screen.findByText('Head librarian')).toBeInTheDocument()
  })

  it('keeps the dialog open with the server error, and closes on Cancel or Escape', async () => {
    seedItems()
    server.use(http.patch(`${API}/projects/pr_1/items/:id`, () => HttpResponse.json({ detail: 'Someone else changed it.' }, { status: 409 })))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: 'Edit Issue book' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit process' })
    expect(within(dialog).queryByText(/Generate again/)).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Description'), 'Lends a book')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await within(dialog).findByText('Someone else changed it.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Edit Member' }))
    await screen.findByRole('dialog', { name: 'Edit actor' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('opens the flags drawer for a requirement and closes it', async () => {
    seedItems()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: /3 open flags on R-002$/ }))
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getAllByText(/R-002/).length).toBeGreaterThan(0)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('hides editing from a Viewer', async () => {
    seedItems()
    server.use(
      http.get(`${API}/projects/pr_1`, () =>
        HttpResponse.json({
          id: 'pr_1', name: 'Library system', role: 'viewer', is_owner: false, archived_at: null, archived_by: null, client_name: null,
          contact_email: null, created_at: AT, updated_at: AT, statement_count: 2, item_count: 4, extraction: null, confirmed: false,
          diagram_count: 0, extracted_nodes: [],
        }),
      ),
    )
    renderApp('/projects/pr_1/items')
    expect(await screen.findByText('Runs the desk')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument()
  })

  it('redraws the generated diagram types (not package diagrams) and follows the new job', async () => {
    seedDiagram()
    const at = new Date().toISOString()
    getDb().diagrams.push(
      { id: 'dg_2', project_id: 'pr_1', type: 'use_case', title: 'Use Case v2', created_at: at, parent_id: 'dg_1', instruction: 'x', svg: renderUseCase({ system: 'S', actors: [], cases: [], links: [] }) },
      { id: 'dg_p', project_id: 'pr_1', type: 'package', title: 'Packages', created_at: at, parent_id: null, instruction: null, svg: '<svg/>' },
    )
    save()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let sent: unknown
    server.use(
      http.post(`${API}/projects/pr_1/generations`, async ({ request }) => {
        sent = await request.json()
        await gate
        return HttpResponse.json({ id: 'job_r', kind: 'generation', status: 'queued', progress: { step: 0, total: 2, label: 'Queued' }, created_at: at }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: 'Redraw 1 diagram' }))
    expect(await screen.findByLabelText('Starting')).toBeInTheDocument()
    release()
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
    expect(router.state.location.search).toBe('?job=job_r')
    expect(sent).toEqual({ diagram_types: ['use_case'] })
  })

  it('shows why a redraw could not start', async () => {
    seedDiagram()
    server.use(http.post(`${API}/projects/pr_1/generations`, () => HttpResponse.json({ detail: 'Confirm the requirements before generating.' }, { status: 409 })))
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/items')
    await user.click(await screen.findByRole('button', { name: 'Redraw 1 diagram' }))
    expect(await screen.findByText('Confirm the requirements before generating.')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/pr_1/items')
  })
})
