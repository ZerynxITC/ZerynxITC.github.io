import { getRadarTaskPool, scoreCandidate, rankCandidates } from "../src/core-i7.ts";
import { resolveWorkerIPv4Evidence } from "../src/dns-radar.ts";

interface KV { put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>; }
interface Env {
  RADAR_POOL_ID?: string;
  INTERNAL_TOKEN?: string;
  RADAR_HOST_ALLOWLIST?: string;
  RADAR_STATE?: KV;
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
function authorized(request:Request,env:Env):boolean{
  const expected=String(env.INTERNAL_TOKEN||"");
  const header=request.headers.get("authorization")||"";
  return expected.length>=32 && header==="Bearer "+expected;
}
function allowedHosts(env:Env):string[]{
  try {const parsed=JSON.parse(env.RADAR_HOST_ALLOWLIST||"[]");return Array.isArray(parsed)?parsed.filter((x):x is string=>typeof x==="string").map(x=>x.toLowerCase()):[];}
  catch{return [];}
}
async function probeTcp(ip:string):Promise<{ok:boolean;latencyMs:number}>{
  const started=Date.now();
  let socket: {opened:Promise<unknown>;close():void}|undefined;
  let timer: ReturnType<typeof setTimeout>|undefined;
  try{
    const {connect}=await import("cloudflare:sockets");
    socket=connect({hostname:ip,port:443});
    await Promise.race([
      socket.opened,
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("TCP_TIMEOUT")),1400);})
    ]);
    return {ok:true,latencyMs:Date.now()-started};
  }catch{return {ok:false,latencyMs:Date.now()-started};}
  finally{if(timer)clearTimeout(timer);try{socket?.close();}catch{}}
}
export default {
  async fetch(request:Request,env:Env):Promise<Response>{
    const url=new URL(request.url);
    if(request.method==="GET"&&url.pathname==="/health")return json({ok:true,role:"radar",pool:Number(env.RADAR_POOL_ID||0),status:"ready"});
    if(request.method!=="POST"||url.pathname!=="/internal/radar/scan")return json({ok:false,error:"NOT_FOUND"},404);
    if(!authorized(request,env))return json({ok:false,error:"UNAUTHORIZED"},401);
    const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
    if(!body)return json({ok:false,error:"INVALID_JSON"},400);
    const core=Number(body.core_id),index=Number(body.radar_index),kind=String(body.kind||"");
    if((kind!=="ip"&&kind!=="dns")||!Number.isInteger(core)||!Number.isInteger(index))return json({ok:false,error:"INVALID_RADAR_TASK"},400);
    const pool=getRadarTaskPool(core,kind,index);
    if(pool!==Number(env.RADAR_POOL_ID))return json({ok:false,error:"TASK_ASSIGNED_TO_DIFFERENT_POOL",expected_pool:pool},409);
    const host=String(body.host||"").toLowerCase();
    if(!allowedHosts(env).includes(host))return json({ok:false,error:"HOST_NOT_ALLOWLISTED"},403);
    const evidence=await resolveWorkerIPv4Evidence(host);
    let results:unknown[];
    if(kind==="dns"){
      results=evidence.map(item=>({
        provider:item.provider,ok:item.ok,latency_ms:item.latencyMs,addresses:item.addresses,
        score:scoreCandidate({latencyMs:item.latencyMs,successRate:item.ok?1:0,freshnessSeconds:0,sampleCount:1,quarantined:!item.ok})
      }));
    }else{
      const ips=[...new Set(evidence.flatMap(item=>item.addresses))];
      const probes=await Promise.all(ips.map(async ip=>{
        const probe=await probeTcp(ip);
        return {value:ip,evidence:{latencyMs:probe.latencyMs,successRate:probe.ok?1:0,freshnessSeconds:0,sampleCount:1,quarantined:!probe.ok}};
      }));
      results=rankCandidates(probes).map(item=>({ip:item.value,score:item.score,latency_ms:item.latencyMs}));
    }
    const result={ok:true,pool,core_id:core,kind,radar_index:index,host,providers:evidence,results,checked_at:new Date().toISOString()};
    if(env.RADAR_STATE)await env.RADAR_STATE.put(`zerynx-core-i7:radar:${core}:${kind}:${index}:${host}`,JSON.stringify(result),{expirationTtl:300});
    return json(result);
  }
};
