import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Trash2 } from "lucide-react"
import { createUser, deleteUser, listUsers, type User } from "../api"
import { dt, when } from "../ui/format"
import { Modal } from "../ui/Modal"
import { useToast } from "../ui/Toast"

export function UsersPage() {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  const [search, setSearch] = useState("")
  /** The start of each page already seen: the last one is on screen. */
  const [pages, setPages] = useState<(string | null)[]>([null])
  const cursor = pages[pages.length - 1]!
  const query = useQuery({ queryKey: ["users", search, cursor], queryFn: () => listUsers({ search, cursor }), placeholderData: keepPreviousData })
  const users = query.data?.users ?? []

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(text.trim())
      setPages([null])
    }, 300)
    return () => clearTimeout(timer)
  }, [text])

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1>Customers</h1>
          {query.data && <p className="mt-1 text-muted">{query.data.new_last_24h} new in the last 24 hours</p>}
        </div>
        <button type="button" className="btn" onClick={() => setOpen(true)}><Plus className="size-4" /> New account</button>
      </header>
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by email" aria-label="Search by email" className="input w-full sm:w-96" />
      {query.isError && <p role="alert" className="card p-4 text-bad">The customers could not be loaded.</p>}
      <div className="card overflow-x-auto">
        <table className="table-clean">
          <thead><tr><th>Email</th><th>Balance</th><th>Requests</th><th>Last used</th><th>Joined</th><th><span className="sr-only">Delete</span></th></tr></thead>
          <tbody>
            {users.map((user) => <UserRow key={user.id} user={user} />)}
            {users.length === 0 && <tr><td colSpan={6} className="text-muted">{query.isLoading ? "Loading" : "Nobody found."}</td></tr>}
          </tbody>
        </table>
      </div>
      {(pages.length > 1 || query.data?.has_more) && (
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" disabled={pages.length === 1} onClick={() => setPages(pages.slice(0, -1))}>Previous</button>
          <button type="button" className="btn" disabled={!query.data?.next_cursor || query.isFetching} onClick={() => setPages([...pages, query.data!.next_cursor])}>Next</button>
        </div>
      )}
      <NewUserDialog open={open} onClose={() => setOpen(false)} />
    </div>
  )
}

function UserRow({ user }: { user: User }) {
  const qc = useQueryClient()
  const toast = useToast()
  const del = useMutation({
    mutationFn: () => deleteUser(user.id),
    onSuccess: () => {
      toast("success", `${user.email} deleted`)
      qc.invalidateQueries({ queryKey: ["users"] })
      qc.invalidateQueries({ queryKey: ["admin-billing"] })
    },
    onError: (err: Error) => toast("error", err.message),
  })
  return (
    <tr>
      <td>
        <Link to={`/users/${user.id}`} className="font-semibold hover:underline">{user.email}</Link>
        {user.role === "admin" && <span className="ml-2 text-muted">Admin</span>}
        {!user.email_verified && <span className="ml-2 whitespace-nowrap text-warn">Email not confirmed</span>}
        {user.status !== "active" && <span className="ml-2 whitespace-nowrap text-bad">{user.status}</span>}
        {user.risk_flags && <Link to="/suspicious" className="ml-2 whitespace-nowrap text-bad hover:underline" title={user.risk_flags}>To review</Link>}
      </td>
      <td className="whitespace-nowrap">{dt(user.remaining_credits_dt)}</td>
      <td>{user.requests.toLocaleString("en-US")}</td>
      <td className="whitespace-nowrap">{when(user.last_active_at)}</td>
      <td className="whitespace-nowrap">{when(user.created_at)}</td>
      <td className="text-right">
        <button type="button" className="btn-ghost" disabled={del.isPending} aria-label={`Delete ${user.email}`} title="Delete" onClick={() => confirm(`Delete ${user.email}? The account, its credits and its history are removed. This cannot be undone.`) && del.mutate()}><Trash2 className="size-4" /></button>
      </td>
    </tr>
  )
}

function NewUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [role, setRole] = useState<"user" | "admin">("user")
  const qc = useQueryClient()
  const toast = useToast()

  const mut = useMutation({
    mutationFn: (body: any) => createUser(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] })
      qc.invalidateQueries({ queryKey: ["admin-billing"] })
      toast("success", "Account created")
      onClose()
      setEmail("")
      setPassword("")
    },
    onError: (err: any) => {
      toast("error", err?.message ?? "Creation failed")
    },
  })

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New account"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            onClick={() => mut.mutate({ email, password, role })}
            disabled={mut.isPending || !email || password.length < 8}
          >
            {mut.isPending ? "Creating..." : "Create"}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div>
          <label className="label block mb-1.5">Email address</label>
          <input
            className="input w-full"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="user@example.com"
          />
        </div>
        <div>
          <label className="label block mb-1.5">Initial password (min 8 chars)</label>
          <input
            className="input w-full"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </div>
        <div>
          <label className="label block mb-1.5">Account role</label>
          <select className="input w-full" value={role} onChange={(e: any) => setRole(e.target.value)}>
            <option value="user">User</option>
            <option value="admin">Admin</option>
          </select>
        </div>
      </div>
    </Modal>
  )
}