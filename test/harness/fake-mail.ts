/**
 * A local stand-in for the Resend API. Tests read `inbox`; for local
 * development run it with `bun test/harness/fake-mail.ts` and start the gateway
 * with RESEND_API_URL=http://127.0.0.1:8025, any RESEND_API_KEY and MAIL_FROM.
 */
export interface FakeMail {
  url: string
  inbox: Array<{ to: string; subject: string; text: string; html: string }>
  /** Answer every request with this status until it is set back to 200. */
  fail: { status: number }
  /** The one-time link in the last message to this address. */
  link(to: string): string
  stop(): Promise<void>
}

export function startFakeMail(port = 0): FakeMail {
  const inbox: FakeMail["inbox"] = []
  const fail = { status: 200 }
  const server = Bun.serve({
    port,
    async fetch(req) {
      if (fail.status !== 200) return Response.json({ message: "fake failure" }, { status: fail.status })
      const body = (await req.json()) as { to: string[]; subject: string; text: string; html: string }
      inbox.push({ to: body.to[0]!, subject: body.subject, text: body.text, html: body.html })
      return Response.json({ id: `fake-${inbox.length}` })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    inbox,
    fail,
    link(to) {
      const mail = inbox.findLast((item) => item.to === to)
      const url = mail?.text.match(/https?:\/\/\S+/)?.[0]
      if (!url) throw new Error(`no link was sent to ${to}`)
      return url
    },
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const fake = startFakeMail(8025)
  console.log(`fake mail server on ${fake.url}`)
  const seen = { n: 0 }
  setInterval(() => {
    for (const mail of fake.inbox.slice(seen.n)) console.log(`\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}`)
    seen.n = fake.inbox.length
  }, 500)
}
