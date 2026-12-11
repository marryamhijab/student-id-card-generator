import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'

interface AuthContextValue {
  session: Session | null
  loading: boolean
  error: string | null
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let authEventVersion = 0

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      authEventVersion += 1
      setSession(nextSession)
      setError(null)
      setLoading(false)
    })

    const initialVersion = authEventVersion
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (error) {
        setError(error.message)
        setLoading(false)
        return
      }
      if (authEventVersion === initialVersion) {
        setSession(data.session)
        setError(null)
        setLoading(false)
      }
    }).catch((failure: unknown) => {
      if (!active) return
      setError(
        failure instanceof Error
          ? failure.message
          : 'We could not restore your session. Please try again.',
      )
      setLoading(false)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  return (
    <AuthContext.Provider value={{ session, loading, error }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
