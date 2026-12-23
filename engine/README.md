# ZERYNX CORE i7 multi ultra

The engine source is maintained on the repository's `main` branch. The staging
fleet contains 22 main Workers plus five recovery Workers (27 total), including four route-specific gateway Workers. See
`cluster/README.md` and `recovery/README.md` for the worker and recovery planes.

The seven logical cores share exactly three physical D1 databases (main, radar,
telemetry) and two physical KV namespaces (BOT_STATE and RATE_LIMIT). Logical
partitions are not additional Cloudflare resources.

## Data-plane protocols

- VLESS over WebSocket + TLS
- Trojan over WebSocket + TLS
- Shadowsocks AES-256-GCM (SIP004 AEAD) over WebSocket using v2ray-plugin

Each new subscription currently receives 24 profiles: eight VLESS, eight
Trojan, and eight Shadowsocks. Clash and Sing-box exports include all three
protocols. The independent config probes validate all three protocol formats
and perform bounded HTTP reachability checks through each protocol's tunnel.

VMess, gRPC, HTTPUpgrade, and XHTTP remain unimplemented adapters; they are not
advertised as active protocols. ECH, fingerprint simulation, and TLS
fragmentation are client-side profile capabilities, not server-side Worker
features.
