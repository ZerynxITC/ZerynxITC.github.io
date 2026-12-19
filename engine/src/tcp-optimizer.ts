import { isAllowedVlessDestination } from "./vless-protocol.ts";

export interface OpenableSocket {
  opened: Promise<unknown>;
  close(): void;
}

export type SocketConnector<T extends OpenableSocket> = (hostname: string, port: number) => T;

async function waitForSocket(socket: OpenableSocket, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      socket.opened,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("TCP_DIAL_TIMEOUT")), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Open exactly one TCP socket using the Worker's native hostname resolver.
 * No parallel DNS providers, speculative IP dials, or losing sockets are
 * created. The selected subscription route is already latency-ranked before
 * the client receives its single VLESS profile.
 */
export async function connectOnce<T extends OpenableSocket>(
  hostname: string,
  port: number,
  connector: SocketConnector<T>,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !isAllowedVlessDestination(host, port)) {
    throw new TypeError("TCP_DESTINATION_NOT_ALLOWED");
  }

  const configuredTimeout = Number(options.timeoutMs);
  const timeoutMs = Math.max(1000, Math.min(15000,
    Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 6000
  ));
  const socket = connector(host, port);
  try {
    await waitForSocket(socket, timeoutMs);
    return socket;
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  }
}
