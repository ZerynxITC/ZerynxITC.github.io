# ZERYNX CORE i7 multi ultra — Architecture Blueprint

**Status:** design baseline / implementation branch only  
**Target branch:** `feature/zerynx-core-i7-multi-ultra`  
**Production rule:** this blueprint must not change `main`, the live site, or production Cloudflare resources until reviewed and explicitly merged.

## 1. Product intent

Evolve the existing ZERYNX configuration engine into a seven-core, fault-tolerant, multi-worker system. The name **ZERYNX CORE i7 multi ultra** refers to seven logical execution cores, not seven physical CPUs or seven independent Cloudflare accounts.

The system must preserve the existing engine capabilities and site-facing API while adding the architecture below. Do not remove or silently replace legacy modules, API paths, protocol support, configuration naming, or subscription behavior.

## 2. Seven logical cores

- 7 logical cores, each independently schedulable and health-checked.
- Each core owns the same logical subsystem layout and can take over work from another core.
- A core is not considered healthy merely because its Worker responds to HTTP. Its radar, stores, engines, gateway paths, and subscription delivery must pass their own health checks.
- Core-to-core coordination uses leases, heartbeats, idempotency keys, bounded retries, and explicit ownership/leader-election rules. Avoid duplicate subscription issuance and duplicate writes.
- Cloudflare Worker count, CPU limits, D1/KV quotas, and account limits must be checked before translating logical cores into physical deployments. Do not assume seven full copies can be deployed within the current plan.

## 3. Ten cooperative radars per core

### 3.1 Five clean-IP radars

Five independently scheduled radar workers gather candidate IPv4/IPv6 endpoints from a configurable allowlist of reputable, permitted sources (including suitable Cloudflare and Google published sources where applicable).

Pipeline:
1. Fetch candidates with source attribution and collection timestamp.
2. Normalize, deduplicate, validate address family and syntax.
3. Run bounded reachability, latency, TLS/HTTP, route, stability, and policy checks appropriate to the target service.
4. Score candidates using measured evidence, freshness, repeatability, and failure penalties.
5. Write accepted candidates into **three logical clean-IP repositories** with provenance, score, last-seen time, expiry, and quarantine status.

No source is trusted solely because of its brand. Respect source terms, rate limits, and published data formats. Never label an IP “clean” without stating the tests and time window it passed.

### 3.2 Five DNS radars

Five independently scheduled DNS radars gather resolver candidates and DNS records from a configurable allowlist of reputable sources (including Cloudflare, Google, and other vetted operators).

Pipeline:
1. Collect and normalize resolver candidates and relevant DNS data.
2. Validate protocol support, response correctness, latency, consistency, availability, and DNSSEC behavior where applicable.
3. Detect poisoned, malformed, stale, or inconsistent responses.
4. Score using measured evidence and freshness.
5. Write accepted results into **three logical DNS repositories**, with source, score, timestamps, TTL/expiry, and quarantine metadata.

### 3.3 Radar resilience and cooperation

- All ten radars cooperate during normal operation; five peers are not merely idle backups.
- Each radar has independent health state, bounded work queues, timeouts, retry budgets, and circuit breakers.
- If one radar crashes or returns invalid data, the other four radars in its class continue; the scheduler reassigns its work and marks its output stale until revalidated.
- Prevent a faulty radar from poisoning shared repositories: writes require schema validation, provenance, score thresholds, and deduplication.
- Radar output is advisory until accepted by the scoring/quality gate.

## 4. Six repositories per core

Each core exposes six logical repositories:
- IP repositories: `ip-clean-a`, `ip-clean-b`, `ip-clean-c`.
- DNS repositories: `dns-vetted-a`, `dns-vetted-b`, `dns-vetted-c`.

Repositories must support replication, expiry, versioned records, source provenance, health checks, and quarantine. Logical repositories do not necessarily imply six separate physical databases; storage placement is a deployment decision.

## 5. Four engines per core

1. **IP/DNS Intelligence Engine** — consumes radar data, scores and ranks candidates, applies policy and freshness gates, and publishes approved endpoint sets.
2. **Gateway Orchestration Engine** — manages gateway health, routing, weighted balancing, failover, circuit breakers, and traffic distribution.
3. **Configuration & Subscription Builder Engine** — generates protocol profiles, validates them, applies naming/metadata, and publishes immutable subscription snapshots.
4. **Request & Delivery Engine** — authenticates and rate-limits client requests, resolves the correct subscription snapshot, and delivers stable subscription links and content.

All four engines run in normal operation. The gateway engine is not a cold standby; support gateways are active capacity and speed accelerators, while still retaining independent failover behavior.

## 6. Gateway topology per core

- 1 primary gateway.
- 3 active support gateways.
- All four participate in normal weighted routing according to health, capacity, latency, and policy.
- A support gateway can take over primary responsibilities when required.
- Do not advertise four geographically distinct locations unless Cloudflare or another provider actually confirms those locations. Worker replicas are logical edges, not guaranteed dedicated physical servers.
- Every gateway must run a compatible version and share the same protocol, policy, and configuration contracts.

## 7. Storage topology

The initial design target per logical core is:
- 3 D1 data stores with separated responsibilities (for example: identity/subscription metadata; radar/IP/DNS intelligence; operational telemetry/jobs).
- 2 KV namespaces (for example: hot routing/health cache; subscription/config snapshot cache).

This is a logical target, not permission to create 21 D1 databases and 14 KV namespaces blindly. Before provisioning, map the seven logical cores onto a practical physical storage topology, check Cloudflare account limits, binding limits, quotas, consistency requirements, and cost. Prefer shared/sharded physical stores where they safely satisfy isolation and workload needs. D1 is authoritative for durable relational state; KV is cache/replicated lookup, never the sole source of truth for critical subscription state.

## 8. Configuration and subscription contract

- Generate exactly 16 entries per standard subscription snapshot: 8 VLESS and 8 Trojan.
- Use the existing ZERYNX naming convention and established flag/number labels; do not invent a new public naming scheme without reviewing existing generator output.
- Every generated entry must be traceable to its selected IP/DNS candidates, score, gateway, engine version, and validation result.
- Rank endpoints by measured quality, not source popularity or arbitrary ordering.
- Validate URI syntax, protocol parameters, transport, TLS/SNI/Host consistency, reachability, duplicate endpoints, expiry, and subscription encoding before publication.
- Publish immutable versioned snapshots atomically. The delivery engine must never expose a half-written subscription.
- Retain the prior known-good snapshot for rollback; expire/revoke bad candidates and subscriptions according to policy.
- Do not claim that a profile is working solely because a WebSocket handshake endpoint returns an expected status. Verify the actual supported data path where the environment permits it.

## 9. Quality, optimization, debugging, and observability

Required system-wide services:
- Continuous health checks for every core, radar, engine, store, and gateway.
- Structured logs with correlation IDs; never log secrets, tokens, full subscription credentials, or private user data.
- Metrics for radar freshness, candidate acceptance rate, DNS correctness, endpoint latency, packet/connection success, gateway capacity, generation time, delivery latency, and error rates.
- Automated diagnostics, circuit breakers, bounded retries, backpressure, queue limits, and overload protection.
- Canary deployments, schema compatibility checks, migration verification, rollback, and version skew detection.
- Resource budgets and graceful degradation under Workers CPU/subrequest and D1/KV limits.
- A degraded core must be removed from routing until it passes recovery checks; avoid synchronized retry storms.

## 10. Security and abuse resistance

- Keep Cloudflare credentials and internal worker tokens in GitHub/Cloudflare secrets only.
- Use authenticated internal service-to-service requests, rotation-ready secrets, least privilege, and replay protection.
- Validate all user input; enforce per-user and global rate limits.
- Do not expose internal radar inventories, raw source lists, admin APIs, or internal topology to public clients.
- Never store private keys or credentials in public repositories, logs, generated sample configs, or browser code.

## 11. Implementation and rollout stages

1. Inventory the current engine and preserve existing APIs, subscription routes, naming, and protocol handlers.
2. Add architecture contracts, schemas, health models, scoring interfaces, and migration plan on this branch.
3. Implement and test radar workers and six logical repositories.
4. Implement four engine roles and seven-core orchestration with safe work ownership.
5. Implement active four-gateway routing and failover.
6. Implement storage topology after quota and consistency review.
7. Generate and validate the 8+8 VLESS/Trojan immutable subscription snapshots.
8. Connect the site to the versioned subscription delivery endpoint without breaking the existing page.
9. Run unit, integration, fault-injection, load, security, and end-to-end protocol tests.
10. Deploy only to isolated staging resources. Production rollout requires a reviewed PR and explicit merge/approval.

## 12. Acceptance criteria

The architecture is not complete until:
- All 7 logical cores are observable and can safely share/reassign work.
- Each core has 5 IP radars + 5 DNS radars with independent fault isolation.
- All 6 logical repositories are populated only by validated, scored, traceable data.
- All 4 engine roles and all 4 gateways are active and health-checked per core (or the approved physical mapping is documented and proven).
- The storage design meets isolation, durability, quota, and performance requirements.
- Each subscription snapshot contains exactly 8 valid VLESS + 8 valid Trojan entries.
- Site requests reach the request/delivery engine and return the correct immutable snapshot.
- Failure injection proves that a single radar, gateway, or core failure does not take down the service or corrupt output.
- Existing production behavior remains unchanged until the PR is reviewed and merged.

## 13. Explicit non-goals / cautions

- Do not treat 7 logical cores as 7 physical machines.
- Do not treat a list of candidate IPs or DNS resolvers as proof of clean/working service.
- Do not create physical D1/KV resources before checking Cloudflare quotas and validating the sharding plan.
- Do not activate production routing or modify `main` from this branch.
- Do not remove existing engine features, routes, or data during the rebuild.
