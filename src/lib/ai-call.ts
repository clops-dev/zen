import { NAME } from "./brand"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { createAnthropic } from "@ai-sdk/anthropic"
import { streamText, generateText, tool, jsonSchema, type ModelMessage } from "ai"
import type { RouteTarget } from "./routing"
import { normalizeMessages } from "./message-normalizer"
import { env } from "./env"
import { SSE_HEADERS } from "./sse-headers"
import { log } from "./logger"

/** Set PROVIDER_REQUEST_DEBUG=1 to log safe outbound provider request metadata
 * (URL, endpoint type, model, auth mode). Never logs API keys or Authorization. */
const PROVIDER_REQUEST_DEBUG = process.env.PROVIDER_REQUEST_DEBUG === "1"

export type AzureEndpointKind = "none" | "azure-classic" | "azure-v1"

/** Classify an OpenAI-compatible base URL as Azure classic, Azure/Foundry v1, or neither. */
export function classifyAzureEndpoint(baseUrl: string): AzureEndpointKind {
  const lower = baseUrl.toLowerCase()
  const isAzure =
    lower.includes("openai.azure.com") || lower.includes("services.ai.azure.com")
  if (!isAzure) return "none"
  if (lower.includes("/openai/v1")) return "azure-v1"
  return "azure-classic"
}

/**
 * Resolve the baseURL passed to createOpenAICompatible for a RouteTarget.
 * Exported so unit tests can assert Azure v1 vs classic rewriting without
 * spinning up streamText/generateText.
 *
 * - Azure v1 (path contains /openai/v1): leave path as-is; never add
 *   /deployments/{model} or api-version.
 * - Foundry root (*.services.ai.azure.com without /openai/...): append
 *   /openai/v1.
 * - Azure classic: rewrite to /openai/deployments/{modelId}?api-version=...
 * - Other OpenAI-compatible: strip a trailing /chat/completions if present.
 */
export function resolveOpenAICompatibleBaseUrl(target: RouteTarget): {
  baseUrl: string
  azureKind: AzureEndpointKind
} {
  let baseUrl = target.baseUrl
  if (baseUrl.endsWith("/chat/completions/")) {
    baseUrl = baseUrl.slice(0, -"/chat/completions/".length)
  } else if (baseUrl.endsWith("/chat/completions")) {
    baseUrl = baseUrl.slice(0, -"/chat/completions".length)
  }

  // Foundry / services.ai host with bare root → normalize to v1.
  try {
    const parsed = new URL(baseUrl)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname.replace(/\/+$/, "") || "/"
    if (host.endsWith("services.ai.azure.com") && (path === "/" || path === "")) {
      parsed.pathname = "/openai/v1"
      baseUrl = parsed.toString().replace(/\/$/, "")
    }
  } catch {
    // Invalid URL — leave as-is; createOpenAICompatible will fail loudly.
  }

  const azureKind = classifyAzureEndpoint(baseUrl)

  if (azureKind === "azure-classic") {
    const parsedUrl = new URL(baseUrl)
    if (!parsedUrl.pathname.includes("/openai/deployments/")) {
      const cleanPath = parsedUrl.pathname.replace(/\/+$/, "")
      parsedUrl.pathname = `${cleanPath}/openai/deployments/${target.modelId}`
    }
    if (!parsedUrl.searchParams.has("api-version")) {
      parsedUrl.searchParams.set("api-version", "2024-10-21")
    }
    baseUrl = parsedUrl.toString()
  }

  return { baseUrl, azureKind }
}

/** One chat message as Responses items: there, a tool call and its result are items of their own. */
function responsesItems(message: any): any[] {
  if (!message || typeof message !== "object" || typeof message.role !== "string") return [message]
  const text = (content: any): string => typeof content === "string" ? content
    : Array.isArray(content) ? content.map((part: any) => typeof part === "string" ? part : part?.text ?? "").join("")
    : content == null ? "" : JSON.stringify(content)
  if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: text(message.content) }]
  if (message.role === "assistant") {
    const said = text(message.content)
    return [
      ...(said ? [{ role: "assistant", content: said }] : []),
      ...(message.tool_calls ?? []).map((call: any) => ({
        type: "function_call", call_id: call.id, name: call.function?.name, arguments: call.function?.arguments || "{}",
      })),
    ]
  }
  if (!Array.isArray(message.content)) return [message]
  return [{
    ...message,
    content: message.content.map((part: any) => {
      if (part?.type === "text") return { type: "input_text", text: part.text }
      if (part?.type !== "image_url") return part
      const image = typeof part.image_url === "string" ? { url: part.image_url } : part.image_url
      return { type: "input_image", image_url: image?.url, ...(image?.detail ? { detail: image.detail } : {}) }
    }),
  }]
}

/**
 * Translate an OpenAI Chat Completions request body into a Responses API body.
 * Azure Foundry v1 models (e.g. gpt-5.1-codex-mini) reject Chat Completions and
 * require POST /responses with `input` + `max_output_tokens` (not `max_tokens`).
 */
export function chatCompletionsBodyToResponses(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body }

  if (out.messages !== undefined && out.input === undefined) {
    out.input = Array.isArray(out.messages) ? out.messages.flatMap(responsesItems) : out.messages
    // Responses keeps every conversation at the provider unless it is told not to. Chat Completions does not.
    if (out.store === undefined) out.store = false
  }
  delete out.messages

  if (typeof out.max_tokens === "number" && out.max_output_tokens === undefined) {
    out.max_output_tokens = Math.max(16, out.max_tokens)
  }
  if (typeof out.max_output_tokens === "number" && out.max_output_tokens < 16) {
    out.max_output_tokens = 16
  }
  delete out.max_tokens
  if (typeof out.reasoning_effort === "string") out.reasoning = { effort: out.reasoning_effort }
  delete out.reasoning_effort

  // Flatten tools for Responses API: { type: "function", function: { name, description, parameters } } -> { type: "function", name, description, parameters }
  if (Array.isArray(out.tools)) {
    out.tools = out.tools.map((t: any) => {
      if (t && typeof t === "object" && t.type === "function" && t.function && typeof t.function === "object") {
        return {
          type: "function",
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
          ...(t.function.strict !== undefined ? { strict: t.function.strict } : {}),
        }
      }
      return t
    })
  }

  if (out.tool_choice && typeof out.tool_choice === "object" && (out.tool_choice as any).function?.name) {
    out.tool_choice = { type: "function", name: (out.tool_choice as any).function.name }
  }

  // Chat Completions-only fields that Responses rejects.
  delete out.n
  delete out.logprobs
  delete out.top_logprobs
  delete out.logit_bias
  delete out.presence_penalty
  delete out.frequency_penalty
  delete out.user
  // Responses reports usage on its own and rejects this option.
  delete out.stream_options

  return out
}

function logProviderRequestDebug(info: {
  provider: string
  endpointType: string
  url: string
  model?: string
  auth: string
  pathRewrite?: string
}) {
  if (!PROVIDER_REQUEST_DEBUG) return
  log.debug("provider_request_debug", {
    provider: info.provider,
    endpoint_type: info.endpointType,
    url: info.url,
    model: info.model,
    auth: info.auth,
    path_rewrite: info.pathRewrite,
  })
}

export interface CallResult {
  content: string
  toolCalls?: any[]
  inputTokens: number
  outputTokens: number
  /** The part of inputTokens that the provider served from its prompt cache. */
  cachedTokens: number
  /** The part of outputTokens that the model spent on thinking. */
  reasoningTokens?: number
  /** What it thought, when the provider shows it. */
  reasoning?: string
  finishReason?: string
}

/** Output sent to the client so far, for billing a stream that did not finish. */
export interface StreamProgress {
  /** Everything the model produced: text, reasoning and tool calls. */
  output: string
  /** Usage reported by the upstream, 0 when it reported none. */
  inputTokens: number
  outputTokens: number
  cachedTokens: number
}

/** The upstream closed the stream without saying that the answer is complete. */
export class TruncatedStreamError extends Error {
  constructor() {
    super("upstream closed the stream without a finish reason")
    this.name = "TruncatedStreamError"
  }
}

export interface StreamStartResult {
  ok: boolean
  error?: unknown
}

const ANTHROPIC_CACHE_CONTROL = { type: "ephemeral" as const }

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh"]

/** How much a model should think. Anthropic needs its signed thoughts back, which this format cannot carry. */
function thinking(target: RouteTarget, effort: string | undefined) {
  if (!target.supportsReasoning || target.providerType === "anthropic-compatible" || !effort || !EFFORTS.includes(effort)) return {}
  return { providerOptions: { openaiCompatible: { reasoningEffort: effort } } }
}
const keepsThinking = (target: RouteTarget) => target.supportsReasoning === true && target.providerType !== "anthropic-compatible"

/** The request body without everything that belongs to thinking. */
function withoutThinking(text: string): string {
  const { reasoning_effort: _effort, ...body } = JSON.parse(text)
  if (Array.isArray(body.messages)) body.messages = body.messages.map(({ reasoning_content: _thought, ...message }: any) => message)
  return JSON.stringify(body)
}

/** Map AI SDK finish reasons to OpenAI wire-format finish_reason values. */
function toOpenAIFinishReason(sdkFinishReason: string | undefined, hasToolCalls: boolean): string {
  if (sdkFinishReason === "length") return "length"
  if (hasToolCalls || sdkFinishReason === "tool-calls") return "tool_calls"
  return "stop"
}

/** Add Anthropic prompt-caching breakpoints so repeated turns with a growing
 * prefix aren't billed at full price for unchanged content. Only applied for
 * anthropic-compatible providers — others ignore providerOptions silently. */
function applyPromptCaching(
  target: RouteTarget,
  system: string | undefined,
  messages: ModelMessage[],
): { system: string | { role: "system"; content: string; providerOptions: { anthropic: { cacheControl: typeof ANTHROPIC_CACHE_CONTROL } } } | undefined; messages: ModelMessage[] } {
  if (target.providerType !== "anthropic-compatible") {
    return { system, messages }
  }

  const cacheOpts = { anthropic: { cacheControl: ANTHROPIC_CACHE_CONTROL } }
  const cachedSystem = system
    ? { role: "system" as const, content: system, providerOptions: cacheOpts }
    : undefined

  if (messages.length === 0) {
    return { system: cachedSystem, messages }
  }

  // Breakpoint on the penultimate message (stable prefix before the latest turn).
  const breakpointIdx = messages.length >= 2 ? messages.length - 2 : messages.length - 1
  const cachedMessages = messages.map((m, i) => {
    if (i !== breakpointIdx) return m
    const existing = (m as { providerOptions?: Record<string, unknown> }).providerOptions ?? {}
    return {
      ...m,
      providerOptions: {
        ...existing,
        anthropic: {
          ...((existing.anthropic as Record<string, unknown> | undefined) ?? {}),
          cacheControl: ANTHROPIC_CACHE_CONTROL,
        },
      },
    } as ModelMessage
  })

  return { system: cachedSystem, messages: cachedMessages }
}

function mapTools(tools?: any[]): Record<string, any> | undefined {
  if (!tools || !Array.isArray(tools) || tools.length === 0) return undefined
  const result: Record<string, any> = {}
  for (const t of tools) {
    if (t.type === "function" && t.function?.name) {
      result[t.function.name] = tool({
        description: t.function.description,
        inputSchema: jsonSchema(t.function.parameters ?? { type: "object", properties: {} })
      })
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function toolNamed(tools: any[] | undefined, name: string): any {
  return tools?.find((t) => t?.function?.name === name)
}

function mapToolChoice(tc?: any) {
  if (!tc) return undefined
  if (tc === "none" || tc === "auto" || tc === "required") return tc
  if (typeof tc === "object" && tc.type === "function" && tc.function?.name) {
    return { type: "tool" as const, toolName: tc.function.name }
  }
  return undefined
}

/** The same conversation for a model that cannot see: each picture becomes a note. */
function withoutPictures(messages: ModelMessage[]): ModelMessage[] {
  const picture = (part: any) => part?.type === "image_url" || part?.type === "image"
  return messages.map((m: any) => m.role === "user" && Array.isArray(m.content) && m.content.some(picture)
    ? { ...m, content: m.content.map((part: any) => picture(part) ? { type: "text", text: "[A picture that cannot be shown here]" } : part) }
    : m)
}

/** Public helper: figure out what to actually send to the upstream given
 * a candidate's capabilities. If the model can't handle tools, drop them
 * (and `tool_choice`) entirely — providers that don't support tools will
 * reject the request with a 400 otherwise. If the model is vision-capable
 * we leave the user message alone; if not, image_url parts are stripped so
 * the provider doesn't 400 on an unknown content type. Exported for
 * unit testing without spinning up the full call. */
export function adaptRequestForCapabilities(
  messages: ModelMessage[],
  tools: any[] | undefined,
  toolChoice: any,
  supportsTools: boolean,
  supportsVision: boolean,
): { messages: ModelMessage[]; tools?: any[]; toolChoice?: any } {
  if (supportsTools) {
    return { messages: supportsVision ? messages : withoutPictures(messages), tools, toolChoice }
  }
  // Drop tools + tool_choice — provider would 400 on either.
  if (!supportsVision) {
    // Also strip image_url parts from user messages so the provider
    // doesn't 400 on an unknown content type either.
    const stripped: ModelMessage[] = messages.map((m: any) => {
      if (m.role !== "user" || !Array.isArray(m.content)) return m
      const filtered = m.content.filter((p: any) =>
        p && typeof p === "object" && p.type !== "image_url" && p.type !== "image",
      )
      if (filtered.length === 0) {
        // The whole message was an image with no caption. Replace with
        // a placeholder so the provider still gets a user turn.
        return { ...m, content: "" }
      }
      if (filtered.length === m.content.length) return m
      // If everything is plain text, flatten to a string for safety.
      if (filtered.every((p: any) => p?.type === "text" || typeof p === "string")) {
        return { ...m, content: filtered.map((p: any) => typeof p === "string" ? p : p.text).join("") }
      }
      return { ...m, content: filtered }
    })
    return { messages: stripped, tools: undefined, toolChoice: undefined }
  }
  return { messages, tools: undefined, toolChoice: undefined }
}

const SCALAR = ["string", "number", "integer", "boolean", "null"]

/** Whether a declared property can only hold a simple value, so that text in it is really text. */
function isScalar(property: any): boolean {
  if (!property || typeof property !== "object") return false
  if (Array.isArray(property.anyOf)) return property.anyOf.every(isScalar)
  const types = Array.isArray(property.type) ? property.type : [property.type]
  return types.every((type: unknown) => SCALAR.includes(type as string))
}

/** Arguments that never need the repair of `normalizeToolArgs` can be sent on while they are written. */
function canStreamArgs(tool: any): boolean {
  return Object.values(tool?.function?.parameters?.properties ?? {}).every(isScalar)
}

/**
 * Normalize tool call arguments into a properly JSON-serialized string
 * for the OpenAI wire format.
 *
 * Some reasoning models (e.g. tencent/hy3) occasionally double-encode
 * their tool arguments — they emit a JSON string whose value is itself a
 * JSON string (e.g. `{"todos":"[{\"content\":\"...\"}]"}`). In that case
 * the AI SDK hands us an object where some values are strings that
 * parse as arrays/objects. We detect this per-value and unwrap one level
 * so the downstream client gets the correct native structure. A value that the
 * tool itself declares as text is left alone: it may be the content of a JSON file.
 *
 * The function always returns a JSON-stringified string as required by
 * the OpenAI tool-calls spec.
 */
function normalizeToolArgs(args: unknown, tool?: any): string {
  if (typeof args === "string") {
    // Already a string — the SDK passed through a raw unparsed value.
    // Return as-is (it's already a valid JSON string for the wire format).
    return args
  }
  if (args !== null && typeof args === "object") {
    // Walk the top-level values and unwrap any that are themselves
    // JSON-serialized strings representing arrays or objects.
    const unwrapped: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(args as Record<string, unknown>)) {
      if (typeof val === "string" && !isScalar(tool?.function?.parameters?.properties?.[key])) {
        try {
          const parsed = JSON.parse(val)
          if (typeof parsed === "object" && parsed !== null) {
            // Double-encoded — unwrap one level.
            unwrapped[key] = parsed
            continue
          }
        } catch {
          // Not JSON — keep the string as-is.
        }
      }
      unwrapped[key] = val
    }
    return JSON.stringify(unwrapped)
  }
  return JSON.stringify(args ?? {})
}

function toModel(target: RouteTarget) {
  if (target.providerType === "anthropic-compatible") {
    return buildAnthropicModel(target)
  }
  if (target.providerType === "custom") {
    return buildCustomModel(target)
  }

  return buildOpenAICompatibleModel(target)
}

/** Anthropic adapter path. Exported for direct unit testing — verifies
 * baseURL, auth, and adapter selection without round-tripping through
 * streamText/generateText.
 *
 * Upstream quirk: AgentRouter's Anthropic-compatible endpoint is mounted
 * at `/v1/messages`, NOT the SDK's default `/messages`. (The official
 * Anthropic API lives at `/v1/messages`, so AgentRouter is preserving
 * that path; the SDK only uses bare `/messages` when baseURL is the
 * canonical `https://api.anthropic.com`.) The task spec mandates
 * `baseURL = "https://agentrouter.org"` with NO `/v1` appended by us,
 * but the SDK would otherwise hit `/messages` and get back the
 * upstream's HTML SPA (verified live — 200 OK with `text/html` body).
 * We honor BOTH the spec (baseURL is the bare URL) AND reality (final
 * URL is `/v1/messages`) by wrapping the SDK's `fetch` to rewrite the
 * path. The DB row's `base_url` stays `https://agentrouter.org` (no
 * `/v1`), the migration CHECK constraint is satisfied, AND the actual
 * request reaches the Anthropic-compatible endpoint at
 * `/v1/messages`.
 *
 * Scoped to AgentRouter ONLY — this rewriter is a workaround for one
 * specific vendor's routing quirk, not a property of the Anthropic-
 * compatible category. Other Anthropic-compatible providers (e.g. a
 * mirror at the canonical `/messages` path, or `api.anthropic.com`
 * itself under different config) MUST NOT have their paths mutated.
 * If you ever add a second vendor that needs a similar quirk, give it
 * its own providerName check (or move this into a per-row quirks
 * field) rather than widening this condition. */
export function buildAnthropicModel(target: RouteTarget) {
  const fetchImpl =
    target.providerName === "agentrouter"
      ? (makeAgentrouterFetchRewriter(target.baseUrl) as unknown as typeof fetch)
      : undefined
  const provider = createAnthropic({
    name: target.providerName,
    baseURL: target.baseUrl,
    authToken: target.apiKey || undefined,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  })
  return provider(target.modelId)
}

/** Build a fetch wrapper that rewrites the SDK's default
 * `<baseURL>/messages` request URL to `<baseURL>/v1/messages` for
 * AgentRouter's upstream. Pure function — no I/O, no state — so the
 * caller can pass it directly to `createAnthropic({ fetch })`. */
function makeAgentrouterFetchRewriter(baseUrl: string) {
  // Compute the absolute URLs the SDK would call. We replace any
  // `<baseUrl>/messages` (with or without trailing slash variants)
  // with `<baseUrl>/v1/messages`. Other paths are passed through
  // unchanged so the wrapper doesn't accidentally rewrite unrelated
  // endpoints if the SDK adds new ones.
  const bareMessages = `${baseUrl.replace(/\/+$/, "")}/messages`
  const versionedMessages = `${baseUrl.replace(/\/+$/, "")}/v1/messages`
  return async (input: any, init?: any): Promise<Response> => {
    // The SDK passes a string URL or a Request object. Normalize to
    // string for the rewrite check, then pass through the original
    // shape so headers, body, method, signal are preserved.
    const url: string =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input?.url ?? "")
    let rewritten = url
    if (url === bareMessages) {
      rewritten = versionedMessages
    } else if (url.endsWith("/messages") && url.startsWith(baseUrl.replace(/\/+$/, "") + "/")) {
      rewritten = versionedMessages
    }
    if (rewritten !== url) {
      if (typeof input === "string") {
        return globalThis.fetch(rewritten, init)
      }
      // Rebuild a Request with the rewritten URL; copy method/body/etc.
      // from the original so non-URL properties are preserved.
      const newInit: RequestInit = { ...(init ?? {}) }
      if (input instanceof Request) {
        newInit.method = input.method
        newInit.headers = input.headers
        if (input.body !== null) newInit.body = input.body
        newInit.signal = input.signal
        newInit.credentials = input.credentials
        newInit.mode = input.mode
      }
      return globalThis.fetch(rewritten, newInit)
    }
    return globalThis.fetch(input, init)
  }
}

/**
 * Create a custom fetch wrapper that intercepts and normalizes tool-call deltas
 * in responses from OpenAI-compatible providers before they reach the AI SDK.
 *
 * Upstream models (such as `zebda/minimax/minimax-m2.7:free`) can send sparse,
 * out-of-order, or malformed tool-call deltas (e.g. sending `index: 1` when index 0
 * was never sent, omitting `index`, omitting `id`, or sending empty/non-object `tool_calls`).
 *
 * When passed to the AI SDK's `StreamingToolCallTracker`, sparse indices create
 * `undefined` entries in the tracker's internal `this.toolCalls` array. Upon stream
 * completion, the SDK's `flush()` handler iterates over `this.toolCalls` and evaluates
 * `toolCall.hasFinished`. If an entry is `undefined`, it throws an uncaught
 * `TypeError: undefined is not an object (evaluating 'toolCall.hasFinished')` that crashes
 * the entire Bun process.
 *
 * This fetch wrapper normalizes tool-call deltas in SSE lines and JSON bodies:
 * 1. Filtering out null/undefined/non-object tool calls.
 * 2. Mapping raw indices to contiguous zero-based integers (0, 1, 2...).
 * 3. Guaranteeing valid `id`, `type="function"`, and valid `function` `{ name, arguments }` objects.
 */
async function normalizeResponsesApiResponse(res: Response): Promise<Response> {
  const contentType = res.headers.get("content-type") ?? ""
  if (contentType.includes("application/json")) {
    const text = await res.text()
    try {
      const json = JSON.parse(text)
      if (json.object === "response" && Array.isArray(json.output)) {
        const msgText = json.output.filter((o: any) => o.type === "message")
          .flatMap((o: any) => o.content ?? []).map((part: any) => part?.text ?? "").join("")
        const calls = json.output.filter((o: any) => o.type === "function_call").map((o: any) => ({
          id: o.call_id || o.id, type: "function", function: { name: o.name, arguments: o.arguments ?? "{}" },
        }))
        const cut = json.incomplete_details?.reason
        const chatCompletion = {
          id: json.id,
          object: "chat.completion",
          created: json.created_at ?? Math.floor(Date.now() / 1000),
          model: json.model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: msgText,
                ...(calls.length ? { tool_calls: calls } : {}),
              },
              finish_reason: cut === "max_output_tokens" ? "length" : cut === "content_filter" ? "content_filter" : calls.length ? "tool_calls" : "stop",
            },
          ],
          usage: {
            prompt_tokens: json.usage?.input_tokens ?? 0,
            prompt_tokens_details: { cached_tokens: json.usage?.input_tokens_details?.cached_tokens ?? 0 },
            completion_tokens: json.usage?.output_tokens ?? 0,
            completion_tokens_details: { reasoning_tokens: json.usage?.output_tokens_details?.reasoning_tokens ?? 0 },
            total_tokens: json.usage?.total_tokens ?? 0,
          },
        }
        return new Response(JSON.stringify(chatCompletion), {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        })
      }
    } catch {}
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  }

  if (contentType.includes("text/event-stream")) {
    return transformResponsesSseToChatCompletionsSse(res)
  }

  return res
}

function transformResponsesSseToChatCompletionsSse(res: Response): Response {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""

  // The Responses API assigns `output_index` across ALL output items —
  // text/reasoning items and function_call items share one sequence. So a
  // response that interleaves narration with multiple tool calls produces
  // non-contiguous indices here (e.g. 1, 3, 5), which we'd otherwise forward
  // verbatim into `delta.tool_calls[].index`. The AI SDK's tool-call tracker
  // keys its internal array by that index, so non-contiguous values create
  // `undefined` holes — and reading `.hasFinished` off a hole throws a
  // TypeError that crashes the entire Bun process (see the doc comment on
  // makeToolCallNormalizingFetch above, and normalizeSseToolCallResponse
  // below, which already does this same remapping for the native
  // /chat/completions SSE path). Remap to a contiguous 0,1,2... sequence
  // here too, keyed by the raw output_index so `added` and the matching
  // `arguments.delta` events for the same function call resolve to the
  // same mapped index.
  const toolCallIndexMap = new Map<number, number>()
  let nextToolCallIndex = 0
  function mapToolCallIndex(rawIndex: number): number {
    const existing = toolCallIndexMap.get(rawIndex)
    if (existing !== undefined) return existing
    const mapped = nextToolCallIndex++
    toolCallIndexMap.set(rawIndex, mapped)
    return mapped
  }

  function usageFromResponse(parsed: any) {
    const usage = parsed?.response?.usage
    return {
      prompt_tokens: usage?.input_tokens ?? 0,
      completion_tokens: usage?.output_tokens ?? 0,
      completion_tokens_details: { reasoning_tokens: usage?.output_tokens_details?.reasoning_tokens ?? 0 },
      total_tokens: usage?.total_tokens ?? 0,
      prompt_tokens_details: { cached_tokens: usage?.input_tokens_details?.cached_tokens ?? 0 },
    }
  }

  function transformLine(line: string): string | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) return null
    const payload = trimmed.slice(5).trim()
    if (payload === "[DONE]") return line
    if (!payload.startsWith("{")) return null

    try {
      const parsed = JSON.parse(payload)
      if (parsed.type === "response.output_text.delta" && typeof parsed.delta === "string") {
        const chunk = {
          id: parsed.item_id ?? `chatcmpl_${Date.now()}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          choices: [
            {
              index: parsed.content_index ?? 0,
              delta: { content: parsed.delta },
              finish_reason: null,
            },
          ],
        }
        return `data: ${JSON.stringify(chunk)}`
      }
      if (parsed.type === "response.output_item.added" && parsed.item?.type === "function_call") {
        const chunk = {
          id: parsed.item.id ?? `chatcmpl_${Date.now()}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          choices: [
            {
              index: parsed.output_index ?? 0,
              delta: {
                tool_calls: [
                  {
                    index: mapToolCallIndex(parsed.output_index ?? 0),
                    id: parsed.item.call_id || parsed.item.id,
                    type: "function",
                    function: {
                      name: parsed.item.name,
                      arguments: parsed.item.arguments ?? "",
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }
        return `data: ${JSON.stringify(chunk)}`
      }
      if (parsed.type === "response.function_call_arguments.delta" && typeof parsed.delta === "string") {
        const chunk = {
          id: parsed.item_id ?? `chatcmpl_${Date.now()}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          choices: [
            {
              index: parsed.output_index ?? 0,
              delta: {
                tool_calls: [
                  {
                    index: mapToolCallIndex(parsed.output_index ?? 0),
                    function: {
                      arguments: parsed.delta,
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }
        return `data: ${JSON.stringify(chunk)}`
      }
      if (parsed.type === "response.completed") {
        const id = parsed.response?.id ?? `chatcmpl_${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const finishChunk = {
          id, object: "chat.completion.chunk", created,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: "stop",
            },
          ],
        }
        // Usage must ride on its own trailing chunk with an EMPTY choices
        // array — this mirrors the real OpenAI `stream_options.include_usage`
        // wire format, which is what the AI SDK's openai-compatible SSE
        // parser looks for when populating `result.usage`. Bundling usage
        // onto the same chunk as finish_reason (non-empty choices) causes
        // the parser to silently drop it, and every request through this
        // Responses-API rewrite path reports 0 tokens / $0 cost.
        const usageChunk = {
          id, object: "chat.completion.chunk", created,
          choices: [],
          usage: usageFromResponse(parsed),
        }
        return `data: ${JSON.stringify(finishChunk)}\n\ndata: ${JSON.stringify(usageChunk)}\n\ndata: [DONE]`
      }
      // `response.incomplete` fires when generation stops early (hit
      // max_output_tokens, content filter, etc.) without a normal
      // `response.completed`. Longer prompts/completions hit this far
      // more often than a trivial "hi" ever would. Without an explicit
      // finish_reason + [DONE] here, the downstream Chat Completions
      // parser never sees a terminal chunk and keeps waiting for one —
      // the request eventually dies on the idle-stream timeout instead
      // of failing (or succeeding) promptly.
      if (parsed.type === "response.incomplete") {
        const reason = parsed.response?.incomplete_details?.reason
        const finish_reason = reason === "max_output_tokens" ? "length" : reason === "content_filter" ? "content_filter" : "stop"
        const id = parsed.response?.id ?? `chatcmpl_${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const finishChunk = {
          id, object: "chat.completion.chunk", created,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason,
            },
          ],
        }
        // See note in the `response.completed` branch above — usage goes on
        // its own empty-choices chunk so the AI SDK's parser actually picks it up.
        const usageChunk = {
          id, object: "chat.completion.chunk", created,
          choices: [],
          usage: usageFromResponse(parsed),
        }
        return `data: ${JSON.stringify(finishChunk)}\n\ndata: ${JSON.stringify(usageChunk)}\n\ndata: [DONE]`
      }
      // `response.failed` / a bare `error` event: the upstream call died
      // mid-stream. Pass it on as an error, never as a normal end, so the
      // client does not take a cut answer for a complete one.
      if (parsed.type === "response.failed" || parsed.type === "error") {
        const error = parsed.response?.error ?? parsed.error ?? parsed
        return `data: ${JSON.stringify({
          error: { message: String(error?.message ?? "upstream response failed"), type: "server_error", code: error?.code ?? null },
        })}\n\ndata: [DONE]`
      }
    } catch {}
    return null
  }

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (controller.desiredSize !== null && controller.desiredSize > 0) {
          const { value, done } = await reader.read()
          if (done) {
            if (buffer.trim()) {
              const transformed = transformLine(buffer)
              if (transformed) controller.enqueue(encoder.encode(transformed + "\n\n"))
              buffer = ""
            }
            controller.close()
            return
          }

          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split("\n")
          buffer = lines.pop() ?? ""

          let enqueuedAny = false
          for (const line of lines) {
            const transformed = transformLine(line)
            if (transformed) {
              controller.enqueue(encoder.encode(transformed + "\n\n"))
              enqueuedAny = true
            }
          }
          if (enqueuedAny) break
        }
      } catch (err) {
        controller.error(err)
      }
    },
    async cancel(reason) {
      await reader.cancel(reason)
    },
  })

  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  })
}

function isAzureV1ChatCompletionsUrl(url: string): boolean {
  const lower = url.toLowerCase()
  const isAzureHost =
    lower.includes("openai.azure.com") || lower.includes("services.ai.azure.com")
  return isAzureHost && /\/openai\/v1\/chat\/completions\/?(\?|$)/.test(lower)
}

function shouldRetryChatAsResponses(errMsg: string): boolean {
  const m = errMsg.toLowerCase()
  return (
    m.includes("operation is unsupported") ||
    m.includes("unsupported parameter") ||
    m.includes("responses api") ||
    m.includes("not supported with this model") ||
    m.includes("use the responses api") ||
    m.includes("chat completions is not supported") ||
    m.includes("chat completion is not supported")
  )
}

function rewriteInitBodyToResponses(init?: RequestInit): RequestInit {
  const newInit: RequestInit = { ...(init ?? {}) }
  if (newInit.body && typeof newInit.body === "string") {
    try {
      const body = JSON.parse(newInit.body)
      if (body && typeof body === "object") {
        newInit.body = JSON.stringify(chatCompletionsBodyToResponses(body as Record<string, unknown>))
      }
    } catch {
      // leave body unchanged
    }
  }
  return newInit
}

function rewriteInitBodyForChatCompletions(init?: RequestInit): RequestInit {
  const newInit: RequestInit = { ...(init ?? {}) }
  if (newInit.body && typeof newInit.body === "string") {
    try {
      const body = JSON.parse(newInit.body)
      if (body && typeof body === "object") {
        if (typeof body.max_tokens === "number" && body.max_completion_tokens === undefined) {
          body.max_completion_tokens = body.max_tokens
          delete body.max_tokens
        }
        newInit.body = JSON.stringify(body)
      }
    } catch {
      // leave body unchanged
    }
  }
  return newInit
}

function makeToolCallNormalizingFetch(customFetch: (input: any, init?: any) => Promise<Response> = globalThis.fetch) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url = typeof input === "string" ? input : input instanceof Request ? input.url : String((input as any)?.url ?? "")

    // Azure Foundry / OpenAI v1:
    // Models like gpt-5.1 and gpt-4.1-mini natively support /chat/completions with
    // max_completion_tokens (and reject max_tokens with 400).
    // Codex-specific preview models require POST /responses.
    if (isAzureV1ChatCompletionsUrl(url)) {
      const responsesUrl = url.replace(/\/chat\/completions\/?(?=\?|$)/, "/responses")
      const responsesInit = rewriteInitBodyToResponses(init)
      let model: string | undefined
      try {
        if (typeof responsesInit.body === "string") {
          model = JSON.parse(responsesInit.body)?.model
        }
      } catch { /* ignore */ }

      logProviderRequestDebug({
        provider: "azure",
        endpointType: "azure-v1",
        url: responsesUrl,
        model,
        auth: "api-key",
        pathRewrite: "chat/completions→responses",
      })

      const responsesRes = await customFetch(responsesUrl, responsesInit)
      if (responsesRes.ok && responsesRes.body) {
        return normalizeResponsesApiResponse(responsesRes)
      }

      // Fall back to native Chat Completions if Responses failed for any reason.
      // Many Azure deployments serve /chat/completions natively.
      const chatInit = rewriteInitBodyForChatCompletions(init)
      let chatRes = await customFetch(input, chatInit)
      // Newer models refuse thinking together with tools here. An answer without thinking is better than none.
      if ((chatRes.status === 400 || chatRes.status === 422) && typeof chatInit.body === "string" && /"reasoning_(effort|content)"/.test(chatInit.body)) {
        chatRes = await customFetch(input, { ...chatInit, body: withoutThinking(chatInit.body) })
      }
      if (chatRes.ok && chatRes.body) {
        const contentType = chatRes.headers.get("content-type") ?? ""
        if (contentType.includes("text/event-stream")) {
          return normalizeSseToolCallResponse(chatRes)
        }
        if (contentType.includes("application/json")) {
          return normalizeJsonToolCallResponse(chatRes)
        }
        return chatRes
      }
      return chatRes
    }

    let res = await customFetch(input, init)

    // Some OpenAI-compatible hosts reject the option that asks for usage on a
    // stream. Serve the request without it; the usage is then estimated.
    if ((res.status === 400 || res.status === 422) && typeof init?.body === "string" && init.body.includes('"stream_options"')) {
      if (/stream_options|include_usage/i.test(await res.clone().text())) {
        const body = JSON.parse(init.body)
        delete body.stream_options
        init = { ...init, body: JSON.stringify(body) }
        res = await customFetch(input, init)
      }
    }

    // The same for hosts that do not know the level of thinking or the thoughts.
    if ((res.status === 400 || res.status === 422) && typeof init?.body === "string" && /"reasoning_(effort|content)"/.test(init.body)) {
      if (/reasoning|thinking/i.test(await res.clone().text())) {
        init = { ...init, body: withoutThinking(init.body) }
        res = await customFetch(input, init)
      }
    }

    // Fallback/translation for other OpenAI-compatible hosts that reject
    // Chat Completions and require the Responses API.
    if (!res.ok && url.endsWith("/chat/completions")) {
      const clonedRes = res.clone()
      try {
        const errJson = await clonedRes.json()
        const errMsg = String(errJson?.error?.message ?? errJson?.message ?? "")
        if (shouldRetryChatAsResponses(errMsg)) {
          const responsesUrl = url.replace(/\/chat\/completions$/, "/responses")
          const newInit = rewriteInitBodyToResponses(init)

          logProviderRequestDebug({
            provider: "openai-compatible",
            endpointType: "responses-fallback",
            url: responsesUrl,
            auth: "unknown",
            pathRewrite: "chat/completions→responses (fallback)",
          })

          const responsesRes = await customFetch(responsesUrl, newInit)
          if (responsesRes.ok && responsesRes.body) {
            return normalizeResponsesApiResponse(responsesRes)
          }
          // Prefer the Responses error over the original chat/completions 400 —
          // it usually names the real unsupported field (e.g. max_tokens).
          if (!responsesRes.ok) return responsesRes
        }
      } catch {
        // ignore parse errors; return original response
      }
    }

    if (!res.ok || !res.body) return res

    const contentType = res.headers.get("content-type") ?? ""

    if (contentType.includes("text/event-stream")) {
      return normalizeSseToolCallResponse(res)
    }

    if (contentType.includes("application/json")) {
      return normalizeJsonToolCallResponse(res)
    }

    return res
  }
}

function normalizeSseToolCallResponse(res: Response): Response {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  // Per-stream normalization state
  const indexMap = new Map<number | string, number>()
  let nextContiguousIndex = 0
  const toolCallStates = new Map<number, { id?: string }>()

  let buffer = ""

  function normalizeToolCalls(toolCalls: any[]): any[] {
    if (!Array.isArray(toolCalls)) return []
    const normalized: any[] = []

    for (const tc of toolCalls) {
      if (!tc || typeof tc !== "object") continue

      // Determine raw index
      let rawIndex: number | string | undefined = undefined
      if (typeof tc.index === "number" && Number.isInteger(tc.index) && tc.index >= 0) {
        rawIndex = tc.index
      } else if (typeof tc.index === "string" && !isNaN(Number(tc.index)) && Number(tc.index) >= 0) {
        rawIndex = Math.floor(Number(tc.index))
      }

      // Assign contiguous mapped index
      let mappedIndex: number
      if (rawIndex !== undefined) {
        if (indexMap.has(rawIndex)) {
          mappedIndex = indexMap.get(rawIndex)!
        } else {
          mappedIndex = nextContiguousIndex++
          indexMap.set(rawIndex, mappedIndex)
        }
      } else {
        // Missing index in delta chunk
        let existingIndex: number | undefined
        if (tc.id) {
          for (const [idx, s] of toolCallStates.entries()) {
            if (s.id === tc.id) { existingIndex = idx; break }
          }
        }
        if (existingIndex !== undefined) {
          mappedIndex = existingIndex
        } else {
          mappedIndex = nextContiguousIndex++
        }
      }

      // State & ID tracking
      const state = toolCallStates.get(mappedIndex) ?? {}
      let id = tc.id ?? state.id
      if (!id) {
        id = `call_gen_${Date.now()}_${mappedIndex}`
      }
      toolCallStates.set(mappedIndex, { ...state, id })

      // Function object normalization
      let fn = tc.function
      if (!fn || typeof fn !== "object") {
        fn = { name: "", arguments: "" }
      } else {
        fn = {
          name: typeof fn.name === "string" ? fn.name : (fn.name != null ? String(fn.name) : ""),
          arguments: typeof fn.arguments === "string" ? fn.arguments : (fn.arguments != null ? normalizeToolArgs(fn.arguments) : ""),
        }
      }

      normalized.push({
        ...tc,
        index: mappedIndex,
        id,
        type: typeof tc.type === "string" ? tc.type : "function",
        function: fn,
      })
    }

    return normalized
  }

  function transformLine(line: string): string {
    // Only tool calls are changed: do not parse every word of an answer.
    if (!line.includes('"tool_calls"')) return line
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) return line

    const payload = trimmed.slice(5).trim()
    if (payload === "[DONE]" || !payload.startsWith("{")) return line

    try {
      const parsed = JSON.parse(payload)
      if (parsed && Array.isArray(parsed.choices)) {
        let modified = false
        for (const choice of parsed.choices) {
          if (choice?.delta?.tool_calls) {
            choice.delta.tool_calls = normalizeToolCalls(choice.delta.tool_calls)
            modified = true
          }
        }
        if (modified) {
          return `data: ${JSON.stringify(parsed)}`
        }
      }
    } catch {
      // Non-JSON data payload; return line as-is
    }

    return line
  }

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read()
        if (done) {
          if (buffer.trim()) {
            const transformed = transformLine(buffer)
            controller.enqueue(encoder.encode(transformed + "\n"))
            buffer = ""
          }
          controller.close()
          return
        }

        buffer += decoder.decode(value, { stream: true })
        const end = buffer.lastIndexOf("\n") + 1
        const ready = buffer.slice(0, end)
        buffer = buffer.slice(end)
        const text = ready.includes('"tool_calls"') ? ready.split("\n").map(transformLine).join("\n") : ready
        controller.enqueue(text ? encoder.encode(text) : new Uint8Array(0))
      } catch (err) {
        controller.error(err)
      }
    },
    async cancel(reason) {
      await reader.cancel(reason)
    },
  })

  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  })
}

async function normalizeJsonToolCallResponse(res: Response): Promise<Response> {
  try {
    const text = await res.text()
    if (!text.trim().startsWith("{")) {
      return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
    }
    const parsed = JSON.parse(text)
    if (parsed && Array.isArray(parsed.choices)) {
      for (const choice of parsed.choices) {
        if (choice?.message?.tool_calls && Array.isArray(choice.message.tool_calls)) {
          choice.message.tool_calls = choice.message.tool_calls.filter(
            (tc: any) => tc && typeof tc === "object"
          ).map((tc: any, idx: number) => ({
            ...tc,
            index: typeof tc.index === "number" ? tc.index : idx,
            id: tc.id ?? `call_gen_${Date.now()}_${idx}`,
            type: tc.type ?? "function",
            function: {
              name: typeof tc.function?.name === "string" ? tc.function.name : "",
              arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : normalizeToolArgs(tc.function?.arguments),
            },
          }))
        }
      }
      return new Response(JSON.stringify(parsed), { status: res.status, statusText: res.statusText, headers: res.headers })
    }
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch {
    return res
  }
}

/** OpenAI-compatible adapter path. Exported for direct unit testing. */
export function buildOpenAICompatibleModel(target: RouteTarget) {
  const { baseUrl, azureKind } = resolveOpenAICompatibleBaseUrl(target)
  const isAzure = azureKind !== "none"

  const headers: Record<string, string> = {
    "HTTP-Referer": env.APP_URL,
    "X-Title": NAME,
  }
  // Azure / Foundry expect `api-key` (not Authorization: Bearer). Setting both
  // can confuse some gateways — use api-key only for Azure.
  if (isAzure && target.apiKey) {
    headers["api-key"] = target.apiKey
  }

  if (PROVIDER_REQUEST_DEBUG) {
    log.debug("provider_adapter_config", {
      provider: target.providerName,
      endpoint_type: azureKind === "none" ? "openai-compatible" : azureKind,
      base_url: baseUrl,
      model: target.modelId,
      auth: isAzure ? "api-key" : "bearer",
    })
  }

  const provider = createOpenAICompatible({
    name: target.providerName,
    baseURL: baseUrl,
    // Avoid sending conflicting Authorization: Bearer when api-key is used for Azure.
    apiKey: isAzure ? undefined : (target.apiKey || undefined),
    headers,
    fetch: makeToolCallNormalizingFetch() as unknown as typeof fetch,
    includeUsage: true,
  })
  return provider(target.modelId)
}

/**
 * Custom provider adapter. Uses the base URL exactly as stored — no Azure
 * path rewriting, no `/chat/completions` suffix stripping. The admin is
 * expected to supply the full base URL (e.g. `https://my-server.internal`).
 * Routing calls are dispatched via the OpenAI-compatible SDK so the wire
 * format is OpenAI's `/chat/completions`. Useful for self-hosted models,
 * custom gateways, or any provider that speaks the OpenAI protocol but
 * needs the URL left completely untouched.
 */
export function buildCustomModel(target: RouteTarget) {
  const headers: Record<string, string> = {}
  if (target.apiKey) {
    headers["Authorization"] = `Bearer ${target.apiKey}`
  }

  const provider = createOpenAICompatible({
    name: target.providerName,
    baseURL: target.baseUrl,
    apiKey: target.apiKey || undefined,
    headers,
    fetch: makeToolCallNormalizingFetch() as unknown as typeof fetch,
    includeUsage: true,
  })
  return provider(target.modelId)
}

/** Marker tag set on the error we re-throw when our timeout fires. Lets the
 * gateway (and any future observability code) distinguish a genuine upstream
 * hang from a 4xx/5xx/network failure without string-sniffing.
 *
 * `rejectReason` distinguishes the two streaming abort causes:
 * - `"timeout:idle"` — provider went silent; the idle timer fired.
 * - `"timeout:max_duration"` — absolute backstop exceeded (runaway stream).
 * - `undefined` — non-streaming fixed deadline (no per-chunk timer involved). */
export class UpstreamTimeoutError extends Error {
  readonly timeoutMs: number
  readonly rejectReason?: string
  constructor(timeoutMs: number, cause?: unknown, rejectReason?: string) {
    const label = rejectReason ? ` (${rejectReason})` : ""
    super(`upstream timeout after ${timeoutMs}ms${label}`)
    this.name = "UpstreamTimeoutError"
    this.timeoutMs = timeoutMs
    this.rejectReason = rejectReason
    if (cause) this.cause = cause
  }
}

/** Stream completed successfully (no error, no abort) but produced zero
 * content, zero tool calls, and zero reasoning deltas. The model returned
 * an empty stream. Distinct from a timeout, network failure, or 4xx — and
 * importantly distinct from "unknown" — so the gateway ledger can tell
 * "model gave us nothing" apart from "we don't know what went wrong".
 *
 * Triggers `action: "continue"` in the fallback loop: the failure may be
 * model-specific (a buggy candidate, a provider that returned an empty
 * completion), so another candidate can still serve the request. */
export class NoOutputError extends Error {
  constructor() {
    super("upstream produced no output")
    this.name = "NoOutputError"
  }
}

function newTimeoutSignal(ms: number): AbortSignal {
  // AbortSignal.timeout is in Node 17.3+ and Bun; safe here.
  return AbortSignal.timeout(ms)
}

/** True if `err` looks like it was caused by our abort signal firing (i.e.
 * a timeout, not a 4xx/5xx/network error). Matches both the AI SDK's
 * `TimeoutError` (AbortSignal.timeout) and the generic `AbortError` (in
 * case the signal aborts before the SDK can wrap it). */
function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { name?: string }).name
  return name === "TimeoutError" || name === "AbortError" || name === "UpstreamTimeoutError"
}

/** Classification of an upstream provider error for the gateway's
 * cross-model fallback loop. Three loop-control outcomes:
 *
 * - `"continue"`  — try the next model in the chain. The failure is
 *   transient or a property of the provider (5xx, 429, network, timeout)
 *   and the same request may succeed against a different candidate.
 * - `"skip_candidate"` — this specific model is dead for the moment (bad
 *   API key, account has no access, model id doesn't exist on this
 *   provider) but the request itself is fine, so another candidate can
 *   still serve it. The gateway still falls through to the next model;
 *   the distinction is observability-only (the ledger shows
 *   `non_retryable_for_candidate` instead of `retryable:unauthorized`).
 *   Triggered by 401, 403, 404.
 * - `"break_loop"` — the request itself is invalid (malformed schema,
 *   unsupported parameter, semantically unprocessable). Trying any other
 *   model would fail identically. The gateway returns immediately to the
 *   client with a 4xx. Triggered by 400, 422, and "unsupported parameter"
 *   message patterns.
 *
 * The classification also carries the recovered `statusCode` when one
 * could be identified (either from the AI SDK's `APICallError` or by
 * scraping the error message as a last resort) so the gateway can mirror
 * the provider's status to the client on the break_loop path. */
export type ProviderErrorClassification = {
  action: "continue" | "skip_candidate" | "break_loop"
  kind:
    | "network" | "timeout" | "rate_limited" | "server_error" | "unknown" | "no_output"
    | "bad_request" | "invalid_request" | "unsupported" | "other_client_error"
    | "unauthorized" | "forbidden" | "not_found"
    // OpenRouter-specific normalized kinds. All carry action="continue"
    // (retry against a different model) but are queryable in the ledger
    // as distinct buckets instead of being lumped into generic
    // "rate_limited"/"server_error"/"unknown".
    | "quota_exceeded" | "provider_busy"
    | "content_policy_violation" | "unsupported_parameter" | "context_length_exceeded"
  statusCode?: number
  retryAfterSeconds?: number
  isModelSpecific?: boolean
}

/** OpenRouter passes upstream-provider error messages through with HTTP
 * statuses (429/503) that look like rate-limits or generic server errors.
 * The message body identifies the actual cause so the fallback loop can
 * log a normalized reject_reason — and so the admin /requests page
 * distinguishes "OpenRouter couldn't find a free provider for this model
 * right now" from "we hit our own per-user rate-limit" (rate-limit.ts).
 *
 * Returns a more specific kind than the status code alone would suggest,
 * or null if the message doesn't match any of these shapes (caller keeps
 * the status-code-based kind). */
function classifyOpenRouterMessage(msgLower: string, statusCode: number | undefined): ProviderErrorClassification["kind"] | null {
  // 1. Per-model provider capacity on OpenRouter's side (their own free
  //    workers are saturated). Treated as continue → next model. Status
  //    is 429 with a specific message.
  if (
    msgLower.includes("worker local total request limit reached") ||
    msgLower.includes("rate limit") && msgLower.includes("provider")
  ) return "provider_busy"

  // 2. Quota / billing errors from the underlying model provider passed
  //    through OpenRouter. The user's OpenRouter key may be fine, but
  //    the upstream provider (e.g. the actual Nvidia-hosted model) is
  //    out of credit. Continuing to the next OpenRouter model still
  //    helps if that model uses a different upstream.
  if (
    msgLower.includes("quota exceeded") ||
    msgLower.includes("you exceeded your current quota") ||
    msgLower.includes("insufficient credits") ||
    msgLower.includes("billing") && msgLower.includes("exceeded") ||
    msgLower.includes("payment required")
  ) return "quota_exceeded"

  // 3. OpenRouter's "all providers for model X are busy" — distinct
  //    from our own rate-limit.ts. Status is 503 with code
  //    "get_channel_failed".
  if (
    msgLower.includes("get_channel_failed") ||
    (statusCode === 503 && (
      msgLower.includes("all providers") && msgLower.includes("busy") ||
      msgLower.includes("no available providers") ||
      msgLower.includes("provider is busy")
    ))
  ) return "provider_busy"

  return null
}

/** Heuristic mapping for an error string when the underlying object has no
 * `statusCode` field. Matches the lower-case substring on the error
 * `message`. Used as a last-resort fallback so the classification still
 * produces something useful when the AI SDK's error type doesn't match
 * `APICallError` (e.g. a raw `fetch` failure, a pre-validation error from
 * a provider, etc.). */
function statusCodeFromMessage(msg: string): number | undefined {
  const m = msg.match(/\b(4\d{2}|5\d{2})\b/)
  return m ? Number(m[1]) : undefined
}

function isNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { name?: string }).name
  if (name === "TypeError") {
    // Bun/Node's fetch failure is a TypeError with "fetch failed" / "fetch timed out"
    // (the latter when AbortSignal.timeout fires before the SDK wraps it).
    const msg = String((err as { message?: string }).message ?? "").toLowerCase()
    if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("econnrefused") ||
        msg.includes("enotfound") || msg.includes("etimedout") || msg.includes("econnreset")) return true
  }
  // ECONNREFUSED, ENOTFOUND, etc. from undici surface as `cause.code` strings
  const code = (err as { code?: string; cause?: { code?: string } }).code
    ?? (err as { cause?: { code?: string } }).cause?.code
  if (typeof code === "string") {
    const c = code.toUpperCase()
    if (c === "ECONNREFUSED" || c === "ENOTFOUND" || c === "ETIMEDOUT" || c === "ECONNRESET" ||
        c === "EAI_AGAIN" || c === "EPIPE" || c === "UND_ERR_SOCKET") return true
  }
  return false
}

function messageOf(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message
    if (typeof m === "string") return m
  }
  return String(err)
}

export function parseRetryAfter(err: unknown): number | undefined {
  if (!err) return undefined
  const e = err as any

  // 1. Check headers on error object (e.g. responseHeaders or headers)
  const headers = e.responseHeaders || e.headers
  if (headers) {
    const raw = typeof headers.get === "function"
      ? (headers.get("retry-after") || headers.get("x-ratelimit-reset-requests") || headers.get("x-ratelimit-reset-tokens"))
      : (headers["retry-after"] || headers["Retry-After"] || headers["x-ratelimit-reset-requests"] || headers["x-ratelimit-reset-tokens"])
    if (raw) {
      const parsedNum = Number(raw)
      if (Number.isFinite(parsedNum) && parsedNum > 0) return Math.ceil(parsedNum)
      const parsedDate = Date.parse(raw)
      if (!Number.isNaN(parsedDate)) {
        const diffSec = Math.ceil((parsedDate - Date.now()) / 1000)
        if (diffSec > 0) return diffSec
      }
    }
  }

  // 2. Parse from message or responseBody string
  const text = `${messageOf(err)} ${typeof e.responseBody === "string" ? e.responseBody : ""}`
  const m1 = text.match(/try again in\s+([0-9]+(?:\.[0-9]+)?)\s*s/i)
  if (m1) return Math.ceil(Number(m1[1]))

  const m2 = text.match(/retry after\s+([0-9]+)\s*seconds?/i)
  if (m2) return Number(m2[1])

  const m3 = text.match(/wait\s+([0-9]+)\s*s/i)
  if (m3) return Number(m3[1])

  if (/daily\s+(?:limit|quota|cap)|free[- ]tier\s+daily/i.test(text)) {
    return 86400
  }

  return undefined
}

/** Classify an upstream provider error for the cross-model fallback loop.
 * See `ProviderErrorClassification` for the three-way action contract
 * (`continue` / `skip_candidate` / `break_loop`).
 *
 * Pure & standalone so it can be unit-tested in isolation and reused by
 * future retry/backoff code. Order of checks matters: network errors are
 * detected before any status-code scrape, so a `ECONNREFUSED 127.0.0.1:443`
 * isn't mis-read as HTTP 443. */
export function classifyProviderError(err: unknown): ProviderErrorClassification {
  if (!err) return { action: "continue", kind: "unknown" }
  const retryAfterSeconds = parseRetryAfter(err)

  const buildResult = (
    action: ProviderErrorClassification["action"],
    kind: ProviderErrorClassification["kind"],
    opts?: { statusCode?: number; isModelSpecific?: boolean },
  ): ProviderErrorClassification => {
    const res: ProviderErrorClassification = { action, kind }
    if (opts?.statusCode !== undefined) res.statusCode = opts.statusCode
    if (retryAfterSeconds !== undefined) res.retryAfterSeconds = retryAfterSeconds
    if (opts?.isModelSpecific === true) res.isModelSpecific = true
    return res
  }

  // Our own timeout tag wins over anything the SDK might say.
  if (err instanceof UpstreamTimeoutError) {
    return buildResult("continue", "timeout", { isModelSpecific: false })
  }
  if (isTimeoutError(err)) {
    return buildResult("continue", "timeout", { isModelSpecific: false })
  }

  // Our own no-output tag — stream completed cleanly but emitted nothing.
  // Continue the loop: another candidate may serve the request. Distinct
  // kind (not "unknown") so the ledger can tell this apart from real
  // unidentifiable errors.
  if (err instanceof NoOutputError) {
    return buildResult("continue", "no_output", { isModelSpecific: true })
  }

  // Check statusCode directly on error object or APICallError
  const statusFromAPICall =
    typeof (err as { statusCode?: unknown })?.statusCode === "number"
      ? (err as { statusCode: number }).statusCode
      : undefined

  const statusCode = statusFromAPICall ?? statusCodeFromMessage(messageOf(err))
  const msgLower = messageOf(err).toLowerCase()

  // Network errors can contain port numbers (e.g. "ECONNREFUSED 127.0.0.1:443")
  // that look like HTTP status codes. Detect them FIRST so we don't mis-read
  // "443" as a status and route a genuine network failure down the 4xx path.
  if (isNetworkError(err)) {
    return buildResult("continue", "network", { isModelSpecific: false })
  }

  if (statusCode !== undefined) {
    // OpenRouter-specific shapes: a 429/503 with a recognizable message
    // is one of `quota_exceeded` or `provider_busy` rather than the
    // generic `rate_limited`/`server_error`. We keep action=continue
    // (these ARE retryable against a different model) but emit a
    // normalized kind so the ledger is queryable per cause.
    if (statusCode === 429 || statusCode === 503) {
      const orKind = classifyOpenRouterMessage(msgLower, statusCode)
      if (orKind) {
        const isModel = orKind === "quota_exceeded" || statusCode === 429
        return buildResult("continue", orKind, { statusCode, isModelSpecific: isModel })
      }
    }
    if (statusCode === 429) return buildResult("continue", "rate_limited", { statusCode, isModelSpecific: true })
    if (statusCode >= 500 && statusCode < 600) return buildResult("continue", "server_error", { statusCode, isModelSpecific: false })
    if (statusCode === 400) {
      if (msgLower.includes("context length") || msgLower.includes("context_length") || msgLower.includes("maximum context") || msgLower.includes("prompt is too long")) {
        return buildResult("break_loop", "context_length_exceeded", { statusCode, isModelSpecific: true })
      }
      return buildResult("break_loop", "bad_request", { statusCode, isModelSpecific: false })
    }
    // Our own account at this provider is out of money. That is an outage for
    // the customer, not their bill.
    if (statusCode === 402) return buildResult("skip_candidate", "quota_exceeded", { statusCode, isModelSpecific: false })
    if (statusCode === 422) return buildResult("break_loop", "invalid_request", { statusCode, isModelSpecific: false })
    if (statusCode === 408) return buildResult("continue", "timeout", { statusCode, isModelSpecific: false }) // request timeout from the provider
    // 401/403/404: this candidate is dead, but the request may still be
    // servable by another model — keep falling through the chain.
    if (statusCode === 401) return buildResult("skip_candidate", "unauthorized", { statusCode, isModelSpecific: false })
    if (statusCode === 403) return buildResult("skip_candidate", "forbidden", { statusCode, isModelSpecific: false })
    if (statusCode === 404) return buildResult("skip_candidate", "not_found", { statusCode, isModelSpecific: true })
    // Any other 4xx (410, 451, 418, etc.) signals the request is wrong
    // and another model won't help.
    if (statusCode >= 400 && statusCode < 500) return buildResult("break_loop", "other_client_error", { statusCode, isModelSpecific: false })
  }

  // Detect "unsupported parameter for this model" without a 4xx — some
  // providers (or older SDK wrappers) surface this as a 200-with-error
  // payload. The request itself is invalid, so this is break_loop.
  if (
    msgLower.includes("unsupported") ||
    msgLower.includes("not supported") ||
    msgLower.includes("unknown parameter") ||
    msgLower.includes("invalid parameter") ||
    msgLower.includes("unknown tool") ||
    msgLower.includes("tool not supported")
  ) {
    return buildResult("break_loop", "unsupported", { isModelSpecific: true })
  }

  // Truly unknown — treat as continue so we still try other models, but
  // mark as "unknown" so the ledger/log can flag it. Better to over-fall-
  // back once than to bail on a transient we couldn't identify.
  return buildResult("continue", "unknown", { isModelSpecific: false })
}

/** Non-streaming call. Returns the full text + usage once complete.
 * Throws on any failure — the caller (gateway.ts) catches this per-attempt
 * in its own fallback loop, since nothing has been sent to the client yet
 * at this point, no special "peek before commit" gate is needed here. */
export async function callNonStreaming(
  target: RouteTarget,
  messages: ModelMessage[],
  maxOutputTokens: number,
  temperature?: number,
  tools?: any[],
  toolChoice?: any,
  deadlineMs?: number,
  effort?: string,
): Promise<CallResult> {
  const adapted = adaptRequestForCapabilities(
    messages, tools, toolChoice,
    target.supportsTools, target.supportsVision,
  )
  const { system, nonSystemMessages } = normalizeMessages(adapted.messages as any, keepsThinking(target))
  const cached = applyPromptCaching(target, system, nonSystemMessages)
  const timeoutMs = deadlineMs == null
    ? env.UPSTREAM_TIMEOUT_MS_NON_STREAMING
    : Math.max(1, Math.min(env.UPSTREAM_TIMEOUT_MS_NON_STREAMING, deadlineMs))
  const signal = newTimeoutSignal(timeoutMs)

  try {
    const result = await generateText({
      model: toModel(target),
      ...(cached.system ? { system: cached.system } : {}),
      messages: cached.messages,
      maxOutputTokens,
      ...thinking(target, effort),
      temperature,
      tools: mapTools(adapted.tools),
      toolChoice: mapToolChoice(adapted.toolChoice),
      maxRetries: 0, // the gateway's own fallback loop retries across DIFFERENT models — no benefit to ai-sdk also retrying the same rate-limited one with backoff
      abortSignal: signal,
    })
    return {
      content: result.text,
      toolCalls: result.toolCalls?.map((t: any) => ({
        id: t.toolCallId,
        type: "function",
        function: { name: t.toolName, arguments: normalizeToolArgs(t.args ?? t.input, toolNamed(adapted.tools, t.toolName)) }
      })),
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
      cachedTokens: result.usage.inputTokenDetails?.cacheReadTokens ?? 0,
      reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens ?? 0,
      reasoning: result.reasoningText,
      finishReason: toOpenAIFinishReason(result.finishReason, !!(result.toolCalls?.length)),
    }
  } catch (err) {
    if (isTimeoutError(err)) throw new UpstreamTimeoutError(timeoutMs, err, "timeout:non_streaming")
    throw err
  }
}

/**
 * Streaming call. Returns:
 * - `response` — an OpenAI-compatible SSE Response, constructed immediately
 *   (Fetch API requires the stream to exist up front) but the caller MUST
 *   NOT hand this back to the real HTTP client until `started` resolves ok.
 * - `started` — resolves `{ ok: true }` the moment real content (a text
 *   delta, reasoning delta, or tool call) actually arrives from upstream,
 *   or `{ ok: false, error }` if the call fails or completes with zero
 *   output before that. This is the fallback gate: gateway.ts awaits this
 *   per attempt; on failure it discards this response entirely and tries
 *   the next model, so the client only ever sees output from whichever
 *   model actually worked — never a failed attempt, never two models'
 *   output mixed.
 * - `done` — resolves to final usage once the stream completes. Only
 *   meaningful once `started` has already resolved ok.
 *
 * Timeout architecture (FOUR independent timers):
 *   1. connect     — TCP+TLS handshake budget before first byte. Fires only
 *                    before any output has arrived. Default 10s.
 *   2. firstToken  — Time from request start to first valid output chunk.
 *                    Fires only before the first chunk. Default 120s.
 *   3. idle        — Gap between any two valid chunks; resets on every
 *                    chunk. Default 120s.
 *   4. total       — Never resets. Hard backstop. Default 600s.
 * The first two are arm-then-disarm semantics: the moment any valid
 * chunk arrives, both are cleared and never re-armed. The idle timer
 * replaces them. The total timer is armed once and never disarmed.
 *
 * All four timers funnel into the same AbortController via a shared
 * `racePromise`, so the streaming loop can race the iterator against
 * whichever timer fires first. The exact reason is preserved on the
 * UpstreamTimeoutError's `rejectReason` so the gateway's classifier
 * can break down failures in the ledger.
 */
export function callStreaming(
  target: RouteTarget,
  messages: ModelMessage[],
  maxOutputTokens: number,
  temperature: number | undefined,
  modelLabel: string,
  tools?: any[],
  toolChoice?: any,
  deadlineMs?: number,
  effort?: string,
): { response: Response; started: Promise<StreamStartResult>; done: Promise<CallResult>; progress: () => StreamProgress } {
  const adapted = adaptRequestForCapabilities(
    messages, tools, toolChoice,
    target.supportsTools, target.supportsVision,
  )
  const { system, nonSystemMessages } = normalizeMessages(adapted.messages as any, keepsThinking(target))
  const cached = applyPromptCaching(target, system, nonSystemMessages)
  const capToDeadline = (ms: number) => deadlineMs == null ? ms : Math.max(1, Math.min(ms, deadlineMs))
  const connectMs = capToDeadline(env.UPSTREAM_CONNECT_TIMEOUT_MS)
  const firstTokenMs = capToDeadline(env.UPSTREAM_FIRST_TOKEN_TIMEOUT_MS)
  // The request deadline ends with the first token. After it, a long answer is
  // normal and only these two may cut it.
  const idleMs = env.UPSTREAM_IDLE_TIMEOUT_MS_STREAMING
  const maxMs = env.UPSTREAM_MAX_STREAM_DURATION_MS

  // One AbortController for this entire streaming call. Every timer below
  // funnels into the same controller via the shared racePromise. The
  // controller also gets called by the ReadableStream's `cancel` (client
  // disconnect), so all exit paths share one cleanup path.
  //
  // The no-op "abort" listener is intentional: Bun emits an unhandled global
  // AbortError to stderr when abort() fires on a signal that has NO "abort"
  // listeners — even if the error is fully handled inside a for-await catch
  // block. This listener tells Bun the abort is expected and suppresses the
  // global noise without changing any semantics.
  const abortController = new AbortController()
  abortController.signal.addEventListener("abort", () => {})

  const result = streamText({
    model: toModel(target),
    ...(cached.system ? { system: cached.system } : {}),
    messages: cached.messages,
    maxOutputTokens,
    ...thinking(target, effort),
    temperature,
    tools: mapTools(adapted.tools),
    toolChoice: mapToolChoice(adapted.toolChoice),
    maxRetries: 0, // same reasoning as callNonStreaming — fail fast, let the gateway's cross-model fallback take over
    abortSignal: abortController.signal,
    onError({ error }) {
      if (!sdkRejection) sdkRejection = error
    },
  })

  // @ai-sdk/streamText attaches several promises to the result object that
  // may reject if the upstream returns an error status with a content-type
  // that LOOKS like an SSE stream (e.g. Cloudflare edge errors — a 429 or 503
  // with `content-type: text/event-stream` and an `{"error":...}` body). The
  // stream iterator then completes with `done: true` and no chunks, which
  // would otherwise look like a clean empty stream to us. We need to capture
  // the SDK's actual rejection so the classifier can see the real status
  // code (rate_limited, server_error, etc.) instead of tagging every such
  // failure as no_output. We also swallow the rejection globally to prevent
  // Bun's unhandled-rejection noise — the captured one is the source of truth.
  let sdkRejection: unknown = undefined
  // A getter: each access derives a new promise, so read it exactly once or the
  // extra one rejects unhandled on every upstream failure.
  const upstream = (result as any).response
  if (upstream) {
    Promise.resolve(upstream).then(
      (res: any) => {
        if (!sdkRejection && res && typeof res === "object") {
          const status = typeof res.statusCode === "number" ? res.statusCode : (typeof res.status === "number" ? res.status : undefined)
          if (status !== undefined && status >= 400) {
            sdkRejection = { statusCode: status, message: res.responseBody ?? res.statusText ?? `HTTP ${status}` }
          }
        }
      },
      (err: unknown) => {
        if (!sdkRejection) sdkRejection = err
      },
    ).catch(() => {})
  }

  const sdkPromises = [
    "response", "finishReason", "rawFinishReason", "text", "reasoningText",
    "usage", "totalUsage", "content", "steps", "warnings", "providerMetadata"
  ]
  for (const key of sdkPromises) {
    try {
      const val = (result as any)[key]
      if (val && typeof val.then === "function") {
        val.then(
          (res: any) => {
            if (!sdkRejection && res && typeof res === "object") {
              const status = typeof res.statusCode === "number" ? res.statusCode : (typeof res.status === "number" ? res.status : undefined)
              if (status !== undefined && status >= 400) {
                sdkRejection = { statusCode: status, message: res.responseBody ?? res.statusText ?? `HTTP ${status}` }
              }
            }
          },
          (err: unknown) => {
            if (!sdkRejection) sdkRejection = err
          },
        )
      }
    } catch {
      // Ignore getter throws
    }
  }


  let resolveDone!: (r: CallResult) => void
  let rejectDone!: (err: unknown) => void
  const done = new Promise<CallResult>((res, rej) => {
    resolveDone = res
    rejectDone = rej
  })
  done.catch(() => {}) // avoids Bun's unhandled-rejection noise when a stream is cancelled/never committed

  let resolveStarted!: (r: StreamStartResult) => void
  const started = new Promise<StreamStartResult>((res) => {
    resolveStarted = res
  })
  let startedSettled = false
  const settleStarted = (r: StreamStartResult) => {
    if (startedSettled) return
    startedSettled = true
    resolveStarted(r)
  }

  const encoder = new TextEncoder()
  let fullContent = ""
  let gotAnyContent = false
  let extraOutput = "" // reasoning and tool calls, billed like text
  let usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedTokens: 0, reasoningTokens: 0 }
  let cancelled = false
  let toolIndex = 0 // clients tell parallel tool calls apart by this index
  let gotToolCalls = false  // track if any tool-call chunks were sent
  // Tool calls that are being written. `index` is set once the customer has the start of it.
  const writing = new Map<string, { name: string; live: boolean; text: string; index?: number }>()
  const created = Math.floor(Date.now() / 1000)
  const id = `chatcmpl-${Date.now()}`
  const requestStartedAt = Date.now()
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  const stopHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

const stream = new ReadableStream({
    async start(controller) {
      let abortCause: UpstreamTimeoutError | undefined
      let rejectRace!: (err: unknown) => void
      const racePromise = new Promise<never>((_, rej) => { rejectRace = rej })

      // Each timer is held in a variable so the finally block can clear it
      // deterministically. Using `let` and null-init makes the cleanup
      // idempotent even if start() throws before arming.
      let connectTimer: ReturnType<typeof setTimeout> | null = null
      let firstTokenTimer: ReturnType<typeof setTimeout> | null = null
      let idleTimer: ReturnType<typeof setTimeout> | null = null
      const maxTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
        abortCause = new UpstreamTimeoutError(maxMs, undefined, "timeout:max_duration")
        rejectRace(abortCause)
      }, maxMs)

      // Arm the pre-first-byte timers. Both are cleared on the first valid
      // chunk and never re-armed.
      connectTimer = setTimeout(() => {
        abortCause = new UpstreamTimeoutError(connectMs, undefined, "timeout:connect")
        rejectRace(abortCause)
      }, connectMs)
      firstTokenTimer = setTimeout(() => {
        abortCause = new UpstreamTimeoutError(firstTokenMs, undefined, "timeout:first_token")
        rejectRace(abortCause)
      }, firstTokenMs)

      const armIdleTimer = () => {
        if (idleTimer !== null) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          abortCause = new UpstreamTimeoutError(idleMs, undefined, "timeout:idle")
          rejectRace(abortCause)
        }, idleMs)
      }

      const clearPreFirstByteTimers = () => {
        if (connectTimer !== null) { clearTimeout(connectTimer); connectTimer = null }
        if (firstTokenTimer !== null) { clearTimeout(firstTokenTimer); firstTokenTimer = null }
      }

      const clearAllTimers = () => {
        clearPreFirstByteTimers()
        if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null }
        clearTimeout(maxTimer)
        stopHeartbeat()
      }

      // SSE comment heartbeats keep Azure Container Apps ingress alive
      // (~30s idle timeout) any time the wire goes quiet — not just before
      // the first chunk. Reasoning models can go silent for 20-40s BETWEEN
      // reasoning-delta chunks or between reasoning and the real answer;
      // if we stop heartbeating after the first chunk (old behavior), that
      // silent gap has zero bytes on the wire and Azure's ingress kills the
      // connection with no error the app-level idle timer ever sees. So:
      // this timer runs for the entire stream and only actually emits a
      // heartbeat if nothing real has been sent recently.
      let lastEnqueueAt = Date.now()
      heartbeatTimer = setInterval(() => {
        if (Date.now() - lastEnqueueAt < 15_000) return
        try {
          controller.enqueue(encoder.encode(": heartbeat\n\n"))
          lastEnqueueAt = Date.now()
        } catch {
          stopHeartbeat()
        }
      }, 15_000)

      let sdkFinishReason: string | undefined
      let complete = false // the upstream gave a finish reason
      let failed = false
      let succeeded = false
      const iterator = result.fullStream[Symbol.asyncIterator]()
      try {
        while (true) {
          const { value: chunk, done: isDone } = await Promise.race([
            iterator.next(),
            racePromise
          ])
          if (isDone || cancelled) break

          // First valid chunk? Switch timer regime: clear the pre-first-byte
          // timers, arm the idle timer. The first-token timer firing after
          // we already got a chunk is the most common false positive of the
          // old 30s single-timer design — fix that here.
          const isContentChunk =
            chunk.type === 'text-delta' ||
            chunk.type === 'reasoning-delta' ||
            chunk.type === 'tool-input-start' ||
            chunk.type === 'tool-input-delta' ||
            chunk.type === 'tool-call' ||
            chunk.type === 'tool-result'
          if (isContentChunk) {
            // First content chunk: kill the pre-first-byte budgets
            // (connect + firstToken). Arm (or reset) the idle timer.
            clearPreFirstByteTimers()
            if (idleTimer === null) armIdleTimer()
            else armIdleTimer() // reset
          } else {
            // If we receive any chunk beyond the SDK's local synthetic `start` (e.g. response-metadata),
            // the upstream connection has succeeded. Clear connectTimer so a valid connection is not aborted.
            // firstTokenTimer remains armed to catch any hung model.
            if (chunk.type !== 'start' && connectTimer !== null) {
              clearTimeout(connectTimer)
              connectTimer = null
            }
            if (idleTimer === null) armIdleTimer()
            else armIdleTimer() // reset
          }

          if (chunk.type === 'text-delta') {
            if (!gotAnyContent) {
              gotAnyContent = true
              settleStarted({ ok: true })
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                id, object: "chat.completion.chunk", created, model: modelLabel,
                choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
              })}\n\n`))
            }
            fullContent += chunk.text
            const responseChunk = {
              id, object: "chat.completion.chunk", created, model: modelLabel,
              choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }],
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(responseChunk)}\n\n`))
            lastEnqueueAt = Date.now()
          } else if (chunk.type === 'reasoning-delta') {
            extraOutput += chunk.text
            if (!gotAnyContent) {
              gotAnyContent = true
              settleStarted({ ok: true })
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                id, object: "chat.completion.chunk", created, model: modelLabel,
                choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
              })}\n\n`))
            }
            const responseChunk = {
              id, object: "chat.completion.chunk", created, model: modelLabel,
              choices: [{ index: 0, delta: { reasoning_content: chunk.text }, finish_reason: null }],
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(responseChunk)}\n\n`))
            lastEnqueueAt = Date.now()
          } else if (chunk.type === 'tool-input-start') {
            writing.set(chunk.id, { name: chunk.toolName, live: canStreamArgs(toolNamed(adapted.tools, chunk.toolName)), text: "" })
          } else if (chunk.type === 'tool-input-delta') {
            const item = writing.get(chunk.id)
            if (!item?.live) continue
            item.text += chunk.delta
            const begun = item.text.trimStart()
            // Anything but an object waits for the end, where it is repaired.
            if (begun && !begun.startsWith("{")) item.live = false
            if (!begun || !item.live) continue
            const first = item.index === undefined
            if (first) {
              item.index = toolIndex++
              gotToolCalls = true
              extraOutput += item.name
              if (!gotAnyContent) {
                gotAnyContent = true
                settleStarted({ ok: true })
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                  id, object: "chat.completion.chunk", created, model: modelLabel,
                  choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
                })}\n\n`))
              }
            }
            const text = first ? item.text : chunk.delta
            extraOutput += text
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
              id, object: "chat.completion.chunk", created, model: modelLabel,
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: item.index,
                    ...(first ? { id: chunk.id, type: "function" } : {}),
                    function: { ...(first ? { name: item.name } : {}), arguments: text },
                  }],
                },
                finish_reason: null,
              }],
            })}\n\n`))
            lastEnqueueAt = Date.now()
          } else if (chunk.type === 'tool-call') {
            if (writing.get(chunk.toolCallId)?.index !== undefined) continue // the customer has it already
            if (!gotAnyContent) {
              gotAnyContent = true
              settleStarted({ ok: true })
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                id, object: "chat.completion.chunk", created, model: modelLabel,
                choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
              })}\n\n`))
            }
            gotToolCalls = true
            const rawArgs = (chunk as any).args ?? (chunk as any).input
            const args = normalizeToolArgs(rawArgs, toolNamed(adapted.tools, chunk.toolName))
            extraOutput += chunk.toolName + args
            const responseChunk = {
              id, object: "chat.completion.chunk", created, model: modelLabel,
              choices: [{
                index: 0,

                delta: {
                  tool_calls: [{
                    index: toolIndex++,
                    id: chunk.toolCallId,
                    type: "function",
                    function: {
                      name: chunk.toolName,
                      arguments: args
                    }
                  }]
                },
                finish_reason: null
              }],
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(responseChunk)}\n\n`))
            lastEnqueueAt = Date.now()
          } else if (chunk.type === 'finish-step') {
            usage = {
              inputTokens: chunk.usage.inputTokens ?? 0,
              outputTokens: chunk.usage.outputTokens ?? 0,
              totalTokens: chunk.usage.totalTokens ?? 0,
              cachedTokens: chunk.usage.inputTokenDetails?.cacheReadTokens ?? 0,
              reasoningTokens: chunk.usage.outputTokenDetails?.reasoningTokens ?? 0,
            }
            sdkFinishReason = chunk.finishReason
            complete = chunk.rawFinishReason != null
          } else if (chunk.type === 'error') {
            sdkRejection = (chunk as any).error
            failed = true
            break
          }
        }
        if (cancelled) return

        if (!gotAnyContent) {
          // Pick the most informative error in priority order:
          //   1. SDK rejection (carries APICallError with statusCode —
          //      the upstream's real status from a JSON error body
          //      disguised as an SSE stream)
          //   2. abortCause (one of our four timers fired)
          //   3. NoOutputError (stream completed cleanly, produced nothing)
          // Without #1, every Cloudflare-edge 429/503 would be mis-tagged
          // as no_output in the ledger and the classifier would never see
          // the real status.
          const err = sdkRejection ?? abortCause ?? new NoOutputError()
          settleStarted({ ok: false, error: err })
          controller.error(err)
          rejectDone(err)
          return
        }

        if (failed) throw sdkRejection ?? new TruncatedStreamError()
        if (!complete) throw new TruncatedStreamError()

        const finishReason = toOpenAIFinishReason(sdkFinishReason, gotToolCalls)
        const finalChunk = {
          id, object: "chat.completion.chunk", created, model: modelLabel,
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
          usage: {
            prompt_tokens: usage.inputTokens ?? 0,
            completion_tokens: usage.outputTokens ?? 0,
            total_tokens: usage.totalTokens ?? 0,
            prompt_tokens_details: { cached_tokens: usage.cachedTokens },
            completion_tokens_details: { reasoning_tokens: usage.reasoningTokens },
          },
        }
        succeeded = true
        // Before the last chunk: once the client sees the end, its stream slot
        // is free and its bill is on the way.
        resolveDone({
          content: fullContent,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: usage.cachedTokens,
        })
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(finalChunk)}\n\n`))
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      } catch (err: unknown) {
        iterator.return?.()
        // Same priority as the !gotAnyContent branch: SDK rejection
        // (e.g. APICallError with statusCode) > our own timeout > original
        // thrown error.
        const finalErr = sdkRejection ?? abortCause ?? err
        rejectDone(finalErr)
        if (cancelled || succeeded) return
        if (!gotAnyContent) {
          settleStarted({ ok: false, error: finalErr as Error })
          controller.error(finalErr)
          return
        }
        // The client already holds part of the answer. Say that it is cut, in
        // the stream itself: a dropped connection looks like an end to many
        // clients, and a normal end would be a lie.
        const event = {
          error: {
            message: "The answer was interrupted before it was complete. Only the part you received is billed. Please retry.",
            type: "upstream_error",
            code: "stream_interrupted",
          },
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`))
        controller.close()
      } finally {
        clearAllTimers()
        // Every exit but a complete answer leaves an upstream call to stop.
        if (!succeeded) abortController.abort()
        iterator.return?.()
      }
    },
    cancel() {
      cancelled = true
      stopHeartbeat()
      // Abort the upstream request immediately so the provider stops
      // streaming AND we don't keep its slot occupied (and burn tokens)
      // for a client that has already disconnected. Without this, the
      // underlying fetch would only be torn down when the maxTimer
      // eventually fires (up to 10 minutes later by default). The local
      // settleStarted/rejectDone calls settle the consumer-facing
      // promises; abortController propagates the cancel to the SDK's
      // in-flight request via the signal we passed to streamText.
      try { abortController.abort() } catch { /* already aborted */ }
      settleStarted({ ok: false, error: new Error("stream cancelled by client") })
      rejectDone(new Error("stream cancelled by client"))
    },
  })

  // Surface the request start time via a tag on the response so gateway.ts
  // can compute accurate per-attempt elapsed time without an extra clock
  // read. Useful for the per-attempt log line in gateway.ts.
  ;(stream as any)._zenStartedAt = requestStartedAt

  return {
    response: new Response(stream, { headers: SSE_HEADERS }),
    started,
    done,
    progress: () => ({ output: fullContent + extraOutput, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedTokens: usage.cachedTokens }),
  }
}