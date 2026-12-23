export function isHealthyProbeResponse(path, status, body) {
  if (status !== 200 || !body || typeof body !== "object" || Array.isArray(body)) return false;
  if (path === "/api/v1/ping") {
    return body.ok === true && body.probe === "edge-rtt";
  }
  if (path === "/api/v1/health") {
    return body.ok === true && body.status === "ready";
  }
  return body.ok === true ||
    (body.ok === undefined && (body.status === "ready" || body.ready === true));
}
