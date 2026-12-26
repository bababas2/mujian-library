import assert from 'node:assert/strict';
import { mp4Info } from '../server/mp4-info.js';

function box(type, ...parts) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((length, part) => length + part.length, 0));
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, ...parts]);
}

function track(codec, header, ...children) {
  const description = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(codec, Buffer.alloc(header), ...children));
  return box('trak', box('mdia', box('minf', box('stbl', description))));
}

function fixture(transfer) {
  const color = Buffer.from('nclx\0\u0009\0\0\0\0', 'binary');
  color.writeUInt16BE(transfer, 6);
  return Buffer.concat([
    box('ftyp', Buffer.from('isom')),
    box('moov', track('hvc1', 78, box('colr', color)), track('mp4a', 28), box('free', Buffer.alloc(8192))),
  ]);
}

assert.deepEqual(mp4Info(fixture(16).subarray(0, 4096)), { videoCodec: 'hvc1', dynamicRange: 'HDR（PQ）', audioCodec: 'mp4a' });
assert.equal(mp4Info(fixture(18)).dynamicRange, 'HDR（HLG）');
assert.equal(mp4Info(fixture(1)).dynamicRange, 'SDR');
assert.equal(mp4Info(fixture(2)).dynamicRange, undefined);
assert.deepEqual(mp4Info(box('mdat', Buffer.from('hvc1dvcCcolrnclx'))), {});
assert.deepEqual(mp4Info(fixture(16).subarray(0, 12)), {});
const dolby = box('moov', track('hvc1', 78, box('dvcC', Buffer.alloc(4))));
assert.equal(mp4Info(dolby).dynamicRange, 'Dolby Vision');
for (let len = 0; len < 300; len++) mp4Info(fixture(16).subarray(0, len));
console.log('MP4 有限前缀解析通过：PQ、HLG、SDR、Dolby Vision、未知与截断。');
