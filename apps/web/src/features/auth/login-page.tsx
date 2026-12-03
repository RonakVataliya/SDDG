import { ArrowRightIcon, EyeIcon, EyeOffIcon } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { Spinner } from '@/components/ui/spinner'
import { auth, AuthError, isMockAuth } from './auth'
import { useAuth } from './auth-context'
import { AuthLayout } from './auth-layout'

export function LoginPage() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const state = location.state as { from?: string; verified?: boolean; passwordReset?: boolean; email?: string } | null
  const requestedFrom = state?.from
  const from =
    typeof requestedFrom === 'string' &&
    requestedFrom.startsWith('/') &&
    !requestedFrom.startsWith('//') &&
    !requestedFrom.includes('\\')
      ? requestedFrom
      : '/projects'
  const [email, setEmail] = useState(state?.email ?? '')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState<AuthError | null>(null)
  const [pending, setPending] = useState(false)
  const [googlePending, setGooglePending] = useState(false)

  if (session) return <Navigate to={from} replace />

  async function onGoogleSignIn() {
    setError(null)
    setGooglePending(true)
    try {
      await auth.signInWithGoogle(`${window.location.origin}${from}`)
    } catch (err) {
      setError(err instanceof AuthError ? err : new AuthError('Could not start Google sign-in. Try again.'))
    } finally {
      setGooglePending(false)
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setPending(true)
    try {
      await auth.signIn(email, password)
      navigate(from, { replace: true })
    } catch (err) {
      setError(err instanceof AuthError ? err : new AuthError('Could not log in. Try again.'))
    } finally {
      setPending(false)
    }
  }

  return (
    <AuthLayout title="Welcome back" subtitle="Log in to keep designing." tab="login">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {state?.verified && !error && <Notice title="Email verified. Log in to continue." />}
        {state?.passwordReset && !error && <Notice title="Password changed. Log in with your new password." />}
        {error && (
          <Notice
            tone="error"
            title={error.message}
            action={
              error.code === 'email_not_confirmed' ? (
                <Link to="/verify-email" state={{ email }} className="shrink-0 font-medium underline">
                  Resend link
                </Link>
              ) : error.code === 'invalid_credentials' ? (
                <Link to="/forgot-password" state={{ email }} className="shrink-0 font-medium underline">
                  Reset password
                </Link>
              ) : undefined
            }
          />
        )}
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="password">Password</Label>
            <Link to="/forgot-password" state={{ email }} className="text-[12.5px] font-medium text-accent hover:underline">
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <Input
              id="password"
              type={show ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 grid w-10 place-items-center text-slate hover:text-ink"
            >
              {show ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
            </button>
          </div>
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending || !email || !password}>
          {pending && <Spinner className="text-on-ink" label="Logging in" />}
          Log in
          {!pending && <ArrowRightIcon />}
        </Button>
        {!isMockAuth && (
          <>
            <div className="flex items-center gap-3 py-1 text-xs text-slate">
              <span className="h-px flex-1 bg-rule" />
              or
              <span className="h-px flex-1 bg-rule" />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="w-full"
              disabled={pending || googlePending}
              onClick={onGoogleSignIn}
            >
              {googlePending && <Spinner label="Connecting to Google" />}
              Continue with Google
            </Button>
          </>
        )}
      </form>
    </AuthLayout>
  )
}
