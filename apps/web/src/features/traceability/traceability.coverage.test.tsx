import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { Toaster } from '@/components/ui/toaster'
import { clearToasts } from '@/lib/toast'
import { server } from '@/mocks/node'
import { DriftBanner } from './drift-banner'
import { NamingFlag } from './naming-flag'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      {children}
      <Toaster />
    </QueryClientProvider>,
  )
}
afterEach(() => clearToasts())

describe('drift banner', () => {
  it('speaks of "the requirements" when more than one no longer matches', async () => {
    server.use(http.get('*/diagrams/:d/drift', () => HttpResponse.json({ warnings: [{ id: 'w1', message: 'Lost actor' }, { id: 'w2', message: 'Extra link' }] })))
    wrap(<DriftBanner diagramId="dg_1" />)
    expect(await screen.findByText('This version no longer matches the requirements')).toBeInTheDocument()
    expect(screen.getByText('Lost actor')).toBeInTheDocument()
  })
})

describe('naming flag', () => {
  const use = (label: string, title: string) => ({ label, diagrams: [{ id: title, type: 'use_case', title, version: 1 }] })

  it('lists three names with commas and "and", and says when every diagram already agrees', async () => {
    server.use(
      http.get('*/projects/:p/traceability/naming', () =>
        HttpResponse.json({ issues: [{ model_item_id: 'm1', item_name: null, names: [use('Member', 'D1'), use('Patron', 'D2'), use('Reader', 'D3')] }] }),
      ),
      http.post('*/projects/:p/traceability/naming/apply', () => HttpResponse.json({ updated: [] })),
    )
    const user = userEvent.setup()
    wrap(<NamingFlag projectId="pr_1" role="editor" />)
    const text = await screen.findByText(/The same item is called/)
    expect(text).toHaveTextContent('“Member” on D1, “Patron” on D2 and “Reader” on D3.')
    await user.click(screen.getByRole('button', { name: /Apply/ }))
    expect(await screen.findByText('Every diagram already says "Member".')).toBeInTheDocument()
  })
})
