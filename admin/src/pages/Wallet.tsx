import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { getAdminBilling, walletSummary } from "../api"
import { dt, STATES, TYPES, usd, when } from "../ui/format"

export function WalletPage() {
  const [type, setType] = useState("")
  const [search, setSearch] = useState("")
  const query = useQuery({ queryKey: ["walletSummary"], queryFn: walletSummary, refetchInterval: 30_000 })
  const billing = useQuery({ queryKey: ["admin-billing"], queryFn: getAdminBilling })
  const totals = query.data?.totals
  const rate = totals?.dt_per_usd
  const paid = billing.data?.paid_dt ?? 0
  const cost = Number(totals?.total_usage_cost_usd ?? 0)
  const free = Number(totals?.total_revenue_dt ?? 0) - paid
  const word = search.trim().toLowerCase()
  const moves = (query.data?.transactions ?? []).filter((tx) => (!type || tx.type === type) && (!word || tx.email.toLowerCase().includes(word) || (tx.payment_ref ?? "").toLowerCase().includes(word)))

  return (
    <div className="space-y-10">
      <header>
        <h1>Money</h1>
        <p className="mt-1 text-muted max-w-[68ch]">What customers paid and what the AI cost you.</p>
      </header>
      {(query.isError || billing.isError) && <p role="alert" className="card p-4 text-bad">The numbers could not be loaded.</p>}
      {totals && billing.data && rate && (
        <section>
          <dl className="card divide-y divide-line">
            <Line label="Paid by customers" note={dt(paid)} value={usd(paid / rate)} />
            <Line label="Paid to AI providers" note={`${totals.total_requests.toLocaleString("en-US")} requests`} value={`−${usd(cost)}`} />
            <Line strong label="Left for you" note="before taxes, hosting and the credits not used yet" value={`${paid / rate < cost ? "−" : ""}${usd(Math.abs(paid / rate - cost))}`} />
          </dl>
          <p className="mt-3 text-muted">You also gave {dt(free)} for free: trials, gifts and corrections. Amounts use your rate of {rate} DT for 1 USD.</p>
        </section>
      )}
      <section>
        <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
          <h2 className="text-xl">Last 100 movements</h2>
          <div className="flex flex-wrap gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Email or reference" aria-label="Email or reference" className="input" />
            <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" className="input">
              <option value="">All types</option>
              {Object.entries(TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
        </div>
        <div className="card overflow-x-auto">
          <table className="table-clean">
            <thead><tr><th>Date</th><th>Customer</th><th>Type</th><th>Status</th><th>Reference or note</th><th className="!text-right">Amount</th></tr></thead>
            <tbody>
              {moves.map((tx) => (
                <tr key={tx.id}>
                  <td className="whitespace-nowrap">{when(tx.created_at)}</td>
                  <td><Link to={`/users/${tx.user_id}`} className="font-medium hover:underline">{tx.email}</Link></td>
                  <td className="whitespace-nowrap">{TYPES[tx.type]}</td>
                  <td className={STATES[tx.status]?.tone}>{STATES[tx.status]?.label ?? tx.status}</td>
                  <td className="text-muted">{tx.payment_ref ?? tx.admin_note}</td>
                  <td className="text-right font-semibold whitespace-nowrap">{tx.amount_dt > 0 ? "+" : ""}{dt(tx.amount_dt)}</td>
                </tr>
              ))}
              {moves.length === 0 && <tr><td colSpan={6} className="text-muted">{query.isLoading ? "Loading" : "Nothing found."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

function Line({ label, note, value, strong }: { label: string; note: string; value: string; strong?: boolean }) {
  return (
    <div className="px-5 py-4 flex flex-wrap items-baseline justify-between gap-x-6">
      <dt><span className={strong ? "font-semibold" : ""}>{label}</span> <span className="text-muted ml-2">{note}</span></dt>
      <dd className={`text-2xl tracking-tight ${strong ? "font-semibold" : ""}`}>{value}</dd>
    </div>
  )
}
