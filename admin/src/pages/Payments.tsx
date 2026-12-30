import { useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { confirmPaymentDemand, getPaymentInstructions, listPaymentDemands, rejectPaymentDemand, savePaymentInstructions, type PaymentDemand } from "../api"
import { dt, usd, when } from "../ui/format"
import { useToast } from "../ui/Toast"

export function PaymentsPage() {
  const query = useQuery({ queryKey: ["paymentDemands"], queryFn: listPaymentDemands, refetchInterval: 15_000 })
  const demands = query.data?.demands ?? []
  return (
    <div className="space-y-10">
      <header>
        <h1>Payments</h1>
        <p className="mt-1 text-muted max-w-[68ch]">Find each payment in your bank account, then confirm it. The customer gets the credits and an email.</p>
      </header>
      {query.isError && <p role="alert" className="card p-4 text-bad">The payments could not be loaded.</p>}
      {query.isLoading && <p className="text-muted">Loading</p>}
      {query.isSuccess && demands.length === 0 && <p className="card px-5 py-4 text-muted">No payment to confirm.</p>}
      {demands.length > 0 && <ul className="space-y-4">{demands.map((row) => <Demand key={row.id} row={row} />)}</ul>}
      <Instructions />
    </div>
  )
}

function Demand({ row }: { row: PaymentDemand }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [step, setStep] = useState<"" | "confirm" | "reject">("")
  const [reason, setReason] = useState("")
  const reload = () => ["paymentDemands", "walletSummary", "users", "admin-billing"].forEach((key) => qc.invalidateQueries({ queryKey: [key] }))
  const onError = (err: Error) => {
    toast("error", err.message)
    setStep("")
    reload()
  }
  const confirm = useMutation({
    mutationFn: () => confirmPaymentDemand(row.id),
    onSuccess: (res) => {
      toast("success", `${dt(res.amount_dt)} added to ${row.email}`)
      if (!res.email_sent) toast("error", "The email could not be sent. Tell the customer yourself.")
      reload()
    },
    onError,
  })
  const reject = useMutation({
    mutationFn: () => rejectPaymentDemand(row.id, reason),
    onSuccess: (res) => {
      toast("info", `Payment of ${row.email} rejected`)
      if (!res.email_sent) toast("error", "The email could not be sent. Tell the customer yourself.")
      reload()
    },
    onError,
  })
  const busy = confirm.isPending || reject.isPending

  return (
    <li className="card p-5 flex flex-wrap items-center gap-x-10 gap-y-4">
      <div className="text-3xl font-semibold tracking-tight">{dt(row.amount_dt)}</div>
      <div className="flex-1 basis-64 min-w-0">
        <Link to={`/users/${row.user_id}`} className="font-semibold hover:underline break-all">{row.email}</Link>
        <div className="text-muted">Reference <strong className="text-text font-semibold break-all">{row.payment_ref ?? "not given"}</strong>, {when(row.created_at)}, {usd(row.amount_usd)} of AI usage</div>
        {row.reference_reused > 0 && <div className="text-bad font-medium">Careful: this reference was also sent for {row.reference_reused} other purchase{row.reference_reused > 1 ? "s" : ""}.</div>}
      </div>
      {step === "" && (
        <div className="flex gap-2">
          <button type="button" className="btn" onClick={() => setStep("reject")}>Reject</button>
          <button type="button" className="btn-primary" onClick={() => setStep("confirm")}>Confirm</button>
        </div>
      )}
      {step === "confirm" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-2">Is the money in your account?</span>
          <button type="button" className="btn" onClick={() => setStep("")} disabled={busy}>Not yet</button>
          <button type="button" className="btn-primary" onClick={() => confirm.mutate()} disabled={busy}>Yes, add {dt(row.amount_dt)}</button>
        </div>
      )}
      {step === "reject" && (
        <form className="w-full flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); reject.mutate() }}>
          <input autoFocus required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, sent to the customer" aria-label="Reason, sent to the customer" className="input flex-1 basis-64" />
          <button type="button" className="btn" onClick={() => setStep("")} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-danger" disabled={busy}>Send rejection</button>
        </form>
      )}
    </li>
  )
}

/** The text customers read before they pay. */
function Instructions() {
  const toast = useToast()
  const qc = useQueryClient()
  const query = useQuery({ queryKey: ["paymentInstructions"], queryFn: getPaymentInstructions })
  const [draft, setDraft] = useState<string | null>(null)
  const saved = query.data?.instructions ?? ""
  const save = useMutation({
    mutationFn: savePaymentInstructions,
    onSuccess: (res) => {
      qc.setQueryData(["paymentInstructions"], { instructions: res.instructions })
      setDraft(null)
      toast("success", res.instructions ? "Saved" : "Purchases are closed")
    },
    onError: (err: Error) => toast("error", err.message),
  })
  return (
    <section>
      <h2 className="text-xl">How customers pay</h2>
      <p className="mt-1 mb-3 text-muted max-w-[68ch]">Customers read this text before they pay. {query.isSuccess && !saved && <strong className="text-warn font-semibold">It is empty, so nobody can buy.</strong>}</p>
      {query.isError ? <p className="text-bad">The text could not be loaded.</p> : (
        <>
          <textarea value={draft ?? saved} onChange={(e) => setDraft(e.target.value)} disabled={query.isLoading} rows={5} maxLength={4000} className="input w-full block" aria-label="How customers pay" />
          <button type="button" onClick={() => save.mutate(draft ?? saved)} disabled={save.isPending || draft === null || draft === saved} className="btn-primary mt-3">Save</button>
        </>
      )}
    </section>
  )
}
