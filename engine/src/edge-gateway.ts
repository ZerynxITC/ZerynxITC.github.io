interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher; CORE_02?: Fetcher; CORE_03?: Fetcher; CORE_04?: Fetcher;

}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
type CoreSlot={coreId:string;binding:Fetcher};
function coreBindings(env:Env):CoreSlot[]{return [
 {coreId:"01",binding:env.CORE_01},{coreId:"02",binding:env.CORE_02},
 {coreId:"03",binding:env.CORE_03},{coreId:"04",binding:env.CORE_04}
].filter((slot):slot is CoreSlot=>!!slot.binding);}
function hash(value:string):number{let h=2166136261;for(const c of value)h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
let coreHealthCacheUntil=0;
let healthyCoreCache:CoreSlot[]=[];
let coreHealthCacheBindings:CoreSlot[]=[];
let coreHealthPromise:Promise<CoreSlot[]>|null=null;
async function getHealthyCoreBindings(env:Env):Promise<CoreSlot[]>{
 const bindings=coreBindings(env);
 if(!bindings.length)return [];
 const sameBindings=bindings.length===coreHealthCacheBindings.length&&bindings.every((slot,index)=>slot.binding===coreHealthCacheBindings[index]?.binding&&slot.coreId===coreHealthCacheBindings[index]?.coreId);
 if(!sameBindings){
  coreHealthCacheBindings=bindings;
  coreHealthCacheUntil=0;
  healthyCoreCache=[];
  coreHealthPromise=null;
 }
 if(Date.now()<coreHealthCacheUntil)return healthyCoreCache;
 if(!coreHealthPromise){
  let pending:Promise<CoreSlot[]>;
  pending=Promise.all(bindings.map(async slot=>{
   try {
    const response=await slot.binding.fetch(new Request("https://internal/health"));
    const body=await response.json().catch(()=>null) as Record<string,unknown>|null;
    return response.ok&&body?.ok===true&&body?.role==="core"&&body?.core_id===slot.coreId?slot:null;
   } catch{return null;}
  })).then(results=>{
   const healthy=results.filter((item):item is CoreSlot=>!!item);
   const stillCurrent=bindings.length===coreHealthCacheBindings.length&&bindings.every((slot,index)=>slot.binding===coreHealthCacheBindings[index]?.binding&&slot.coreId===coreHealthCacheBindings[index]?.coreId);
   if(stillCurrent){healthyCoreCache=healthy;coreHealthCacheUntil=Date.now()+5_000;}
   return healthy;
  }).finally(()=>{if(coreHealthPromise===pending)coreHealthPromise=null;});
  coreHealthPromise=pending;
 }
 return coreHealthPromise;
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url=new URL(request.url);
    const configured=coreBindings(env);
    if(request.method==="GET"&&(url.pathname==="/health"||url.pathname==="/")){
      if(!configured.length)return json({ok:false,role:"gateway",healthy_cores:0,total_cores:4,status:"upstream_missing"},503);
      const healthy=await getHealthyCoreBindings(env);
      // A Gateway remains routable when at least one Core is healthy. Report
      // degraded capacity explicitly instead of taking the whole edge offline.
      const routable=configured.length>0&&healthy.length>0;
      const fullyReady=routable&&configured.length===4&&healthy.length===4;
      return json({ok:routable,role:"gateway",configured_cores:configured.length,healthy_cores:healthy.length,total_cores:4,status:fullyReady?"ready":routable?"degraded":"upstream_unavailable"},routable?200:503);
    }
    const cores=await getHealthyCoreBindings(env);
    if(!cores.length)return json({ok:false,error:"NO_HEALTHY_CORE_UPSTREAMS"},503);
    const readOnly=request.method==="GET"||request.method==="HEAD";
    const source=(request.headers.get("cf-connecting-ip")||"anonymous")+"|"+url.pathname+"|"+url.search;
    const start=hash(source)%cores.length;
    let last:Response|undefined;
    for(let offset=0;offset<(readOnly?cores.length:1);offset++){
      const core=cores[(start+offset)%cores.length];
      try{
        const response=await core.binding.fetch(request.clone());
        if(response.status<500||!readOnly)return response;
        last=response;
      }catch(error){
        if(!readOnly)return json({ok:false,error:"GATEWAY_UPSTREAM_FAILURE"},502);
        last=json({ok:false,error:error instanceof Error?error.message:"GATEWAY_UPSTREAM_FAILURE"},502);
      }
    }
    return last||json({ok:false,error:"ALL_CORE_UPSTREAMS_UNAVAILABLE"},503);
  }
};
