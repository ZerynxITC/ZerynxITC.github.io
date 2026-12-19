// Keep the application as the statically linked Worker entrypoint.
// Dynamic module loading here caused Cloudflare 1101 during the production boot path.
import application from "./app";

interface Env {
  DB?: D1Database;
  RATE_LIMIT?: KVNamespace;
  BOT_STATE?: KVNamespace;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return application.fetch(request, env as never, ctx);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    return application.scheduled(controller, env as never, ctx);
  }
};
