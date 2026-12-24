import test from "node:test";
import assert from "node:assert/strict";
import { validateGeneratedConfigs } from "../src/app.ts";

function configSet(){
 return Array.from({length:16},(_,index)=>({
  protocol:index<8?"vless-ws-tls":"trojan-ws-tls",
  profile_id:"de-profile-"+(index%8),
  uri:"test://config-"+index
 }));
}
function envWithTester(handler){
 const calls=[0,0,0];
 const make=(index)=>({fetch:async request=>{calls[index]++;return handler(await request.json(),index,calls[index]);}});
 return {env:{CONFIG_TESTING_REQUIRED:"true",TESTER_TOKEN:"a-test-secret-longer-than-thirty-two-characters",TESTER_01:make(0),TESTER_02:make(1),TESTER_03:make(2)},calls};
}

test("new subscription validation tests all 24 VLESS Trojan and Shadowsocks profiles",async()=>{
 const configs=[...configSet(),...Array.from({length:8},(_,index)=>({protocol:"shadowsocks-ws-tls",profile_id:"de-profile-"+index,uri:"ss://profile-"+index}))];
 const {env,calls}=envWithTester(async()=>Response.json({ok:true}));
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev","edge-2.workers.dev"],"de",env,"sub-24",undefined,"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
 assert.equal(result.configs.length,24);
 assert.equal(result.summary.tested,24);
 assert.equal(result.summary.verified,24);
 assert.equal(calls.reduce((a,b)=>a+b,0),24);
 assert.ok(calls.every(count=>count>0));
});

test("subscription validates all sixteen configs through three independent testers",async()=>{
 const configs=configSet(),{env,calls}=envWithTester(async()=>Response.json({ok:true}));
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev","edge-2.workers.dev"],"de",env,"sub-123");
 assert.equal(result.configs.length,16);
 assert.equal(result.summary.tested,16);
 assert.equal(result.summary.verified,16);
 assert.equal(result.summary.replaced,0);
 assert.equal(calls.reduce((a,b)=>a+b,0),16);
 assert.ok(calls.every(count=>count>0));
});

test("subscription keeps the same config after two consecutive timeouts",async()=>{
 const configs=configSet(),{env,calls}=envWithTester(async(body)=>body.config===configs[0].uri
  ? Response.json({ok:false,timeout:true,error:"VLESS_TCP_RESPONSE_TIMEOUT"},{status:422})
  : Response.json({ok:true}));
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev"],"de",env,"sub-timeout");
 assert.equal(result.configs[0].uri,configs[0].uri);
 assert.equal(result.summary.kept_after_three_timeouts,1);
 assert.equal(result.summary.tested,18);
 assert.equal(calls.reduce((a,b)=>a+b,0),18);
});

test("subscription replaces a rejected profile with the same protocol and profile id",async()=>{
 const configs=configSet(),{env}=envWithTester(async(body)=>body.config===configs[0].uri
  ? Response.json({ok:false,error:"VLESS_WEBSOCKET_HANDSHAKE_FAILED_403"},{status:422})
  : Response.json({ok:true}));
 const alternates=configs.map(item=>({...item,uri:item.uri+"-alternate"}));
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev","edge-2.workers.dev"],"de",env,"sub-replace",async()=>alternates);
 assert.equal(result.configs[0].protocol,configs[0].protocol);
 assert.equal(result.configs[0].profile_id,configs[0].profile_id);
 assert.equal(result.configs[0].uri,alternates[0].uri);
 assert.equal(result.summary.replaced,1);
});

test("subscription accepts a config that succeeds on the third timeout retry",async()=>{
 const configs=configSet(),attempts=new Map(),{env,calls}=envWithTester(async(body)=>{
  if(body.config!==configs[0].uri)return Response.json({ok:true});
  const count=(attempts.get(body.config)||0)+1;attempts.set(body.config,count);
  return count<3
   ? Response.json({ok:false,timeout:true,error:"VLESS_TCP_RESPONSE_TIMEOUT"},{status:422})
   : Response.json({ok:true});
 });
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev"],"de",env,"sub-third-pass");
 assert.equal(result.configs[0].uri,configs[0].uri);
 assert.equal(result.summary.verified,16);
 assert.equal(result.summary.kept_after_three_timeouts,0);
 assert.equal(result.summary.tested,18);
 assert.equal(calls.reduce((a,b)=>a+b,0),18);
});

test("tester transport TimeoutError is retried instead of treated as infrastructure failure",async()=>{
 const configs=configSet(),attempts=new Map(),calls=[0,0,0];
 const make=(index)=>({fetch:async request=>{
  calls[index]++;
  const body=await request.json();
  if(body.config!==configs[0].uri)return Response.json({ok:true});
  const count=(attempts.get(body.config)||0)+1;attempts.set(body.config,count);
  if(count<3)throw new DOMException("The operation timed out","TimeoutError");
  return Response.json({ok:true});
 }});
 const env={CONFIG_TESTING_REQUIRED:"true",TESTER_TOKEN:"a-test-secret-longer-than-thirty-two-characters",TESTER_01:make(0),TESTER_02:make(1),TESTER_03:make(2)};
 const result=await validateGeneratedConfigs(configs,"client-uuid",["edge-1.workers.dev"],"de",env,"sub-transport-timeout");
 assert.equal(result.summary.verified,16);
 assert.equal(result.summary.kept_after_three_timeouts,0);
 assert.equal(result.summary.tested,18);
 assert.equal(calls.reduce((a,b)=>a+b,0),18);
});
