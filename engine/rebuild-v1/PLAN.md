# ZERYNX v1 isolated rebuild and fault-isolation plan

## Operating rules
- CI runs on every `rebuild/**` branch so isolated slice changes are validated before merge.
- Treat this as a fresh deployment. Do not inspect, edit, delete, or depend on existing Cloudflare Workers.
- Every newly created production or probe Worker name must end in `-v1`.
- Never attach existing D1/KV resources during the first boot tests.
- Deploy one isolated slice at a time. Verify HTTP status, response body, runtime logs, and a short smoke-test set before proceeding.
- When a slice fails, stop that Worker, record the exact symptom and evidence, then continue testing the remaining independent Workers.
- Do not repair during discovery. After all planned slices are tested, fix the complete bug list and repeat the full test matrix.

## Discovery order
1. Core runtime and HTTP routing (no imports, no bindings).
2. Application bootstrap and route registry.
3. Storage adapter with an isolated test database.
4. KV adapter with a new test namespace.
5. Configuration generation.
6. Protocol serialization and validation.
7. Public API and management routes.
8. Radar / upstream service integration.

## Current slices
Worker 11: `zerynx-panel-v1` — existing embedded panel Worker and static asset binding, kept isolated from core.

Worker 08: `zerynx-transport-v1` — TCP connection guard, endpoint distribution and transport profiles.
Worker 09: `zerynx-admin-v1` — existing Persian admin dashboard shell.
Worker 10: `zerynx-connectivity-v1` — bounded multi-service TCP reachability diagnostics.

Worker 05: `zerynx-storage-v1` — D1 health probe, missing-binding and failure behavior.
Worker 06: `zerynx-gateway-v1` — Service Binding forwarding and controlled failure responses.
Worker 07: `zerynx-dns-v1` — workers.dev hostname validation and public IPv4 filtering.

Worker 01: `zerynx-core-v1` — pure runtime and HTTP routing.
Worker 02: `zerynx-app-v1` — production app bootstrap and route handling, tested without D1/KV.
Worker 03: `zerynx-config-v1` — config generation module and input validation.
Worker 04: `zerynx-protocol-v1` — VLESS/Trojan parsing and destination security checks.

All slice configs are isolated and end in `-v1`. Cloudflare deployment is deliberately held until code-level validation and bug discovery finish; no current-account deployment is required.

## Bundle verification
CI performs a Wrangler `--dry-run` bundle for every `worker-*/wrangler.toml`; this validates the actual Worker module graph without deploying or contacting Cloudflare.

## Bug ledger
| ID | Slice | Symptom | Evidence | Status |
|---|---|---|---|---|
| R1 | Deployment pipeline | Original push-triggered deploy could target the wrong/current account during rebuild | Removed automatic push trigger; deployment workflow is manual only | Mitigated |
| R2 | Runtime deployment | No clean-account runtime evidence yet | Cloudflare deployment intentionally deferred until new account is ready | Open / environment gate |
| R3 | Rate limiting | `enforceRateLimit` uses KV `get` then `put`; concurrent requests can read the same counter and exceed the configured limit | Code inspection of `engine/src/app.ts` | Open — fix after discovery |
| R4 | Module isolation | Node test runner initially failed to resolve extensionless TS imports in the new slices | CI run 50735780477; imports changed to explicit `.ts`; follow-up CI pending | Fixed in branch |
| R5 | D1 health | Health check was embedded in app module, making DB boot path harder to isolate | Extracted to `engine/src/d1-health.ts` and app now calls shared probe | Fixed in branch |
| R6 | Request body limits | `readJson` calls `request.text()` before enforcing measured byte size; requests without a trustworthy Content-Length can be fully buffered before rejection | Code inspection of `engine/src/app.ts` | Open — bounded streaming read required |
| R7 | Health response compatibility | Extracted D1 probe dropped the healthy response `timestamp` field from the previous `/api/v1/health` contract | Compare pre-extraction `health()` with `engine/src/d1-health.ts` | Open — restore response field during repair |
| R8 | Rate-limit counter parsing | A malformed KV counter becomes `NaN`; the comparison does not block and `NaN` can be written back, disabling that key's limit | Code inspection of `enforceRateLimit` in `engine/src/app.ts` | Open — validate/reset counter during repair |


## Gate before deployment
- [ ] Cloudflare token in GitHub Actions secret is current and has Workers Scripts Edit permission.
- [ ] Account ID and workers.dev subdomain are verified from the same token/account.
- [ ] Worker name is exactly `zerynx-core-v1`.
- [ ] No existing Worker, D1 database, or KV namespace is modified.
