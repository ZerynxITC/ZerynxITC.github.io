interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher; CORE_02?: Fetcher; CORE_03?: Fetcher; CORE_04?: Fetcher;
  CORE_05?: Fetcher; CORE_06?: Fetcher; CORE_07?: Fetcher;
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
function coreBindings(env:Env):Fetcher[]{return [env.CORE_01,env.CORE_02,env.CORE_03,env.CORE_04,env.CORE_05,env.CORE_06,env.CORE_07].filter((x):x is Fetcher=>!!x);}
function hash(value:string):number{let h=2166136261;for(const c of value)h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url=new URL(request.url);
    const cores=coreBindings(env);
    if(request.method==="GET"&&url.pathname==="/health"){
      if(!cores.length)return json({ok:false,role:"gateway",healthy_cores:0,total_cores:7,status:"upstream_missing"},503);
      const checks=await Promise.all(cores.map(async(core,index)=>{
        try{const response=await core.fetch(new Request("https://internal/api/v1/ping"));return {core:index+1,ok:response.ok,status:response.status};}
        catch{return {core:index+1,ok:false,status:0};}
      }));
      const healthy=checks.filter(item=>item.ok).length;
      return json({ok:healthy>0,role:"gateway",healthy_cores:healthy,total_cores:7,checks,status:healthy>0?"ready":"upstream_unavailable"},healthy>0?200:503);
    }
    if(!cores.length)return json({ok:false,error:"GATEWAY_CORE_BINDINGS_MISSING"},503);
    const readOnly=request.method==="GET"||request.method==="HEAD";
    const source=(request.headers.get("cf-connecting-ip")||"anonymous")+"|"+url.pathname+"|"+url.search;
    const start=hash(source)%cores.length;
    let last:Response|undefined;
    for(let offset=0;offset<(readOnly?cores.length:1);offset++){
      const core=cores[(start+offset)%cores.length];
      try{
        const response=await core.fetch(request.clone());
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
