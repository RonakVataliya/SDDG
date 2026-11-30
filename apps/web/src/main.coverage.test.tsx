import { configure, screen } from '@testing-library/react'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

// main.tsx starts the app as soon as it is imported; each test loads a fresh copy into a page with a #root element.
const start = vi.fn(async () => undefined)
vi.mock('@/mocks/browser', () => ({ worker: { start } }))

beforeEach(() => {
  vi.resetModules()
  start.mockClear()
  document.body.innerHTML = '<div id="root"></div>'
  window.history.replaceState(null, '', '/login')
})
afterEach(() => {
  vi.unstubAllEnvs()
  document.body.innerHTML = ''
})

describe('app start-up', () => {
  it('with mocks on, starts the mock API worker, then renders the app', async () => {
    await import('./main')
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(start).toHaveBeenCalledWith({ onUnhandledRequest: 'bypass', quiet: true })
  })

  it('with mocks on, first removes a mock worker left by an earlier tab, unless one already controls the page', async () => {
    const unregister = vi.fn(async () => true)
    const sw = { controller: null as object | null, getRegistrations: vi.fn(async () => [{ unregister }]) }
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true })
    await import('./main')
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(unregister).toHaveBeenCalledTimes(1)

    vi.resetModules()
    document.body.innerHTML = '<div id="root"></div>'
    sw.controller = {}
    await import('./main')
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(sw.getRegistrations).toHaveBeenCalledTimes(1)
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  it('with mocks off, renders the app without the worker', async () => {
    vi.stubEnv('VITE_USE_MOCKS', 'false')
    await import('./main')
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()
  })
})
