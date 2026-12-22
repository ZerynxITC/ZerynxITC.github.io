/**
 * Shadowsocks AEAD (aes-256-gcm) primitives for the Cloudflare WebSocket data plane.
 * Implements the legacy SIP004 stream format: EVP_BytesToKey(MD5), HKDF-SHA1
 * subkey derivation, encrypted 2-byte chunk lengths and authenticated payloads.
 */
const te = new TextEncoder();
const INFO = te.encode("ss-subkey");
const SALT_BYTES = 32;
const TAG_BYTES = 16;
const MAX_CHUNK = 0x3fff;

function rotl(x: number, n: number): number { return (x << n) | (x >>> (32 - n)); }
const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
const MD5_S = [7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];

function md5(input: Uint8Array): Uint8Array {
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength); data.set(input); data[input.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);
  let a0=0x67452301, b0=0xefcdab89, c0=0x98badcfe, d0=0x10325476;
  for(let off=0;off<paddedLength;off+=64){
    const m=new Uint32Array(16); for(let j=0;j<16;j++)m[j]=view.getUint32(off+j*4,true);
    let a=a0,b=b0,c=c0,d=d0;
    for(let i=0;i<64;i++){
      let f:number,g:number,s:number;
      if(i<16){f=(b&c)|(~b&d);g=i;s=MD5_S[i%4];}
      else if(i<32){f=(d&b)|(~d&c);g=(5*i+1)%16;s=MD5_S[4+i%4];}
      else if(i<48){f=b^c^d;g=(3*i+5)%16;s=MD5_S[8+i%4];}
      else{f=c^(b|~d);g=(7*i)%16;s=MD5_S[12+i%4];}
      const next=d;d=c;c=b;b=(b+rotl((a+f+MD5_K[i]+m[g])>>>0,s))>>>0;a=next;
    }
    a0=(a0+a)>>>0;b0=(b0+b)>>>0;c0=(c0+c)>>>0;d0=(d0+d)>>>0;
  }
  const out=new Uint8Array(16),v=new DataView(out.buffer);
  v.setUint32(0,a0,true);v.setUint32(4,b0,true);v.setUint32(8,c0,true);v.setUint32(12,d0,true);return out;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;
  for(const p of parts){out.set(p,at);at+=p.length;}return out;
}
function incrementNonce(nonce: Uint8Array): void {
  for(let i=0;i<nonce.length;i++){nonce[i]=(nonce[i]+1)&255;if(nonce[i]!==0)break;}
}
export function deriveShadowsocksMasterKey(password: string): Uint8Array {
  if(typeof password!=="string"||password.length<1||password.length>256)throw new Error("INVALID_SHADOWSOCKS_PASSWORD");
  const pass=te.encode(password);let previous: Uint8Array=new Uint8Array(0);const blocks:Uint8Array[]=[];let size=0;
  while(size<32){previous=md5(concat(previous,pass));blocks.push(previous);size+=previous.length;}
  return concat(...blocks).subarray(0,32);
}
async function deriveSubkey(masterKey: Uint8Array,salt: Uint8Array): Promise<CryptoKey> {
  if(masterKey.length!==32||salt.length!==SALT_BYTES)throw new Error("INVALID_SHADOWSOCKS_KEY_MATERIAL");
  const key=await crypto.subtle.importKey("raw",masterKey,"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-1",salt,info:INFO},key,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
async function decryptChunk(key:CryptoKey,nonce:Uint8Array,ciphertext:Uint8Array):Promise<Uint8Array>{
  try{return new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce,tagLength:128},key,ciphertext));}
  catch{throw new Error("SHADOWSOCKS_AUTHENTICATION_FAILED");}
}
async function encryptChunk(key:CryptoKey,nonce:Uint8Array,plaintext:Uint8Array):Promise<Uint8Array>{
  return new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},key,plaintext));
}
function parseAddress(data:Uint8Array):{host:string;port:number;bytesRead:number}{
  if(data.length<1)throw new Error("SHADOWSOCKS_ADDRESS_TRUNCATED");
  let host:string,offset:number;
  if(data[0]===1){
    if(data.length<7)throw new Error("SHADOWSOCKS_ADDRESS_TRUNCATED");
    host=Array.from(data.subarray(1,5)).join(".");offset=5;
  }else if(data[0]===3){
    const n=data[1];if(!n||data.length<2+n+2)throw new Error("SHADOWSOCKS_ADDRESS_TRUNCATED");
    host=new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(2,2+n));offset=2+n;
    if(host.length>253||! /^[a-z0-9.-]+$/i.test(host))throw new Error("SHADOWSOCKS_INVALID_DOMAIN");
  }else if(data[0]===4){
    if(data.length<19)throw new Error("SHADOWSOCKS_ADDRESS_TRUNCATED");
    const groups=[];for(let i=1;i<17;i+=2)groups.push(((data[i]<<8)|data[i+1]).toString(16));
    host=groups.join(":");offset=17;
  }else throw new Error("SHADOWSOCKS_ADDRESS_TYPE_UNSUPPORTED");
  const port=(data[offset]<<8)|data[offset+1];
  if(!port)throw new Error("SHADOWSOCKS_INVALID_PORT");
  return {host,port,bytesRead:offset+2};
}

export interface ShadowsocksRequest { hostname:string;port:number;payload:Uint8Array; }
export class ShadowsocksAeadStream {
  private readonly masterKey:Uint8Array;
  private salt:Uint8Array|null=null;
  private decryptKey:CryptoKey|null=null;
  private encryptKey:CryptoKey|null=null;
  private encryptSalt:Uint8Array|null=null;
  private saltSent=false;
  private pendingLength:number|null=null;
  private pendingHeader: Uint8Array=new Uint8Array(0);
  private decryptNonce=new Uint8Array(12);
  private encryptNonce=new Uint8Array(12);
  private buffer: Uint8Array=new Uint8Array(0);
  private headerDone=false;
  private closed=false;
  constructor(password:string){this.masterKey=deriveShadowsocksMasterKey(password);}
  async push(input:Uint8Array):Promise<ShadowsocksRequest|null>{
    if(this.closed)throw new Error("SHADOWSOCKS_STREAM_CLOSED");
    if(input.length>4*1024*1024)throw new Error("SHADOWSOCKS_FRAME_TOO_LARGE");
    this.buffer=concat(this.buffer,input);
    if(!this.salt){
      if(this.buffer.length<SALT_BYTES)return null;
      this.salt=this.buffer.slice(0,SALT_BYTES);this.buffer=this.buffer.slice(SALT_BYTES);
      this.decryptKey=await deriveSubkey(this.masterKey,this.salt);
      this.encryptSalt=crypto.getRandomValues(new Uint8Array(SALT_BYTES));
      this.encryptKey=await deriveSubkey(this.masterKey,this.encryptSalt);
    }
    const plaintext:Uint8Array[]=[];
    while(true){
      if(this.pendingLength===null){
        if(this.buffer.length<2+TAG_BYTES)break;
        const encryptedLength=this.buffer.slice(0,2+TAG_BYTES);
        const lengthBytes=await decryptChunk(this.decryptKey!,this.decryptNonce,encryptedLength);
        incrementNonce(this.decryptNonce);
        const length=(lengthBytes[0]<<8)|lengthBytes[1];
        if(length<1||length>MAX_CHUNK)throw new Error("SHADOWSOCKS_INVALID_CHUNK_LENGTH");
        this.pendingLength=length;
        this.buffer=this.buffer.slice(2+TAG_BYTES);
      }
      const needed=this.pendingLength+TAG_BYTES;
      if(this.buffer.length<needed)break;
      const encrypted=this.buffer.slice(0,needed);
      const chunk=await decryptChunk(this.decryptKey!,this.decryptNonce,encrypted);
      incrementNonce(this.decryptNonce);
      this.buffer=this.buffer.slice(needed);
      this.pendingLength=null;
      plaintext.push(chunk);
    }
    if(!this.headerDone){
      if(!plaintext.length)return null;
      this.pendingHeader=concat(this.pendingHeader,...plaintext);
      let address:{host:string;port:number;bytesRead:number};
      try{address=parseAddress(this.pendingHeader);}catch(error){if(error instanceof Error&&error.message==="SHADOWSOCKS_ADDRESS_TRUNCATED")return null;throw error;}
      this.headerDone=true;
      const payload=this.pendingHeader.slice(address.bytesRead);this.pendingHeader=new Uint8Array(0);
      return {hostname:address.host,port:address.port,payload};
    }
    return {hostname:"",port:0,payload:concat(...plaintext)};
  }
  async encode(input:Uint8Array):Promise<Uint8Array>{
    if(this.closed||!this.encryptKey)throw new Error("SHADOWSOCKS_STREAM_NOT_READY");
    if(input.length===0)return new Uint8Array(0);
    const out:Uint8Array[]=[];
    if(!this.saltSent){out.push(this.encryptSalt!);this.saltSent=true;}
    for(let offset=0;offset<input.length;offset+=MAX_CHUNK){
      const chunk=input.subarray(offset,Math.min(input.length,offset+MAX_CHUNK));
      const len=new Uint8Array([(chunk.length>>>8)&255,chunk.length&255]);
      out.push(await encryptChunk(this.encryptKey,this.encryptNonce,len));incrementNonce(this.encryptNonce);
      out.push(await encryptChunk(this.encryptKey,this.encryptNonce,chunk));incrementNonce(this.encryptNonce);
    }
    return concat(...out);
  }
  close():void{this.closed=true;this.buffer=new Uint8Array(0);this.pendingHeader=new Uint8Array(0);this.masterKey.fill(0);this.decryptNonce.fill(0);this.encryptNonce.fill(0);}
}

/** Client-side SIP004 codec used by the independent config tester. */
export class ShadowsocksAeadClient {
  private readonly masterKey: Uint8Array;
  private encryptKey: CryptoKey | null = null;
  private decryptKey: CryptoKey | null = null;
  private encryptNonce = new Uint8Array(12);
  private decryptNonce = new Uint8Array(12);
  private inbound: Uint8Array = new Uint8Array(0);
  private pendingLength: number | null = null;
  private saltSeen = false;
  constructor(password: string) { this.masterKey = deriveShadowsocksMasterKey(password); }
  private async encryptChunks(input: Uint8Array): Promise<Uint8Array> {
    if (!this.encryptKey) throw new Error("SHADOWSOCKS_CLIENT_NOT_INITIALIZED");
    const out: Uint8Array[] = [];
    for (let offset=0; offset<input.length; offset+=MAX_CHUNK) {
      const chunk=input.subarray(offset,Math.min(input.length,offset+MAX_CHUNK));
      const len=new Uint8Array([(chunk.length>>>8)&255,chunk.length&255]);
      out.push(await encryptChunk(this.encryptKey,this.encryptNonce,len));incrementNonce(this.encryptNonce);
      out.push(await encryptChunk(this.encryptKey,this.encryptNonce,chunk));incrementNonce(this.encryptNonce);
    }
    return concat(...out);
  }
  async encodeRequest(host: string, port: number, payload: Uint8Array): Promise<Uint8Array> {
    if (this.encryptKey) throw new Error("SHADOWSOCKS_CLIENT_REQUEST_ALREADY_STARTED");
    const hostname=host.trim().toLowerCase();
    if (!hostname || hostname.length>253 || !/^[a-z0-9.-]+$/.test(hostname) || !Number.isInteger(port) || port<1 || port>65535) throw new Error("SHADOWSOCKS_CLIENT_DESTINATION_INVALID");
    const domain=te.encode(hostname);
    const address=concat(new Uint8Array([3,domain.length]),domain,new Uint8Array([(port>>>8)&255,port&255]),payload);
    const salt=crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    this.encryptKey=await deriveSubkey(this.masterKey,salt);
    return concat(salt,await this.encryptChunks(address));
  }
  async encode(input: Uint8Array): Promise<Uint8Array> { return this.encryptChunks(input); }
  async decodeResponse(input: Uint8Array): Promise<Uint8Array> {
    this.inbound=concat(this.inbound,input);
    if(!this.saltSeen){
      if(this.inbound.length<SALT_BYTES)return new Uint8Array(0);
      const salt=this.inbound.slice(0,SALT_BYTES);this.inbound=this.inbound.slice(SALT_BYTES);
      this.decryptKey=await deriveSubkey(this.masterKey,salt);this.saltSeen=true;
    }
    const chunks:Uint8Array[]=[];
    while(true){
      if(this.pendingLength===null){
        if(this.inbound.length<2+TAG_BYTES)break;
        const lengthBytes=await decryptChunk(this.decryptKey!,this.decryptNonce,this.inbound.slice(0,2+TAG_BYTES));
        incrementNonce(this.decryptNonce);this.inbound=this.inbound.slice(2+TAG_BYTES);
        const length=(lengthBytes[0]<<8)|lengthBytes[1];
        if(length<1||length>MAX_CHUNK)throw new Error("SHADOWSOCKS_INVALID_CHUNK_LENGTH");
        this.pendingLength=length;
      }
      const needed=this.pendingLength+TAG_BYTES;
      if(this.inbound.length<needed)break;
      chunks.push(await decryptChunk(this.decryptKey!,this.decryptNonce,this.inbound.slice(0,needed)));
      incrementNonce(this.decryptNonce);this.inbound=this.inbound.slice(needed);this.pendingLength=null;
    }
    return concat(...chunks);
  }
  close(): void { this.masterKey.fill(0);this.encryptNonce.fill(0);this.decryptNonce.fill(0);this.inbound=new Uint8Array(0); }
}
