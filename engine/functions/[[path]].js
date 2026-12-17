export async function onRequest({ request, env }) {
  return env.ENGINE.fetch(request);
}
