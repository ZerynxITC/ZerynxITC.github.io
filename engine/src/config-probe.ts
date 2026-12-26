import { isPublicIPv4 } from "./dns-resolver.ts";
import { sha224Hex } from "./sha224.ts";
import { ShadowsocksAeadClient } from "./shadowsocks-aead.ts";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,160}$/;
const PROFILE_IDS = new Set(["balanced", "low-latency", "stable", "mobile", "compatibility", "low-overhead", "reconnect", "fallback"]);

interface ProbeEnv {
  ENGINE_BASE_URL?: string;
  PROBE_TOKEN?: string;
  EDGE_HOST_ALLOWLIST?: string;
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function readBoundedBody(request: Request, limit: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
  });
}

export function normalizeEngineBase(value: string): URL {
  const base = new URL(String(value || ""));
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash ||
      base.pathname !== "/" || !base.hostname || base.hostname === "localhost" ||
      base.hostname.endsWith(".local")) {
    throw new TypeError("INVALID_ENGINE_BASE_URL");
  }
  return base;
}

const ROUTE_PREFIXES = ["de", "gb", "us", "tr", "global"] as const;
type ValidatedProfile = { protocol: "vless" | "trojan" | "shadowsocks"; profile_id: string; uuid: string; host: string; connect_address: string; port: number; uri: string };

export function parseProbeHostAllowlist(raw: string | undefined, engineHost: string): Set<string> {
  let hosts: string[] = [];
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) hosts = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    hosts = String(raw || "").split(",").map(item => item.trim()).filter(Boolean);
  }
  return new Set([engineHost.toLowerCase(), ...hosts.map(host => host.toLowerCase())]);
}

export function validateConfigUri(line: string, engineHost: string, allowedHosts = new Set([engineHost.toLowerCase()])): ValidatedProfile {
  const uri = new URL(String(line || "").trim());
  const protocol = uri.protocol === "vless:" ? "vless" : uri.protocol === "trojan:" ? "trojan" : uri.protocol === "ss:" ? "shadowsocks" : null;
  if (protocol === "shadowsocks") {
    let decoded = ""; try { decoded = atob(decodeURIComponent(uri.username)); } catch { throw new TypeError("INVALID_SHADOWSOCKS_USERINFO"); }
    const split = decoded.indexOf(":"), password = decoded.slice(split + 1);
    if (split < 1 || decoded.slice(0, split) !== "aes-256-gcm" || !TOKEN_RE.test(password) || Number(uri.port) !== 443 ||
        (!isPublicIPv4(uri.hostname) && !allowedHosts.has(uri.hostname.toLowerCase()))) throw new TypeError("INVALID_SHADOWSOCKS_CREDENTIAL");
    const parts = (uri.searchParams.get("plugin") || "").split(";");
    const options = Object.fromEntries(parts.slice(1).map(part => { const i=part.indexOf("="); return i<0?[part,"true"]:[part.slice(0,i),part.slice(i+1)]; }));
    const host = String(options.host || "").toLowerCase(), path = String(options.path || "");
    if (parts[0] !== "v2ray-plugin" || !parts.includes("tls") || !allowedHosts.has(host) || [...uri.searchParams.keys()].length !== 1) throw new TypeError("INVALID_SHADOWSOCKS_PLUGIN");
    const inner = new URL(path, "https://" + host);
    const match = inner.pathname.match(/^\/api\/v1\/shadowsocks\/([A-Za-z0-9_-]{24,160})\/([a-z0-9-]+)$/);
    if (inner.origin !== "https://" + host || inner.search || inner.hash || !match || match[1] !== password) throw new TypeError("INVALID_SHADOWSOCKS_PATH");
    const profileId = match[2], routePrefix = ROUTE_PREFIXES.find(prefix => profileId.startsWith(prefix + "-"));
    const baseProfile = routePrefix ? profileId.slice(routePrefix.length + 1) : profileId;
    if (!routePrefix || !PROFILE_IDS.has(baseProfile)) throw new TypeError("INVALID_CONFIG_PROFILE_ID");
    return { protocol, profile_id: profileId, uuid: password, host, connect_address: uri.hostname.toLowerCase(), port: Number(uri.port), uri: line };
  }
  const uuid = uri.username.toLowerCase();
  const host = String(uri.searchParams.get("host") || "").toLowerCase();
  const sni = String(uri.searchParams.get("sni") || "").toLowerCase();
  const pathValue = uri.searchParams.get("path") || "";
  const validCredential = protocol === "vless" ? UUID_RE.test(uuid) : (UUID_RE.test(uuid) || /^[0-9a-f]{56}$/.test(uuid));
  if (!protocol || !validCredential || Number(uri.port) !== 443 || !allowedHosts.has(host) ||
      sni !== host || uri.searchParams.get("security") !== "tls" || uri.searchParams.get("type") !== "ws" ||
      (!isPublicIPv4(uri.hostname) && !allowedHosts.has(uri.hostname.toLowerCase())) ||
      uri.username === "" || (uri.password !== "" && uri.password !== null)) {
    throw new TypeError("INVALID_CONFIG_ENDPOINT_HEADER");
  }
  const allowedParams = protocol === "vless"
    ? new Set(["encryption","security","sni","fp","alpn","type","host","path"])
    : new Set(["security","sni","fp","alpn","type","host","path"]);
  if ([...uri.searchParams.keys()].some(key => !allowedParams.has(key))) throw new TypeError("INVALID_CONFIG_PARAMETERS");
  if (protocol === "vless" && uri.searchParams.get("encryption") !== "none") throw new TypeError("INVALID_VLESS_ENCRYPTION");
  if (uri.searchParams.get("fp") && uri.searchParams.get("fp") !== "chrome") throw new TypeError("INVALID_TLS_FINGERPRINT");
  if (uri.searchParams.get("alpn") && uri.searchParams.get("alpn") !== "http/1.1") throw new TypeError("INVALID_ALPN");
  const inner = new URL(pathValue, "https://" + host);
  if (inner.origin !== "https://" + host || inner.hash || inner.username || inner.password) throw new TypeError("INVALID_CONFIG_PATH");
  const expectedPrefix = protocol === "vless" ? "/api/v1/connect/" : "/api/v1/trojan/";
  let profileId = "";
  if (protocol === "vless" && inner.pathname === "/api/v1/connect" &&
      [...inner.searchParams.keys()].length === 1 && inner.searchParams.has("profile")) {
    profileId = inner.searchParams.get("profile") || "";
  } else {
    if (inner.search || !inner.pathname.startsWith(expectedPrefix)) throw new TypeError("INVALID_CONFIG_PATH");
    profileId = inner.pathname.slice(expectedPrefix.length);
  }
  const routePrefix = ROUTE_PREFIXES.find(prefix => profileId.startsWith(prefix + "-"));
  const baseProfile = routePrefix ? profileId.slice(routePrefix.length + 1) : profileId;
  if (!PROFILE_IDS.has(baseProfile) || (routePrefix === undefined && inner.pathname !== "/api/v1/connect")) {
    throw new TypeError("INVALID_CONFIG_PROFILE_ID");
  }
  return { protocol, profile_id: profileId, uuid, host, connect_address: uri.hostname.toLowerCase(), port: Number(uri.port), uri: line };
}

export function validateConfigFeed(encodedFeed: string, engineHost: string, allowedHosts = new Set([engineHost.toLowerCase()])) {
  const decoded = atob(String(encodedFeed || "").trim());
  const lines = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 1 || lines.length > 24) throw new TypeError("INVALID_PROFILE_COUNT");
  const profiles = lines.map(line => validateConfigUri(line, engineHost, allowedHosts));
  const vless = profiles.filter(profile => profile.protocol === "vless");
  const trojan = profiles.filter(profile => profile.protocol === "trojan");
  const shadowsocks = profiles.filter(profile => profile.protocol === "shadowsocks");
  if ((lines.length === 24 && (vless.length !== 8 || trojan.length !== 8 || shadowsocks.length !== 8)) ||
      (lines.length === 16 && (vless.length !== 8 || trojan.length !== 8 || shadowsocks.length !== 0)) ||
      (lines.length < 16 && (vless.length !== lines.length || trojan.length !== 0 || shadowsocks.length !== 0))) {
    throw new TypeError("INVALID_PROTOCOL_DISTRIBUTION");
  }
  for (const group of [vless, trojan, shadowsocks]) {
    if (new Set(group.map(profile => profile.profile_id)).size !== group.length) throw new TypeError("DUPLICATE_PROTOCOL_PROFILE");
  }
  const warnings = profiles.filter(profile => !new URL(profile.uri).searchParams.get("fp") || !new URL(profile.uri).searchParams.get("alpn"))
    .map(profile => profile.profile_id + ":legacy_client_hints_missing");
  return { valid: true as const, count: profiles.length, vless_count: vless.length, trojan_count: trojan.length, shadowsocks_count: shadowsocks.length, profiles, warnings };
}

export function buildVlessProbePacket(uuid: string, targetHost = "example.com"): Uint8Array {
  const normalized = String(uuid || "").toLowerCase().replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/.test(normalized)) throw new TypeError("INVALID_PROBE_UUID");
  const hostname = String(targetHost || "").trim().toLowerCase();
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname) ||
      hostname === "localhost" || hostname.endsWith(".local") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    throw new TypeError("INVALID_PROBE_TARGET");
  }
  const uuidBytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) uuidBytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  const domain = new TextEncoder().encode(hostname);
  const payload = new TextEncoder().encode("HEAD / HTTP/1.1\r\nHost: " + hostname + "\r\nConnection: close\r\n\r\n");
  const packet = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 1 + domain.length + payload.length);
  let offset = 0;
  packet[offset++] = 0;
  packet.set(uuidBytes, offset); offset += 16;
  packet[offset++] = 0; // no addons
  packet[offset++] = 1; // TCP
  packet[offset++] = 0; packet[offset++] = 80;
  packet[offset++] = 2; // domain address
  packet[offset++] = domain.length;
  packet.set(domain, offset); offset += domain.length;
  packet.set(payload, offset);
  if (packet[0] !== 0 || packet[17] !== 0 || packet[18] !== 1 || packet[19] !== 0 || packet[20] !== 80 ||
      packet[21] !== 2 || packet[22] !== domain.length || packet.byteLength <= 23 + domain.length) {
    throw new Error("VLESS_PROBE_PACKET_INVALID");
  }
  return packet;
}

async function testVlessTunnel(uri: string, targetHost: string, timeoutMs = 4000): Promise<{ ok: true; status_line: string; latency_ms: number }> {
  const config = new URL(uri);
  const endpointHost = String(config.searchParams.get("host") || "");
  const endpoint = new URL(config.searchParams.get("path") || "", "https://" + endpointHost);
  const started = Date.now();
  const handshakeAbort = new AbortController();
  const handshakeTimer = setTimeout(() => handshakeAbort.abort(), 5000);
  let response: Response;
  try {
    response = await fetch(endpoint.toString(), {
      method: "GET",
      headers: { Upgrade: "websocket", "User-Agent": "ZERYNX-Radar-Probe/1.0 (+https://github.com/ZerynxITC/ZerynxITC.github.io)" },
      redirect: "manual",
      signal: handshakeAbort.signal
    });
  } finally {
    clearTimeout(handshakeTimer);
  }
  const socket = (response as Response & { webSocket?: WebSocket | null }).webSocket;
  if (response.status !== 101 || !socket) throw new Error("VLESS_WEBSOCKET_HANDSHAKE_FAILED_" + response.status);
  socket.binaryType = "arraybuffer";
  socket.accept({ allowHalfOpen: true });
  try {
    const statusPromise = new Promise<string>((resolve, reject) => {
      let received = new Uint8Array(0);
      let settled = false;
      const finish = (error?: Error, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(value || "");
      };
      const timer = setTimeout(() => finish(new Error("VLESS_TCP_RESPONSE_TIMEOUT")), timeoutMs);
      socket.addEventListener("message", async (event: MessageEvent) => {
        try {
          const chunk = typeof event.data === "string"
            ? new TextEncoder().encode(event.data)
            : event.data instanceof ArrayBuffer
              ? new Uint8Array(event.data)
              : new Uint8Array(await (event.data as Blob).arrayBuffer());
          const combined = new Uint8Array(received.length + chunk.length);
          combined.set(received);
          combined.set(chunk, received.length);
          received = combined;
          const text = new TextDecoder().decode(received);
          const match = text.match(/HTTP\/1\.[01] \d{3} [^\r\n]*/);
          if (match) finish(undefined, match[0]);
          else if (received.length > 8192) finish(new Error("VLESS_TCP_RESPONSE_INVALID"));
        } catch {
          finish(new Error("VLESS_TCP_RESPONSE_INVALID"));
        }
      });
      socket.addEventListener("error", () => finish(new Error("VLESS_WEBSOCKET_ERROR")));
      socket.addEventListener("close", () => finish(new Error("VLESS_WEBSOCKET_CLOSED_BEFORE_HTTP_RESPONSE")));
    });
    socket.send(buildVlessProbePacket(config.username, targetHost));
    const statusLine = await statusPromise;
    socket.close(1000);
    return { ok: true, status_line: statusLine, latency_ms: Date.now() - started };
  } catch (error) {
    try { socket.close(1011); } catch {}
    throw error;
  }
}

export function buildTrojanProbePacket(credential: string, targetHost = "example.com"): Uint8Array {
  const normalizedCredential = String(credential || "").toLowerCase();
  const authHash = /^[0-9a-f]{56}$/.test(normalizedCredential)
    ? normalizedCredential
    : UUID_RE.test(normalizedCredential) ? sha224Hex(normalizedCredential) : "";
  if (!authHash) throw new TypeError("INVALID_PROBE_CREDENTIAL");
  const hostname = String(targetHost || "").trim().toLowerCase();
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname) ||
      hostname === "localhost" || hostname.endsWith(".local") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    throw new TypeError("INVALID_PROBE_TARGET");
  }
  const auth = new TextEncoder().encode(authHash + "\r\n");
  const domain = new TextEncoder().encode(hostname);
  const payload = new TextEncoder().encode("HEAD / HTTP/1.1\r\nHost: " + hostname + "\r\nConnection: close\r\n\r\n");
  const packet = new Uint8Array(auth.length + 1 + 1 + 1 + domain.length + 2 + 2 + payload.length);
  let offset = 0;
  packet.set(auth, offset); offset += auth.length;
  packet[offset++] = 1; packet[offset++] = 3; packet[offset++] = domain.length;
  packet.set(domain, offset); offset += domain.length;
  packet[offset++] = 0; packet[offset++] = 80; packet[offset++] = 13; packet[offset++] = 10;
  packet.set(payload, offset);
  return packet;
}

async function testTrojanTunnel(uri: string, targetHost: string, timeoutMs = 4000): Promise<{ ok: true; status_line: string; latency_ms: number }> {
  const config = new URL(uri);
  const endpointHost = String(config.searchParams.get("host") || "");
  const endpoint = new URL(config.searchParams.get("path") || "", "https://" + endpointHost);
  const started = Date.now();
  const response = await fetch(endpoint.toString(), {
    method: "GET",
    headers: { Upgrade: "websocket", "User-Agent": "ZERYNX-Radar-Probe/1.0 (+https://github.com/ZerynxITC/ZerynxITC.github.io)" },
    redirect: "manual",
    signal: AbortSignal.timeout(5000)
  });
  const socket = (response as Response & { webSocket?: WebSocket | null }).webSocket;
  if (response.status !== 101 || !socket) throw new Error("TROJAN_WEBSOCKET_HANDSHAKE_FAILED_" + response.status);
  socket.binaryType = "arraybuffer";
  socket.accept({ allowHalfOpen: true });
  try {
    const statusPromise = new Promise<string>((resolve, reject) => {
      let received = new Uint8Array(0), settled = false;
      const finish = (error?: Error, value?: string) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) reject(error); else resolve(value || "");
      };
      const timer = setTimeout(() => finish(new Error("TROJAN_TCP_RESPONSE_TIMEOUT")), timeoutMs);
      socket.addEventListener("message", async (event: MessageEvent) => {
        try {
          const chunk = typeof event.data === "string" ? new TextEncoder().encode(event.data) :
            event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : new Uint8Array(await (event.data as Blob).arrayBuffer());
          const combined = new Uint8Array(received.length + chunk.length);
          combined.set(received); combined.set(chunk, received.length); received = combined;
          const match = new TextDecoder().decode(received).match(/HTTP\/1\.[01] \d{3} [^\r\n]*/);
          if (match) finish(undefined, match[0]);
          else if (received.length > 8192) finish(new Error("TROJAN_TCP_RESPONSE_INVALID"));
        } catch { finish(new Error("TROJAN_TCP_RESPONSE_INVALID")); }
      });
      socket.addEventListener("error", () => finish(new Error("TROJAN_WEBSOCKET_ERROR")));
      socket.addEventListener("close", () => finish(new Error("TROJAN_WEBSOCKET_CLOSED_BEFORE_HTTP_RESPONSE")));
    });
    socket.send(buildTrojanProbePacket(config.username, targetHost));
    const statusLine = await statusPromise;
    socket.close(1000);
    return { ok: true, status_line: statusLine, latency_ms: Date.now() - started };
  } catch (error) {
    try { socket.close(1011); } catch {}
    throw error;
  }
}


async function testShadowsocksTunnel(uri: string, targetHost: string, timeoutMs = 4000): Promise<{ ok: true; status_line: string; latency_ms: number }> {
  const config = new URL(uri), decoded = atob(decodeURIComponent(config.username)), split = decoded.indexOf(":");
  if (split < 1 || decoded.slice(0, split) !== "aes-256-gcm") throw new Error("INVALID_SHADOWSOCKS_CREDENTIAL");
  const password = decoded.slice(split + 1), parts = (config.searchParams.get("plugin") || "").split(";");
  const options = Object.fromEntries(parts.slice(1).map(part => { const i=part.indexOf("="); return i<0?[part,"true"]:[part.slice(0,i),part.slice(i+1)]; }));
  const endpoint = new URL(String(options.path || ""), "https://" + String(options.host || ""));
  const started = Date.now();
  const response = await fetch(endpoint.toString(), { method:"GET", headers:{ Upgrade:"websocket", "User-Agent":"ZERYNX-Radar-Probe/1.0" }, redirect: "manual", signal:AbortSignal.timeout(5000) });
  const socket = (response as Response & { webSocket?: WebSocket | null }).webSocket;
  if (response.status !== 101 || !socket) throw new Error("SHADOWSOCKS_WEBSOCKET_HANDSHAKE_FAILED_" + response.status);
  socket.binaryType = "arraybuffer"; socket.accept({ allowHalfOpen:true });
  const client = new ShadowsocksAeadClient(password);
  try {
    const statusPromise = new Promise<string>((resolve,reject) => {
      let received = new Uint8Array(0), settled = false;
      const finish = (error?:Error,value?:string) => { if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(value||""); };
      const timer = setTimeout(()=>finish(new Error("SHADOWSOCKS_TCP_RESPONSE_TIMEOUT")),timeoutMs);
      socket.addEventListener("message",async event=>{
        try {
          const chunk = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : event.data instanceof Blob ? new Uint8Array(await event.data.arrayBuffer()) : new TextEncoder().encode(String(event.data));
          const plain = await client.decodeResponse(chunk);
          const joined = new Uint8Array(received.length + plain.length);joined.set(received);joined.set(plain,received.length);received=joined;
          const match = new TextDecoder().decode(received).match(/HTTP\/1\.[01] \d{3} [^\r\n]*/);
          if(match)finish(undefined,match[0]);else if(received.length>8192)finish(new Error("SHADOWSOCKS_TCP_RESPONSE_INVALID"));
        } catch(error) { finish(error instanceof Error?error:new Error("SHADOWSOCKS_DECRYPT_FAILED")); }
      });
      socket.addEventListener("error",()=>finish(new Error("SHADOWSOCKS_WEBSOCKET_ERROR")));
      socket.addEventListener("close",()=>finish(new Error("SHADOWSOCKS_WEBSOCKET_CLOSED_BEFORE_HTTP_RESPONSE")));
    });
    const payload = new TextEncoder().encode("HEAD / HTTP/1.1\r\nHost: "+targetHost+"\r\nConnection: close\r\n\r\n");
    socket.send(await client.encodeRequest(targetHost,80,payload));
    const statusLine = await statusPromise;socket.close(1000);client.close();
    return {ok:true,status_line:statusLine,latency_ms:Date.now()-started};
  } catch(error) { try{socket.close(1011);}catch{}client.close();throw error; }
}

async function safeFetch(url: URL, timeoutMs = 5000): Promise<Response> {
  return fetch(url.toString(), {
    method: "GET",
    headers: { accept: "application/json,text/plain", "cache-control": "no-cache", "user-agent": "ZERYNX-Radar-Probe/1.0 (+https://github.com/ZerynxITC/ZerynxITC.github.io)" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  });
}

export default {
  async fetch(request: Request, env: ProbeEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/")){
      const ready = String(env.PROBE_TOKEN || "").length >= 32 && Boolean(env.ENGINE_BASE_URL);
      return json({ ok: ready, role: "tester", service: "ZERYNX Config Probe", status: ready ? "ready" : "configuration_missing", tunnel_tested: false, endpoints:{health:"GET /health",config_test:"POST /probe/config",subscription_test:"POST /probe"} }, ready ? 200 : 503);
    }
    if (request.method !== "POST" || !["/probe", "/probe/config"].includes(url.pathname)) return json({ ok: false, error: "NOT_FOUND" }, 404);
    const secret = String(env.PROBE_TOKEN || "");
    const auth = request.headers.get("Authorization") || "";
    if (secret.length < 32) return json({ ok: false, error: "PROBE_TOKEN_NOT_CONFIGURED" }, 503);
    if (!auth.startsWith("Bearer ") || !constantTimeEqual(auth.slice(7).trim(), secret)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
    if (!env.ENGINE_BASE_URL) return json({ ok: false, error: "ENGINE_BASE_URL_NOT_CONFIGURED" }, 503);
    const raw = await readBoundedBody(request, 2048);
    if (raw === null) return json({ ok: false, error: "BODY_TOO_LARGE" }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ ok: false, error: "INVALID_JSON" }, 400);
      body = parsed as Record<string, unknown>;
    } catch { return json({ ok: false, error: "INVALID_JSON" }, 400); }
    const baseForAllowlist = normalizeEngineBase(env.ENGINE_BASE_URL);
    const allowedHosts = parseProbeHostAllowlist(env.EDGE_HOST_ALLOWLIST, baseForAllowlist.hostname);
    if (url.pathname === "/probe/config") {
      const configLine = typeof body.config === "string" ? body.config.trim() : "";
      if (!configLine || configLine.length > 2048) return json({ ok: false, error: "INVALID_CONFIG" }, 400);
      try {
        const profile = validateConfigUri(configLine, baseForAllowlist.hostname, allowedHosts);
        const result = profile.protocol === "vless"
          ? await testVlessTunnel(profile.uri, "example.com", 4000)
          : profile.protocol === "trojan" ? await testTrojanTunnel(profile.uri, "example.com", 4000)
          : await testShadowsocksTunnel(profile.uri, "example.com", 4000);
        return json({ ok: result.ok, protocol: profile.protocol, profile_id: profile.profile_id, connect_address: profile.connect_address, status_line: result.status_line, latency_ms: result.latency_ms });
      } catch (error) {
        const message = error instanceof Error ? error.message : "CONFIG_TEST_FAILED";
        return json({ ok: false, error: message, timeout: /TIMEOUT/i.test(message) }, 422);
      }
    }
    const token = typeof body.subscription_token === "string" ? body.subscription_token.trim() : "";
    if (!TOKEN_RE.test(token)) return json({ ok: false, error: "INVALID_SUBSCRIPTION_TOKEN" }, 400);
    let base: URL;
    try { base = normalizeEngineBase(env.ENGINE_BASE_URL); }
    catch { return json({ ok: false, error: "INVALID_ENGINE_BASE_URL" }, 503); }
    try {
      const [healthResponse, feedResponse] = await Promise.all([
        safeFetch(new URL("/api/v1/health", base)),
        safeFetch(new URL("/api/v1/subscriptions/" + encodeURIComponent(token) + "/feed", base))
      ]);
      if (!healthResponse.ok) return json({ ok: false, stage: "engine_health", http_status: healthResponse.status }, 502);
      const health = await healthResponse.json() as Record<string, unknown>;
      if (health.ok !== true) return json({ ok: false, stage: "engine_health", error: "ENGINE_UNHEALTHY" }, 502);
      if (!feedResponse.ok) return json({ ok: false, stage: "subscription_feed", http_status: feedResponse.status, error: feedResponse.status === 410 ? "SUBSCRIPTION_INACTIVE" : "FEED_UNAVAILABLE" }, 422);
      const feed = await feedResponse.text();
      const report = validateConfigFeed(feed, base.hostname, allowedHosts);
      const targets = ["www.youtube.com", "google.com", "telegram.org"];
      const checks: Array<{ target: string; ok: boolean; status_line?: string; latency_ms?: number; error?: string }> = [];
      for (const target of targets) {
        try {
          const firstVless = report.profiles.find(profile => profile.protocol === "vless");
          if (!firstVless) throw new Error("VLESS_PROFILE_MISSING");
          const result = await testVlessTunnel(firstVless.uri, target, 4000);
          checks.push({ target, ...result });
        } catch (error) {
          checks.push({ target, ok: false, error: error instanceof Error ? error.message : "TARGET_PROBE_FAILED" });
        }
      }
      const reachable = checks.filter((item) => item.ok).length;
      return json({
        ok: reachable > 0,
        stage: "vless_multi_service_probe_completed",
        engine: { status: "healthy", data_plane: health.data_plane || "unknown" },
        configs: report,
        tunnel_test: { profile_id: report.profiles.find(profile => profile.protocol === "vless")?.profile_id || "unknown", transport: "VLESS WebSocket/TCP", targets: checks, reachable, total: checks.length },
        tunnel_tested: true,
        note: "Checks are bounded HTTP HEAD reachability tests through the VLESS TCP tunnel. They do not measure video throughput, Telegram media delivery, UDP/QUIC, or guarantee access from every client ISP. Probe traffic is counted against the subscription."
      });
    } catch (error) {
      return json({ ok: false, stage: "probe_failed", error: error instanceof Error ? error.message : "PROBE_FAILED" }, 502);
    }
  }
};
