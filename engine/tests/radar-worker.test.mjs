import test from "node:test";
import assert from "node:assert/strict";
import radar from "../cluster/radar-worker.ts";

const token="radar-test-token-that-is-at-least-32-chars";
test("radar Worker exposes health without leaking internal token",async()=>{
 const response=await radar.fetch(new Request("https://radar.example/health"),{RADAR_POOL_ID:"1",INTERNAL_TOKEN:token});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.role,"radar");
 assert.equal(JSON.stringify(body).includes(token),false);
});
test("radar Worker rejects unauthorized scans and invalid task assignments",async()=>{
 const env={RADAR_POOL_ID:"1",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]',RADAR_DB:{batch:async()=>[],prepare:()=>({bind:()=>({})})}};
 const unauthorized=await radar.fetch(new Request("https://radar.example/internal/radar/scan",{method:"POST",body:"{}"}),env);
 assert.equal(unauthorized.status,401);
 const mismatch=await radar.fetch(new Request("https://radar.example/internal/radar/scan",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({core_id:1,kind:"ip",radar_index:2,host:"example.workers.dev"})}),env);
 assert.equal(mismatch.status,200);\n const mismatchBody=await mismatch.json();\n assert.equal(mismatchBody.ok,false);\n assert.equal(mismatchBody.results[0].error,"TASK_ASSIGNED_TO_DIFFERENT_POOL");
});

test("radar batch endpoint rejects batches larger than four tasks",async()=>{
 const tasks=Array.from({length:5},(_,i)=>({core_id:1,kind:"ip",radar_index:i+1,host:"example.workers.dev"}));
 const response=await radar.fetch(new Request("https://radar.example/internal/radar/batch",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({tasks})}),{RADAR_POOL_ID:"1",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]'});
 assert.equal(response.status,400);
});
