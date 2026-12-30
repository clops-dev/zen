import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { settings } from "../api"

export function SettingsPage() {
  const query = useQuery({ queryKey: ["settings"], queryFn: settings })
  const summary = query.data?.summary
  const rows = [
    ["Address of the site", query.data?.env?.app_url],
    ["Port", query.data?.env?.port],
    ["Accounts", summary?.users_total],
    ["Providers on", summary?.providers_active],
    ["Models on", summary?.models_active],
    ["Combos on", summary?.combos_active],
    ["Active API keys", summary?.api_keys_active],
  ]
  return (
    <div className="space-y-6 max-w-3xl">
      <header>
        <h1>Settings</h1>
        <p className="mt-1 text-muted">These values are set on the server. The text customers read before they pay is in <Link to="/payments" className="underline underline-offset-4">Payments</Link>.</p>
      </header>
      {query.isError && <p role="alert" className="card p-4 text-bad">The settings could not be loaded.</p>}
      <dl className="card divide-y divide-line">
        {rows.map(([label, value]) => (
          <div key={label} className="px-5 py-3 flex justify-between gap-6"><dt className="text-muted">{label}</dt><dd className="font-medium break-all">{value ?? "–"}</dd></div>
        ))}
      </dl>
    </div>
  )
}
