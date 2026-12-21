# ZERYNX v1 isolated rebuild and fault-isolation plan

## Operating rules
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

## Current slice
Worker 01: `zerynx-core-v1`
- Root readiness endpoint: `/`
- Health endpoint: `/health`
- Unknown-route behavior: controlled JSON 404
- External bindings: intentionally absent

## Bug ledger
| ID | Slice | Symptom | Evidence | Status |
|---|---|---|---|---|
| — | — | No runtime deployment tests recorded yet | — | Pending |

## Gate before deployment
- [ ] Cloudflare token in GitHub Actions secret is current and has Workers Scripts Edit permission.
- [ ] Account ID and workers.dev subdomain are verified from the same token/account.
- [ ] Worker name is exactly `zerynx-core-v1`.
- [ ] No existing Worker, D1 database, or KV namespace is modified.
