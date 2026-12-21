const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-zerynx-worker": "zerynx-core-v1"
    }
  });

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        ok: true,
        worker: "zerynx-core-v1",
        stage: "core",
        status: "ready"
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        worker: "zerynx-core-v1",
        checks: {
          runtime: "ok",
          routing: "ok",
          external_bindings: "not_attached"
        }
      });
    }

    return json({
      ok: false,
      worker: "zerynx-core-v1",
      error: "NOT_FOUND",
      path: url.pathname
    }, 404);
  }
};
