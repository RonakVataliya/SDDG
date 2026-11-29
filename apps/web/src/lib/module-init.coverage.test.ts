import { act, renderHook } from '@testing-library/react'

// These tests load fresh copies of modules whose behaviour is fixed when they are first imported.
beforeEach(() => vi.resetModules())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('environment settings', () => {
  it('uses the defaults when no variables are set: local API path, mocks on, no Supabase', async () => {
    vi.stubEnv('VITE_API_URL', undefined)
    vi.stubEnv('VITE_SUPABASE_URL', undefined)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', undefined)
    vi.stubEnv('VITE_USE_MOCKS', undefined)
    const { env, hasSupabase } = await import('./env')
    expect(env).toMatchObject({ apiUrl: '/api/v1', supabaseUrl: '', supabaseAnonKey: '', useMocks: true })
    expect(hasSupabase).toBe(false)
  })

  it('uses real Supabase only when both the URL and the key are set', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
    expect((await import('./env')).hasSupabase).toBe(true)
    vi.resetModules()
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '')
    expect((await import('./env')).hasSupabase).toBe(false)
  })
})

function fakeMedia(matches: boolean) {
  let onChange: (() => void) | undefined
  const media = {
    matches,
    addEventListener: (_: string, cb: () => void) => {
      onChange = cb
    },
  }
  vi.stubGlobal('matchMedia', () => media)
  return {
    media,
    fire: () => onChange?.(),
  }
}

describe('theme', () => {
  it('reads a saved choice and follows the system dark mode', async () => {
    localStorage.setItem('sddg.theme', 'system')
    localStorage.setItem('sddg.accent', 'teal')
    const { media, fire } = fakeMedia(true)
    const { useTheme, resolvedTheme } = await import('./theme')
    expect(resolvedTheme('system')).toBe('dark')
    expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', accent: 'teal' })
    const { result } = renderHook(() => useTheme())
    expect(result.current.resolved).toBe('dark')

    // The operating system switches to light: a "system" choice follows it.
    media.matches = false
    act(() => fire())
    expect(document.documentElement.dataset.theme).toBe('light')

    // An explicit choice ignores the operating system.
    act(() => result.current.setMode('dark'))
    media.matches = false
    act(() => fire())
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('ignores an unknown saved value', async () => {
    localStorage.setItem('sddg.theme', 'neon')
    const { useTheme } = await import('./theme')
    const { result } = renderHook(() => useTheme())
    expect(result.current.mode).toBe('system')
  })

  it('still works when storage is unavailable (private mode)', async () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      clear: () => {},
    }
    vi.stubGlobal('localStorage', broken)
    const { useTheme } = await import('./theme')
    const { result } = renderHook(() => useTheme())
    expect(result.current.mode).toBe('system')
    act(() => result.current.setMode('light'))
    expect(result.current.mode).toBe('light')
  })

  it('loads outside a browser without touching the page', async () => {
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('document', undefined)
    const { resolvedTheme } = await import('./theme')
    expect(resolvedTheme('system')).toBe('light')
  })
})
