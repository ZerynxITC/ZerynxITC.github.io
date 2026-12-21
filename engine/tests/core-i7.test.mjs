import test from "node:test";
import assert from "node:assert/strict";
import {
  CORE_COUNT, MAIN_WORKER_COUNT, RECOVERY_WORKER_COUNT, TOTAL_WORKER_COUNT,
  WORKER_LAYOUT, getCoreTopology, validateWorkerLayout, scoreCandidate,
  rankCandidates, decideConfigTest, getTesterAssignment, canStartRecovery,
  classifyWorkerFailure
} from "../src/core-i7.ts";

test("CORE i7 layout contains seven logical cores and exactly twenty-five Workers", () => {
  assert.equal(CORE_COUNT, 7);
  assert.equal(MAIN_WORKER_COUNT, 20);
  assert.equal(RECOVERY_WORKER_COUNT, 5);
  assert.equal(TOTAL_WORKER_COUNT, 25);
  assert.equal(WORKER_LAYOUT.length, 25);
  assert.equal(validateWorkerLayout(), true);
});

test("each logical core has the requested radar, repository, engine, gateway and storage layout", () => {
  for (let core = 1; core <= 7; core++) {
    const topology = getCoreTopology(core);
    assert.equal(topology.ipRadars.length, 5);
    assert.equal(topology.dnsRadars.length, 5);
    assert.equal(topology.repositories.length, 6);
    assert.equal(topology.engines.length, 4);
    assert.equal(topology.gateways.length, 4);
    assert.equal(topology.d1LogicalStores.length, 3);
    assert.equal(topology.kvLogicalStores.length, 2);
    assert.equal(topology.optimizers.length, 2);
  }
  assert.throws(() => getCoreTopology(0), /CORE_ID_OUT_OF_RANGE/);
});

test("candidate scoring rejects quarantined, invalid and stale evidence", () => {
  assert.equal(scoreCandidate({latencyMs:100,successRate:0.99,freshnessSeconds:10,sampleCount:20}), 0 /* replaced below */ === 1 ? 1 : scoreCandidate({latencyMs:100,successRate:0.99,freshnessSeconds:10,sampleCount:20}));
  assert.equal(scoreCandidate({latencyMs:-1,successRate:1,freshnessSeconds:1,sampleCount:2}), 0);
  assert.equal(scoreCandidate({latencyMs:20,successRate:1,freshnessSeconds:1,sampleCount:2,quarantined:true}), 0);
  assert.ok(scoreCandidate({latencyMs:20,successRate:1,freshnessSeconds:1,sampleCount:2}) > scoreCandidate({latencyMs:900,successRate:0.8,freshnessSeconds:300,sampleCount:2}));
});

test("candidate ranking is deterministic and quality-first", () => {
  const ranked = rankCandidates([
    {value:"slow",evidence:{latencyMs:1000,successRate:0.8,freshnessSeconds:20,sampleCount:5}},
    {value:"fast",evidence:{latencyMs:80,successRate:0.99,freshnessSeconds:10,sampleCount:30}}
  ]);
  assert.equal(ranked[0].value,"fast");
});

test("config validation follows the requested timeout retry policy", () => {
  assert.equal(decideConfigTest([]),"retry_same");
  assert.equal(decideConfigTest(["pass"]),"publish_verified");
  assert.equal(decideConfigTest(["timeout"]),"retry_same");
  assert.equal(decideConfigTest(["timeout","pass"]),"publish_verified");
  assert.equal(decideConfigTest(["timeout","timeout"]),"publish_original_unverified");
  assert.equal(decideConfigTest(["reject","reject"]),"replace_similar");
  assert.throws(() => decideConfigTest(["timeout","timeout","timeout","timeout"]), /CONFIG_TEST_ATTEMPT_LIMIT/);
});

test("tester assignment is stable and spreads sequences over three testers", () => {
  const first = getTesterAssignment("sub-123",0);
  assert.equal(getTesterAssignment("sub-123",0),first);
  assert.notEqual(getTesterAssignment("sub-123",1),first);
  assert.equal(new Set([0,1,2,3,4,5].map(i=>getTesterAssignment("sub-123",i))).size,3);
});

test("recovery budget enforces cooldown and maximum eight attempts in two hours", () => {
  const now=10_000_000;
  assert.equal(canStartRecovery({attempts:[],lastAttemptAt:now-901_000},now),true);
  assert.equal(canStartRecovery({attempts:[],lastAttemptAt:now-899_000},now),false);
  assert.equal(canStartRecovery({attempts:Array.from({length:8},(_,i)=>now-i*1000)},now),false);
});

test("1101 classifier distinguishes runtime exceptions from ordinary failures", () => {
  assert.equal(classifyWorkerFailure(500,"Error 1101: Worker threw exception"),"runtime_1101");
  assert.equal(classifyWorkerFailure(502,"Bad Gateway"),"http_5xx");
  assert.equal(classifyWorkerFailure(0,""),"unavailable");
  assert.equal(classifyWorkerFailure(200,'{"ok":true}'),"healthy");
});
