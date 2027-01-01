# Routing

Each chat request is routed in this order:

1. A conversation key is derived from `x-session-id`; when absent it is a SHA-256 hash of API-key id, normalized system prompt, and first user message.
2. The local `ConversationAffinityStore` is checked. A healthy pinned model that meets the request's context and capability requirements wins.
3. Agent traffic (a `tools` request, tool result, or assistant `tool_calls`) uses `AGENT_TIER`; other requests classify the last user message.
4. Candidates are filtered for provider/model health, tools, vision, JSON mode, and usable context.
5. The highest `quality_score` wins; equally scored candidates share the conversations by weight.
6. Before first output, failed candidates are recorded in the failover chain and another candidate is tried, subject to `MAX_FALLBACK_ATTEMPTS` and `REQUEST_DEADLINE_MS`.

The conversation key is the session id (`x-session-id`, or `x-session-affinity` from the NezCode apps) together with the customer, the requested model and whether the request is agent work. The pin itself is kept in the memory of one process for an hour. Among models of equal quality the choice is made from the conversation key, not at random, so several processes choose the same model without sharing anything. Only a conversation that had to move to another model after a failure can differ between processes, until the failed model is healthy again.

One process uses one processor core and writes about 250 to 300 answers at a time comfortably. Run more processes behind HAProxy for more.

## Client-visible headers

- `x-zen-model`: for an administrator the selected provider/model label, for a customer the name that was requested. The `model` field of an answer follows the same rule.
- `x-nezcode-vision`: `1` when the model that answers can see pictures, otherwise `0`. The extension sends screenshots only after a `1`. If no model that sees is available, an agent request is answered without its pictures.
- `x-zen-model-switched: true`: a prior conversation pin could not serve the request and a new model was pinned.
- `x-zen-model-substituted: true`: an explicit non-alias model request fell back after it could not be served.
- `x-zen-model-requested`: the explicit requested model when substitution occurs.

## Configuration

- `AGENT_TIER` (`complex` by default): tier for agent/tool traffic.
- `REQUEST_DEADLINE_MS` (`60000`): total pre-first-token deadline across fallback attempts. Each attempt is capped to the remaining budget.
- `MAX_FALLBACK_ATTEMPTS` (`4`): maximum candidates attempted before first output.
- `SHADOW_ROUTE_SAMPLE_RATE` (`0`): reserved for future shadow evaluation; no duplicate calls are made in this phase.
- `DETERMINISTIC_ROUTING=1`: test-only deterministic choice among equal-quality candidates.

Model aliases are stored in `model_aliases`: `nezcode/auto`, `nezcode/fast`, `nezcode/smart`, and `nezcode/reasoning`. Beta clients still send the same names with `zen/`: `modelName` in `src/lib/brand.ts` translates them, and no list shows them. To change a target, edit the `nezcode/` row. Model metadata includes quality score, FIM support, tokenizer, and max output capacity. Token counts are estimates: `o200k` and `cl100k` use local tokenizers; Anthropic/Gemini use a 1.15 multiplier and `approx` uses 1.25.

## Models that customers choose

`models.customer_visible` is off by default. An administrator turns it on with "Paying customers can choose this model" on the Models page. `GET /v1/models` then lists the model as `nezcode/<row id>` with its display label, `provider` (the part of the model id before `/`, never the supplier), `selectable: true` and `locked`. The answer also has `plan`: `paid` after a completed purchase or with an active paid subscription, otherwise `free`.

The list only informs. `POST /v1/chat/completions` checks each request in the database: an unknown, hidden or disabled model is a 404 `model_not_found`, and any model but `nezcode/auto` is a 403 `plan_required` on the free plan. This includes `nezcode/fast`, `nezcode/smart` and `nezcode/reasoning`. A chosen model never falls back to another one: when it is down, the answer is 503 `model_unavailable`.
