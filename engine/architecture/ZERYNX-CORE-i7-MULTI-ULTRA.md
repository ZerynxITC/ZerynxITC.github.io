# ZERYNX CORE i7 Multi Ultra — Design Baseline

**Status:** architecture plan; not a production deployment  
**Implementation branch:** `feature/zerynx-core-i7-multi-ultra-refresh`  
**Production branch:** `main`  
**Subscription target:** 24 profiles — 8 VLESS, 8 Trojan, 8 Shadowsocks

## 1. Design at a glance

```text
                         WEBSITE
                            |
                   API / REQUEST GATEWAY
                            |
                       COORDINATOR
                            |
             +--------------+---------------+
             |              |               |
        7 LOGICAL CORES  RADAR SCHEDULER  RECOVERY PLANE
             |                              (5 workers)
       +-----+------------------------------------------+
       |               EACH LOGICAL CORE                |
       |                                                |
       |  5 IP RADARS       5 DNS RADARS                |
       |       \               /                        |
       |        +-- 6 LOGICAL REPOSITORIES --+           |
       |                                      |          |
       |  4 ENGINES:                          |          |
       |  1. IP/DNS intelligence               |          |
       |  2. Gateway orchestration             |          |
       |  3. Config + subscription builder     |          |
       |  4. Request + delivery                |          |
       |                                      |          |
       |  4 ACTIVE GATEWAY PATHS               |          |
       |  1 primary + 3 support/accelerators   |          |
       |                                      |          |
       |  3 logical D1 partitions + 2 KV roles |          |
       |  2 optimizer roles                    |          |
       +--------------------------------------+
                            |
                 3 INDEPENDENT TESTER WORKERS
                            |
                  VALIDATED 24-PROFILE SNAPSHOT
                            |
                   SUBSCRIPTION DELIVERY
                            |
                          USER
```

The seven Cores are **logical execution units**, not seven physical machines. Each Core has the same logical component map. Physical Workers can host several logical tasks where this reduces overhead without weakening isolation.

## 2. Per-Core component contract

| Component | Per Core | Responsibility |
|---|---:|---|
| IP Radar | 5 | Collect, normalize, validate and score candidate IP endpoints |
| DNS Radar | 5 | Collect and evaluate DNS resolver/record evidence |
| Repositories | 6 | 3 IP stores + 3 DNS stores, with provenance and expiry |
| Engines | 4 | IP/DNS intelligence; gateway orchestration; config/subscription; request/delivery |
| Gateway paths | 4 | 1 primary + 3 active support paths |
| D1 logical partitions | 3 | Identity/subscriptions; radar intelligence; telemetry/jobs |
| KV logical roles | 2 | Hot health/routing cache; subscription snapshot/cache |
| Optimizers | 2 | Performance ranking and quality/reliability ranking |

All four gateway paths participate in normal operation. The three support paths are not cold standby capacity; they share traffic and provide failover. Each candidate is ranked using measured evidence, not merely an HTTP 200 response.

## 3. Radar pipeline

**IP Radars:** read only from an explicit allowlist of reputable, permitted source feeds. Normalize and deduplicate candidates; validate address family and syntax; run bounded checks appropriate to the target; record source, timestamp, latency, success rate, freshness, score, expiry and quarantine state; then write accepted results into three logical IP repositories.

**DNS Radars:** use vetted DNS operators and approved feeds. Validate response correctness, consistency, TTL/freshness, availability, latency, and DNSSEC where applicable. Persist evidence into three logical DNS repositories.

**Fault isolation:** each of the ten logical radar tasks has its own status, timeout and retry budget. A single task failure must not discard successful peer results. Bad or stale evidence is quarantined rather than promoted into the config pool.

Do not label an address “clean” or “fast” without naming the tests, measurement window and evidence.

## 4. Configuration lifecycle

```text
Request -> Authorization / Limits -> Core selection
       -> scored IP + DNS candidates
       -> active Gateway selection
       -> Config generation
       -> syntax + protocol validation
       -> 3-lane independent Tester pool
       -> quality ranking + deduplication
       -> atomic versioned subscription snapshot
       -> delivery
```

Required subscription set:

- **8 VLESS** — WebSocket + TLS
- **8 Trojan** — WebSocket + TLS
- **8 Shadowsocks** — AEAD AES-256-GCM using the existing Shadowsocks-over-WebSocket/TLS design

The current repository already contains a Shadowsocks AEAD codec and a matching probe path. Keep that implementation only after its full end-to-end client test passes; a URI being generated is not proof of a functioning tunnel.

### Tester policy

Use three independent Tester Workers as three bounded lanes. Assign each subscription's profiles deterministically across the lanes. Within each lane, test profiles one at a time (or under a small explicit concurrency limit), rather than launching 24 unbounded probes together.

- First successful test: keep the profile as verified.
- Timeout: retry the same profile.
- If the first two attempts time out, make the third attempt. Keep the original only if it still times out, and mark it **unverified**; never label it working.
- A protocol/profile rejection triggers a replacement with the same protocol and profile identity, using a different eligible endpoint, followed by the same bounded test policy.
- Tester infrastructure failure is not a profile failure. Stop issuance or mark the subscription degraded; do not silently replace valid profiles because the tester is offline.

The current implementation tests all generated profiles with `Promise.all`, which can create up to 24 concurrent probe requests. The bounded three-lane policy is a required Multi Ultra change and should be covered by load and timeout tests.

## 5. What the current repository actually deploys

The current fleet manifest defines **22 main Workers + 5 Recovery Workers = 27 physical Worker deployments**:

- 7 Core
- 4 shared Radar Pool Workers
- 3 Tester
- 4 shared Gateway
- 2 Subscription
- 1 Optimizer
- 1 Coordinator
- 5 Recovery

The seven Core Workers use the same application entry point with a different Core identity. The 70 Radar tasks (7 × 10) are currently logical tasks assigned across four physical Radar Pool Workers; they are not 70 separate deployments. The fleet currently has one physical Optimizer Worker and four shared Gateway Workers. Per-Core engine, gateway, and optimizer roles are logical assignments, not separate physical Workers yet.

Current storage is **three physical D1 databases and two physical KV namespaces shared by the fleet**, with logical per-Core partitions. Do not silently interpret the logical store count as permission to provision 21 D1 databases and 14 KV namespaces. Decide the physical sharding model only after account quota, binding limits, request volume, consistency and cost are verified.

## 6. Confirmed gaps to close on this branch

1. **Radar source coverage:** current IP Radar work resolves the project's allowed Worker gateway hostnames and probes TCP 443; it does not yet ingest the requested approved public IP inventory feeds.
2. **Gateway role mapping:** four shared Gateway Workers exist and route to the seven Cores, but the explicit per-Core primary + three active support assignment/weighting needs implementation and tests.
3. **Optimizer placement:** one physical optimizer Worker currently handles ranking. Two per-Core optimizer roles exist in the logical topology but are not independently scheduled modules yet.
4. **Tester concurrency:** the current validator starts tests for all profiles concurrently. Implement bounded per-Tester lanes and verify latency, queue behavior, timeout isolation and Worker CPU.
5. **Readiness:** current Core readiness checks the three D1 bindings with `SELECT 1`; it should additionally verify required migrations/tables and required KV bindings without running expensive probes on every request.
6. **Production evidence:** successful CI and Wrangler dry-run do not prove that production Service Bindings, D1/KV resources, website routing or a real subscription request work.

## 7. Reliability, security and 1101 controls

- Keep bounded timeouts, retry budgets, circuit breakers, backpressure and health-cache TTLs.
- Do not retry non-idempotent subscription creation across multiple Cores.
- Use request IDs, idempotency keys, atomic snapshot publication and rollback to the last known-good version.
- Distinguish liveness, readiness, degraded operation and full readiness.
- Record safe structured diagnostics for binding, network, D1, KV, CPU and runtime failures. Never expose tokens, subscription credentials or raw secrets in public responses or logs.
- Keep automatic repair disabled until repair plans are reviewed, rate-limited, reversible and proven in staging.
- Catchable exceptions can be diagnosed and contained; Cloudflare runtime 1101, CPU exhaustion or hard platform termination cannot be guaranteed away. Track actual error logs and isolate the failing module.

## 8. Implementation gates

1. Preserve the existing production API, website contract, naming and old working Workers.
2. Implement the logical Radar source adapters, six repository contracts and evidence scoring.
3. Implement active per-Core gateway roles and weighted routing.
4. Split the four engine responsibilities behind stable interfaces without duplicating business logic.
5. Implement two optimizer roles and three bounded Tester lanes.
6. Verify 24-profile VLESS/Trojan/Shadowsocks output, including client-import and real tunnel tests.
7. Verify schema readiness, D1/KV mapping, limits, rate limits and data retention.
8. Run unit, integration, fault-injection, load, security and 27-Worker dry-run CI.
9. Deploy only to isolated staging first; validate the real website-to-subscription path there.
10. Submit a separate reviewed PR for production. Do not merge this architecture branch or mutate production resources automatically.

## 9. Acceptance criteria

- Seven Core identities and their dependencies are correctly isolated and observable.
- Every Core has five IP and five DNS radar tasks with independent failure handling.
- Six logical repositories hold scored, fresh, traceable and deduplicated evidence.
- Four engine responsibilities and four active gateway paths are demonstrably exercised.
- Three Tester lanes meet the defined retry policy without unbounded concurrency.
- Two optimizer roles use real measurement samples.
- Each new subscription contains exactly 8 VLESS + 8 Trojan + 8 Shadowsocks profiles, with verified/unverified state represented honestly.
- Website requests reach the real delivery pipeline and receive a valid immutable subscription snapshot.
- Failure injection proves that one failed Radar, Tester, Gateway or Core does not corrupt other results.
- Cloudflare capacity is verified against the actual plan and observed workload before scaling physical resources.
