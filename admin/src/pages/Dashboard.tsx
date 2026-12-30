import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { dashboardOverview, getAdminBilling, providerHealth } from "../api"
import { dt, usd } from "../ui/format"
import { usePending } from "../ui/Sidebar"

const count = (value: unknown) => Number(value ?? 0).toLocaleString("en-US")

export function Dashboard() {
  const overview = useQuery({ queryKey: ["dashboard"], queryFn: dashboardOverview, refetchInterval: 30_000 })
  const health = useQuery({ queryKey: ["health"], queryFn: providerHealth, refetchInterval: 60_000 })
  const billing = useQuery({ queryKey: ["admin-billing"], queryFn: getAdminBilling, refetchInterval: 30_000 })
  const pending = usePending()

  const totals = overview.data?.totals
  const counts = overview.data?.counts
  const down = health.data?.providers.filter((p) => p.enabled && !p.healthy) ?? []
  const failed = overview.isError || health.isError || billing.isError || pending.failed

  const todo = [
    pending.payments > 0 && { to: "/payments", text: `${pending.payments} payment${pending.payments > 1 ? "s" : ""} to confirm`, action: "Open payments" },
    pending.reviews > 0 && { to: "/suspicious", text: `${pending.reviews} account${pending.reviews > 1 ? "s" : ""} to review`, action: "Review" },
    ...down.map((p) => ({ to: "/providers", text: `${p.name} does not answer`, action: "Open providers" })),
    counts && Number(counts.active_models) === 0 && { to: "/models", text: "No model is on: customers get no answer", action: "Open models" },
  ].filter((row) => !!row)

  return (
    <div className="space-y-10">
      <h1>Home</h1>
      {failed && <p role="alert" className="card p-4 text-bad">Some numbers could not be loaded. They will be tried again shortly.</p>}

      <section>
        <h2 className="text-xl mb-3">Needs you</h2>
        {todo.length > 0 && (
          <ul className="card divide-y divide-line">
            {todo.map((row) => (
              <li key={row.text} className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-lg font-medium">{row.text}</span>
                <Link to={row.to} className="btn-primary">{row.action}</Link>
              </li>
            ))}
          </ul>
        )}
        {todo.length === 0 && !failed && <p className="card px-5 py-4 text-muted">{pending.ready && health.isSuccess && overview.isSuccess ? "Nothing. Everything works." : "Loading"}</p>}
      </section>

      <section>
        <h2 className="text-xl mb-3">Business</h2>
        <dl className="card overflow-hidden grid grid-cols-2 lg:grid-cols-4 gap-px !bg-line">
          <Figure label="Paid by customers" value={billing.data && dt(billing.data.paid_dt)} />
          <Figure label="Paid to AI providers" value={billing.data && usd(billing.data.total_ai_usage_cost_usd)} />
          <Figure label="Accounts" value={counts && count(counts.users)} />
          <Figure label="Requests today" value={totals && count(totals.requests_today)} />
        </dl>
      </section>

      <section>
        <h2 className="text-xl mb-3">Last 24 hours</h2>
        <div className="card p-5">
          {overview.data ? <Hours rows={overview.data.requestsTimeline} /> : <p className="text-muted">{overview.isError ? "Not available" : "Loading"}</p>}
        </div>
      </section>

      <section className="grid lg:grid-cols-2 gap-6">
        <div>
          <h2 className="text-xl mb-3">Providers</h2>
          <ul className="card divide-y divide-line">
            {health.data?.providers.filter((p) => p.enabled).map((p) => (
              <li key={p.id} className="px-5 py-3 flex justify-between gap-4">
                <span className="font-medium">{p.name}</span>
                <span className={p.healthy ? "text-good" : "text-bad"}>{p.healthy ? "Works" : "Does not answer"}</span>
              </li>
            ))}
            {health.data?.providers.every((p) => !p.enabled) && <li className="px-5 py-3 text-muted">No provider is on.</li>}
          </ul>
        </div>
        <div>
          <h2 className="text-xl mb-3">Most used models, 7 days</h2>
          <ul className="card divide-y divide-line">
            {overview.data?.modelUsage.slice(0, 5).map((row: any) => (
              <li key={row.model_label} className="px-5 py-3 flex justify-between gap-4">
                <span className="font-medium break-all">{row.model_label}</span>
                <span className="text-muted whitespace-nowrap">{count(row.requests)}, {usd(Number(row.cost))}</span>
              </li>
            ))}
            {overview.data?.modelUsage.length === 0 && <li className="px-5 py-3 text-muted">No request yet.</li>}
          </ul>
        </div>
      </section>
    </div>
  )
}

function Figure({ label, value }: { label: string; value?: string }) {
  return (
    <div className="p-5 bg-panel">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">{value ?? "–"}</dd>
    </div>
  )
}

function Hours({ rows }: { rows: { bucket: string; requests: string; failed: string }[] }) {
  const known = new Map(rows.map((row) => [Math.floor(new Date(row.bucket).getTime() / 3_600_000), row]))
  const now = Math.floor(Date.now() / 3_600_000)
  const hours = Array.from({ length: 24 }, (_, i) => {
    const row = known.get(now - 23 + i)
    return { at: new Date((now - 23 + i) * 3_600_000), all: Number(row?.requests ?? 0), failed: Number(row?.failed ?? 0) }
  })
  const top = Math.max(1, ...hours.map((h) => h.all))
  const all = hours.reduce((sum, h) => sum + h.all, 0)
  const failed = hours.reduce((sum, h) => sum + h.failed, 0)
  const time = (at: Date) => at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  return (
    <>
      <p className="mb-5"><strong className="text-2xl font-semibold">{count(all)}</strong> requests, <span className={failed ? "text-bad" : "text-muted"}>{count(failed)} failed</span></p>
      <div className="h-36 flex border-b border-line-strong">
        {hours.map((h) => (
          <div key={h.at.getTime()} title={`${time(h.at)}: ${h.all} requests, ${h.failed} failed`} className="flex-1 h-full px-px sm:px-0.5 flex flex-col justify-end">
            <div className="bg-fill" style={{ height: `${(h.failed / top) * 100}%` }} />
            <div className="bg-text" style={{ height: `${((h.all - h.failed) / top) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-sm text-muted"><span>{time(hours[0]!.at)}</span><span>Now</span></div>
    </>
  )
}
