import { connect } from "cloudflare:sockets";

const MAX_NODES = 200;
const MAX_CANDIDATES = 900;
const MAX_SOURCE_BYTES = 2_000_000;
const CACHE_KEY = "published:free";
const ALLOWED = new Set(["vless:", "vmess:", "trojan:", "ss:"]);
const SOURCES = [
  "https://raw.githubusercontent.com/kasesm/Free-Config/refs/heads/main/all_raw.txt",
  "https://raw.githubusercontent.com/mahdibland/V2RayAggregator/master/sub/sub_merge.txt",
  "https://raw.githubusercontent.com/ALIILAPRO/v2rayNG-Config/main/server.txt"
];

function b64decode(input) {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    return atob(normalized);
  } catch { return ""; }
}
async function readTextLimited(response, maxBytes) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    try { await response.body?.cancel(); } catch {}
    throw new Error("source response exceeds byte limit");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error("source response exceeds byte limit");
    }
    return text;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new Error("source response exceeds byte limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function expandFeed(raw) {
  const text = raw.trim();
  const lines = text.split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
  const candidates = lines.filter(x => /^(vless|vmess|trojan|ss):\/\//i.test(x));
  if (candidates.length) return candidates;
  const decoded = b64decode(text);
  if (decoded && /(?:vless|vmess|trojan|ss):\/\//i.test(decoded)) {
    return decoded.split(/[\r\n]+/).map(x => x.trim()).filter(x => /^(vless|vmess|trojan|ss):\/\//i.test(x));
  }
  return [];
}
function parseNode(uri) {
  try {
    const scheme = uri.slice(0, uri.indexOf(":") + 1).toLowerCase();
    if (!ALLOWED.has(scheme)) return null;
    let host = "", port = 0;
    if (scheme === "vmess:") {
      const raw = b64decode(uri.slice(8));
      const data = JSON.parse(raw);
      host = String(data.add || "");
      port = Number(data.port || 0);
    } else {
      const u = new URL(uri);
      host = u.hostname;
      port = Number(u.port || (u.protocol === "trojan:" || u.protocol === "vless:" || u.protocol === "ss:" ? 443 : 0));
    }
    if (!host || /[\s\/:?#@]/.test(host) || host.includes("://") ||
        !Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (host.length > 253 || host.startsWith(".") || host.endsWith(".")) return null;
    if (/^(localhost|example\.com|your_server|server_address)$/i.test(host)) return null;
    return { host: host.toLowerCase(), port, protocol: scheme.slice(0, -1) };
  } catch { return null; }
}
function idFor(uri) {
  let h = 2166136261;
  for (let i = 0; i < uri.length; i++) h = Math.imul(h ^ uri.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}
async function tcpProbe(host, port) {
  const started = Date.now();
  let socket;
  let timeoutId;
  try {
    socket = connect({ hostname: host, port }, { secureTransport: "off", allowHalfOpen: false });
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error("timeout")), 2800); })
    ]);
    const ms = Date.now() - started;
    try { socket.close(); } catch {}
    return ms;
  } catch {
    try { socket?.close(); } catch {}
    return null;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}
async function refresh(env) {
  const startedAt = new Date().toISOString();
  const inserted = await env.DB.prepare("INSERT INTO refresh_runs(started_at) VALUES (?)").bind(startedAt).run();
  const runId = inserted.meta.last_row_id;
  try {
    const responses = await Promise.all(SOURCES.map(async source => {
      try {
        const r = await fetch(source, { headers: { "user-agent": "ZERYNX-Config-Engine/1.0" }, signal: AbortSignal.timeout(9000) });
        if (!r.ok) return { source, lines: [] };
        const raw = await readTextLimited(r, MAX_SOURCE_BYTES);
        return { source, lines: expandFeed(raw) };
      } catch { return { source, lines: [] }; }
    }));
    const buckets = responses.map(feed => feed.lines.map(uri => ({ uri, source: feed.source })));
    const unique = new Map();
    for (let cursor = 0; cursor < 10000 && unique.size < MAX_CANDIDATES * 3; cursor++) {
      let added = false;
      for (const bucket of buckets) {
        const item = bucket[cursor];
        if (item && !unique.has(item.uri)) { unique.set(item.uri, item.source); added = true; }
        if (unique.size >= MAX_NODES * 3) break;
      }
      if (!added) break;
    }
    const candidates = [...unique.entries()].map(([uri, source]) => {
      const parsed = parseNode(uri);
      return parsed ? { uri, source, ...parsed, id: idFor(uri) } : null;
    }).filter(Boolean).slice(0, MAX_CANDIDATES);
    const tested = await mapLimit(candidates, 60, async node => ({
      ...node, latency: await tcpProbe(node.host, node.port)
    }));
    const alive = tested.filter(n => n.latency !== null && n.latency < 1800)
      .sort((a,b) => a.latency - b.latency).slice(0, MAX_NODES);
    if (!alive.length) {
      const now = new Date().toISOString();
      await env.DB.prepare("UPDATE refresh_runs SET finished_at=?, fetched=?, valid=?, reachable=0, published=0, error=? WHERE id=?")
        .bind(now, unique.size, candidates.length, "No TCP-reachable candidates; previous published pool preserved", runId).run();
      const previous = await env.CACHE.get(CACHE_KEY, "json");
      return { generatedAt: previous?.generatedAt || null, total: previous?.total || 0,
        tested: candidates.length, reachable: 0, preservedPreviousPool: !!previous?.nodes?.length,
        sources: responses.map(feed => ({ source: feed.source, parsedLines: feed.lines.length })),
        samples: tested.slice(0, 12).map(n => ({ host:n.host, port:n.port, protocol:n.protocol, latencyMs:n.latency })) };
    }
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM nodes"),
      ...alive.map(n => env.DB.prepare(
        "INSERT OR REPLACE INTO nodes(id,uri,protocol,host,port,latency_ms,status,checked_at,source) VALUES(?,?,?,?,?,?,?,?,?)"
      ).bind(n.id,n.uri,n.protocol,n.host,n.port,n.latency,"tcp_reachable",now,n.source))
    ]);
    const payload = {
      generatedAt: now,
      total: alive.length,
      tested: candidates.length,
      sources: responses.map(feed => ({ source: feed.source, parsedLines: feed.lines.length })),
      samples: tested.slice(0, 10).map(n => ({ host:n.host, port:n.port, protocol:n.protocol, latencyMs:n.latency })),
      nodes: alive.map(n => ({ id:n.id, uri:n.uri, protocol:n.protocol, latencyMs:n.latency }))
    };
    await env.CACHE.put(CACHE_KEY, JSON.stringify(payload), { expirationTtl: 1200 });
    await env.DB.prepare("UPDATE refresh_runs SET finished_at=?, fetched=?, valid=?, reachable=?, published=? WHERE id=?")
      .bind(now, unique.size, candidates.length, alive.length, alive.length, runId).run();
    return payload;
  } catch (e) {
    await env.DB.prepare("UPDATE refresh_runs SET finished_at=?, error=? WHERE id=?")
      .bind(new Date().toISOString(), String(e).slice(0,500), runId).run();
    throw e;
  }
}
async function probeDiagnostic(host, port) {
  let socket;
  let timeoutId;
  try {
    socket = connect({ hostname: host, port }, { secureTransport: "off", allowHalfOpen: false });
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error("timeout")), 3500); })
    ]);
    try { socket.close(); } catch {}
    return { host, port, ok: true };
  } catch (e) {
    try { socket?.close(); } catch {}
    return { host, port, ok: false, error: String(e).slice(0, 180) };
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}
function json(data, status=200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", "access-control-allow-origin":"*" } });
}
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(binary);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null,{headers:{"access-control-allow-origin":"*","access-control-allow-methods":"GET,OPTIONS","access-control-allow-headers":"content-type"}});
    if (url.pathname === "/api/health") return json({ ok:true, service:"ZERYNX Config Engine", version:"1.0.2", time:new Date().toISOString() });
    if (url.pathname === "/api/diag") {
      const probes = await Promise.all([
        probeDiagnostic("cloudflare.com",443),
        probeDiagnostic("google.com",443),
        probeDiagnostic("github.com",443),
        probeDiagnostic("cloudflare.com",80)
      ]);
      return json({ ok:true, probes });
    }
    if (url.pathname === "/api/stats") {
      const data = await env.CACHE.get(CACHE_KEY, "json");
      const run = await env.DB.prepare("SELECT started_at,finished_at,fetched,valid,reachable,published,error FROM refresh_runs ORDER BY id DESC LIMIT 1").first();
      return json({ ok:true, data, lastRun:run });
    }
    if (url.pathname === "/sub/free") {
      const data = await env.CACHE.get(CACHE_KEY, "json");
      if (!data?.nodes?.length) return json({ ok:false, error:"هنوز کانفیگ سالمی پس از بررسی موتور منتشر نشده است." }, 503);
      const body = data.nodes.map(n => n.uri).join("\n");
      return new Response(toBase64(body), { headers: {
        "content-type":"text/plain; charset=utf-8",
        "content-disposition":'inline; filename="ZERYNX-FREE.txt"',
        "cache-control":"public, max-age=60",
        "profile-title":"base64:WkVSWU5YIEZSRUUgQ09ORklH",
        "subscription-userinfo": "upload=0; download=0; total=0; expire=0"
      }});
    }
    if (url.pathname === "/api/refresh" && request.method === "POST") {
      const key = request.headers.get("authorization") || "";
      if (!env.REFRESH_KEY || key !== "Bearer " + env.REFRESH_KEY) return json({ok:false},401);
      return json(await refresh(env));
    }
    return json({ ok:false, error:"not_found" },404);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(refresh(env));
  }
};