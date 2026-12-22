import { canStartRecovery, classifyWorkerFailure, type RecoveryBudgetState } from "./core-i7.ts";

export type RecoveryStage = "detected" | "diagnosed" | "repair_approved" | "staged" | "validated" | "rolled_back" | "blocked";
export type RecoveryRole = "watchdog" | "diagnostician" | "repair" | "deployment" | "validator";
export type RecoveryAction = "collect_evidence" | "inspect_bindings" | "restore_configuration" | "deploy_known_good" | "route_away" | "rollback" | "no_change";

export interface RecoveryIncident {
  id: string;
  worker: string;
  status: number;
  responseBody: string;
  stage: RecoveryStage;
  attempts: number;
  createdAt: number;
}

export interface RecoveryEvidence {
  failure: ReturnType<typeof classifyWorkerFailure>;
  worker: string;
  observedAt: number;
  responseStatus: number;
  responseExcerpt: string;
  checks: {
    runtime: boolean;
    bindings: boolean;
    database: boolean;
    gateway: boolean;
  };
}

export interface RecoveryPolicy {
  autoRepairEnabled: boolean;
  productionApproval: boolean;
  storageMutationAllowed: false;
  workerDeleteAllowed: false;
}

export function createRecoveryEvidence(incident: RecoveryIncident, checks: RecoveryEvidence["checks"], now = Date.now()): RecoveryEvidence {
  return {
    failure: classifyWorkerFailure(incident.status, incident.responseBody),
    worker: incident.worker,
    observedAt: now,
    responseStatus: incident.status,
    responseExcerpt: String(incident.responseBody || "").slice(0, 500),
    checks
  };
}

export function chooseRecoveryAction(evidence: RecoveryEvidence): RecoveryAction {
  if (evidence.failure === "healthy") return "no_change";
  if (!evidence.checks.runtime || !evidence.checks.bindings || !evidence.checks.database) return "inspect_bindings";
  if (evidence.failure === "runtime_1101") return "deploy_known_good";
  if (evidence.failure === "http_5xx" && !evidence.checks.gateway) return "route_away";
  return "collect_evidence";
}

export function authorizeRecovery(
  evidence: RecoveryEvidence,
  budget: RecoveryBudgetState,
  policy: RecoveryPolicy,
  now = Date.now()
): { allowed: boolean; reason: string; action: RecoveryAction } {
  const action = chooseRecoveryAction(evidence);
  if (action === "no_change") return { allowed: false, reason: "WORKER_ALREADY_HEALTHY", action };
  if (!policy.autoRepairEnabled) return { allowed: false, reason: "AUTO_REPAIR_DISABLED", action };
  if (!policy.productionApproval) return { allowed: false, reason: "PRODUCTION_APPROVAL_REQUIRED", action };
  if (policy.storageMutationAllowed !== false || policy.workerDeleteAllowed !== false) {
    return { allowed: false, reason: "DESTRUCTIVE_POLICY_REJECTED", action };
  }
  if (!canStartRecovery(budget, now)) return { allowed: false, reason: "RECOVERY_BUDGET_OR_COOLDOWN", action };
  return { allowed: true, reason: "POLICY_APPROVED", action };
}

export function advanceRecoveryStage(current: RecoveryStage, event: "evidence_collected" | "diagnosis_complete" | "repair_authorized" | "staged_deploy_complete" | "validation_passed" | "validation_failed" | "unsafe"): RecoveryStage {
  if (event === "unsafe") return "blocked";
  const transitions: Record<RecoveryStage, Partial<Record<typeof event, RecoveryStage>>> = {
    detected: { evidence_collected: "diagnosed" },
    diagnosed: { diagnosis_complete: "diagnosed", repair_authorized: "repair_approved" },
    repair_approved: { staged_deploy_complete: "staged" },
    staged: { validation_passed: "validated", validation_failed: "rolled_back" },
    validated: {},
    rolled_back: {},
    blocked: {}
  };
  const next = transitions[current][event];
  if (!next) throw new Error("INVALID_RECOVERY_STAGE_TRANSITION");
  return next;
}

export function recoveryRoleForStage(stage: RecoveryStage): RecoveryRole {
  switch (stage) {
    case "detected": return "watchdog";
    case "diagnosed": return "diagnostician";
    case "repair_approved": return "repair";
    case "staged": return "deployment";
    case "validated":
    case "rolled_back":
    case "blocked": return "validator";
  }
}
