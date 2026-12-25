interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher; CORE_02?: Fetcher; CORE_03?: Fetcher; CORE_04?: Fetcher;
  CORE_05?: Fetcher; CORE_06?: Fetcher; CORE_07?: Fetcher;
}
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const bindings = [env.CORE_01,env.CORE_02,env.CORE_03,env.CORE_04,env.CORE_05,env.CORE_06,env.CORE_07];
    const results = await Promise.all(bindings.map(async (binding,index) => {
      if (!binding) return {slot:index+1,configured:false};
      try {
        const response = await binding.fetch(new Request("https://internal/health"));
        const raw = await response.text();
        let body: Record<string,unknown> | null = null;
        try { body = JSON.parse(raw) as Record<string,unknown>; } catch {}
        return {
          slot:index+1,
          configured:true,
          status:response.status,
          response_ok:response.ok,
          body_ok:body?.ok===true,
          role:body?.role??null,
          core_id:body?.core_id??null,
          error:body?.error??null,
          preview:body?undefined:raw.slice(0,240)
        };
      } catch (error) {
        return {
          slot:index+1,
          configured:true,
          error_name:error instanceof Error?error.name:"UnknownError",
          message:error instanceof Error?error.message.slice(0,240):"unknown"
        };
      }
    }));
    return Response.json({ok:true,role:"service-binding-diagnostic",results},{headers:{"cache-control":"no-store"}});
  }
};
