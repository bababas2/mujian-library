import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const data=await mkdtemp(path.join(tmpdir(),'quark-auth-'));
process.env.DATA_DIR=data;process.env.QUARK_COOKIE='fixture=yes';
dns.lookup=async()=>[{address:'8.8.8.8',family:4}];syncBuiltinESMExports();
let counter=0,probes=0;
globalThis.fetch=async(input,opts)=>{
 const url=new URL(input);
 if(url.pathname.endsWith('/sharepage/token'))return Response.json({code:0,data:{stoken:'test'}});
 if(url.pathname.endsWith('/sharepage/detail'))return Response.json({code:0,data:{list:[{fid:'film',file_name:'Kill.Bill.HEVC.mkv',size:82128677617}]}});
 if(url.pathname.endsWith('/v2/play')){
  counter++;
  return Response.json({code:0,data:{video_list:[{resolution:'4k',trans_status:'success',video_info:{url:'https://fixture.quark.cn/video'+counter,width:3840,height:2160,format:'mp4'}}]}},{headers:{'Set-Cookie':'Video-Auth=play'+counter+'; Path=/; Secure'}});
 }
 if(url.hostname==='fixture.quark.cn'){
  probes++;
  if(!opts.headers.Cookie.includes('Video-Auth=play'+counter))return new Response('unauthorized',{status:412});
  return new Response(Buffer.from('000000186674797069736f6d','hex'),{status:206,headers:{'Content-Type':'video/mp4'}});
 }
 throw Error('unexpected request');
};
try{
 const {resolveNetdisk}=await import('../server/routes/netdisk.js');
 const {verifyStreamToken,getStreamTicket}=await import('../server/stream.js');
 const resolve=()=>resolveNetdisk('https://pan.quark.cn/s/auth',undefined,'','4k',{freshStream:true});
 const first=await resolve();
 assert.equal(first.currentKey,'4k');assert.equal(first.hls,false);assert.equal(first.playError,null);
 const ticketOf=v=>getStreamTicket(verifyStreamToken(new URL(v.streamUrl,'http://localhost').searchParams.get('token')).tid);
 const old=ticketOf(first);assert.match(old.cookie,/Video-Auth=play1/);
 const second=await resolve();assert.match(ticketOf(second).cookie,/Video-Auth=play2/);
 assert.match(old.cookie,/Video-Auth=play1/);assert.equal(probes,2);
 console.log('PASS: response Video-Auth used for probe and signed ticket; refreshed streams rotate auth without altering earlier ticket.');
}finally{await rm(data,{recursive:true,force:true});}
