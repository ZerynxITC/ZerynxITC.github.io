import type { TransportProfile } from "./transport-profiles";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ROUTE_FLAGS: Record<string, string> = { de: "🇩🇪", gb: "🇬🇧", us: "🇺🇸", tr: "🇹🇷", global: "🌐" };

export interface GeneratedConfig {
  profile_id: string;
  display_name: string;
  uri: string;
  protocol: "vless-ws-tls" | "trojan-ws-tls" | "shadowsocks-ws-tls";
}

function normalizeWorkerHost(value: string): string {
  const host = String(value || "").trim().toLowerCase();
  if (!host || host.length > 253 || host.includes("/") || host.includes("@") || host.includes(":")) {
    throw new TypeError("INVALID_CONFIG_HOST");
  }
  const parsed = new URL("https://" + host);
  if (parsed.hostname !== host || parsed.username || parsed.password || parsed.port || parsed.pathname !== "/") {
    throw new TypeError("INVALID_CONFIG_HOST");
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new TypeError("INVALID_CONFIG_HOST");
  }
  return host;
}

export function buildTransportConfigs(
  clientUuid: string,
  workerHost: string,
  profiles: readonly TransportProfile[],
  port = 443,
  routeCode = "global",
  nameOffset = 0,
  connectAddress = workerHost
): GeneratedConfig[] {
  const uuid = String(clientUuid || "").toLowerCase();
  if (!UUID_RE.test(uuid)) throw new TypeError("INVALID_CLIENT_UUID");
  const host = normalizeWorkerHost(workerHost);
  const address = normalizeWorkerHost(connectAddress);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError("INVALID_CONFIG_PORT");
  if (!Number.isInteger(nameOffset) || nameOffset < 0 || nameOffset > 64) throw new TypeError("INVALID_PROFILE_NAME_OFFSET");
  const normalizedRoute = String(routeCode || "global").trim().toLowerCase();
  if (!/^(de|gb|us|tr|global)$/.test(normalizedRoute)) throw new TypeError("INVALID_ROUTE_CODE");
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 8) throw new TypeError("INVALID_PROFILE_SET");
  const ids = new Set<string>();
  const routeFlag = ROUTE_FLAGS[normalizedRoute] || ROUTE_FLAGS.global;
  const output = profiles.map((profile, index) => {
    const id = String(profile?.id || "");
    const label = String(profile?.label || "").trim();
    if (!/^[a-z0-9-]{2,32}$/.test(id) || !label || label.length > 48 || ids.has(id)) {
      throw new TypeError("INVALID_OR_DUPLICATE_PROFILE");
    }
    ids.add(id);
    const routeProfileId = normalizedRoute + "-" + id;
    const innerPath = new URL("/api/v1/connect/" + routeProfileId, "https://" + host);
    const params = new URLSearchParams({
      encryption: "none",
      security: "tls",
      sni: host,
      fp: "chrome",
      alpn: "http/1.1",
      type: "ws",
      host,
      path: innerPath.pathname + innerPath.search
    });
    const displayName = "ZERYNX-vless-" + (index + nameOffset + 1) + "-" + routeFlag;
    const uri = "vless://" + uuid + "@" + address + ":" + port + "?" + params.toString() + "#" + encodeURIComponent(displayName);
    validateTransportConfig(uri, uuid, host, routeProfileId, port, address);
    return { profile_id: routeProfileId, display_name: displayName, uri, protocol: "vless-ws-tls" as const };
  });
  if (new Set(output.map((item) => item.uri)).size !== output.length) {
    throw new Error("DUPLICATE_GENERATED_CONFIG");
  }
  return output;
}

export function buildTrojanConfigs(
  password: string,
  workerHost: string,
  profiles: readonly TransportProfile[],
  port = 443,
  routeCode = "global",
  nameOffset = 0,
  connectAddress = workerHost
): GeneratedConfig[] {
  const secret = String(password || "");
  if (!UUID_RE.test(secret)) throw new TypeError("INVALID_TROJAN_PASSWORD");
  const host = normalizeWorkerHost(workerHost);
  const address = normalizeWorkerHost(connectAddress);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError("INVALID_CONFIG_PORT");
  if (!Number.isInteger(nameOffset) || nameOffset < 0 || nameOffset > 64) throw new TypeError("INVALID_PROFILE_NAME_OFFSET");
  const normalizedRoute = String(routeCode || "global").trim().toLowerCase();
  if (!/^(de|gb|us|tr|global)$/.test(normalizedRoute)) throw new TypeError("INVALID_ROUTE_CODE");
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 8) throw new TypeError("INVALID_PROFILE_SET");
  const ids = new Set<string>();
  const routeLabel = ROUTE_LABELS[normalizedRoute] || ROUTE_LABELS.global;
  return profiles.map((profile, index) => {
    const id = String(profile?.id || "");
    const label = String(profile?.label || "").trim();
    if (!/^[a-z0-9-]{2,32}$/.test(id) || !label || label.length > 48 || ids.has(id)) throw new TypeError("INVALID_OR_DUPLICATE_PROFILE");
    ids.add(id);
    const routeProfileId = normalizedRoute + "-" + id;
    const path = "/api/v1/trojan/" + routeProfileId;
    const params = new URLSearchParams({ security: "tls", sni: host, type: "ws", host, path });
    const displayName = "ZERYNX-Trojan-" + (index + nameOffset + 1) + "-" + routeFlag;
    const uri = "trojan://" + secret + "@" + address + ":" + port + "?" + params.toString() + "#" + encodeURIComponent(displayName);
    const parsed = new URL(uri);
    if (parsed.protocol !== "trojan:" || parsed.username !== secret || parsed.hostname !== address || Number(parsed.port) !== port ||
        parsed.searchParams.get("security") !== "tls" || parsed.searchParams.get("type") !== "ws" ||
        parsed.searchParams.get("host") !== host || parsed.searchParams.get("sni") !== host || parsed.searchParams.get("path") !== path) {
      throw new Error("GENERATED_TROJAN_CONFIG_INVALID");
    }
    return { profile_id: routeProfileId, display_name: displayName, uri, protocol: "trojan-ws-tls" as const };
  });
}


export function buildShadowsocksConfigs(
  password: string,
  workerHost: string,
  profiles: readonly TransportProfile[],
  port = 443,
  routeCode = "global",
  nameOffset = 0,
  connectAddress = workerHost
): GeneratedConfig[] {
  const secret = String(password || "");
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) throw new TypeError("INVALID_SHADOWSOCKS_PASSWORD");
  const host = normalizeWorkerHost(workerHost);
  const address = normalizeWorkerHost(connectAddress);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError("INVALID_CONFIG_PORT");
  const normalizedRoute = String(routeCode || "global").trim().toLowerCase();
  if (!/^(de|gb|us|tr|global)$/.test(normalizedRoute)) throw new TypeError("INVALID_ROUTE_CODE");
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 8) throw new TypeError("INVALID_PROFILE_SET");
  const routeLabel = ROUTE_LABELS[normalizedRoute] || ROUTE_LABELS.global;
  return profiles.map((profile,index) => {
    const profileId = normalizedRoute + "-" + String(profile?.id || "");
    if (!/^[a-z0-9-]{2,64}$/.test(profileId)) throw new TypeError("INVALID_OR_DUPLICATE_PROFILE");
    const path = "/api/v1/shadowsocks/" + secret + "/" + profileId;
    const methodPassword = btoa("aes-256-gcm:" + secret);
    const plugin = "v2ray-plugin;tls;host=" + host + ";path=" + path;
    const params = new URLSearchParams({ plugin });
    const displayName = "ZERYNX-ss-" + (index + nameOffset + 1) + "-" + routeFlag;
    const uri = "ss://" + methodPassword + "@" + address + ":" + port + "?" + params.toString() + "#" + encodeURIComponent(displayName);
    return { profile_id: profileId, display_name: displayName, uri, protocol: "shadowsocks-ws-tls" as const };
  });
}

export function validateTransportConfig(
  uri: string,
  expectedUuid: string,
  expectedHost: string,
  expectedProfile: string,
  expectedPort = 443,
  expectedAddress = expectedHost
): true {
  const parsed = new URL(uri);
  if (parsed.protocol !== "vless:" || parsed.username !== expectedUuid.toLowerCase() ||
      parsed.hostname !== expectedAddress.toLowerCase() || Number(parsed.port) !== expectedPort ||
      parsed.searchParams.get("encryption") !== "none" || parsed.searchParams.get("security") !== "tls" ||
      parsed.searchParams.get("sni") !== expectedHost.toLowerCase() ||
      parsed.searchParams.get("fp") !== "chrome" || parsed.searchParams.get("alpn") !== "http/1.1" ||
      parsed.searchParams.get("type") !== "ws" || parsed.searchParams.get("host") !== expectedHost.toLowerCase()) {
    throw new Error("GENERATED_CONFIG_HEADER_INVALID");
  }
  const inner = new URL(parsed.searchParams.get("path") || "", "https://" + expectedHost);
  if (inner.origin !== "https://" + expectedHost.toLowerCase() ||
      inner.pathname !== "/api/v1/connect/" + expectedProfile || inner.search !== "") {
    throw new Error("GENERATED_CONFIG_TRANSPORT_PATH_INVALID");
  }
  return true;
}
