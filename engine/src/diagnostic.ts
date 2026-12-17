export default {
  fetch() {
    return new Response("ZERYNX_WORKER_BOOT_OK", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
  }
};
