import test from "node:test";
import assert from "node:assert/strict";
import {
  CORE_COUNT, MAIN_WORKER_COUNT, RECOVERY_WORKER_COUNT, TOTAL_WORKER_COUNT,
  WORKER_LAYOUT, getCoreTopology, validateWorkerLayout, scoreCandidate,
  rankCandidates, decideConfigTest, getTesterAssignment, canStartRecovery,
  classifyWorkerFailure
} from "../src/core-i7.ts";

test("CORE i7 layout contains seven logical cores and exactly twenty-seven Workers", () => {
  assert.equal(CORE_COUNT, 7);
  assert.equal(MAIN_WORKER_COUNT, 22);
  assert.equal(RECOVERY_WORKER_COUNT, 5);
  assert.equal(TOTAL_WORKER_COUNT, 27);
  assert.equal(WORKER_LAYOUT.length, 27);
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

test("candidate scoring rejects quarantined and invalid evidence and rewards quality", () => {
  const excellent = scoreCandidate({latencyMs:20,successRate:1,freshnessSeconds:1,sampleCount:20});
  const weak = scoreCandidate({latencyMs:900,successRate:0.8,freshnessSeconds:300,sampleCount:2});
  assert.ok(excellent > weak);
  assert.equal(scoreCandidate({latencyMs:-1,successRate:1,freshnessSeconds:1,sampleCount:2}), 0);
  assert.equal(scoreCandidate({latencyMs:20,successRate:1,freshnessSeconds:1,sampleCount:2,quarantined:true}), 0);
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
  assert.equal(classifyWorkerFailure(500,"Error 1101"),"runtime_1101");
  assert.equal(classifyWorkerFailure(1101,""),"runtime_1101");
  assert.equal(classifyWorkerFailure(500,"Error code: 11010"),"http_5xx");
  assert.equal(classifyWorkerFailure(502,"Bad Gateway"),"http_5xx");
  assert.equal(classifyWorkerFailure(0,""),"unavailable");
  assert.equal(classifyWorkerFailure(200,'{"ok":true}'),"healthy");
});

test("seventy logical radar slots distribute deterministically across four radar pools", async () => {
  const { getRadarTaskPool } = await import("../src/core-i7.ts");
  const counts = [0,0,0,0];
  for (let core=1; core<=7; core++) {
    for (const kind of ["ip","dns"]) {
      for (let index=1; index<=5; index++) counts[getRadarTaskPool(core,kind,index)-1]++;
    }
  }
  assert.equal(counts.reduce((a,b)=>a+b,0),70);
  assert.ok(counts.every(count=>count>=17 && count<=18));
  assert.throws(()=>getRadarTaskPool(8,"ip",1),/CORE_ID_OUT_OF_RANGE/);
});

test("radar task manifest contains exactly seventy tasks balanced over four pools",async()=>{
 const {listRadarTasks}=await import("../src/core-i7.ts");
 const tasks=listRadarTasks();
 assert.equal(tasks.length,70);
 const counts=[1,2,3,4].map(pool=>tasks.filter(task=>task.pool===pool).length);
 assert.ok(counts.every(count=>count>=17&&count<=18));
 assert.equal(tasks.filter(task=>task.kind==="ip").length,35);
 assert.equal(tasks.filter(task=>task.kind==="dns").length,35);
});

test("each core maps five IP and five DNS radars into six logical storage buckets",async()=>{
 const {getRadarStoreId}=await import("../src/core-i7.ts");
 for(let core=1;core<=7;core++){
  assert.deepEqual([1,2,3,4,5].map(i=>getRadarStoreId("ip",i)),[1,2,3,1,2]);
  assert.deepEqual([1,2,3,4,5].map(i=>getRadarStoreId("dns",i)),[4,5,6,4,5]);
 }
});

test("two optimizer passes separate performance from quality scoring",async()=>{
 const {rankCandidatesByPerformance,rankCandidatesByQuality,rankCandidatesDual}=await import("../src/core-i7.ts");
 const items=[
  {value:"fast",evidence:{latencyMs:80,successRate:0.90,freshnessSeconds:60,sampleCount:20}},
  {value:"stable",evidence:{latencyMs:250,successRate:1,freshnessSeconds:5,sampleCount:40}}
 ];
 assert.equal(rankCandidatesByPerformance(items)[0].value,"fast");
 assert.equal(rankCandidatesByQuality(items)[0].value,"stable");
 assert.equal(rankCandidatesDual(items).length,2);
});
