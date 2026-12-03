import { configure, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'
import { getExportedIds, markExported } from './exported'
import { buildResults, toggle } from './search'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

describe('search helpers', () => {
  it('toggle adds a missing value and removes a present one', () => {
    expect(toggle(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggle(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('a diagram whose elements are not known yet is searched by its title only', () => {
    const [r] = buildResults({ statements: [], items: [], diagrams: [{ id: 'dg_1', type: 'use_case', title: 'Main' }], flags: [], exportedIds: [] })
    expect(r.fields).toEqual(['Main'])
  })

  it('treats a corrupted exported list as empty', () => {
    localStorage.setItem('sddg.exported.diagrams', '{oops')
    expect(getExportedIds()).toEqual([])
  })

  it('ignores storage that refuses writes', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => markExported('dg_1')).not.toThrow()
    spy.mockRestore()
  })
})

describe('search page', () => {
  it('filters by status and diagram type, and toggles a filter off again', async () => {
    seedDiagram()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/search')
    expect(await screen.findByText('Library system · Use Case')).toBeInTheDocument()
    const exported = screen.getByRole('checkbox', { name: 'Exported' })
    await user.click(exported)
    expect(screen.queryByText('Library system · Use Case')).not.toBeInTheDocument()
    await user.click(exported)
    expect(screen.getByText('Library system · Use Case')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Use Case' }))
    expect(screen.queryByText('Librarian')).not.toBeInTheDocument()
  })

  it('waits for the diagram list before searching', async () => {
    seedDiagram()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(http.get('*/projects/:p/diagrams', async () => {
      await gate
      return HttpResponse.json([{ id: 'dg_1', project_id: 'pr_1', type: 'use_case', title: 'Library system · Use Case', created_at: new Date().toISOString() }])
    }))
    renderApp('/projects/pr_1/search')
    expect(await screen.findByRole('status', { name: 'Loading search' })).toBeInTheDocument()
    release()
    expect(await screen.findByText('Library system · Use Case')).toBeInTheDocument()
  })

  it('Enter on plain words does not jump anywhere', async () => {
    seedProject()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/search')
    await user.type(await screen.findByRole('searchbox', { name: 'Search' }), 'librarian{Enter}')
    expect(router.state.location.pathname).toBe('/projects/pr_1/search')
    expect(screen.queryByText('Not found')).not.toBeInTheDocument()
  })

  it('says when the project data cannot load', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/statements', () => HttpResponse.json({ detail: 'Data offline' }, { status: 500 })))
    renderApp('/projects/pr_1/search')
    expect(await screen.findByText("Couldn't load the project data")).toBeInTheDocument()
    expect(screen.getByText('Data offline')).toBeInTheDocument()
  })
})
