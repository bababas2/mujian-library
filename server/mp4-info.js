// Read complete sample-entry fields from a bounded MP4 prefix. Large parent
// boxes may extend beyond the prefix, but every field read must be present.
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
const VIDEO = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp09', 'dvhe', 'dvh1', 'dva1', 'dvav']);
const AUDIO = new Set(['mp4a', 'ac-3', 'ec-3', 'Opus', 'fLaC', 'alac', 'dtsc', 'dtsh', 'dtsl']);

export function mp4Info(prefix) {
  const buffer = Buffer.from(prefix);
  const info = {};
  function walk(start, end, visit) {
    const limit = Math.min(end, buffer.length);
    for (let pos = start; pos + 8 <= limit;) {
      let size = buffer.readUInt32BE(pos);
      let header = 8;
      const type = buffer.toString('ascii', pos + 4, pos + 8);
      if (size === 1) {
        if (pos + 16 > limit) break;
        size = Number(buffer.readBigUInt64BE(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (!Number.isSafeInteger(size) || size < header || size > end - pos) break;
      visit(type, pos + header, pos + size);
      pos += size;
    }
  }
  function visit(type, start, end) {
    if (CONTAINERS.has(type)) walk(start, end, visit);
    if (type !== 'stsd' || start + 8 > Math.min(end, buffer.length)) return;
    walk(start + 8, end, (codec, data, entryEnd) => {
      const available = Math.min(entryEnd, buffer.length);
      if (VIDEO.has(codec) && data + 78 <= available && !info.videoCodec) {
        info.videoCodec = codec;
        if (codec.startsWith('dv')) info.dynamicRange = 'Dolby Vision';
        walk(data + 78, entryEnd, (child, field, childEnd) => {
          if (child === 'dvcC' || child === 'dvvC') {
            if (field + 4 <= Math.min(childEnd, buffer.length)) info.dynamicRange = 'Dolby Vision';
          } else if (child === 'colr' && field + 10 <= Math.min(childEnd, buffer.length)
            && /^ncl[xc]$/.test(buffer.toString('ascii', field, field + 4))
            && info.dynamicRange !== 'Dolby Vision') {
            const transfer = buffer.readUInt16BE(field + 6);
            if (transfer === 16) info.dynamicRange = 'HDR（PQ）';
            if (transfer === 18) info.dynamicRange = 'HDR（HLG）';
            if ([1, 6, 13, 14, 15].includes(transfer)) info.dynamicRange = 'SDR';
          }
        });
      }
      if (AUDIO.has(codec) && data + 28 <= available && !info.audioCodec) {
        info.audioCodec = codec;
      }
    });
  }
  walk(0, Number.MAX_SAFE_INTEGER, visit);
  return info;
}
