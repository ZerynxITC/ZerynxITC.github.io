import test from "node:test";
import assert from "node:assert/strict";
import radar from "../cluster/radar-worker.ts";

const token="radar-test-token-that-is-at-least-32-chars";
test("radar Worker exposes health without leaking internal token",async()=>{
 const env={RADAR_POOL_ID:"1",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]',RADAR_DB:{prepare:()=>({first:async()=>({ok:1})}),batch:async()=>[]}};
 const response=await radar.fetch(new Request("https://radar.example/health"),env);
 const root=await radar.fetch(new Request("https://radar.example/"),env);
 assert.equal(root.status,200);
 assert.equal((await root.json()).role,"radar");
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.role,"radar");
 assert.equal(JSON.stringify(body).includes(token),false);
});
test("radar Worker rejects unauthorized scans and invalid task assignments",async()=>{
 const env={RADAR_POOL_ID:"1",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]',RADAR_DB:{batch:async()=>[],prepare:()=>({bind:()=>({})})}};
 const unauthorized=await radar.fetch(new Request("https://radar.example/internal/radar/scan",{method:"POST",body:"{}"}),env);
 assert.equal(unauthorized.status,401);
 const mismatch=await radar.fetch(new Request("https://radar.example/internal/radar/scan",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({core_id:1,kind:"ip",radar_index:2,store_id:2,host:"example.workers.dev"})}),env);
 assert.equal(mismatch.status,200);
 const mismatchBody=await mismatch.json();
 assert.equal(mismatchBody.ok,false);
 assert.equal(mismatchBody.results[0].error,"TASK_ASSIGNED_TO_DIFFERENT_POOL");
});

test("radar batch endpoint rejects batches larger than four tasks",async()=>{
 const tasks=Array.from({length:5},(_,i)=>({core_id:1,kind:"ip",radar_index:i+1,host:"example.workers.dev"}));
 const response=await radar.fetch(new Request("https://radar.example/internal/radar/batch",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({tasks})}),{RADAR_POOL_ID:"1",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]'});
 assert.equal(response.status,400);
});

test("DNS radar persists provider evidence to the dedicated D1 store",async()=>{
 const originalFetch=globalThis.fetch;
 const written=[];
 const RADAR_DB={
  prepare(sql){return {bind(...values){return {sql,values};}};},
  async batch(statements){written.push(...statements);return [];}
 };
 globalThis.fetch=async(input)=>{
  const url=new URL(String(input));
  const encoded=(url.searchParams.get("dns")||"").replace(/-/g,"+").replace(/_/g,"/");
  const query=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const question=query.slice(12);
  const answer=Uint8Array.from([0xc0,0x0c,0,1,0,1,0,0,0,60,0,4,104,16,0,1]);
  const packet=new Uint8Array(12+question.length+answer.length);
  const view=new DataView(packet.buffer);
  view.setUint16(0,(query[0]<<8)|query[1]);view.setUint16(2,0x8180);view.setUint16(4,1);view.setUint16(6,1);
  packet.set(question,12);packet.set(answer,12+question.length);
  return new Response(packet,{status:200,headers:{"content-type":"application/dns-message"}});
 };
 try{
  const response=await radar.fetch(new Request("https://radar.example/internal/radar/batch",{
   method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
   body:JSON.stringify({tasks:[{core_id:1,kind:"dns",radar_index:1,store_id:4,host:"example.workers.dev"}]})
  }),{RADAR_POOL_ID:"2",INTERNAL_TOKEN:token,RADAR_HOST_ALLOWLIST:'["example.workers.dev"]',RADAR_DB});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.results[0].providers.length,2);
  assert.equal(written.length,1);
  assert.match(written[0].sql,/INSERT INTO radar_results/);
  assert.ok(written[0].sql.includes("ON CONFLICT(core_id,store_id,radar_kind,radar_index,host)"));
  assert.equal(written[0].values[4],"dns");
 }finally{globalThis.fetch=originalFetch;}
});
