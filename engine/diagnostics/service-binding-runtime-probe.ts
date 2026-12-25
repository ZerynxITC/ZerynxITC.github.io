interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env { TARGET?: Fetcher; }
export default {
  async fetch(_request:Request,env:Env):Promise<Response>{
    if(!env.TARGET) return Response.json({ok:false,error:"TARGET_BINDING_MISSING"},{status:500});
    try{
      const response=await env.TARGET.fetch(new Request("https://internal/__runtime"));
      const raw=await response.text();
      let body:unknown=null;try{body=JSON.parse(raw);}catch{}
      return Response.json({ok:true,status:response.status,response_ok:response.ok,body});
    }catch(error){
      return Response.json({ok:false,error_name:error instanceof Error?error.name:"UnknownError",message:error instanceof Error?error.message:"unknown"},{status:502});
    }
  }
};
