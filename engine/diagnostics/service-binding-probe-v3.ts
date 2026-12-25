interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher; CORE_02?: Fetcher; CORE_05?: Fetcher; CORE_06?: Fetcher;
}
const hosts = [
  "zerynx-core-01-live-candidate-03.m-mamad2030.workers.dev",
  "zerynx-core-02-live-candidate-03.m-mamad2030.workers.dev",
  "zerynx-core-05-live-candidate-03.m-mamad2030.workers.dev",
  "zerynx-core-06-live-candidate-02.m-mamad2030.workers.dev"
];
async function readResponse(response: Response) {
  const raw=await response.text();
  let body: Record<string,unknown>|null=null;
  try { body=JSON.parse(raw) as Record<string,unknown>; } catch {}
  return {status:response.status,ok:response.ok,body_ok:body?.ok===true,role:body?.role??null,core_id:body?.core_id??null,error:body?.error??null,preview:body?undefined:raw.slice(0,200)};
}
export default {
  async fetch(_request:Request,env:Env):Promise<Response>{
    const bindings=[env.CORE_01,env.CORE_02,env.CORE_05,env.CORE_06];
    const results=[];
    for(let i=0;i<bindings.length;i++){
      const binding=bindings[i]!;
      const url="https://"+hosts[i];
      let service_runtime:unknown,service_health:unknown,public_runtime:unknown,public_health:unknown;
      try{service_runtime=await readResponse(await binding.fetch(new Request(url+"/__runtime")));}catch(e){service_runtime={error:e instanceof Error?e.message:"unknown"};}
      try{service_health=await readResponse(await binding.fetch(new Request(url+"/health")));}catch(e){service_health={error:e instanceof Error?e.message:"unknown"};}
      try{public_runtime=await readResponse(await fetch(new Request(url+"/__runtime")));}catch(e){public_runtime={error:e instanceof Error?e.message:"unknown"};}
      try{public_health=await readResponse(await fetch(new Request(url+"/health")));}catch(e){public_health={error:e instanceof Error?e.message:"unknown"};}
      results.push({slot:i+1,host:hosts[i],service_runtime,service_health,public_runtime,public_health});
    }
    return Response.json({ok:true,role:"service-binding-diagnostic-v3",results},{headers:{"cache-control":"no-store"}});
  }
};
