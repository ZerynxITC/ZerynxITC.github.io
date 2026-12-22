/**
 * ZEUS-compatible control-plane primitives for ZERYNX CORE i7.
 * These are deterministic services/helpers. They do not claim that a protocol
 * data-plane adapter or a Cloudflare resource exists until wired and deployed.
 */
import { assertRuntimeSupported, type ProxyProtocol, type ProxyTransport } from "./zeus-compat.ts";

export interface SubscriptionProfile {
  id: string;
  name: string;
  protocol: ProxyProtocol;
  transport: ProxyTransport;
  server: string;
  port: number;
  uuid?: string;
  password?: string;
  tls: boolean;
  sni?: string;
  path?: string;
  serviceName?: string;
  method?: string;
  enabled: boolean;
}

export function validateProfile(p: SubscriptionProfile): SubscriptionProfile {
  if (!p.id.trim() || !p.name.trim() || !p.server.trim()) throw new Error("PROFILE_REQUIRED_FIELDS");
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) throw new Error("PROFILE_INVALID_PORT");
  if (!p.enabled) throw new Error("PROFILE_DISABLED");
  if (p.protocol === "vless" && !p.uuid) throw new Error("VLESS_UUID_REQUIRED");
  if (p.protocol === "trojan" && !p.password) throw new Error("TROJAN_PASSWORD_REQUIRED");
  if (p.protocol === "vmess" && !p.uuid) throw new Error("VMESS_UUID_REQUIRED");
  if (p.protocol === "shadowsocks" && (!p.password || (p.method || "aes-256-gcm") !== "aes-256-gcm")) throw new Error("SHADOWSOCKS_AES_256_GCM_REQUIRED");
  if (p.sni && !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(p.sni)) throw new Error("PROFILE_INVALID_SNI");
  return { ...p, server: p.server.trim().toLowerCase(), sni: p.sni?.trim().toLowerCase() };
}

export function encodeSubscriptionBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function decodeSubscriptionBase64(value: string): string {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function toSingBox(profile: SubscriptionProfile): Record<string, unknown> {
  const p = validateProfile(profile);
  assertRuntimeSupported(p.protocol, p.transport);
  if (p.protocol === "shadowsocks") return { type: "shadowsocks", ...common, method: "aes-256-gcm", password: p.password };
  if (p.protocol !== "vless" && p.protocol !== "trojan") throw new Error("SINGBOX_PROTOCOL_NOT_ENABLED");
  if (p.protocol === "shadowsocks") return { type: "shadowsocks", tag: p.id, server: p.server, server_port: p.port, method: "aes-256-gcm", password: p.password, plugin: "v2ray-plugin", plugin_opts: "tls;host=" + (p.sni || p.server) + ";path=" + (p.path || "/") };
  const tls = p.tls ? { enabled: true, server_name: p.sni || p.server, utls: { enabled: true, fingerprint: "chrome" } } : { enabled: false };
  const common = { tag: p.id, server: p.server, server_port: p.port, tls, transport: p.transport === "websocket" ? { type: "ws", path: p.path || "/" } : undefined };
  if (p.protocol === "vless") return { type: "vless", ...common, uuid: p.uuid, packet_encoding: "xudp" };
  return { type: "trojan", ...common, password: p.password };
}

export function toClashProxy(profile: SubscriptionProfile): Record<string, unknown> {
  const p = validateProfile(profile);
  assertRuntimeSupported(p.protocol, p.transport);
  if (p.protocol === "shadowsocks") return {
    name: p.name, type: "ss", server: p.server, port: p.port, cipher: "aes-256-gcm", password: p.password,
    udp: false, plugin: "v2ray-plugin", "plugin-opts": { mode: "websocket", tls: p.tls, host: p.sni || p.server, path: p.path || "/" }
  };
  if (p.protocol !== "vless" && p.protocol !== "trojan") throw new Error("CLASH_PROTOCOL_NOT_ENABLED");
  return {
    name: p.name, type: p.protocol, server: p.server, port: p.port,
    uuid: p.protocol === "vless" ? p.uuid : undefined,
    password: p.protocol === "trojan" ? p.password : undefined,
    tls: p.tls, servername: p.sni || p.server,
    network: "ws", "ws-opts": { path: p.path || "/", headers: { Host: p.sni || p.server } }
  };
}

export interface QuotaRecord {
  quotaBytes: number | null;
  usedBytes: number;
  expiresAt: number | null;
  startsOnFirstConnection: boolean;
  validityMs: number;
  firstConnectedAt: number | null;
  maxDevices: number;
}
export function activateOnFirstConnection(q: QuotaRecord, now: number): QuotaRecord {
  if (!Number.isFinite(now) || now <= 0) throw new Error("INVALID_CLOCK");
  if (q.startsOnFirstConnection && q.firstConnectedAt === null) {
    return { ...q, firstConnectedAt: now, expiresAt: now + q.validityMs };
  }
  return { ...q };
}
export function addUsage(q: QuotaRecord, deltaBytes: number): QuotaRecord {
  if (!Number.isSafeInteger(deltaBytes) || deltaBytes < 0) throw new Error("INVALID_USAGE_DELTA");
  const next = q.usedBytes + deltaBytes;
  if (!Number.isSafeInteger(next)) throw new Error("USAGE_OVERFLOW");
  if (q.quotaBytes !== null && next > q.quotaBytes) throw new Error("QUOTA_EXCEEDED");
  return { ...q, usedBytes: next };
}
export function resetQuota(q: QuotaRecord, now: number, extraBytes?: number): QuotaRecord {
  if (!Number.isFinite(now) || now <= 0) throw new Error("INVALID_CLOCK");
  const quotaBytes = extraBytes === undefined ? q.quotaBytes : extraBytes;
  if (quotaBytes !== null && (!Number.isSafeInteger(quotaBytes) || quotaBytes < 0)) throw new Error("INVALID_QUOTA");
  return { ...q, quotaBytes, usedBytes: 0, firstConnectedAt: q.startsOnFirstConnection ? null : now,
    expiresAt: q.startsOnFirstConnection ? null : now + q.validityMs };
}
export function quotaState(q: QuotaRecord, now: number): "not_started" | "expired" | "exhausted" | "active" {
  if (q.startsOnFirstConnection && q.firstConnectedAt === null) return "not_started";
  if (q.expiresAt !== null && now >= q.expiresAt) return "expired";
  if (q.quotaBytes !== null && q.usedBytes >= q.quotaBytes) return "exhausted";
  return "active";
}

export interface RadarSample {
  id: string; kind: "clean_ip" | "dns" | "vip";
  address: string; region: string; latencyMs: number;
  successRate: number; checkedAt: number; tlsOk: boolean; quarantined?: boolean;
}
export function scoreRadarSample(s: RadarSample, now: number): number {
  if (s.quarantined || !s.id || !s.address || !/^[A-Z]{2}$/.test(s.region) ||
      !Number.isFinite(s.latencyMs) || s.latencyMs < 0 ||
      !Number.isFinite(s.successRate) || s.successRate < 0 || s.successRate > 1 ||
      !Number.isFinite(s.checkedAt) || s.checkedAt > now || !s.tlsOk) return 0;
  const age = Math.max(0, now - s.checkedAt) / 1000;
  if (age > 3600) return 0;
  const latency = 100 * Math.exp(-s.latencyMs / 1000);
  const reliability = s.successRate * 100;
  const freshness = 100 * Math.exp(-age / 900);
  return Math.round((latency * .35 + reliability * .45 + freshness * .20) * 100) / 100;
}
export function rankRadarSamples(samples: readonly RadarSample[], now: number): Array<{ sample: RadarSample; score: number }> {
  return samples.map(sample => ({ sample, score: scoreRadarSample(sample, now) }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.sample.latencyMs - b.sample.latencyMs);
}

export interface FailoverState { activeId: string | null; failures: number; switchedAt: number | null; }
export function chooseFailover<T extends { id: string; healthy: boolean; priority: number }>(
  routes: readonly T[], state: FailoverState, now: number, threshold = 2
): { route: T | null; state: FailoverState } {
  if (!Number.isSafeInteger(threshold) || threshold < 1) throw new Error("INVALID_FAILOVER_THRESHOLD");
  const active = routes.find(x => x.id === state.activeId);
  if (active?.healthy) return { route: active, state: { ...state, failures: 0 } };
  const candidates = routes.filter(x => x.healthy).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const failures = state.failures + 1;
  if (state.activeId && failures < threshold) {
    return { route: null, state: { ...state, failures } };
  }
  const next = candidates[0] || null;
  return { route: next, state: { activeId: next?.id || null, failures: 0, switchedAt: now } };
}

export interface WorkerMetric { worker: string; requests: number; errors: number; cpuMs: number; bytesIn: number; bytesOut: number; sampledAt: number; }
export function summarizeWorkerMetrics(metrics: readonly WorkerMetric[], now: number) {
  const fresh = metrics.filter(m => m.worker && [m.requests,m.errors,m.cpuMs,m.bytesIn,m.bytesOut,m.sampledAt].every(Number.isFinite) &&
    m.requests >= 0 && m.errors >= 0 && m.errors <= m.requests && m.cpuMs >= 0 && m.bytesIn >= 0 && m.bytesOut >= 0 &&
    m.sampledAt <= now && now - m.sampledAt <= 300_000);
  const requests = fresh.reduce((n,m)=>n+m.requests,0), errors=fresh.reduce((n,m)=>n+m.errors,0);
  return { workersReporting: fresh.length, requests, errors, errorRate: requests ? errors / requests : 0,
    cpuMs: fresh.reduce((n,m)=>n+m.cpuMs,0), bytesIn:fresh.reduce((n,m)=>n+m.bytesIn,0),
    bytesOut:fresh.reduce((n,m)=>n+m.bytesOut,0), staleWorkers:metrics.length-fresh.length };
}

export interface BackupEnvelope<T> { schema: "zerynx.backup.v1"; createdAt: string; payload: T; }
export function createBackupEnvelope<T>(payload: T, now = new Date()): BackupEnvelope<T> {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_BACKUP_DATE");
  return { schema: "zerynx.backup.v1", createdAt: now.toISOString(), payload };
}
export function validateBackupEnvelope<T>(value: unknown): BackupEnvelope<T> {
  if (!value || typeof value !== "object") throw new Error("INVALID_BACKUP");
  const v = value as Record<string, unknown>;
  if (v.schema !== "zerynx.backup.v1" || typeof v.createdAt !== "string" || !Number.isFinite(Date.parse(v.createdAt)) || !("payload" in v)) {
    throw new Error("BACKUP_SCHEMA_MISMATCH");
  }
  return v as unknown as BackupEnvelope<T>;
}

export function buildTelegramBotStartLink(botUsername: string, payloadUrl: string): string {
  const username = botUsername.replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{5,32}$/.test(username)) throw new Error("INVALID_BOT_USERNAME");
  const url = new URL(payloadUrl);
  if (url.protocol !== "https:" || !url.hostname) throw new Error("HTTPS_PAYLOAD_URL_REQUIRED");
  return "https://t.me/" + username + "?start=" + encodeURIComponent(url.toString());
}
