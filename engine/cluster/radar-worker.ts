import { getRadarTaskPool, scoreCandidate, rankCandidates } from "../src/core-i7.ts";
import { resolveWorkerIPv4Evidence } from "../src/dns-radar.ts";

interface KV { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>; }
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
      const host=String(task.host||"").toLowerCase();
      if(!allowlist.includes(host))return {ok:false,error:"HOST_NOT_ALLOWLISTED"};
      const evidence=await resolveWorkerIPv4Evidence(host);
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
        ranked=rankCandidates(probes).map(item=>({ip:item.value,score:item.score,latency_ms:item.latencyMs}));
      }
      const result={ok:true,pool,core_id:core,kind,radar_index:index,host,providers:evidence,results:ranked,checked_at:new Date().toISOString()};
      if(env.RADAR_STATE)await env.RADAR_STATE.put(`zerynx-core-i7:radar:${core}:${kind}:${index}:${host}`,JSON.stringify(result),{expirationTtl:300});
      return result;
    }));
    if(env.RADAR_STATE){
      const byHost=new Map<string,Array<{ip:string;score:number}>>();
      for(const raw of results){
        const item=raw as Record<string,unknown>;
        if(item.ok!==true||item.kind!=="ip"||typeof item.host!=="string"||!Array.isArray(item.results))continue;
        const list=byHost.get(item.host)||[];
        for(const candidate of item.results){
          const row=candidate as Record<string,unknown>;
          if(typeof row.ip==="string"&&Number.isFinite(Number(row.score)))list.push({ip:row.ip,score:Number(row.score)});
        }
        byHost.set(item.host,list);
      }
      await Promise.all([...byHost.entries()].map(async([host,current])=>{
        const key=`zerynx-core-i7:radar:latest:${host}:pool:${poolId}`;
        let previous:Array<{ip:string;score:number}>=[];
        try{const raw=await env.RADAR_STATE!.get(key);if(raw)previous=(JSON.parse(raw) as {ips?:Array<{ip:string;score:number}>}).ips||[];}catch{}
        const merged=[...previous,...current].sort((a,b)=>b.score-a.score);
        const unique=[...new Map(merged.map(item=>[item.ip,item])).values()].slice(0,12);
        await env.RADAR_STATE!.put(key,JSON.stringify({ips:unique,updated_at:new Date().toISOString(),pool:poolId,host}),{expirationTtl:300});
      }));
    }
    return json({ok:results.every(item=>(item as Record<string,unknown>).ok===true),pool:poolId,processed:results.length,results});
  }
};
