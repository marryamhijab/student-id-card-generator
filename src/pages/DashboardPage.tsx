import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { CardGenerationWorkspace } from '../components/CardGenerationWorkspace'
import { CardTemplateWorkspace } from '../components/CardTemplateWorkspace'
import { StudentDataWorkspace } from '../components/StudentDataWorkspace'
import { supabase } from '../lib/supabase'

export function DashboardPage() {
  const { session } = useAuth()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const metadataName = session?.user.user_metadata.full_name
  const name =
    typeof metadataName === 'string' && metadataName.trim()
      ? metadataName.trim()
      : 'there'

  async function handleSignOut() {
    setLoading(true)
    setError('')
    const { error: signOutError } = await supabase.auth.signOut()
    setLoading(false)
    if (signOutError) {
      setError(signOutError.message)
      return
    }
    navigate('/login', { replace: true })
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-indigo-600 text-sm font-bold text-white">
              ID
            </span>
            <div>
              <p className="font-semibold tracking-tight">ID Studio</p>
              <p className="text-xs text-slate-500">Your private workspace</p>
            </div>
          </div>
          <button
            className="rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
            disabled={loading}
            onClick={handleSignOut}
            type="button"
          >
            {loading ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <section className="mx-auto max-w-7xl px-5 pt-8 sm:px-8">
        {error && (
          <div
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
            role="alert"
          >
            {error}
          </div>
        )}
        <p className="text-sm text-slate-500">
          Welcome, <span className="font-medium text-slate-800">{name}</span>
          {session?.user.email ? ` · ${session.user.email}` : ''}
        </p>
      </section>
      <StudentDataWorkspace />
      <CardTemplateWorkspace />
      <CardGenerationWorkspace />
    </main>
  )
}
