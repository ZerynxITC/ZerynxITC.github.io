interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env { TARGET?: Fetcher; }
async function read(target:Fetcher,path:string){
  try{
    const response=await target.fetch(new Request("https://internal"+path));
    const raw=await response.text();
    let body:Record<string,unknown>|null=null;
    try{body=JSON.parse(raw) as Record<string,unknown>;}catch{}
    return {status:response.status,ok:response.ok,body};
  }catch(error){
    return {error_name:error instanceof Error?error.name:"UnknownError",message:error instanceof Error?error.message.slice(0,200):"unknown"};
  }
}
export default {
  async fetch(_request:Request,env:Env):Promise<Response>{
    if(!env.TARGET)return Response.json({ok:false,error:"TARGET_BINDING_MISSING"},{status:500});
    const runtime=await read(env.TARGET,"/__runtime");
    const config=await read(env.TARGET,"/__config");
    const health=await read(env.TARGET,"/health");
    return Response.json({ok:true,role:"core-multi-probe",runtime,config,health},{headers:{"cache-control":"no-store"}});
  }
};
