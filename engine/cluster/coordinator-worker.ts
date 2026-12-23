import { CORE_COUNT, listRadarTasks, getTesterAssignment } from "../src/core-i7.ts";
interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?:Fetcher; CORE_02?:Fetcher; CORE_03?:Fetcher; CORE_04?:Fetcher; CORE_05?:Fetcher; CORE_06?:Fetcher; CORE_07?:Fetcher;
  RADAR_01?:Fetcher; RADAR_02?:Fetcher; RADAR_03?:Fetcher; RADAR_04?:Fetcher;
  TESTER_01?:Fetcher; TESTER_02?:Fetcher; TESTER_03?:Fetcher; OPTIMIZER?:Fetcher;
  CLUSTER_INTERNAL_TOKEN?:string; RADAR_TOKEN?:string; TESTER_TOKEN?:string; RADAR_HOSTS_JSON?:string;
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
function tokenOk(request:Request,token:string|undefined):boolean{
 const expected=String(token||""),actual=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
 if(expected.length<32||actual.length!==expected.length)return false;
 let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^actual.charCodeAt(i);
 return diff===0;
}
function coreBindings(env:Env):Fetcher[]{return [env.CORE_01,env.CORE_02,env.CORE_03,env.CORE_04,env.CORE_05,env.CORE_06,env.CORE_07].filter((x):x is Fetcher=>!!x);}
function radarBindings(env:Env):Array<Fetcher|undefined>{return [env.RADAR_01,env.RADAR_02,env.RADAR_03,env.RADAR_04];}
let coreHealthCacheUntil=0;
let healthyCoreCache:Fetcher[]=[];
let coreHealthCacheBindings:Fetcher[]=[];
let coreHealthPromise:Promise<Fetcher[]>|null=null;
async function getHealthyCoreBindings(env:Env):Promise<Fetcher[]>{
 const bindings=coreBindings(env);
 if(!bindings.length)return [];
 const sameBindings=bindings.length===coreHealthCacheBindings.length&&bindings.every((binding,index)=>binding===coreHealthCacheBindings[index]);
 if(!sameBindings){
  coreHealthCacheBindings=bindings;
  coreHealthCacheUntil=0;
  healthyCoreCache=[];
  coreHealthPromise=null;
 }
 if(Date.now()<coreHealthCacheUntil)return healthyCoreCache;
 if(!coreHealthPromise){
  let pending:Promise<Fetcher[]>;
  pending=Promise.all(bindings.map(async binding=>{
   try{return (await binding.fetch(new Request("https://internal/api/v1/ping"))).ok?binding:null;}
   catch{return null;}
  })).then(results=>{
   const healthy=results.filter((item):item is Fetcher=>!!item);
   const stillCurrent=bindings.length===coreHealthCacheBindings.length&&bindings.every((binding,index)=>binding===coreHealthCacheBindings[index]);
   if(stillCurrent){healthyCoreCache=healthy;coreHealthCacheUntil=Date.now()+3000;}
   return healthy;
  }).finally(()=>{if(coreHealthPromise===pending)coreHealthPromise=null;});
  coreHealthPromise=pending;
 }
 return coreHealthPromise;
}
function parseRadarHosts(raw:string|undefined):string[]{
 try{const x=JSON.parse(raw||"[]");return Array.isArray(x)?x.filter((v):v is string=>typeof v==="string"&&v.endsWith(".workers.dev")):[];}catch{return [];}
}
async function dispatchRadarWave(env:Env,wave:number):Promise<unknown>{
 const tasks=listRadarTasks(),hosts=parseRadarHosts(env.RADAR_HOSTS_JSON);
 if(!hosts.length||String(env.RADAR_TOKEN||"").length<32)return {ok:false,error:"RADAR_CONFIGURATION_MISSING"};
 const grouped=radarBindings(env).map((binding,index)=>{
  const pool=index+1,poolTasks=tasks.filter(task=>task.pool===pool);
  return {pool,binding,tasks:poolTasks.slice(wave*4,wave*4+4).map(task=>({...task,host:hosts[(task.core_id-1)%hosts.length]}))};
 });
 const results=await Promise.all(grouped.map(async group=>{
  if(!group.binding||!group.tasks.length)return {pool:group.pool,ok:false,error:"RADAR_BINDING_OR_BATCH_MISSING"};
  try{
   const response=await group.binding.fetch(new Request("https://internal/internal/radar/batch",{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+env.RADAR_TOKEN},
    body:JSON.stringify({tasks:group.tasks})
   }));
   const result=await response.json().catch(()=>null) as Record<string,unknown>|null;
   return {pool:group.pool,status:response.status,ok:response.ok&&result?.ok===true,result};
  }catch(error){return {pool:group.pool,ok:false,error:error instanceof Error?error.message:"RADAR_DISPATCH_FAILED"};}
 }));
 return {ok:results.every(x=>(x as Record<string,unknown>).ok===true),wave,results};
}
export default {
 async scheduled(controller:ScheduledController,env:Env,ctx:ExecutionContext):Promise<void>{
  const wave=Math.floor(controller.scheduledTime/60_000)%5;
  ctx.waitUntil(dispatchRadarWave(env,wave).catch(error=>console.error("ZERYNX_RADAR_SCHEDULE_FAILURE",error instanceof Error?error.message:"unknown")));
 },
 async fetch(request:Request,env:Env):Promise<Response>{
  const url=new URL(request.url);
  if(request.method==="GET"&&url.pathname==="/health"){
   const configured=coreBindings(env).length===CORE_COUNT&&radarBindings(env).every(Boolean)&&[env.TESTER_01,env.TESTER_02,env.TESTER_03,env.OPTIMIZER].every(Boolean)&&String(env.CLUSTER_INTERNAL_TOKEN||"").length>=32&&String(env.RADAR_TOKEN||"").length>=32&&String(env.TESTER_TOKEN||"").length>=32;
   const healthyCores=await getHealthyCoreBindings(env);
   const ready=configured&&healthyCores.length>0;
   const fullyReady=ready&&healthyCores.length===CORE_COUNT;
   return json({ok:ready,role:"coordinator",cores:CORE_COUNT,healthy_cores:healthyCores.length,main_worker_count:22,total_worker_count:27,status:fullyReady?"ready":ready?"degraded":"unavailable"},ready?200:503);
  }
  if(request.method==="GET"&&url.pathname==="/api/v1/health"){
   const cores=coreBindings(env);
   const radars=radarBindings(env).filter((x):x is Fetcher=>!!x);
   const testers=[env.TESTER_01,env.TESTER_02,env.TESTER_03].filter((x):x is Fetcher=>!!x);
   const optimizer=env.OPTIMIZER?[env.OPTIMIZER]:[];
   const checkGroup=async(items:Fetcher[],path:string)=>Promise.all(items.map(async(binding,index)=>{
    try{const response=await binding.fetch(new Request("https://internal"+path));return {index:index+1,ok:response.ok,status:response.status};}
    catch{return {index:index+1,ok:false,status:0};}
   }));
   const [coreChecks,radarChecks,testerChecks,optimizerChecks]=await Promise.all([
    checkGroup(cores,"/api/v1/health"),checkGroup(radars,"/health"),checkGroup(testers,"/health"),checkGroup(optimizer,"/health")
   ]);
   const all=[...coreChecks,...radarChecks,...testerChecks,...optimizerChecks];
   const ok=cores.length===CORE_COUNT&&radars.length===4&&testers.length===3&&optimizer.length===1&&all.every(x=>x.ok);
   return json({ok,cluster:"ZERYNX CORE i7 multi ultra",main_worker_count:22,total_worker_count:27,cores:coreChecks,radars:radarChecks,testers:testerChecks,optimizer:optimizerChecks},ok?200:503);
  }
  if(request.method==="POST"&&url.pathname==="/internal/radar/refresh"){
   if(!tokenOk(request,env.CLUSTER_INTERNAL_TOKEN))return json({ok:false,error:"UNAUTHORIZED"},401);
   const body=await request.json().catch(()=>({})) as Record<string,unknown>;
   const wave=Number(body.wave??(Math.floor(Date.now()/60_000)%5));
   if(!Number.isInteger(wave)||wave<0||wave>4)return json({ok:false,error:"INVALID_RADAR_WAVE"},400);
   return json(await dispatchRadarWave(env,wave));
  }
  if(request.method==="POST"&&url.pathname==="/internal/config/test"){
   if(!tokenOk(request,env.CLUSTER_INTERNAL_TOKEN))return json({ok:false,error:"UNAUTHORIZED"},401);
   const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
   if(!body||typeof body.subscription_id!=="string"||typeof body.config!=="string")return json({ok:false,error:"INVALID_TEST_REQUEST"},400);
   const sequence=Number(body.sequence||0),index=getTesterAssignment(body.subscription_id,sequence)+1;
   const tester=([env.TESTER_01,env.TESTER_02,env.TESTER_03] as Array<Fetcher|undefined>)[index-1];
   if(!tester)return json({ok:false,error:"TESTER_BINDING_UNAVAILABLE"},503);
   const response=await tester.fetch(new Request("https://internal/probe/config",{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+String(env.TESTER_TOKEN||"")},
    body:JSON.stringify({config:body.config})
   }));
   return new Response(response.body,{status:response.status,headers:response.headers});
  }
  if(request.method==="POST"&&url.pathname==="/internal/optimize"){
   if(!tokenOk(request,env.CLUSTER_INTERNAL_TOKEN))return json({ok:false,error:"UNAUTHORIZED"},401);
   if(!env.OPTIMIZER)return json({ok:false,error:"OPTIMIZER_UNAVAILABLE"},503);
   const body=await request.text();
   return env.OPTIMIZER.fetch(new Request("https://internal/internal/optimize",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+String(env.CLUSTER_INTERNAL_TOKEN||"")},body}));
  }
  const cores=await getHealthyCoreBindings(env);
  if(!cores.length)return json({ok:false,error:"NO_HEALTHY_CORE_BINDINGS"},503);
  const start=hash((request.headers.get("cf-connecting-ip")||"anonymous")+url.pathname)%cores.length;
  let last:Response|undefined;
  for(let i=0;i<cores.length;i++){
   const core=cores[(start+i)%cores.length];
   try{
    const response=await core.fetch(request.clone());
    if(response.status<500||!["GET","HEAD"].includes(request.method))return response;
    last=response;
   }catch(error){
    if(!["GET","HEAD"].includes(request.method))return json({ok:false,error:"CORE_REQUEST_FAILED"},502);
    last=json({ok:false,error:error instanceof Error?error.message:"CORE_REQUEST_FAILED"},502);
   }
  }
  return last||json({ok:false,error:"ALL_CORES_UNAVAILABLE"},503);
 }
};
function hash(value:string):number{let h=2166136261;for(const c of value)h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
