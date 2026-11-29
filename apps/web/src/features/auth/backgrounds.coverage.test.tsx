import { configure, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { BACKGROUNDS, pickBackground, type BackgroundId } from './backgrounds'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

describe('login backgrounds', () => {
  it.each(Object.keys(BACKGROUNDS) as BackgroundId[])('draws the %s background', (id) => {
    const Background = BACKGROUNDS[id]
    const { container } = render(<Background />)
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('falls back to the first background if the random pick is out of range', () => {
    expect(pickBackground(() => 1)).toBe(Object.keys(BACKGROUNDS)[0])
  })

  it('still picks one when storage is blocked', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(Object.keys(BACKGROUNDS)).toContain(pickBackground(() => 0))
    get.mockRestore()
    set.mockRestore()
  })
})

describe('auth page shell', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
    window.history.replaceState(null, '', '/')
  })

  async function shell() {
    vi.resetModules()
    const { AuthLayout } = await import('./auth-layout')
    return render(
      <MemoryRouter>
        <AuthLayout title="Title">body</AuthLayout>
      </MemoryRouter>,
    )
  }

  it('uses the background named in ?bg= when it exists', async () => {
    window.history.replaceState(null, '', '/login?bg=swimlanes')
    const { container } = await shell()
    expect(container.textContent).toMatch(/librarian/i)
    expect(localStorage.getItem('sddg.loginBg')).toBeNull()
  })

  it('ignores an unknown ?bg= name and picks one at random', async () => {
    window.history.replaceState(null, '', '/login?bg=nope')
    await shell()
    expect(localStorage.getItem('sddg.loginBg')).not.toBeNull()
  })

  it('picks at random when there is no page address (outside a browser)', async () => {
    vi.stubGlobal('location', undefined)
    await shell()
    expect(localStorage.getItem('sddg.loginBg')).not.toBeNull()
  })
})
