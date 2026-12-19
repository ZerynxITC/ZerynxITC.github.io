import assert from "node:assert/strict";

const base = process.env.WORKER_BASE_URL;
const adminToken = process.env.WORKER_ADMIN_API_TOKEN;
if (!base || !adminToken) throw new Error("Missing WORKER_BASE_URL or WORKER_ADMIN_API_TOKEN");

const response = await fetch(base + "/api/v1/admin/connectivity", {
  headers: { authorization: "Bearer " + adminToken, "cache-control": "no-store" },
  signal: AbortSignal.timeout(15000)
});
const payload = await response.json().catch(() => ({}));
assert.equal(response.status, 200, "critical-service diagnostics endpoint must be reachable");
assert.equal(payload.ok, true);
assert.equal(payload.total, 6);
assert.deepEqual(payload.results.map(item => item.host), ["www.youtube.com", "www.googlevideo.com", "www.instagram.com", "api.telegram.org", "web.whatsapp.com", "www.google.com"]);
console.log("ZERYNX critical-service TCP reachability:", JSON.stringify(payload));
for (const result of payload.results) {
  if (!result.ok) console.warn("Connectivity warning:", result.host, result.error);
}
