export interface TrojanRequest { passwordHash:string; hostname:string; port:number; payload:Uint8Array; }
export function parseTrojanRequest(input:Uint8Array):TrojanRequest {
 if(input.byteLength<64)throw new Error("TROJAN_HEADER_TOO_SHORT");
 const decoder=new TextDecoder("ascii",{fatal:true});
 const passwordHash=decoder.decode(input.subarray(0,56)).toLowerCase();
 if(!/^[0-9a-f]{56}$/.test(passwordHash)||input[56]!==13||input[57]!==10)throw new Error("TROJAN_AUTH_HEADER_INVALID");
 let offset=58;
 if(input[offset++]!==1)throw new Error("TROJAN_COMMAND_UNSUPPORTED");
 const type=input[offset++];
 let hostname="";
 if(type===1){if(input.length<offset+4)throw new Error("TROJAN_IPV4_INCOMPLETE");hostname=[...input.subarray(offset,offset+4)].join(".");offset+=4;}
 else if(type===3){if(input.length<offset+1)throw new Error("TROJAN_DOMAIN_INCOMPLETE");const n=input[offset++];if(!n||input.length<offset+n)throw new Error("TROJAN_DOMAIN_INCOMPLETE");hostname=new TextDecoder("utf-8",{fatal:true}).decode(input.subarray(offset,offset+n));offset+=n;}
 else if(type===4){if(input.length<offset+16)throw new Error("TROJAN_IPV6_INCOMPLETE");const groups=[];for(let i=0;i<16;i+=2)groups.push(((input[offset+i]<<8)|input[offset+i+1]).toString(16));hostname=groups.join(":");offset+=16;}
 else throw new Error("TROJAN_ADDRESS_TYPE_UNSUPPORTED");
 if(input.length<offset+4)throw new Error("TROJAN_PORT_INCOMPLETE");
 const port=(input[offset++]<<8)|input[offset++];
 if(input[offset++]!==13||input[offset++]!==10)throw new Error("TROJAN_HEADER_TERMINATOR_INVALID");
 hostname=hostname.trim().toLowerCase();
 if(!hostname||hostname.length>253||/[\s/?#@]/.test(hostname)||port<1||port>65535)throw new Error("TROJAN_DESTINATION_INVALID");
 return {passwordHash,hostname,port,payload:input.subarray(offset)};
}
