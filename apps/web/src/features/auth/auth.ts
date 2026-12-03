import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env, hasSupabase } from '@/lib/env'
import { passwordIsValid } from './password'

export type Session = { email: string; accessToken: string }

export type SignUpResult = { needsVerification: boolean }

export class AuthError extends Error {
  code?: 'email_not_confirmed' | 'invalid_credentials' | 'user_exists' | 'rate_limited' | 'link_expired' | 'weak_password'
  constructor(message: string, code?: AuthError['code']) {
    super(message)
    this.code = code
  }
}

export interface AuthAdapter {
  getSession(): Promise<Session | null>
  getAccessToken(): Promise<string | null>
  onChange(cb: (session: Session | null) => void): () => void
  signUp(email: string, password: string): Promise<SignUpResult>
  signIn(email: string, password: string): Promise<Session>
  signInWithGoogle(redirectTo: string): Promise<void>
  signOut(): Promise<void>
  resendVerification(email: string): Promise<void>
  /** Emails a reset link. Resolves the same way whether or not the address has an account. */
  requestPasswordReset(email: string): Promise<void>
  /** Sets a new password using the recovery session the emailed link opened, then ends that session. */
  resetPassword(password: string): Promise<void>
  handleUnauthorized(): Promise<void>
}

export const verifyRedirectUrl = () => `${window.location.origin}/verify-email`
export const resetRedirectUrl = () => `${window.location.origin}/reset-password`

/** POST to the backend's /auth routes. They need no session, so this skips the API client's 401 handling. */
async function authApi(path: string, body: unknown): Promise<void> {
  let res: Response
  try {
    res = await globalThis.fetch(`${env.apiUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new AuthError('Could not reach the server. Check your connection and try again.')
  }
  if (res.ok) return
  let detail = ''
  try {
    const data = (await res.json()) as { detail?: unknown }
    if (typeof data.detail === 'string') detail = data.detail
  } catch {
    /* not JSON */
  }
  if (res.status === 429) throw new AuthError(detail || 'Too many attempts. Wait a few minutes, then try again.', 'rate_limited')
  if (res.status === 400) throw new AuthError(detail || 'This reset link has expired or was already used. Request a new one.', 'link_expired')
  if (res.status === 422) throw new AuthError(detail || 'Choose a different password.', 'weak_password')
  throw new AuthError(detail || 'Something went wrong. Try again.')
}

/* ---------------- Supabase (real) ---------------- */

function supabaseAdapter(client: SupabaseClient): AuthAdapter {
  const toSession = (s: { access_token: string; user: { email?: string } } | null): Session | null =>
    s ? { email: s.user.email ?? '', accessToken: s.access_token } : null

  const mapError = (e: { message: string; code?: string; status?: number }) => {
    if (e.code === 'email_not_confirmed') return new AuthError('Verify your email before logging in.', 'email_not_confirmed')
    if (e.code === 'invalid_credentials') return new AuthError('Email or password is incorrect.', 'invalid_credentials')
    if (e.code === 'user_already_exists') return new AuthError('An account with this email already exists.', 'user_exists')
    if (e.status === 429) return new AuthError('Too many attempts. Wait a few minutes, then try again.', 'rate_limited')
    return new AuthError(e.message)
  }

  return {
    async getSession() {
      const { data } = await client.auth.getSession()
      return toSession(data.session)
    },
    async getAccessToken() {
      const { data } = await client.auth.getSession()
      return data.session?.access_token ?? null
    },
    onChange(cb) {
      const { data } = client.auth.onAuthStateChange((_event, s) => cb(toSession(s)))
      return () => data.subscription.unsubscribe()
    },
    async signUp(email, password) {
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: verifyRedirectUrl() },
      })
      if (error) throw mapError(error)
      // Supabase returns a user with no identities when the email is already registered.
      if (data.user && data.user.identities?.length === 0)
        throw new AuthError('An account with this email already exists.', 'user_exists')
      return { needsVerification: !data.session }
    },
    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      if (error) throw mapError(error)
      return toSession(data.session)!
    },
    async signInWithGoogle(redirectTo) {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo },
      })
      if (error) throw mapError(error)
    },
    async signOut() {
      // 'global' revokes the refresh token on the server, not just the local copy.
      await client.auth.signOut({ scope: 'global' })
    },
    async resendVerification(email) {
      const { error } = await client.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: verifyRedirectUrl() },
      })
      if (error) throw mapError(error)
    },
    async requestPasswordReset(email) {
      await authApi('/auth/forgot-password', { email: email.trim(), redirect_to: resetRedirectUrl() })
    },
    async resetPassword(password) {
      // The emailed link lands on /reset-password; supabase-js reads its token from the URL into a recovery session.
      const { data } = await client.auth.getSession()
      const token = data.session?.access_token
      if (!token) throw new AuthError('This reset link has expired or was already used. Request a new one.', 'link_expired')
      await authApi('/auth/reset-password', { access_token: token, password })
      // The server already signed the account out everywhere; drop the local copy too.
      await client.auth.signOut({ scope: 'local' })
    },
    async handleUnauthorized() {
      await client.auth.signOut({ scope: 'local' })
    },
  }
}

/* ---------------- Mock (until BE hand-off H4) ---------------- */

type MockUser = { email: string; password: string; verified: boolean }
const USERS_KEY = 'sddg.mock.users'
const SESSION_KEY = 'sddg.mock.session'
const RESET_KEY = 'sddg.mock.reset'

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage unavailable: mock state lives for this page only */
  }
}

export function mockAdapter(): AuthAdapter {
  const listeners = new Set<(s: Session | null) => void>()
  const emit = (s: Session | null) => listeners.forEach((l) => l(s))
  const users = () => read<MockUser[]>(USERS_KEY, [])
  const norm = (e: string) => e.trim().toLowerCase()

  return {
    async getSession() {
      return read<Session | null>(SESSION_KEY, null)
    },
    async getAccessToken() {
      return read<Session | null>(SESSION_KEY, null)?.accessToken ?? null
    },
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    async signUp(email, password) {
      const all = users()
      if (all.some((u) => u.email === norm(email)))
        throw new AuthError('An account with this email already exists.', 'user_exists')
      write(USERS_KEY, [...all, { email: norm(email), password, verified: false }])
      return { needsVerification: true }
    },
    async signIn(email, password) {
      const user = users().find((u) => u.email === norm(email))
      if (!user || user.password !== password) throw new AuthError('Email or password is incorrect.', 'invalid_credentials')
      if (!user.verified) throw new AuthError('Verify your email before logging in.', 'email_not_confirmed')
      const session = { email: user.email, accessToken: `mock-token:${user.email}` }
      write(SESSION_KEY, session)
      emit(session)
      return session
    },
    async signInWithGoogle() {
      throw new AuthError('Google sign-in is unavailable in demo mode.')
    },
    async signOut() {
      write(SESSION_KEY, null)
      emit(null)
    },
    async resendVerification() {},
    async requestPasswordReset(email) {
      // Like the server: no error for an unknown address. Only a real account gets a (simulated) link.
      if (users().some((u) => u.email === norm(email))) write(RESET_KEY, norm(email))
    },
    async resetPassword(password) {
      const email = read<string | null>(RESET_KEY, null)
      if (!email) throw new AuthError('This reset link has expired or was already used. Request a new one.', 'link_expired')
      if (!passwordIsValid(password)) throw new AuthError('Your new password does not meet every rule.', 'weak_password')
      const all = users()
      if (all.find((u) => u.email === email)?.password === password)
        throw new AuthError('Choose a password you have not used for this account before.', 'weak_password')
      // Following an emailed link also proves the address, so the account counts as verified.
      write(USERS_KEY, all.map((u) => (u.email === email ? { ...u, password, verified: true } : u)))
      write(RESET_KEY, null)
      write(SESSION_KEY, null)
      emit(null)
    },
    async handleUnauthorized() {
      write(SESSION_KEY, null)
      emit(null)
    },
  }
}

/** Mock-only: what clicking the emailed link would do. Used by the verify-email screen's dev shortcut. */
export function mockVerifyEmail(email: string) {
  const all = read<MockUser[]>(USERS_KEY, [])
  write(
    USERS_KEY,
    all.map((u) => (u.email === email.trim().toLowerCase() ? { ...u, verified: true } : u)),
  )
}

/** Mock-only: whether a reset link is waiting for this address (what the inbox would hold). */
export function mockHasResetLink(email: string) {
  return read<string | null>(RESET_KEY, null) === email.trim().toLowerCase()
}

export const isMockAuth = !hasSupabase

export const auth: AuthAdapter = hasSupabase
  ? supabaseAdapter(createClient(env.supabaseUrl, env.supabaseAnonKey))
  : mockAdapter()
