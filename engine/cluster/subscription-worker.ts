interface Fetcher { fetch(request:Request):Promise<Response>; }
interface Env { CORE?:Fetcher; }
export default {
 async fetch(request:Request,env:Env):Promise<Response>{
  const url=new URL(request.url);
  if(request.method==="GET"&&(url.pathname==="/health"||url.pathname==="/")){
   if(!env.CORE)return Response.json({ok:false,role:"subscription-delivery",status:"upstream_missing"},{status:503});
   try{const upstream=await env.CORE.fetch(new Request("https://internal/api/v1/health"));return Response.json({ok:upstream.ok,role:"subscription-delivery",status:upstream.ok?"ready":"upstream_unavailable"},{status:upstream.ok?200:503});}
   catch{return Response.json({ok:false,role:"subscription-delivery",status:"upstream_unavailable"},{status:503});}
  }
  const allowed=url.pathname==="/api/v1/configs/create"||url.pathname.startsWith("/api/v1/subscriptions/")||url.pathname.startsWith("/api/v1/configs/");
  if(!allowed)return Response.json({ok:false,error:"NOT_FOUND"},{status:404});
  if(!env.CORE)return Response.json({ok:false,error:"COORDINATOR_UNAVAILABLE"},{status:503});
  try{return await env.CORE.fetch(request);}
  catch{return Response.json({ok:false,error:"SUBSCRIPTION_DELIVERY_UNAVAILABLE"},{status:502});}
 }
};
