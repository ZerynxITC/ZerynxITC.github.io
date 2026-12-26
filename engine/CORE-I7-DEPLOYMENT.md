# ZERYNX CORE QUAD — release and Cloudflare deployment

## Release shape

- 4 logical Core Workers, one primary Core per server route: DE, GB, US and TR.
- 4 Radar pools, 40 logical Radar tasks (20 IP + 20 DNS).
- 3 independent config Tester Workers.
- 4 Gateway Workers and 2 subscription delivery Workers.
- 1 Coordinator, 1 shared Optimizer and 5 isolated recovery Workers.
- 19 main + 5 recovery = 24 generated Worker deployments.

The Core roles are named zerynx-core-01-v2 through zerynx-core-04-v2. Each Core uses the same application runtime and shared D1/KV bindings; its server ownership is logical routing, not a claim that the Worker itself is physically located in that country.

## Failover policy

1. Each server route first targets its assigned Core.
2. A failed health probe or 5xx execution quarantines that Core for a bounded interval.
3. The affected route is sent to another healthy Core.
4. If one Core remains, all four server routes use it.
5. If all four are unhealthy, the Coordinator/Gateway returns a real unavailable response and does not issue fake configs.

Unsafe automatic replay of subscription-creation POST requests is avoided because a request may have committed to D1 before a runtime failure. Health-based failover happens before dispatch; failed requests quarantine the Core for subsequent requests. A future idempotency key can safely enable same-request POST retry.

## 24-profile output

Each issued subscription must contain 8 VLESS, 8 Trojan and 8 Shadowsocks profiles. Shadowsocks uses AES-256-GCM AEAD over WebSocket + TLS with the compatible v2ray-plugin transport. It is TCP-over-WebSocket and does not represent raw UDP support on Workers. The subscription token is used as the Shadowsocks credential/path secret and is validated against the stored subscription hash.

## Quotas

- DE: 100 GiB
- GB: 50 GiB
- US: 10 GiB
- TR: 20 GiB
- Standard validity: 7 days

Migration 0019_set_uk_quota_50gb.sql updates the new-subscription plan guard for GB. Existing subscriptions are not rewritten.

## Shared storage

The fleet uses exactly three physical D1 databases and two physical KV namespaces shared by all four Cores. Do not create per-Core physical duplicates.

## Safe deployment

The guarded workflow remains manual and candidate-first. It runs type checking, tests, generates and validates all 24 Worker configs, dry-runs all bundles, applies D1 migrations, deploys dependencies before Cores, then checks Coordinator/Gateway health and end-to-end issuance. Failed/old Workers remain intact; no destructive 1101 replacement flow is used.

Automatic repair remains disabled until known-good version UUIDs, secret scopes, service bindings and rollback compatibility have been verified. A green CI run is not proof of end-to-end VPN connectivity; the production acceptance test must import the returned subscription into a compatible client and verify a real TCP tunnel.
