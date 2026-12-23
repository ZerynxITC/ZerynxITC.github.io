import { getRadarTaskPool, getRadarStoreId, scoreCandidate, rankCandidates } from "../src/core-i7.ts";
import { resolveWorkerIPv4Evidence, getRadarProviderNames } from "../src/dns-radar.ts";

interface Env {
  RADAR_POOL_ID?: string;
  INTERNAL_TOKEN?: string;
  RADAR_HOST_ALLOWLIST?: string;
  RADAR_DB?: D1Database;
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
    if(request.method==="GET"&&(url.pathname==="/health"||url.pathname==="/")){
      const pool=Number(env.RADAR_POOL_ID);
      const configured=Number.isInteger(pool)&&pool>=1&&pool<=4&&String(env.INTERNAL_TOKEN||"").length>=32&&allowedHosts(env).length>0;
      if(!env.RADAR_DB)return json({ok:false,role:"radar",pool,error:"RADAR_DATABASE_NOT_CONFIGURED",status:"unavailable"},503);
      if(!configured)return json({ok:false,role:"radar",pool,error:"RADAR_CONFIGURATION_INCOMPLETE",status:"unavailable"},503);
      try{await env.RADAR_DB.prepare("SELECT 1 AS ok").first();return json({ok:true,role:"radar",pool,status:"ready",endpoints:{health:"GET /health",batch:"POST /internal/radar/batch",scan:"POST /internal/radar/scan"}});}
      catch{return json({ok:false,role:"radar",pool,error:"RADAR_DATABASE_UNAVAILABLE",status:"unavailable"},503);}
    }
    if(request.method!=="POST"||!["/internal/radar/scan","/internal/radar/batch"].includes(url.pathname))return json({ok:false,error:"NOT_FOUND"},404);
    if(!authorized(request,env))return json({ok:false,error:"UNAUTHORIZED"},401);
    const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
    if(!body)return json({ok:false,error:"INVALID_JSON"},400);
    const rawTasks=Array.isArray(body.tasks)?body.tasks:[body];
    if(rawTasks.length<1||rawTasks.length>4)return json({ok:false,error:"RADAR_BATCH_SIZE_LIMIT"},400);
    const poolId=Number(env.RADAR_POOL_ID),allowlist=allowedHosts(env);
    const results=await Promise.all(rawTasks.map(async(raw)=>{
      const task=raw as Record<string,unknown>;
      const core=Number(task.core_id),index=Number(task.radar_index),kind=String(task.kind||"");
      if((kind!=="ip"&&kind!=="dns")||!Number.isInteger(core)||!Number.isInteger(index))return {ok:false,error:"INVALID_RADAR_TASK"};
      const pool=getRadarTaskPool(core,kind,index);
      if(pool!==poolId)return {ok:false,error:"TASK_ASSIGNED_TO_DIFFERENT_POOL",expected_pool:pool};
      const storeId=getRadarStoreId(kind as "ip"|"dns",index);
      if(Number(task.store_id)!==storeId)return {ok:false,error:"INVALID_RADAR_STORE_ASSIGNMENT",expected_store:storeId};
      const host=String(task.host||"").toLowerCase();
      if(!allowlist.includes(host))return {ok:false,error:"HOST_NOT_ALLOWLISTED"};
      const evidence=await resolveWorkerIPv4Evidence(host,getRadarProviderNames(core,index));
      let ranked:unknown[];
      if(kind==="dns"){
        ranked=evidence.map(item=>({provider:item.provider,ok:item.ok,latency_ms:item.latencyMs,addresses:item.addresses,
          score:scoreCandidate({latencyMs:item.latencyMs,successRate:item.ok?1:0,freshnessSeconds:0,sampleCount:1,quarantined:!item.ok})}));
      }else{
        const ips=[...new Set(evidence.flatMap(item=>item.addresses))];
        const probes=await Promise.all(ips.slice(0,12).map(async ip=>{
          const probe=await probeTcp(ip);
          return {value:ip,evidence:{latencyMs:probe.latencyMs,successRate:probe.ok?1:0,freshnessSeconds:0,sampleCount:1,quarantined:!probe.ok}};
        }));
        ranked=rankCandidates(probes).map(item=>{const evidence=probes.find(candidate=>candidate.value===item.value)?.evidence;return {ip:item.value,score:item.score,latency_ms:item.latencyMs,success_rate:evidence?.successRate??0,freshness_seconds:evidence?.freshnessSeconds??0,sample_count:evidence?.sampleCount??1,quarantined:evidence?.quarantined??false};});
      }
      const result={ok:true,pool,store_id:storeId,core_id:core,kind,radar_index:index,host,providers:evidence,results:ranked,checked_at:new Date().toISOString()};
      return result;
    }));
    if(!env.RADAR_DB)return json({ok:false,error:"RADAR_DATABASE_NOT_CONFIGURED"},503);
    const statements=results.filter(item=>(item as Record<string,unknown>).ok===true).map(raw=>{
      const item=raw as Record<string,unknown>;
      return env.RADAR_DB!.prepare(
        "INSERT INTO radar_results (id,core_id,pool_id,store_id,radar_kind,radar_index,host,payload_json,checked_at) VALUES (?,?,?,?,?,?,?,?,?) " +
        "ON CONFLICT(core_id,store_id,radar_kind,radar_index,host) DO UPDATE SET pool_id=excluded.pool_id,payload_json=excluded.payload_json,checked_at=excluded.checked_at"
      ).bind(crypto.randomUUID(),item.core_id,poolId,item.store_id,item.kind,item.radar_index,item.host,JSON.stringify(item),Date.now());
    });
    try{if(statements.length)await env.RADAR_DB.batch(statements);}
    catch(error){console.error("ZERYNX_RADAR_D1_WRITE_FAILURE",error instanceof Error?error.message:"unknown");return json({ok:false,error:"RADAR_PERSISTENCE_FAILED"},503);}
    return json({ok:results.every(item=>(item as Record<string,unknown>).ok===true),pool:poolId,processed:results.length,results});
  }
};
