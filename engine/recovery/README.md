# ZERYNX CORE i7 multi ultra — guarded recovery

The recovery layer is five independent Workers:
1. Watchdog: a one-minute Cron trigger scans five explicitly configured `.workers.dev` targets per run, cycling through the configured list. A 25-Worker cluster is therefore revisited about every five minutes.
2. Diagnostician: confirms runtime/health failure and records bounded evidence.
3. Repair: fail-closed policy gate, pinned known-good version and attempt budget.
4. Deployment: dispatches the branch-only GitHub rollback workflow.
5. Validator: checks restored root and health endpoints.

Automatic repair is disabled by default. It requires:
- `AUTO_REPAIR_ENABLED=true`
- `RECOVERY_TOKEN` (32+ random characters)
- `RECOVERY_STATE` KV binding
- `TARGET_WORKERS_JSON` containing only allowlisted CORE i7 Worker names and HTTPS workers.dev URLs
- `KNOWN_GOOD_VERSIONS_JSON` mapping each Worker name to a previously verified version UUID
- `CLOUDFLARE_API_TOKEN` with Workers Scripts Write (or a narrowly scoped equivalent) and `CLOUDFLARE_ACCOUNT_ID` on the deployment Worker

The deployment service calls the Cloudflare Worker Deployments API with a single 100% known-good version. It never sets the API's `force` option. If Cloudflare rejects a rollback because version secrets or bindings are incompatible, recovery stops safely. The validator then checks the target's root and health endpoint. Cloudflare's rollback creates a new deployment and does not delete or modify attached D1/KV resources; however, the selected old version must still be compatible with those resources.

The budget is enforced atomically in D1: at most 8 attempts per Worker in a rolling two-hour window, with a 15-minute cooldown. KV stores incident evidence and D1 stores the repair budget.
If KV or the pinned known-good version is missing, repair stops safely.

This is not yet armed or deployed. Configure secrets/bindings only after isolated staging tests.


## Recovery Worker bindings

All five recovery Workers bind `RECOVERY_STATE` to the existing `BOT_STATE` KV namespace. The namespace is shared, but all recovery keys use the `zerynx-core-i7:recovery:` prefix. Do not bind the public subscription cache or a rate-limit namespace here. Configure `RECOVERY_TOKEN` on all five Workers; configure `TARGET_WORKERS_JSON` on watchdog, diagnostician and validator; configure `KNOWN_GOOD_VERSIONS_JSON` and `AUTO_REPAIR_ENABLED` on repair; configure `GITHUB_TOKEN` and `GITHUB_REPOSITORY` on deployment. The rollback workflow additionally requires `RECOVERY_VALIDATOR_URL` and `RECOVERY_TOKEN` GitHub Actions secrets.
