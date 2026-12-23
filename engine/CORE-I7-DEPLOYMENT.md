# ZERYNX CORE i7 multi ultra — release and Cloudflare deployment

## Current release shape

- 7 logical cores
- 70 logical radar tasks (35 IP + 35 DNS), distributed over 4 radar Workers
- 3 independent config-tester Workers
- 4 gateway Workers and 2 subscription-delivery Workers
- 1 coordinator and 1 shared optimizer Worker
- 5 isolated recovery Workers
- **27 generated Worker deployments total** (22 main + 5 recovery), including seven isolated Core replacements named `zerynx-core-01-v2` through `zerynx-core-07-v2`
- Existing Core Workers are left untouched during replacement rollout; Gateway and Coordinator service bindings point to the new `-v2` names

The 42 logical repositories, 28 engine modules, 28 gateway paths and 14 optimizer passes are logical components mapped onto this fleet. They are not additional Cloudflare Workers.

## Cloudflare storage footprint

The generated fleet intentionally shares:
- 3 physical D1 databases: `zerynx-config-engine`, `zerynx-config-radar`, `zerynx-config-telemetry`
- 2 physical KV namespaces: `zerynx-config-engine-rate-limit`, `zerynx-config-engine-state`

Each core receives bindings to the shared stores. Do not create 21 D1 databases or 14 KV namespaces; the logical per-core stores are partitioned by ownership/keys inside these shared resources.

## Safe deployment entrypoint

Use the GitHub Actions workflow **ZERYNX CORE i7 — Guarded Fleet Deployment** at `.github/workflows/deploy-core-i7.yml`.

It is manual-only. A deployment cannot start unless the `confirm_deploy` input is checked. It runs type checking, the full test suite, generates and validates all 27 configs, dry-runs all bundles, applies the three D1 migration sets, deploys in service-binding dependency order, then performs exactly one request to the Coordinator `/api/v1/health` endpoint. That single endpoint aggregates the seven Core bindings plus radar, tester, and optimizer dependencies. No per-Worker health loops, ping probes, retry loops, or 1101 probes are run.

The deployment workflow is configured to reuse existing D1/KV resources only. It will refuse to create missing storage resources; this replacement rollout does not create, delete, or rebind D1/KV resources.

## GitHub repository configuration required at deployment time

Repository variables:
- `CF_ACCOUNT_ID`: 32-character Cloudflare account ID
- `CF_WORKERS_SUBDOMAIN`: the account's workers.dev subdomain

Repository or `cloudflare-production` environment secrets:
- `CLOUDFLARE_API_TOKEN`: token for deploying Workers and managing the required D1/KV resources; the same token is installed on the recovery deployment Worker so guarded rollback can call the Cloudflare API
- `CORE_TESTER_TOKEN`: 32+ character shared token for core-to-tester authentication
- `CORE_RADAR_TOKEN`: 32+ character shared token for coordinator-to-radar authentication
- `CORE_CLUSTER_INTERNAL_TOKEN`: 32+ character token for coordinator/optimizer internal calls
- `CORE_RECOVERY_TOKEN`: 32+ character token shared by the five recovery Workers
- `CORE_INTERNAL_TOKENS_JSON`: JSON object containing `admin` and `usage` values, each a 32+ character token; example shape only: `{"admin":"<32+ chars>","usage":"<32+ chars>"}`

Never commit these values to the repository or place them in Wrangler TOML variables.

## Deployment order and migration targets

The workflow applies migrations before deploying:
1. Main schema to `zerynx-config-engine` through core-01-v2's `DB` binding.
2. Radar schema to `zerynx-config-radar` through radar-pool-01's `RADAR_DB` binding.
3. Recovery budget schema to `zerynx-config-telemetry` through recovery-repair's `DB` binding.

It then deploys tester, radar and optimizer dependencies; seven Core v2 replacements; coordinator; gateways and subscription delivery; and finally the five recovery Workers.

## Recovery activation after first deployment

Automatic repair deliberately remains disabled on first deployment. A safe rollback requires a real known-good version UUID for every target Worker. After the first successful fleet health check:
1. Record the verified Worker version UUIDs from Cloudflare.
2. Set `KNOWN_GOOD_VERSIONS_JSON` on `zerynx-recovery-repair` with the 25 Worker-name-to-version-UUID mappings.
3. Verify bindings and rollback compatibility.
4. Only then change `AUTO_REPAIR_ENABLED` to `true` on the repair Worker.

Until those steps are complete, the recovery plane still monitors and diagnoses incidents but fails closed instead of attempting an unsafe rollback.

## Important boundary

The deployment workflow is not proof of live runtime health. Core v2 uses a guarded dynamic-import entrypoint. Module-load and application-handler exceptions are logged and returned as controlled HTTP 503 responses. Health routes also have an eight-second deadline covering both module loading and the health handler; a stalled operation returns `CORE_HEALTH_TIMEOUT` (503). These safeguards reduce application-originated 1101 scenarios, but cannot guarantee against Cloudflare platform/runtime faults, synchronous CPU exhaustion, isolate termination, resource exhaustion, or external outages. The old Core v1 workers remain untouched during the replacement rollout.
