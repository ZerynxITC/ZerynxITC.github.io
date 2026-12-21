# ZERYNX CORE i7 multi ultra — cluster layout

This branch defines 20 main Worker roles and five independent recovery Workers.

## Main Worker roles

- 7 core Workers run the existing engine application and bind to the same three D1 stores and two KV namespaces.
- 4 radar pools execute the 70 logical radar tasks (35 IP + 35 DNS). Each pool receives at most four tasks per invocation.
- 3 config testers independently validate VLESS and Trojan profiles.
- 2 gateways and 2 subscription delivery Workers forward to the coordinator.
- 1 optimizer ranks candidate evidence.
- 1 coordinator routes requests across seven cores and schedules radar waves.

## Per-core logical components

Each of the seven cores exposes ten logical radars, four engine modules (IP/DNS selection, gateway routing, config generation, request delivery), four logical gateway slots (one primary and three warm support routes), and two local optimization passes (performance and quality). The shared optimizer Worker also exposes both scoring modes for central jobs. These are logical modules and routes, not extra physical Workers.

## Physical storage plan

Each core has six logical radar stores (three for IP and three for DNS) mapped into the shared radar D1 table. The seven cores each receive bindings to three shared D1 databases:
1. zerynx-config-engine: users, subscriptions, config profiles and core state.
2. zerynx-config-radar: provider evidence, IP reachability scores and radar history.
3. zerynx-config-telemetry: recovery budgets and operational telemetry.

Two shared KV namespaces are bound to the cores:
- BOT_STATE: short-lived state and cache.
- RATE_LIMIT: request throttling.

These are three physical D1 databases and two physical KV namespaces shared across the seven cores, not 21 D1 databases and 14 KV namespaces. This is deliberate: Cloudflare's Free D1 limit is ten databases per account. Each core gets access to all five bindings while table ownership remains separated by responsibility.

## Radar scheduling

The 70 logical tasks are deterministically distributed across four radar pools. The coordinator dispatches one batch per pool per minute; each batch contains up to four tasks. Five waves refresh all 70 tasks. Each result is persisted to the radar D1 store; the config generator reads recent high-scoring IP candidates and falls back to live DNS when the radar cache is empty or stale.

## Safety

- Main remains untouched; all work is confined to the feature branch.
- Auto-repair is disabled by default until credentials and known-good version UUIDs are configured.
- Recovery uses Cloudflare's deployment API without force mode.
- No D1/KV namespace is deleted or recreated during rollback.
- All 25 Workers are generated as deployable Wrangler configs by generate-configs.mjs.
