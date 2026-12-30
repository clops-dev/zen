/**
 * Spending and error alerts, by email to the admin. Run by cron every 10 minutes:
 *
 *   docker compose --env-file .env.deploy -f docker-compose.prod.yml exec -T gateway bun run src/ops/alerts.ts
 *
 * It cannot tell that the whole server is down: that needs an outside monitor
 * on /readyz (docs/release-runbook.md).
 */
import { NAME } from "../lib/brand"
import { env } from "../lib/env"
import { sql } from "../lib/db"
import { mailer, siteUrl } from "../lib/mailer"

const REPEAT_HOURS = 6
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name])
  return value > 0 ? value : fallback
}

/** Names and texts of the problems that exist now. */
export async function findProblems(): Promise<Array<{ name: string; text: string }>> {
  const hourly = limit("ALERT_HOURLY_USD", 5), daily = limit("ALERT_DAILY_USD", 25)
  const [spend] = await sql`
    SELECT COALESCE(sum(cost_usd) FILTER (WHERE created_at > now() - interval '1 hour'), 0)::float AS hour,
      COALESCE(sum(cost_usd), 0)::float AS day,
      count(*) FILTER (WHERE created_at > now() - interval '30 minutes')::int AS recent,
      count(*) FILTER (WHERE created_at > now() - interval '30 minutes' AND status = 'failure')::int AS failed
    FROM ai_requests WHERE created_at > now() - interval '24 hours'`
  const [wait] = await sql`
    SELECT count(*)::int AS purchases FROM credit_transactions
    WHERE type = 'purchase' AND status = 'pending' AND created_at < now() - interval '24 hours'`
  const down = await sql`SELECT name FROM providers WHERE enabled AND health_state = 'DOWN' ORDER BY name`
  return [
    { name: "hourly_spend", on: spend!.hour > hourly, text: `Customers used $${spend!.hour.toFixed(2)} of AI in the last hour. The alert is set at $${hourly}.` },
    { name: "daily_spend", on: spend!.day > daily, text: `Customers used $${spend!.day.toFixed(2)} of AI in the last 24 hours. The alert is set at $${daily}.` },
    { name: "errors", on: spend!.recent >= 20 && spend!.failed / spend!.recent > 0.2, text: `${spend!.failed} of the last ${spend!.recent} requests failed, in 30 minutes.` },
    { name: "provider_down", on: down.length > 0, text: `Provider out of service: ${down.map((row) => row.name).join(", ")}.` },
    { name: "purchases", on: wait!.purchases > 0, text: `${wait!.purchases} purchase(s) have been waiting for your answer for more than a day.` },
  ].filter((item) => item.on).map(({ name, text }) => ({ name, text }))
}

/** Sends one mail with the problems not reported in the last hours. */
export async function sendAlerts(to: string): Promise<string[]> {
  const problems = await findProblems()
  const told = await sql`SELECT key FROM app_settings WHERE key LIKE 'alert:%' AND updated_at > now() - ${REPEAT_HOURS} * interval '1 hour'`
  const fresh = problems.filter((item) => !told.some((row) => row.key === `alert:${item.name}`))
  if (fresh.length === 0) return []
  const lines = [...fresh.map((item) => `- ${item.text}`), "", `Admin panel: ${siteUrl()}/admin2`]
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  await mailer.send({ to, subject: `[${NAME}] ${fresh.length} alert(s)`, text: lines.join("\n"), html: `<pre>${escape(lines.join("\n"))}</pre>` })
  // Only after the mail left, so that a mail outage does not hide an alert.
  for (const item of fresh) {
    await sql`INSERT INTO app_settings (key, value) VALUES (${`alert:${item.name}`}, ${item.text})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`
  }
  return fresh.map((item) => item.name)
}

if (import.meta.main) {
  try {
    const sent = await sendAlerts(process.env.ALERT_EMAIL || env.ADMIN_EMAIL)
    console.log(sent.length ? `alerts sent: ${sent.join(", ")}` : "nothing to report")
    process.exit(0)
  } catch (err) {
    console.error(`alerts failed: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
