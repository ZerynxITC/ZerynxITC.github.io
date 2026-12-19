import { connect } from "cloudflare:sockets";
import { connectWithRace, type OpenableSocket, type SocketConnector } from "./tcp-optimizer.ts";

export const CRITICAL_SERVICES = [
  "www.youtube.com",
  "www.instagram.com",
  "api.telegram.org"
] as const;

export interface ConnectivityResult {
  host: string;
  port: 443;
  ok: boolean;
  tcp_connect_ms: number;
  error?: string;
}

const defaultConnector: SocketConnector<OpenableSocket> = (hostname, port) => connect({ hostname, port });

export async function probeCriticalServices(
  connector: SocketConnector<OpenableSocket> = defaultConnector,
  fetcher: typeof fetch = fetch,
  timeoutMs = 4000
): Promise<{ checked_at: string; reachable: number; total: number; results: ConnectivityResult[] }> {
  const results = await Promise.all(CRITICAL_SERVICES.map(async (host): Promise<ConnectivityResult> => {
    const started = Date.now();
    let socket: OpenableSocket | undefined;
    try {
      socket = await connectWithRace(host, 443, connector, { timeoutMs, maxCandidates: 3, fetcher });
      return { host, port: 443, ok: true, tcp_connect_ms: Date.now() - started };
    } catch {
      return { host, port: 443, ok: false, tcp_connect_ms: Date.now() - started, error: "TCP_CONNECT_FAILED" };
    } finally {
      try { socket?.close(); } catch {}
    }
  }));
  return {
    checked_at: new Date().toISOString(),
    reachable: results.filter(result => result.ok).length,
    total: results.length,
    results
  };
}
