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
- `GITHUB_TOKEN` with Actions: write permission and `GITHUB_REPOSITORY=ZerynxITC/ZerynxITC.github.io`

The deployment service dispatches only `.github/workflows/core-i7-recovery-rollback.yml` on
`feature/zerynx-core-i7-multi-ultra-v2`. The workflow accepts only the 25 CORE i7 Worker names,
rolls back to the exact pinned version, and verifies the restored Worker. It never deletes Workers,
never changes D1/KV resources, and never runs migrations.

The budget is 8 attempts per Worker in a rolling two-hour window with a 15-minute cooldown.
KV is used for incident/budget hints; GitHub Actions concurrency serializes actual rollback jobs.
If KV or the pinned known-good version is missing, repair stops safely.

This is not yet armed or deployed. Configure secrets/bindings only after isolated staging tests.


## Recovery Worker bindings

All five recovery Workers bind `RECOVERY_STATE` to the existing `BOT_STATE` KV namespace. The namespace is shared, but all recovery keys use the `zerynx-core-i7:recovery:` prefix. Do not bind the public subscription cache or a rate-limit namespace here. Configure `RECOVERY_TOKEN` on all five Workers; configure `TARGET_WORKERS_JSON` on watchdog, diagnostician and validator; configure `KNOWN_GOOD_VERSIONS_JSON` and `AUTO_REPAIR_ENABLED` on repair; configure `GITHUB_TOKEN` and `GITHUB_REPOSITORY` on deployment. The rollback workflow additionally requires `RECOVERY_VALIDATOR_URL` and `RECOVERY_TOKEN` GitHub Actions secrets.
