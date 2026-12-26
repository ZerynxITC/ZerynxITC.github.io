import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const base = process.env.WORKER_BASE_URL;
const adminToken = process.env.WORKER_ADMIN_API_TOKEN;
const accountId = process.env.CF_ACCOUNT_ID;
const apiToken = process.env.CF_API_TOKEN;
const workerHost = base ? new URL(base).hostname : "";
const workerFetch = (url, init = {}) => fetch(url, { ...init, headers: { "user-agent": "ZERYNX-Smoke/1.0 (+https://github.com/ZerynxITC/ZerynxITC.github.io)", ...(init.headers || {}) } });
if (!base || !accountId || !apiToken) throw new Error("Missing API smoke-test environment");

const wrangler = await readFile("wrangler.toml", "utf8");
const databaseId = wrangler.match(/database_id\s*=\s*"([^"]+)"/)?.[1];
if (!databaseId || databaseId.startsWith("REPLACE_")) throw new Error("D1 database ID missing");

async function d1(sql, params = []) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`, {
    method: "POST",
    headers: { authorization: "Bearer " + apiToken, "content-type": "application/json" },
    body: JSON.stringify({ sql, params: params.map(String) })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.success || payload.result?.[0]?.success === false) {
    throw new Error("D1 cleanup/query failed: " + JSON.stringify(payload.errors || payload.result?.[0]?.error || response.status));
  }
  return payload.result?.[0]?.results || [];
}

const planTriggers = await d1("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_subscription_plan_quota%' ORDER BY name");
console.log("Active subscription quota triggers:", JSON.stringify(planTriggers));
let subscriptionId = "";
let publicSubscriptionId = "";
const additionalSubscriptionIds = [];
try {
  // Reconcile legacy D1 node endpoints with the Workers subdomain actually used by this deployment.
  // Existing D1 databases can retain gateway URLs from a previous Cloudflare account.
  const workersSuffix = workerHost.slice(workerHost.indexOf(".") + 1);
  const expectedNodes = [
    ["DE", "01"], ["GB", "02"], ["US", "03"], ["TR", "04"]
  ];
  for (const [serverCode, gatewayIndex] of expectedNodes) {
    const endpoint = "https://zerynx-gateway-" + gatewayIndex + "." + workersSuffix;
    await d1("UPDATE nodes SET endpoint=?, health_path='/api/v1/health', enabled=1 WHERE id=?", [endpoint, serverCode]);
  }
  const reconciledNodes = await d1("SELECT id,endpoint,health_path,enabled FROM nodes WHERE id IN (?,?,?,?) ORDER BY id", ["DE", "GB", "US", "TR"]);
  assert.equal(reconciledNodes.length, 4, "all four logical node records must exist");
  for (const [serverCode, gatewayIndex] of expectedNodes) {
    const node = reconciledNodes.find((item) => item.id === serverCode);
    assert.equal(node?.endpoint, "https://zerynx-gateway-" + gatewayIndex + "." + workersSuffix, serverCode + " node must point to the active Cloudflare account");
    assert.equal(node?.health_path, "/api/v1/health");
    assert.equal(Number(node?.enabled), 1);
  }
  console.log("Reconciled all four D1 node endpoints to the active Workers subdomain:", workersSuffix);

  const capacityResponse = await workerFetch(base + "/api/v1/capacity", { cache: "no-store" });
  const capacity = await capacityResponse.json();
  assert.equal(capacityResponse.status, 200);
  console.log("Capacity plan snapshot:", JSON.stringify(capacity.plans.map(({server_code,availability,active_accounts,capacity,issuance_enabled,gateway_health}) => ({server_code,availability,active_accounts,capacity,issuance_enabled,gateway_health}))));
  const nodeSnapshot = await d1("SELECT id,region,endpoint,health_path,enabled,status,last_check_at,last_error FROM nodes WHERE id IN (?,?,?,?) ORDER BY id", ["DE","GB","US","TR"]);
  console.log("Node health snapshot:", JSON.stringify(nodeSnapshot.map(({id,region,endpoint,health_path,enabled,status,last_check_at,last_error}) => ({id,region,endpoint,health_path,enabled,status,last_check_at,last_error}))));
  const availablePlan = capacity.plans.find((plan) => plan.server_code === "DE" && plan.availability === "available") || capacity.plans.find((plan) => plan.availability === "available");
  if (!availablePlan) throw new Error("No server slot is available for subscription smoke test");
  const expectedQuota = availablePlan.quota_gb * 1024 ** 3;
  assert.deepEqual(capacity.plans.map(p => [p.server_code,p.quota_gb,p.capacity]), [["DE",100,5],["GB",50,5],["US",10,10],["TR",20,20]]);
  const corsResponse = await workerFetch(base + "/api/v1/health", { headers: { Origin: "https://zerynxitc.github.io" } });
  assert.equal(corsResponse.status, 200);
  assert.equal(corsResponse.headers.get("access-control-allow-origin"), "https://zerynxitc.github.io");
  const preflight = await workerFetch(base + "/api/v1/configs/create", {
    method: "OPTIONS",
    headers: {
      Origin: "https://zerynxitc.github.io",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,x-zerynx-subscription-mode"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://zerynxitc.github.io");
  assert.ok((preflight.headers.get("access-control-allow-methods") || "").includes("POST"));
  assert.ok((preflight.headers.get("access-control-allow-headers") || "").toLowerCase().includes("content-type"));
  assert.ok((preflight.headers.get("access-control-allow-headers") || "").toLowerCase().includes("x-zerynx-subscription-mode"));

  if (adminToken) {
  const requestBody = JSON.stringify({ server_code: availablePlan.server_code });
  let response;
  let created;
  let lastResponse = "no response";
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      response = await workerFetch(base + "/api/v1/configs/create?attempt=" + attempt, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cache-control": "no-cache",
          "pragma": "no-cache",
          "Origin": "https://zerynxitc.github.io",
          "X-Zerynx-Subscription-Mode": "create"
        },
        body: requestBody,
        signal: AbortSignal.timeout(60000)
      });
    } catch (error) {
      throw new Error("Public subscription creation timed out; stopped to avoid issuing duplicate subscriptions: " + (error instanceof Error ? error.name : "UNKNOWN"));
    }
    const responseText = await response.text();
    try {
      created = JSON.parse(responseText);
      if (response.status === 201 && created?.ok === true) break;
      lastResponse = "HTTP " + response.status + " " + responseText.slice(0, 1200);
      created = undefined;
      if (response.status !== 401 && response.status < 500) break;
    } catch {
      lastResponse = "HTTP " + response.status + " " + (response.headers.get("content-type") || "") + " " + responseText.slice(0, 220);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!created) throw new Error("Subscription endpoint did not return a successful JSON creation response after retries: " + lastResponse);
  assert.equal(response.status, 201, "subscription creation must return 201: " + JSON.stringify(created));
  assert.equal(created.ok, true);
  assert.equal(created.subscription.quota_bytes, expectedQuota);
  assert.equal(created.subscription.validity_days, 7);
  assert.equal(new URL(created.subscription_url).hostname, workerHost, "canonical subscription URL must use the public Coordinator host");
  assert.ok(new URL(created.subscription_url).pathname.startsWith("/api/v1/subscriptions/"));
  assert.equal(created.subscription_feed_url, created.subscription_url, "dashboard and client must share one canonical URL");
  assert.ok(created.dashboard_url.startsWith("https://zerynxitc.github.io/subscription.html?token="));
  assert.ok(created.config_uri.startsWith("trojan://"));
  assert.equal(created.config_count, 24);
  assert.ok(!created.subscription_feed_url.endsWith("/feed"));
  assert.ok(created.token);
  assert.equal(new URL(created.config_uri).port, "443", "VLESS URI must target TLS port 443");

  const tokenHash = createHash("sha256").update(created.token).digest("hex");
  const rows = await d1("SELECT id FROM subscriptions WHERE token_hash=? LIMIT 1", [tokenHash]);
  assert.equal(rows.length, 1);
  subscriptionId = String(rows[0].id);

  const token = new URL(created.subscription_url).pathname.split("/").pop();
  assert.equal(token, created.token);
  const browserResponse = await workerFetch(created.subscription_url, {
    redirect: "manual",
    headers: { accept: "text/html", "sec-fetch-dest": "document" }
  });
  assert.equal(browserResponse.status, 302, "opening the canonical URL in a browser must redirect to the status dashboard");
  assert.ok(browserResponse.headers.get("location")?.startsWith(created.dashboard_url));
  const statusResponse = await workerFetch(created.subscription_url, {
    cache: "no-store",
    headers: { "X-Zerynx-Subscription-Mode": "status", Origin: "https://zerynxitc.github.io" }
  });
  assert.equal(statusResponse.status, 200, "the canonical URL must expose JSON status with the status mode header");
  const statusPayload = await statusResponse.json();
  assert.equal(statusPayload.subscription.configs.length, 24);
  const feedResponse = await workerFetch(created.subscription_url, { cache: "no-store" });
  assert.equal(feedResponse.status, 200, "client subscription feed must be available");
  const initialUserinfo = feedResponse.headers.get("subscription-userinfo") || "";
  assert.match(initialUserinfo, /upload=0/);
  assert.match(initialUserinfo, /download=0/);
  assert.ok(initialUserinfo.includes("total=" + expectedQuota), "subscription feed total must match the selected plan quota");
  const expectedExpiry = Math.floor(Date.parse(created.subscription.expires_at) / 1000);
  assert.ok(initialUserinfo.includes("expire=" + expectedExpiry), "client expiry header must match the persisted expiry");
  assert.equal(statusPayload.subscription.expires_at, created.subscription.expires_at, "dashboard and feed expiry must match");
  const feedText = Buffer.from(await feedResponse.text(), "base64").toString("utf8").trim().split(/\r?\n/);
  assert.equal(feedText.length, 24, "client subscription must contain eight VLESS, eight Trojan and eight Shadowsocks profiles");
  const edgeHosts = (wrangler.match(/EDGE_WORKER_HOSTS\s*=\s*"([^"]+)"/)?.[1] || "").split(",").filter(Boolean);
  assert.ok(edgeHosts.length >= 4, "four production route gateways must remain configured for latency selection");
  assert.ok(edgeHosts.includes(new URL(feedText[0]).hostname), "the selected profile must use one configured production gateway");

  assert.ok(feedText.every(uri => uri.startsWith("vless://") || uri.startsWith("trojan://") || uri.startsWith("ss://")), "every feed line must be VLESS, Trojan or Shadowsocks");
  assert.ok(feedText[0].startsWith("trojan://"), "the selected primary profile must be Trojan");
  assert.equal(new URL(feedText[0]).searchParams.get("path"), "/api/v1/trojan/" + availablePlan.server_code.toLowerCase() + "-balanced");
  assert.equal(new Set(feedText).size, 24, "the feed must contain twenty-four unique profile URIs");
  assert.equal(feedText.filter(uri => uri.startsWith("vless://")).length, 8);
  assert.equal(feedText.filter(uri => uri.startsWith("trojan://")).length, 8);
  assert.equal(feedText.filter(uri => uri.startsWith("ss://")).length, 8);
  assert.equal(new URL(feedText[0]).searchParams.get("path"), "/api/v1/trojan/" + availablePlan.server_code.toLowerCase() + "-balanced");
  // Existing subscription links must receive the latest generated profiles.
  const legacyTrojanId = randomUUID();
  await d1("INSERT INTO config_profiles (id,subscription_id,protocol,display_name,config_uri,enabled) VALUES (?,?,?,?,?,1)", [legacyTrojanId, subscriptionId, "trojan-ws-tls", "Legacy Trojan", "trojan://legacy-profile-marker"]);
  const legacyTrojan = await d1("SELECT id FROM config_profiles WHERE subscription_id=? AND protocol LIKE 'trojan%' LIMIT 1", [subscriptionId]);
  assert.equal(legacyTrojan.length, 1, "a legacy Trojan profile must exist for the update test");
  await d1("UPDATE config_profiles SET config_uri='trojan://legacy-profile-marker' WHERE id=?", [legacyTrojan[0].id]);
  const refreshedFeedResponse = await workerFetch(created.subscription_feed_url, { cache: "no-store" });
  assert.equal(refreshedFeedResponse.status, 200);
  const refreshedFeedText = Buffer.from(await refreshedFeedResponse.text(), "base64").toString("utf8").trim();
  assert.ok(!refreshedFeedText.includes("legacy-profile-marker"), "old subscription feeds must rebuild with the current generator");
  assert.equal(refreshedFeedText.split(/\r?\n/).length, 24, "existing subscription links must rebuild to full multi-protocol profile pool");

  const detailsResponse = await workerFetch(created.subscription_url, { headers: { "X-Zerynx-Subscription-Mode": "status" } });
  const details = await detailsResponse.json();
  assert.equal(detailsResponse.status, 200);
  assert.equal(details.ok, true);
  assert.equal(details.subscription.status, "active");
  assert.equal(details.subscription.access_enabled, true);
  assert.equal(details.subscription.quota_bytes, expectedQuota);
  assert.ok(details.subscription.seconds_remaining > 6 * 86400);
  assert.equal(details.subscription.configs.length, 24);
  assert.equal(details.subscription.configs.filter(profile => profile.protocol === "vless-ws-tls").length, 8);
  assert.equal(details.subscription.configs.filter(profile => profile.protocol === "trojan-ws-tls").length, 8);
  assert.equal(details.subscription.configs.filter(profile => profile.protocol === "shadowsocks-ws-tls").length, 8);
  assert.equal(details.subscription.configs[0].name, "کانفیگ رایگان و غیر قابل فروش");
  assert.ok(details.subscription.configs.some(profile => profile.uri === created.config_uri));

  // Exercise every remaining logical route through the authenticated issuance path.
  for (const serverCode of ["DE", "GB", "US", "TR"].filter(code => code !== availablePlan.server_code)) {
    const freshCapacityResponse = await workerFetch(base + "/api/v1/capacity", { cache: "no-store" });
    const freshCapacity = await freshCapacityResponse.json();
    assert.equal(freshCapacityResponse.status, 200);
    const plan = freshCapacity.plans.find(item => item.server_code === serverCode);
    if (!plan || !plan.issuance_enabled || Number(plan.active_accounts || 0) + 1 >= Number(plan.capacity || 0)) {
      console.log("Skipping " + serverCode + " route smoke: preserving the last available slot for the public issuance check.");
      continue;
    }
    const routeResponse = await workerFetch(base + "/api/v1/admin/subscriptions", {
      method: "POST",
      headers: { authorization: "Bearer " + adminToken, "content-type": "application/json", "cache-control": "no-cache" },
      body: JSON.stringify({ server_code: serverCode }),
      signal: AbortSignal.timeout(10000)
    });
    const routeText = await routeResponse.text();
    let routeCreated;
    try { routeCreated = JSON.parse(routeText); }
    catch { throw new Error(serverCode + " route issuance returned non-JSON: HTTP " + routeResponse.status + " " + routeText.slice(0, 200)); }
    assert.equal(routeResponse.status, 201, serverCode + " route issuance must return 201: " + JSON.stringify(routeCreated));
    assert.equal(routeCreated.subscription.server_code, serverCode);
    assert.equal(routeCreated.subscription.quota_bytes, plan.quota_gb * 1024 ** 3);
    assert.equal(routeCreated.subscription.validity_days, 7);
    assert.equal(routeCreated.config_count, 24);
    assert.equal(new URL(routeCreated.subscription_url).hostname, workerHost);
    const routeFeed = await workerFetch(routeCreated.subscription_url, { cache: "no-store" });
    assert.equal(routeFeed.status, 200);
    assert.equal(Buffer.from(await routeFeed.text(), "base64").toString("utf8").trim().split(/\r?\n/).length, 24);
    const routeHash = createHash("sha256").update(routeCreated.token).digest("hex");
    const routeRows = await d1("SELECT id FROM subscriptions WHERE token_hash=? LIMIT 1", [routeHash]);
    assert.equal(routeRows.length, 1);
    additionalSubscriptionIds.push(String(routeRows[0].id));
  }

  }

  const publicCapacityResponse = await workerFetch(base + "/api/v1/capacity", { cache: "no-store" });
  const publicCapacity = await publicCapacityResponse.json();
  assert.equal(publicCapacityResponse.status, 200);
  const publicPlan = publicCapacity.plans.find((plan) => plan.server_code === "TR" && plan.availability === "available")
    || publicCapacity.plans.find((plan) => plan.server_code === "GB" && plan.availability === "available")
    || publicCapacity.plans.find((plan) => plan.availability === "available");
  if (!publicPlan) throw new Error("No available server plan is available for public issuance smoke test");
  if (publicPlan.server_code !== "TR") console.log("Türkiye/UK plan unavailable in this smoke snapshot; testing " + publicPlan.server_code + " fallback.");
  const invalidVipResponse = await workerFetch(base + "/api/v1/configs/create", {
    method: "POST",
    headers: { "content-type": "application/json", Origin: "https://zerynxitc.github.io" },
    body: JSON.stringify({ server_code: "GB", vip_code: "invalid-test-code" })
  });
  const invalidVip = await invalidVipResponse.json();
  console.log("Invalid VIP response:", invalidVipResponse.status, JSON.stringify(invalidVip));
  assert.equal(invalidVipResponse.status, 400);
  assert.equal(invalidVip.error, "INVALID_VIP_CODE");

  const publicCreateStartedAt = performance.now();
  const publicResponse = await workerFetch(base + "/api/v1/configs/create", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cache-control": "no-cache",
      Origin: "https://zerynxitc.github.io"
    },
    body: JSON.stringify({ server_code: publicPlan.server_code }),
    signal: AbortSignal.timeout(10000)
  });
  const publicCreateMs = Math.round(performance.now() - publicCreateStartedAt);
  console.log(JSON.stringify({ test: "public config issuance latency", elapsed_ms: publicCreateMs }));
  assert.ok(publicCreateMs < 10000, "Public config creation must complete within the 10-second client timeout; elapsed=" + publicCreateMs + "ms");
  const publicText = await publicResponse.text();
  let publicCreated;
  try { publicCreated = JSON.parse(publicText); }
  catch { throw new Error("Public Config Center endpoint returned non-JSON: HTTP " + publicResponse.status + " " + publicText.slice(0, 220)); }
  if (publicResponse.status === 409 && publicCreated?.error === "ACTIVE_SUBSCRIPTION_EXISTS") {
    // The CI runner may reuse an egress IP from an earlier successful production smoke test.
    // Preserve real active subscriptions; issuance blocking is covered by isolated unit tests.
    console.log("Public issuance smoke test skipped: this runner IP already has an active subscription.");
  } else {
  assert.equal(publicResponse.status, 201, "public config creation must return 201: " + JSON.stringify(publicCreated));
  assert.equal(publicResponse.headers.get("access-control-allow-origin"), "https://zerynxitc.github.io");
  assert.equal(publicCreated.ok, true);
  assert.equal(publicCreated.subscription.server_code, publicPlan.server_code);
  assert.equal(publicCreated.subscription.quota_bytes, publicPlan.quota_gb * 1024 ** 3);
  assert.equal(publicCreated.config_count, 24);
  const publicFeed = await workerFetch(publicCreated.subscription_feed_url, { cache: "no-store" });
  assert.equal(publicFeed.status, 200);
  assert.equal(Buffer.from(await publicFeed.text(), "base64").toString("utf8").trim().split(/\r?\n/).length, 24);
  assert.equal(publicCreated.subscription.validity_days, 7);
  assert.equal(new URL(publicCreated.subscription_url).hostname, workerHost, "public subscription URL must use the public Coordinator host");
  assert.ok(new URL(publicCreated.subscription_url).pathname.startsWith("/api/v1/subscriptions/"));
  assert.equal(publicCreated.subscription_feed_url, publicCreated.subscription_url);
  assert.ok(publicCreated.dashboard_url.startsWith("https://zerynxitc.github.io/subscription.html?token="));
  assert.ok(publicCreated.config_uri.startsWith("trojan://"));
  assert.equal(new URL(publicCreated.config_uri).port, "443");
  const publicTokenHash = createHash("sha256").update(publicCreated.token).digest("hex");
  const publicRows = await d1("SELECT id FROM subscriptions WHERE token_hash=? LIMIT 1", [publicTokenHash]);
  assert.equal(publicRows.length, 1);
  publicSubscriptionId = String(publicRows[0].id);
  const publicToken = new URL(publicCreated.subscription_url).pathname.split("/").pop();
  const publicDetailsResponse = await workerFetch(publicCreated.subscription_url, { headers: { "X-Zerynx-Subscription-Mode": "status" } });
  const publicDetails = await publicDetailsResponse.json();
  assert.equal(publicDetailsResponse.status, 200);
  assert.equal(publicDetails.subscription.server_code, publicPlan.server_code);
  assert.equal(publicDetails.subscription.quota_bytes, publicPlan.quota_gb * 1024 ** 3);
  assert.equal(publicDetails.subscription.configs.length, 24);
  assert.equal(publicDetails.subscription.configs[0].uri, publicCreated.config_uri);

  }

  if (adminToken) {
  // Exercise every newer server_code through the real admin issuance path.
  // US/TR previously failed because the legacy country_code column only accepts DE/GB.
  for (const serverCode of ["US", "TR"]) {
    const plan = capacity.plans.find(item => item.server_code === serverCode);
    if (!plan || !plan.issuance_enabled) {
      console.log("Skipping " + serverCode + " issuance smoke test: capacity is currently full.");
      continue;
    }
    const planResponse = await workerFetch(base + "/api/v1/admin/subscriptions", {
      method: "POST",
      headers: { authorization: "Bearer " + adminToken, "content-type": "application/json", "cache-control": "no-cache" },
      body: JSON.stringify({ server_code: serverCode }),
      signal: AbortSignal.timeout(10000)
    });
    const planText = await planResponse.text();
    let planCreated;
    try { planCreated = JSON.parse(planText); }
    catch { throw new Error(serverCode + " issuance returned non-JSON: HTTP " + planResponse.status + " " + planText.slice(0, 200)); }
    assert.equal(planResponse.status, 201, serverCode + " subscription issuance must return 201: " + JSON.stringify(planCreated));
    assert.equal(planCreated.ok, true);
    assert.equal(planCreated.subscription.server_code, serverCode);
    assert.equal(planCreated.subscription.quota_bytes, plan.quota_gb * 1024 ** 3);
    assert.equal(planCreated.config_count, 24);
    const hash = createHash("sha256").update(planCreated.token).digest("hex");
    const createdRows = await d1("SELECT id FROM subscriptions WHERE token_hash=? LIMIT 1", [hash]);
    assert.equal(createdRows.length, 1);
    additionalSubscriptionIds.push(String(createdRows[0].id));
  }
  }
  console.log("Public Config Center issuance, 24-profile VLESS/Trojan/Shadowsocks pool and DNS route selection, quotas and seven-day expiry passed.");
} finally {
  for (const id of [subscriptionId, publicSubscriptionId, ...additionalSubscriptionIds].filter(Boolean)) {
    await d1("DELETE FROM ip_issue_limits WHERE subscription_id=?", [id]);
    await d1("DELETE FROM usage_events WHERE subscription_id=?", [id]);
    await d1("DELETE FROM config_profiles WHERE subscription_id=?", [id]);
    await d1("DELETE FROM client_credentials WHERE subscription_id=?", [id]);
    await d1("DELETE FROM audit_events WHERE subject_id=?", [id]);
    await d1("DELETE FROM subscriptions WHERE id=?", [id]);
  }
}
