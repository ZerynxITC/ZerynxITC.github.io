import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import WebSocket from "ws";

const base=process.env.WORKER_BASE_URL,accountId=process.env.CF_ACCOUNT_ID,apiToken=process.env.CF_API_TOKEN;
if(!base||!accountId||!apiToken)throw new Error("Missing Trojan smoke-test environment");
const wrangler=await readFile("wrangler.toml","utf8");
const databaseId=wrangler.match(/database_id\s*=\s*"([^"]+)"/)?.[1];
if(!databaseId)throw new Error("D1 database ID missing");
async function d1(sql,params=[]){
 const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+accountId+"/d1/database/"+databaseId+"/query",{method:"POST",headers:{authorization:"Bearer "+apiToken,"content-type":"application/json"},body:JSON.stringify({sql,params:params.map(String)})});
 const d=await r.json();if(!r.ok||!d.success||d.result?.[0]?.success===false)throw new Error("D1 query failed: "+JSON.stringify(d.errors||d.result?.[0]?.error));
 return d.result?.[0]?.results||[];
}
const now=new Date(),expiry=new Date(now.getTime()+86400000).toISOString();
const limits={DE:5,GB:5,US:10,TR:20},quotas={DE:500*1024**3,GB:50*1024**3,US:30*1024**3,TR:15*1024**3};
const counts=await d1("SELECT server_code,COUNT(*) AS n FROM subscriptions WHERE status='active' AND expires_at>? AND (quota_bytes IS NULL OR used_bytes<quota_bytes) GROUP BY server_code",[now.toISOString()]);
const used=Object.fromEntries(counts.map(x=>[x.server_code,Number(x.n)]));
const code=Object.keys(limits).find(k=>(used[k]||0)<limits[k]);if(!code)throw new Error("No free server slot for Trojan smoke test");
const id=randomUUID(),userId=randomUUID(),uuid=randomUUID(),tokenHash=createHash("sha256").update(randomUUID()).digest("hex"),trojanHash=createHash("sha224").update(uuid).digest("hex");
let seeded=false;
try{
 await d1("INSERT INTO subscriptions (id,user_id,token_hash,status,expires_at,quota_bytes,used_bytes,country_code,server_code) VALUES (?,?,?,'active',?,?,0,?,?)",[id,userId,tokenHash,expiry,quotas[code],code==="DE"?"DE":"GB",code]);
 seeded=true;
 await d1("INSERT INTO client_credentials (id,subscription_id,uuid_hash,trojan_hash) VALUES (?,?,?,?)",[randomUUID(),id,createHash("sha256").update(uuid).digest("hex"),trojanHash]);
 const domain=Buffer.from("tcpbin.com"),port=4242;\n const prefix=Buffer.from("ZERYNX-TROJAN-E2E:"+randomUUID()+":");\n const payload=Buffer.concat([prefix,Buffer.from("x".repeat(4096-prefix.length-1)+"\\n")]);
 const head=Buffer.from([...Buffer.from(trojanHash,"ascii"),13,10,1,3,domain.length,...domain,port>>8,port&255,13,10]);
 const socketUrl=base.replace(/^https:/,"wss:").replace(/\/+$/,"")+"/api/v1/trojan/"+code.toLowerCase()+"-balanced";
 const echoed=await new Promise((resolve,reject)=>{
  const ws=new WebSocket(socketUrl,{headers:{"User-Agent":"ZERYNX-Trojan-Smoke/1.0"}});ws.binaryType="arraybuffer";
  let received=Buffer.alloc(0);const timer=setTimeout(()=>{try{ws.close()}catch{}reject(new Error("Trojan TCP tunnel timed out"))},20000);
  ws.addEventListener("open",()=>ws.send(Buffer.concat([head,payload])));
  ws.addEventListener("message",event=>{const b=event.data instanceof ArrayBuffer?Buffer.from(event.data):Buffer.from(event.data);received=Buffer.concat([received,b]);if(received.length>=payload.length){clearTimeout(timer);ws.close();resolve(received.subarray(0,payload.length));}});
  ws.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("Trojan WebSocket transport failed"));});
  ws.addEventListener("close",()=>{if(received.length<payload.length){clearTimeout(timer);reject(new Error("Trojan tunnel closed before echo completed: "+received.length));}});
 });
 assert.deepEqual(echoed,payload,"Trojan TCP echo must preserve the exact payload");
 console.log(JSON.stringify({test:"Trojan WebSocket/TCP end-to-end",server:code,payload_bytes:payload.length,transport:"trojan-ws-tls",auth:"sha224"}));
}finally{
 if(seeded){await d1("DELETE FROM usage_events WHERE subscription_id=?",[id]).catch(()=>[]);await d1("DELETE FROM client_credentials WHERE subscription_id=?",[id]).catch(()=>[]);await d1("DELETE FROM audit_events WHERE subject_id=?",[id]).catch(()=>[]);await d1("DELETE FROM subscriptions WHERE id=?",[id]).catch(()=>[]);}
}
