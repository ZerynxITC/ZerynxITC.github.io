# ZERYNX CORE i7 multi ultra

This engine is part of the ZERYNX main repository. The seven logical cores share
three physical D1 databases and two physical KV namespaces; logical partitions
must not be mistaken for additional Cloudflare resources.

## ZEUS-inspired compatibility layer

`src/zeus-compat.ts` adds a strict capability registry and validation primitives
for protocol/transport combinations, TLS client-profile metadata, region-aware
route selection, and user quota policy validation.

Runtime support is intentionally conservative:
- Implemented here: VLESS over WebSocket and Trojan over WebSocket (existing handlers).
- Adapter required: VMess, Shadowsocks, gRPC, HTTPUpgrade, and XHTTP. These are
  registered as targets, not falsely advertised as working data-plane features.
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
