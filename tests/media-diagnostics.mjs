import assert from 'node:assert/strict';
import {inspectMediaResponse} from '../src/lib/media-diagnostics.js';
import {mediaSourceConstructor,mediaTypeSupported} from '../src/lib/media-source.js';
const managed={isTypeSupported:type=>type.includes('avc1')};
assert.equal(mediaSourceConstructor({ManagedMediaSource:managed}),managed);
assert.equal(mediaTypeSupported('video/mp4; codecs="avc1"',{ManagedMediaSource:managed}),true);
assert.equal(mediaTypeSupported('video/mp4; codecs="hvc1"',{ManagedMediaSource:managed}),false);
assert.equal(mediaSourceConstructor({}),null);
const original=globalThis.fetch;
try{
 let cancelled=false;
 globalThis.fetch=async(_src,opts)=>{
  assert.equal(opts.headers.Range,'bytes=0-1023');
  return new Response(new ReadableStream({start(c){c.enqueue(Buffer.from('000000186674797069736f6d','hex'));},cancel(){cancelled=true;}}),{status:206,headers:{'content-type':'video/mp4'}});
 };
 assert.equal((await inspectMediaResponse('/media')).media,true);assert.ok(cancelled);
 globalThis.fetch=async()=>Response.json({error:{details:{code:'upstream-status',status:412}}},{status:502});
 const auth=await inspectMediaResponse('/media');assert.equal(auth.media,false);assert.match(auth.reason,/412/);assert.equal(auth.refreshFirst,true);
 globalThis.fetch=async()=>new Response('<html>error</html>',{headers:{'content-type':'text/html'}});
 assert.equal((await inspectMediaResponse('/media')).media,false);
 console.log('PASS: ManagedMediaSource capability selection; media/error response diagnosis; bounded read cancellation.');
}finally{globalThis.fetch=original;}
