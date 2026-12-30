import { useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import clsx from "clsx"
import { actOnFlaggedAccount, listFlaggedAccounts, type FlaggedAccount } from "../api"
import { when } from "../ui/format"
import { useToast } from "../ui/Toast"

type Action = Parameters<typeof actOnFlaggedAccount>[1]

const FILTERS: { id: string; label: string; test: (row: FlaggedAccount) => boolean }[] = [
  { id: "pending", label: "To decide", test: (row) => row.status === "pending" },
  { id: "frozen", label: "Credits frozen", test: (row) => row.status === "frozen" || row.credits_frozen },
  { id: "suspended", label: "Suspended", test: (row) => row.status === "suspended" || row.user_status === "suspended" },
  { id: "approved", label: "Approved", test: (row) => row.status === "approved" },
  { id: "all", label: "All", test: () => true },
]

const RISK: Record<string, { label: string; tone: string }> = {
  high: { label: "High risk", tone: "text-bad" },
  medium: { label: "Medium risk", tone: "text-warn" },
  low: { label: "Low risk", tone: "text-muted" },
}

const DONE: Record<Action, string> = { approve: "approved", freeze_credits: "credits frozen", suspend: "suspended", unsuspend: "open again" }

export function SuspiciousPage() {
  const [filter, setFilter] = useState("pending")
  const query = useQuery({ queryKey: ["flagged-accounts"], queryFn: listFlaggedAccounts, refetchInterval: 10_000 })
  const all = query.data?.flagged_accounts ?? []
  const rows = all.filter(FILTERS.find((f) => f.id === filter)!.test)
  return (
    <div className="space-y-6">
      <header>
        <h1>Accounts to review</h1>
        <p className="mt-1 text-muted max-w-[68ch]">Accounts that may be taking the free trial more than once.</p>
      </header>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={clsx("min-h-9 px-3 rounded-lg font-medium", filter === f.id ? "bg-text text-bg" : "text-muted hover:bg-soft")}>{f.label} {all.filter(f.test).length}</button>
        ))}
      </div>
      {query.isError && <p role="alert" className="card p-4 text-bad">The accounts could not be loaded.</p>}
      {query.isLoading && <p className="text-muted">Loading</p>}
      {query.isSuccess && rows.length === 0 && <p className="card px-5 py-4 text-muted">No account here.</p>}
      {rows.length > 0 && <ul className="space-y-4">{rows.map((row) => <Account key={row.id} row={row} />)}</ul>}
    </div>
  )
}

function Account({ row }: { row: FlaggedAccount }) {
  const qc = useQueryClient()
  const toast = useToast()
  const act = useMutation({
    mutationFn: (action: Action) => actOnFlaggedAccount(row.user_id, action),
    onSuccess: (_, action) => {
      toast("success", `${row.email}: ${DONE[action]}`)
      qc.invalidateQueries({ queryKey: ["flagged-accounts"] })
    },
    onError: (err: Error) => toast("error", err.message),
  })
  const signals = Object.entries(row.signals ?? {})
  const risk = RISK[row.risk_level] ?? RISK.low!
  const closed = row.user_status === "suspended"
  return (
    <li className="card p-5 flex flex-wrap items-center gap-x-10 gap-y-4">
      <div className="flex-1 basis-72 min-w-0">
        <Link to={`/users/${row.user_id}`} className="font-semibold hover:underline break-all">{row.email}</Link>
        <div>{row.flag_reason}</div>
        <div className="text-muted text-[15px]"><span className={clsx("font-medium", risk.tone)}>{risk.label}, {row.risk_score}</span>, {when(row.created_at)}{closed && ", suspended"}{!closed && row.credits_frozen && ", credits frozen"}</div>
        {signals.length > 0 && (
          <details className="mt-1 text-[15px]">
            <summary className="cursor-pointer text-muted hover:text-text w-fit">Details</summary>
            <dl className="mt-1">
              {row.canonical_email && row.canonical_email !== row.email && <div>Same mailbox as {row.canonical_email}</div>}
              {signals.map(([key, value]) => <div key={key}><dt className="inline text-muted">{key.replaceAll("_", " ")}: </dt><dd className="inline break-all">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd></div>)}
            </dl>
          </details>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {closed && <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate("unsuspend")}>Open again</button>}
        {!closed && (
          <>
            <button type="button" className="btn-danger" disabled={act.isPending} onClick={() => act.mutate("suspend")}>Suspend</button>
            {!row.credits_frozen && <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate("freeze_credits")}>Freeze credits</button>}
            {(row.status !== "approved" || row.credits_frozen) && <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate("approve")}>Approve</button>}
          </>
        )}
      </div>
    </li>
  )
}
