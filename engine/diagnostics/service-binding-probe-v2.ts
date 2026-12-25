interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher; CORE_02?: Fetcher; CORE_03?: Fetcher; CORE_04?: Fetcher;
  CORE_05?: Fetcher; CORE_06?: Fetcher; CORE_07?: Fetcher;
}
async function inspect(binding: Fetcher, path: string) {
  try {
    const response = await binding.fetch(new Request("https://internal" + path));
    const raw = await response.text();
    let body: Record<string,unknown> | null = null;
    try { body = JSON.parse(raw) as Record<string,unknown>; } catch {}
    return {status:response.status,response_ok:response.ok,body_ok:body?.ok===true,role:body?.role??null,core_id:body?.core_id??null,error:body?.error??null,preview:body?undefined:raw.slice(0,200)};
  } catch (error) {
    return {error_name:error instanceof Error?error.name:"UnknownError",message:error instanceof Error?error.message.slice(0,200):"unknown"};
  }
}
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const bindings = [env.CORE_01,env.CORE_02,env.CORE_03,env.CORE_04,env.CORE_05,env.CORE_06,env.CORE_07];
    const results = [];
    for (let index=0; index<bindings.length; index++) {
      const binding=bindings[index];
      if (!binding) { results.push({slot:index+1,configured:false}); continue; }
      const runtime=await inspect(binding,"/__runtime");
      const config=await inspect(binding,"/__config");
      const health=await inspect(binding,"/health");
      results.push({slot:index+1,configured:true,runtime,config,health});
    }
    return Response.json({ok:true,role:"service-binding-diagnostic-v2",results},{headers:{"cache-control":"no-store"}});
  }
};
