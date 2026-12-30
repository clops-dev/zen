import { useState } from "react"
import { NavLink, useNavigate } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { LogOut, Menu, X } from "lucide-react"
import clsx from "clsx"
import { listFlaggedAccounts, listPaymentDemands, logout } from "../api"
import { Logo } from "./Logo"

const GROUPS = [
  { label: "", items: [["/dashboard", "Home"]] },
  { label: "Customers", items: [["/payments", "Payments"], ["/users", "Customers"], ["/wallet", "Money"], ["/suspicious", "To review"]] },
  { label: "AI", items: [["/providers", "Providers"], ["/models", "Models"], ["/routing", "Routing"], ["/combos", "Combos"], ["/requests", "Requests"]] },
  { label: "System", items: [["/api-keys", "API keys"], ["/audit", "Audit log"], ["/settings", "Settings"]] },
] as const

/** What waits for a decision. Shown in the menu and on the home page. */
export function usePending() {
  const demands = useQuery({ queryKey: ["paymentDemands"], queryFn: listPaymentDemands, refetchInterval: 15_000 })
  const flagged = useQuery({ queryKey: ["flagged-accounts"], queryFn: listFlaggedAccounts, refetchInterval: 30_000 })
  return {
    payments: demands.data?.demands.length ?? 0,
    reviews: flagged.data?.flagged_accounts.filter((row) => row.status === "pending").length ?? 0,
    ready: demands.isSuccess && flagged.isSuccess,
    failed: demands.isError || flagged.isError,
  }
}

export function Sidebar({ email }: { email?: string }) {
  const [open, setOpen] = useState(false)
  const pending = usePending()
  const nav = useNavigate()
  const qc = useQueryClient()
  const counts: Record<string, number> = { "/payments": pending.payments, "/suspicious": pending.reviews }

  const leave = async () => {
    await logout()
    // Clear the cached session so RequireAdmin redirects to /login.
    qc.setQueryData(["session"], null)
    qc.invalidateQueries({ queryKey: ["session"] })
    nav("/login", { replace: true })
  }

  return (
    <aside className="lg:w-60 lg:shrink-0 lg:h-screen sticky top-0 z-30 bg-bg border-b lg:border-b-0 lg:border-r border-line flex flex-col">
      <div className="px-4 lg:px-5 h-16 flex items-center justify-between shrink-0">
        <NavLink to="/dashboard" aria-label="NezCode, home"><Logo /></NavLink>
        <button type="button" className="btn-ghost lg:hidden" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Menu">{open ? <X className="size-5" /> : <Menu className="size-5" />}</button>
      </div>
      <div className={clsx("flex-1 min-h-0 flex-col max-lg:flex-none max-lg:h-[calc(100dvh-4rem)] lg:flex", open ? "flex" : "hidden")}>
        <nav aria-label="Back office" className="flex-1 overflow-y-auto px-3 pb-4" onClick={() => setOpen(false)}>
          {GROUPS.map((group) => (
            <div key={group.label} className="mb-5">
              {group.label && <div className="px-2 pb-1 text-sm text-muted">{group.label}</div>}
              {group.items.map(([to, label]) => (
                <NavLink key={to} to={to} className={({ isActive }) => clsx("flex items-center justify-between min-h-9 rounded-lg px-2 font-medium", isActive ? "bg-soft text-text" : "text-muted hover:text-text")}>
                  {label}
                  {!!counts[to] && <span className="min-w-6 text-center rounded-md bg-fill text-white text-sm font-semibold px-1.5">{counts[to]}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t border-line p-3 flex items-center gap-1">
          <span className="flex-1 min-w-0 truncate px-2 text-sm text-muted" title={email}>{email}</span>
          <button type="button" data-theme-toggle className="btn-ghost" aria-label="Light or dark" title="Light or dark">
            <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M9 2a7 7 0 0 1 0 14z" fill="currentColor" /></svg>
          </button>
          <button type="button" className="btn-ghost" onClick={leave} aria-label="Sign out" title="Sign out"><LogOut className="size-4" /></button>
        </div>
      </div>
    </aside>
  )
}
