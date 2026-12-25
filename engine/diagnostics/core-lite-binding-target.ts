interface Env {
  CORE_ID?: string;
  DB?: unknown; RADAR_DB?: unknown; TELEMETRY_DB?: unknown;
  RATE_LIMIT?: unknown; BOT_STATE?: unknown;
  TESTER_01?: unknown; TESTER_02?: unknown; TESTER_03?: unknown;
}
export default {
  async fetch(_request:Request,env:Env):Promise<Response>{
    return Response.json({
      ok:true,role:"core-lite",core_id:env.CORE_ID??null,
      bindings:{
        DB:!!env.DB,RADAR_DB:!!env.RADAR_DB,TELEMETRY_DB:!!env.TELEMETRY_DB,
        RATE_LIMIT:!!env.RATE_LIMIT,BOT_STATE:!!env.BOT_STATE,
        TESTER_01:!!env.TESTER_01,TESTER_02:!!env.TESTER_02,TESTER_03:!!env.TESTER_03
      }
    });
  }
};
