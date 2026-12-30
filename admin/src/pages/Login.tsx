import { useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { enableMfa, login, me, setupMfa, verifyMfa } from "../api"
import { Logo } from "../ui/Logo"

export function Login() {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [mfaTicket, setMfaTicket] = useState<string | null>(null)
  const [mfaCode, setMfaCode] = useState("")
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string; recovery_codes: string[] } | null>(null)
  const [useRecoveryCode, setUseRecoveryCode] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const nav = useNavigate()
  const [params] = useSearchParams()
  const next = params.get("next") || "/dashboard"
  const qc = useQueryClient()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setErr(null)
    try {
      if (mfaTicket && setup) {
        await enableMfa(mfaTicket, mfaCode.trim())
      } else if (mfaTicket) {
        await verifyMfa(mfaTicket, mfaCode, useRecoveryCode)
      } else {
        const result = await login(email, password)
        if (result?.mfa_required) {
          setMfaTicket(result.mfa_ticket)
          return
        }
        if (result?.mfa_setup_required) {
          setSetup(await setupMfa(result.mfa_ticket))
          setMfaTicket(result.mfa_ticket)
          return
        }
      }
      const u = await me()
      if (u.user.role !== "admin") {
        setErr("This account does not have admin access.")
        return
      }
      // Refetch the session so RequireAdmin flips immediately on nav.
      await qc.invalidateQueries({ queryKey: ["session"] })
      nav(next, { replace: true })
    } catch (e: any) {
      setErr(e?.message ?? "Invalid credentials")
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="min-h-screen grid place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-9"><Logo /></div>
        <h1 className="mb-6">Back office</h1>
        <form onSubmit={submit} className="flex flex-col gap-3">
          {!mfaTicket && <>
          <label className="label" htmlFor="email">Email</label>
          <input
            id="email"
            className="input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
          <label className="label mt-1" htmlFor="password">Password</label>
          <input
            id="password"
            className="input"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          </>}
          {setup && (
            <div className="space-y-4 mb-3">
              <p>An admin needs a second factor. Add this key to an authenticator app on your phone, or <a className="underline underline-offset-4" href={setup.otpauth_uri}>open the app on this device</a>.</p>
              <code className="block rounded-lg bg-soft p-3 break-all select-all">{setup.secret}</code>
              <p>Keep these recovery codes in a safe place. Each one works once, if you lose your phone. They are not shown again.</p>
              <code className="block rounded-lg bg-soft p-3 whitespace-pre select-all">{setup.recovery_codes.join("\n")}</code>
            </div>
          )}
          {mfaTicket && <>
            <label className="label" htmlFor="code">{useRecoveryCode ? "Recovery code" : "Authenticator code"}</label>
            <input
              id="code"
              autoComplete="one-time-code"
              className="input"
              type="text"
              inputMode={useRecoveryCode ? "text" : "numeric"}
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              autoFocus
            />
            {!setup && <button type="button" className="text-sm text-left underline underline-offset-4 w-fit" onClick={() => setUseRecoveryCode(!useRecoveryCode)}>
              {useRecoveryCode ? "Use authenticator code" : "Use recovery code"}
            </button>}
          </>}
          {err && (
            <p role="alert" className="text-bad">{err}</p>
          )}
          <button className="btn-primary mt-2" type="submit" disabled={loading}>
            {loading && <Loader2 className="size-4 animate-spin" />}
            {mfaTicket ? "Verify" : "Sign in"}
          </button>
        </form>
        <p className="text-muted mt-6">Looking for your customer account? <a className="underline underline-offset-4" href="/login">Log in here</a></p>
      </div>
    </main>
  )
}