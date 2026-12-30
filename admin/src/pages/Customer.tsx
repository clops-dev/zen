import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { creditPackages, getUserCredits, grantUserCredits } from "../api"
import { dt, STATES, TYPES, usd, when } from "../ui/format"
import { useToast } from "../ui/Toast"

export function CustomerPage() {
  const id = useParams<{ id: string }>().id!
  const query = useQuery({ queryKey: ["user-credits", id], queryFn: () => getUserCredits(id) })
  const data = query.data
  return (
    <div className="space-y-10">
      <header>
        <Link to="/users" className="text-muted hover:text-text hover:underline">All customers</Link>
        <h1 className="mt-2 break-all">{data?.user.email ?? "Customer"}</h1>
        {data && <p className="mt-3"><span className="text-4xl font-semibold tracking-tight">{dt(data.balance.balance_dt)}</span> <span className="text-muted ml-2">{usd(data.balance.balance_usd_value)} of AI usage left</span></p>}
      </header>
      {query.isLoading && <p className="text-muted">Loading</p>}
      {query.isError && <p role="alert" className="card p-4 text-bad">This customer could not be loaded.</p>}
      {data && <Give id={id} email={data.user.email} />}
      {data && (
        <section>
          <h2 className="text-xl mb-3">History</h2>
          <div className="card overflow-x-auto">
            <table className="table-clean">
              <thead><tr><th>Date</th><th>Type</th><th>Status</th><th>Reference or note</th><th className="!text-right">Amount</th></tr></thead>
              <tbody>
                {data.transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="whitespace-nowrap">{when(tx.created_at)}</td><td>{TYPES[tx.type]}</td>
                    <td className={STATES[tx.status]?.tone}>{STATES[tx.status]?.label ?? tx.status}</td>
                    <td className="text-muted break-words">{tx.payment_ref ?? tx.admin_note}</td>
                    <td className="text-right font-semibold whitespace-nowrap">{tx.amount_dt > 0 ? "+" : ""}{dt(tx.amount_dt)}</td>
                  </tr>
                ))}
                {data.transactions.length === 0 && <tr><td colSpan={5} className="text-muted">Nothing yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}

function Give({ id, email }: { id: string; email: string }) {
  const toast = useToast()
  const qc = useQueryClient()
  const packs = useQuery({ queryKey: ["credit-packages"], queryFn: creditPackages, staleTime: Infinity })
  const [amount, setAmount] = useState("15")
  const [note, setNote] = useState("")
  const [asking, setAsking] = useState(false)
  const value = Number(amount)
  const give = useMutation({
    mutationFn: () => grantUserCredits(id, value, note.trim() || undefined),
    onSuccess: (res) => {
      toast("success", `${dt(res.amount_dt)} added to ${res.user.email}`)
      setNote("")
      ;["user-credits", "walletSummary", "users", "admin-billing"].forEach((key) => qc.invalidateQueries({ queryKey: [key] }))
    },
    onError: (err: Error) => toast("error", err.message),
    onSettled: () => setAsking(false),
  })
  return (
    <section>
      <h2 className="text-xl">Give credits</h2>
      <p className="mt-1 mb-4 text-muted max-w-[68ch]">For a gift or a correction. To accept a payment, use <Link to="/payments" className="underline underline-offset-4">Payments</Link>: it keeps the reference and sends the email.</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); asking ? give.mutate() : setAsking(true) }}>
        <label className="w-32"><span className="label block mb-1.5">Amount in DT</span>
          <input type="number" min={5} max={10000} step={5} required value={amount} onChange={(e) => { setAmount(e.target.value); setAsking(false) }} className="input w-full" />
        </label>
        <label className="flex-1 basis-56"><span className="label block mb-1.5">Why</span>
          <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className="input w-full" />
        </label>
        {asking && <button type="button" className="btn" onClick={() => setAsking(false)}>Cancel</button>}
        <button type="submit" disabled={give.isPending} className={asking ? "btn-primary" : "btn"}>{asking ? `Yes, give ${dt(value)} to ${email}` : "Give"}</button>
      </form>
      {packs.data && value > 0 && <p className="mt-2 text-muted">{usd(value / packs.data.dt_per_usd)} of AI usage</p>}
    </section>
  )
}
