/** The style panel's remaining paths: load error, presets, invalid saved values, preview and failed saves. */
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { seedDiagram } from '@/test/seed'
import { DEFAULT_STYLE } from './style'
import { StylePanel } from './style-panel'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'
const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL

function renderPanel(onPreviewChange = vi.fn()) {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  const qc = createQueryClient()
  qc.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } })
  const router = createMemoryRouter([{ path: '/', element: <StylePanel diagramId="dg_1" diagramType="use_case" onPreviewChange={onPreviewChange} /> }])
  const view = render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>)
  return { ...view, onPreviewChange, user: userEvent.setup() }
}
const savedStyleIs = (style: unknown) => server.use(http.get(`${API}/diagrams/dg_1/style`, () => HttpResponse.json(style as object)))

beforeEach(() => {
  seedDiagram()
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
})

describe('StylePanel remaining paths', () => {
  it('says when the saved style cannot load', async () => {
    server.use(http.get(`${API}/diagrams/dg_1/style`, () => HttpResponse.json({ detail: 'Diagram is gone.' }, { status: 404 })))
    renderPanel()
    expect(await screen.findByText(/Could not load diagram style: Diagram is gone\./)).toBeInTheDocument()
  })

  it('applies a colour theme, ignores choosing Custom, and lists problems in a saved style', async () => {
    savedStyleIs({ ...DEFAULT_STYLE, preset: null, font_size: 30 })
    const { user } = renderPanel()
    const theme = await screen.findByLabelText('Colour theme')
    expect(theme).toHaveValue('custom')
    expect(screen.getByText('Font size must be a whole number from 8 to 24 pt.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.selectOptions(theme, 'custom')
    expect(theme).toHaveValue('custom')
    await user.selectOptions(theme, 'dark')
    expect(theme).toHaveValue('dark')
    expect(screen.getByText('#1E1E24')).toBeInTheDocument()
  })

  it('previews the draft, shows it while it is fetched, clears it, and frees the picture', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.use(http.post(`${API}/diagrams/dg_1/preview`, async () => {
      await gate
      return new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
    }))
    const { user, onPreviewChange } = renderPanel()
    await screen.findByLabelText('Colour theme')
    await user.selectOptions(screen.getByLabelText('Colour theme'), 'warm')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByRole('button', { name: 'Preparing preview...' })).toBeDisabled()
    release()
    await waitFor(() => expect(onPreviewChange).toHaveBeenCalledWith('blob:preview'))
    await user.click(screen.getByRole('button', { name: 'Clear preview' }))
    expect(onPreviewChange).toHaveBeenLastCalledWith(null)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
    expect(screen.queryByRole('button', { name: 'Clear preview' })).not.toBeInTheDocument()
  })

  it('shows a failed preview and a failed save', async () => {
    server.use(
      http.post(`${API}/diagrams/dg_1/preview`, () => HttpResponse.json({ detail: 'Kroki is down.' }, { status: 424 })),
      http.put(`${API}/diagrams/dg_1/style`, () => HttpResponse.json({ detail: 'Choose a layout direction.' }, { status: 422 })),
    )
    const { user } = renderPanel()
    await screen.findByLabelText('Colour theme')
    await user.selectOptions(screen.getByLabelText('Colour theme'), 'blueprint')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByText('Preview failed: Kroki is down.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Save failed: Choose a layout direction.')).toBeInTheDocument()
  })

  it('asks the browser to confirm closing the tab while changes are unsaved', async () => {
    renderPanel()
    await screen.findByLabelText('Colour theme')
    fireEvent.change(screen.getByLabelText('Shape fill'), { target: { value: '#eeeeee' } })
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
