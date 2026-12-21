import test from "node:test";
import assert from "node:assert/strict";
import {
  createRecoveryEvidence, chooseRecoveryAction, authorizeRecovery,
  advanceRecoveryStage, recoveryRoleForStage
} from "../src/core-i7-recovery.ts";

const base = {
  id:"incident-1", worker:"zerynx-core-01", status:500,
  responseBody:"Error 1101: Worker threw exception", stage:"detected",
  attempts:0, createdAt:1000
};

test("1101 evidence is classified and routed to the diagnosis/repair path", () => {
  const evidence=createRecoveryEvidence(base,{runtime:true,bindings:true,database:true,gateway:true},2000);
  assert.equal(evidence.failure,"runtime_1101");
  assert.equal(chooseRecoveryAction(evidence),"deploy_known_good");
});

test("recovery remains disarmed without explicit production approval", () => {
  const evidence=createRecoveryEvidence(base,{runtime:true,bindings:true,database:true,gateway:true},2000);
  const result=authorizeRecovery(evidence,{attempts:[],lastAttemptAt:0},{
    autoRepairEnabled:true,productionApproval:false,storageMutationAllowed:false,workerDeleteAllowed:false
  },2_000_000);
  assert.equal(result.allowed,false);
  assert.equal(result.reason,"PRODUCTION_APPROVAL_REQUIRED");
});

test("recovery rejects destructive storage or Worker deletion policies", () => {
  const evidence=createRecoveryEvidence(base,{runtime:true,bindings:true,database:true,gateway:true},2000);
  const result=authorizeRecovery(evidence,{attempts:[],lastAttemptAt:0},{
    autoRepairEnabled:true,productionApproval:true,storageMutationAllowed:true,workerDeleteAllowed:false
  },2_000_000);
  assert.equal(result.allowed,false);
  assert.equal(result.reason,"DESTRUCTIVE_POLICY_REJECTED");
});

test("recovery workflow enforces the ordered five-stage lifecycle", () => {
  assert.equal(recoveryRoleForStage("detected"),"watchdog");
  assert.equal(advanceRecoveryStage("detected","evidence_collected"),"diagnosed");
  assert.equal(advanceRecoveryStage("diagnosed","repair_authorized"),"repair_approved");
  assert.equal(advanceRecoveryStage("repair_approved","staged_deploy_complete"),"staged");
  assert.equal(advanceRecoveryStage("staged","validation_passed"),"validated");
  assert.equal(advanceRecoveryStage("staged","validation_failed"),"rolled_back");
  assert.throws(()=>advanceRecoveryStage("validated","repair_authorized"),/INVALID_RECOVERY_STAGE_TRANSITION/);
});
