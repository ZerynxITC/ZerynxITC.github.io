export default {
  fetch(request) {
    const url = new URL(request.url);
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (url.pathname === "/__boot") {
      return new Response(JSON.stringify({ ok: true, boot: "entrypoint", service: "ZERYNX Config Engine v2" }), { headers });
    }
    return new Response(JSON.stringify({ ok: true, service: "ZERYNX Config Engine v2", status: "edge-online" }), { headers });
  }
};
