import { CORE_COUNT, listRadarTasks, getTesterAssignment } from "../src/core-i7.ts";
interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  ALLOWED_ORIGINS?:string;
  CORE_01?:Fetcher; CORE_02?:Fetcher; CORE_03?:Fetcher; CORE_04?:Fetcher;
  RADAR_01?:Fetcher; RADAR_02?:Fetcher; RADAR_03?:Fetcher; RADAR_04?:Fetcher;
  TESTER_01?:Fetcher; TESTER_02?:Fetcher; TESTER_03?:Fetcher; OPTIMIZER?:Fetcher;
  CLUSTER_INTERNAL_TOKEN?:string; RADAR_TOKEN?:string; TESTER_TOKEN?:string; RADAR_HOSTS_JSON?:string; CORE_HOSTS_JSON?:string; EMERGENCY_FALLBACK_CONFIGS?:string;
}
const json=(body:unknown,status=200,extraHeaders:Record<string,string>={})=>Response.json(body,{status,headers:{"cache-control":"no-store",...extraHeaders}});
function corsHeaders(request:Request,env:Env):Record<string,string>{
 const origin=request.headers.get("Origin")||"";
 const allowed=String(env.ALLOWED_ORIGINS||"https://zerynxitc.github.io").split(",").map(value=>value.trim()).filter(Boolean);
 if(!origin||!allowed.includes(origin))return {"Vary":"Origin"};
 return {"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"GET,POST,OPTIONS","Access-Control-Allow-Headers":"Content-Type,Authorization,X-Zerynx-Subscription-Mode","Access-Control-Max-Age":"86400","Vary":"Origin"};
}
function withCors(response:Response,request:Request,env:Env):Response{
 const headers=new Headers(response.headers);
 for(const [key,value] of Object.entries(corsHeaders(request,env)))headers.set(key,value);
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
function tokenOk(request:Request,token:string|undefined):boolean{
 const expected=String(token||""),actual=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
 if(expected.length<32||actual.length!==expected.length)return false;
 let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^actual.charCodeAt(i);
 return diff===0;
}
export function parseCoreHosts(raw: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    const hosts: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string") continue;
      try {
        const rawUrl = value.trim();
        const authority = /^https:\/\/([^/?#]+)\/?$/i.exec(rawUrl)?.[1] || "";
        if (!authority || authority.includes("@") || authority.includes(":")) continue;
        const url = new URL(rawUrl);
        const host = url.hostname.toLowerCase();
        const validWorkerHost =
          /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])\.workers\.dev$/i.test(host);
        if (url.protocol !== "https:" || url.username || url.password || url.port ||
            url.pathname !== "/" || url.search || url.hash || !validWorkerHost ||
            url.origin !== "https://" + host) continue;
        hosts.push(url.origin);
      } catch {
        // Ignore malformed entries; one bad URL must not invalidate the pool.
      }
    }
    return [...new Set(hosts)];
  } catch {
    return [];
  }
}
function parseCoreHostSlots(raw: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.map(value => typeof value === "string" ? (parseCoreHosts(JSON.stringify([value]))[0] || "") : "");
  } catch {
    return [];
  }
}
function coreBindings(env: Env): Fetcher[] {
  const services = [env.CORE_01, env.CORE_02, env.CORE_03, env.CORE_04];
  const hosts = parseCoreHostSlots(env.CORE_HOSTS_JSON);
  return services.map((service, index) => ({
    async fetch(request: Request): Promise<Response> {
      let serviceResponse: Response | undefined;
      let serviceFailed = false;
      if (service) {
        try {
          const incoming = new URL(request.url);
          const internalRequest = new Request("https://internal" + incoming.pathname + incoming.search, request.clone());
          const response = await service.fetch(internalRequest);
          // A Service Binding can return a route-level 404 even while the public workers.dev
          // endpoint is reachable. Treat every non-2xx as a candidate for the explicit URL
          // fallback; preserve the binding response if fallback also fails.
          if (response.ok) return response;
          serviceResponse = response;
          console.error("ZERYNX_CORE_SERVICE_ROUTE_RESPONSE", JSON.stringify({
            core: index + 1,
            method: request.method,
            path: incoming.pathname,
            status: response.status,
            content_type: response.headers.get("content-type") || ""
          }));
        } catch (error) {
          serviceFailed = true;
          console.error("ZERYNX_CORE_BINDING_FETCH_FAILURE", JSON.stringify({
            core: index + 1,
            error_name: error instanceof Error ? error.name : "UnknownError"
          }));
        }
      }

      const host = hosts[index];
      if (!host) {
        // Preserve the actual Core HTTP response instead of converting its 5xx
        // into a misleading status=0 when no fallback URL is configured.
        if (serviceResponse) return serviceResponse;
        throw new Error(serviceFailed ? "CORE_SERVICE_BINDING_FAILED" : "CORE_FALLBACK_UNAVAILABLE");
      }

      const incoming = new URL(request.url);
      const target = new URL(incoming.pathname + incoming.search, host);
      try {
        const fallbackResponse = await fetch(new Request(target.toString(), request.clone()));
        // Do not let an HTML workers.dev 404 hide the bound Core's useful response.
        if (fallbackResponse.ok) return fallbackResponse;
        if (serviceResponse) return serviceResponse;
        return fallbackResponse;
      } catch (error) {
        console.error("ZERYNX_CORE_FALLBACK_FETCH_FAILURE", JSON.stringify({
          core: index + 1,
          error_name: error instanceof Error ? error.name : "UnknownError"
        }));
        if (serviceResponse) return serviceResponse;
        throw new Error("CORE_FALLBACK_FETCH_FAILED");
      }
    }
  }));
}
function activeCoreBindings(env: Env): Array<{ binding: Fetcher; coreId: string }> {
  const services = [env.CORE_01, env.CORE_02, env.CORE_03, env.CORE_04];
  const hosts = parseCoreHostSlots(env.CORE_HOSTS_JSON);
  return coreBindings(env).map((binding, index) => ({
    binding,
    coreId: String(index + 1).padStart(2, "0"),
    active: !!services[index] || !!hosts[index]
  })).filter((slot): slot is { binding: Fetcher; coreId: string; active: true } => slot.active)
    .map(({ binding, coreId }) => ({ binding, coreId }));
}
function radarBindings(env:Env):Array<Fetcher|undefined>{return [env.RADAR_01,env.RADAR_02,env.RADAR_03,env.RADAR_04];}
type CoreSlot = { binding: Fetcher; coreId: string };
const CORE_QUARANTINE_MS = 30_000;
const coreQuarantineUntil = new Map<string, number>();
let coreHealthCacheUntil = 0;
let healthyCoreCache: CoreSlot[] = [];
let coreHealthCacheServices: Array<Fetcher | undefined> = [];
let coreHealthCacheHosts = "";
let coreHealthPromise: Promise<CoreSlot[]> | null = null;
async function getHealthyCoreBindings(env: Env): Promise<CoreSlot[]> {
  const slots = activeCoreBindings(env);
  const services: Array<Fetcher | undefined> = [env.CORE_01, env.CORE_02, env.CORE_03, env.CORE_04];
  const hostsConfig = String(env.CORE_HOSTS_JSON || "");
  const sameBindings = services.length === coreHealthCacheServices.length &&
    services.every((service, index) => service === coreHealthCacheServices[index]) &&
    hostsConfig === coreHealthCacheHosts;
  if (!sameBindings) {
    coreHealthCacheServices = services;
    coreHealthCacheHosts = hostsConfig;
    coreHealthCacheUntil = 0;
    healthyCoreCache = [];
    coreHealthPromise = null;
  }
  if (Date.now() < coreHealthCacheUntil) return healthyCoreCache;
  if (!coreHealthPromise) {
    let pending: Promise<CoreSlot[]>;
    pending = Promise.all(slots.map(async slot => {
      if ((coreQuarantineUntil.get(slot.coreId) || 0) > Date.now()) return null;
      try {
        const response = await slot.binding.fetch(new Request("https://internal/health"));
        const body = await response.json().catch(() => null) as Record<string, unknown> | null;
        return response.ok && body?.ok === true && body?.role === "core" && body?.core_id === slot.coreId
          ? slot : null;
      } catch {
        return null;
      }
    })).then(results => {
      const healthy = results.filter((item): item is CoreSlot => !!item);
      const stillCurrent = services.length === coreHealthCacheServices.length &&
        services.every((service, index) => service === coreHealthCacheServices[index]) &&
        hostsConfig === coreHealthCacheHosts;
      if (stillCurrent) {
        healthyCoreCache = healthy;
        coreHealthCacheUntil = Date.now() + 5_000;
      }
      return healthy;
    }).finally(() => {
      if (coreHealthPromise === pending) coreHealthPromise = null;
    });
    coreHealthPromise = pending;
  }
  return coreHealthPromise;
}
function serverCodeForCore(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  const pathMatch = url.pathname.match(/\/(DE|GB|US|TR)(?:\/|$)/i);
  if (pathMatch) return Promise.resolve(pathMatch[1].toUpperCase());
  if (request.method !== "POST") return Promise.resolve(null);
  return request.clone().json().then((body: unknown) => {
    if (!body || typeof body !== "object") return null;
    const value = String((body as Record<string, unknown>).server_code ?? (body as Record<string, unknown>).plan_code ?? "").trim().toUpperCase();
    const aliases: Record<string, string> = {
      DE: "DE", GERMANY: "DE", "100GB": "DE",
      GB: "GB", UK: "GB", "50GB": "GB",
      US: "US", USA: "US", "10GB": "US",
      TR: "TR", TURKEY: "TR", "20GB": "TR"
    };
    return aliases[value] || null;
  }).catch(() => null);
}
function preferredCoreId(serverCode: string | null): string | null {
  return ({ DE: "01", GB: "02", US: "03", TR: "04" } as Record<string, string>)[String(serverCode || "")] || null;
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
  const response=await (async():Promise<Response>=>{
  if(request.method==="OPTIONS")return new Response(null,{status:204});
  const url=new URL(request.url);
  if(request.method==="GET"&&(url.pathname==="/"||url.pathname==="/health")){
   return json({ok:true,role:"coordinator",cluster:"ZERYNX CORE QUAD",status:"ready",readiness_scope:"coordinator_runtime",main_worker_count:19,total_worker_count:24},200,corsHeaders(request,env));
  }
  if(request.method==="GET"&&url.pathname==="/api/v1/emergency-fallback"){
   const healthy=await getHealthyCoreBindings(env);
   if(healthy.length)return json({ok:false,error:"PRIMARY_CORE_POOL_AVAILABLE"},409);
   const rawFallback=String(env.EMERGENCY_FALLBACK_CONFIGS||"").replace(/\r\n/g,"\n").replace(/\r/g,"\n");
   if(!rawFallback.trim())return json({ok:false,error:"EMERGENCY_FALLBACK_NOT_CONFIGURED"},503);
   // Display the protected secret exactly as entered; do not parse or validate it.
   const configurations=[{
    id:"emergency-raw",
    name:"خروجی اضطراری",
    protocol:"emergency-raw",
    uri:rawFallback
   }];
   return json({ok:true,role:"emergency-fallback",shared_endpoint:true,country_specific:false,configurations},200,corsHeaders(request,env));
  }
  if(request.method==="GET"&&url.pathname==="/api/v1/health"){
   const coreSlots = activeCoreBindings(env);
   const cores = coreSlots.map(slot => slot.binding);
   const coreIds = coreSlots.map(slot => slot.coreId);
   const radars = radarBindings(env).filter((x): x is Fetcher => !!x);
   const testers = [env.TESTER_01, env.TESTER_02, env.TESTER_03].filter((x): x is Fetcher => !!x);
   const optimizer = env.OPTIMIZER ? [env.OPTIMIZER] : [];
   const checkGroup = async (items: Fetcher[], path: string, role: string, expectedIds?: string[]) => Promise.all(items.map(async (binding, index) => {
     try {
       const response = await binding.fetch(new Request("https://internal" + path));
       const body = await response.json().catch(() => null) as Record<string, unknown> | null;
       const expectedCoreId = expectedIds?.[index] || String(index + 1).padStart(2, "0");
       const identityMatch = role !== "core" || body?.core_id === expectedCoreId;
       const base = {
         index: role === "core" ? Number(expectedCoreId) : index + 1,
         ok: response.ok && body?.ok === true && body?.role === role && identityMatch,
         status: response.status,
         role: body?.role || null
       };
       if (role !== "core") return base;
       const databases = body?.databases as Record<string, unknown> | undefined;
       const kv = body?.kv as Record<string, unknown> | undefined;
       const coreError = typeof body?.error === "string" && /^[A-Z0-9_]{1,64}$/.test(body.error)
         ? body.error : null;
       return {
         ...base,
         core_id: typeof body?.core_id === "string" ? body.core_id : null,
         expected_core_id: expectedCoreId,
         identity_match: identityMatch,
         health_status: typeof body?.status === "string" ? body.status.slice(0, 64) : null,
         core_error: coreError,
         databases: databases ? {
           main: databases.main === true,
           radar: databases.radar === true,
           telemetry: databases.telemetry === true
         } : null,
         kv: kv ? {
           rate_limit: kv.rate_limit === true,
           bot_state: kv.bot_state === true
         } : null
       };
     } catch (error) {
       const errorName = error instanceof Error ? error.name : "UnknownError";
       console.error("ZERYNX_COORDINATOR_HEALTH_PROBE_FAILURE", JSON.stringify({
         role, index: index + 1, error_name: errorName
       }));
       return {
         index: index + 1,
         ok: false,
         status: 0,
         role: null,
         probe_error: "FETCH_FAILED",
         error_name: errorName
       };
     }
   }));
   const [coreChecks,radarChecks,testerChecks,optimizerChecks]=await Promise.all([
    checkGroup(cores,"/api/v1/health","core",coreIds),checkGroup(radars,"/health","radar"),checkGroup(testers,"/health","tester"),checkGroup(optimizer,"/health","optimizer")
   ]);
   const healthyCoreCount=coreChecks.filter(x=>x.ok).length;
   const dependenciesOk=[...radarChecks,...testerChecks,...optimizerChecks].every(x=>x.ok)&&radars.length===4&&testers.length===3&&optimizer.length===1;
   const degraded=healthyCoreCount<CORE_COUNT||coreChecks.some(x=>!x.ok);
   const ok=healthyCoreCount>=1&&dependenciesOk;
   return json({ok,role:"coordinator",cluster:"ZERYNX CORE QUAD",readiness_scope:"all_dependencies",configured_core_count:cores.length,expected_core_count:CORE_COUNT,main_worker_count:19,total_worker_count:24,cores:coreChecks,radars:radarChecks,testers:testerChecks,optimizer:optimizerChecks,endpoints:{health:"GET /health",full_health:"GET /api/v1/health",radar_refresh:"POST /internal/radar/refresh",config_test:"POST /internal/config/test"}},ok?200:503,corsHeaders(request,env));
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
  if(!cores.length)return json({ok:false,error:"ALL_FOUR_CORES_UNAVAILABLE",degraded:true},503);
  const serverCode=await serverCodeForCore(request);
  const preferred=preferredCoreId(serverCode);
  const fallbackStart=hash((serverCode||request.headers.get("cf-connecting-ip")||"anonymous")+url.pathname)%cores.length;
  const ordered=preferred
    ? [...cores.filter(slot=>slot.coreId===preferred),...cores.filter(slot=>slot.coreId!==preferred)]
    : cores.map((_,index)=>cores[(fallbackStart+index)%cores.length]);
  const safeRetry=["GET","HEAD"].includes(request.method);
  let last:Response|undefined;
  for(const slot of ordered){
   try{
    const response=await slot.binding.fetch(request.clone());
    if(response.status>=500 || (request.method === "POST" && url.pathname === "/api/v1/configs/create" && response.status === 404)){
      const errorBody = await response.clone().text().catch(() => "");
      const runtime1101 = /1101|worker threw exception/i.test(errorBody);
      if(runtime1101){
        coreQuarantineUntil.set(slot.coreId,Date.now()+CORE_QUARANTINE_MS);
        healthyCoreCache=healthyCoreCache.filter(item=>item.coreId!==slot.coreId);coreHealthCacheUntil=0;
        console.error("ZERYNX_CORE_QUARANTINED",JSON.stringify({core_id:slot.coreId,status:response.status,server_code:serverCode||null,quarantine_ms:CORE_QUARANTINE_MS}));
      }
      if(safeRetry || (request.method === "POST" && url.pathname === "/api/v1/configs/create" && (runtime1101 || response.status === 404))){last=response;continue;}
      return response;
    }
    coreQuarantineUntil.delete(slot.coreId);
    return response;
   }catch(error){
    coreQuarantineUntil.set(slot.coreId,Date.now()+CORE_QUARANTINE_MS);
    healthyCoreCache=healthyCoreCache.filter(item=>item.coreId!==slot.coreId);coreHealthCacheUntil=0;
    console.error("ZERYNX_CORE_QUARANTINED",JSON.stringify({core_id:slot.coreId,error_name:error instanceof Error?error.name:"UnknownError",server_code:serverCode||null,quarantine_ms:CORE_QUARANTINE_MS}));
    last=json({ok:false,error:"CORE_REQUEST_FAILED",core_id:slot.coreId},502);
    const retryableCreate = request.method === "POST" && url.pathname === "/api/v1/configs/create" && /1101|exception|fetch/i.test(error instanceof Error ? error.message : "");
    if(!safeRetry && !retryableCreate)return last;
   }
  }
  return last||json({ok:false,error:"ALL_HEALTHY_CORES_FAILED"},503);
  })();
  return withCors(response,request,env);
 }
};
function hash(value:string):number{let h=2166136261;for(const c of value)h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
