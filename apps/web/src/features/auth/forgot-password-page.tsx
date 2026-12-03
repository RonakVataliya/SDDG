import { ArrowLeftIcon, MailCheckIcon } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { FieldError, Input, Label } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { Spinner } from '@/components/ui/spinner'
import { auth, AuthError, isMockAuth, mockHasResetLink } from './auth'
import { AuthLayout } from './auth-layout'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const COOLDOWN_SECONDS = 60

/** Step 1 of a password reset: ask for the email and send the link. The answer never says whether the address
 *  has an account, so this page cannot be used to find out who is registered. */
export function ForgotPasswordPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState((location.state as { email?: string } | null)?.email ?? '')
  const [touched, setTouched] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const emailError = touched && !EMAIL_RE.test(email.trim()) ? 'Enter a valid email address.' : undefined

  async function send(e?: FormEvent) {
    e?.preventDefault()
    setTouched(true)
    setError(null)
    if (!EMAIL_RE.test(email.trim())) return
    setPending(true)
    try {
      await auth.requestPasswordReset(email)
      setSentTo(email.trim())
      setCooldown(COOLDOWN_SECONDS)
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Could not send the reset link. Try again.')
    } finally {
      setPending(false)
    }
  }

  if (sentTo) {
    return (
      <AuthLayout
        title="Check your inbox"
        subtitle={
          <>
            If an account exists for <strong className="text-ink">{sentTo}</strong>, we sent a link to reset its password.
            The link is valid for 1 hour.
          </>
        }
      >
        <div className="space-y-5">
          <div className="flex justify-center text-accent">
            <MailCheckIcon className="size-10" aria-hidden />
          </div>
          {error && <Notice tone="error" title={error} />}
          <p className="text-[13px] text-slate">Didn&rsquo;t get it? Check your spam folder, or make sure you typed the address you signed up with.</p>
          <Button variant="secondary" className="w-full" disabled={pending || cooldown > 0} onClick={() => void send()}>
            {pending && <Spinner label="Sending" />}
            {cooldown > 0 ? `Send again in ${cooldown}s` : 'Send the link again'}
          </Button>
          <Button variant="ghost" className="w-full" onClick={() => setSentTo(null)}>
            Use a different email
          </Button>
          {isMockAuth && mockHasResetLink(sentTo) && (
            <Notice tone="warning" title="Mock auth (no Supabase keys set)">
              No email is sent in mock mode.{' '}
              <button type="button" className="font-medium underline" onClick={() => navigate('/reset-password')}>
                Simulate clicking the link
              </button>
            </Notice>
          )}
          <BackToLogin email={sentTo} />
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Forgot your password?" subtitle="Enter your account's email and we'll send you a link to choose a new one.">
      <form onSubmit={send} className="space-y-4" noValidate>
        {error && <Notice tone="error" title={error} />}
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            autoFocus
            value={email}
            aria-invalid={!!emailError}
            aria-describedby="email-error"
            onChange={(e) => setEmail(e.target.value)}
          />
          <FieldError id="email-error">{emailError}</FieldError>
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending || !email}>
          {pending && <Spinner className="text-on-ink" label="Sending" />}
          Send reset link
        </Button>
        <BackToLogin email={email} />
      </form>
    </AuthLayout>
  )
}

function BackToLogin({ email }: { email: string }) {
  return (
    <p className="text-center text-sm">
      <Link to="/login" state={{ email }} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
        <ArrowLeftIcon className="size-3.5" aria-hidden /> Back to log in
      </Link>
    </p>
  )
}
