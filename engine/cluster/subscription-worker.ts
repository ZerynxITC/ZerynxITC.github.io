interface Fetcher { fetch(request:Request):Promise<Response>; }
interface Env { CORE?:Fetcher; }
export default {
 async fetch(request:Request,env:Env):Promise<Response>{
  const url=new URL(request.url);
  if(request.method==="GET"&&url.pathname==="/health")return Response.json({ok:true,role:"subscription-delivery",status:"ready"});
  const allowed=url.pathname==="/api/v1/configs/create"||url.pathname.startsWith("/api/v1/subscriptions/")||url.pathname.startsWith("/api/v1/configs/");
  if(!allowed)return Response.json({ok:false,error:"NOT_FOUND"},{status:404});
  if(!env.CORE)return Response.json({ok:false,error:"COORDINATOR_UNAVAILABLE"},{status:503});
  try{return await env.CORE.fetch(request);}
  catch{return Response.json({ok:false,error:"SUBSCRIPTION_DELIVERY_UNAVAILABLE"},{status:502});}
 }
};
