/** Forgot password and reset password pages, with the mock auth adapter (no Supabase keys in tests). */
import { configure, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderApp } from '@/test/render'
import { auth } from './auth'

configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const USERS = 'sddg.mock.users'
const account = () => localStorage.setItem(USERS, JSON.stringify([{ email: 'dev@sddg.test', password: 'password1', verified: true }]))

describe('forgot password', () => {
  it('is linked from log in and keeps the typed email', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/login', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'dev@sddg.test')
    await user.click(screen.getByRole('link', { name: 'Forgot password?' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/forgot-password'))
    expect(await screen.findByLabelText('Email')).toHaveValue('dev@sddg.test')
  })

  it('checks the email, then answers the same way for an unknown address', async () => {
    const user = userEvent.setup()
    renderApp('/forgot-password', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'nope')
    await user.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Email'))
    await user.type(screen.getByLabelText('Email'), 'ghost@sddg.test')
    await user.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(await screen.findByRole('heading', { name: 'Check your inbox' })).toBeInTheDocument()
    expect(screen.getByText(/If an account exists for/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Simulate clicking the link' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Send again in/ })).toBeDisabled()
  })

  it('resets the password through the emailed link and logs in with the new one', async () => {
    account()
    const user = userEvent.setup()
    const { router } = renderApp('/forgot-password', { signedIn: false })
    await user.type(await screen.findByLabelText('Email'), 'dev@sddg.test')
    await user.click(screen.getByRole('button', { name: 'Send reset link' }))
    await user.click(await screen.findByRole('button', { name: 'Simulate clicking the link' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/reset-password'))

    await user.type(await screen.findByLabelText('New password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    expect(screen.getByText('Your password does not meet every rule below.')).toBeInTheDocument()
    expect(screen.getByText('Type your new password again.')).toBeInTheDocument()

    await user.clear(screen.getByLabelText('New password'))
    await user.type(screen.getByLabelText('New password'), 'Library#42')
    await user.type(screen.getByLabelText('Confirm new password'), 'Library#42')
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(await screen.findByText('Password changed. Log in with your new password.')).toBeInTheDocument()

    await expect(auth.signIn('dev@sddg.test', 'password1')).rejects.toThrow('Email or password is incorrect.')
    await expect(auth.signIn('dev@sddg.test', 'Library#42')).resolves.toMatchObject({ email: 'dev@sddg.test' })
  })

  it('says when a reset link has expired and offers a new one', async () => {
    const user = userEvent.setup()
    renderApp('/reset-password', { signedIn: false })
    await user.type(await screen.findByLabelText('New password'), 'Library#42')
    await user.type(screen.getByLabelText('Confirm new password'), 'Library#42')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText("This reset link didn't work")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Get a new link' })).toHaveAttribute('href', '/forgot-password')
  })

  it('shows the reason Supabase put in a failed link', async () => {
    renderApp('/reset-password#error_description=Email+link+is+invalid+or+has+expired', { signedIn: false })
    expect(await screen.findByText(/Email link is invalid or has expired/)).toBeInTheDocument()
  })

  it('refuses reusing the current password', async () => {
    account()
    await auth.requestPasswordReset('dev@sddg.test')
    await expect(auth.resetPassword('password1')).rejects.toThrow() // fails the rules anyway
    localStorage.setItem(USERS, JSON.stringify([{ email: 'dev@sddg.test', password: 'Library#42', verified: true }]))
    await expect(auth.resetPassword('Library#42')).rejects.toThrow(/not used/)
  })
})
