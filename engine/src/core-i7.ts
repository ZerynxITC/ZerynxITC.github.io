export const CORE_COUNT = 4 as const;
export const CORE_SERVER_CODES = ["DE", "GB", "US", "TR"] as const;
export const RADARS_PER_CORE = 10 as const;
export const IP_RADARS_PER_CORE = 5 as const;
export const DNS_RADARS_PER_CORE = 5 as const;
export const REPOSITORIES_PER_CORE = 6 as const;
export const ENGINES_PER_CORE = 4 as const;
export const GATEWAYS_PER_CORE = 4 as const;
export const D1_LOGICAL_STORES_PER_CORE = 3 as const;
export const KV_LOGICAL_STORES_PER_CORE = 2 as const;
export const OPTIMIZERS_PER_CORE = 2 as const;
export const CONFIGS_PER_SUBSCRIPTION = 24 as const;
export const VLESS_PER_SUBSCRIPTION = 8 as const;
export const TROJAN_PER_SUBSCRIPTION = 8 as const;
export const SHADOWSOCKS_PER_SUBSCRIPTION = 8 as const;
export const TESTER_WORKERS = 3 as const;
export const MAIN_WORKER_COUNT = 19 as const;
export const RECOVERY_WORKER_COUNT = 5 as const;
export const TOTAL_WORKER_COUNT = MAIN_WORKER_COUNT + RECOVERY_WORKER_COUNT;

export type WorkerRole =
  | "core" | "radar" | "tester" | "gateway"
  | "subscription" | "optimizer" | "coordinator"
  | "watchdog" | "diagnostician" | "repair" | "deployment" | "validator";

export interface WorkerDefinition {
  name: string;
  role: WorkerRole;
  core?: number;
  responsibility: string;
}

export const MAIN_WORKERS: readonly WorkerDefinition[] = [
  ...Array.from({ length: 4 }, (_, i) => ({ name: `zerynx-core-${String(i + 1).padStart(2, "0")}-v2`, role: "core" as const, core: i + 1, responsibility: "logical core runtime and task ownership" })),
  ...Array.from({ length: 4 }, (_, i) => ({ name: `zerynx-radar-pool-${String(i + 1).padStart(2, "0")}`, role: "radar" as const, responsibility: "distributed IP/DNS radar scheduling and collection" })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `zerynx-config-tester-${String(i + 1).padStart(2, "0")}`, role: "tester" as const, responsibility: "isolated subscription config validation" })),
  ...Array.from({ length: 4 }, (_, i) => ({ name: `zerynx-gateway-${String(i + 1).padStart(2, "0")}`, role: "gateway" as const, responsibility: "active edge routing and failover" })),
  ...Array.from({ length: 2 }, (_, i) => ({ name: `zerynx-subscription-${String(i + 1).padStart(2, "0")}`, role: "subscription" as const, responsibility: "atomic config snapshot and subscription delivery" })),
  { name: "zerynx-optimizer-01", role: "optimizer", responsibility: "quality/performance analysis and safe tuning" },
  { name: "zerynx-coordinator-01", role: "coordinator", responsibility: "cluster coordination, leases and dispatch" }
] as const;

export const RECOVERY_WORKERS: readonly WorkerDefinition[] = [
  { name: "zerynx-recovery-watchdog", role: "watchdog", responsibility: "continuous health and 1101 detection" },
  { name: "zerynx-recovery-diagnostician", role: "diagnostician", responsibility: "log, binding and runtime diagnosis" },
  { name: "zerynx-recovery-repair", role: "repair", responsibility: "bounded non-destructive repair planning" },
  { name: "zerynx-recovery-deployment", role: "deployment", responsibility: "staged deployment and rollback coordination" },
  { name: "zerynx-recovery-validator", role: "validator", responsibility: "post-repair smoke and integrity validation" }
] as const;

export const WORKER_LAYOUT: readonly WorkerDefinition[] = [...MAIN_WORKERS, ...RECOVERY_WORKERS];

export interface CoreTopology {
  core: number;
  serverCode: typeof CORE_SERVER_CODES[number];
  ipRadars: readonly string[];
  dnsRadars: readonly string[];
  repositories: readonly string[];
  engines: readonly string[];
  gateways: readonly string[];
  d1LogicalStores: readonly string[];
  kvLogicalStores: readonly string[];
  optimizers: readonly string[];
}

export interface RadarTask { core_id: number; kind: "ip" | "dns"; radar_index: number; pool: number; store_id: number; }
export function getRadarStoreId(kind: "ip" | "dns", index: number): number {
  if (!Number.isInteger(index) || index < 1 || index > 5) throw new RangeError("RADAR_INDEX_OUT_OF_RANGE");
  return kind === "ip" ? ((index - 1) % 3) + 1 : ((index - 1) % 3) + 4;
}
export function listRadarTasks(): RadarTask[] {
  const tasks: RadarTask[] = [];
  for (let core = 1; core <= CORE_COUNT; core++) {
    for (const kind of ["ip", "dns"] as const) {
      for (let index = 1; index <= 5; index++) {
        tasks.push({ core_id: core, kind, radar_index: index, pool: getRadarTaskPool(core, kind, index), store_id: getRadarStoreId(kind, index) });
      }
    }
  }
  return tasks;
}

export function getRadarTaskPool(core: number, kind: "ip" | "dns", index: number): number {
  if (!Number.isInteger(core) || core < 1 || core > CORE_COUNT) throw new RangeError("CORE_ID_OUT_OF_RANGE");
  if (!Number.isInteger(index) || index < 1 || index > 5) throw new RangeError("RADAR_INDEX_OUT_OF_RANGE");
  const slot = (core - 1) * RADARS_PER_CORE + (kind === "ip" ? index - 1 : IP_RADARS_PER_CORE + index - 1);
  return (slot % 4) + 1;
}

export function getCoreTopology(core: number): CoreTopology {
  if (!Number.isInteger(core) || core < 1 || core > CORE_COUNT) throw new RangeError("CORE_ID_OUT_OF_RANGE");
  const p = `core-${String(core).padStart(2, "0")}`;
  return {
    core,
    serverCode: CORE_SERVER_CODES[core - 1],
    ipRadars: Array.from({ length: IP_RADARS_PER_CORE }, (_, i) => `${p}:ip-radar-${i + 1}`),
    dnsRadars: Array.from({ length: DNS_RADARS_PER_CORE }, (_, i) => `${p}:dns-radar-${i + 1}`),
    repositories: ["ip-clean-a", "ip-clean-b", "ip-clean-c", "dns-vetted-a", "dns-vetted-b", "dns-vetted-c"].map(x => `${p}:${x}`),
    engines: ["ip-dns", "gateway", "config-subscription", "request-delivery"].map(x => `${p}:${x}`),
    gateways: ["primary", "support-1", "support-2", "support-3"].map(x => `${p}:${x}`),
    d1LogicalStores: ["identity-subscription", "radar-intelligence", "operations-telemetry"].map(x => `${p}:${x}`),
    kvLogicalStores: ["hot-health-routing", "subscription-snapshots"].map(x => `${p}:${x}`),
    optimizers: [`${p}:performance-optimizer`, `${p}:quality-optimizer`]
  };
}

export function validateWorkerLayout(layout: readonly WorkerDefinition[] = WORKER_LAYOUT): true {
  if (layout.length !== TOTAL_WORKER_COUNT) throw new Error("WORKER_COUNT_MISMATCH");
  const names = layout.map(x => x.name);
  if (new Set(names).size !== names.length) throw new Error("DUPLICATE_WORKER_NAME");
  const count = (role: WorkerRole) => layout.filter(x => x.role === role).length;
  if (count("core") !== 4 || count("radar") !== 4 || count("tester") !== 3 ||
      count("gateway") !== 4 || count("subscription") !== 2 || count("optimizer") !== 1 ||
      count("coordinator") !== 1 || count("watchdog") !== 1 || count("diagnostician") !== 1 ||
      count("repair") !== 1 || count("deployment") !== 1 || count("validator") !== 1) {
    throw new Error("WORKER_ROLE_COUNT_MISMATCH");
  }
  return true;
}

export interface CandidateEvidence {
  latencyMs: number;
  successRate: number;
  freshnessSeconds: number;
  sampleCount: number;
  quarantined?: boolean;
}

export function scoreCandidate(evidence: CandidateEvidence): number {
  const { latencyMs, successRate, freshnessSeconds, sampleCount, quarantined = false } = evidence;
  if (quarantined || !Number.isFinite(latencyMs) || latencyMs < 0 ||
      !Number.isFinite(successRate) || successRate < 0 || successRate > 1 ||
      !Number.isFinite(freshnessSeconds) || freshnessSeconds < 0 ||
      !Number.isFinite(sampleCount) || sampleCount < 1) return 0;
  const latencyScore = 100 * Math.exp(-latencyMs / 1200);
  const reliabilityScore = successRate * 100;
  const freshnessScore = 100 * Math.exp(-freshnessSeconds / 900);
  const confidenceScore = Math.min(100, Math.log2(sampleCount + 1) * 20);
  return Math.round((latencyScore * 0.30 + reliabilityScore * 0.40 +
    freshnessScore * 0.20 + confidenceScore * 0.10) * 100) / 100;
}

export function scorePerformanceCandidate(evidence: CandidateEvidence): number {
  const { latencyMs, successRate, sampleCount, quarantined = false } = evidence;
  if (quarantined || !Number.isFinite(latencyMs) || latencyMs < 0 || !Number.isFinite(successRate) ||
      successRate <= 0 || successRate > 1 || !Number.isFinite(sampleCount) || sampleCount < 1) return 0;
  const latency = 100 * Math.exp(-latencyMs / 850);
  const reliability = successRate * 100;
  const confidence = Math.min(100, Math.log2(sampleCount + 1) * 20);
  return Math.round((latency * 0.65 + reliability * 0.25 + confidence * 0.10) * 100) / 100;
}

export function scoreQualityCandidate(evidence: CandidateEvidence): number {
  const { latencyMs, successRate, freshnessSeconds, sampleCount, quarantined = false } = evidence;
  if (quarantined || !Number.isFinite(latencyMs) || latencyMs < 0 || !Number.isFinite(successRate) ||
      successRate < 0 || successRate > 1 || !Number.isFinite(freshnessSeconds) || freshnessSeconds < 0 ||
      !Number.isFinite(sampleCount) || sampleCount < 1) return 0;
  const latency = 100 * Math.exp(-latencyMs / 1500);
  const reliability = successRate * 100;
  const freshness = 100 * Math.exp(-freshnessSeconds / 900);
  const confidence = Math.min(100, Math.log2(sampleCount + 1) * 20);
  return Math.round((latency * 0.20 + reliability * 0.50 + freshness * 0.20 + confidence * 0.10) * 100) / 100;
}

export function rankCandidatesByPerformance<T>(items: readonly { value:T; evidence:CandidateEvidence }[]): ScoredCandidate<T>[] {
  return items.map(item=>({value:item.value,score:scorePerformanceCandidate(item.evidence),latencyMs:item.evidence.latencyMs}))
    .filter(item=>item.score>0).sort((a,b)=>b.score-a.score||a.latencyMs-b.latencyMs);
}
export function rankCandidatesByQuality<T>(items: readonly { value:T; evidence:CandidateEvidence }[]): ScoredCandidate<T>[] {
  return items.map(item=>({value:item.value,score:scoreQualityCandidate(item.evidence),latencyMs:item.evidence.latencyMs}))
    .filter(item=>item.score>0).sort((a,b)=>b.score-a.score||a.latencyMs-b.latencyMs);
}
export function rankCandidatesDual<T>(items: readonly { value:T; evidence:CandidateEvidence }[]): Array<ScoredCandidate<T> & {performanceScore:number;qualityScore:number}> {
  const performance=rankCandidatesByPerformance(items),quality=rankCandidatesByQuality(items);
  const qualityByValue=new Map(quality.map(item=>[item.value,item.score]));
  return performance.map(item=>{
    const qualityScore=qualityByValue.get(item.value)||0;
    return {...item,performanceScore:item.score,qualityScore,score:Math.round((item.score*0.5+qualityScore*0.5)*100)/100};
  }).sort((a,b)=>b.score-a.score||a.latencyMs-b.latencyMs);
}

export interface ScoredCandidate<T> { value: T; score: number; latencyMs: number; }
export function rankCandidates<T>(items: readonly { value: T; evidence: CandidateEvidence }[]): ScoredCandidate<T>[] {
  return items.map(item => ({ value: item.value, score: scoreCandidate(item.evidence), latencyMs: item.evidence.latencyMs }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.latencyMs - b.latencyMs);
}

export type ConfigTestDecision = "publish_verified" | "retry_same" | "replace_similar";
export function decideConfigTest(results: readonly ("pass" | "timeout" | "reject")[]): ConfigTestDecision {
  if (results.length === 0) return "retry_same";
  if (results.length > 3) throw new RangeError("CONFIG_TEST_ATTEMPT_LIMIT");
  if (results.includes("pass")) return "publish_verified";
  if (results.length === 1) return results[0] === "timeout" ? "retry_same" : "replace_similar";
  if (results.length === 2 && results[0] === "timeout" && results[1] === "timeout") return "retry_same";
  if (results.length === 3 && results.every(result => result === "timeout")) return "replace_similar";
  return "replace_similar";
}

export function getTesterAssignment(subscriptionId: string, sequence: number): number {
  if (!subscriptionId || !Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError("INVALID_TEST_ASSIGNMENT");
  let hash = 2166136261;
  for (const char of subscriptionId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (Math.abs(hash >>> 0) + sequence) % TESTER_WORKERS;
}

export interface RecoveryBudgetState {
  attempts: number[];
  lastAttemptAt?: number;
}
export function canStartRecovery(state: RecoveryBudgetState, now: number): boolean {
  const windowStart = now - 2 * 60 * 60 * 1000;
  const attempts = state.attempts.filter(ts => Number.isFinite(ts) && ts > windowStart && ts <= now);
  return attempts.length < 8 && (state.lastAttemptAt === undefined || now - state.lastAttemptAt >= 15 * 60 * 1000);
}

export function classifyWorkerFailure(status: number, body: string): "runtime_1101" | "http_5xx" | "unavailable" | "healthy" {
  const text = String(body || "").slice(0, 4096);
  if (/error\s*code\s*:?\s*1101|worker threw exception|exception while executing/i.test(text)) return "runtime_1101";
  if (status >= 500 && status <= 599) return "http_5xx";
  if (status === 0 || status === 408 || status === 429) return "unavailable";
  return status >= 200 && status < 400 ? "healthy" : "unavailable";
}
