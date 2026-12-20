interface VlessEnv { DB?: D1Database; CONNECT_TIMEOUT_MS?: string; HANDSHAKE_TIMEOUT_MS?: string; MAX_FRAME_BYTES?: string; ACCESS_RECHECK_MS?: string; }

// Keep the core request graph lightweight. The large WebSocket tunnel module is
// loaded only when a client actually opens a VLESS/Trojan connection.
export async function handleVlessWebSocket(
  request: Request,
  env: VlessEnv,
  protocol: "vless" | "trojan" = "vless"
): Promise<Response> {
  const handler = await import("./vless-handler");
  return handler.handleVlessWebSocket(request, env, protocol);
}

export async function handleTrojanWebSocket(request: Request, env: VlessEnv): Promise<Response> {
  const handler = await import("./vless-handler");
  return handler.handleTrojanWebSocket(request, env);
}
