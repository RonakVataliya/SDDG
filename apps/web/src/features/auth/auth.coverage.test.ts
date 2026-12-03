import { AuthError, mockAdapter, mockVerifyEmail, verifyRedirectUrl } from './auth'

const USERS = 'sddg.mock.users'
const SESSION = 'sddg.mock.session'

describe('mock sign-in adapter', () => {
  it('signs up, refuses an unverified login, then logs in once verified and notifies listeners', async () => {
    const a = mockAdapter()
    const seen: unknown[] = []
    const off = a.onChange((s) => seen.push(s))

    expect(await a.signUp(' New@SDDG.test ', 'Library#42')).toEqual({ needsVerification: true })
    await expect(a.signUp('new@sddg.test', 'x')).rejects.toMatchObject({ code: 'user_exists' })
    await expect(a.signIn('new@sddg.test', 'Library#42')).rejects.toMatchObject({ code: 'email_not_confirmed' })

    mockVerifyEmail('NEW@sddg.test ')
    const session = await a.signIn('new@sddg.test', 'Library#42')
    expect(session).toEqual({ email: 'new@sddg.test', accessToken: 'mock-token:new@sddg.test' })
    expect(await a.getSession()).toEqual(session)
    expect(await a.getAccessToken()).toBe('mock-token:new@sddg.test')

    await a.signOut()
    expect(await a.getAccessToken()).toBeNull()
    await a.resendVerification('new@sddg.test')
    await a.handleUnauthorized()
    expect(seen).toEqual([session, null, null])
    off()
  })

  it('rejects an unknown email and a wrong password the same way', async () => {
    const a = mockAdapter()
    await expect(a.signIn('nobody@sddg.test', 'x')).rejects.toMatchObject({ code: 'invalid_credentials' })
    localStorage.setItem(USERS, JSON.stringify([{ email: 'a@b.c', password: 'right', verified: true }]))
    await expect(a.signIn('a@b.c', 'wrong')).rejects.toBeInstanceOf(AuthError)
  })

  it('verifying one email leaves other accounts alone', () => {
    localStorage.setItem(USERS, JSON.stringify([
      { email: 'a@b.c', password: 'p', verified: false },
      { email: 'x@y.z', password: 'p', verified: false },
    ]))
    mockVerifyEmail('a@b.c')
    expect(JSON.parse(localStorage.getItem(USERS)!)).toEqual([
      { email: 'a@b.c', password: 'p', verified: true },
      { email: 'x@y.z', password: 'p', verified: false },
    ])
  })

  it('treats unreadable stored data as empty, and survives storage that refuses writes', async () => {
    localStorage.setItem(SESSION, '{not json')
    const a = mockAdapter()
    expect(await a.getSession()).toBeNull()
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    await expect(a.signUp('q@sddg.test', 'p')).resolves.toEqual({ needsVerification: true })
    spy.mockRestore()
  })

  it('refuses Google sign-in in demo mode, and resets the password of an account the link names', async () => {
    const a = mockAdapter()
    await expect(a.signInWithGoogle(`${window.location.origin}/projects`)).rejects.toThrow('Google sign-in is unavailable in demo mode.')
    // the link names an address with no stored account: nothing to compare against, the reset still goes through
    localStorage.setItem('sddg.mock.reset', JSON.stringify('gone@sddg.test'))
    await expect(a.resetPassword('Library#42')).resolves.toBeUndefined()
    expect(JSON.parse(localStorage.getItem('sddg.mock.reset') ?? 'null')).toBeNull() // the link is used up
    // a stored account with a different password: the new one replaces it and the account counts as verified
    // (other accounts are left alone)
    const other = { email: 'other@sddg.test', password: 'Other#Pass12', verified: false }
    localStorage.setItem(USERS, JSON.stringify([{ email: 'kept@sddg.test', password: 'Old#Pass12', verified: false }, other]))
    localStorage.setItem('sddg.mock.reset', JSON.stringify('kept@sddg.test'))
    await a.resetPassword('Library#42')
    expect(JSON.parse(localStorage.getItem(USERS)!)).toEqual([{ email: 'kept@sddg.test', password: 'Library#42', verified: true }, other])
  })

  it('builds the verification link from the current origin', () => {
    expect(verifyRedirectUrl()).toBe(`${window.location.origin}/verify-email`)
  })
})

describe('Supabase sign-in adapter', () => {
  type Listener = (event: string, s: unknown) => void
  const supa = {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(),
    resend: vi.fn(),
    resetPasswordForEmail: vi.fn(),
  }
  const unsubscribe = vi.fn()
  let listener: Listener | undefined

  async function load() {
    vi.resetModules()
    vi.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: supa }) }))
    vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
    const mod = await import('./auth')
    expect(mod.isMockAuth).toBe(false)
    return mod.auth
  }

  beforeEach(() => {
    Object.values(supa).forEach((f) => f.mockReset())
    supa.onAuthStateChange.mockImplementation((cb: Listener) => {
      listener = cb
      return { data: { subscription: { unsubscribe } } }
    })
  })
  afterEach(() => {
    vi.doUnmock('@supabase/supabase-js')
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  const remote = { access_token: 'tok', user: { email: 'a@b.c' } }

  it('reads the session and token, and turns auth events into sessions', async () => {
    const auth = await load()
    supa.getSession.mockResolvedValue({ data: { session: remote } })
    expect(await auth.getSession()).toEqual({ email: 'a@b.c', accessToken: 'tok' })
    expect(await auth.getAccessToken()).toBe('tok')
    supa.getSession.mockResolvedValue({ data: { session: null } })
    expect(await auth.getSession()).toBeNull()
    expect(await auth.getAccessToken()).toBeNull()

    const cb = vi.fn()
    const off = auth.onChange(cb)
    listener!('SIGNED_IN', { access_token: 't2', user: {} })
    listener!('SIGNED_OUT', null)
    expect(cb.mock.calls).toEqual([
      [{ email: '', accessToken: 't2' }],
      [null],
    ])
    off()
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('signs up and says whether the email still needs verifying', async () => {
    const auth = await load()
    supa.signUp.mockResolvedValue({ data: { user: { identities: [{}] }, session: null }, error: null })
    expect(await auth.signUp('a@b.c', 'p')).toEqual({ needsVerification: true })
    expect(supa.signUp.mock.calls[0][0].options.emailRedirectTo).toMatch(/\/verify-email$/)
    supa.signUp.mockResolvedValue({ data: { user: null, session: remote }, error: null })
    expect(await auth.signUp('a@b.c', 'p')).toEqual({ needsVerification: false })
    supa.signUp.mockResolvedValue({ data: { user: {}, session: null }, error: null })
    expect(await auth.signUp('a@b.c', 'p')).toEqual({ needsVerification: true })
  })

  it('reports an already registered email (no identities) and server errors in plain words', async () => {
    const auth = await load()
    supa.signUp.mockResolvedValue({ data: { user: { identities: [] }, session: null }, error: null })
    await expect(auth.signUp('a@b.c', 'p')).rejects.toMatchObject({ code: 'user_exists' })
    supa.signUp.mockResolvedValue({ data: {}, error: { message: 'x', code: 'user_already_exists' } })
    await expect(auth.signUp('a@b.c', 'p')).rejects.toMatchObject({ code: 'user_exists' })
  })

  it('maps every sign-in error to a clear message', async () => {
    const auth = await load()
    const cases: [object, string | undefined, string][] = [
      [{ message: 'm', code: 'email_not_confirmed' }, 'email_not_confirmed', 'Verify your email before logging in.'],
      [{ message: 'm', code: 'invalid_credentials' }, 'invalid_credentials', 'Email or password is incorrect.'],
      [{ message: 'm', status: 429 }, 'rate_limited', 'Too many attempts. Wait a few minutes, then try again.'],
      [{ message: 'Odd failure' }, undefined, 'Odd failure'],
    ]
    for (const [error, code, message] of cases) {
      supa.signInWithPassword.mockResolvedValue({ data: {}, error })
      const err = await auth.signIn('a@b.c', 'p').catch((e: AuthError) => e)
      expect(err).toMatchObject({ code, message })
    }
    supa.signInWithPassword.mockResolvedValue({ data: { session: remote }, error: null })
    expect(await auth.signIn('a@b.c', 'p')).toEqual({ email: 'a@b.c', accessToken: 'tok' })
  })

  it('starts Google OAuth with the requested redirect URL and maps provider errors', async () => {
    const auth = await load()
    const redirectTo = `${window.location.origin}/projects`
    supa.signInWithOAuth.mockResolvedValue({ data: { provider: 'google', url: 'https://accounts.google.test' }, error: null })

    await auth.signInWithGoogle(redirectTo)

    expect(supa.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo },
    })

    supa.signInWithOAuth.mockResolvedValue({ data: {}, error: { message: 'Google provider unavailable' } })
    await expect(auth.signInWithGoogle(redirectTo)).rejects.toMatchObject({
      message: 'Google provider unavailable',
    })
  })

  it('signs out everywhere, signs out locally on an expired token, and resends the link', async () => {
    const auth = await load()
    await auth.signOut()
    expect(supa.signOut).toHaveBeenLastCalledWith({ scope: 'global' })
    await auth.handleUnauthorized()
    expect(supa.signOut).toHaveBeenLastCalledWith({ scope: 'local' })
    supa.resend.mockResolvedValue({ error: null })
    await auth.resendVerification('a@b.c')
    expect(supa.resend.mock.calls[0][0]).toMatchObject({ type: 'signup', email: 'a@b.c' })
    supa.resend.mockResolvedValue({ error: { message: 'm', status: 429 } })
    await expect(auth.resendVerification('a@b.c')).rejects.toMatchObject({ code: 'rate_limited' })
  })

  it('asks the backend for a reset email and reports every kind of failure in plain words', async () => {
    const auth = await load()
    const reply = (status: number, body?: unknown) =>
      Promise.resolve(new Response(body === undefined ? 'not json' : JSON.stringify(body), { status }))
    const fetch = vi.fn().mockReturnValue(reply(202, { detail: 'sent' }))
    vi.stubGlobal('fetch', fetch)
    await auth.requestPasswordReset('  a@b.c ')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/\/auth\/forgot-password$/)
    expect(JSON.parse(init.body)).toEqual({ email: 'a@b.c', redirect_to: `${window.location.origin}/reset-password` })

    const cases: [Promise<Response>, string | undefined, string][] = [
      [reply(429, { detail: 'Slow down.' }), 'rate_limited', 'Slow down.'],
      [reply(429), 'rate_limited', 'Too many attempts. Wait a few minutes, then try again.'],
      [reply(400), 'link_expired', 'This reset link has expired or was already used. Request a new one.'],
      [reply(422, { detail: ['not', 'text'] }), 'weak_password', 'Choose a different password.'],
      [reply(503, { detail: 'The account service is unreachable.' }), undefined, 'The account service is unreachable.'],
      [reply(500), undefined, 'Something went wrong. Try again.'],
      [Promise.reject(new TypeError('offline')), undefined, 'Could not reach the server. Check your connection and try again.'],
    ]
    for (const [response, code, message] of cases) {
      fetch.mockReturnValueOnce(response)
      const err = await auth.requestPasswordReset('a@b.c').catch((e: AuthError) => e)
      expect(err).toMatchObject({ code, message })
    }
    vi.unstubAllGlobals()
  })

  it('resets the password with the recovery session from the link, then signs out locally', async () => {
    const auth = await load()
    const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    supa.getSession.mockResolvedValue({ data: { session: null } })
    await expect(auth.resetPassword('Library#42')).rejects.toMatchObject({ code: 'link_expired' })
    expect(fetch).not.toHaveBeenCalled()

    supa.getSession.mockResolvedValue({ data: { session: { access_token: 'recovery', user: {} } } })
    await auth.resetPassword('Library#42')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/\/auth\/reset-password$/)
    expect(JSON.parse(init.body)).toEqual({ access_token: 'recovery', password: 'Library#42' })
    expect(supa.signOut).toHaveBeenLastCalledWith({ scope: 'local' })
    vi.unstubAllGlobals()
  })
})
