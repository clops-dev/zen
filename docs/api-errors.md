# API errors

Every error of `/v1/chat/completions` and of the other `/v1` endpoints that take an API key is plain JSON in the OpenAI shape, also when the request asked for a stream. Clients must branch on `code`. `message` is for people and may change.

```json
{
  "error": {
    "message": "Your free trial is finished. Add credits to continue.",
    "type": "billing_error",
    "code": "trial_finished",
    "param": null,
    "top_up_url": "https://example.com/nezcode/app/credits"
  }
}
```

| Situation | Status | Code | Extra fields | What a client should do |
|---|---|---|---|---|
| Missing, invalid or revoked key | 401 | `invalid_api_key` | | Ask the user to log in again |
| Balance used up, never paid | 402 | `trial_finished` | `top_up_url` | Show the link. Do not retry |
| Balance used up, paying customer | 402 | `insufficient_credits` | `top_up_url` | Show the link. Do not retry |
| Email not verified | 403 | `email_not_verified` | `verify_url` | Show the link. Do not retry |
| Credits frozen by a security check | 403 | `credits_frozen` | | Show the message |
| Too many requests | 429 | `rate_limited` | `retry_after`, `limit_reason` | Wait `Retry-After` seconds, then retry |
| No model answered | 503 | `upstream_unavailable` | `retry_after` | Wait `Retry-After` seconds, then retry |
| Account could not be checked | 503 | `account_unavailable` | `retry_after` | Retry. The key is not to blame |
| Conversation really too long | 413 | `context_length_exceeded` | `suggested_action`, `required_tokens`, `largest_context_window` | Compact the conversation |
| Body is not valid | 400 | `invalid_payload` | `details` | Fix the request |
| Picture sent as a link, or not a picture | 400 | `invalid_image` | | Send the picture as a base64 data URL |
| Unknown model | 404 | `model_not_found` | | Use `nezcode/auto` |
| Model chosen on the free plan | 403 | `plan_required` | `top_up_url` | Use `nezcode/auto`, or show the link. Do not retry |
| The model the customer chose is down | 503 | `model_unavailable` | `retry_after` | Retry, or offer `nezcode/auto`. Never another model without a word |
| Tools or images not supported | 400 | `unsupported_capability` | `missing_capabilities` | Remove them, or change the model |
| The provider rejected the request | 400 or 422 | `upstream_rejected_request` | `classification` | Fix the request |
| Body larger than the limit | 413 | `request_too_large` | `limit_bytes` | Send fewer or smaller images |
| Not offered (`/v1/embeddings`) | 501 | `not_implemented` | | Do not call it |
| Unknown path | 404 | `not_found` | | |
| Fault in the gateway | 500 | `internal_error` | | Retry once |

Rules:

- A 402 always has `top_up_url`. The message for someone who never paid contains no amount.
- 429 and 503 always have a `Retry-After` header, in seconds.
- `limit_reason` is one of `requests_per_minute`, `ip_requests_per_minute`, `tokens_per_minute`, `concurrent_streams`, `credits_reserved`.
- An outage is never a 413. If a model large enough exists but is down, the answer is 503.
- Administrators also get `failover_chain`, `hint` and `last_failure` with 503 and `upstream_rejected_request`. Customers do not.

## Errors after a stream has started

The status is already 200 by then. The stream ends with an error event, then `[DONE]`. The part received is billed.

```
data: {"error":{"message":"...","type":"upstream_error","code":"stream_interrupted"}}

data: [DONE]
```

## Login endpoints

`/v1/auth/*` predates this contract. Its errors are `{"error": "<code>", "message": "..."}`. Its 429 answers also carry `"code": "rate_limited"` and `Retry-After`. Device login follows RFC 8628: see [device-login.md](device-login.md).

The tests are in `test/gateway/errors.test.ts`.
