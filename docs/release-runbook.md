# Release runbook

One Ubuntu 22.04 server. Caddy receives HTTPS and passes requests to the gateway, both in Docker. The PostgreSQL database is outside (Neon or another host).

Replace `nezcode.example.com` with the real domain everywhere. Every command runs in the folder of the repository on the server, `/opt/zen-gateway` below.

## 1. Settings

Two files, on the server only, readable by their owner only, never in git.

`.env.deploy`

| Name | Meaning |
|---|---|
| `SITE_ADDRESS` | The domain, for example `nezcode.example.com`. Caddy gets its certificate. |
| `IMAGE` | The image in service. `start.sh` writes it. |

`.env.production`, copied from `.env.example`. Put a value that contains `$`, `#` or a space between single quotes.

| Name | Meaning | Required |
|---|---|---|
| `DATABASE_URL` | PostgreSQL address, with `?sslmode=require` | yes |
| `SESSION_SECRET` | Signs sessions. 32 characters or more. `openssl rand -hex 32` | yes |
| `PROVIDER_KEY_SECRET` | Encrypts provider keys in the database. 32 characters or more, not the same as `SESSION_SECRET`. If it is lost, enter the provider keys again. | yes |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The admin account. The password (8 characters or more, use 20) is applied at every start. | yes |
| `APP_URL`, `WEB_URL` | `https://nezcode.example.com`. Links in emails use it. The gateway refuses to start with an `http`, local or private address. | yes |
| `RESEND_API_KEY`, `MAIL_FROM` | Emails. `MAIL_FROM` looks like `NezCode <no-reply@nezcode.example.com>`, on a domain verified in Resend. Without them nobody can verify an account. | yes, to accept customers |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Google login. The callback is `https://nezcode.example.com/auth/google/callback`. | no |
| `METRICS_BEARER_TOKEN` | Opens `/metrics`. Without it `/metrics` answers 404. | no |
| `ALERT_EMAIL` | Receives the alerts. Default: `ADMIN_EMAIL` | no |
| `ALERT_HOURLY_USD`, `ALERT_DAILY_USD` | Spending that triggers an alert. Default 5 and 25 | no |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile. Leave it out: the sign-up page has no Turnstile box yet. | no |
| `ABUSE_SALT` | Hashes the addresses kept against abuse. Any long random text. | no |
| `ADMIN_MFA_REQUIRED` | Second factor for the admin panel. Default `true`, keep it | no |
| `HIBP_ENABLED`, `MIN_PASSWORD_LENGTH` | Check of leaked passwords, and shortest password | no |
| `GATEWAY_RATE_LIMIT_RPM`, `_FREE`, `_PRO`, `_ADMIN`, `GATEWAY_RATE_LIMIT_IP_RPM` | Requests per minute. Default 600 per customer, and no limit per address | no |
| `DB_PREPARE` | `true` halves the trips to the database behind a pooler that keeps prepared statements (Neon does). Direct addresses already do it. Set it back to `false` if the logs say `prepared statement does not exist` | no, recommended with Neon |
| `ROUTE_CACHE_MS` | How long models, routes and owners of keys stay in memory. Default 5000 | no |
| `RETENTION_DAYS` | Deletes requests, audit logs and closed credit holds older than this. Not set: nothing is deleted. Payments and credits are always kept | no |
| `RATE_LIMIT_BACKEND` | `memory` for one server. `postgres` when several share the database | no |
| `MAX_CONCURRENT_STREAMS_PER_USER` | Answers at the same time for one customer. Default 32 | no |
| `MAX_CHAT_BODY_BYTES` | Largest chat request. Default 25 MB. `Caddyfile` stops at 30 MB | no |
| `REQUEST_DEADLINE_MS` | Limit of an answer without streaming. Default 60000 | no |
| `UPSTREAM_FIRST_TOKEN_TIMEOUT_MS` | Wait for the first word of a stream. Default 180000 | no |
| `UPSTREAM_IDLE_TIMEOUT_MS_STREAMING` | Longest silence inside a stream. Default 120000 | no |
| `UPSTREAM_MAX_STREAM_DURATION_MS` | Longest stream. Default 600000 | no |
| `LOG_LEVEL` | `info` by default | no |

`docker-compose.prod.yml` sets `NODE_ENV`, `PORT`, `TRUSTED_PROXY_HOPS` and `SHUTDOWN_DRAIN_MS`. Never set `ZEN_TRACE_DIR` in production: it records conversations.

## 2. First installation

1. DNS: an `A` record from the domain to the server. If it is at Cloudflare, choose "DNS only": its proxy cuts answers that stay silent for about 100 seconds.
2. On the server:

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"      # then log out and in again
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443 && sudo ufw enable
sudo mkdir -p /opt/zen-gateway && sudo chown "$USER" /opt/zen-gateway
git clone <address of the repository> /opt/zen-gateway && cd /opt/zen-gateway
git checkout release/1.0
cp .env.example .env.production && chmod 600 .env.production
nano .env.production
echo 'SITE_ADDRESS=nezcode.example.com' > .env.deploy && chmod 600 .env.deploy
```

3. In every new shell, a short name for the long command:

```bash
cd /opt/zen-gateway
alias zen='docker compose --env-file .env.deploy -f docker-compose.prod.yml'
```

4. Test the image, then start:

```bash
scripts/docker-smoke.sh
./start.sh
```

The gateway creates its tables at the first start. If it refuses to start, `zen logs gateway` gives the reason in one sentence.

5. In the admin panel, `https://nezcode.example.com/admin2`: set up the second factor, add the provider and its key, enable the paid models with their prices and give each tier a model. Then run the audit of section 7.
6. In Payments, write the payment instructions. Sales stay closed until then.

## 3. Check

```bash
curl -fsS https://nezcode.example.com/livez     # the program runs
curl -fsS https://nezcode.example.com/readyz    # and it reaches the database
curl -fsS https://nezcode.example.com/version   # which version
curl -s -o /dev/null -w '%{http_code}\n' https://nezcode.example.com/metrics   # 404
```

Then once by hand: sign up with a real address, verify it, log in from the CLI, send a message, ask for a password reset.

A long answer must arrive word by word. With an API key in `ZEN_KEY`:

```bash
curl -N https://nezcode.example.com/v1/chat/completions -H "Authorization: Bearer $ZEN_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"nezcode/auto","stream":true,"messages":[{"role":"user","content":"Count to 300 in words."}]}'
```

If you use another proxy, it needs the same three things as `Caddyfile`: no buffering, at least 180 seconds of silence allowed, bodies of 30 MB.

## 4. New version

```bash
zen run --rm db-tools scripts/db-backup.sh backups
git pull --ff-only
./start.sh
```

`start.sh` builds the image, replaces the old one and waits for `/readyz`. Answers in progress have 25 seconds to finish. New requests wait up to 20 seconds at Caddy.

## 5. Rollback

```bash
docker images zen-gateway                       # the versions on this server
sed -i '/^IMAGE=/d' .env.deploy && echo 'IMAGE=zen-gateway:<previous>' >> .env.deploy
zen up -d
curl -fsS http://127.0.0.1:8787/readyz
```

Do not undo migrations: from version 1.0 on they only add things, and the previous version works with them. Restore a backup only if data was destroyed, because it loses everything since that backup.

## 6. Backup and restore

`db-tools` uses PostgreSQL 17. If `zen run --rm db-tools -c 'psql "$DATABASE_URL" -tAc "show server_version"'` shows a higher major version, change its image. With Neon, `DATABASE_URL` must be the direct address, without `-pooler`, for backups.

Every night, with `crontab -e`:

```cron
15 2 * * * cd /opt/zen-gateway && docker compose --env-file .env.deploy -f docker-compose.prod.yml run --rm -T db-tools scripts/db-backup.sh backups >> backups/backup.log 2>&1
```

Files older than 14 days are deleted. They hold customer data: copy them, encrypted, to another place than this server. Keep a copy of `.env.production` in a password manager: without `PROVIDER_KEY_SECRET` the provider keys of a backup cannot be read.

Restore, into a new and empty database:

```bash
zen run --rm -e TARGET_DATABASE_URL='postgresql://...new database...' db-tools scripts/db-restore.sh backups/zen-<date>.dump
```

The script refuses a database that already has tables. It compares the number of rows of every table with the backup, and fails on any difference. Then put the new address in `DATABASE_URL` and run `zen up -d --force-recreate gateway`.

Do one restore before opening to customers, then one a month, into a database that you delete afterwards.

## 7. Audit of the models

What customers can reach: enabled providers and models, their `tier_routes` and prices. It warns about every `:free` model, model without price and tier without model.

```bash
zen run --rm db-tools -c 'psql "$DATABASE_URL" -f scripts/audit-models.sql'
```

The `warnings` column may only say `cached input billed at the normal price`. That one is a choice: set the cached price of the model in the admin panel to pass the discount on to customers. Run it after each change of models.

## 8. Alerts

Server down: this needs a monitor outside the server. Create one (UptimeRobot, Better Stack or similar) on `https://nezcode.example.com/readyz`, every minute, alert after 2 failures, with a warning for the certificate.

Spending, errors, provider down, purchase waiting for more than a day: an email, repeated every 6 hours at most. With `crontab -e`:

```cron
*/10 * * * * cd /opt/zen-gateway && docker compose --env-file .env.deploy -f docker-compose.prod.yml exec -T gateway bun run src/ops/alerts.ts >> backups/alerts.log 2>&1
```

Set a spending limit at the provider too. It is the only one that still works if the gateway is wrong.

With Prometheus, `monitoring/alerts/zen-gateway-rules.yml` has the same kind of rules.

## 9. When something is wrong

| Sign | Look at |
|---|---|
| The gateway restarts in a loop | `zen logs --tail 50 gateway`. The last line names the setting or the migration. |
| `/livez` works, `/readyz` answers 503 | The database: its status page, `DATABASE_URL`, its connection limit |
| No certificate | `zen logs caddy`. DNS must point here, ports 80 and 443 must be open. |
| Customers get `upstream_unavailable` | Provider key, balance and health in the admin panel, then the audit of section 7 |
| Emails do not arrive | `mail_not_sent` in the gateway log, then the domain in Resend |
| All customers seem to have one address | `TRUSTED_PROXY_HOPS` is the number of proxies in front of the gateway |

Codes of errors: [api-errors.md](api-errors.md).

## 10. Choosing a model

With the API key of an admin account, on your own computer. It runs code written by the models: do not use the server.

```bash
BENCH_API_KEY=... bun run bench:models --url https://nezcode.example.com --models provider/model-a,provider/model-b --max-usd 2
```

In PowerShell, first `$env:BENCH_API_KEY = "..."`, then the command without its first word. The models must be enabled with their prices. The result is a table: success on 10 agent tasks, tool errors, speed, cost of a task in USD and DT, and how many tasks each credit pack buys. The bench stops before `--max-usd` is passed.
