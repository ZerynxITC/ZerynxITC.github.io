import test from "node:test";
import assert from "node:assert/strict";
import coordinator from "../cluster/coordinator-worker.ts";
import subscription from "../cluster/subscription-worker.ts";
import optimizer from "../cluster/optimizer-worker.ts";

const token="cluster-test-token-with-more-than-32-characters";
test("coordinator exposes health and refuses to route without core bindings",async()=>{
 const health=await coordinator.fetch(new Request("https://cluster.example/health"),{});
 assert.equal(health.status,503);\n const healthBody=await health.json();\n assert.equal(healthBody.ok,false);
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
 const bad=await subscription.fetch(new Request("https://sub.example/admin"),{CORE});
 assert.equal(bad.status,404);
});
test("optimizer requires internal auth and ranks supplied candidates",async()=>{
 const bad=await optimizer.fetch(new Request("https://opt.example/internal/optimize",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}),{INTERNAL_TOKEN:token});
 assert.equal(bad.status,401);
 const good=await optimizer.fetch(new Request("https://opt.example/internal/optimize",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({candidates:[{value:"fast",evidence:{latencyMs:50,successRate:1,freshnessSeconds:1,sampleCount:10}}]})}),{INTERNAL_TOKEN:token});
 assert.equal(good.status,200);const body=await good.json();assert.equal(body.ranked[0].value,"fast");
});
