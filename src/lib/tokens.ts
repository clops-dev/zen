import { countTokens as countCl100k, ALL_SPECIAL_TOKENS as ALL_CL100K } from "gpt-tokenizer/encoding/cl100k_base"
import { countTokens as countO200k, ALL_SPECIAL_TOKENS as ALL_O200K } from "gpt-tokenizer/encoding/o200k_base"

const PER_MESSAGE_OVERHEAD = 4 // per OpenAI's published chat-format token rules: role\n + \n
const PER_REQUEST_OVERHEAD = 2 // leading assistant priming

const COUNT_OPTIONS_CL100K = { allowedSpecial: "all" as typeof ALL_CL100K }
const COUNT_OPTIONS_O200K = { allowedSpecial: "all" as typeof ALL_O200K }

/** Upper range of what current vision models charge for one image. */
const TOKENS_PER_IMAGE = 1500

/** An agent sends its whole conversation again at every step. Counting is slow and blocks every
 * other customer, so the counts of long texts are remembered, by hash: no text is kept. */
const KNOWN_MAX = 50_000
const known = new Map<string, number>()

function remembered(count: (text: string, options: any) => number, name: string) {
  return (text: string, options: any): number => {
    if (text.length < 200) return count(text, options)
    const key = `${name}:${text.length}:${Bun.hash(text)}`
    const total = known.get(key) ?? count(text, options)
    known.delete(key)
    known.set(key, total)
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!)
    return total
  }
}
const cl100k = remembered(countCl100k as any, "cl100k")
const o200k = remembered(countO200k as any, "o200k")

export type TokenizerType = "o200k" | "cl100k" | "anthropic" | "gemini" | "approx"

export interface TokenCountInput {
  /** Pre-normalized system prompt (concatenated from system messages), or the
   * raw array of content blocks if you want the counter to flatten it. */
  system?: string | ReadonlyArray<unknown>
  /** Non-system messages, as received from the client (role + content).
   * Tool messages and tool-call deltas are flattened to their textual form
   * here — we only need an upper bound, not a byte-exact reconstruction. */
  messages: ReadonlyArray<{ role: string; content: unknown }>
  /** OpenAI-style tool definitions. Serialized to JSON and added to the
   * count — the provider will re-serialize these too, so the JSON form
   * matches what the model actually sees modulo whitespace. */
  tools?: ReadonlyArray<unknown>
  /** P3.12: Model tokenizer type for accurate counting. Defaults to cl100k. */
  tokenizer?: TokenizerType | string | null
}

/** Conservative token-count estimate of what an OpenAI-style chat completion
 * request will cost on the input side.
 * - Uses o200k_base for newer OpenAI models (gpt-4o, etc.)
 * - Uses cl100k_base for gpt-3.5/gpt-4 models
 * - For Anthropic and Gemini, applies a conservative 1.15x multiplier
 * - For approx, applies a conservative 1.25x multiplier
 * Returns an upper-bound estimate, not an exact count. */
export function countInputTokens(input: TokenCountInput): number {
  const normTokenizer = (input.tokenizer?.toLowerCase() ?? "cl100k") as TokenizerType
  const isO200k = normTokenizer === "o200k" || normTokenizer.includes("o200k")
  const counter = isO200k ? o200k : cl100k
  const options = isO200k ? COUNT_OPTIONS_O200K : COUNT_OPTIONS_CL100K

  let total = PER_REQUEST_OVERHEAD
  for (const m of input.messages) {
    total += PER_MESSAGE_OVERHEAD
    total += counter(serializeMessageContent(m), options as any)
  }
  if (input.system) {
    total += PER_MESSAGE_OVERHEAD
    total += counter(flattenSystem(input.system), options as any)
  }
  if (input.tools && input.tools.length > 0) {
    // Provider serializes tools as a JSON array; match that and add a small
    // wrapper overhead. We don't try to be exact — only an upper bound.
    total += counter(JSON.stringify(input.tools), options as any) + 8
  }

  // P3.12: Apply documented conservative multiplier for non-OpenAI models
  let multiplier = 1.0
  if (normTokenizer === "anthropic" || normTokenizer === "gemini") {
    multiplier = 1.15 // 15% conservative margin for Claude / Gemini tokenization
  } else if (normTokenizer === "approx" || (!isO200k && normTokenizer !== "cl100k")) {
    multiplier = 1.25 // 25% conservative margin for generic/approx models
  }

  return Math.ceil(total * multiplier)
}

function flattenSystem(system: string | ReadonlyArray<unknown>): string {
  if (typeof system === "string") return system
  if (Array.isArray(system)) {
    return system
      .map((p: any) => (typeof p === "object" && p && "text" in p ? String(p.text) : ""))
      .join("")
  }
  return ""
}

function serializeMessageContent(m: { role: string; content: unknown }): string {
  const role = m.role || "user"
  if (typeof m.content === "string") return `${role}: ${m.content}`
  // Array content (e.g. multimodal parts) — flatten text parts; ignore the
  // rest with a placeholder. We're estimating, not reconstructing.
  if (Array.isArray(m.content)) {
    const text = m.content
      .map((p: any) => (typeof p === "object" && p && "text" in p ? String(p.text) : ""))
      .join("")
    return `${role}: ${text}`
  }
  // tool calls / tool results — best-effort string form
  return `${role}: ${JSON.stringify(m.content)}`
}

/** Input tokens of a chat request as the client sent it. System messages count
 * once, and tool calls and images, which `countInputTokens` skips, are
 * included. Used to choose a model, to reserve credits and to bill when the
 * upstream reports no usage. */
export function estimateRequestTokens(messages: ReadonlyArray<any>, tools?: ReadonlyArray<unknown>): number {
  let images = 0
  const flat = messages.map((m) => {
    const parts = Array.isArray(m.content) ? m.content : []
    images += parts.filter((p: any) => p?.type === "image_url").length
    const text = typeof m.content === "string"
      ? m.content
      : parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("")
    return { role: m.role, content: m.tool_calls ? text + JSON.stringify(m.tool_calls) : text }
  })
  return countInputTokens({ messages: flat, tools }) + images * TOKENS_PER_IMAGE
}

/** Estimated output tokens of `text`, at least 1 for a non-empty text. */
export function countOutputTokens(text: string): number {
  return text ? Math.max(1, countCl100k(text, COUNT_OPTIONS_CL100K as any)) : 0
}

/** Reserve needed to leave room for the model's response on top of input.
 * Used together with `countInputTokens` to decide if a model can fit a
 * request. Uses the larger of: 20% of the context window, or 2048 tokens. */
export function defaultReserveFor(contextWindow: number): number {
  return Math.max(2048, Math.min(8192, Math.floor(contextWindow * 0.2)))
}