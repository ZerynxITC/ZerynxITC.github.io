import type { CoreEnv } from "./core-runtime";

const NO_STORE_JSON = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const REQUIRED_MAIN_TABLES = [
  "nodes","subscriptions","config_profiles","client_credentials","usage_events",
  "active_sessions","rate_limits","ip_issue_limits","audit_events"
] as const;

interface D1Statement { first<T = Record<string, unknown>>(): Promise<T | null>; }
interface D1Binding { prepare(sql: string): D1Statement; }
interface KVBinding { get(key: string): Promise<unknown>; }
interface ProbeResult { ok: boolean; reason?: string; error_name?: string; found?: number; required?: number; }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE_JSON });
}
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}
function splitHosts(value: string | undefined): string[] {
  return String(value || "").split(",").map(host => host.trim().toLowerCase()).filter(Boolean);
}
function hasValidInternalTokens(value: string | undefined): boolean {
  try {
    const parsed: unknown = JSON.parse(value || "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const tokens = parsed as Record<string, unknown>;
    return typeof tokens.admin === "string" && tokens.admin.length >= 32 &&
      typeof tokens.usage === "string" && tokens.usage.length >= 32;
  } catch { return false; }
}
async function runProbe(name: string, operation: () => Promise<ProbeResult>, coreId: string | null): Promise<ProbeResult> {
  try { return await operation(); }
  catch (error) {
    const nameOfError = errorName(error);
    try {
      console.error("ZERYNX_CORE_HEALTH_PROBE_FAILED", JSON.stringify({
        core_id: coreId, probe: name, error_name: nameOfError,
        message: error instanceof Error ? error.message.slice(0,180) : "unknown"
      }));
    } catch {}
    return {ok:false,reason:"probe_exception",error_name:nameOfError};
  }
}
async function checkMainD1(binding: unknown): Promise<ProbeResult> {
  if (!binding || typeof (binding as D1Binding).prepare !== "function") return {ok:false,reason:"binding_missing"};
  const sql = "SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table' AND name IN (" +
    REQUIRED_MAIN_TABLES.map(name => "'" + name + "'").join(",") + ")";
  const row = await (binding as D1Binding).prepare(sql).first<{present?:number}>();
  const found = Number(row?.present ?? 0);
  return {ok:found===REQUIRED_MAIN_TABLES.length,reason:found===REQUIRED_MAIN_TABLES.length?undefined:"required_tables_missing",found,required:REQUIRED_MAIN_TABLES.length};
}
async function checkD1Table(binding: unknown, table: "radar_results" | "recovery_attempts"): Promise<ProbeResult> {
  if (!binding || typeof (binding as D1Binding).prepare !== "function") return {ok:false,reason:"binding_missing"};
  const row = await (binding as D1Binding).prepare(
    "SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table' AND name = '" + table + "'"
  ).first<{present?:number}>();
  const found=Number(row?.present??0);
  return {ok:found===1,reason:found===1?undefined:"required_table_missing",found,required:1};
}
async function checkKV(binding: unknown): Promise<ProbeResult> {
  if (!binding || typeof (binding as KVBinding).get !== "function") return {ok:false,reason:"binding_missing"};
  await (binding as KVBinding).get("__zerynx_health_probe__");
  return {ok:true};
}
function configurationHealth(env: CoreEnv): Response {
  const coreId=env.CORE_ID||null;
  let coordinatorHost="",subdomain="";
  try {
    const base=new URL(String(env.WORKER_BASE_URL||""));
    coordinatorHost=base.hostname.toLowerCase();
    const parts=coordinatorHost.split(".");
    subdomain=parts.length===4?parts[1]:"";
    if(base.protocol!=="https:"||base.pathname!=="/"||base.search||base.hash||base.username||base.password||base.port||
      coordinatorHost!=="zerynx-coordinator-01."+subdomain+".workers.dev") coordinatorHost="";
  } catch { coordinatorHost=""; }
  const expectedGateways=subdomain?[1,2,3,4].map(index=>"zerynx-gateway-"+String(index).padStart(2,"0")+"."+subdomain+".workers.dev"):[];
  const nodeHosts=splitHosts(env.NODE_HOST_ALLOWLIST);
  const edgeHosts=splitHosts(env.EDGE_WORKER_HOSTS);
  const internalExpectedHosts=coordinatorHost?[coordinatorHost,...expectedGateways].sort():[];
  const vars={
    core_id:/^0[1-4]$/.test(String(coreId||"")),
    app_env:env.APP_ENV==="production",
    allowed_origins:splitHosts(env.ALLOWED_ORIGINS).includes("https://zerynxitc.github.io"),
    worker_base_url:!!coordinatorHost,
    node_host_allowlist:JSON.stringify([...nodeHosts].sort())===JSON.stringify(internalExpectedHosts),
    edge_worker_hosts:JSON.stringify([...edgeHosts].sort())===JSON.stringify([...expectedGateways].sort()),
    max_request_body_bytes:Number.isInteger(Number(env.MAX_REQUEST_BODY_BYTES))&&Number(env.MAX_REQUEST_BODY_BYTES)>=1024&&Number(env.MAX_REQUEST_BODY_BYTES)<=65536,
    radar_max_nodes:Number.isInteger(Number(env.RADAR_MAX_NODES))&&Number(env.RADAR_MAX_NODES)>=1&&Number(env.RADAR_MAX_NODES)<=40,
    radar_timeout_ms:Number.isInteger(Number(env.RADAR_TIMEOUT_MS))&&Number(env.RADAR_TIMEOUT_MS)>=500&&Number(env.RADAR_TIMEOUT_MS)<=2500,
    config_testing_required:env.CONFIG_TESTING_REQUIRED==="true"
  };
  const secrets={
    tester_token:typeof env.TESTER_TOKEN==="string"&&env.TESTER_TOKEN.length>=32,
    internal_tokens_json:hasValidInternalTokens(env.INTERNAL_TOKENS_JSON)
  };
  const hasMethod=(value:unknown,method:string)=>!!value&&typeof value==="object"&&typeof (value as Record<string,unknown>)[method]==="function";
  const bindings={
    DB:hasMethod(env.DB,"prepare"),RADAR_DB:hasMethod(env.RADAR_DB,"prepare"),TELEMETRY_DB:hasMethod(env.TELEMETRY_DB,"prepare"),
    RATE_LIMIT:hasMethod(env.RATE_LIMIT,"get"),BOT_STATE:hasMethod(env.BOT_STATE,"get"),
    TESTER_01:hasMethod(env.TESTER_01,"fetch"),TESTER_02:hasMethod(env.TESTER_02,"fetch"),TESTER_03:hasMethod(env.TESTER_03,"fetch")
  };
  const ok=Object.values(vars).every(Boolean)&&Object.values(secrets).every(Boolean)&&Object.values(bindings).every(Boolean);
  return json({ok,role:"core",core_id:coreId,status:ok?"configured":"configuration_mismatch",vars,secrets,bindings},ok?200:503);
}
async function directCoreHealth(env: CoreEnv): Promise<Response> {
  const coreId=env.CORE_ID||null;
  const mainD1=await runProbe("main_d1",()=>checkMainD1(env.DB),coreId);
  const radarD1=await runProbe("radar_d1",()=>checkD1Table(env.RADAR_DB,"radar_results"),coreId);
  const telemetryD1=await runProbe("telemetry_d1",()=>checkD1Table(env.TELEMETRY_DB,"recovery_attempts"),coreId);
  const rateLimitKV=await runProbe("rate_limit_kv",()=>checkKV(env.RATE_LIMIT),coreId);
  const botStateKV=await runProbe("bot_state_kv",()=>checkKV(env.BOT_STATE),coreId);
  const databases={main:mainD1.ok,radar:radarD1.ok,telemetry:telemetryD1.ok};
  const kv={rate_limit:rateLimitKV.ok,bot_state:botStateKV.ok};
  const ok=databases.main&&databases.radar&&databases.telemetry&&kv.rate_limit&&kv.bot_state;
  return json({ok,role:"core",core_id:coreId,status:ok?"ready":"temporarily_unavailable",databases,kv,diagnostics:{
    main_d1:mainD1,radar_d1:radarD1,telemetry_d1:telemetryD1,rate_limit_kv:rateLimitKV,bot_state_kv:botStateKV
  }},ok?200:503);
}
async function isolatedCoreProbe(name:string,env:CoreEnv):Promise<Response>{
  const coreId=env.CORE_ID||null;
  const probes:Record<string,()=>Promise<ProbeResult>>={
    main_d1:()=>checkMainD1(env.DB),radar_d1:()=>checkD1Table(env.RADAR_DB,"radar_results"),
    telemetry_d1:()=>checkD1Table(env.TELEMETRY_DB,"recovery_attempts"),
    rate_limit_kv:()=>checkKV(env.RATE_LIMIT),bot_state_kv:()=>checkKV(env.BOT_STATE)
  };
  const operation=probes[name];
  if(!operation)return json({ok:false,role:"core",core_id:coreId,error:"UNKNOWN_CORE_HEALTH_PROBE"},404);
  const result=await runProbe(name,operation,coreId);
  return json({ok:result.ok,role:"core",core_id:coreId,probe:name,diagnostic:result},result.ok?200:503);
}
function runtimeHealth(env:CoreEnv):Response{
  const coreId=typeof env?.CORE_ID==="string"?env.CORE_ID:null;
  return new Response(JSON.stringify({ok:true,role:"core",core_id:coreId,status:"ready",readiness_scope:"core_entrypoint_runtime"}),{status:200,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
}

export default {
  async fetch(request:Request,env:CoreEnv,ctx:ExecutionContext):Promise<Response>{
    try {
    const pathname=new URL(request.url).pathname.replace(/\/+$/,"")||"/";
    const isGet=request.method==="GET";
    if(isGet&&pathname==="/__runtime")return runtimeHealth(env);
    if(isGet&&pathname==="/__config")return configurationHealth(env);
    if(isGet&&pathname.startsWith("/__probe/"))return await isolatedCoreProbe(pathname.slice("/__probe/".length),env);
    if(isGet&&(pathname==="/"||pathname==="/health"||pathname==="/api/v1/health"))return await directCoreHealth(env);

    try{
      const appModule=await import("./app");
      if(!appModule.default||typeof appModule.default.fetch!=="function")throw new Error("CORE_APP_EXPORT_INVALID");
      return await appModule.default.fetch(request,env as any,ctx);
    }catch(error){
      const name=errorName(error);
      try{console.error("ZERYNX_CORE_APP_LOAD_FAILED",JSON.stringify({
        core_id:env.CORE_ID||null,error_name:name,
        message:error instanceof Error?error.message.slice(0,300):"unknown",
        stack:error instanceof Error?error.stack?.slice(0,4000)||null:null
      }));}catch{}
      return json({ok:false,role:"core",core_id:env.CORE_ID||null,error:"CORE_APP_LOAD_FAILED",error_name:name},503);
    }
    } catch(error) {
      const name=errorName(error);
      try{console.error("ZERYNX_CORE_ENTRYPOINT_FAILURE",JSON.stringify({
        core_id:env?.CORE_ID||null,error_name:name,
        message:error instanceof Error?error.message.slice(0,300):"unknown",
        stack:error instanceof Error?error.stack?.slice(0,4000)||null:null
      }));}catch{}
      return new Response(JSON.stringify({ok:false,role:"core",core_id:env?.CORE_ID||null,error:"CORE_ENTRYPOINT_FAILURE",error_name:name}),{status:503,headers:NO_STORE_JSON});
    }
  }
};
