# ZERYNX CORE i7 multi ultra

This engine is part of the ZERYNX main repository. The seven logical cores share
three physical D1 databases and two physical KV namespaces; logical partitions
must not be mistaken for additional Cloudflare resources.

## ZERYNX capability and integration layer

`src/ZERYNX-compat.ts` adds a strict capability registry and validation primitives
for protocol/transport combinations, TLS client-profile metadata, region-aware
route selection, and user quota policy validation.

Runtime support is intentionally conservative:
- Implemented here: VLESS over WebSocket, Trojan over WebSocket, and Shadowsocks AEAD AES-256-GCM over WebSocket using the v2ray-plugin transport path.
- Adapter required: VMess, gRPC, HTTPUpgrade, and XHTTP. These remain registered as targets, not falsely advertised as working data-plane features.
- ECH, fingerprint selection, and fragmentation are represented as client-side
  profile settings; a Worker cannot force a client's TLS ClientHello behavior.

A protocol/transport combination must pass `assertRuntimeSupported` before a
caller can treat it as available. Cloudflare Workers are not general-purpose
public raw TCP/UDP listeners; any feature needing a VPS or unsupported ingress
must remain explicitly external or unavailable.

## Validation

Run from this directory:
- `npm run typecheck`
- `npm test`

No Cloudflare deployment is performed by these commands.


## Added service primitives

`src/ZERYNX-services.ts` contains validated subscription profile conversion (only
for protocol/transport combinations already marked runtime-supported), Base64
UTF-8 subscription encoding, first-connect quota activation/reset/accounting,
radar evidence scoring, thresholded failover decisions, Worker metric summaries,
versioned backup envelope validation, and Telegram bot start-link construction.

The admin control plane now exposes audited subscription suspend/restore/revoke actions and reports active sessions separately from recent usage events. The dashboard consumes those values from D1-backed endpoints. The service primitives still do not implement QR rendering, VMess/Shadowsocks cryptography, gRPC/XHTTP data planes, Cloudflare telemetry ingestion, or Telegram WebProxy session forwarding. Those features remain explicitly unsupported until their actual adapters and integration tests exist.
