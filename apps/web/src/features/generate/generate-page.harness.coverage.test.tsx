/**
 * The picker with a diagram type that is not available yet (none is today, so the type list is replaced here), a
 * project summary without the extracted-node list, and the page mounted where one of its diagram links is active.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Project } from '@/api/client'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { GeneratePage } from './generate-page'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

vi.mock('./diagram-types', async (importOriginal) => {
  const real = await importOriginal<typeof import('./diagram-types')>()
  return { ...real, DIAGRAM_TYPES: real.DIAGRAM_TYPES.map((t) => (t.value === 'sequence' ? { ...t, available: false } : t)) }
})

const API = 'http://localhost/api/v1'
const AT = '2026-11-01T10:00:00.000Z'
const project = {
  id: 'pr_1', name: 'Library system', role: 'owner', is_owner: true, archived_at: null, archived_by: null, client_name: null,
  contact_email: null, created_at: AT, updated_at: AT, statement_count: 2, item_count: 0, extraction: null, confirmed: true,
  confirmed_at: AT, diagram_count: 1,
} as unknown as Project // extracted_nodes left out, as an older API summary does

function renderAt(path: string) {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  server.use(
    http.get(`${API}/projects/pr_1/diagrams`, () =>
      HttpResponse.json([{ id: 'dg_1', type: 'use_case', title: 'Use Case', created_at: AT, parent_id: null, instruction: null, out_of_date: false }]),
    ),
  )
  const router = createMemoryRouter(
    [{ path: '/projects/:projectId', element: <Outlet context={{ project }} />, children: [
      { path: 'generate', element: <GeneratePage /> },
      { path: 'diagrams/:diagramId', element: <GeneratePage /> },
    ] }],
    { initialEntries: [path] },
  )
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false } })
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>)
}

describe('GeneratePage with an unavailable type', () => {
  it('shows the type as coming soon, never selects it, and treats every node as still to extract', async () => {
    renderAt('/projects/pr_1/generate')
    const label = (await screen.findByText('Sequence')).closest('label')!
    expect(label).toHaveAttribute('title', 'Not available yet')
    expect(within(label).getByText('Coming soon')).toBeInTheDocument()
    expect(within(label).getByText('Not available yet')).toBeInTheDocument()
    expect(within(label).getByRole('checkbox')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Select all 4/ })).toBeInTheDocument()
    expect(screen.queryAllByTitle('Already extracted; reused')).toHaveLength(0)
  })

  it('highlights the diagram that is open', async () => {
    renderAt('/projects/pr_1/diagrams/dg_1')
    const list = await screen.findByRole('list', { name: 'Your diagrams' })
    expect(within(list).getByRole('link')).toHaveClass('bg-accent-wash')
  })
})
