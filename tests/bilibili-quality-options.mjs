import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const dir=await mkdtemp(path.join(tmpdir(),'bilibili-options-'));
process.env.DATA_DIR=dir;process.env.BILIBILI_COOKIE='fixture-only-cookie';process.env.ADMIN_PASSWORD='fixture-only-password';
globalThis.fetch=async(input)=>{
 const url=new URL(input);
 if(url.hostname==='fixture.bilivideo.com')return new Response('fixture',{status:206});
 assert.equal(url.hostname,'api.bilibili.com');
 if(url.pathname.endsWith('/view'))return Response.json({data:{pages:[{cid:1,duration:100}]}});
 if(url.searchParams.get('fnval')==='1')return Response.json({data:{quality:64,accept_quality:[64],accept_description:['720P'],durl:[{url:'https://fixture.bilivideo.com/720.mp4'}]}});
 if(url.searchParams.get('bvid')==='BV1aa411c7mD')return Response.json({data:{}});
 return Response.json({data:{accept_quality:[120,80],accept_description:['4K','1080P'],dash:{video:[{id:120,base_url:'https://fixture.bilivideo.com/4k',codecs:'avc1.640033'},{id:80,base_url:'https://fixture.bilivideo.com/1080',codecs:'avc1.640032'}],audio:[{base_url:'https://fixture.bilivideo.com/audio',codecs:'mp4a.40.2'}]}}});
};
const {default:router}=await import('../server/routes/lookup.js');
const app=express();app.use(router);app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const lookup=bvid=>new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port:server.address().port,path:'/bilibili?qn=m80&url='+encodeURIComponent('https://www.bilibili.com/video/'+bvid+'/')},res=>{let data='';res.on('data',b=>data+=b);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(data)}));}).on('error',reject));
try{
 const good=await lookup('BV1GJ411x7h7');assert.equal(good.status,200);assert.equal(good.data.currentKey,'m64');assert.deepEqual(good.data.qualities.map(q=>q.key),['m64','d120','d80']);
 const missing=await lookup('BV1aa411c7mD');assert.equal(missing.status,200);assert.match(missing.data.qualityNotice,/DASH/);assert.equal(missing.data.currentKey,'m64');
 console.log('PASS: 720P MP4 fallback retains real DASH 1080P/4K options; unavailable DASH returns notice without crashing.');
}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});}
