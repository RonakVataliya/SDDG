import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { Toaster } from '@/components/ui/toaster'
import { clearToasts } from '@/lib/toast'
import { server } from '@/mocks/node'
import { DriftBanner } from './drift-banner'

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
