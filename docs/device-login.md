# Device login

How the CLI and the extension log in. The contract is frozen: fields may be added, never renamed or removed. It follows RFC 8628, with two differences noted below. Every answer has a fixture in `docs/fixtures/device-login/`, and `test/gateway/device-login.test.ts` checks the running gateway against them.

## Flow

1. `POST /v1/auth/device/start`, without a body.
2. Show `verification_uri` and `user_code`. Open `verification_uri_complete` in the browser: it carries the code, never the `device_code`.
3. Wait `interval` seconds, then `GET /v1/auth/device/poll?device_code=...`. Repeat until an answer ends the login. `POST` with `{"device_code": "..."}` works too.
4. Store `api_key`. It is given once.

`device_code` is a secret of the client. Do not print it, log it or put it in a link.

## Start

| Field | Meaning |
|---|---|
| `device_code` | Secret used to poll |
| `user_code` | Code shown to the person, `XXXX-XXXX` |
| `verification_uri` | Page where the person types the code |
| `verification_uri_complete` | The same page with the code filled in |
| `expires_in` | Lifetime of the request in seconds, 600 |
| `interval` | Seconds to wait between polls, 5 |

Fixture: `start.json`.

## Poll

| Answer | HTTP | `error` | `status` | What the client does | Fixture |
|---|---|---|---|---|---|
| Waiting for the person | 200 | `authorization_pending` | `pending` | Wait `interval` seconds and poll again | `poll-pending.json` |
| Polled too early | 400 | `slow_down` | `slow_down` | Use the new `interval` from now on | `poll-slow-down.json` |
| Approved | 200 | | `approved` | Store `api_key`, stop | `poll-approved.json` |
| Refused in the browser | 400 | `access_denied` | `denied` | Say so, stop | `poll-denied.json` |
| Expired or unknown code | 400 | `expired_token` | `expired` | Offer to start again, stop | `poll-expired.json` |
| Key already given | 410 | `expired_token` | `already_claimed` | Stop | `poll-already-claimed.json` |
| No `device_code` sent | 400 | `invalid_request` | | Fix the client | `poll-invalid.json` |

Differences from RFC 8628: a pending answer is HTTP 200, and an approved answer carries `api_key` in place of `access_token`. Branch on `error` and `status`, not on the HTTP code.

`slow_down` adds 5 seconds for each poll that came too early, up to 30 seconds. It applies only while waiting: an approval or a refusal is always given at once.

Both endpoints can answer 429 with `Retry-After` and `"error": "rate_limited"` (`start-rate-limited.json`). Wait, then continue the same login.

A network error or a 5xx while polling does not end the login. Keep polling until `expires_in` has passed.

## After login

Send the key as `Authorization: Bearer <api_key>`. Errors follow [api-errors.md](api-errors.md).

`GET /v1/account` returns what a client may show. Fixtures: `account-trial.json`, `account-paid.json`.

| `state` | `label` | `balance` |
|---|---|---|
| `trial_active` | Trial active | `null` |
| `trial_finished` | Trial finished | `null` |
| `active` | Active | `{ "dt", "usd" }` |
| `out_of_credits` | Out of credits | `{ "dt", "usd" }` |

Someone who never paid gets no amount: no `balance` and no `cost_dt`. `email_verified: false` means that chat requests answer `email_not_verified`.

`POST /v1/auth/logout-key` revokes the key that sends the request (`logout-key.json`). After it the key gets 401 `invalid_api_key`.
