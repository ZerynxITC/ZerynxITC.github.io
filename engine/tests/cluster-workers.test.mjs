import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import coordinator, { parseCoreHosts } from "../cluster/coordinator-worker.ts";
import subscription from "../cluster/subscription-worker.ts";
import optimizer from "../cluster/optimizer-worker.ts";
import gateway from "../src/edge-gateway.ts";

const token="cluster-test-token-with-more-than-32-characters";

test("Coordinator accepts generated multi-label workers.dev fallback hosts", () => {
  const hosts = parseCoreHosts(JSON.stringify([
    "https://zerynx-core-01-v2.47-agent.workers.dev",
    "https://zerynx-core-02-v2.47-agent.workers.dev",
    "https://zerynx-core-03-v2.47-agent.workers.dev",
    "https://zerynx-core-01-v2.47-agent.workers.dev.evil.example",
    "http://zerynx-core-04-v2.47-agent.workers.dev",
    "https://user@zerynx-core-05-v2.47-agent.workers.dev"
  ]));
  assert.deepEqual(hosts, [
    "https://zerynx-core-01-v2.47-agent.workers.dev",
    "https://zerynx-core-02-v2.47-agent.workers.dev",
    "https://zerynx-core-03-v2.47-agent.workers.dev"
  ]);
});

test("Coordinator preserves a Core HTTP 503 and exposes safe dependency diagnostics", async () => {
  const env = { CORE_HOSTS_JSON: "[]" };
  for (let i = 1; i <= 4; i++) {
    const coreId = String(i).padStart(2, "0");
    env["CORE_" + coreId] = {
      fetch: async () => Response.json({
        ok: false,
        role: "core",
        core_id: coreId,
        status: "temporarily_unavailable",
        databases: { main: false, radar: true, telemetry: true },
        kv: { rate_limit: true, bot_state: false }
      }, { status: 503 })
    };
  }
  const response = await coordinator.fetch(new Request("https://cluster.example/api/v1/health"), env);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.cores.length, 4);
  assert.equal(body.cores[0].status, 503);
  assert.equal(body.cores[0].role, "core");
  assert.equal(body.cores[0].core_id, "01");
  assert.equal(body.cores[0].identity_match, true);
  assert.deepEqual(body.cores[0].databases, { main: false, radar: true, telemetry: true });
  assert.deepEqual(body.cores[0].kv, { rate_limit: true, bot_state: false });
});
test("Coordinator full health accepts a sparse pool of three healthy logical Core IDs", async () => {
  const env = {
    CORE_01: { fetch: async () => Response.json({ok:true,role:"core",core_id:"01",databases:{main:true,radar:true,telemetry:true},kv:{rate_limit:true,bot_state:true}}) },
    CORE_02: { fetch: async () => Response.json({ok:true,role:"core",core_id:"02",databases:{main:true,radar:true,telemetry:true},kv:{rate_limit:true,bot_state:true}}) },
    CORE_04: { fetch: async () => Response.json({ok:true,role:"core",core_id:"04",databases:{main:true,radar:true,telemetry:true},kv:{rate_limit:true,bot_state:true}}) },
    CORE_HOSTS_JSON: JSON.stringify(["","","","","","",""]),
    RADAR_01:{fetch:async()=>Response.json({ok:true,role:"radar"})},
    RADAR_02:{fetch:async()=>Response.json({ok:true,role:"radar"})},
    RADAR_03:{fetch:async()=>Response.json({ok:true,role:"radar"})},
    RADAR_04:{fetch:async()=>Response.json({ok:true,role:"radar"})},
    TESTER_01:{fetch:async()=>Response.json({ok:true,role:"tester"})},
    TESTER_02:{fetch:async()=>Response.json({ok:true,role:"tester"})},
    TESTER_03:{fetch:async()=>Response.json({ok:true,role:"tester"})},
    OPTIMIZER:{fetch:async()=>Response.json({ok:true,role:"optimizer"})}
  };
  const response = await coordinator.fetch(new Request("https://cluster.example/api/v1/health"), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured_core_count, 3);
  assert.equal(body.expected_core_count, 4);
  assert.deepEqual(body.cores.map(core=>core.core_id), ["01","02","04"]);
  assert.ok(body.cores.every(core=>core.ok));
});


test("Coordinator applies site CORS to public health and emergency fallback routes", async () => {
  const origin = "https://zerynxitc.github.io";
  const env = { ALLOWED_ORIGINS: origin, EMERGENCY_FALLBACK_CONFIGS: "trojan://test@example.com:443?security=tls" };
  for (let i=1;i<=4;i++) {
    const id=String(i).padStart(2,"0");
    env["CORE_"+id]={fetch:async()=>Response.json({ok:true,role:"core",core_id:id})};
    env["RADAR_"+id]={fetch:async()=>Response.json({ok:true,role:"radar"})};
  }
  for (let i=1;i<=3;i++) env["TESTER_0"+i]={fetch:async()=>Response.json({ok:true,role:"tester"})};
  env.OPTIMIZER={fetch:async()=>Response.json({ok:true,role:"optimizer"})};
  const health=await coordinator.fetch(new Request("https://cluster.example/api/v1/health",{headers:{Origin:origin}}),env);
  assert.equal(health.status,200);
  assert.equal(health.headers.get("access-control-allow-origin"),origin);
  const preflight=await coordinator.fetch(new Request("https://cluster.example/api/v1/configs/create",{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"content-type"}}),env);
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get("access-control-allow-origin"),origin);
  const create=await coordinator.fetch(new Request("https://cluster.example/api/v1/configs/create",{method:"POST",headers:{Origin:origin,"content-type":"application/json"},body:"{}"}),env);
  assert.equal(create.headers.get("access-control-allow-origin"),origin);
  const rawSecret="arbitrary-secret-line\nnot-a-uri\nsecond raw value";
  const fallback=await coordinator.fetch(new Request("https://cluster.example/api/v1/emergency-fallback",{headers:{Origin:origin}}),{ALLOWED_ORIGINS:origin,EMERGENCY_FALLBACK_CONFIGS:rawSecret});
  assert.equal(fallback.status,200);
  assert.equal(fallback.headers.get("access-control-allow-origin"),origin);
  const fallbackBody=await fallback.json();
  assert.equal(fallbackBody.configurations.length,3);
  assert.deepEqual(fallbackBody.configurations.map(item=>item.uri),rawSecret.split("\n"));
  assert.equal(fallbackBody.configurations[0].name,"کانفیگ رایگان و غیر قابل فروش");
});

test("coordinator exposes health and refuses to route without core bindings",async()=>{
 const health=await coordinator.fetch(new Request("https://cluster.example/health"),{});
 assert.equal(health.status,200);
 const healthBody=await health.json();
 assert.equal(healthBody.ok,true);
 assert.equal(healthBody.readiness_scope,"coordinator_runtime");
 const root=await coordinator.fetch(new Request("https://cluster.example/"),{});
 assert.equal(root.status,200);
 assert.equal((await root.json()).role,"coordinator");
 const route=await coordinator.fetch(new Request("https://cluster.example/api/v1/configs/create",{method:"POST"}),{});
 assert.equal(route.status,503);
});
test("coordinator internal radar refresh requires authentication",async()=>{
 const response=await coordinator.fetch(new Request("https://cluster.example/internal/radar/refresh",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}),{});
 assert.equal(response.status,401);
});
test("subscription delivery forwards only approved subscription routes",async()=>{
 let forwarded=false;
 const CORE={fetch:async request=>{forwarded=true;return Response.json({ok:true,path:new URL(request.url).pathname});}};
 const ok=await subscription.fetch(new Request("https://sub.example/api/v1/configs/create",{method:"POST"}),{CORE});
 assert.equal(ok.status,200);assert.equal(forwarded,true);
 const root=await subscription.fetch(new Request("https://sub.example/"),{CORE});
 assert.equal(root.status,200);
 assert.equal((await root.json()).role,"subscription-delivery");
 const bad=await subscription.fetch(new Request("https://sub.example/admin"),{CORE});
 assert.equal(bad.status,404);
});
test("optimizer requires internal auth and ranks supplied candidates",async()=>{
 const bad=await optimizer.fetch(new Request("https://opt.example/internal/optimize",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}),{INTERNAL_TOKEN:token});
 assert.equal(bad.status,401);
 const good=await optimizer.fetch(new Request("https://opt.example/internal/optimize",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({candidates:[{value:"fast",evidence:{latencyMs:50,successRate:1,freshnessSeconds:1,sampleCount:10}}]})}),{INTERNAL_TOKEN:token});
 assert.equal(good.status,200);const body=await good.json();assert.equal(body.ranked[0].value,"fast");
 const root=await optimizer.fetch(new Request("https://opt.example/"),{INTERNAL_TOKEN:token});
 assert.equal(root.status,200);assert.equal((await root.json()).role,"optimizer");
});


test("gateway routes directly to the four-core pool and fails over on read-only upstream failures", async () => {
  let healthChecks = 0, requestCalls = 0;
  const env = {};
  for (let i=1;i<=4;i++) env["CORE_0"+i] = { fetch: async request => {
    if(new URL(request.url).pathname==="/health"){
      healthChecks++;
      if (i===4) return Response.json({ok:true,role:"core",core_id:"04"});
      throw new Error("CORE_OFFLINE");
    }
    requestCalls++;
    return Response.json({ok:true,core:i});
  }};
  const response = await gateway.fetch(new Request("https://gateway.example/api/v1/health"),env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).core,4);
  assert.equal(healthChecks,4);
  assert.equal(requestCalls,1);
});

test("gateway does not replay state-changing requests across cores", async () => {
  let postCalls = 0;
  const env = {};
  for (let i=1;i<=4;i++) env["CORE_0"+i] = { fetch: async request => {
    if(new URL(request.url).pathname==="/health")return i===1?Response.json({ok:true,role:"core",core_id:"01"}):new Response("",{status:503});
    postCalls++;
    return Response.json({ok:false},{status:503});
  }};
  const response = await gateway.fetch(new Request("https://gateway.example/api/v1/configs/create",{method:"POST",body:"{}",headers:{"content-type":"application/json"}}),env);
  assert.equal(response.status,503);
  assert.equal(postCalls,1);
});

test("gateway remains routable with one healthy Core and reports degraded capacity", async () => {
  const env={};
  for(let i=1;i<=4;i++) env["CORE_0"+i]={fetch:async()=>Response.json({ok:i===1,role:"core",core_id:String(i).padStart(2,"0")},{status:i===1?200:503})};
  const response=await gateway.fetch(new Request("https://gateway.example/health"),env);
  assert.equal(response.status,200);
  const root=await gateway.fetch(new Request("https://gateway.example/"),env);
  assert.equal(root.status,200);
  assert.equal((await root.json()).role,"gateway");
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.role,"gateway");
  assert.equal(body.configured_cores,4);
  assert.equal(body.healthy_cores,1);
  assert.equal(body.total_cores,4);
  assert.equal(body.status,"degraded");
});


test("gateway remains routable with three configured healthy Core slots and reports degraded capacity", async () => {
  const env = {};
  for (const id of ["01","02","04"]) {
    env["CORE_"+id] = { fetch: async () => Response.json({ok:true,role:"core",core_id:id}) };
  }
  const response = await gateway.fetch(new Request("https://gateway.example/health"), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured_cores, 3);
  assert.equal(body.healthy_cores, 3);
  assert.equal(body.total_cores, 4);
  assert.equal(body.status, "degraded");
});


test("generated gateway configs bind only to the selected healthy Core pool, not the coordinator", async () => {
  const generator=await readFile(new URL("../cluster/generate-configs.mjs",import.meta.url),"utf8");
  assert.ok(generator.includes("const coreNameFor = worker =>"));
  assert.ok(generator.includes("const coreServiceBindings = coreWorkers.map"));
  assert.ok(generator.includes('return name ? service("CORE_" + id, name) : "";'));
  assert.ok(generator.includes('config = common(worker.name, "../../src/edge-gateway.ts", "", coreServiceBindings, true);'));
  assert.ok(generator.includes("CORE_HOSTS_JSON = ${toml(JSON.stringify(coreHosts))}"));
});


test("coordinator preflights and selects a healthy core before forwarding writes", async () => {
  let writeCalls = 0;
  const env = {};
  for (let i=1;i<=4;i++) env["CORE_0"+i] = { fetch: async request => {
    if (new URL(request.url).pathname === "/health") {
      if (i===1) return Response.json({ok:true,role:"core",core_id:"01"});
      throw new Error("CORE_OFFLINE");
    }
    writeCalls++;
    return Response.json({ok:true,core:i});
  }};
  const response=await coordinator.fetch(new Request("https://cluster.example/api/v1/configs/create",{method:"POST",body:"{}"}),env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).core,1);
  assert.equal(writeCalls,1);
});


test("Core fallback host parser rejects URL decorations and deduplicates entries", () => {
  const valid = "https://zerynx-core-01-v2.47-agent.workers.dev";
  const hosts = parseCoreHosts(JSON.stringify([
    valid,
    valid,
    "https://zerynx-core-02-v2.47-agent.workers.dev:443",
    "https://zerynx-core-03-v2.47-agent.workers.dev/health",
    "https://zerynx-core-04-v2.47-agent.workers.dev?debug=1",
    "https://zerynx-core-05-v2.47.workers.dev"
  ]));
  assert.deepEqual(hosts, [valid]);
});


test("Coordinator falls back to public Core URLs when a Service Binding returns 404", async () => {
  const originalFetch = globalThis.fetch;
  const hosts = Array.from({length:4},(_,i)=>"https://zerynx-core-"+String(i+1).padStart(2,"0")+"-v2.47-agent.workers.dev");
  let fallbackCalls = 0;
  try {
    globalThis.fetch = async request => {
      fallbackCalls++;
      const host = new URL(request.url).hostname;
      const match = host.match(/core-([0-9]{2})-v2/);
      assert.ok(match, "fallback must target a configured Core host");
      return Response.json({ok:true,role:"core",core_id:match[1],databases:{main:true,radar:true,telemetry:true},kv:{rate_limit:true,bot_state:true}});
    };
    const env = {
      CORE_HOSTS_JSON: JSON.stringify(hosts),
      RADAR_01:{fetch:async()=>Response.json({ok:true,role:"radar"})},
      RADAR_02:{fetch:async()=>Response.json({ok:true,role:"radar"})},
      RADAR_03:{fetch:async()=>Response.json({ok:true,role:"radar"})},
      RADAR_04:{fetch:async()=>Response.json({ok:true,role:"radar"})},
      TESTER_01:{fetch:async()=>Response.json({ok:true,role:"tester"})},
      TESTER_02:{fetch:async()=>Response.json({ok:true,role:"tester"})},
      TESTER_03:{fetch:async()=>Response.json({ok:true,role:"tester"})},
      OPTIMIZER:{fetch:async()=>Response.json({ok:true,role:"optimizer"})}
    };
    for(let i=1;i<=4;i++) env["CORE_"+String(i).padStart(2,"0")] = {
      fetch:async()=>new Response("service binding route not found",{status:404})
    };
    const response=await coordinator.fetch(new Request("https://cluster.example/api/v1/health"),env);
    assert.equal(response.status,200);
    assert.equal(fallbackCalls,4);
    const body=await response.json();
    assert.equal(body.ok,true);
    assert.equal(body.cores.length,4);
    assert.equal(body.cores.every(core=>core.ok),true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
