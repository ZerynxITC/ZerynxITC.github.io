# ZERYNX CORE QUAD — cluster layout

This release uses four server-bound Core Workers, four Radar pools, three independent Testers, four Gateways, two subscription delivery Workers, one Coordinator, one Optimizer, and five isolated recovery Workers.

## Four server-bound Core Workers

| Core | Primary server route | Failover behavior |
|---|---|---|
| CORE 01 | Germany (DE) | Moves to any healthy Core if 01 is unhealthy |
| CORE 02 | United Kingdom (GB) | Moves to any healthy Core if 02 is unhealthy |
| CORE 03 | United States (US) | Moves to any healthy Core if 03 is unhealthy |
| CORE 04 | Türkiye (TR) | Moves to any healthy Core if 04 is unhealthy |

The Coordinator and each Gateway maintain a short health cache, quarantine a Core after a failed/5xx request, and route the affected server through the remaining healthy Core pool. If only one Core remains, all four server routes use it. If no Core is healthy, issuance fails closed with a clear 503; no synthetic configuration is returned. POST requests are not blindly replayed after a 5xx because a subscription may already have been persisted.

## Main Worker roles

- 4 Core Workers own the four logical server routes.
- 4 Radar pools execute 40 logical radar tasks (20 IP + 20 DNS), five of each type per Core.
- 3 config Testers validate all generated profiles.
- 4 Gateways route public requests and provide the same Core failover policy.
- 2 subscription delivery Workers serve feeds and client exports.
- 1 shared Optimizer ranks candidate evidence.
- 1 Coordinator monitors dependencies, schedules Radar waves and routes requests.

The 10 Radar roles per Core, six logical repositories, four engine modules, four Gateway paths, three D1 partitions, two KV partitions and two Optimizer passes are logical modules. They do not each create a separate Cloudflare Worker or storage namespace.

## 24-profile subscription

Every successful subscription contains exactly:
- 8 VLESS over WebSocket + TLS
- 8 Trojan over WebSocket + TLS
- 8 Shadowsocks AEAD (AES-256-GCM) over WebSocket + TLS using the compatible v2ray-plugin transport

The Shadowsocks path authenticates using the subscription token and the same subscription status, expiry and quota enforcement as the other protocols. This Worker transport is TCP-over-WebSocket; it does not claim raw UDP Shadowsocks support.

## Quotas and expiry

- Germany: 100 GiB
- United Kingdom: 50 GiB
- United States: 10 GiB
- Türkiye: 20 GiB
- Default validity: 7 days
- Maximum devices: controlled by the active session policy

The 50 GiB UK quota is applied to new subscriptions by migration 0019_set_uk_quota_50gb.sql; existing subscriptions retain their already stored quota.

## Shared physical storage

The fleet reuses exactly three physical D1 databases and two KV namespaces:
1. zerynx-config-engine — users, subscriptions, config profiles and core state.
2. zerynx-config-radar — provider evidence, IP/DNS intelligence and Radar history.
3. zerynx-config-telemetry — recovery budgets and operational telemetry.
4. zerynx-config-engine-rate-limit — rate limiting.
5. zerynx-config-engine-state — fast state and snapshots.

These are shared physical resources, not per-Core duplicates.

## Recovery and deployment safety

- The four-Core fleet is generated from the topology manifest and validated before deployment.
- Existing Workers are not deleted or overwritten by candidate deployment.
- Failed Cores are quarantined; replacement Workers must use unique candidate names and pass health/configuration/dependency tests before any binding cutover.
- Automatic repair remains disabled until known-good version IDs and rollback compatibility are verified.
- No D1/KV namespace is deleted or recreated during this rollout.
