import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { AuthLayout } from './components/AuthLayout'

const LoginPage = lazy(() =>
  import('./pages/AuthPages').then((module) => ({
    default: module.LoginPage,
  })),
)
const SignupPage = lazy(() =>
  import('./pages/AuthPages').then((module) => ({
    default: module.SignupPage,
  })),
)
const ForgotPasswordPage = lazy(() =>
  import('./pages/AuthPages').then((module) => ({
    default: module.ForgotPasswordPage,
  })),
)
const ResetPasswordPage = lazy(() =>
  import('./pages/AuthPages').then((module) => ({
    default: module.ResetPasswordPage,
  })),
)
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((module) => ({
    default: module.DashboardPage,
  })),
)

function RouteLoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50">
      <div
        aria-label="Loading page"
        className="size-9 animate-spin rounded-full border-4 border-indigo-100 border-t-indigo-600"
        role="status"
      />
    </div>
  )
}

function ProtectedRoute() {
  const { session, loading } = useAuth()

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div
          aria-label="Loading your workspace"
          className="size-9 animate-spin rounded-full border-4 border-indigo-100 border-t-indigo-600"
          role="status"
        />
      </div>
    )
  }

  return session ? <DashboardPage /> : <Navigate replace to="/login" />
}

function PublicOnlyRoute({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth()

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div
          aria-label="Loading"
          className="size-9 animate-spin rounded-full border-4 border-indigo-100 border-t-indigo-600"
          role="status"
        />
      </div>
    )
  }

  return session ? <Navigate replace to="/dashboard" /> : <>{children}</>
}

function AppRoutes() {
  const { error } = useAuth()

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
          <h1 className="text-lg font-semibold text-slate-950">
            Session unavailable
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">{error}</p>
          <button
            className="mt-5 h-11 w-full rounded-xl bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700"
            onClick={() => window.location.reload()}
            type="button"
          >
            Try again
          </button>
        </div>
      </main>
    )
  }

  return (
    <Suspense fallback={<RouteLoadingScreen />}>
      <Routes>
        <Route
          path="/login"
          element={
            <PublicOnlyRoute>
              <AuthLayout>
                <LoginPage />
              </AuthLayout>
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/signup"
          element={
            <PublicOnlyRoute>
              <AuthLayout>
                <SignupPage />
              </AuthLayout>
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <PublicOnlyRoute>
              <AuthLayout>
                <ForgotPasswordPage />
              </AuthLayout>
            </PublicOnlyRoute>
          }
        />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/dashboard" element={<ProtectedRoute />} />
        <Route path="*" element={<Navigate replace to="/dashboard" />} />
      </Routes>
    </Suspense>
  )
}

function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  )
}

export default App
