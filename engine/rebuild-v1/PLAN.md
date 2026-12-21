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
Worker 01: `zerynx-core-v1` — pure runtime and HTTP routing.
Worker 02: `zerynx-app-v1` — production app bootstrap and route handling, tested without D1/KV.
Worker 03: `zerynx-config-v1` — config generation module and input validation.
Worker 04: `zerynx-protocol-v1` — VLESS/Trojan parsing and destination security checks.

All slice configs are isolated and end in `-v1`. Cloudflare deployment is deliberately held until code-level validation and bug discovery finish; no current-account deployment is required.

## Bug ledger
| ID | Slice | Symptom | Evidence | Status |
|---|---|---|---|---|
| R1 | Deployment pipeline | Original push-triggered deploy could target the wrong/current account during rebuild | Removed automatic push trigger; deployment workflow is manual only | Mitigated |
| R2 | Runtime deployment | No clean-account runtime evidence yet | Cloudflare deployment intentionally deferred until new account is ready | Open / environment gate |

## Gate before deployment
- [ ] Cloudflare token in GitHub Actions secret is current and has Workers Scripts Edit permission.
- [ ] Account ID and workers.dev subdomain are verified from the same token/account.
- [ ] Worker name is exactly `zerynx-core-v1`.
- [ ] No existing Worker, D1 database, or KV namespace is modified.
