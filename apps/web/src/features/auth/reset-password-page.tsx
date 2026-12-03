import { CheckIcon, EyeIcon, EyeOffIcon, XIcon } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { FieldError, Input, Label } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { auth, AuthError } from './auth'
import { useAuth } from './auth-context'
import { AuthLayout } from './auth-layout'
import { PASSWORD_RULES, passwordIsValid } from './password'

/** Step 2 of a password reset: the page the emailed link opens. The server checks the same password rules. */
export function ResetPasswordPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { session } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<AuthError | null>(null)
  const [pending, setPending] = useState(false)
  // Supabase puts a failed link's reason in the URL (#error_description=Email+link+is+invalid+or+has+expired).
  const [linkError] = useState(() => new URLSearchParams(location.hash.slice(1) || location.search).get('error_description'))

  useEffect(() => {
    // Keep the recovery token out of the address bar (and out of history) once supabase-js has read it.
    if (session && window.location.hash.includes('access_token')) window.history.replaceState(null, '', '/reset-password')
  }, [session])

  const matches = confirm.length > 0 && confirm === password
  const passwordError = touched && !passwordIsValid(password) ? 'Your password does not meet every rule below.' : undefined
  const confirmError = touched && !matches ? (confirm ? 'Passwords do not match.' : 'Type your new password again.') : undefined

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (!passwordIsValid(password) || !matches) return
    setPending(true)
    try {
      await auth.resetPassword(password)
      navigate('/login', { replace: true, state: { passwordReset: true, email: session?.email } })
    } catch (err) {
      setError(err instanceof AuthError ? err : new AuthError('Could not change the password. Try again.'))
    } finally {
      setPending(false)
    }
  }

  const expired = linkError || error?.code === 'link_expired'

  return (
    <AuthLayout title="Choose a new password" subtitle={session?.email ? `For ${session.email}.` : 'Pick something you have not used here before.'}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {expired ? (
          <Notice
            tone="error"
            title="This reset link didn't work"
            action={
              <Link to="/forgot-password" className="shrink-0 font-medium underline">
                Get a new link
              </Link>
            }
          >
            {linkError ? `${linkError}.` : error?.message}
          </Notice>
        ) : (
          error && <Notice tone="error" title={error.message} />
        )}
        <div className="space-y-1.5">
          <Label htmlFor="password">New password</Label>
          <div className="relative">
            <Input
              id="password"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              autoFocus
              value={password}
              aria-invalid={!!passwordError}
              aria-describedby="password-hint"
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
          <FieldError>{passwordError}</FieldError>
          <ul id="password-hint" aria-label="Password rules" className="flex flex-wrap gap-1.5 pt-1">
            {PASSWORD_RULES.map((r) => {
              const met = r.test(password)
              return (
                <li
                  key={r.id}
                  className={cn(
                    'inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11.5px] font-medium',
                    met ? 'bg-success-wash text-success' : touched ? 'bg-danger-wash text-danger' : 'bg-rule text-ink-2',
                  )}
                >
                  {met ? <CheckIcon className="size-3" strokeWidth={3} aria-hidden /> : <XIcon className="size-3" aria-hidden />}
                  {r.label}
                  <span className="sr-only">{met ? '(done)' : '(not yet)'}</span>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="confirm">Confirm new password</Label>
          <Input
            id="confirm"
            type={show ? 'text' : 'password'}
            autoComplete="new-password"
            value={confirm}
            aria-invalid={!!confirmError}
            aria-describedby="confirm-error"
            onChange={(e) => setConfirm(e.target.value)}
          />
          {matches ? (
            <p id="confirm-error" className="flex items-center gap-1.5 text-xs text-success">
              <CheckIcon className="size-3.5" strokeWidth={3} aria-hidden /> Passwords match
            </p>
          ) : (
            <FieldError id="confirm-error">{confirmError}</FieldError>
          )}
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          {pending && <Spinner className="text-on-ink" label="Saving" />}
          Change password
        </Button>
        <p className="text-center text-sm text-slate">
          Remembered it?{' '}
          <Link to="/login" className="font-medium text-accent hover:underline">
            Log in
          </Link>
        </p>
      </form>
    </AuthLayout>
  )
}
