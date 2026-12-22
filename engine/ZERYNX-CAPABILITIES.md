# ZERYNX CORE i7 — capability and integration status

This is the native ZERYNX capability registry and service layer. It is not a
third-party branded edition. The seven logical cores share exactly three
physical D1 databases and two physical KV namespaces.

## Implemented in the repository

| Capability | State | Boundary |
|---|---|---|
| VLESS over WebSocket + TLS | Implemented | Authenticated tunnel, subscription checks and quota accounting |
| Trojan over WebSocket + TLS | Implemented | Authenticated tunnel, subscription checks and quota accounting |
| Shadowsocks AES-256-GCM over WebSocket | Implemented | SIP004 AEAD with v2ray-plugin compatible profile generation |
| Subscription feeds | Implemented | Base64 feed, Clash and Sing-box exports |
| Usage and quota enforcement | Implemented | Atomic quota reservation, usage persistence and expiry/revocation checks |
| Subscription administration | Implemented | Suspend, restore, revoke, status and audit events |
| Radar and route selection | Implemented | Health evidence, latency ranking and controlled failover primitives |
| Gateway latency checks | Implemented | Bounded parallel probes; failed probes do not fabricate a healthy route |
| Worker fleet validation | Implemented | Layout validation and dry-run packaging for the 25-Worker manifest |
| Backup envelope validation | Implemented | Versioned schema validation; this is not yet a full D1 restore workflow |
| Telegram bot start links | Implemented | Creates bot deep links only; not a Telegram WebProxy |

## Deliberately excluded or requiring a different runtime

- **Telegram MTProto WebProxy / raw TCP proxy ingress:** Cloudflare Workers do
  not provide a general public raw TCP listener. A VPS or a separate TCP
  ingress product would be required, so this is excluded from the Cloudflare-only
  engine.
- **GOST SOCKS5 relay:** Requires a Linux host/VPS; excluded.
- **VMess:** Not part of the current supported protocol set and not needed for
  the current ZERYNX subscription formats.
- **AI-based content routing:** Not required for the proxy data plane and would
  introduce an external inference dependency. It is intentionally excluded.
- **gRPC and XHTTP:** Not advertised as supported. They need dedicated framing,
  request/response lifecycle adapters and client interoperability tests before
  they can be enabled. Existing WebSocket support must not be mislabeled as
  either transport.
- **ECH, TLS fingerprint selection and fragmentation:** These are client-side
  profile settings. A Worker cannot force the client's TLS ClientHello behavior.
- **Country-specific egress selection:** Worker Smart Placement does not
  guarantee a chosen country or arbitrary exit IP. ZERYNX only reports routes
  backed by configured and verified endpoints.

## Verification

Run from `engine/`:

- `npm run typecheck`
- `npm test`
- `npm run validate:fleet`

These checks do not deploy or provision Cloudflare resources. Production status
must be established after a separately authorized deployment and live probes.
