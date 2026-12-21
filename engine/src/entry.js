export default {
  async fetch() {
    console.log("ZERYNX_STAGE_FETCH_ENTERED");
    return new Response("ZERYNX_MAIN_SANITY_OK", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
  }
};
