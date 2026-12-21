// Runtime-only diagnostic entrypoint; does not change production Worker code.
addEventListener("fetch", (event) => {
  console.log("ZERYNX_LEGACY_FETCH_ENTERED");
  event.respondWith(new Response("ZERYNX_LEGACY_RUNTIME_OK", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
  }));
});
