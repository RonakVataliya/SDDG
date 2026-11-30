/**
 * The diagram viewer's remaining paths: load errors, versions, tracing a clicked shape, AI edits, the PNG fallback,
 * style previews, moved versions, package diagrams, zoom, and the layout editor's guards.
 */
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb, save, type DiagramRow } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderUseCase } from '@/mocks/render'
import { renderApp } from '@/test/render'
import { seedDiagram } from '@/test/seed'
import { DEFAULT_STYLE } from './style'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL
const png = () => new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })

/** dg_1 plus an edited version dg_2 made from it; the model also has an assumed use case with no requirement. */
function seedVersions() {
  seedDiagram()
  const db = getDb()
  const first = db.diagrams[0]
  first.model!.cases.push({ id: 'it_9', name: 'Pay fine', assumed: true })
  first.svg = renderUseCase(first.model!)
  const later = new Date(Date.now() + 1000).toISOString()
  db.diagrams.push({ ...first, id: 'dg_2', parent_id: 'dg_1', instruction: 'Add Pay fine', created_at: later } as DiagramRow)
  // An older sibling edit of dg_1: the newest child is the one the version path follows.
  db.diagrams.push({ ...first, id: 'dg_3', parent_id: 'dg_1', instruction: 'Rename it', created_at: new Date(Date.now() + 500).toISOString() } as DiagramRow)
  save()
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:img')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
  vi.restoreAllMocks()
})

describe('ViewerPage', () => {
  it('shows the not-found page for a missing diagram and an error for a failed load', async () => {
    seedDiagram()
    const first = renderApp('/projects/pr_1/diagrams/dg_missing')
    expect(await screen.findByText('This diagram does not exist, or you do not have access to it.')).toBeInTheDocument()
    first.unmount()
    server.use(http.get(`${API}/diagrams/dg_1`, () => HttpResponse.json({ detail: 'Database unavailable.' }, { status: 500 })))
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByText("Couldn't load the diagram")).toBeInTheDocument()
  })

  it('traces a clicked shape to its requirements, shows an assumed one, and clears on the background', async () => {
    seedVersions()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    const picture = await screen.findByRole('img', { name: /version 1/ })
    await user.click(picture.querySelector('[data-element-id="it_1"] circle')!)
    expect(screen.getByText('Selected · actor')).toBeInTheDocument()
    expect(screen.getByText('The librarian shall issue a book to a member.')).toBeInTheDocument()
    expect(picture.querySelector('[data-element-id="it_1"]')).toHaveAttribute('data-selected')
    await user.click(picture.querySelector('[data-element-id="it_9"] ellipse')!)
    expect(screen.getByText('Selected · use case')).toBeInTheDocument()
    expect(screen.getByText(/No source requirement/)).toBeInTheDocument()
    expect(picture.querySelector('[data-element-id="it_1"]')).not.toHaveAttribute('data-selected')
    await user.click(picture)
    expect(screen.queryByText(/Selected ·/)).not.toBeInTheDocument() // nothing selected: the inspector is gone
  })

  it('shows an earlier version with a link to the latest and to the later edit, and the latest as edited', async () => {
    seedVersions()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByText(/You’re looking at an earlier version/)).toBeInTheDocument()
    expect(screen.getByText(/Version 1 of 2 ·/)).toBeInTheDocument()
    const thread = screen.getByRole('list', { name: 'Changes to this diagram' })
    expect(within(thread).getByRole('link', { name: 'View version 2' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Your diagrams' })).getByText('Add Pay fine')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Go to the latest' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_2'))
    expect(await screen.findByText('Version 2, showing now')).toBeInTheDocument()
    expect(screen.getByText(/Version 2 of 2 · Edited/)).toBeInTheDocument()
  })

  it('shows a diagram missing from the project list as a single version', async () => {
    seedDiagram()
    server.use(http.get(`${API}/projects/pr_1/diagrams`, () => HttpResponse.json([])))
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByText(/^Generated/)).toBeInTheDocument()
    expect(screen.queryByText(/Version 1 of/)).not.toBeInTheDocument()
  })

  it('still shows the diagram when the project list cannot load, and traces without statements', async () => {
    seedVersions()
    server.use(
      http.get(`${API}/projects/pr_1/diagrams`, () => HttpResponse.json({ detail: 'down' }, { status: 500 })),
      http.get(`${API}/diagrams/dg_1`, async () => {
        const { diagramView } = await import('@/mocks/db')
        const view = diagramView(getDb().diagrams[0])
        return HttpResponse.json({ ...view, statements: undefined })
      }),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    const picture = await screen.findByRole('img', { name: /version 1/ })
    await user.click(picture.querySelector('[data-element-id="it_1"] circle')!)
    expect(screen.getByText(/No source requirement/)).toBeInTheDocument()
  })

  it('asks before leaving with moved elements, naming how many moved', async () => {
    seedDiagram()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/diagrams/dg_1')
    const move = await screen.findByRole('button', { name: /Move elements/ })
    await waitFor(() => expect(move).toBeEnabled())
    await user.click(move)
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Librarian (actor)' }), { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Issue book (use case)' }), { key: 'ArrowRight' })
    await user.click(screen.getByRole('link', { name: 'Generate again' }))
    expect(await screen.findByText(/2 elements have moved since the last save/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Stay and keep moving' }))
    expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_1')
  })

  it('applies an AI edit and opens the new version, counting characters as they are typed', async () => {
    seedDiagram()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const user = userEvent.setup()
    server.use(http.post(`${API}/diagrams/dg_1/revisions`, async () => {
      await gate
      const d = getDb().diagrams[0]
      const row = { ...d, id: 'dg_new', parent_id: 'dg_1', instruction: 'Add Member', created_at: new Date(Date.now() + 1000).toISOString() } as DiagramRow
      getDb().diagrams.push(row)
      save()
      return HttpResponse.json({ ...row, model: undefined, elements: [], statements: [] }, { status: 201 })
    }))
    const { router } = renderApp('/projects/pr_1/diagrams/dg_1')
    const box = await screen.findByLabelText('Describe a change to the diagram')
    expect(screen.getByRole('list', { name: 'Changes to this diagram' })).toBeEmptyDOMElement()
    fireEvent.change(box, { target: { value: 'x'.repeat(400) } })
    expect(screen.getByText('400 / 500')).toHaveClass('text-amber')
    fireEvent.change(box, { target: { value: 'x'.repeat(480) } })
    expect(screen.getByText('480 / 500')).toHaveClass('text-danger')
    fireEvent.change(box, { target: { value: '   ' } })
    fireEvent.submit(box.closest('form')!) // blank: nothing sent
    await user.clear(box)
    await user.type(box, ' Add Member ')
    expect(screen.getByText('12 / 500')).toHaveClass('text-slate')
    await user.click(screen.getByRole('button', { name: 'Apply change' }))
    expect(await screen.findAllByText('Updating the diagram…')).toHaveLength(2)
    fireEvent.submit(box.closest('form')!) // already sending: ignored
    release()
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_new'))
  })

  it('keeps the text after a failed edit and clears the error once the text changes', async () => {
    seedDiagram()
    server.use(http.post(`${API}/diagrams/dg_1/revisions`, () => HttpResponse.json({ detail: 'The AI could not apply that.' }, { status: 422 })))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    const box = await screen.findByLabelText('Describe a change to the diagram')
    await user.type(box, 'Remove everything{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('The AI could not apply that.')
    expect(box).toHaveValue('Remove everything')
    await user.type(box, '!')
    expect(screen.queryByText('The AI could not apply that.')).not.toBeInTheDocument()
  })

  it('shows the PNG for a version with a saved look, and the style preview while previewing', async () => {
    seedDiagram()
    server.use(
      http.get(`${API}/diagrams/dg_1/style`, () => HttpResponse.json({ ...DEFAULT_STYLE, preset: 'dark', background: '#1E1E24', fill: '#2B2D36', text: '#F5F5F5', line: '#A0A4B0' })),
      http.get(`${API}/diagrams/dg_1/export`, () => png()),
      http.post(`${API}/diagrams/dg_1/preview`, () => png()),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByRole('img', { name: 'Library system · Use Case' })).toHaveAttribute('src', 'blob:img')
    expect(screen.queryByText(/click a shape to see its source/)).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Preview' }))
    expect(await screen.findByRole('img', { name: /style preview/ })).toBeInTheDocument()
  })

  it.each([
    [424, 'Diagram renderer unavailable, try again in a minute.'],
    [500, 'Request failed (500).'],
  ])('explains a PNG that fails with %i', async (status, message) => {
    seedDiagram()
    getDb().diagrams[0].svg = ''
    save()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(http.get(`${API}/diagrams/dg_1/export`, async () => {
      await gate
      return HttpResponse.json({ detail: status === 424 ? 'Kroki down' : undefined }, { status })
    }))
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByLabelText('Loading the diagram image')).toBeInTheDocument()
    release()
    expect(await screen.findByText("Couldn't load the diagram image")).toBeInTheDocument()
    expect(screen.getByText(message)).toBeInTheDocument()
  })

  it('draws a moved version in the browser and exports what is on screen', async () => {
    seedDiagram()
    getDb().diagrams[0].layout = { it_1: [300, 120] }
    save()
    const saved: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download)
    })
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByText(/were moved by hand, so it keeps the standard look/)).toBeInTheDocument()
    expect(screen.getByRole('group', { name: /version 1/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /export/i }))
    await user.click(await screen.findByRole('menuitem', { name: /SVG vector/ }))
    await waitFor(() => expect(saved).toEqual(['library-system-use-case.svg']))
  })

  it('zooms and resets the view', async () => {
    seedDiagram()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    await screen.findByRole('img', { name: /version 1/ })
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await user.click(screen.getByRole('button', { name: 'Zoom out' }))
    await user.click(screen.getByRole('button', { name: 'Reset view' }))
    expect(screen.getByRole('img', { name: /version 1/ })).toBeInTheDocument()
  })

  it('sends package diagrams back to System design instead of offering AI edits', async () => {
    seedDiagram()
    Object.assign(getDb().diagrams[0], { type: 'package', title: 'Packages', model: undefined })
    save()
    renderApp('/projects/pr_1/diagrams/dg_1')
    expect(await screen.findByRole('link', { name: 'Change it in System design' })).toHaveAttribute('href', '/projects/pr_1/design?tab=decomposition')
    expect(within(screen.getByRole('region', { name: 'Diagram' })).getByText(/^Drawn/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Generate again' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Your diagrams' })).getByText('Drawn')).toBeInTheDocument()
    expect(screen.queryByLabelText('Describe a change to the diagram')).not.toBeInTheDocument()
  })
})

describe('LayoutEditor guards', () => {
  it('warns before closing the tab, counts moved elements, ignores moves while saving and clears a failed save on the next move', async () => {
    seedDiagram()
    let calls = 0
    let release!: () => void
    server.use(http.post(`${API}/diagrams/dg_1/layout`, async () => {
      calls++
      if (calls === 1) return HttpResponse.json({ detail: 'Positions must be numbers.' }, { status: 422 })
      await new Promise<void>((r) => (release = r))
      return HttpResponse.json({ detail: 'still no' }, { status: 422 })
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/diagrams/dg_1')
    await user.click(await screen.findByRole('button', { name: /Move elements/ }))
    const librarian = await screen.findByRole('button', { name: 'Librarian (actor)' })
    const issue = screen.getByRole('button', { name: 'Issue book (use case)' })
    fireEvent.keyDown(librarian, { key: 'ArrowRight' })
    fireEvent.keyDown(issue, { key: 'ArrowDown' })
    expect(screen.getByText('2 elements moved, not saved yet.')).toBeInTheDocument()
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Save positions' }))
    expect(await screen.findByText('The new positions were not saved')).toBeInTheDocument()
    fireEvent.keyDown(issue, { key: 'ArrowUp' })
    expect(screen.queryByText('The new positions were not saved')).not.toBeInTheDocument()
    expect(screen.getByText('1 element moved, not saved yet.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save positions' }))
    expect(await screen.findByText('Saving the new positions…')).toBeInTheDocument()
    fireEvent.keyDown(librarian, { key: 'ArrowRight' }) // ignored while saving
    fireEvent.click(screen.getByRole('button', { name: 'Save positions' })) // disabled: no second save
    expect(screen.getByText('1 element moved, not saved yet.')).toBeInTheDocument()
    release()
    expect(await screen.findByText('The new positions were not saved')).toBeInTheDocument()
    expect(calls).toBe(2)
  })
})
