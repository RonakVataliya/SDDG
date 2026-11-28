import { configure, act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderApp } from '@/test/render'
import { auth, AuthError } from './auth'
import { useAuth } from './auth-context'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const USERS = 'sddg.mock.users'
const verified = (email = 'dev@sddg.test') =>
  localStorage.setItem(USERS, JSON.stringify([{ email, password: 'password1', verified: true }]))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('log in page', () => {
  it('sends a signed-in user straight to their projects', async () => {
    const { router } = renderApp('/login')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })

  it('logs in with the right password and lands on the projects list', async () => {
    verified()
    const user = userEvent.setup()
    const { router } = renderApp('/login', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'dev@sddg.test')
    expect(screen.getByRole('button', { name: /log in/i })).toBeDisabled()
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: /log in/i }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })

  it('shows and hides the password', async () => {
    const user = userEvent.setup()
    renderApp('/login', { signedIn: false })
    const field = await screen.findByLabelText('Password')
    expect(field).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(field).toHaveAttribute('type', 'text')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(field).toHaveAttribute('type', 'password')
  })

  it('shows a wrong password error, and offers to resend the link for an unverified email', async () => {
    localStorage.setItem(USERS, JSON.stringify([
      { email: 'dev@sddg.test', password: 'password1', verified: true },
      { email: 'new@sddg.test', password: 'password1', verified: false },
    ]))
    const user = userEvent.setup()
    renderApp('/login', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'dev@sddg.test')
    await user.type(screen.getByLabelText('Password'), 'nope')
    await user.click(screen.getByRole('button', { name: /log in/i }))
    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Resend link' })).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText('Email'))
    await user.type(screen.getByLabelText('Email'), 'new@sddg.test')
    await user.clear(screen.getByLabelText('Password'))
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: /log in/i }))
    expect(await screen.findByText('Verify your email before logging in.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Resend link' })).toHaveAttribute('href', '/verify-email')
  })

  it('shows a general message for an unexpected failure and a spinner while waiting', async () => {
    let fail!: (e: unknown) => void
    vi.spyOn(auth, 'signIn').mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const user = userEvent.setup()
    renderApp('/login', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'dev@sddg.test')
    await user.type(screen.getByLabelText('Password'), 'password1')
    await user.click(screen.getByRole('button', { name: /log in/i }))
    expect(screen.getByRole('status', { name: 'Logging in' })).toBeInTheDocument()
    await act(async () => fail(new Error('offline')))
    expect(await screen.findByText('Could not log in. Try again.')).toBeInTheDocument()
  })
})

describe('sign up page', () => {
  it('sends a signed-in user to their projects', async () => {
    const { router } = renderApp('/signup')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })

  async function fill(email: string) {
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: email } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Library#42' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Library#42' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  }

  it('rejects an invalid email address', async () => {
    renderApp('/signup', { signedIn: false })
    await fill('not-an-email')
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument()
  })

  it('asks to type the password again when the confirmation is empty', async () => {
    const user = userEvent.setup()
    renderApp('/signup', { signedIn: false })
    await user.click(await screen.findByRole('button', { name: 'Create account' }))
    expect(screen.getByText('Type your password again.')).toBeInTheDocument()
  })

  it('says when the account already exists', async () => {
    verified('taken@sddg.test')
    renderApp('/signup', { signedIn: false })
    await fill('taken@sddg.test')
    expect(await screen.findByText('An account with this email already exists.')).toBeInTheDocument()
  })

  it('shows a general message for an unexpected failure', async () => {
    vi.spyOn(auth, 'signUp').mockRejectedValue(new Error('offline'))
    renderApp('/signup', { signedIn: false })
    await fill('new@sddg.test')
    expect(await screen.findByText('Could not create the account. Try again.')).toBeInTheDocument()
  })

  it('goes straight to projects when no verification is needed', async () => {
    vi.spyOn(auth, 'signUp').mockResolvedValue({ needsVerification: false })
    const { router } = renderApp('/signup', { signedIn: false })
    await fill('new@sddg.test')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })
})

describe('verify email page', () => {
  it('confirms the email for a signed-in user and opens their projects', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/verify-email')
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeInTheDocument()
    expect(screen.getByText("You're logged in as dev@sddg.test.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Go to your projects' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })

  it('explains a broken link and lets the user resend, then counts down before the next resend', async () => {
    renderApp('/verify-email#error_description=Email link is invalid or has expired', { signedIn: false })
    expect(await screen.findByText("This verification link didn't work")).toBeInTheDocument()
    expect(screen.getByText(/It stays valid for 24 hours/)).toBeInTheDocument()
    const resend = screen.getByRole('button', { name: 'Resend verification link' })
    expect(resend).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@sddg.test' } })
    vi.useFakeTimers()
    await act(async () => fireEvent.click(resend))
    expect(screen.getByText('We sent a new link to new@sddg.test.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resend available in 60s' })).toBeDisabled()
    await act(async () => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('button', { name: 'Resend available in 59s' })).toBeInTheDocument()
    // Each second schedules the next tick, so step through them one at a time.
    for (let i = 0; i < 59; i++) await act(async () => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('button', { name: 'Resend verification link' })).toBeEnabled()
  })

  it('shows why a resend failed', async () => {
    const spy = vi.spyOn(auth, 'resendVerification').mockRejectedValue(new AuthError('Too many attempts.'))
    const user = userEvent.setup()
    const { router } = renderApp('/login', { signedIn: false })
    await act(() => router.navigate('/verify-email', { state: { email: 'new@sddg.test' } }))
    expect(await screen.findByText('new@sddg.test')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resend verification link' }))
    expect(await screen.findByText('Too many attempts.')).toBeInTheDocument()
    spy.mockRejectedValue('boom')
    await user.click(screen.getByRole('button', { name: 'Resend verification link' }))
    expect(await screen.findByText('Could not resend the link.')).toBeInTheDocument()
  })

  it('in mock mode, simulating the link verifies the email and returns to log in', async () => {
    localStorage.setItem(USERS, JSON.stringify([{ email: 'new@sddg.test', password: 'password1', verified: false }]))
    const user = userEvent.setup()
    const { router } = renderApp('/login', { signedIn: false })
    await act(() => router.navigate('/verify-email', { state: { email: 'new@sddg.test' } }))
    await user.click(await screen.findByRole('button', { name: 'Simulate clicking the link' }))
    expect(await screen.findByText('Email verified. Log in to continue.')).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveValue('new@sddg.test')
    expect(JSON.parse(localStorage.getItem(USERS)!)[0].verified).toBe(true)

    // The verified note gives way to an error once a log in attempt fails.
    await user.type(screen.getByLabelText('Password'), 'wrong')
    await user.click(screen.getByRole('button', { name: /log in/i }))
    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument()
    expect(screen.queryByText('Email verified. Log in to continue.')).not.toBeInTheDocument()
  })
})

describe('auth state', () => {
  it('useAuth outside the provider is a programming error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => renderHook(() => useAuth())).toThrow('useAuth must be used inside <AuthProvider>')
  })

  it('an expired session elsewhere sends the user back to log in', async () => {
    const { router } = renderApp('/projects')
    expect(await screen.findByText('No projects yet')).toBeInTheDocument()
    await act(() => auth.handleUnauthorized())
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
  })

  it('ignores a session that arrives after the provider has gone', async () => {
    let resolve!: (s: null) => void
    vi.spyOn(auth, 'getSession').mockImplementation(() => new Promise((r) => (resolve = r)))
    const { unmount } = renderApp('/projects')
    unmount()
    await act(async () => resolve(null))
    expect(document.body.textContent).toBe('')
  })
})
