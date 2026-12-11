import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

function BrandMark() {
  return (
    <Link aria-label="ID Studio home" className="inline-flex items-center gap-3" to="/">
      <span className="flex size-10 items-center justify-center rounded-xl bg-indigo-600 text-sm font-bold text-white shadow-lg shadow-indigo-200">
        ID
      </span>
      <span className="text-[17px] font-semibold tracking-tight text-slate-950">
        ID Studio
      </span>
    </Link>
  )
}

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-white lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(460px,0.9fr)]">
      <section className="relative hidden min-h-screen overflow-hidden bg-[#101329] px-12 py-10 text-white lg:flex lg:flex-col xl:px-20">
        <div className="absolute -left-44 top-28 size-[30rem] rounded-full bg-indigo-600/25 blur-[100px]" />
        <div className="absolute -bottom-48 right-0 size-[34rem] rounded-full bg-violet-500/20 blur-[120px]" />
        <div className="relative z-10">
          <BrandMark />
        </div>

        <div className="relative z-10 my-auto max-w-xl pb-16">
          <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-2 text-xs font-medium text-indigo-100">
            <span className="size-1.5 rounded-full bg-emerald-400" />
            A clearer way to create ID cards
          </div>
          <h1 className="text-5xl font-semibold leading-[1.1] tracking-tight xl:text-6xl">
            Every card,
            <br />
            <span className="bg-gradient-to-r from-indigo-300 to-violet-300 bg-clip-text text-transparent">
              made personal.
            </span>
          </h1>
          <p className="mt-6 max-w-md text-base leading-7 text-slate-300">
            Bring your student data and card designs together in one thoughtfully
            simple workspace.
          </p>

          <div className="mt-12 max-w-md rounded-2xl border border-white/10 bg-white/[0.07] p-5 shadow-2xl shadow-black/20 backdrop-blur">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div>
                <p className="text-sm font-medium">Your workspace</p>
                <p className="mt-1 text-xs text-slate-400">Everything in one place</p>
              </div>
              <span className="rounded-lg bg-indigo-400/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200">
                PRIVATE
              </span>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-3">
              {[
                ['01', 'Your data'],
                ['02', 'Your design'],
                ['03', 'Your cards'],
              ].map(([number, label]) => (
                <div
                  className="rounded-xl border border-white/10 bg-slate-950/20 p-3"
                  key={number}
                >
                  <p className="text-xs font-semibold text-indigo-300">{number}</p>
                  <p className="mt-3 text-xs text-slate-200">{label}</p>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-8 text-xs text-slate-500">
            Your account and workspace are yours alone.
          </p>
        </div>
      </section>

      <section className="flex min-h-screen flex-col px-5 py-6 sm:px-10 lg:px-14 xl:px-20">
        <div className="lg:hidden">
          <BrandMark />
        </div>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[420px]">{children}</div>
        </div>
        <footer className="pb-2 text-center text-xs text-slate-400">
          Secure, private workspace for your ID cards
        </footer>
      </section>
    </main>
  )
}
