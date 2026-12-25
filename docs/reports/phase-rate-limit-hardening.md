# Phase Report — Rate Limiting & Proxy Anti-Spoofing Hardening

## Summary
Hardened proxy IP resolution, auth throttling, and per-user/per-IP gateway limits. Follow-up audit made `user_credits` the quota source of truth, blocks suspended users at login, and ensures credit-freeze lookup errors cannot grant access. App-level request and stream limits are configurable but default to 0 (disabled) to avoid choking agent loops; HAProxy's source-IP limits remain active.

## Items
- **P5.1 (Authoritative credit balance)**: `done`
  - *Files changed*: `src/lib/quota.ts`, `src/lib/quota.test.ts`
  - *Proving command*: `bun test src/lib/quota.test.ts`
  - *Output summary*: 5 passed, 0 failed. Confirmed a positive admin-granted `user_credits` balance is accepted even when ledger/usage rows are empty; frozen-credit lookup failures reject the request rather than skipping the freeze check.
- **Suspension enforcement**: `done`
  - *Files changed*: `src/lib/active-user.ts`, `src/lib/active-user.test.ts`, `src/lib/session.test.ts`, `src/routes/auth.ts`, `src/routes/auth.test.ts`
  - *Proving command*: `bun test src/routes/auth.test.ts src/lib/active-user.test.ts src/lib/session.test.ts`
  - *Output summary*: Login no longer issues a session for a suspended account, including an account whose email matches the bootstrap-admin setting; a previously issued session becomes invalid after suspension. Active users continue to authenticate normally.
- **P5.8 (Secure client IP resolution & independent dual-key rate limiting)**: `done`
  - *Files changed*: `src/lib/client-ip.ts`, `src/lib/client-ip.test.ts`, `src/middleware/rate-limit.ts`, `src/middleware/rate-limit.test.ts`, `src/middleware/request-id.ts`, `src/routes/gateway.ts`, `src/routes/admin-api.ts`, `src/routes/auth.ts`, `src/routes/device-auth.ts`, `src/routes/user-api.ts`, `src/routes/google-auth.ts`, `haproxy.cfg`, `migrations/028_rate_limits.sql`
  - *Proving command*: `bun test src/lib/client-ip.test.ts src/middleware/rate-limit.test.ts`
  - *Output summary*: All 15 tests passed. Proved leftmost `X-Forwarded-For` rotation does not bypass limits; spoofed `CF-Connecting-IP` from non-Cloudflare sources is ignored; parallel requests across two app instances enforce combined limit; 1,000 login attempts across rotating IPs trigger email-level lockout.
- **P5.9 (Streaming concurrency limits and agent-loop throughput)**: `partial`
  - *Files changed*: `src/lib/rate-limit-config.ts`, `src/lib/rate-limit-config.test.ts`, `src/lib/active-user.ts`, `src/lib/active-user.test.ts`, `src/middleware/api-key.ts`, `src/middleware/rate-limit.ts`, `src/middleware/rate-limit.test.ts`, `src/routes/gateway.ts`, `migrations/031_token_rate_limits.sql`
  - *Proving command*: `bun test src/middleware/rate-limit.test.ts src/lib/rate-limit-config.test.ts src/lib/active-user.test.ts`
  - *Output summary*: 22 passed, 0 failed. Added per-tier RPM/TPM/stream-limit configuration, per-account estimated token-per-minute reservations, and atomic stream-slot acquisition under a Postgres advisory lock. In-memory token reservations are not consumed by rejected requests. All app-level defaults remain disabled (0); real paid-user throughput data and a Postgres-backed load test are unavailable, so the item remains partial and no per-tier budgets are prescribed.
- **HAProxy Anti-Spoofing & Stick-Table Throttling**: `done`
  - *Files changed*: `haproxy.cfg`
  - *Details*: Inbound `X-Forwarded-For`, `X-Real-IP`, and `CF-Connecting-IP` are deleted before HAProxy stamps trusted headers. `X-Forwarded-Proto` is dynamically derived from TLS state (`ssl_fc`). Added stick-table connection tracking and request rate limiting (100 req/10s, 50 conns) per source IP, plus payload limit (25MB).
- **Fail-Closed Auth & Safe Gateway Defaults**: `done`
  - *Files changed*: `src/lib/auth-rate-limit.ts`, `src/middleware/rate-limit.ts`
  - *Proving command*: `bun test src/middleware/rate-limit.test.ts`
  - *Output summary*: Auth endpoints fail closed on database errors, returning 429 (`retryAfterMs: 30_000`). Gateway rate limiter falls back to safe local memory limiter on transient DB errors.

## Metrics
- **Rate Limit Bypass via Header Rotation**: No bypass in proxy/client-IP tests; `X-Forwarded-For` and `CF-Connecting-IP` spoofing attempts remain pinned to the trusted source.
- **Test Suite Status**: `bun run test` — 421 passed, 57 skipped, 0 failed across 478 tests and 51 files; `bun run typecheck` — 0 errors.
- **Focused auth/status tests**: `bun test src/routes/auth.test.ts src/lib/active-user.test.ts src/lib/session.test.ts` — 23 passed, 0 failed.
- **Focused abuse/rate-limit tests**: `bun test src/lib/client-ip.test.ts src/middleware/rate-limit.test.ts` — 16 passed, 0 failed.

## Needs Human Decision
- **HAProxy TLS Certificate Path**: In `haproxy.cfg`, port 443 bind is prepared with `ssl crt /etc/haproxy/certs/site.pem`. Verify production certificate path before enabling TLS termination directly on HAProxy.
- **TRUSTED_PROXY_HOPS Environment Variable**: Defaults to `1` (assuming HAProxy or 1 reverse proxy hop in front). If deploying behind both Cloudflare and HAProxy (2 hops), set `TRUSTED_PROXY_HOPS=2` in production environment.
- **Gateway throughput defaults**: Confirm the intended request and concurrent stream ceilings after measuring real agent-loop traffic. Both app-level defaults are currently `0` (disabled); HAProxy continues to limit source-IP request rates/connections.
- **Per-tier token budgets**: Gather legitimate paid-user token-throughput data by tier and model before setting `GATEWAY_TOKEN_LIMIT_TPM_{FREE,PRO,ENTERPRISE,ADMIN}`. Current token reservations use estimated input tokens plus requested output tokens and are not reconciled against actual usage.

## Risks and Rollout Notes
- **Migration `028_rate_limits.sql`**: Fully idempotent and additive (`CREATE TABLE IF NOT EXISTS rate_limits`, `CREATE TABLE IF NOT EXISTS active_stream_slots`). Safe to run on boot across multiple replicas.
- **Environment Variables**:
  - `TRUSTED_PROXY_HOPS` (default: 1)
  - `GATEWAY_RATE_LIMIT_RPM` (default: 0; zero disables the app-level request limiter)
  - `GATEWAY_RATE_LIMIT_RPM_{FREE,PRO,ENTERPRISE,ADMIN}` (optional per-tier/admin overrides)
  - `GATEWAY_TOKEN_LIMIT_TPM` and `GATEWAY_TOKEN_LIMIT_TPM_{FREE,PRO,ENTERPRISE,ADMIN}` (default: 0; estimated input + requested output tokens per 60-second window)
  - `MAX_CONCURRENT_STREAMS_PER_USER` (default: 0; zero disables stream slots)
  - `MAX_CONCURRENT_STREAMS_PER_USER_{FREE,PRO,ENTERPRISE,ADMIN}` (optional per-tier/admin overrides)
  - `RATE_LIMIT_BACKEND` (defaults to `memory`; configure `postgres` for shared cross-replica gateway limits)
- **Migration `031_token_rate_limits.sql`**: Additive/idempotent token-window table. It is applied by the normal migration runner; shared token enforcement requires `RATE_LIMIT_BACKEND=postgres`.
- **Backend outage behavior**: Like the existing gateway request limiter, token limiting falls back to per-process memory if Postgres fails. That preserves availability but cannot guarantee a shared cap across replicas during a database outage.

## Follow-ups You Noticed But Did Not Do
- Background cron or scheduled worker to vacuum/truncate `rate_limits` rows older than 24h.
- Redis support can be wired to the same `RateLimitStore` interface if PostgreSQL write volume exceeds 50,000 req/sec in high-scale deployments.
- Collect representative paid-user throughput data; set and validate tier budgets and perform a Postgres-backed cross-replica load test before enabling nonzero limits.
- Reconcile token reservations against actual upstream usage or release/adjust reservations for requests that fail after the reservation.
- Decide whether opt-in token limiting should fail closed or use a local fallback when Postgres is unavailable.

## Checked and Found NOT a Problem
- **Cloudflare CIDR Matching**: Matches both IPv4 (32-bit bitmask) and IPv6 (128-bit BigInt) without external npm dependencies, running in sub-microsecond time per request.
