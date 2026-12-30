export const dt = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} DT`
export const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const when = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never"

export const TYPES: Record<string, string> = { purchase: "Purchase", admin_grant: "Given for free", usage: "AI usage", refund: "Refund", adjustment: "Adjustment" }
export const STATES: Record<string, { label: string; tone: string }> = {
  pending: { label: "Waiting", tone: "text-warn" },
  completed: { label: "Done", tone: "text-good" },
  failed: { label: "Rejected", tone: "text-bad" },
  reversed: { label: "Reversed", tone: "text-bad" },
}
