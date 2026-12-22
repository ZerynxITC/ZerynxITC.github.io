/**
 * ZEUS-inspired compatibility layer for ZERYNX CORE i7.
 *
 * This module is deliberately honest about execution boundaries: a feature is
 * advertised as runtime-supported only when an adapter exists in this Worker.
 * Client-side TLS/ECH/fingerprint options are metadata, not server-side magic.
 */
export type ProxyProtocol = "vless" | "trojan" | "vmess" | "shadowsocks";
export type ProxyTransport = "websocket" | "grpc" | "httpupgrade" | "xhttp";
export type RuntimeSupport = "implemented" | "adapter_required" | "client_side_only" | "unsupported";

export interface Capability {
  protocol: ProxyProtocol;
  transport: ProxyTransport;
  support: RuntimeSupport;
  reason: string;
}

export const PROTOCOL_TRANSPORT_MATRIX: readonly Capability[] = [
  { protocol: "vless", transport: "websocket", support: "implemented", reason: "Existing authenticated WebSocket tunnel handler." },
  { protocol: "trojan", transport: "websocket", support: "implemented", reason: "Existing Trojan-over-WebSocket handler." },
  { protocol: "vless", transport: "grpc", support: "adapter_required", reason: "Requires a gRPC framing and routing adapter." },
  { protocol: "trojan", transport: "grpc", support: "adapter_required", reason: "Requires a gRPC framing and routing adapter." },
  { protocol: "vmess", transport: "websocket", support: "adapter_required", reason: "Requires a VMess AEAD handshake and frame implementation." },
  { protocol: "vmess", transport: "grpc", support: "adapter_required", reason: "Requires VMess plus gRPC adapters." },
  { protocol: "shadowsocks", transport: "websocket", support: "implemented", reason: "SIP004 AES-256-GCM AEAD over WebSocket with v2ray-plugin path routing." },
  { protocol: "shadowsocks", transport: "grpc", support: "adapter_required", reason: "Requires a compatible Shadowsocks gRPC adapter." },
  { protocol: "vless", transport: "httpupgrade", support: "adapter_required", reason: "Requires an HTTP Upgrade route adapter." },
  { protocol: "trojan", transport: "httpupgrade", support: "adapter_required", reason: "Requires an HTTP Upgrade route adapter." },
  { protocol: "vmess", transport: "httpupgrade", support: "adapter_required", reason: "Requires VMess and HTTP Upgrade adapters." },
  { protocol: "shadowsocks", transport: "httpupgrade", support: "adapter_required", reason: "Requires Shadowsocks and HTTP Upgrade adapters." },
  { protocol: "vless", transport: "xhttp", support: "adapter_required", reason: "Requires an XHTTP request/response transport adapter." },
  { protocol: "trojan", transport: "xhttp", support: "adapter_required", reason: "Requires an XHTTP request/response transport adapter." },
  { protocol: "vmess", transport: "xhttp", support: "adapter_required", reason: "Requires VMess and XHTTP adapters." },
  { protocol: "shadowsocks", transport: "xhttp", support: "adapter_required", reason: "Requires Shadowsocks and XHTTP adapters." }
] as const;

export function getCapability(protocol: ProxyProtocol, transport: ProxyTransport): Capability {
  const found = PROTOCOL_TRANSPORT_MATRIX.find(x => x.protocol === protocol && x.transport === transport);
  if (!found) throw new Error("CAPABILITY_NOT_REGISTERED");
  return found;
}

export function assertRuntimeSupported(protocol: ProxyProtocol, transport: ProxyTransport): void {
  const capability = getCapability(protocol, transport);
  if (capability.support !== "implemented") {
    throw new Error("TRANSPORT_NOT_IMPLEMENTED:" + protocol + ":" + transport + ":" + capability.support);
  }
}

export interface SecurityProfile {
  tls: boolean;
  serverName?: string;
  ech: "disabled" | "client_configured";
  fingerprint: "default" | "chrome" | "firefox" | "safari" | "randomized";
  fragmentation: "disabled" | "client_configured";
}

export function validateSecurityProfile(profile: SecurityProfile): SecurityProfile {
  if (typeof profile.tls !== "boolean") throw new Error("INVALID_TLS_FLAG");
  if (profile.serverName !== undefined) {
    const sni = profile.serverName.trim().toLowerCase();
    if (sni.length > 253 || sni.length === 0 ||
        !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/.test(sni)) {
      throw new Error("INVALID_SNI");
    }
  }
  if (!["disabled", "client_configured"].includes(profile.ech)) throw new Error("INVALID_ECH_MODE");
  if (!["default", "chrome", "firefox", "safari", "randomized"].includes(profile.fingerprint)) throw new Error("INVALID_FINGERPRINT");
  if (!["disabled", "client_configured"].includes(profile.fragmentation)) throw new Error("INVALID_FRAGMENTATION_MODE");
  if ((profile.ech === "client_configured" || profile.fragmentation === "client_configured") && !profile.tls) {
    throw new Error("TLS_REQUIRED_FOR_ECH_OR_FRAGMENTATION");
  }
  return { ...profile, serverName: profile.serverName?.trim().toLowerCase() };
}

export interface RouteCandidate {
  id: string;
  region: string;
  healthy: boolean;
  latencyMs: number;
  successRate: number;
  priority: number;
}

export function selectRoute(candidates: readonly RouteCandidate[], preferredRegion?: string): RouteCandidate | null {
  const eligible = candidates.filter(x =>
    x.healthy && x.id.trim().length > 0 &&
    /^[A-Z]{2}$/.test(x.region) &&
    Number.isFinite(x.latencyMs) && x.latencyMs >= 0 &&
    Number.isFinite(x.successRate) && x.successRate > 0 && x.successRate <= 1 &&
    Number.isFinite(x.priority)
  );
  eligible.sort((a, b) => {
    const ap = preferredRegion && a.region === preferredRegion.toUpperCase() ? 1 : 0;
    const bp = preferredRegion && b.region === preferredRegion.toUpperCase() ? 1 : 0;
    return bp - ap || b.successRate - a.successRate || a.latencyMs - b.latencyMs || a.priority - b.priority;
  });
  return eligible[0] ?? null;
}

export interface UserQuotaPolicy {
  quotaBytes: number | null;
  expiresAt: number | null;
  maxConcurrentDevices: number;
  startsOnFirstConnection: boolean;
}

export function validateQuotaPolicy(policy: UserQuotaPolicy): UserQuotaPolicy {
  if (policy.quotaBytes !== null && (!Number.isSafeInteger(policy.quotaBytes) || policy.quotaBytes < 0)) {
    throw new Error("INVALID_QUOTA_BYTES");
  }
  if (policy.expiresAt !== null && (!Number.isFinite(policy.expiresAt) || policy.expiresAt <= 0)) {
    throw new Error("INVALID_EXPIRY");
  }
  if (!Number.isSafeInteger(policy.maxConcurrentDevices) || policy.maxConcurrentDevices < 1 || policy.maxConcurrentDevices > 100) {
    throw new Error("INVALID_DEVICE_LIMIT");
  }
  if (typeof policy.startsOnFirstConnection !== "boolean") throw new Error("INVALID_FIRST_CONNECT_POLICY");
  return { ...policy };
}

export function isQuotaActive(policy: UserQuotaPolicy, now: number, usedBytes: number): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(usedBytes) || usedBytes < 0) return false;
  if (policy.expiresAt !== null && now >= policy.expiresAt) return false;
  if (policy.quotaBytes !== null && usedBytes >= policy.quotaBytes) return false;
  return true;
}
