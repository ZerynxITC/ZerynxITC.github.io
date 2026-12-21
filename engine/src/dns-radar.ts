export const DNS_RADAR_PROVIDERS = [
  { name: "cloudflare", endpoint: "https://cloudflare-dns.com/dns-query" },
  { name: "google", endpoint: "https://dns.google/dns-query" },
  { name: "quad9", endpoint: "https://dns.quad9.net/dns-query" },
  { name: "adguard", endpoint: "https://dns.adguard-dns.com/dns-query" },
  { name: "opendns", endpoint: "https://doh.opendns.com/dns-query" }
] as const;

export interface DnsProviderEvidence {
  provider: string;
  ok: boolean;
  latencyMs: number;
  addresses: string[];
  status: number;
  error?: string;
}

function encodeName(host: string): number[] {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (!labels.length || labels.some(label => !label || label.length > 63 || !/^[a-z0-9-]+$/.test(label))) {
    throw new TypeError("INVALID_DNS_HOST");
  }
  const bytes: number[] = [];
  for (const label of labels) {
    bytes.push(label.length, ...new TextEncoder().encode(label));
  }
  bytes.push(0);
  return bytes;
}

export function buildDnsAQuery(host: string, id: number): Uint8Array {
  const name = encodeName(host);
  const packet = new Uint8Array(12 + name.length + 4);
  const view = new DataView(packet.buffer);
  view.setUint16(0, id & 0xffff);
  view.setUint16(2, 0x0100);
  view.setUint16(4, 1);
  let offset = 12;
  packet.set(name, offset);
  offset += name.length;
  view.setUint16(offset, 1);
  view.setUint16(offset + 2, 1);
  return packet;
}

function skipDnsName(bytes: Uint8Array, start: number): number {
  let cursor = start;
  let end = start;
  let jumped = false;
  let steps = 0;
  while (cursor < bytes.length && steps++ < 128) {
    const length = bytes[cursor];
    if (length === 0) {
      cursor++;
      if (!jumped) end = cursor;
      return end;
    }
    if ((length & 0xc0) === 0xc0) {
      if (cursor + 1 >= bytes.length) throw new Error("DNS_TRUNCATED_POINTER");
      const pointer = ((length & 0x3f) << 8) | bytes[cursor + 1];
      if (pointer >= bytes.length) throw new Error("DNS_INVALID_POINTER");
      if (!jumped) end = cursor + 2;
      cursor = pointer;
      jumped = true;
      continue;
    }
    if ((length & 0xc0) !== 0 || length > 63 || cursor + 1 + length > bytes.length) {
      throw new Error("DNS_INVALID_LABEL");
    }
    cursor += 1 + length;
    if (!jumped) end = cursor;
  }
  throw new Error("DNS_NAME_PARSE_LIMIT");
}

export function parseDnsAResponse(packet: Uint8Array, expectedId?: number): string[] {
  if (packet.length < 12) throw new Error("DNS_RESPONSE_TOO_SHORT");
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  if (expectedId !== undefined && view.getUint16(0) !== (expectedId & 0xffff)) throw new Error("DNS_TRANSACTION_ID_MISMATCH");
  const flags = view.getUint16(2);
  if ((flags & 0x8000) === 0) throw new Error("DNS_NOT_A_RESPONSE");
  if ((flags & 0x000f) !== 0) return [];
  const questions = view.getUint16(4);
  const answers = view.getUint16(6);
  let offset = 12;
  for (let i = 0; i < questions; i++) {
    offset = skipDnsName(packet, offset);
    offset += 4;
    if (offset > packet.length) throw new Error("DNS_TRUNCATED_QUESTION");
  }
  const addresses: string[] = [];
  for (let i = 0; i < answers; i++) {
    offset = skipDnsName(packet, offset);
    if (offset + 10 > packet.length) throw new Error("DNS_TRUNCATED_ANSWER");
    const type = view.getUint16(offset);
    const klass = view.getUint16(offset + 2);
    const dataLength = view.getUint16(offset + 8);
    offset += 10;
    if (offset + dataLength > packet.length) throw new Error("DNS_TRUNCATED_RDATA");
    if (type === 1 && klass === 1 && dataLength === 4) {
      addresses.push([packet[offset],packet[offset+1],packet[offset+2],packet[offset+3]].join("."));
    }
    offset += dataLength;
  }
  return [...new Set(addresses)];
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function validWorkerHost(host: string): boolean {
  if (!host || host.length > 253 || /[^a-z0-9.-]/i.test(host)) return false;
  try {
    const parsed = new URL("https://" + host);
    return parsed.hostname === host.toLowerCase() && parsed.hostname.endsWith(".workers.dev") && !parsed.username && !parsed.password;
  } catch { return false; }
}

export function getRadarProviderNames(coreId: number, radarIndex: number): string[] {
  if (!Number.isInteger(coreId) || coreId < 1 || coreId > 7 || !Number.isInteger(radarIndex) || radarIndex < 1 || radarIndex > 5) throw new RangeError("RADAR_PROVIDER_ASSIGNMENT_OUT_OF_RANGE");
  const start = (coreId + radarIndex - 2) % DNS_RADAR_PROVIDERS.length;
  return [DNS_RADAR_PROVIDERS[start].name, DNS_RADAR_PROVIDERS[(start + 1) % DNS_RADAR_PROVIDERS.length].name];
}

export async function resolveWorkerIPv4Evidence(host: string, providerNames: string[] = DNS_RADAR_PROVIDERS.map(provider => provider.name)): Promise<DnsProviderEvidence[]> {
  if (!validWorkerHost(host)) throw new TypeError("WORKER_HOST_NOT_ALLOWLISTED");
  const selected = DNS_RADAR_PROVIDERS.filter(provider => providerNames.includes(provider.name));
  if (!selected.length || selected.length > DNS_RADAR_PROVIDERS.length) throw new TypeError("DNS_PROVIDER_SET_INVALID");
  return Promise.all(selected.map(async provider => {
    const id = crypto.getRandomValues(new Uint16Array(1))[0];
    const query = buildDnsAQuery(host, id);
    const url = provider.endpoint + "?dns=" + encodeURIComponent(toBase64Url(query));
    const started = Date.now();
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { accept: "application/dns-message", "cache-control": "no-store" },
        redirect: "error",
        signal: AbortSignal.timeout(3000)
      });
      if (!response.ok) return { provider: provider.name, ok: false, latencyMs: Date.now()-started, addresses: [], status: response.status, error: "HTTP_" + response.status };
      const packet = new Uint8Array(await response.arrayBuffer());
      if (packet.length > 8192) return { provider: provider.name, ok: false, latencyMs: Date.now()-started, addresses: [], status: response.status, error: "DNS_RESPONSE_TOO_LARGE" };
      const addresses = parseDnsAResponse(packet, id);
      return { provider: provider.name, ok: addresses.length > 0, latencyMs: Date.now()-started, addresses, status: response.status, ...(addresses.length ? {} : { error: "NO_A_RECORDS" }) };
    } catch (error) {
      return { provider: provider.name, ok: false, latencyMs: Date.now()-started, addresses: [], status: 0, error: error instanceof Error ? error.message.slice(0,120) : "DNS_QUERY_FAILED" };
    }
  }));
}
