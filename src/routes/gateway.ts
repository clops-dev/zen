import { Hono, type Context } from "hono"
import { z } from "zod"
import { sql, withDbResilience } from "../lib/db"
import { forgetApiKey, requireApiKey } from "../middleware/api-key"
import { rateLimit, acquireStreamSlot, releaseStreamSlot, checkTokenRateLimit } from "../middleware/rate-limit"
import { classifyComplexity, isAgentRequest } from "../lib/complexity"
import { env } from "../lib/env"
import {
  isCustomerModel,
  offeredModels,
  pickedRow,
  outputCeiling,
  pickRoute,
  reportRouteOutcome,
  type RouteTarget,
  ContextWindowExceededError,
  UnsupportedCapabilityError,
  ExplicitModelCapabilityError,
} from "../lib/routing"
import { deriveConversationKey, getAffinityStore } from "../lib/affinity"
import { callNonStreaming, callStreaming, classifyProviderError, type StreamStartResult } from "../lib/ai-call"
import { UpstreamTimeoutError } from "../lib/ai-call"
import { checkQuota, recordUsage } from "../lib/quota"
import { costOf, Reservation } from "../lib/reservations"
import { hashPrompt, getCached, isResponseCacheEligible, setCached } from "../lib/cache"
import {
  gatewayRateLimitIpRpm,
  gatewayRateLimitRpm,
  gatewayTokenLimitTpmFor,
  maxConcurrentStreamsFor,
  GATEWAY_RATE_LIMIT_WINDOW_MS,
} from "../lib/rate-limit-config"
import { countOutputTokens, estimateRequestTokens } from "../lib/tokens"
import { resolveBilledInputTokens } from "../lib/billing-tokens"
import { SSE_HEADERS } from "../lib/sse-headers"
import { log } from "../lib/logger"
import { recordRequestMetrics, recordStageMs } from "../lib/metrics"
import { owners } from "../lib/memo"
import { getClientIp } from "../lib/client-ip"
import { embeddedImage } from "../lib/message-normalizer"
import { reevaluateDeviceSignal } from "../lib/abuse-signals"
import { apiError, outOfCredits, topUpUrl } from "../lib/api-error"
import { siteUrl } from "../lib/mailer"
import { DEFAULT_MODEL, NAME, isOurModel, modelName } from "../lib/brand"
import { accountState, canSeeBalance, MIN_REQUEST_USD, usdToDt } from "../lib/credits"

export const gateway = new Hono()

const messageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(z.object({ type: z.string() }).passthrough())]).nullable().optional(),
}).passthrough()

const chatCompletionsSchema = z.object({
  model: z.string().optional(),
  messages: z.array(messageSchema).min(1),
  stream: z.boolean().default(false),
  max_tokens: z.number().int().positive().optional(),
  temperature: z.number().optional(),
  tools: z.array(z.any()).optional(),
  tool_choice: z.any().optional(),
  // A wish: a model that cannot think, or a level that nobody knows, is no reason to refuse.
  reasoning_effort: z.string().max(20).nullish().catch(undefined),
})

// P3.10: Configurable fallback attempts per request before failing (default: 4)
const MAX_FALLBACK_ATTEMPTS = env.MAX_FALLBACK_ATTEMPTS

function bg(p: Promise<unknown>) {
  p.catch((err) => console.error("[gateway] background task error:", err))
}

/** Compact failure string for the reject_reason column. Tags the error
 * with its classification and loop-control action so observability queries
 * can break down failure types — and so a 400 doesn't look like a 500 in
 * the dashboard. The three prefixes mirror `action`:
 *   `retryable:<kind>:`            — try-next-model failures
 *   `non_retryable_for_candidate:` — this model is dead, another may work
 *   `non_retryable:<kind>:`        — request is bad, the whole loop gave up */
function failureReason(err: unknown): string {
  const base = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  const c = classifyProviderError(err)
  if (c.action === "continue") return `retryable:${c.kind}: ${base}`
  if (c.action === "skip_candidate") return `non_retryable_for_candidate:${c.kind}: ${base}`
  const status = c.statusCode ? `(${c.statusCode}) ` : ""
  return `non_retryable:${c.kind}: ${status}${base}`
}

/** Safe per-message diagnostic. NEVER includes the actual content (could
 * be PII / secrets). The provider only needs to know the SHAPE of the
 * message that broke so we can fix the normalizer. */
function safeMessageDiagnostic(m: any, index: number): string {
  const role = m?.role ?? "unknown"
  const content = m?.content
  let contentType = "missing"
  let contentLength = 0
  let hasToolCalls = false
  let hasToolResults = false
  if (content == null) {
    contentType = "null"
  } else if (typeof content === "string") {
    contentType = "string"
    contentLength = content.length
  } else if (Array.isArray(content)) {
    contentType = "array"
    contentLength = content.length
    hasToolCalls = content.some((p: any) => p?.type === "tool-call")
    hasToolResults = content.some((p: any) => p?.type === "tool-result")
  } else {
    contentType = typeof content
  }
  const toolCallsCount = Array.isArray(m?.tool_calls) ? m.tool_calls.length : 0
  return `msg[${index}] role=${role} contentType=${contentType} contentLength=${contentLength} hasToolCalls=${hasToolCalls || toolCallsCount > 0} toolCallsCount=${toolCallsCount} hasToolResults=${hasToolResults}`
}

/** Returns a short, safe diagnostic string for inclusion in the log line —
 * pure metadata, NEVER the prompts or tool bodies. */
function rejectionExtras(err: unknown): string {
  if (!err || typeof err !== "object") return ""
  const e = err as any
  if (typeof e.message === "string" && /invalid message at index/i.test(e.message)) {
    const m = e.message.match(/invalid message at index\s+(\d+)/i)
    if (m) {
      // Optionally include the message's role if the AI SDK reported it
      // alongside. We don't have the original message here, so just record
      // the index. The full safe per-message diagnostic is logged separately
      // when we shape the message list at request entry.
      return ` invalidMessageIndex=${m[1]}`
    }
    return " invalidMessageIndex=unknown"
  }
  return ""
}

/** Best-effort: walk the request's messages and log safe diagnostics for any
 * that LOOK suspicious (empty content, null, etc.) so we can correlate
 * provider 400s to the normalizer. Called from the streaming branch when
 * startResult.error suggests a bad message. Never logs content. */
function logMessageDiagnostics(messages: any[], reason: string) {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    const content = m?.content
    const isEmpty =
      content == null ||
      (typeof content === "string" && content.length === 0) ||
      (Array.isArray(content) && content.length === 0)
    const isAssistantNoTools = m?.role === "assistant" && !(Array.isArray(m?.tool_calls) && m.tool_calls.length > 0)
    if (isEmpty && isAssistantNoTools) {
      console.warn(`[gateway] suspicious outgoing message ${reason}: ${safeMessageDiagnostic(m, i)}`)
    }
  }
}

/** Status for a request the provider rejected. Only 422 is mirrored: other
 * statuses (402, 413 ...) mean something else in our own contract. */
function breakLoopStatus(c: ReturnType<typeof classifyProviderError>): 400 | 422 {
  return c.statusCode === 422 ? 422 : 400
}

/** Short hint string for the dashboard / client when ALL candidates
 * failed. Different kinds of failure need different user actions, so
 * we don't collapse them into one generic "try again later". */
function hintForClassification(c: ReturnType<typeof classifyProviderError>): string {
  switch (c.kind) {
    case "unauthorized":
      return "One or more providers returned 401. Check the API key in the admin dashboard — it may be missing, revoked, or rejected by the upstream."
    case "forbidden":
      return "One or more providers returned 403. The key may lack access to the requested model."
    case "not_found":
      return "One or more providers returned 404. The requested model id may not exist on that provider."
    case "rate_limited":
      return "All candidates are rate-limited (429). Wait a moment and retry, or add more providers."
    case "quota_exceeded":
    case "provider_busy":
      return "All candidates exhausted their free-tier capacity upstream. Retry later or upgrade the upstream plan."
    case "server_error":
      return "All candidates returned 5xx. The upstream providers may be having an incident."
    case "timeout":
    case "network":
      return "All candidates failed to respond in time. Check network connectivity to the upstream providers."
    case "bad_request":
      return "The upstream rejected the request as malformed (400). Shorten the prompt or remove unsupported parameters."
    case "unsupported":
      return "The request uses a feature the upstream doesn't support (tool calls, vision, etc.)."
    case "no_output":
      return "Models completed cleanly but emitted no content."
    default:
      return "Retry later. Check the gateway logs for the underlying provider error."
  }
}

async function recordRequest(fields: {
  userId: string
  ip: string
  modelLabel: string
  promptHash?: string
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  latencyMs?: number
  status: "success" | "failure" | "rejected"
  rejectReason?: string
  fromCache?: boolean
  requestId?: string
}): Promise<string | null> {
  try {
    const [row] = await withDbResilience(() => sql<{ id: string }[]>`
      INSERT INTO ai_requests (
        user_id, ip, model_label, prompt_hash, input_tokens, output_tokens,
        cost_usd, latency_ms, status, reject_reason, from_cache, request_id
      ) VALUES (
        ${fields.userId}, ${fields.ip}, ${fields.modelLabel}, ${fields.promptHash ?? null},
        ${fields.inputTokens ?? 0}, ${fields.outputTokens ?? 0}, ${fields.costUsd ?? 0},
        ${fields.latencyMs ?? null}, ${fields.status}, ${fields.rejectReason ?? null}, ${fields.fromCache ?? false},
        ${fields.requestId ?? null}
      )
      RETURNING id
    `)
    return row?.id ?? null
  } catch (err) {
    console.error("[gateway] failed to log request:", err)
    return null
  }
}

function logStructuredRequest(fields: {
  requestId: string
  userId: string
  tier: string
  routeDecision?: string
  routeReason?: string
  model: string
  attemptCount: number
  ttftMs?: number | null
  totalLatencyMs: number
  overheadMs?: number
  tokens: { input: number; output: number; cached: number }
  costUsd: number
  cancelled: boolean
  failoverChain: Array<{ kind: string; model?: string }>
  status: "success" | "failure" | "rejected"
  errorReason?: string
  stream: boolean
}) {
  log.info("gateway request completed", {
    request_id: fields.requestId,
    user_id: fields.userId,
    tier: fields.tier,
    route_decision: fields.routeDecision ?? fields.model,
    route_reason: fields.routeReason ?? "tier_pick",
    model: fields.model,
    attempt_count: fields.attemptCount,
    ttft_ms: fields.ttftMs ?? null,
    total_latency_ms: fields.totalLatencyMs,
    gateway_overhead_ms: fields.overheadMs ?? 0,
    input_tokens: fields.tokens.input,
    output_tokens: fields.tokens.output,
    cached_tokens: fields.tokens.cached,
    cost_usd: fields.costUsd,
    cancelled: fields.cancelled,
    failover_chain: fields.failoverChain,
    status: fields.status,
    error_reason: fields.errorReason ?? undefined,
  })

  recordRequestMetrics({
    status: fields.status,
    tier: fields.tier,
    stream: fields.stream,
    cancelled: fields.cancelled,
    ttftMs: fields.ttftMs ?? null,
    overheadMs: fields.overheadMs ?? 0,
    totalMs: fields.totalLatencyMs,
    inputTokens: fields.tokens.input,
    outputTokens: fields.tokens.output,
    cachedTokens: fields.tokens.cached,
    costUsd: fields.costUsd,
    failoverChain: fields.failoverChain,
  })
}

gateway.get("/models", requireApiKey(), async (c) => {
  const [rows, aliasRows, offered, paid] = await Promise.all([
    withDbResilience(() => sql`
      SELECT p.name AS provider, m.model_id, m.label, m.context_window,
        m.input_price_per_1m, m.output_price_per_1m, COALESCE(m.input_cache_read_price_per_1m, m.input_price_per_1m) AS cached_price_per_1m
      FROM models m JOIN providers p ON p.id = m.provider_id
      WHERE m.enabled = true AND p.enabled = true
      ORDER BY p.name, m.model_id
    `).catch(() => []),
    withDbResilience(() => sql`
      SELECT alias, target_tier, target_model_id, description
      FROM model_aliases
      ORDER BY alias
    `).catch(() => []),
    offeredModels(),
    canSeeBalance(c.var.apiUser.id),
  ])
  const choose = paid || c.var.apiUser.role === "admin"

  const fallbackAliases = [
    { alias: "nezcode/auto", description: "Dynamic tier routing based on prompt intent" },
    { alias: "nezcode/fast", description: "Fast, lightweight tier for quick completions" },
    { alias: "nezcode/smart", description: "High-capability tier for complex reasoning and tools" },
    { alias: "nezcode/reasoning", description: "Reasoning and deep architecture tasks" },
  ]
  // The old zen/* names still work, but nobody needs to see them.
  const listed = aliasRows.filter((row: any) => !row.alias.startsWith("zen/"))
  const aliasesToUse = listed.length > 0 ? listed : fallbackAliases
  const aliasEntries = aliasesToUse.map((a: any) => ({
    id: a.alias,
    object: "model",
    owned_by: "nezcode",
    description: a.description,
  }))

  c.header("Cache-Control", "no-store")
  return c.json({
    object: "list",
    /** Whether this account may choose a model. The requests are checked too. */
    plan: choose ? "paid" : "free",
    top_up_url: topUpUrl(),
    data: [
      ...aliasEntries,
      ...offered.map((model) => ({
        id: model.id,
        object: "model",
        owned_by: model.provider ?? "nezcode",
        name: model.name,
        provider: model.provider,
        selectable: true,
        locked: !choose,
        context_window: model.contextWindow,
        max_output_tokens: model.maxOutputTokens,
        supports_vision: model.supportsVision,
        supports_reasoning: model.supportsReasoning,
      })),
      // Customers see the aliases they can call, not the models behind them.
      ...(c.var.apiUser.role === "admin" ? rows : []).map((r: any) => ({
        id: `${r.provider}/${r.model_id}`,
        object: "model",
        owned_by: r.provider,
        context_window: r.context_window,
        // USD per million tokens, for the bench.
        pricing: { input: Number(r.input_price_per_1m), output: Number(r.output_price_per_1m), cached: Number(r.cached_price_per_1m) },
      })),
    ],
  })
})

// What a client with an API key may show about its account.
gateway.get("/account", requireApiKey(), async (c) => {
  const user = c.var.apiUser
  const account = await accountState(user.id)
  const [totals] = await withDbResilience(() => sql`
    SELECT count(*)::int AS requests, COALESCE(sum(input_tokens), 0) AS input_tokens,
      COALESCE(sum(output_tokens), 0) AS output_tokens, COALESCE(sum(cost_usd), 0) AS cost_usd
    FROM ai_requests WHERE user_id = ${user.id} AND (status = 'success' OR cost_usd > 0) AND created_at > now() - interval '30 days'
  `)
  const recent = await withDbResilience(() => sql`
    SELECT created_at, input_tokens, output_tokens, cost_usd FROM ai_requests
    WHERE user_id = ${user.id} AND (status = 'success' OR cost_usd > 0) ORDER BY created_at DESC LIMIT 10
  `)
  const entry = (row: any) => ({
    input_tokens: Number(row.input_tokens), output_tokens: Number(row.output_tokens),
    ...(account.balance ? { cost_dt: usdToDt(Number(row.cost_usd)) } : {}),
  })
  c.header("Cache-Control", "no-store")
  return c.json({
    email: user.email,
    email_verified: !user.unverified,
    state: account.state,
    label: account.label,
    balance: account.balance && { dt: account.balance.balance_dt, usd: Number(account.balance.balance_usd_value.toFixed(4)) },
    top_up_url: topUpUrl(),
    usage: {
      last_30_days: { requests: totals!.requests, ...entry(totals) },
      recent: recent.map((row) => ({ at: new Date(row.created_at).toISOString(), ...entry(row) })),
    },
  })
})

/** Remember the model of a conversation. The answer is already billed or on its
 * way, so a failure here is logged and never reaches the customer. */
async function pinConversation(key: string, target: RouteTarget): Promise<void> {
  try {
    await getAffinityStore().set(key, {
      modelRowId: target.modelRowId,
      providerId: target.providerId,
      modelLabel: target.label,
      pinnedAt: Date.now(),
    })
  } catch (err) {
    console.error("[gateway] conversation pin not saved:", err)
  }
}

/** What a request holds until its answer is complete. */
interface Held {
  userId: string
  reservation?: Reservation
  streamSlotId?: string
  /** The stream took over: it settles the reservation and frees the slot. */
  streaming?: boolean
}

function freeStreamSlot(held: Held): void {
  const id = held.streamSlotId
  held.streamSlotId = undefined
  if (id) releaseStreamSlot(held.userId, id).catch((err) => console.error("[gateway] stream slot release failed:", err))
}

gateway.post("/chat/completions", requireApiKey({ quick: true }), rateLimit(gatewayRateLimitRpm(), GATEWAY_RATE_LIMIT_WINDOW_MS, gatewayRateLimitIpRpm(), true), async (c) => {
  const held: Held = { userId: c.var.apiUser.id }
  // One place gives back what was taken, on every path including a throw.
  try {
    return await complete(c, held)
  } finally {
    if (!held.streaming) {
      freeStreamSlot(held)
      await held.reservation?.release()
    }
  }
})

async function complete(c: Context, held: Held): Promise<Response> {
  const user = c.var.apiUser
  const reqId = c.get("requestId") ?? c.req.header("x-request-id") ?? `req-${Date.now()}`
  const ip = getClientIp(c)

  // User access depends strictly on the available credit balance. Read while
  // the body, which can be large, is still arriving.
  const [quota, body] = await Promise.all([
    checkQuota(user.id, MIN_REQUEST_USD, user.keyId).catch((err) => {
      log.error("account could not be checked", { request_id: reqId }, err)
      return null
    }),
    c.req.json().catch(() => null),
  ])
  if (!quota) return apiError(c, 503, "account_unavailable", "Your account could not be checked. Please retry shortly.", { retryAfter: 5 })
  if (!quota.active) {
    forgetApiKey(c.req.header("Authorization"))
    return apiError(c, 401, "invalid_api_key", "This API key is invalid or was revoked. Log in again.")
  }
  const activeUser = { role: quota.role, tier: user.tier }
  const parsed = chatCompletionsSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(c, 400, "invalid_payload", "The request body is not a valid chat completion request.", { details: parsed.error.flatten() })
  }
  if (quota.unverified) {
    return apiError(c, 403, "email_not_verified", `Confirm your email address to start using ${NAME}. Open the link we sent you, or ask for a new one.`, {
      verify_url: `${siteUrl()}/verify-email`,
    })
  }
  const { messages, stream, max_tokens, temperature, tools, tool_choice } = parsed.data
  const parts = messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as any[]) : []))
  if (parts.some((part) => part.type === "image" || (part.type === "image_url" && !embeddedImage(part)))) {
    return apiError(c, 400, "invalid_image", "Pictures must be sent inside the request, as a base64 data URL. Links to pictures are not supported.")
  }
  const maxOutputTokens = max_tokens ?? 16384

  const picked = pickedRow(parsed.data.model)
  if (picked ? (await offeredModels(picked)).length === 0 : activeUser.role !== "admin" && !(await isCustomerModel(parsed.data.model))) {
    return apiError(c, 404, "model_not_found", `Model ${JSON.stringify(parsed.data.model)} does not exist. Use ${DEFAULT_MODEL}.`)
  }
  // The free plan has the automatic choice only. The app shows that too, but it is decided here.
  const automatic = !parsed.data.model?.trim() || modelName(parsed.data.model) === DEFAULT_MODEL
  if (!automatic && activeUser.role !== "admin" && !(await canSeeBalance(user.id))) {
    return apiError(c, 403, "plan_required", `Choosing a model is part of the paid plan. Use ${DEFAULT_MODEL}, or add credits.`, { top_up_url: topUpUrl() })
  }

  // ---------------------------------------------------------------------------
  // Continuous abuse check: re-evaluate device collisions on use
  const deviceId = c.req.header("x-zen-device-id") ?? undefined
  if (deviceId && owners.due(`device:${user.id}:${deviceId.slice(0, 200)}`, 10 * 60_000)) {
    bg(reevaluateDeviceSignal(user.id, deviceId, reqId))
  }

  if (!quota.allowed) {
    bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: quota.reason, requestId: reqId }))
    if (quota.reason === "credits_frozen") {
      return apiError(c, 403, "credits_frozen", "Your credits are frozen for a security check. Please contact support.")
    }
    return outOfCredits(c, user.id)
  }

  const isAgent = isAgentRequest(messages as any, tools)
  const complexity = isAgent
    ? { tier: env.AGENT_TIER, score: 99, reasons: ["agent_traffic_bypass"] }
    : classifyComplexity(messages as any)

  // ---- cache check ----
  // Cache entries must never cross account, model, or generation-parameter
  // boundaries. Cache only explicit, deterministic non-agent requests.
  const cacheEligible = isResponseCacheEligible({
    model: parsed.data.model,
    temperature,
    isAgent,
  })
  const cacheKey = hashPrompt(messages as any, {
    userId: user.id,
    model: parsed.data.model ?? DEFAULT_MODEL,
    maxOutputTokens,
    temperature: temperature ?? -1,
  })
  const cached = !cacheEligible ? null : await getCached(cacheKey).catch((err) => {
    console.error("[gateway] cache read failed:", err)
    return null
  })
  if (cached) {
    bg((async () => {
      const cost = 0 // cached responses are free — no upstream call happened
      await recordUsage(user.id, cached.inputTokens, cached.outputTokens, cost)
      await recordRequest({
        userId: user.id, ip, modelLabel: "cache", promptHash: cacheKey,
        inputTokens: cached.inputTokens, outputTokens: cached.outputTokens, costUsd: cost,
        status: "success", fromCache: true,
      })
    })())

    if (stream) {
      const encoder = new TextEncoder()
      const s = new ReadableStream({
        start(controller) {
          const chunk = { choices: [{ delta: { content: cached.content }, finish_reason: "stop" }] }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })
      return new Response(s, { headers: SSE_HEADERS })
    }
    return c.json({
      id: `chatcmpl-cache-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "cache",
      choices: [{ index: 0, message: { role: "assistant", content: cached.content }, finish_reason: "stop" }],
      usage: { prompt_tokens: cached.inputTokens, completion_tokens: cached.outputTokens, from_cache: true },
    })
  }

  const started = Date.now()
  const reqStart = performance.now()
  const tried = new Set<string>()
  const failoverChain: Array<{ kind: string; model?: string }> = []
  let lastErr: unknown = null
  let breakLoopErr: unknown = null

  const affinityStore = getAffinityStore()
  const sessionId = c.req.header("x-session-id") ?? c.req.header("x-session-affinity") ?? c.req.header("x-zen-conversation-id") ?? c.req.header("x-cursor-session-id") ?? null
  const firstUserMsg = (messages as any[]).find((m: any) => m.role === "user")?.content
  const firstUserText = typeof firstUserMsg === "string" ? firstUserMsg : (Array.isArray(firstUserMsg) ? JSON.stringify(firstUserMsg) : null)
  const systemMsg = (messages as any[]).find((m: any) => m.role === "system")?.content
  const systemText = typeof systemMsg === "string" ? systemMsg : (Array.isArray(systemMsg) ? JSON.stringify(systemMsg) : null)

  const convKey = deriveConversationKey({
    sessionId,
    scope: `${modelName(parsed.data.model ?? DEFAULT_MODEL)}:${isAgentRequest(messages as any[], tools) ? "agent" : "chat"}`,
    apiKeyId: user.id,
    systemPrompt: systemText,
    firstUserMessage: firstUserText,
  })
  const activeAffinity = convKey ? await affinityStore.get(convKey) : null
  const initialPinnedRowId = activeAffinity?.modelRowId
  const requestDeadlineMs = env.REQUEST_DEADLINE_MS

  // Pre-compute input tokens once. Used by pickRoute to filter out models
  // whose context window can't fit this request — runs on every pickRoute
  // call (including the catch-all "any model" set) so that a tier with
  // only small-context models doesn't get picked and then hard-fail at
  // the provider. If a model in the chain does fit, we use it; if none
  // fit, ContextWindowExceededError propagates out and we 413 the client.
  let requiresVision = false
  for (const m of messages as any[]) {
    if (m.role === "user" && Array.isArray(m.content)) {
      if (m.content.some((p: any) => p?.type === "image_url")) {
        requiresVision = true
      }
    }
  }
  const requiresTools = Array.isArray(tools) && tools.length > 0
  const requirements = {
    requiredTokens: estimateRequestTokens(messages, tools),
    requiresTools,
    requiresVision
  }

  // Charge the per-minute throughput budget for the estimated prompt and
  // requested output reservation. This is intentionally independent of RPM:
  // a small burst of large agent/tool requests consumes more capacity than
  // the same number of short prompts. Unset per-tier limits remain disabled
  // until measured deployment capacity is available.
  const tokenLimit = gatewayTokenLimitTpmFor(activeUser)
  if (tokenLimit > 0) {
    const tokenDecision = await checkTokenRateLimit(
      `user:${user.id}`,
      requirements.requiredTokens + maxOutputTokens,
      tokenLimit,
    )
    if (!tokenDecision.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((tokenDecision.resetAt - Date.now()) / 1000))
      bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: "token_rate_limit_exceeded", requestId: reqId }))
      c.header("X-RateLimit-Limit-Tokens", String(tokenLimit))
      c.header("X-RateLimit-Remaining-Tokens", "0")
      c.header("X-RateLimit-Reset-Tokens", String(Math.floor(tokenDecision.resetAt / 1000)))
      return apiError(c, 429, "rate_limited", `Too many tokens this minute (${tokenDecision.count}/${tokenLimit}). Retry after ${retryAfterSec}s.`, {
        retryAfter: retryAfterSec, limit_reason: "tokens_per_minute",
      })
    }
  }

  const reservation = new Reservation(user.id, reqId)
  held.reservation = reservation

  /** Hold the cost of the next call. Returns the output it may produce, or
   * null when this target must be skipped. */
  let refusal: "insufficient" | "busy" | null = null
  const reserve = async (target: RouteTarget): Promise<{ maxOutputTokens: number; lowered: boolean } | null> => {
    const wanted = Math.min(maxOutputTokens, outputCeiling(target))
    const hold = await reservation.hold(target, requirements.requiredTokens, wanted)
    refusal = hold.ok ? null : hold.reason
    return hold.ok ? { maxOutputTokens: hold.maxOutputTokens, lowered: hold.maxOutputTokens < wanted } : null
  }
  const refuseHold = (reason: "insufficient" | "busy") => {
    const busy = reason === "busy"
    bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: busy ? "credits_reserved" : "insufficient_credits", requestId: reqId }))
    if (!busy) return outOfCredits(c, user.id)
    return apiError(c, 429, "rate_limited", "Your other requests are still running and hold the rest of your credits. Retry in a few seconds.", {
      retryAfter: 2, limit_reason: "credits_reserved",
    })
  }

  /** Real usage when the upstream reported it, an estimate otherwise. */
  const usageOf = (reported: { inputTokens: number; outputTokens: number; cachedTokens: number }, output: string) => {
    const outputTokens = reported.outputTokens > 0 ? reported.outputTokens : countOutputTokens(output)
    const inputTokens = resolveBilledInputTokens(reported.inputTokens, requirements.requiredTokens)
    return {
      inputTokens,
      outputTokens,
      cachedTokens: reported.inputTokens > 0 ? Math.min(inputTokens, reported.cachedTokens) : 0,
      estimated: !(reported.inputTokens > 0) || reported.outputTokens !== outputTokens,
    }
  }

  /** Customers see the name they asked for. Which model answers is our business, and an administrator's. */
  const shown = (target: RouteTarget): string => user.role === "admin" ? target.label : parsed.data.model || DEFAULT_MODEL
  /** Tells the agent whether it may send pictures in this conversation. */
  const sees = (target: RouteTarget): string => target.supportsVision ? "1" : "0"

  /** The request itself cannot be served, whatever the state of the providers. */
  const refuseRequest = (err: unknown): Response => {
    if (err instanceof ContextWindowExceededError) {
      bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: `context_window_exceeded: required=${err.requiredTokens}, largest=${err.largestAvailable}`, requestId: reqId }))
      return apiError(c, 413, "context_length_exceeded", err.message, {
        required_tokens: err.requiredTokens,
        largest_context_window: err.largestAvailable,
        suggested_action: "compact_context_or_summarize",
        tier: err.tier,
      })
    }
    if (err instanceof ExplicitModelCapabilityError || err instanceof UnsupportedCapabilityError) {
      const model = err instanceof ExplicitModelCapabilityError ? err.requestedModel : undefined
      bg(recordRequest({ userId: user.id, ip, modelLabel: model ?? "n/a", status: "rejected", rejectReason: `unsupported_capability: ${err.missingCapabilities.join(",")}`, requestId: reqId }))
      return apiError(c, 400, "unsupported_capability", err.message, {
        missing_capabilities: err.missingCapabilities, ...(model ? { requested_model: model } : {}),
      })
    }
    throw err
  }

  /** No candidate produced an answer. */
  const failed = (): Response => {
    const last = lastErr ? classifyProviderError(lastErr) : null
    const reason = breakLoopErr
      ? `non_retryable: ${failureReason(breakLoopErr)}`
      : failoverChain.some((item) => item.kind === "deadline_exceeded") ? "gateway_deadline_exceeded" : "all_fallback_attempts_failed"
    bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: reason, requestId: reqId }))
    logStructuredRequest({
      requestId: reqId,
      userId: user.id,
      tier: complexity.tier,
      model: "n/a",
      attemptCount: tried.size,
      totalLatencyMs: Date.now() - started,
      overheadMs: Math.round(performance.now() - reqStart),
      tokens: { input: 0, output: 0, cached: 0 },
      costUsd: 0,
      cancelled: false,
      failoverChain,
      status: breakLoopErr ? "rejected" : "failure",
      errorReason: reason,
      stream,
    })

    // Which provider failed, and how, is for administrators.
    const detail = activeUser.role === "admin"
      ? { failover_chain: failoverChain, ...(last ? { hint: hintForClassification(last), last_failure: { kind: last.kind, action: last.action, statusCode: last.statusCode ?? null } } : {}) }
      : {}
    if (breakLoopErr) {
      const kind = classifyProviderError(breakLoopErr).kind
      if (kind === "context_length_exceeded") {
        return apiError(c, 413, "context_length_exceeded", "This conversation is too long for the model. Compact or summarize it.", {
          suggested_action: "compact_context_or_summarize", ...detail,
        })
      }
      return apiError(c, breakLoopStatus(classifyProviderError(breakLoopErr)), "upstream_rejected_request",
        kind === "unsupported"
          ? "The request uses a feature the model does not support."
          : "The request was rejected by the AI provider. Please check your prompt and attachments.",
        { classification: kind, ...detail })
    }
    if (picked) {
      return apiError(c, 503, "model_unavailable", `The model you chose does not answer at the moment. Try again shortly, or use ${DEFAULT_MODEL}.`, {
        retryAfter: Math.min(60, last?.retryAfterSeconds ?? 5), ...detail,
      })
    }
    return apiError(c, 503, "upstream_unavailable", "The AI models are unavailable at the moment. Please try again shortly.", {
      retryAfter: Math.min(60, last?.retryAfterSeconds ?? 5), ...detail,
    })
  }

  // ---- non-streaming: try each candidate in full, fall back on any failure ----
  if (!stream) {
    try {
      for (let attempt = 0; attempt < MAX_FALLBACK_ATTEMPTS; attempt++) {
        const elapsed = Date.now() - started
        const remainingMs = requestDeadlineMs - elapsed
        if (remainingMs <= 0) {
          failoverChain.push({ kind: "deadline_exceeded" })
          break
        }

        const target = await pickRoute(
          complexity.tier,
          quota.maxComplexityTier,
          tried,
          requirements,
          parsed.data.model,
          initialPinnedRowId,
          convKey,
        )
        if (!target) break
        tried.add(target.modelRowId)
        const gatewayOverheadMs = Math.round(performance.now() - reqStart)

        const allowed = await reserve(target)
        if (allowed === null) {
          // After a failure, a cheaper candidate may still be affordable.
          if (!lastErr) break
          continue
        }

        try {
          const result = await callNonStreaming(target, messages as any, allowed.maxOutputTokens, temperature, tools, tool_choice, remainingMs, parsed.data.reasoning_effort ?? undefined)
          const latencyMs = Date.now() - started
          const usage = usageOf(result, result.content + (result.toolCalls ?? []).map((call) => call.function.name + call.function.arguments).join(""))
          const cost = costOf(target, usage)

          bg(reportRouteOutcome(target.providerId, true, target.modelRowId))
          // Billed before the answer leaves.
          await reservation.settle({
            ...usage, modelLabel: target.label, costUsd: cost, status: "success", latencyMs, promptHash: cacheKey, ip,
          })
          // An answer shortened by a low balance must not be served again later.
          if (cacheEligible && !allowed.lowered && result.content.length > 0 && result.toolCalls?.length === 0) {
            bg(setCached(cacheKey, target.label, result.content, result.inputTokens, result.outputTokens))
          }

          logStructuredRequest({
            requestId: reqId,
            userId: user.id,
            tier: complexity.tier,
            routeDecision: target.label,
            routeReason: target.label,
            model: target.label,
            attemptCount: attempt + 1,
            totalLatencyMs: latencyMs,
            overheadMs: gatewayOverheadMs,
            tokens: { input: result.inputTokens, output: result.outputTokens, cached: usage.cachedTokens },
            costUsd: cost,
            cancelled: false,
            failoverChain,
            status: "success",
            stream: false,
          })

          if (convKey) await pinConversation(convKey, target)
          if (activeAffinity && activeAffinity.modelRowId !== target.modelRowId) {
            console.warn(`[affinity] conversation ${convKey} switched from model ${activeAffinity.modelLabel} (${activeAffinity.modelRowId}) to ${target.label} (${target.modelRowId})`)
            c.header("x-zen-model-switched", "true")
          }
          const reqModel = parsed.data.model
          if (reqModel && !isOurModel(reqModel) && target.label !== reqModel && `${target.providerName}/${target.modelId}` !== reqModel && target.modelId !== reqModel) {
            c.header("x-zen-model-substituted", "true")
            c.header("x-zen-model-requested", reqModel)
          }
          c.header("x-zen-model", shown(target))
          c.header("x-nezcode-vision", sees(target))

          console.log(`[gateway] non-stream ${target.label} attempt=${attempt + 1}/${MAX_FALLBACK_ATTEMPTS} latencyMs=${latencyMs} tokens=${result.inputTokens}+${result.outputTokens} status=success`)
          return c.json({
            id: `chatcmpl-${Date.now()}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: shown(target),
            choices: [{
              index: 0,
              message: { role: "assistant", content: result.content, ...(result.reasoning ? { reasoning_content: result.reasoning } : {}), ...(result.toolCalls?.length ? { tool_calls: result.toolCalls } : {}) },
              finish_reason: result.finishReason ?? (result.toolCalls?.length ? "tool_calls" : "stop"),
            }],
            usage: {
              prompt_tokens: result.inputTokens,
              completion_tokens: result.outputTokens,
              total_tokens: result.inputTokens + result.outputTokens,
              prompt_tokens_details: { cached_tokens: result.cachedTokens },
              completion_tokens_details: { reasoning_tokens: result.reasoningTokens ?? 0 },
            },
          })
        } catch (err) {
          if (err instanceof ContextWindowExceededError || err instanceof UnsupportedCapabilityError || err instanceof ExplicitModelCapabilityError) throw err

          const classification = classifyProviderError(err)
          const latencyMs = Date.now() - started
          const rejectReason = (err as UpstreamTimeoutError)?.rejectReason
          const extras = rejectionExtras(err)
          console.error(
            `[gateway] non-stream ${target.label} attempt=${attempt + 1}/${MAX_FALLBACK_ATTEMPTS} ` +
            `latencyMs=${latencyMs} status=${classification.action}:${classification.kind}` +
            (classification.statusCode ? ` upstreamHttp=${classification.statusCode}` : "") +
            (rejectReason ? ` timeout=${rejectReason}` : "") +
            extras,
            err,
          )
          lastErr = err
          failoverChain.push({ kind: classification.kind, model: target.label })
          bg(reportRouteOutcome(target.providerId, { success: false, error: err }, target.modelRowId))
          bg(recordRequest({ userId: user.id, ip, modelLabel: target.label, promptHash: cacheKey, status: "failure", rejectReason: failureReason(err), requestId: reqId }))
          if (classification.action === "break_loop") {
            breakLoopErr = err
            break
          }
        }
      }
      if (refusal && !lastErr) return refuseHold(refusal)
    } catch (err) {
      return refuseRequest(err)
    }
    return failed()
  }

  // ---- streaming: peek each candidate for real output before committing to the client ----
  if (stream) {
    const streamLimit = maxConcurrentStreamsFor(activeUser)
    const slot = await acquireStreamSlot(user.id, streamLimit)
    if (!slot.acquired) {
      bg(recordRequest({ userId: user.id, ip, modelLabel: "n/a", status: "rejected", rejectReason: "concurrency_limit_exceeded", requestId: reqId }))
      return apiError(c, 429, "rate_limited", `At most ${streamLimit} answers at the same time per account. Wait for one to finish.`, {
        retryAfter: 1, limit_reason: "concurrent_streams",
      })
    }
    held.streamSlotId = slot.slotId
  }

  let committedTarget: RouteTarget | null = null
  let committedStream: ReadableStream | null = null
  let isSwitchedStream = false
  let isSubstitutedStream = false

  try {
    for (let attempt = 0; attempt < MAX_FALLBACK_ATTEMPTS; attempt++) {
      const elapsed = Date.now() - started
      const remainingMs = requestDeadlineMs - elapsed
      if (remainingMs <= 0) {
        failoverChain.push({ kind: "deadline_exceeded" })
        break
      }

      const target: RouteTarget | null = await pickRoute(
        complexity.tier,
        quota.maxComplexityTier,
        tried,
        requirements,
        parsed.data.model,
        initialPinnedRowId,
        convKey,
      )
      if (!target) break
      tried.add(target.modelRowId)
      const gatewayOverheadMs = Math.round(performance.now() - reqStart)

      const allowed = await reserve(target)
      if (allowed === null) {
        // After a failure, a cheaper candidate may still be affordable.
        if (!lastErr) break
        continue
      }

      const { response, started: streamStarted, done, progress } = callStreaming(
        target, messages as any, allowed.maxOutputTokens, temperature, shown(target), tools, tool_choice, remainingMs,
        parsed.data.reasoning_effort ?? undefined,
      )
      let startResult: StreamStartResult
      try {
        startResult = await streamStarted
      } catch (err) {
        startResult = { ok: false, error: err }
      }

      if (!startResult.ok) {
        const classification = classifyProviderError(startResult.error)
        const latencyMs = Date.now() - started
        const rejectReason = (startResult.error as UpstreamTimeoutError)?.rejectReason
        const extras = rejectionExtras(startResult.error)
        console.error(
          `[gateway] stream ${target.label} attempt=${attempt + 1}/${MAX_FALLBACK_ATTEMPTS} ` +
          `latencyMs=${latencyMs} status=${classification.action}:${classification.kind}` +
          (classification.statusCode ? ` upstreamHttp=${classification.statusCode}` : "") +
          (rejectReason ? ` timeout=${rejectReason}` : "") +
          extras,
          startResult.error,
        )
        if (classification.action === "break_loop" && classification.kind === "bad_request") {
          logMessageDiagnostics(messages as any[], "incoming_request")
        }
        lastErr = startResult.error
        failoverChain.push({ kind: classification.kind, model: target.label })
        bg(reportRouteOutcome(target.providerId, { success: false, error: startResult.error }, target.modelRowId))
        bg(recordRequest({ userId: user.id, ip, modelLabel: target.label, promptHash: cacheKey, status: "failure", rejectReason: failureReason(startResult.error), requestId: reqId }))
        if (classification.action === "break_loop") {
          breakLoopErr = startResult.error
          break
        }
        continue
      }

      // Committed — this target actually produced output, stream its response to the client.
      committedTarget = target
      committedStream = response.body!
      held.streaming = true
      done.then(() => freeStreamSlot(held), () => freeStreamSlot(held))
      const delivered = () => {
        const sent = progress()
        const usage = usageOf(sent, sent.output)
        return { ...usage, costUsd: costOf(target, usage) }
      }
      reservation.track(delivered)
      const ttftMs = Date.now() - started
      console.log(`[gateway] stream ${target.label} attempt=${attempt + 1}/${MAX_FALLBACK_ATTEMPTS} stream=committed firstTokenReceived=true elapsedMs=${ttftMs}`)

      bg((async () => {
        try {
          const result = await done
          const latencyMs = Date.now() - started
          const { costUsd: cost, ...usage } = delivered()
          await reservation.settle({
            ...usage, modelLabel: target.label, costUsd: cost, status: "success", latencyMs, promptHash: cacheKey, ip,
          })
          await reportRouteOutcome(target.providerId, true, target.modelRowId)
          if (cacheEligible && !allowed.lowered && result.content.length > 0) {
            await setCached(cacheKey, target.label, result.content, result.inputTokens, result.outputTokens)
          }
          logStructuredRequest({
            requestId: reqId,
            userId: user.id,
            tier: complexity.tier,
            routeDecision: target.label,
            routeReason: target.label,
            model: target.label,
            attemptCount: attempt + 1,
            ttftMs,
            totalLatencyMs: latencyMs,
            overheadMs: gatewayOverheadMs,
            tokens: { input: result.inputTokens, output: result.outputTokens, cached: usage.cachedTokens },
            costUsd: cost,
            cancelled: false,
            failoverChain,
            status: "success",
            stream: true,
          })
        } catch (err) {
          const isClientCancel =
            (err instanceof Error && (
              err.message.includes("stream cancelled by client") ||
              err.message.includes("cancelled by client") ||
              err.name === "AbortError"
            )) ||
            (typeof err === "string" && (err.includes("stream cancelled by client") || err.includes("cancelled by client")))

          const classification = classifyProviderError(err)
          const rejectReason = (err as UpstreamTimeoutError)?.rejectReason
          console.error(
            `[gateway] stream ${target.label} attempt=${attempt + 1}/${MAX_FALLBACK_ATTEMPTS} ` +
            `status=${classification.action}:${classification.kind}` +
            (classification.statusCode ? ` upstreamHttp=${classification.statusCode}` : "") +
            (rejectReason ? ` timeout=${rejectReason}` : "") +
            ` stage=mid_stream`,
            err,
          )
          // The client received output, so it is billed, whatever ended the stream.
          const { costUsd: cost, ...usage } = delivered()
          await reservation.settle({
            ...usage, modelLabel: target.label, costUsd: cost, status: "failure", latencyMs: Date.now() - started, promptHash: cacheKey, ip,
            rejectReason: isClientCancel ? "client_cancelled" : ("mid_stream_failure: " + failureReason(err)),
          })
          if (!isClientCancel) {
            await reportRouteOutcome(target.providerId, { success: false, error: err }, target.modelRowId)
          }
          logStructuredRequest({
            requestId: reqId,
            userId: user.id,
            tier: complexity.tier,
            routeDecision: target.label,
            routeReason: target.label,
            model: target.label,
            attemptCount: attempt + 1,
            ttftMs,
            totalLatencyMs: Date.now() - started,
            overheadMs: gatewayOverheadMs,
            tokens: { input: usage.inputTokens, output: usage.outputTokens, cached: usage.cachedTokens },
            costUsd: cost,
            cancelled: isClientCancel,
            failoverChain,
            status: "failure",
            errorReason: isClientCancel ? "client_cancelled" : ("mid_stream_failure: " + failureReason(err)),
            stream: true,
          })
        }
      })())

      if (convKey) await pinConversation(convKey, target)
      if (activeAffinity && activeAffinity.modelRowId !== target.modelRowId) {
        isSwitchedStream = true
        console.warn(`[affinity] conversation ${convKey} switched from model ${activeAffinity.modelLabel} (${activeAffinity.modelRowId}) to ${target.label} (${target.modelRowId})`)
      }
      const reqModel = parsed.data.model
      if (reqModel && !isOurModel(reqModel) && target.label !== reqModel && `${target.providerName}/${target.modelId}` !== reqModel && target.modelId !== reqModel) {
        isSubstitutedStream = true
      }

      break
    }
    if (refusal && !lastErr && !committedStream) return refuseHold(refusal)
  } catch (err) {
    return refuseRequest(err)
  }

  if (committedStream && committedTarget) {
    const headers: Record<string, string> = {
      ...SSE_HEADERS,
      "x-zen-model": shown(committedTarget),
      "x-nezcode-vision": sees(committedTarget),
    }
    if (isSwitchedStream) headers["x-zen-model-switched"] = "true"
    if (isSubstitutedStream) {
      headers["x-zen-model-substituted"] = "true"
      headers["x-zen-model-requested"] = parsed.data.model!
    }
    return new Response(committedStream, {
      status: 200,
      headers,
    })
  }

  return failed()
}

// Not offered. A made-up vector would silently ruin a client's search index.
gateway.get("/embedding-models", requireApiKey(), (c) => c.json({ defaultModel: "", models: [], aliases: {} }))

gateway.post("/embeddings", requireApiKey(), (c) =>
  apiError(c, 501, "not_implemented", "Embeddings are not available."))
