# ZERYNX CORE i7 multi ultra — guarded recovery

The recovery layer is five independent Workers:
1. Watchdog: a one-minute Cron trigger scans five explicitly configured `.workers.dev` targets per run, cycling through the configured list. A 25-Worker cluster is therefore revisited about every five minutes.
2. Diagnostician: confirms runtime/health failure and records bounded evidence.
3. Repair: fail-closed policy gate, pinned known-good version and attempt budget.
4. Deployment: uses the Cloudflare Workers Deployments API to route 100% to a pinned known-good version, without forcing incompatible changes.
5. Validator: checks restored root and health endpoints.

Automatic repair is disabled by default. It requires:
- `AUTO_REPAIR_ENABLED=true`
- `RECOVERY_TOKEN` (32+ random characters)
- `RECOVERY_STATE` KV binding
- `TARGET_WORKERS_JSON` containing only allowlisted CORE i7 Worker names and HTTPS workers.dev URLs
- `KNOWN_GOOD_VERSIONS_JSON` mapping each Worker name to a previously verified version UUID
- `CLOUDFLARE_API_TOKEN` with Workers Scripts Write (or a narrowly scoped equivalent) as a secret on the deployment Worker
- `CLOUDFLARE_ACCOUNT_ID` as a 32-character account ID variable on the deployment Worker
- `DB` D1 binding on the repair Worker, using the dedicated zerynx-config-telemetry D1 database and migration recovery/migrations/0001_recovery_attempts.sql

The deployment service calls the Cloudflare Worker Deployments API with a single 100% known-good version. It never sets the API's `force` option. If Cloudflare rejects a rollback because version secrets or bindings are incompatible, recovery stops safely. The validator then checks the target's root and health endpoint. Cloudflare's rollback creates a new deployment and does not delete or modify attached D1/KV resources; however, the selected old version must still be compatible with those resources.

The budget is enforced atomically in D1: at most 8 attempts per Worker in a rolling two-hour window, with a 15-minute cooldown. KV stores incident evidence and D1 stores the repair budget.
If KV or the pinned known-good version is missing, repair stops safely.

This is not yet armed or deployed. Configure secrets/bindings only after isolated staging tests.


## Recovery Worker bindings

All five recovery Workers bind `RECOVERY_STATE` to the existing `BOT_STATE` KV namespace. The namespace is shared, but all recovery keys use the `zerynx-core-i7:recovery:` prefix. Do not bind the public subscription cache or a rate-limit namespace here. Configure `RECOVERY_TOKEN` on all five Workers; configure `TARGET_WORKERS_JSON` on watchdog, diagnostician and validator; configure `KNOWN_GOOD_VERSIONS_JSON` and `AUTO_REPAIR_ENABLED=false` on repair; configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` on deployment. Keep auto-repair disabled until each target has a tested known-good version UUID.


## MiLi-Bot-inspired safeguards

The recovery plane adapts the useful Cloudflare deployment patterns from https://github.com/miladjahani/MiLi-Bot:

- Diagnose a Worker through its public health route and explicitly classify runtime 1101 responses.
- Use idempotent D1 migrations and never delete/recreate a database during repair.
- Before rollback, fetch the Worker settings and verify every required D1, KV and service binding is still present.
- Roll back by activating a known-good Worker version through the deployments API. The repair path does not upload a replacement script or overwrite settings, so existing bindings and secrets remain untouched.
- Enforce a per-worker cooldown and bounded recovery budget in the telemetry D1 database.

The MiLi-Bot-specific Telegram, panel, proxy and anti-scraping features are not copied; only the relevant deployment-safety ideas are adapted to this engine.


## Required setup before enabling automatic repair

- Bind the repair Worker DB to the telemetry D1 database and apply recovery migration 0001.
- Bind RECOVERY_STATE to the shared BOT_STATE namespace on all five recovery Workers.
- Set the same RECOVERY_TOKEN on all five recovery Workers.
- Set CLOUDFLARE_ACCOUNT_ID and a least-privilege CLOUDFLARE_API_TOKEN on the deployment Worker.
- Populate KNOWN_GOOD_VERSIONS_JSON with a valid known-good version UUID for each target Worker.
- Confirm all required bindings through the deployment settings preflight.
- Keep AUTO_REPAIR_ENABLED=false until the validator confirms the entire 25-Worker fleet is healthy.

The deployment preflight is intentionally non-destructive: if a required D1, KV or service binding is missing, rollback is blocked and the missing binding names are reported for manual repair.
