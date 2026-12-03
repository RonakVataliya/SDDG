import { configure, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'
import { openReport, printReport } from './report'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const blob = () => Promise.resolve(new Blob(['<p>report</p>'], { type: 'text/html' }))

describe('opening the report in a new tab', () => {
  const create = URL.createObjectURL
  const revoke = URL.revokeObjectURL
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:report')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => {
    URL.createObjectURL = create
    URL.revokeObjectURL = revoke
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('explains a blocked pop-up', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    await expect(openReport(blob)).rejects.toThrow('Your browser blocked the new tab. Allow pop-ups for this site and try again.')
  })

  it('frees the report a minute after opening it', async () => {
    vi.useFakeTimers()
    const tab = { location: { href: '' }, opener: window as unknown, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    await openReport(blob)
    expect(tab.location.href).toBe('blob:report')
    vi.advanceTimersByTime(59_999)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:report')
  })

  it('closes the new tab if the report fails to load', async () => {
    const tab = { location: { href: '' }, opener: window as unknown, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    await expect(openReport(() => Promise.reject(new Error('Report failed')))).rejects.toThrow('Report failed')
    expect(tab.close).toHaveBeenCalled()
    expect(tab.location.href).toBe('')
  })

  it('cleans up the hidden frame if printing fails', async () => {
    const append = document.body.appendChild.bind(document.body)
    vi.spyOn(document.body, 'appendChild').mockImplementation(<T extends Node>(node: T) => {
      append(node)
      if (node instanceof HTMLIFrameElement) {
        node.contentWindow!.print = () => {
          throw new Error('Printing is disabled')
        }
        queueMicrotask(() => node.dispatchEvent(new Event('load'))) // jsdom does not load blob: URLs
      }
      return node
    })
    await expect(printReport(blob)).rejects.toThrow('Printing is disabled')
    expect(document.querySelector('iframe')).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:report')
  })
})

describe('coverage page', () => {
  it('shows no warnings on Hand over, not even the open issue types of a requirement', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/coverage', () => HttpResponse.json({
      total: 1, with_diagrams: 0, not_represented: 1, with_open_flags: 1,
      rows: [{ id: 'st_2', ref: 'R-002', text: 'The system should respond quickly.', open_flags: ['ambiguous', 'conflict'], diagrams: [] }],
    })))
    renderApp('/projects/pr_1/coverage')
    const row = (await screen.findByText('The system should respond quickly.')).closest('li')!
    expect(within(row).queryByText('ambiguous')).not.toBeInTheDocument()
    expect(within(row).queryByText('conflict')).not.toBeInTheDocument()
    expect(screen.getByTestId('coverage-totals')).not.toHaveTextContent('open issues')
  })

  it('says when the coverage cannot load', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/coverage', () => HttpResponse.json({ detail: 'Coverage offline' }, { status: 500 })))
    renderApp('/projects/pr_1/coverage')
    expect(await screen.findByText("Couldn't load the coverage")).toBeInTheDocument()
    expect(screen.getByText('Coverage offline')).toBeInTheDocument()
  })
})
