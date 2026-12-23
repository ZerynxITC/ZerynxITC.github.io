import { rankCandidatesDual, rankCandidatesByPerformance, rankCandidatesByQuality, type CandidateEvidence } from "../src/core-i7.ts";
interface Env { INTERNAL_TOKEN?:string; }
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
function authorized(request:Request,env:Env):boolean{
 const expected=String(env.INTERNAL_TOKEN||""),actual=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
 if(expected.length<32||actual.length!==expected.length)return false;
 let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^actual.charCodeAt(i);
 return diff===0;
}
export default {
 async fetch(request:Request,env:Env):Promise<Response>{
  const url=new URL(request.url);
  if(request.method==="GET"&&(url.pathname==="/health"||url.pathname==="/")){const ready=String(env.INTERNAL_TOKEN||"").length>=32;return json({ok:ready,role:"optimizer",status:ready?"ready":"configuration_missing"},ready?200:503);}
  if(request.method!=="POST"||url.pathname!=="/internal/optimize")return json({ok:false,error:"NOT_FOUND"},404);
  if(!authorized(request,env))return json({ok:false,error:"UNAUTHORIZED"},401);
  const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
  if(!body||!Array.isArray(body.candidates)||body.candidates.length>200)return json({ok:false,error:"INVALID_CANDIDATES"},400);
  const candidates=body.candidates.flatMap(item=>{
   if(!item||typeof item!=="object")return [];
   const row=item as Record<string,unknown>,e=row.evidence as Record<string,unknown>|undefined;
   if(!e)return [];
   const evidence:CandidateEvidence={latencyMs:Number(e.latencyMs),successRate:Number(e.successRate),freshnessSeconds:Number(e.freshnessSeconds),sampleCount:Number(e.sampleCount),quarantined:Boolean(e.quarantined)};
   return [{value:row.value,evidence}];
  });
  return json({ok:true,count:candidates.length,performance_ranked:rankCandidatesByPerformance(candidates),quality_ranked:rankCandidatesByQuality(candidates),ranked:rankCandidatesDual(candidates)});
 }
}
