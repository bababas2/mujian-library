import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const dataDir=await mkdtemp(path.join(tmpdir(),'netdisk-quality-'));
process.env.DATA_DIR=dataDir;process.env.QUARK_COOKIE='fixture=yes';process.env.ADMIN_PASSWORD='fixture-only-password';
dns.lookup=async()=>[{address:'8.8.8.8',family:4}];syncBuiltinESMExports();
let highStatus=403,missingHigh=false,lowProbes=0;
globalThis.fetch=async(input)=>{
 const url=new URL(input);
 if(url.pathname.endsWith('/sharepage/token'))return Response.json({code:0,data:{stoken:'test'}});
 if(url.pathname.endsWith('/sharepage/detail'))return Response.json({code:0,data:{list:[{fid:'film',file_name:'film.mp4',size:6003045871}]}});
 if(url.pathname.endsWith('/v2/play'))return Response.json({code:0,data:{video_list:[
  ...(!missingHigh?[{resolution:'4k',video_info:{url:'https://fixture.quark.cn/4k',width:3840,height:2160,format:'mp4'}}]:[]),
  {resolution:'super',video_info:{url:'https://fixture.quark.cn/810',width:1440,height:810,format:'mp4'}},
 ]}});
 if(url.pathname==='/4k')return new Response('unavailable',{status:highStatus});
 if(url.pathname==='/810'){lowProbes++;return new Response(Buffer.from('000000186674797069736f6d','hex'),{status:206,headers:{'Content-Type':'video/mp4'}});}
 throw Error('Unexpected request: fixed quality must never fall back to download');
};
try{
 const {resolveNetdisk}=await import('../server/routes/netdisk.js');
 const lookup=(quality='')=>resolveNetdisk('https://pan.quark.cn/s/fixed',undefined,'',quality,{freshStream:true});
 const fixed=await lookup('4k');
 assert.equal(fixed.streamUrl,null);assert.equal(fixed.currentKey,'4k');assert.equal(lowProbes,0);assert.match(fixed.playError,/已保留画质/);assert.equal(fixed.qualities.length,2);
 const auto=await lookup();assert.equal(auto.currentKey,'super');assert.equal(lowProbes,1);
 highStatus=503;const transient=await lookup('4k');assert.equal(transient.currentKey,'4k');assert.ok(transient.streamUrl);assert.equal(lowProbes,1);
 missingHigh=true;const missing=await lookup('4k');assert.equal(missing.streamUrl,null);assert.match(missing.playError,/所选画质暂不可用/);assert.equal(lowProbes,1);
 console.log('PASS: fixed 4K never probes lower quality or falls back to original; auto may downgrade; missing and transient 4K keep user intent.');
}finally{await rm(dataDir,{recursive:true,force:true});}
