import test from "node:test";
import assert from "node:assert/strict";
import { buildTrojanProbePacket, validateConfigUri, validateConfigFeed, parseProbeHostAllowlist } from "../src/config-probe.ts";
import { sha224Hex } from "../src/sha224.ts";

const engineHost="zerynx-coordinator.example.workers.dev";
const gatewayHost="zerynx-gateway-01.example.workers.dev";
const allowed=parseProbeHostAllowlist(JSON.stringify([gatewayHost]),engineHost);
const uuid="11111111-1111-4111-8111-111111111111";
const profiles=["balanced","low-latency","stable","mobile","compatibility","low-overhead","reconnect","fallback"];
function makeUri(protocol,profile){
 const path=encodeURIComponent("/api/v1/"+(protocol==="vless"?"connect":"trojan")+"/de-"+profile);
 const common="security=tls&sni="+gatewayHost+"&type=ws&host="+gatewayHost+"&path="+path;
 return protocol==="vless"
  ? "vless://"+uuid+"@104.16.0.1:443?encryption=none&"+common+"&fp=chrome&alpn=http%2F1.1#"+profile
  : "trojan://"+uuid+"@104.16.0.1:443?"+common+"#"+profile;
}

test("tester root and /health share a role-aware readiness response",async()=>{
 const env={PROBE_TOKEN:"probe-token-with-more-than-thirty-two-characters",ENGINE_BASE_URL:"https://"+engineHost};
 const tester=(await import("../src/config-probe.ts")).default;
 const root=await tester.fetch(new Request("https://tester.example/"),env);
 const health=await tester.fetch(new Request("https://tester.example/health"),env);
 assert.equal(root.status,200);assert.equal(health.status,200);
 assert.equal((await root.json()).role,"tester");
});

test("tester validates VLESS and Trojan URI path, host, and protocol",()=>{
 const vless=validateConfigUri(makeUri("vless","balanced"),engineHost,allowed);
 const trojan=validateConfigUri(makeUri("trojan","balanced"),engineHost,allowed);
 assert.equal(vless.protocol,"vless");
 assert.equal(trojan.protocol,"trojan");
 assert.equal(vless.profile_id,"de-balanced");
 assert.equal(trojan.profile_id,"de-balanced");
 assert.equal(vless.host,gatewayHost);
});

test("tester accepts an exact 8 VLESS + 8 Trojan subscription feed",()=>{
 const lines=[...profiles.map(p=>makeUri("vless",p)),...profiles.map(p=>makeUri("trojan",p))];
 const report=validateConfigFeed(btoa(lines.join("\n")),engineHost,allowed);
 assert.equal(report.count,16);
 assert.equal(report.vless_count,8);
 assert.equal(report.trojan_count,8);
});

test("tester validates Shadowsocks AEAD credentials and the complete 24-profile feed",()=>{
 const token="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
 const makeShadowsocks=profile=>{
  const path="/api/v1/shadowsocks/"+token+"/de-"+profile;
  const plugin=new URLSearchParams({plugin:"v2ray-plugin;tls;host="+gatewayHost+";path="+path});
  return "ss://"+btoa("aes-256-gcm:"+token)+"@104.16.0.1:443?"+plugin.toString()+"#"+profile;
 };
 const ss=validateConfigUri(makeShadowsocks("balanced"),engineHost,allowed);
 assert.equal(ss.protocol,"shadowsocks");
 assert.equal(ss.profile_id,"de-balanced");
 assert.equal(ss.uuid,token);
 const lines=[...profiles.map(p=>makeUri("vless",p)),...profiles.map(p=>makeUri("trojan",p)),...profiles.map(p=>makeShadowsocks(p))];
 const report=validateConfigFeed(btoa(lines.join("\n")),engineHost,allowed);
 assert.equal(report.count,24);
 assert.equal(report.vless_count,8);
 assert.equal(report.trojan_count,8);
 assert.equal(report.shadowsocks_count,8);
});
test("tester keeps backwards compatibility with an eight-profile VLESS feed",()=>{
 const lines=profiles.map(p=>makeUri("vless",p));
 const report=validateConfigFeed(btoa(lines.join("\n")),engineHost,allowed);
 assert.equal(report.count,8);
 assert.equal(report.trojan_count,0);
});

test("tester rejects unapproved edge hosts and unsupported path prefixes",()=>{
 const uri=makeUri("vless","balanced").replace(gatewayHost,"untrusted.workers.dev");
 assert.throws(()=>validateConfigUri(uri,engineHost,allowed),/INVALID_CONFIG_ENDPOINT/);
 const bad=makeUri("trojan","balanced").replace("%2Fapi%2Fv1%2Ftrojan%2F","%2Fapi%2Fv1%2Fconnect%2F");
 assert.throws(()=>validateConfigUri(bad,engineHost,allowed),/INVALID_CONFIG_PATH/);
});

test("Trojan probe packet uses SHA224 authentication and the CONNECT domain header",()=>{
 const packet=buildTrojanProbePacket(uuid,"example.com");
 const auth=new TextDecoder().decode(packet.slice(0,58));
 assert.equal(auth,sha224Hex(uuid)+"\r\n");
 assert.equal(packet[58],1);
 assert.equal(packet[59],3);
 assert.equal(packet[60],"example.com".length);
});


test("generated Trojan SHA224 credentials are validated and sent without double hashing",()=>{
 const credential=sha224Hex(uuid);
 const uri=makeUri("trojan","balanced").replace("trojan://"+uuid+"@","trojan://"+credential+"@");
 const profile=validateConfigUri(uri,engineHost,allowed);
 assert.equal(profile.protocol,"trojan");
 assert.equal(profile.uuid,credential);
 const packet=buildTrojanProbePacket(credential,"example.com");
 assert.equal(new TextDecoder().decode(packet.slice(0,58)),credential+String.fromCharCode(13,10));
 assert.throws(()=>buildTrojanProbePacket(credential.slice(1),"example.com"),/INVALID_PROBE_CREDENTIAL/);
});
