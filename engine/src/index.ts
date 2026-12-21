// Forward the complete Worker module directly. Wrapping fetch/scheduled can
// break the Cloudflare module handler contract even when app.ts works alone.
export { default } from "./app.ts";
