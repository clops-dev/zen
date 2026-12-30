import { Suspense, Component, type ReactNode } from "react"
import { Routes, Route, Navigate, useLocation, Outlet } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Sidebar } from "./ui/Sidebar"
import { Login } from "./pages/Login"
import { Dashboard } from "./pages/Dashboard"
import { ProvidersPage } from "./pages/Providers"
import { ModelsPage } from "./pages/Models"
import { RoutingPage } from "./pages/Routing"
import { CombosPage } from "./pages/Combos"
import { ComboEditor } from "./pages/ComboEditor"
import { ApiKeysPage } from "./pages/ApiKeys"
import { RequestsPage } from "./pages/Requests"
import { UsersPage } from "./pages/Users"
import { PaymentsPage } from "./pages/Payments"
import { CustomerPage } from "./pages/Customer"
import { WalletPage } from "./pages/Wallet"
import { AuditPage } from "./pages/Audit"
import { SuspiciousPage } from "./pages/Suspicious"
import { SettingsPage } from "./pages/Settings"
import { me } from "./api"

/** Per-route error boundary. Without this, a render-time exception in a
 * page silently blanks the whole <Outlet /> and the user sees a black
 * panel with zero signal. Catching it here shows the message in-app and
 * keeps the Sidebar/Topbar usable. */
class RouteBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error("[RouteBoundary]", error)
  }
  render() {
    if (this.state.error) {
      return (
        <div className="card p-6 border border-bad/30">
          <h2 className="text-lg font-semibold text-bad mb-2">
            This page could not be shown.
          </h2>
          <p className="text-sm text-muted mb-3">
            {this.state.error.message}
          </p>
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

/** Cached session check. Uses TanStack Query so every consumer reads the
 * same result — no per-route refetch. `staleTime: Infinity` because the
 * session doesn't change while the tab is open; logout clears the cache
 * explicitly. */
function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: me,
    staleTime: Infinity,
    retry: false,
  })
}

/** One layout for every page: the menu stays, only the content changes. */
function Shell() {
  const session = useSession()
  return (
    <div className="lg:flex min-h-screen">
      <Sidebar email={session.data?.user.email} />
      <main className="flex-1 min-w-0">
        <div className="max-w-[1120px] mx-auto px-4 sm:px-8 pt-8 lg:pt-12 pb-24">
          <Suspense fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        </div>
      </main>
    </div>
  )
}

/** Full-page fallback shown only on the very first app boot, when there's
 * no previous page to keep mounted. After that, React 18's startTransition
 * keeps the prior page visible while the next one's data loads. */
function PageSkeleton() {
  return (
    <p className="py-16 text-center text-muted" role="status">Loading</p>
  )
}

/** Gate that flips to /login if not admin. Reads the cached session, no
 * per-route refetch. */
function RequireAdmin() {
  const session = useSession()
  const loc = useLocation()
  if (session.isLoading) return <PageSkeleton />
  if (session.isError || !session.data || session.data.user.role !== "admin") {
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />
  }
  return <Outlet />
}

export function App() {
  return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<RequireAdmin />}>
          <Route element={<Shell />}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<RouteBoundary><Dashboard /></RouteBoundary>} />
            <Route path="/providers" element={<RouteBoundary><ProvidersPage /></RouteBoundary>} />
            <Route path="/models" element={<RouteBoundary><ModelsPage /></RouteBoundary>} />
            <Route path="/routing" element={<RouteBoundary><RoutingPage /></RouteBoundary>} />
            <Route path="/combos" element={<RouteBoundary><CombosPage /></RouteBoundary>} />
            <Route path="/combos/new" element={<RouteBoundary><ComboEditor /></RouteBoundary>} />
            <Route path="/combos/:id" element={<RouteBoundary><ComboEditor /></RouteBoundary>} />
            <Route path="/api-keys" element={<RouteBoundary><ApiKeysPage /></RouteBoundary>} />
            <Route path="/requests" element={<RouteBoundary><RequestsPage /></RouteBoundary>} />
            <Route path="/users" element={<RouteBoundary><UsersPage /></RouteBoundary>} />
            <Route path="/payments" element={<RouteBoundary><PaymentsPage /></RouteBoundary>} />
            <Route path="/users/:id" element={<RouteBoundary><CustomerPage /></RouteBoundary>} />
            <Route path="/wallet" element={<RouteBoundary><WalletPage /></RouteBoundary>} />
            <Route path="/audit" element={<RouteBoundary><AuditPage /></RouteBoundary>} />
            <Route path="/suspicious" element={<RouteBoundary><SuspiciousPage /></RouteBoundary>} />
            <Route path="/settings" element={<RouteBoundary><SettingsPage /></RouteBoundary>} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Route>
        </Route>
      </Routes>
  )
}