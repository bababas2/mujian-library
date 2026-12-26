import assert from 'node:assert/strict';
import { inspectMp4Audio } from '../src/lib/mp4-audio.js';

function box(type, ...contents) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + contents.reduce((size, item) => size + item.length, 0));
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, ...contents]);
}

function descriptor(tag, ...contents) {
  const body = Buffer.concat(contents);
  return Buffer.concat([Buffer.from([tag, body.length]), body]);
}

function audioTrack(configuration) {
  const decoder = Buffer.alloc(13);
  decoder[0] = 0x40;
  const asc = Buffer.from([0x11, 0x80 | (configuration << 3)]);
  const esds = box('esds', Buffer.alloc(4),
    descriptor(3, Buffer.from([0, 1, 0]), descriptor(4, decoder, descriptor(5, asc))));
  const entry = Buffer.alloc(28);
  entry.writeUInt16BE(2, 16); // MP4 container field may say 2 even for 5.1 AAC.
  const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box('mp4a', entry, esds));
  return box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('soun')),
    box('minf', box('stbl', stsd))));
}

const largeVideo = box('trak', box('mdia',
  box('hdlr', Buffer.alloc(8), Buffer.from('vide')),
  box('free', Buffer.alloc(8 * 1024 * 1024))));
const sample = Buffer.concat([box('ftyp', Buffer.from('isom')),
  box('moov', largeVideo, audioTrack(6), audioTrack(2), audioTrack(0))]);
let transferred = 0;
const tracks = await inspectMp4Audio(async (start, length) => {
  const bytes = sample.subarray(start, start + length);
  transferred += bytes.length;
  return { bytes, total: sample.length };
});
assert.deepEqual(tracks, [{ codec: 'AAC', channels: 6 }, { codec: 'AAC', channels: 2 }, { codec: 'AAC', channels: undefined }]);
assert.ok(transferred <= 8192, 'must skip the multi-megabyte video track');
console.log('PASS: sparse MP4 inspection skips large video tables and identifies AAC 6/2 channels; unknown layouts stay unknown.');
