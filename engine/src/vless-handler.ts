import { isAllowedVlessDestination, parseVlessRequest } from "./vless-protocol";
import { getTransportProfile } from "./transport-profiles";
import { parseTrojanRequest } from "./trojan-protocol";
import { connectOnce } from "./tcp-optimizer";
import { ShadowsocksAeadStream } from "./shadowsocks-aead";

interface VlessEnv { DB?: D1Database; CONNECT_TIMEOUT_MS?: string; HANDSHAKE_TIMEOUT_MS?: string; MAX_FRAME_BYTES?: string; ACCESS_RECHECK_MS?: string; }
interface TunnelSocket { opened: Promise<unknown>; readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; close(): void; }
type UsageState = { subscriptionId: string; quotaBytes: number | null; expiresAt: string };

const RESERVATION_CHUNK_BYTES = 8 * 1024 * 1024;
const CLIENT_BUFFER_POLL_MS = 8;
const accessCache = new Map<string, { expiresAt: number; active: boolean; pending?: Promise<boolean> }>();

async function subscriptionIsActive(db: D1Database, subscriptionId: string, cacheMs: number): Promise<boolean> {
  const now = Date.now();
  const cached = accessCache.get(subscriptionId);
  if (cached && cached.expiresAt > now) return cached.active;
  if (cached?.pending) return cached.pending;
  const pending = db.prepare(
    "SELECT status, expires_at, quota_bytes, used_bytes FROM subscriptions WHERE id = ? LIMIT 1"
  ).bind(subscriptionId).first<Record<string, unknown>>().then((row) => {
    const active = Boolean(row && row.status === "active" &&
      Date.parse(String(row.expires_at)) > Date.now() &&
      (row.quota_bytes === null || Number(row.used_bytes || 0) < Number(row.quota_bytes)));
    accessCache.set(subscriptionId, { expiresAt: Date.now() + cacheMs, active });
    if (accessCache.size > 4096) {
      const oldest = accessCache.keys().next().value;
      if (oldest) accessCache.delete(oldest);
    }
    return active;
  }).catch(() => {
    accessCache.set(subscriptionId, { expiresAt: Date.now() + cacheMs, active: false });
    return false;
  });
  accessCache.set(subscriptionId, { expiresAt: 0, active: false, pending });
  return pending;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function eventBytes(data: unknown): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  throw new Error("VLESS_BINARY_FRAMES_REQUIRED");
}

export async function handleVlessWebSocket(request: Request, env: VlessEnv, protocol: "vless" | "trojan" | "shadowsocks" = "vless"): Promise<Response> {
  if (!env.DB) return new Response("Service unavailable", { status: 503 });
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("WebSocket upgrade required", { status: 426, headers: { Upgrade: "websocket" } });
  }

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.binaryType = "arraybuffer";
  server.accept({ allowHalfOpen: true });

  let upstream: TunnelSocket | undefined;
  let shadowsocks: ShadowsocksAeadStream | undefined;
  let shadowsocksAuthRow: Record<string, unknown> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let usage: UsageState | undefined;
  let initialized = false;
  let closed = false;
  let shuttingDown = false;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let accessTimer: ReturnType<typeof setInterval> | undefined;
  let sessionHeartbeat: ReturnType<typeof setInterval> | undefined;
  let sessionId: string | null = null;
  const accessCheckMs = Math.max(1000, Math.min(10000, Number(env.ACCESS_RECHECK_MS) || 3000));
  const requestUrl = new URL(request.url);
  const shadowsocksRoute = protocol === "shadowsocks" ? requestUrl.pathname.match(/^\/api\/v1\/shadowsocks\/([A-Za-z0-9_-]{24,160})\/([a-z0-9-]+)$/) : null;
  const pathProfile = protocol === "shadowsocks" ? shadowsocksRoute?.[2] || null : requestUrl.pathname.match(protocol === "vless" ? /^\/api\/v1\/connect\/([a-z0-9-]+)$/ : /^\/api\/v1\/trojan\/([a-z0-9-]+)$/)?.[1] || null;
  const shadowsocksToken = shadowsocksRoute?.[1] || null;
  const requestedProfile = pathProfile ? pathProfile.replace(/^(?:de|gb|us|tr|global)-/, "") : requestUrl.searchParams.get("profile");
  const transportProfile = getTransportProfile(requestedProfile);
  const configuredHandshake = Number(env.HANDSHAKE_TIMEOUT_MS || transportProfile.handshakeTimeoutMs);
  const handshakeTimeoutMs = Math.max(3000, Math.min(30000, Number.isFinite(configuredHandshake) ? configuredHandshake : transportProfile.handshakeTimeoutMs));
  const configuredFrame = Number(env.MAX_FRAME_BYTES || transportProfile.maxFrameBytes);
  const maxFrameBytes = Math.max(65536, Math.min(4 * 1024 * 1024, Number.isFinite(configuredFrame) ? configuredFrame : transportProfile.maxFrameBytes));
  const configuredConnect = Number(env.CONNECT_TIMEOUT_MS || transportProfile.connectTimeoutMs);
  const connectTimeoutMs = Math.max(2500, Math.min(15000, Number.isFinite(configuredConnect) ? configuredConnect : transportProfile.connectTimeoutMs));
  const clientBufferHighWaterBytes = transportProfile.clientBufferHighWaterBytes;
  let shutdownPromise: Promise<void> | undefined;
  let stage = "websocket_setup";
  let uploaded = 0;
  let downloaded = 0;
  let committedUpload = 0;
  let committedDownload = 0;
  let reservedRemaining = 0;
  let writeQueue: Promise<void> = Promise.resolve();
  let flushQueue: Promise<void> = Promise.resolve();

  // Reserve quota atomically in D1 before forwarding bytes. This makes the
  // limit global across concurrent TCP sessions, not merely per WebSocket.
  const reserveQuota = async (requested: number): Promise<number> => {
    if (!usage || requested <= 0) return 0;
    if (Date.parse(usage.expiresAt) <= Date.now()) return 0;
    if (reservedRemaining < requested) {
      // Only revalidate when another quota reservation is required. Existing
      // reserved bytes can be consumed without a cache lookup on every frame;
      // the independent accessTimer still enforces revocation/expiry promptly.
      if (!await subscriptionIsActive(env.DB!, usage.subscriptionId, accessCheckMs)) {
        await shutdown(4003, "subscription expired or revoked");
        return 0;
      }
      const needed = requested - reservedRemaining;
      const target = Math.max(RESERVATION_CHUNK_BYTES, needed);
      const tryReserve = async (amount: number): Promise<boolean> => {
        const now = new Date().toISOString();
        const row = await env.DB!.prepare(
          "UPDATE subscriptions SET used_bytes = used_bytes + ?, updated_at = ? WHERE id = ? AND status = 'active' AND expires_at > ? AND (quota_bytes IS NULL OR used_bytes + ? <= quota_bytes) RETURNING used_bytes"
        ).bind(amount, now, usage!.subscriptionId, now, amount).first<Record<string, unknown>>();
        return Boolean(row);
      };

      if (await tryReserve(target)) {
        reservedRemaining += target;
      } else {
        const current = await env.DB!.prepare(
          "SELECT status, expires_at, quota_bytes, used_bytes FROM subscriptions WHERE id = ? LIMIT 1"
        ).bind(usage.subscriptionId).first<Record<string, unknown>>();
        if (!current || current.status !== "active" || Date.parse(String(current.expires_at)) <= Date.now()) return 0;
        const remaining = current.quota_bytes === null
          ? target
          : Math.max(0, Number(current.quota_bytes) - Number(current.used_bytes || 0));
        const grant = Math.min(target, remaining);
        if (grant > 0 && await tryReserve(grant)) reservedRemaining += grant;
        // Even when no additional quota can be reserved, consume any bytes
        // already reserved by this session before rejecting the rest.
      }
    }

    const allowed = Math.min(requested, reservedRemaining);
    reservedRemaining -= allowed;
    return allowed;
  };

  const releaseUnusedReservation = async (): Promise<void> => {
    if (!usage || reservedRemaining <= 0) return;
    const unused = reservedRemaining;
    reservedRemaining = 0;
    try {
      const now = new Date().toISOString();
      await env.DB!.prepare(
        "UPDATE subscriptions SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE id = ?"
      ).bind(unused, now, usage.subscriptionId).run();
    } catch (error) {
      // A failed refund is conservative: quota may be under-available, but it
      // can never be exceeded by a concurrent session.
      console.error("ZERYNX_QUOTA_RESERVATION_REFUND_FAILURE", error instanceof Error ? error.message : "unknown");
    }
  };

  const shutdown = (code = 1000, reason = "closed"): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = undefined; }
      if (accessTimer) { clearInterval(accessTimer); accessTimer = undefined; }
      if (sessionHeartbeat) { clearInterval(sessionHeartbeat); sessionHeartbeat = undefined; }
      // Persist traffic already forwarded before closing the session. In
      // particular, expiry/revocation must not discard the final usage delta.
      try { await flushUsage(true); }
      catch (error) {
        console.error("ZERYNX_FINAL_USAGE_FLUSH_FAILURE", error instanceof Error ? error.message : "unknown");
      }
      closed = true;
      await releaseUnusedReservation();
      if (sessionId) {
        try { await env.DB!.prepare("DELETE FROM active_sessions WHERE id = ?").bind(sessionId).run(); }
        catch (error) { console.error("ZERYNX_ACTIVE_SESSION_CLEANUP_FAILURE", error instanceof Error ? error.message : "unknown"); }
        sessionId = null;
      }
      try { await upstream?.close(); } catch {}
      try { shadowsocks?.close(); } catch {}
      try {
        if (server.readyState === WebSocket.OPEN || server.readyState === WebSocket.CONNECTING || server.readyState === WebSocket.CLOSING) {
          server.close(code, reason.slice(0, 100));
        }
      } catch {}
    })();
    return shutdownPromise;
  };

  const flushUsage = (force = false): Promise<void> => {
    // Avoid creating a Promise-chain task for every small WebSocket frame.
    // Usage is persisted only at the 8 MiB threshold or on shutdown.
    if (!force && (!usage || closed || (uploaded - committedUpload) + (downloaded - committedDownload) < RESERVATION_CHUNK_BYTES)) {
      return Promise.resolve();
    }
    const run = async (): Promise<void> => {
      if (!usage || closed) return;
      const pendingUpload = uploaded - committedUpload;
      const pendingDownload = downloaded - committedDownload;
      if (pendingUpload + pendingDownload <= 0 || (!force && pendingUpload + pendingDownload < RESERVATION_CHUNK_BYTES)) return;

      try {
        const occurredAt = new Date().toISOString();
        const committed = await env.DB!.prepare(
          "UPDATE subscriptions SET upload_bytes = upload_bytes + ?, download_bytes = download_bytes + ?, last_usage_at = ?, updated_at = ? WHERE id = ?"
        ).bind(pendingUpload, pendingDownload, occurredAt, occurredAt, usage.subscriptionId).run();
        if (!Number(committed.meta?.changes || 0)) {
          throw new Error("USAGE_SUBSCRIPTION_NOT_FOUND");
        }
        committedUpload = uploaded;
        committedDownload = downloaded;
      } catch (error) {
        console.error("ZERYNX_USAGE_METER_FAILURE", error instanceof Error ? error.message : "unknown");
        throw error;
      }
    };

    flushQueue = flushQueue.then(run, run);
    return flushQueue;
  };

  // Pause TCP reads while the client WebSocket has a large outbound queue.
  // This keeps slow mobile links from turning a fast upstream into unbounded memory growth.
  handshakeTimer = setTimeout(() => { if (!initialized) void shutdown(1008, "handshake timeout"); }, handshakeTimeoutMs);

  const waitForClientCapacity = async (): Promise<boolean> => {
    let pollMs = CLIENT_BUFFER_POLL_MS;
    while (!closed && !shuttingDown && server.readyState === WebSocket.OPEN) {
      const buffered = Number((server as WebSocket & { bufferedAmount?: number }).bufferedAmount || 0);
      if (buffered < clientBufferHighWaterBytes) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
      pollMs = Math.min(64, pollMs * 2);
    }
    return false;
  };

  const startDownloadPump = async (): Promise<void> => {
    if (!upstream) return;
    reader = upstream.readable.getReader();
    try {
      while (!closed && !shuttingDown) {
        const part = await reader.read();
        if (part.done) break;
        if (!part.value?.byteLength || server.readyState !== WebSocket.OPEN) continue;

        if (!await waitForClientCapacity()) break;
        const allowed = await reserveQuota(part.value.byteLength);
        if (allowed > 0) {
          if (server.readyState !== WebSocket.OPEN) {
            reservedRemaining += allowed;
            break;
          }
          try {
            server.send(protocol === "shadowsocks" ? await shadowsocks!.encode(part.value.subarray(0, allowed)) : part.value.subarray(0, allowed));
            downloaded += allowed;
          } catch (error) {
            reservedRemaining += allowed;
            throw error;
          }
        }
        if (allowed < part.value.byteLength) {
          stage = "quota_exhausted_download";
          await flushUsage(true);
          await shutdown(4003, "quota exceeded");
          break;
        }
        if ((uploaded - committedUpload) + (downloaded - committedDownload) >= RESERVATION_CHUNK_BYTES) await flushUsage(false);
      }
    } catch (error) {
      if (!closed) console.error("ZERYNX_PROXY_DOWNLOAD_FAILURE", error instanceof Error ? error.message : "unknown");
    } finally {
      try { reader?.releaseLock(); } catch {}
      try { await flushUsage(true); } catch {}
      await shutdown();
    }
  };

  server.addEventListener("message", (event: MessageEvent) => {
    writeQueue = writeQueue.then(async () => {
      if (closed || shuttingDown) return;
      const bytes = await eventBytes(event.data);
      if (bytes.byteLength > maxFrameBytes) throw new Error(protocol === "vless" ? "VLESS_FRAME_TOO_LARGE" : "TROJAN_FRAME_TOO_LARGE");

      if (!initialized) {
        stage = "parse_" + protocol + "_header";
        let parsed: ReturnType<typeof parseVlessRequest> | ReturnType<typeof parseTrojanRequest> | null = null;
        let destination: { hostname: string; port: number; payload: Uint8Array };
        if (protocol === "shadowsocks") {
          if (!shadowsocks) {
            if (!pathProfile || !shadowsocksToken) throw new Error("SHADOWSOCKS_PROFILE_REQUIRED");
            shadowsocksAuthRow = await env.DB!.prepare("SELECT s.id AS subscription_id,s.quota_bytes,s.expires_at,s.unlimited_expiry FROM subscriptions s WHERE s.token_hash=? AND s.status='active' AND s.expires_at>? AND (s.quota_bytes IS NULL OR s.used_bytes<s.quota_bytes) LIMIT 1").bind(await sha256(shadowsocksToken),new Date().toISOString()).first<Record<string,unknown>>();
            if (!shadowsocksAuthRow) throw new Error("SHADOWSOCKS_AUTH_OR_SUBSCRIPTION_INVALID");
            shadowsocks = new ShadowsocksAeadStream(shadowsocksToken);
          }
          const decoded = await shadowsocks.push(bytes);
          if (!decoded) return;
          destination = decoded;
        } else {
          parsed = protocol === "vless" ? parseVlessRequest(bytes) : parseTrojanRequest(bytes);
          destination = { hostname: parsed.hostname, port: parsed.port, payload: parsed.payload };
        }
        if (!isAllowedVlessDestination(destination.hostname, destination.port)) throw new Error(protocol.toUpperCase() + "_DESTINATION_BLOCKED");

        stage = "authenticate_subscription";
        const credentialHash = protocol === "vless"
          ? await sha256((parsed as ReturnType<typeof parseVlessRequest>).uuid.toLowerCase())
          : protocol === "trojan" ? (parsed as ReturnType<typeof parseTrojanRequest>).passwordHash : "";
        const credentialColumn = protocol === "vless" ? "uuid_hash" : "trojan_hash";
        const row = protocol === "shadowsocks" ? shadowsocksAuthRow : await env.DB!.prepare(
          "SELECT c.subscription_id, s.quota_bytes, s.expires_at, s.unlimited_expiry FROM client_credentials c JOIN subscriptions s ON s.id = c.subscription_id WHERE c." + credentialColumn + " = ? AND s.status = 'active' AND s.expires_at > ? AND (s.quota_bytes IS NULL OR s.used_bytes < s.quota_bytes) LIMIT 1"
        ).bind(credentialHash, new Date().toISOString()).first<Record<string, unknown>>();
        if (!row) throw new Error(protocol.toUpperCase() + "_AUTH_OR_SUBSCRIPTION_INVALID");

        const activeSubscriptionId = String(row.subscription_id);
        const sessionNow = new Date().toISOString();
        const staleBefore = new Date(Date.now() - 90_000).toISOString();
        await env.DB!.prepare("DELETE FROM active_sessions WHERE subscription_id = ? AND last_seen_at < ?")
          .bind(activeSubscriptionId, staleBefore).run();
        const candidateSessionId = crypto.randomUUID();
        const connectionLimit = row.quota_bytes === null && Number(row.unlimited_expiry || 0) === 1 ? 2147483647 : 5;
        const sessionInsert = await env.DB!.prepare(
          "INSERT INTO active_sessions (id, subscription_id, started_at, last_seen_at) " +
          "SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM active_sessions WHERE subscription_id = ? AND last_seen_at >= ?) < ?"
        ).bind(candidateSessionId, activeSubscriptionId, sessionNow, sessionNow, activeSubscriptionId, staleBefore, connectionLimit).run();
        if (!Number(sessionInsert.meta?.changes || 0)) throw new Error("DEVICE_LIMIT_REACHED");
        sessionId = candidateSessionId;
        sessionHeartbeat = setInterval(() => {
          if (!sessionId || closed || shuttingDown) return;
          void env.DB!.prepare("UPDATE active_sessions SET last_seen_at = ? WHERE id = ?")
            .bind(new Date().toISOString(), sessionId).run()
            .catch((error) => console.error("ZERYNX_ACTIVE_SESSION_HEARTBEAT_FAILURE", error instanceof Error ? error.message : "unknown"));
        }, 30_000);

        usage = {
          subscriptionId: activeSubscriptionId,
          quotaBytes: row.quota_bytes === null ? null : Number(row.quota_bytes),
          expiresAt: String(row.expires_at)
        };
        accessTimer = setInterval(() => {
          if (closed || shuttingDown || !usage) return;
          void subscriptionIsActive(env.DB!, usage.subscriptionId, accessCheckMs)
            .then((active) => { if (!active && !shuttingDown) return shutdown(4003, "subscription expired or revoked"); })
            .catch(() => shutdown(1011, "subscription status unavailable"));
        }, accessCheckMs);

        stage = "load_tcp_socket_runtime";
        const { connect } = await import("cloudflare:sockets");
        if (typeof connect !== "function") throw new Error("TCP_SOCKET_RUNTIME_UNAVAILABLE");
        stage = "open_outbound_tcp";
        upstream = await connectOnce(
          destination.hostname,
          destination.port,
          (hostname, port) => connect({ hostname, port }, { allowHalfOpen: true }),
          { timeoutMs: connectTimeoutMs }
        );
        stage = "prepare_tcp_writer";
        writer = upstream.writable.getWriter();
        if (protocol === "vless") server.send(new Uint8Array([(parsed as ReturnType<typeof parseVlessRequest>).version, 0]));
        initialized = true;
        if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = undefined; }

        if (destination.payload.byteLength) {
          stage = "write_initial_tcp_payload";
          const allowed = await reserveQuota(destination.payload.byteLength);
          if (allowed > 0) {
            try {
              await writer.write(destination.payload.subarray(0, allowed));
              uploaded += allowed;
            } catch (error) {
              // The quota reservation is not usage until TCP accepts the bytes.
              reservedRemaining += allowed;
              throw error;
            }
          }
          if (allowed < destination.payload.byteLength) {
            stage = "quota_exhausted_upload";
            await flushUsage(true);
            await shutdown(4003, "quota exceeded");
            return;
          }
        }

        stage = "start_tcp_download_pump";
        void startDownloadPump();
        stage = "active_tunnel";
      } else {
        if (!writer) throw new Error("VLESS_UPSTREAM_NOT_READY");
        const decoded = protocol === "shadowsocks" ? await shadowsocks!.push(bytes) : { payload: bytes };
        if (!decoded?.payload?.byteLength) return;
        const payload = decoded.payload;
        const allowed = await reserveQuota(payload.byteLength);
        if (allowed > 0) {
          try {
            await writer.write(payload.subarray(0, allowed));
            uploaded += allowed;
          } catch (error) {
            // Return untransmitted bytes to the reservation pool for shutdown refund.
            reservedRemaining += allowed;
            throw error;
          }
        }
        if (allowed < payload.byteLength) {
          stage = "quota_exhausted_upload";
          await flushUsage(true);
          await shutdown(4003, "quota exceeded");
          return;
        }
        if ((uploaded - committedUpload) + (downloaded - committedDownload) >= RESERVATION_CHUNK_BYTES) await flushUsage(false);
      }
    }).catch(async (error) => {
      console.error("ZERYNX_PROXY_SESSION_FAILURE", JSON.stringify({
        stage,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      }));
      try { await flushUsage(true); } catch {}
      await shutdown(1008, "connection rejected");
    });
  });

  server.addEventListener("close", () => {
    void flushUsage(true).catch(() => undefined).finally(() => shutdown());
  });
  server.addEventListener("error", () => {
    void flushUsage(true).catch(() => undefined).finally(() => shutdown(1011, "websocket error"));
  });

  return new Response(null, { status: 101, webSocket: client });
}

export async function handleTrojanWebSocket(request: Request, env: VlessEnv): Promise<Response> {
  return handleVlessWebSocket(request, env, "trojan");
}

export async function handleShadowsocksWebSocket(request: Request, env: VlessEnv): Promise<Response> {
  return handleVlessWebSocket(request, env, "shadowsocks");
}
