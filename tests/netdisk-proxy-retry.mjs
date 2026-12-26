import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns/promises';
import {syncBuiltinESMExports} from 'node:module';
import express from 'express';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const dataDir=await mkdtemp(path.join(tmpdir(),'proxy-retry-'));
process.env.DATA_DIR=dataDir;process.env.QUARK_COOKIE='fixture=yes';process.env.ADMIN_PASSWORD='fixture-only-password';
dns.lookup=async()=>[{address:'8.8.8.8',family:4}];syncBuiltinESMExports();
let calls=0,alwaysBroken=false,mode='normal';
const originalTimeout=globalThis.setTimeout;
globalThis.setTimeout=(callback,delay,...args)=>originalTimeout(callback,['stall','partial'].includes(mode)&&delay===20000?40:delay,...args);
globalThis.fetch=async(url,options)=>{
 calls++;assert.equal(options.headers.Range,'bytes=1048576-1114111');
 if(mode==='ignored')return new Response('whole file',{status:200});
 if(mode==='wrong-offset')return new Response('media',{status:206,headers:{'Content-Range':'bytes 0-4/6003045871'}});
 if(mode==='partial')return new Response(new ReadableStream({start(controller){controller.enqueue(Buffer.from('ab'));}}),{status:206,headers:{'Content-Range':'bytes 1048576-1048580/6003045871','Content-Length':'5'}});
 if(mode==='stall')return new Response(new ReadableStream({}),{status:206,headers:{'Content-Range':'bytes 1048576-1048580/6003045871'}});
 return calls%2===1||alwaysBroken?new Response('busy',{status:503}):new Response('media',{status:206,headers:{'Content-Range':'bytes 1048576-1048580/6003045871'}});
};
const {signStreamUrl}=await import('../server/stream.js');
const {default:router}=await import('../server/routes/proxy.js');
const app=express();app.use('/api/proxy',router);app.use((err,req,res,next)=>res.status(err.status||500).json({error:{message:err.message,details:err.details}}));
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const token=signStreamUrl('https://fixture.quark.cn/media',{provider:'quark'});
const request=()=>new Promise((resolve,reject)=>{http.get({host:'127.0.0.1',port:server.address().port,path:'/api/proxy/stream?token='+encodeURIComponent(token),headers:{Range:'bytes=1048576-1114111'}},res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,body}));res.on('aborted',()=>resolve({status:res.statusCode,body,aborted:true}));}).on('error',reject);});
try{
 const success=await request();assert.equal(success.status,206);assert.equal(success.body,'media');assert.equal(calls,2);
 alwaysBroken=true;calls=0;const failure=await request();assert.equal(failure.status,502);assert.equal(JSON.parse(failure.body).error.details.status,503);assert.equal(calls,2);
 for(const badRange of ['ignored','wrong-offset']){
  mode=badRange;
  const response=await request();
  assert.equal(response.status,502);
  assert.equal(JSON.parse(response.body).error.details.code,'upstream-range-mismatch');
 }
 mode='stall';
 const stalled=await request();
 assert.equal(stalled.status,504);
 assert.equal(JSON.parse(stalled.body).error.details.code,'upstream-read-timeout');
 mode='partial';calls=0;
 const partial=await request();
 assert.equal(partial.status,206);
 assert.equal(partial.body,'ab');
 assert.equal(partial.aborted,true);
 assert.equal(calls,1);
 console.log('PASS: partially delivered responses close without replaying bytes.');
 console.log('PASS: ignored/mismatched ranges are rejected, and a stalled first read returns 504.');
 console.log('PASS: transient 503 retries identical Range once; persistent 503 stops after two requests.');
}finally{server.closeAllConnections();server.close();await rm(dataDir,{recursive:true,force:true});}
