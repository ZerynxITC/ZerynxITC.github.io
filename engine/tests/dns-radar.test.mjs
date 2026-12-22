import test from "node:test";
import assert from "node:assert/strict";
import { buildDnsAQuery, parseDnsAResponse, DNS_RADAR_PROVIDERS } from "../src/dns-radar.ts";

function responsePacket(id) {
  const q=[7,101,120,97,109,112,108,101,3,99,111,109,0,0,1,0,1];
  const a=[0xc0,0x0c,0,1,0,1,0,0,0,60,0,4,93,184,216,34];
  const bytes=new Uint8Array(12+q.length+a.length);
  const view=new DataView(bytes.buffer);
  view.setUint16(0,id);view.setUint16(2,0x8180);view.setUint16(4,1);view.setUint16(6,1);
  bytes.set(q,12);bytes.set(a,12+q.length);
  return bytes;
}

test("DNS radar emits a valid RFC 8484 A query",()=>{
  const query=buildDnsAQuery("example.com",0x1234);
  const view=new DataView(query.buffer);
  assert.equal(view.getUint16(0),0x1234);
  assert.equal(view.getUint16(2),0x0100);
  assert.equal(view.getUint16(4),1);
  assert.equal(query.length,29);
});

test("DNS radar parser handles compressed answer names and extracts IPv4",()=>{
  assert.deepEqual(parseDnsAResponse(responsePacket(0x1234),0x1234),["93.184.216.34"]);
});

test("DNS radar rejects malformed or mismatched DNS packets",()=>{
  assert.throws(()=>parseDnsAResponse(new Uint8Array(3)),/DNS_RESPONSE_TOO_SHORT/);
  assert.throws(()=>parseDnsAResponse(responsePacket(1),2),/DNS_TRANSACTION_ID_MISMATCH/);
});

test("DNS radar uses five independent reputable DoH endpoints",()=>{
  assert.equal(DNS_RADAR_PROVIDERS.length,5);
  assert.deepEqual(DNS_RADAR_PROVIDERS.map(x=>x.name),["cloudflare","google","quad9","adguard","opendns"]);
});

test("five radar indexes rotate across all five trusted DNS providers",async()=>{
 const {getRadarProviderNames,DNS_RADAR_PROVIDERS}=await import("../src/dns-radar.ts");
 const names=new Set();
 for(let index=1;index<=5;index++){
  const selected=getRadarProviderNames(1,index);
  assert.equal(selected.length,2);
  for(const name of selected)names.add(name);
 }
 assert.deepEqual([...names].sort(),DNS_RADAR_PROVIDERS.map(p=>p.name).sort());
});
