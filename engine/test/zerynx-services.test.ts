import test from "node:test";
import assert from "node:assert/strict";
import {
 validateProfile, encodeSubscriptionBase64, decodeSubscriptionBase64, toSingBox, toClashProxy,
 activateOnFirstConnection, addUsage, resetQuota, quotaState, scoreRadarSample, rankRadarSamples,
 chooseFailover, summarizeWorkerMetrics, createBackupEnvelope, validateBackupEnvelope, buildTelegramBotStartLink
} from "../src/zerynx-services.ts";

const vless={id:"p1",name:"Edge DE",protocol:"vless",transport:"websocket",server:"edge.example.com",port:443,uuid:"123e4567-e89b-12d3-a456-426614174000",tls:true,sni:"edge.example.com",path:"/ws",enabled:true};
test("subscription profile validation and supported exports",()=>{
 assert.equal(validateProfile(vless).server,"edge.example.com");
 assert.equal((toSingBox(vless).type),"vless");
 assert.equal((toClashProxy(vless).type),"vless");
 assert.throws(()=>toSingBox({...vless,protocol:"vmess"}),/TRANSPORT_NOT_IMPLEMENTED/);
 assert.throws(()=>validateProfile({...vless,port:70000}),/PROFILE_INVALID_PORT/);
});
test("Shadowsocks AES-256-GCM profiles export to Clash and Sing-box",()=>{
 const profile={id:"ss1",name:"ZERYNX SS DE",protocol:"shadowsocks",transport:"websocket",server:"edge.example.com",port:443,password:"0123456789abcdef0123456789abcdef",method:"aes-256-gcm",tls:true,sni:"edge.example.com",path:"/api/v1/shadowsocks/token/de-balanced",enabled:true};
 assert.equal((toSingBox(profile).type),"shadowsocks");
 assert.equal((toClashProxy(profile).type),"ss");
 assert.equal((toClashProxy(profile).cipher),"aes-256-gcm");
 assert.throws(()=>validateProfile({...profile,method:"chacha20-poly1305"}),/SHADOWSOCKS_AES_256_GCM_REQUIRED/);
});
test("Base64 round trip preserves Persian UTF-8",()=>{
 const value="اشتراک زرینیکس 🌐";
 assert.equal(decodeSubscriptionBase64(encodeSubscriptionBase64(value)),value);
});
test("first connection starts validity only once",()=>{
 const q={quotaBytes:1000,usedBytes:0,expiresAt:null,startsOnFirstConnection:true,validityMs:86400000,firstConnectedAt:null,maxDevices:2};
 const started=activateOnFirstConnection(q,1000);
 assert.equal(started.expiresAt,86401000);
 assert.equal(activateOnFirstConnection(started,2000).expiresAt,86401000);
 assert.equal(quotaState(q,1000),"not_started");
});
test("usage cannot exceed quota and reset is deterministic",()=>{
 const q={quotaBytes:100,usedBytes:10,expiresAt:5000,startsOnFirstConnection:false,validityMs:1000,firstConnectedAt:100,maxDevices:1};
 assert.equal(addUsage(q,20).usedBytes,30);
 assert.throws(()=>addUsage(q,91),/QUOTA_EXCEEDED/);
 assert.equal(resetQuota(q,9000).usedBytes,0);
});
test("radar scoring excludes stale, quarantined and failed TLS samples",()=>{
 const base={id:"r1",kind:"clean_ip",address:"192.0.2.1",region:"DE",latencyMs:80,successRate:.99,checkedAt:900000,tlsOk:true};
 assert.ok(scoreRadarSample(base,900100)>0);
 assert.equal(scoreRadarSample({...base,quarantined:true},900100),0);
 assert.equal(scoreRadarSample({...base,tlsOk:false},900100),0);
 assert.equal(rankRadarSamples([{...base,checkedAt:1}],5_000_000).length,0);
});
test("failover chooses a healthy route and resets failures when active is healthy",()=>{
 const routes=[{id:"a",healthy:false,priority:1},{id:"b",healthy:true,priority:2},{id:"c",healthy:true,priority:3}];
 const changed=chooseFailover(routes,{activeId:"a",failures:1,switchedAt:null},500,2);
 assert.equal(changed.route?.id,"b");
 const pending=chooseFailover(routes,{activeId:"a",failures:0,switchedAt:null},450,2);
 assert.equal(pending.route,null);
 assert.equal(pending.state.failures,1);
 const stable=chooseFailover([{id:"b",healthy:true,priority:2}],changed.state,600);
 assert.equal(stable.state.failures,0);
});
test("worker metrics ignore stale and malformed samples",()=>{
 const result=summarizeWorkerMetrics([
  {worker:"w1",requests:100,errors:2,cpuMs:50,bytesIn:10,bytesOut:20,sampledAt:599_900},
  {worker:"w2",requests:9,errors:1,cpuMs:5,bytesIn:1,bytesOut:1,sampledAt:1}
 ],600_000);
 assert.equal(result.workersReporting,1);
 assert.equal(result.errorRate,.02);
 assert.equal(result.staleWorkers,1);
});
test("backup schema is checked before restore",()=>{
 const backup=createBackupEnvelope({users:[]},new Date("2026-01-01T00:00:00Z"));
 assert.deepEqual(validateBackupEnvelope(backup).payload,{users:[]});
 assert.throws(()=>validateBackupEnvelope({schema:"v0"}),/BACKUP_SCHEMA_MISMATCH/);
});
test("Telegram bot start link rejects non-HTTPS targets",()=>{
 assert.match(buildTelegramBotStartLink("@my_test_bot","https://proxy.example.com/"),/^https:\/\/t\.me\//);
 assert.throws(()=>buildTelegramBotStartLink("my_test_bot","http://proxy.example.com"),/HTTPS_PAYLOAD_URL_REQUIRED/);
});
