# ZERYNX CORE i7 multi ultra — release and Cloudflare deployment

## Current release shape

- 7 logical core Workers
- 70 logical radar tasks (35 IP + 35 DNS), distributed over 4 radar Workers
- 3 config-tester Workers
- 4 route-specific gateway Workers (one preferred ingress per logical route)
- 2 subscription-delivery Workers
- 1 coordinator and 1 shared optimizer Worker
- 5 isolated recovery Workers
- **27 generated Worker deployments total** (22 main + 5 recovery)

The four gateway Workers are separate Cloudflare ingress hostnames. They are not dedicated physical servers in Germany, the UK, the US, or Türkiye: workers.dev Workers run on Cloudflare's global edge. Country names in the product are logical route/plan labels, not a guarantee of geographic egress.

## Cloudflare storage footprint

The generated fleet intentionally shares:
- 3 physical D1 databases: `zerynx-config-engine`, `zerynx-config-radar`, `zerynx-config-telemetry`
- 2 physical KV namespaces: `zerynx-config-engine-rate-limit`, `zerynx-config-engine-state`

Each core receives bindings to the shared stores. Do not create per-core physical duplicates; logical per-core stores are partitioned by ownership/keys inside these shared resources.

## Deployment entrypoint

Use the GitHub Actions workflow **ZERYNX CORE i7 — Guarded Fleet Deployment** at `.github/workflows/deploy-core-i7.yml`.

It is manual-only and requires `confirm_deploy=true`. The workflow discovers the Cloudflare account and workers.dev subdomain using the API token, creates missing D1/KV resources when authorized by the workflow, runs type checks and unit tests, generates and validates all 27 Worker configs, dry-runs all bundles, applies the three migration sets, and deploys in service-binding dependency order.

Runtime Worker health probes and automatic 1101 deletion/recreation are intentionally skipped. A successful Actions run confirms that Cloudflare accepted the deployment operations; it does not prove that every Worker or generated client config works end-to-end.

## GitHub repository configuration

Required secret:
- `CLOUDFLARE_API_TOKEN`: token for the intended Cloudflare account with permission to read account/Workers metadata, deploy Workers, and manage D1/KV resources.

The workflow generates masked internal tester, radar, coordinator, recovery, admin, and usage credentials in the ephemeral runner. Do not paste these credentials into chat or commit them to the repository.

## Deployment order and migration targets

The workflow applies migrations before deploying:
1. Main schema, including route-readiness migration `0017_route_readiness_health_path.sql`, to `zerynx-config-engine` through core-01's `DB` binding.
2. Radar schema to `zerynx-config-radar` through radar-pool-01's `RADAR_DB` binding.
3. Recovery budget schema to `zerynx-config-telemetry` through recovery-repair's `DB` binding.

It then deploys tester, radar and optimizer dependencies; seven cores; coordinator; four gateways and two subscription-delivery Workers; and finally the five recovery Workers.

## Route readiness and config delivery

Each logical route maps to its own preferred gateway hostname, with a healthy configured gateway available as fallback. The route-status refresh uses the lightweight `/health` readiness endpoint, which checks required config-issuance bindings without running a full fleet-wide runtime probe. Full dependency diagnostics remain separate at `/api/v1/health`.

New subscriptions are generated as 24 profiles: 8 VLESS, 8 Trojan, and 8 Shadowsocks. The config-tester service validates generated profiles before the subscription is persisted. Repeated timeouts are retained as unverified rather than falsely reported as passed; a hard rejection must be replaced or issuance fails.

## Recovery activation

Automatic repair remains disabled. Do not enable it until the 27 Worker version IDs, settings, bindings, and rollback compatibility have been reviewed and recorded. Until then, the recovery plane must fail closed rather than attempt an unsafe rollback.

## Important boundary

The current branch contains the corrected 27-Worker topology and route-readiness changes. They require a new manual deployment before they take effect in Cloudflare. Do not describe the new four-gateway topology as deployed until that workflow run succeeds.
