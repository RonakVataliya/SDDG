import { QueryClientProvider } from '@tanstack/react-query'
import { configure, act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import type { Project } from '@/api/client'
import { AuthProvider } from '@/features/auth/auth-context'
import { makeAdmin, resetAdminMock } from '@/mocks/admin'
import { getDb, save } from '@/mocks/db'
import { server } from '@/mocks/node'
import { createQueryClient } from '@/lib/query-client'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'
import { AppLayout } from './app-layout'
import { WorkspaceIndex } from './workspace-layout'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const API = 'http://localhost/api/v1'

describe('opening a project picks the step it is waiting on', () => {
  it('a project with no requirements opens on the input step', async () => {
    const at = new Date().toISOString()
    getDb().projects.push({ id: 'pr_1', name: 'Empty', owner: 'dev@sddg.test', created_at: at, updated_at: at, confirmed_at: null })
    save()
    const { router } = renderApp('/projects/pr_1')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/input'))
  })

  it('unconfirmed requirements open the review step', async () => {
    seedProject()
    const { router } = renderApp('/projects/pr_1')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/review'))
  })

  it('confirmed requirements with no diagrams open the generate step', async () => {
    seedProject({ confirmed: true })
    const { router } = renderApp('/projects/pr_1')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
  })

  it('a project with diagrams waits for the list, then opens the newest diagram', async () => {
    seedDiagram()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(
      http.get(`${API}/projects/:id/diagrams`, async () => {
        await gate
        return HttpResponse.json([{ id: 'dg_1', project_id: 'pr_1', type: 'use_case', title: 'T', created_at: new Date().toISOString() }])
      }),
    )
    const { router } = renderApp('/projects/pr_1')
    expect(await screen.findByRole('heading', { name: 'Library system' })).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/pr_1')
    release()
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_1'))
  })

  it('goes to generate if the diagram list comes back empty', async () => {
    seedDiagram()
    server.use(http.get(`${API}/projects/:id/diagrams`, () => HttpResponse.json([])))
    const { router } = renderApp('/projects/pr_1')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
  })

  it('works without a project id in the address', async () => {
    // With no id the diagram list is asked for under an empty id; answer it like the server would.
    server.use(http.get(`${API}/projects//diagrams`, () => HttpResponse.json([], { status: 404 })))
    const project = { id: 'pr_1', statement_count: 0, confirmed: false, diagram_count: 0, extraction: null } as unknown as Project
    const router = createMemoryRouter(
      [
        {
          element: <Outlet context={{ project }} />,
          children: [
            { path: '/start', element: <WorkspaceIndex /> },
            { path: '/start/input', element: <p>input step</p> },
          ],
        },
      ],
      { initialEntries: ['/start'] },
    )
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText('input step')).toBeInTheDocument()
  })
})

describe('project workspace errors', () => {
  it('a missing project shows the not found page', async () => {
    renderApp('/projects/pr_missing')
    expect(await screen.findByRole('heading', { name: 'This page has no incoming edges.' })).toBeInTheDocument()
    expect(screen.getByText('The link may be old, or the project was deleted or never shared with you.')).toBeInTheDocument()
  })

  it('any other failure says the project could not load', async () => {
    server.use(http.get(`${API}/projects/:id`, () => HttpResponse.json({ detail: 'Database down' }, { status: 500 })))
    renderApp('/projects/pr_1')
    expect(await screen.findByText("Couldn't load this project")).toBeInTheDocument()
    expect(screen.getByText('Database down')).toBeInTheDocument()
  })
})

describe('unknown pages', () => {
  it('show the not found page with a way back', async () => {
    renderApp('/nowhere')
    expect(await screen.findByRole('link', { name: /Back to projects/ })).toHaveAttribute('href', '/projects')
  })
})

describe('app header', () => {
  afterEach(resetAdminMock)

  it('shows the admin console link to administrators only', async () => {
    makeAdmin('dev@sddg.test')
    renderApp('/projects')
    expect(await screen.findByRole('link', { name: 'Admin console' })).toHaveAttribute('href', '/admin/users')
  })

  it('the account menu opens the privacy policy', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/projects')
    await user.click(await screen.findByRole('button', { name: 'DE, Account' }))
    expect(screen.getByText('dev@sddg.test')).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /Privacy Policy/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/privacy'))
  })

  it('logging out signs the user out and returns to log in', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/projects')
    expect(await screen.findByRole('button', { name: 'DE, Account' })).toHaveTextContent('DE')
    await user.click(screen.getByRole('button', { name: 'DE, Account' }))
    await user.click(screen.getByRole('menuitem', { name: /Log out/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(localStorage.getItem('sddg.mock.session')).toBeNull()
  })

  it('shows a placeholder avatar when no one is signed in', async () => {
    const router = createMemoryRouter([{ path: '/', element: <AppLayout /> }])
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('button', { name: '?, Account' })).toHaveTextContent('?')
    await act(async () => {})
  })
})
