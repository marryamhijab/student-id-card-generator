import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { AuthLayout } from '../components/AuthLayout'
import { supabase } from '../lib/supabase'

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" className="size-5">
      <path
        d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.2A10.7 10.7 0 0112 5c5.2 0 8.7 4.7 9.5 6-.3.5-1.4 2-3.1 3.4M6.2 6.2C3.9 7.7 2.7 9.7 2.5 11c.5.8 4 8 9.5 8 1.1 0 2.1-.2 3-.6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
    </svg>
  ) : (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" className="size-5">
      <path
        d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  )
}

function Field({
  label,
  name,
  type = 'text',
  value,
  onChange,
  placeholder,
  autoComplete,
  minLength,
  required = true,
}: {
  label: string
  name: string
  type?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  autoComplete: string
  minLength?: number
  required?: boolean
}) {
  const [visible, setVisible] = useState(false)
  const isPassword = type === 'password'

  return (
    <div>
      <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor={name}>
        {label}
      </label>
      <span className="relative block">
        <input
          autoComplete={autoComplete}
          className="h-12 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10"
          id={name}
          minLength={minLength}
          name={name}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          required={required}
          type={isPassword && visible ? 'text' : type}
          value={value}
        />
        {isPassword && (
          <button
            aria-label={visible ? 'Hide password' : 'Show password'}
            className="absolute inset-y-0 right-0 flex items-center px-3.5 text-slate-400 transition hover:text-slate-700"
            onClick={() => setVisible((current) => !current)}
            type="button"
          >
            <EyeIcon visible={visible} />
          </button>
        )}
      </span>
    </div>
  )
}

function Feedback({ children, kind = 'error' }: { children: ReactNode; kind?: 'error' | 'success' }) {
  return (
    <div
      className={`rounded-xl border px-3.5 py-3 text-sm leading-5 ${
        kind === 'success'
          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
          : 'border-rose-200 bg-rose-50 text-rose-700'
      }`}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      {children}
    </div>
  )
}

function SubmitButton({ loading, children }: { loading: boolean; children: string }) {
  return (
    <button
      className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white shadow-lg shadow-indigo-200/70 transition hover:bg-indigo-700 focus:outline-none focus:ring-4 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-65"
      disabled={loading}
      type="submit"
    >
      {loading && (
        <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
      )}
      {children}
    </button>
  )
}

function PageHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return (
    <div className="mb-8">
      <p className="text-sm font-semibold text-indigo-600">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">
        {title}
      </h2>
      <p className="mt-2 text-sm leading-6 text-slate-500">{description}</p>
    </div>
  )
}

function requestError(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'We could not complete your request. Please check your connection and try again.'
}

export function SignupPage() {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [confirmationSent, setConfirmationSent] = useState(false)
  const navigate = useNavigate()

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (password !== confirmPassword) {
      setError('Your passwords do not match.')
      return
    }

    setLoading(true)
    try {
      const { data, error: signupError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { full_name: fullName.trim() },
          emailRedirectTo: `${window.location.origin}/dashboard`,
        },
      })

      if (signupError) {
        setError(signupError.message)
      } else if (data.session) {
        navigate('/dashboard', { replace: true })
      } else {
        setConfirmationSent(true)
      }
    } catch (requestFailure) {
      setError(requestError(requestFailure))
    } finally {
      setLoading(false)
    }
  }

  if (confirmationSent) {
    return (
      <div>
        <PageHeading
          description="One last step before your workspace is ready."
          eyebrow="Account created"
          title="Check your inbox"
        />
        <Feedback kind="success">
          We sent a confirmation link to <strong>{email}</strong>. Confirm your
          email to finish creating your account, then sign in.
        </Feedback>
        <Link
          className="mt-6 flex h-12 items-center justify-center rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          to="/login"
        >
          Go to login
        </Link>
      </div>
    )
  }

  return (
    <div>
      <PageHeading
        description="Set up your private workspace in just a moment."
        eyebrow="Get started"
        title="Create your account"
      />
      <form className="space-y-5" onSubmit={handleSubmit}>
        {error && <Feedback>{error}</Feedback>}
        <Field
          autoComplete="name"
          label="Full name"
          name="fullName"
          onChange={setFullName}
          placeholder="Your name"
          value={fullName}
        />
        <Field
          autoComplete="email"
          label="Email address"
          name="email"
          onChange={setEmail}
          placeholder="you@example.com"
          type="email"
          value={email}
        />
        <Field
          autoComplete="new-password"
          label="Password"
          minLength={8}
          name="password"
          onChange={setPassword}
          placeholder="At least 8 characters"
          type="password"
          value={password}
        />
        <Field
          autoComplete="new-password"
          label="Confirm password"
          minLength={8}
          name="confirmPassword"
          onChange={setConfirmPassword}
          placeholder="Enter your password again"
          type="password"
          value={confirmPassword}
        />
        <div className="pt-1">
          <SubmitButton loading={loading}>Create account</SubmitButton>
        </div>
      </form>
      <p className="mt-7 text-center text-sm text-slate-500">
        Already have an account?{' '}
        <Link className="font-semibold text-indigo-600 hover:text-indigo-700" to="/login">
          Sign in
        </Link>
      </p>
    </div>
  )
}

export function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      const { error: loginError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })
      if (loginError) {
        setError(loginError.message)
      } else {
        navigate('/dashboard', { replace: true })
      }
    } catch (requestFailure) {
      setError(requestError(requestFailure))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <PageHeading
        description="Welcome back. Sign in to continue to your workspace."
        eyebrow="Welcome back"
        title="Sign in to ID Studio"
      />
      <form className="space-y-5" onSubmit={handleSubmit}>
        {error && <Feedback>{error}</Feedback>}
        <Field
          autoComplete="email"
          label="Email address"
          name="email"
          onChange={setEmail}
          placeholder="you@example.com"
          type="email"
          value={email}
        />
        <div className="space-y-2">
          <Field
            autoComplete="current-password"
            label="Password"
            name="password"
            onChange={setPassword}
            placeholder="Enter your password"
            type="password"
            value={password}
          />
          <div className="flex justify-end">
            <Link
              className="text-sm font-medium text-indigo-600 hover:text-indigo-700"
              to="/forgot-password"
            >
              Forgot password?
            </Link>
          </div>
        </div>
        <div className="pt-1">
          <SubmitButton loading={loading}>Sign in</SubmitButton>
        </div>
      </form>
      <p className="mt-7 text-center text-sm text-slate-500">
        New to ID Studio?{' '}
        <Link className="font-semibold text-indigo-600 hover:text-indigo-700" to="/signup">
          Create an account
        </Link>
      </p>
    </div>
  )
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo: `${window.location.origin}/reset-password` },
      )
      if (resetError) {
        setError(resetError.message)
      } else {
        setSent(true)
      }
    } catch (requestFailure) {
      setError(requestError(requestFailure))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <PageHeading
        description="We'll email you a secure link to choose a new password."
        eyebrow="Account recovery"
        title="Reset your password"
      />
      {sent ? (
        <Feedback kind="success">
          If an account exists for <strong>{email}</strong>, a password reset
          link is on its way. Check your inbox.
        </Feedback>
      ) : (
        <form className="space-y-5" onSubmit={handleSubmit}>
          {error && <Feedback>{error}</Feedback>}
          <Field
            autoComplete="email"
            label="Email address"
            name="email"
            onChange={setEmail}
            placeholder="you@example.com"
            type="email"
            value={email}
          />
          <SubmitButton loading={loading}>Send reset link</SubmitButton>
        </form>
      )}
      <p className="mt-7 text-center text-sm text-slate-500">
        Remember your password?{' '}
        <Link className="font-semibold text-indigo-600 hover:text-indigo-700" to="/login">
          Back to sign in
        </Link>
      </p>
    </div>
  )
}

export function ResetPasswordPage() {
  const { session, loading: sessionLoading } = useAuth()
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState(false)
  const navigate = useNavigate()

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (password !== confirmPassword) {
      setError('Your passwords do not match.')
      return
    }

    setLoading(true)
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) {
        setError(updateError.message)
      } else {
        setUpdated(true)
      }
    } catch (requestFailure) {
      setError(requestError(requestFailure))
    } finally {
      setLoading(false)
    }
  }

  if (sessionLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div
          aria-label="Checking password reset link"
          className="size-9 animate-spin rounded-full border-4 border-indigo-100 border-t-indigo-600"
          role="status"
        />
      </div>
    )
  }

  if (!session) {
    return (
      <AuthLayout>
        <PageHeading
          description="Open the password reset link from your email to continue."
          eyebrow="Secure recovery"
          title="Reset link needed"
        />
        <Feedback>
          This reset link is invalid or has expired. Request a new one to
          continue.
        </Feedback>
        <Link
          className="mt-6 flex h-12 items-center justify-center rounded-xl bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700"
          to="/forgot-password"
        >
          Request a new link
        </Link>
      </AuthLayout>
    )
  }

  if (updated) {
    return (
      <AuthLayout>
        <PageHeading
          description="Your account is secure with the new password."
          eyebrow="Password updated"
          title="You're all set"
        />
        <Feedback kind="success">Your password has been changed.</Feedback>
        <button
          className="mt-6 h-12 w-full rounded-xl bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700"
          onClick={() => navigate('/dashboard', { replace: true })}
          type="button"
        >
          Continue to workspace
        </button>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout>
      <PageHeading
        description="Choose a new password for your account."
        eyebrow="Secure recovery"
        title="Create a new password"
      />
      <form className="space-y-5" onSubmit={handleSubmit}>
        {error && <Feedback>{error}</Feedback>}
        <Field
          autoComplete="new-password"
          label="New password"
          minLength={8}
          name="password"
          onChange={setPassword}
          placeholder="At least 8 characters"
          type="password"
          value={password}
        />
        <Field
          autoComplete="new-password"
          label="Confirm new password"
          minLength={8}
          name="confirmPassword"
          onChange={setConfirmPassword}
          placeholder="Enter your password again"
          type="password"
          value={confirmPassword}
        />
        <SubmitButton loading={loading}>Update password</SubmitButton>
      </form>
    </AuthLayout>
  )
}
